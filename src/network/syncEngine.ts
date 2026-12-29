import type {
  ContactRecord,
  DecryptedEnvelopeContent,
  LocalDeviceSecrets,
  MediaAttachmentMeta,
  MessageRecord,
  OutboxRecord,
  RatchetSessionState,
  RemoteUserBundle,
  SealedSenderEnvelope,
  UserIdentitySecrets,
} from '../types/protocol';
import {
  computeSafetyNumber,
  generateOneTimePrekeyBatch,
  toHex,
  randomBytes,
} from '../crypto/pqIdentity';
import {
  computeSenderMailboxTag,
  sealPqxdhInitEnvelope,
  sealRatchetEnvelope,
  unsealEnvelope,
} from '../crypto/pqxdh';
import {
  deleteOneTimePrekey,
  deleteOutboxItem,
  getContact,
  getOneTimePrekey,
  getRatchetSession,
  getSignedPrekey,
  listContacts,
  listOutboxItems,
  listRatchetSessions,
  saveContact,
  saveMessage,
  saveOneTimePrekeys,
  saveOutboxItem,
  saveRatchetSession,
  updateMessageStatus,
} from '../storage/db';
import {
  ackEnvelopesHttp,
  buildAuthenticatedWsUrl,
  deliverBlindEnvelope,
  fetchUserBundle,
  pollMailbox,
  uploadEncryptedMedia,
  uploadPrekeys,
  type IncomingRawEnvelope,
} from './relayClient';
import { formatFullHandle } from '../utils/inviteLink';

export type ConnectionPhase = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface SyncEngineCallbacks {
  onConnectionChange: (phase: ConnectionPhase) => void;
  onContactsChanged: () => void;
  onMessageReceived: (msg: MessageRecord, contact: ContactRecord) => void;
  onMessageStatusChanged: (peerUserId: string, messageId: string) => void;
  onTypingChanged: (peerUserId: string, isTyping: boolean) => void;
  onCallSignal: (
    senderContact: ContactRecord,
    signal: Extract<
      DecryptedEnvelopeContent,
      { kind: 'call_offer' | 'call_answer' | 'call_ice' | 'call_end' }
    >
  ) => void;
}

export class FederatedSyncEngine {
  private identity: UserIdentitySecrets;
  private localDevice: LocalDeviceSecrets;
  private callbacks: SyncEngineCallbacks;

  private ws: WebSocket | null = null;
  private phase: ConnectionPhase = 'offline';
  private stopped = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private pingTimer: number | null = null;
  private outboxTimer: number | null = null;
  private flushingOutbox = false;

  private processedEnvelopeIds = new Set<string>();
  private inboundQueue: Promise<void> = Promise.resolve();
  private activePeerUserId: string | null = null;
  private readReceiptsEnabled = true;

  constructor(
    identity: UserIdentitySecrets,
    localDevice: LocalDeviceSecrets,
    callbacks: SyncEngineCallbacks
  ) {
    this.identity = identity;
    this.localDevice = localDevice;
    this.callbacks = callbacks;
  }

  public setActivePeer(peerUserId: string | null): void {
    this.activePeerUserId = peerUserId;
  }

  public setReadReceiptsEnabled(enabled: boolean): void {
    this.readReceiptsEnabled = enabled;
  }

  public start(): void {
    this.stopped = false;
    this.bindLifecycleEvents();
    this.connectWebSocket();
    void this.pollNow();
    void this.flushOutbox();

    this.outboxTimer = window.setInterval(() => {
      if (!this.stopped && navigator.onLine) {
        void this.flushOutbox();
      }
    }, 8000);
  }

  public stop(): void {
    this.stopped = true;
    this.unbindLifecycleEvents();
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    if (this.outboxTimer !== null) window.clearInterval(this.outboxTimer);
    if (this.ws) {
      try {
        this.ws.close(1000, 'shutdown');
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.setPhase('offline');
  }

  private setPhase(next: ConnectionPhase): void {
    if (this.phase === next) return;
    this.phase = next;
    this.callbacks.onConnectionChange(next);
  }

  private handleOnline = () => {
    if (this.stopped) return;
    this.reconnectAttempt = 0;
    this.connectWebSocket();
    void this.pollNow();
    void this.flushOutbox();
  };

  private handleOffline = () => {
    this.setPhase('offline');
  };

  private handleVisibility = () => {
    if (this.stopped || document.visibilityState !== 'visible') return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.reconnectAttempt = 0;
      this.connectWebSocket();
    }
    void this.pollNow();
    void this.flushOutbox();
  };

  private handleSwMessage = (event: MessageEvent) => {
    if (this.stopped) return;
    const data = event.data as { type?: string } | null;
    if (data?.type === 'MV_PUSH_WAKE' || data?.type === 'MV_NOTIFICATION_CLICK') {
      void this.pollNow();
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        this.reconnectAttempt = 0;
        this.connectWebSocket();
      }
    }
  };

  private bindLifecycleEvents(): void {
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
    document.addEventListener('visibilitychange', this.handleVisibility);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', this.handleSwMessage);
    }
  }

  private unbindLifecycleEvents(): void {
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('message', this.handleSwMessage);
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Single Persistent Hibernating WebSocket to Home Relay                   */
  /* ------------------------------------------------------------------------ */

  private connectWebSocket(): void {
    if (this.stopped) return;
    if (!navigator.onLine) {
      this.setPhase('offline');
      return;
    }
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.setPhase(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting');
    const url = buildAuthenticatedWsUrl(this.identity.homeRelayUrl, this.localDevice);

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket || this.stopped) return;
      this.reconnectAttempt = 0;
      this.setPhase('connected');
      if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try {
            this.ws.send(JSON.stringify({ op: 'ping' }));
          } catch {
            // Reconnect handled on close
          }
        }
      }, 28_000);
      void this.flushOutbox();
    };

    socket.onmessage = (event) => {
      try {
        const frame = JSON.parse(typeof event.data === 'string' ? event.data : '');
        if (frame.op === 'envelope' && frame.id && frame.payload) {
          this.enqueueInbound({
            id: String(frame.id),
            priority: frame.priority === 'call' ? 'call' : 'normal',
            createdAt: Number(frame.createdAt || Date.now()),
            payload: String(frame.payload),
          });
        }
      } catch {
        // Ignore malformed frame
      }
    };

    socket.onerror = () => {
      // onclose will handle reconnect
    };

    socket.onclose = () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (!navigator.onLine) {
      this.setPhase('offline');
      return;
    }
    this.setPhase('reconnecting');
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    const delay = Math.min(15_000, 1000 * Math.pow(1.8, Math.min(this.reconnectAttempt, 6)));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWebSocket();
    }, delay);
  }

  public async pollNow(): Promise<void> {
    if (this.stopped || !navigator.onLine) return;
    try {
      const res = await pollMailbox(this.identity.homeRelayUrl, this.localDevice);
      for (const env of res.envelopes) {
        this.enqueueInbound(env);
      }
      if (res.remainingOneTimePrekeys < 10) {
        void this.replenishOneTimePrekeys();
      }
    } catch {
      // Transient offline / wake error; WS or next poll will retry
    }
  }

  private async replenishOneTimePrekeys(): Promise<void> {
    try {
      const fresh = generateOneTimePrekeyBatch(25);
      await saveOneTimePrekeys(fresh);
      await uploadPrekeys({
        homeRelayUrl: this.identity.homeRelayUrl,
        device: this.localDevice,
        oneTimePrekeys: fresh.map((pk) => ({
          keyId: pk.keyId,
          x25519PublicKey: pk.x25519PublicKey,
          mlKem768PublicKey: pk.mlKem768PublicKey,
        })),
      });
    } catch {
      // Retry on next poll
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Inbound Blind Envelope Unsealing & ACK Pipeline                         */
  /* ------------------------------------------------------------------------ */

  private enqueueInbound(raw: IncomingRawEnvelope): void {
    if (this.processedEnvelopeIds.has(raw.id)) return;
    this.processedEnvelopeIds.add(raw.id);
    if (this.processedEnvelopeIds.size > 1000) {
      const oldest = Array.from(this.processedEnvelopeIds).slice(0, 400);
      for (const id of oldest) this.processedEnvelopeIds.delete(id);
    }

    this.inboundQueue = this.inboundQueue
      .then(() => this.processSingleInbound(raw))
      .catch(() => {
        // Keep queue moving even if one corrupt envelope fails
      });
  }

  private async ackEnvelope(id: string): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ op: 'ack', ids: [id] }));
        return;
      } catch {
        // Fall through to HTTP ACK
      }
    }
    await ackEnvelopesHttp(this.identity.homeRelayUrl, this.localDevice, [id]).catch(() => {});
  }

  private async findSessionBySenderTag(tag: string): Promise<RatchetSessionState | undefined> {
    const sessions = await listRatchetSessions();
    for (const s of sessions) {
      const expected = await computeSenderMailboxTag(
        s.peerMailboxId,
        this.localDevice.mailboxId
      );
      if (expected === tag) return s;
    }
    return undefined;
  }

  private async processSingleInbound(raw: IncomingRawEnvelope): Promise<void> {
    let envelope: SealedSenderEnvelope;
    try {
      envelope = JSON.parse(raw.payload) as SealedSenderEnvelope;
    } catch {
      await this.ackEnvelope(raw.id);
      return;
    }

    try {
      const { inner, session, consumedOtpkId } = await unsealEnvelope({
        localDevice: this.localDevice,
        envelope,
        findSignedPrekey: getSignedPrekey,
        findOneTimePrekey: getOneTimePrekey,
        findSessionByTag: (tag) => this.findSessionBySenderTag(tag),
      });

      await saveRatchetSession(session);
      if (consumedOtpkId) {
        await deleteOneTimePrekey(consumedOtpkId);
      }
      // ACK immediately after durable local session + decryption commit so relay deletes ciphertext
      await this.ackEnvelope(raw.id);

      // Ensure contact exists (or update devices / detect identity key change)
      let contact = await getContact(inner.senderUserId);
      const myPubKeys = {
        ed25519PublicKey: this.identity.ed25519PublicKey,
        mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
      };
      const safetyNumber = await computeSafetyNumber(myPubKeys, inner.senderUserPublicKeys);

      if (!contact) {
        contact = {
          userId: inner.senderUserId,
          handle: inner.senderHandle,
          homeRelayUrl: inner.senderRelayUrl,
          fullHandle: formatFullHandle(inner.senderHandle, inner.senderRelayUrl),
          displayName: inner.senderDisplayName || inner.senderHandle,
          userPublicKeys: inner.senderUserPublicKeys,
          safetyNumber,
          verified: false,
          devices: [
            {
              mailboxId: inner.senderMailboxId,
              deviceId: inner.senderDeviceCert.deviceId,
              updatedAt: Date.now(),
            },
          ],
          unreadCount: 0,
          createdAt: Date.now(),
        };
      } else {
        const keyChanged =
          contact.userPublicKeys.ed25519PublicKey !== inner.senderUserPublicKeys.ed25519PublicKey ||
          contact.userPublicKeys.mlDsa65PublicKey !== inner.senderUserPublicKeys.mlDsa65PublicKey;

        const nextDevices = contact.devices.filter((d) => d.mailboxId !== inner.senderMailboxId);
        nextDevices.unshift({
          mailboxId: inner.senderMailboxId,
          deviceId: inner.senderDeviceCert.deviceId,
          updatedAt: Date.now(),
        });

        contact = {
          ...contact,
          handle: inner.senderHandle || contact.handle,
          homeRelayUrl: inner.senderRelayUrl || contact.homeRelayUrl,
          fullHandle: formatFullHandle(
            inner.senderHandle || contact.handle,
            inner.senderRelayUrl || contact.homeRelayUrl
          ),
          displayName: inner.senderDisplayName || contact.displayName,
          userPublicKeys: inner.senderUserPublicKeys,
          safetyNumber,
          verified: keyChanged ? false : contact.verified,
          keyChangedWarning: keyChanged ? true : contact.keyChangedWarning,
          devices: nextDevices.slice(0, 8),
        };
      }

      const content = inner.content;

      if (content.kind === 'chat' || content.kind === 'media') {
        const isActive = this.activePeerUserId === contact.userId;
        const msg: MessageRecord = {
          id: content.messageId,
          peerUserId: contact.userId,
          senderUserId: contact.userId,
          direction: 'incoming',
          kind: content.kind === 'media' ? 'media' : 'text',
          text:
            content.kind === 'media'
              ? content.caption || content.media.fileName
              : content.text,
          media: content.kind === 'media' ? content.media : undefined,
          status: isActive ? 'read' : 'delivered',
          timestamp: content.timestamp || Date.now(),
        };
        await saveMessage(msg);

        contact.lastMessagePreview =
          content.kind === 'media' ? `Attachment: ${content.media.fileName}` : content.text;
        contact.lastMessageAt = msg.timestamp;
        contact.unreadCount = isActive ? 0 : (contact.unreadCount || 0) + 1;
        await saveContact(contact);

        this.callbacks.onMessageReceived(msg, contact);
        this.callbacks.onContactsChanged();

        // Send encrypted delivery (or immediate read) receipt back asynchronously
        void this.queueEnvelope(
          contact,
          {
            kind: 'receipt',
            messageIds: [msg.id],
            receiptType: isActive && this.readReceiptsEnabled ? 'read' : 'delivered',
            timestamp: Date.now(),
          },
          'normal'
        );
      } else if (content.kind === 'receipt') {
        await saveContact(contact);
        const nextStatus = content.receiptType === 'read' ? 'read' : 'delivered';
        for (const msgId of content.messageIds) {
          await updateMessageStatus(msgId, nextStatus);
          this.callbacks.onMessageStatusChanged(contact.userId, msgId);
        }
      } else if (content.kind === 'typing') {
        this.callbacks.onTypingChanged(contact.userId, content.isTyping);
      } else if (
        content.kind === 'call_offer' ||
        content.kind === 'call_answer' ||
        content.kind === 'call_ice' ||
        content.kind === 'call_end'
      ) {
        await saveContact(contact);
        // Drop stale call offers older than 45 seconds
        if (content.kind === 'call_offer' && Date.now() - content.timestamp > 45_000) {
          return;
        }
        this.callbacks.onCallSignal(contact, content);
      }
    } catch {
      // Undecryptable / corrupted / expired envelope — ACK so mailbox isn't stuck in a loop
      await this.ackEnvelope(raw.id);
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Outbound Asynchronous PQXDH + Federated Inbox Delivery + Offline Queue  */
  /* ------------------------------------------------------------------------ */

  public async sendTextMessage(contact: ContactRecord, text: string): Promise<MessageRecord> {
    const trimmed = text.trim();
    const messageId = `msg_${Date.now()}_${toHex(randomBytes(6))}`;
    const now = Date.now();
    const msg: MessageRecord = {
      id: messageId,
      peerUserId: contact.userId,
      senderUserId: this.identity.userId,
      direction: 'outgoing',
      kind: 'text',
      text: trimmed,
      status: 'queued',
      timestamp: now,
    };

    await saveMessage(msg);
    const updatedContact: ContactRecord = {
      ...contact,
      lastMessagePreview: trimmed,
      lastMessageAt: now,
    };
    await saveContact(updatedContact);
    this.callbacks.onContactsChanged();

    await this.queueEnvelope(
      updatedContact,
      {
        kind: 'chat',
        messageId,
        text: trimmed,
        timestamp: now,
      },
      'normal',
      messageId
    );
    return msg;
  }

  public async sendEncryptedMediaMessage(
    contact: ContactRecord,
    file: File,
    caption?: string
  ): Promise<MessageRecord> {
    const messageId = `med_${Date.now()}_${toHex(randomBytes(6))}`;
    const now = Date.now();

    // Ensure we know at least one active recipient mailbox on their Home Relay
    let targetMailboxId = contact.devices[0]?.mailboxId;
    if (!targetMailboxId) {
      const bundle = await fetchUserBundle(contact.homeRelayUrl, contact.handle);
      targetMailboxId = bundle.devices[0]?.mailboxId;
      if (!targetMailboxId) {
        throw new Error('Recipient has no registered device mailbox on their relay.');
      }
    }

    const uploaded = await uploadEncryptedMedia({
      targetRelayUrl: contact.homeRelayUrl,
      targetMailboxId,
      file,
    });

    const localDataUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
    const mediaMeta: MediaAttachmentMeta = {
      blobId: uploaded.blobId,
      relayUrl: contact.homeRelayUrl,
      mailboxId: targetMailboxId,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      keyB64: uploaded.keyB64,
      nonceB64: uploaded.nonceB64,
      localDataUrl,
    };

    const msg: MessageRecord = {
      id: messageId,
      peerUserId: contact.userId,
      senderUserId: this.identity.userId,
      direction: 'outgoing',
      kind: 'media',
      text: caption?.trim() || file.name,
      media: mediaMeta,
      status: 'queued',
      timestamp: now,
    };

    await saveMessage(msg);
    const updatedContact: ContactRecord = {
      ...contact,
      lastMessagePreview: `Attachment: ${file.name}`,
      lastMessageAt: now,
    };
    await saveContact(updatedContact);
    this.callbacks.onContactsChanged();

    const wireMedia: Omit<MediaAttachmentMeta, 'localDataUrl'> = {
      blobId: mediaMeta.blobId,
      relayUrl: mediaMeta.relayUrl,
      mailboxId: mediaMeta.mailboxId,
      fileName: mediaMeta.fileName,
      mimeType: mediaMeta.mimeType,
      size: mediaMeta.size,
      keyB64: mediaMeta.keyB64,
      nonceB64: mediaMeta.nonceB64,
    };

    await this.queueEnvelope(
      updatedContact,
      {
        kind: 'media',
        messageId,
        caption: caption?.trim() || undefined,
        media: wireMedia,
        timestamp: now,
      },
      'normal',
      messageId
    );
    return msg;
  }

  public async sendReadReceipt(contact: ContactRecord, messageIds: string[]): Promise<void> {
    if (!this.readReceiptsEnabled || messageIds.length === 0) return;
    await this.queueEnvelope(
      contact,
      {
        kind: 'receipt',
        messageIds,
        receiptType: 'read',
        timestamp: Date.now(),
      },
      'normal'
    );
  }

  public async sendCallSignal(
    contact: ContactRecord,
    signal: Extract<
      DecryptedEnvelopeContent,
      { kind: 'call_offer' | 'call_answer' | 'call_ice' | 'call_end' }
    >
  ): Promise<void> {
    const priority = signal.kind === 'call_offer' ? 'call' : 'normal';
    await this.deliverContentToContact(contact, signal, priority);
  }

  private async queueEnvelope(
    contact: ContactRecord,
    content: DecryptedEnvelopeContent,
    priority: 'normal' | 'call',
    messageId?: string
  ): Promise<void> {
    const outboxItem: OutboxRecord = {
      id: `out_${Date.now()}_${toHex(randomBytes(6))}`,
      messageId,
      targetUserId: contact.userId,
      targetHandle: contact.handle,
      targetRelayUrl: contact.homeRelayUrl,
      priority,
      content,
      attempts: 0,
      nextRetryAt: Date.now(),
      createdAt: Date.now(),
    };
    await saveOutboxItem(outboxItem);
    void this.flushOutbox();
  }

  public async flushOutbox(): Promise<void> {
    if (this.flushingOutbox || this.stopped || !navigator.onLine) return;
    this.flushingOutbox = true;
    try {
      const items = await listOutboxItems();
      const now = Date.now();
      for (const item of items) {
        if (this.stopped) break;
        if (item.nextRetryAt > now) continue;

        const contact = await getContact(item.targetUserId);
        if (!contact) {
          await deleteOutboxItem(item.id);
          continue;
        }

        try {
          await this.deliverContentToContact(contact, item.content, item.priority);
          await deleteOutboxItem(item.id);
          if (item.messageId) {
            await updateMessageStatus(item.messageId, 'stored');
            this.callbacks.onMessageStatusChanged(contact.userId, item.messageId);
          }
        } catch {
          const attempts = item.attempts + 1;
          if (attempts >= 12) {
            await deleteOutboxItem(item.id);
            if (item.messageId) {
              await updateMessageStatus(item.messageId, 'failed');
              this.callbacks.onMessageStatusChanged(contact.userId, item.messageId);
            }
          } else {
            const backoffMs = Math.min(60_000, 2000 * Math.pow(1.7, attempts));
            await saveOutboxItem({
              ...item,
              attempts,
              nextRetryAt: Date.now() + backoffMs,
            });
          }
        }
      }
    } finally {
      this.flushingOutbox = false;
    }
  }

  private async deliverContentToContact(
    contact: ContactRecord,
    content: DecryptedEnvelopeContent,
    priority: 'normal' | 'call'
  ): Promise<void> {
    let targetContact = contact;
    let bundleCache: RemoteUserBundle | null = null;

    // Fetch bundle if we don't know recipient devices yet
    if (!targetContact.devices || targetContact.devices.length === 0) {
      bundleCache = await fetchUserBundle(targetContact.homeRelayUrl, targetContact.handle);
      targetContact = await this.updateContactFromBundle(targetContact, bundleCache);
    }

    let deliveredAtLeastOne = false;
    const devicesToTry = targetContact.devices.slice(0, 8);

    for (const devRef of devicesToTry) {
      try {
        await this.encryptAndDeliverToDevice(targetContact, devRef.mailboxId, content, priority, bundleCache);
        deliveredAtLeastOne = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        // If mailbox disappeared (e.g. user reinstalled app), refresh bundle once and retry
        if (msg.includes('mailbox_not_found') || msg.includes('404')) {
          bundleCache = await fetchUserBundle(targetContact.homeRelayUrl, targetContact.handle);
          targetContact = await this.updateContactFromBundle(targetContact, bundleCache);
          for (const freshDev of bundleCache.devices) {
            const { envelope, session } = await sealPqxdhInitEnvelope({
              identity: this.identity,
              localDevice: this.localDevice,
              recipientUserKeys: bundleCache.userPublicKeys,
              recipientBundle: freshDev,
              content,
            });
            await deliverBlindEnvelope({
              targetRelayUrl: targetContact.homeRelayUrl,
              targetMailboxId: freshDev.mailboxId,
              envelope,
              priority,
              envelopeId: `env_${Date.now()}_${toHex(randomBytes(6))}`,
            });
            await saveRatchetSession(session);
            deliveredAtLeastOne = true;
          }
          break;
        }
      }
    }

    if (!deliveredAtLeastOne) {
      throw new Error('Could not deliver encrypted envelope to any recipient device.');
    }
  }

  private async encryptAndDeliverToDevice(
    contact: ContactRecord,
    targetMailboxId: string,
    content: DecryptedEnvelopeContent,
    priority: 'normal' | 'call',
    prefetchedBundle: RemoteUserBundle | null
  ): Promise<void> {
    const existingSession = await getRatchetSession(targetMailboxId);
    const envelopeId = `env_${Date.now()}_${toHex(randomBytes(6))}`;

    if (existingSession) {
      const { envelope, session } = await sealRatchetEnvelope({
        identity: this.identity,
        localDevice: this.localDevice,
        session: existingSession,
        content,
      });
      await deliverBlindEnvelope({
        targetRelayUrl: contact.homeRelayUrl,
        targetMailboxId,
        envelope,
        priority,
        envelopeId,
      });
      await saveRatchetSession(session);
      return;
    }

    // No session yet — perform asynchronous PQXDH initiation using recipient's signed prekey bundle
    const bundle =
      prefetchedBundle ?? (await fetchUserBundle(contact.homeRelayUrl, contact.handle));
    const devBundle =
      bundle.devices.find((d) => d.mailboxId === targetMailboxId) ?? bundle.devices[0];
    if (!devBundle) {
      throw new Error('Recipient has no published post-quantum prekey bundle.');
    }

    const { envelope, session } = await sealPqxdhInitEnvelope({
      identity: this.identity,
      localDevice: this.localDevice,
      recipientUserKeys: bundle.userPublicKeys,
      recipientBundle: devBundle,
      content,
    });

    await deliverBlindEnvelope({
      targetRelayUrl: contact.homeRelayUrl,
      targetMailboxId: devBundle.mailboxId,
      envelope,
      priority,
      envelopeId,
    });
    await saveRatchetSession(session);
  }

  private async updateContactFromBundle(
    contact: ContactRecord,
    bundle: RemoteUserBundle
  ): Promise<ContactRecord> {
    const keyChanged =
      contact.userPublicKeys.ed25519PublicKey !== bundle.userPublicKeys.ed25519PublicKey ||
      contact.userPublicKeys.mlDsa65PublicKey !== bundle.userPublicKeys.mlDsa65PublicKey;

    const updated: ContactRecord = {
      ...contact,
      displayName: bundle.displayName || contact.displayName,
      userPublicKeys: bundle.userPublicKeys,
      verified: keyChanged ? false : contact.verified,
      keyChangedWarning: keyChanged ? true : contact.keyChangedWarning,
      devices: bundle.devices.map((d) => ({
        mailboxId: d.mailboxId,
        deviceId: d.device.deviceId,
        updatedAt: Date.now(),
      })),
    };
    await saveContact(updated);
    this.callbacks.onContactsChanged();
    return updated;
  }

  public async getAllContacts(): Promise<ContactRecord[]> {
    return listContacts();
  }
}
