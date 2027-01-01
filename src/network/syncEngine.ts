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
  randomBytes,
  toHex,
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
  fetchUserBundleViaHomeRelay,
  forwardEnvelopeViaHomeRelay,
  pollMailbox,
  uploadPrekeys,
  type IncomingRawEnvelope,
} from './relayClient';
import type { MediaSignal } from './mediaTransferEngine';
import { formatFullHandle } from '../utils/inviteLink';
import { getMediaPreviewLabel } from '../utils/mediaHelpers';

export type ConnectionPhase = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface SyncEngineCallbacks {
  onConnectionChange: (phase: ConnectionPhase) => void;
  onContactsChanged: () => void;
  onMessageReceived: (
    msg: MessageRecord,
    contact: ContactRecord,
    meta: { isLiveDelivery: boolean }
  ) => void;
  onMessageStatusChanged: (peerUserId: string, messageId: string) => void;
  onTypingChanged: (peerUserId: string, isTyping: boolean) => void;
  onCallSignal: (
    senderContact: ContactRecord,
    signal: Extract<
      DecryptedEnvelopeContent,
      {
        kind:
          | 'call_ring'
          | 'call_accept'
          | 'call_offer'
          | 'call_answer'
          | 'call_ice'
          | 'call_ice_batch'
          | 'call_end';
      }
    >,
    senderMailboxId: string
  ) => void;
  onMediaSignal: (senderContact: ContactRecord, signal: MediaSignal) => void;
  onPathProbeSignal?: (
    senderContact: ContactRecord,
    signal: Extract<
      DecryptedEnvelopeContent,
      { kind: 'path_probe_offer' | 'path_probe_answer' | 'path_probe_ice' }
    >,
    senderMailboxId: string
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
  private needsReflush = false;
  private wsOpenedAt = 0;

  private processedEnvelopeIds = new Set<string>();
  private inboundQueue: Promise<void> = Promise.resolve();
  private ratchetLocks = new Map<string, Promise<void>>();
  private sendQueues = new Map<string, Promise<void>>();
  private activePeerUserId: string | null = null;
  private readReceiptsEnabled = true;

  private withMapLock<T>(
    map: Map<string, Promise<void>>,
    key: string,
    task: () => Promise<T>
  ): Promise<T> {
    const prev = map.get(key) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    const tail = run.then(
      () => {},
      () => {}
    );
    map.set(key, tail);
    void tail.finally(() => {
      if (map.get(key) === tail) {
        map.delete(key);
      }
    });
    return run;
  }

  private withRatchetLock<T>(mailboxId: string, task: () => Promise<T>): Promise<T> {
    return this.withMapLock(this.ratchetLocks, mailboxId, task);
  }

  private withSendQueue<T>(mailboxId: string, task: () => Promise<T>): Promise<T> {
    return this.withMapLock(this.sendQueues, mailboxId, task);
  }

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

  public updateIdentity(next: UserIdentitySecrets): void {
    this.identity = next;
  }

  public async broadcastProfileUpdate(contacts: ContactRecord[]): Promise<void> {
    const payload: DecryptedEnvelopeContent = {
      kind: 'profile_update',
      displayName: this.identity.displayName,
      avatarDataUrl: this.identity.avatarDataUrl ?? null,
      timestamp: Date.now(),
    };
    await Promise.all(
      contacts.map((contact) =>
        this.queueEnvelope(contact, payload, 'normal').catch(() => {})
      )
    );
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
      this.wsOpenedAt = Date.now();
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
          this.enqueueInbound(
            {
              id: String(frame.id),
              priority: frame.priority === 'call' ? 'call' : 'normal',
              createdAt: Number(frame.createdAt || Date.now()),
              payload: String(frame.payload),
            },
            'ws'
          );
        }
      } catch {
        // Ignore malformed frame
      }
    };

    socket.onerror = () => {};

    socket.onclose = () => {
      if (this.ws === socket) this.ws = null;
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (!this.stopped) this.scheduleReconnect();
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
        this.enqueueInbound(env, 'poll');
      }
      if (res.remainingOneTimePrekeys < 10) {
        void this.replenishOneTimePrekeys();
      }
    } catch {
      // Transient offline / wake error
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

  private enqueueInbound(raw: IncomingRawEnvelope, source: 'ws' | 'poll'): void {
    if (this.processedEnvelopeIds.has(raw.id)) return;
    this.processedEnvelopeIds.add(raw.id);
    if (this.processedEnvelopeIds.size > 1000) {
      const oldest = Array.from(this.processedEnvelopeIds).slice(0, 400);
      for (const id of oldest) this.processedEnvelopeIds.delete(id);
    }

    const receivedAt = Date.now();
    // Envelopes pushed over an already-connected WebSocket are live deliveries (both users online now).
    // Envelopes fetched via HTTP poll or the immediate cold-connect backlog burst were sent while offline.
    const isLiveDelivery =
      source === 'ws' &&
      this.wsOpenedAt > 0 &&
      (receivedAt - this.wsOpenedAt > 1500 || raw.createdAt >= this.wsOpenedAt);

    this.inboundQueue = this.inboundQueue
      .then(() => this.processSingleInbound(raw, isLiveDelivery))
      .catch(() => {});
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

  private async processSingleInbound(
    raw: IncomingRawEnvelope,
    isLiveDelivery: boolean
  ): Promise<void> {
    let envelope: SealedSenderEnvelope;
    try {
      envelope = JSON.parse(raw.payload) as SealedSenderEnvelope;
    } catch {
      await this.ackEnvelope(raw.id);
      return;
    }

    try {
      let peerLockId: string | null = null;
      if (envelope.mode === 'ratchet' && envelope.senderMailboxTag) {
        const matched = await this.findSessionBySenderTag(envelope.senderMailboxTag);
        if (matched) peerLockId = matched.peerMailboxId;
      }

      const unsealTask = async () => {
        const res = await unsealEnvelope({
          localDevice: this.localDevice,
          envelope,
          findSignedPrekey: getSignedPrekey,
          findOneTimePrekey: getOneTimePrekey,
          findSessionByTag: (tag) => this.findSessionBySenderTag(tag),
        });
        await saveRatchetSession(res.session);
        return res;
      };

      const { inner, consumedOtpkId } = peerLockId
        ? await this.withRatchetLock(peerLockId, unsealTask)
        : await unsealEnvelope({
            localDevice: this.localDevice,
            envelope,
            findSignedPrekey: getSignedPrekey,
            findOneTimePrekey: getOneTimePrekey,
            findSessionByTag: (tag) => this.findSessionBySenderTag(tag),
          }).then(async (res) => {
            await this.withRatchetLock(res.session.peerMailboxId, async () => {
              await saveRatchetSession(res.session);
            });
            return res;
          });

      if (consumedOtpkId) await deleteOneTimePrekey(consumedOtpkId);
      await this.ackEnvelope(raw.id);

      let contact = await getContact(inner.senderUserId);
      const isExistingContact = Boolean(contact);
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
          avatarDataUrl: inner.senderAvatarDataUrl || undefined,
          userPublicKeys: inner.senderUserPublicKeys,
          safetyNumber,
          verified: false,
          deliveryToken: inner.senderDeliveryToken,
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
          avatarDataUrl: inner.senderAvatarDataUrl || contact.avatarDataUrl,
          userPublicKeys: inner.senderUserPublicKeys,
          safetyNumber,
          verified: keyChanged ? false : contact.verified,
          keyChangedWarning: keyChanged ? true : contact.keyChangedWarning,
          deliveryToken: inner.senderDeliveryToken || contact.deliveryToken,
          devices: nextDevices.slice(0, 8),
        };
      }

      const content = inner.content;

      if (content.kind === 'chat' || content.kind === 'media_offer') {
        const isActive = this.activePeerUserId === contact.userId;
        const mediaMeta: MediaAttachmentMeta | undefined =
          content.kind === 'media_offer'
            ? {
                ...content.media,
                transferState: 'available',
              }
            : undefined;

        const msg: MessageRecord = {
          id: content.messageId,
          peerUserId: contact.userId,
          senderUserId: contact.userId,
          direction: 'incoming',
          kind: content.kind === 'media_offer' ? 'media' : 'text',
          text:
            content.kind === 'media_offer'
              ? content.caption || content.media.fileName
              : content.text,
          media: mediaMeta,
          status: isActive ? 'read' : 'delivered',
          timestamp: content.timestamp || Date.now(),
        };
        await saveMessage(msg);

        contact.lastMessagePreview =
          content.kind === 'media_offer'
            ? getMediaPreviewLabel(content.media.mimeType, content.media.fileName)
            : content.text;
        contact.lastMessageAt = msg.timestamp;
        contact.unreadCount = isActive ? 0 : (contact.unreadCount || 0) + 1;
        await saveContact(contact);

        this.callbacks.onMessageReceived(msg, contact, { isLiveDelivery });
        this.callbacks.onContactsChanged();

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
        content.kind === 'call_ring' ||
        content.kind === 'call_accept' ||
        content.kind === 'call_offer' ||
        content.kind === 'call_answer' ||
        content.kind === 'call_ice' ||
        content.kind === 'call_ice_batch' ||
        content.kind === 'call_end'
      ) {
        // Strict contacts-only gate: never ring for unknown senders
        if (!isExistingContact && (content.kind === 'call_ring' || content.kind === 'call_offer')) {
          return;
        }
        await saveContact(contact);
        // Relay already enforces 45s TTL on call rings; use a generous ±2m guard to tolerate device clock skew.
        if (
          (content.kind === 'call_ring' || content.kind === 'call_offer') &&
          Math.abs(Date.now() - content.timestamp) > 120_000
        ) {
          return;
        }
        this.callbacks.onCallSignal(contact, content, inner.senderMailboxId);
      } else if (
        content.kind === 'media_request' ||
        content.kind === 'media_webrtc_offer' ||
        content.kind === 'media_webrtc_answer' ||
        content.kind === 'media_webrtc_ice' ||
        content.kind === 'media_chunk' ||
        content.kind === 'media_ack' ||
        content.kind === 'media_unavailable'
      ) {
        await saveContact(contact);
        this.callbacks.onMediaSignal(contact, content);
      } else if (
        content.kind === 'path_probe_offer' ||
        content.kind === 'path_probe_answer' ||
        content.kind === 'path_probe_ice'
      ) {
        // Strict contacts-only & freshness gate: never answer stale offline probes
        if (!isExistingContact) return;
        if (Math.abs(Date.now() - content.timestamp) > 25_000) return;
        await saveContact(contact);
        this.callbacks.onPathProbeSignal?.(contact, content, inner.senderMailboxId);
      } else if (content.kind === 'profile_update') {
        contact = {
          ...contact,
          displayName: content.displayName || contact.displayName,
          avatarDataUrl: content.avatarDataUrl || undefined,
        };
        await saveContact(contact);
        this.callbacks.onContactsChanged();
      }
    } catch {
      await this.ackEnvelope(raw.id);
    }
  }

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
      { kind: 'chat', messageId, text: trimmed, timestamp: now },
      'normal',
      messageId
    );
    return msg;
  }

  /**
   * Sender-Hosted Media Offer:
   * Full encrypted bytes stay on sender's own device (0 bytes on Worker!).
   * Only tiny metadata + optional image thumbnail (< 8 KB) goes through the blind dropbox.
   */
  public async sendMediaOfferMessage(
    contact: ContactRecord,
    prepared: Omit<MediaAttachmentMeta, 'transferState'>,
    caption?: string
  ): Promise<MessageRecord> {
    const messageId = `med_${Date.now()}_${toHex(randomBytes(6))}`;
    const now = Date.now();

    const msg: MessageRecord = {
      id: messageId,
      peerUserId: contact.userId,
      senderUserId: this.identity.userId,
      direction: 'outgoing',
      kind: 'media',
      text: caption?.trim() || prepared.fileName,
      media: {
        ...prepared,
        transferState: 'hosted_on_sender',
      },
      status: 'queued',
      timestamp: now,
    };

    await saveMessage(msg);
    const updatedContact: ContactRecord = {
      ...contact,
      lastMessagePreview: getMediaPreviewLabel(prepared.mimeType, prepared.fileName),
      lastMessageAt: now,
    };
    await saveContact(updatedContact);
    this.callbacks.onContactsChanged();

    await this.queueEnvelope(
      updatedContact,
      {
        kind: 'media_offer',
        messageId,
        caption: caption?.trim() || undefined,
        media: prepared,
        timestamp: now,
      },
      'normal',
      messageId
    );
    return msg;
  }

  public async sendMediaSignal(
    contact: ContactRecord,
    signal: MediaSignal,
    opts?: { direct?: boolean }
  ): Promise<void> {
    if (opts?.direct) {
      await this.deliverContentToContact(contact, signal, 'normal');
      return;
    }
    if (signal.kind === 'media_ack') {
      // Queue durable acks so sender learns delivery even across brief drops
      await this.queueEnvelope(contact, signal, 'normal');
    } else {
      await this.deliverContentToContact(contact, signal, 'normal');
    }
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
      {
        kind:
          | 'call_ring'
          | 'call_accept'
          | 'call_offer'
          | 'call_answer'
          | 'call_ice'
          | 'call_ice_batch'
          | 'call_end';
      }
    >,
    opts?: { targetMailboxId?: string }
  ): Promise<void> {
    const wantsCallPriority = signal.kind === 'call_ring' || signal.kind === 'call_offer';
    const priority: 'normal' | 'call' =
      wantsCallPriority && contact.deliveryToken ? 'call' : 'normal';
    try {
      await this.deliverContentToContact(contact, signal, priority, opts?.targetMailboxId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      // If a discoverable contact's relay rejected priority=call without deliveryToken, retry at normal priority
      if (priority === 'call' && msg.includes('delivery_unauthorized')) {
        await this.deliverContentToContact(contact, signal, 'normal', opts?.targetMailboxId);
        return;
      }
      throw err;
    }
  }

  public async sendPathProbeSignal(
    contact: ContactRecord,
    signal: Extract<
      DecryptedEnvelopeContent,
      { kind: 'path_probe_offer' | 'path_probe_answer' | 'path_probe_ice' }
    >,
    opts?: { targetMailboxId?: string }
  ): Promise<void> {
    await this.deliverContentToContact(contact, signal, 'normal', opts?.targetMailboxId);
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
    if (this.stopped || !navigator.onLine) return;
    if (this.flushingOutbox) {
      this.needsReflush = true;
      return;
    }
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
      if (this.needsReflush && !this.stopped && navigator.onLine) {
        this.needsReflush = false;
        void this.flushOutbox();
      }
    }
  }

  private async deliverContentToContact(
    contact: ContactRecord,
    content: DecryptedEnvelopeContent,
    priority: 'normal' | 'call',
    preferredMailboxId?: string
  ): Promise<void> {
    let targetContact = contact;
    let bundleCache: RemoteUserBundle | null = null;

    if (!targetContact.devices || targetContact.devices.length === 0) {
      bundleCache = await fetchUserBundleViaHomeRelay({
        homeRelayUrl: this.identity.homeRelayUrl,
        targetRelayUrl: targetContact.homeRelayUrl,
        handleOrUserId: targetContact.handle,
        accessKey: targetContact.deliveryToken,
      });
      targetContact = await this.updateContactFromBundle(targetContact, bundleCache);
    }

    let deliveredAtLeastOne = false;
    let lastError: Error | null = null;
    const matchedTarget = preferredMailboxId
      ? targetContact.devices.find((d) => d.mailboxId === preferredMailboxId)
      : undefined;
    const devicesToTry = matchedTarget
      ? [matchedTarget]
      : preferredMailboxId
        ? [{ mailboxId: preferredMailboxId, deviceId: preferredMailboxId, updatedAt: Date.now() }]
        : targetContact.devices.slice(0, 8);

    for (const devRef of devicesToTry) {
      try {
        await this.encryptAndForwardToDevice(
          targetContact,
          devRef.mailboxId,
          content,
          priority,
          bundleCache
        );
        deliveredAtLeastOne = true;
      } catch (err) {
        const errObj = err instanceof Error ? err : new Error(String(err || 'delivery_failed'));
        lastError = errObj;
        const msg = errObj.message;

        // If a relay rejected priority=call with 403 delivery_unauthorized (e.g. discoverable account
        // with missing/stale delivery token), immediately retry at priority=normal so calls still deliver!
        if (priority === 'call' && msg.includes('delivery_unauthorized')) {
          try {
            await this.encryptAndForwardToDevice(
              targetContact,
              devRef.mailboxId,
              content,
              'normal',
              bundleCache
            );
            deliveredAtLeastOne = true;
            continue;
          } catch (retryErr) {
            lastError =
              retryErr instanceof Error ? retryErr : new Error(String(retryErr || 'delivery_failed'));
          }
        }

        if (!deliveredAtLeastOne && (msg.includes('mailbox_not_found') || msg.includes('404'))) {
          bundleCache = await fetchUserBundleViaHomeRelay({
            homeRelayUrl: this.identity.homeRelayUrl,
            targetRelayUrl: targetContact.homeRelayUrl,
            handleOrUserId: targetContact.handle,
            accessKey: targetContact.deliveryToken,
          });
          targetContact = await this.updateContactFromBundle(targetContact, bundleCache);
          for (const freshDev of bundleCache.devices) {
            const { envelope, session } = await sealPqxdhInitEnvelope({
              identity: this.identity,
              localDevice: this.localDevice,
              recipientUserKeys: bundleCache.userPublicKeys,
              recipientBundle: freshDev,
              content,
            });
            await forwardEnvelopeViaHomeRelay({
              homeRelayUrl: this.identity.homeRelayUrl,
              localDevice: this.localDevice,
              targetRelayUrl: targetContact.homeRelayUrl,
              targetMailboxId: freshDev.mailboxId,
              deliveryToken: targetContact.deliveryToken,
              envelope,
              priority,
              envelopeId: `env_${Date.now()}_${toHex(randomBytes(6))}`,
            });
            await this.withRatchetLock(freshDev.mailboxId, async () => {
              await saveRatchetSession(session);
            });
            deliveredAtLeastOne = true;
          }
          break;
        }
      }
    }

    if (!deliveredAtLeastOne) {
      throw lastError ?? new Error('Could not forward encrypted envelope to recipient device.');
    }
  }

  private async encryptAndForwardToDevice(
    contact: ContactRecord,
    targetMailboxId: string,
    content: DecryptedEnvelopeContent,
    priority: 'normal' | 'call',
    prefetchedBundle: RemoteUserBundle | null
  ): Promise<void> {
    return this.withSendQueue(targetMailboxId, async () => {
      const envelopeId = `env_${Date.now()}_${toHex(randomBytes(6))}`;

      // Seal against current ratchet state without committing until relay accepts the envelope.
      // Because withSendQueue serializes outbound sends per mailbox, send-chain state stays strictly atomic
      // even if a transient HTTP error or rate limit rejects a call_ice/pqRekey envelope.
      const sealedExisting = await this.withRatchetLock(targetMailboxId, async () => {
        const existingSession = await getRatchetSession(targetMailboxId);
        if (!existingSession) return null;
        return sealRatchetEnvelope({
          identity: this.identity,
          localDevice: this.localDevice,
          session: existingSession,
          content,
        });
      });

      if (sealedExisting) {
        await forwardEnvelopeViaHomeRelay({
          homeRelayUrl: this.identity.homeRelayUrl,
          localDevice: this.localDevice,
          targetRelayUrl: contact.homeRelayUrl,
          targetMailboxId,
          deliveryToken: contact.deliveryToken,
          envelope: sealedExisting.envelope,
          priority,
          envelopeId,
        });
        await this.withRatchetLock(targetMailboxId, async () => {
          const latest = await getRatchetSession(targetMailboxId);
          const merged: RatchetSessionState = latest
            ? {
                ...latest,
                sendChainKeyB64: sealedExisting.session.sendChainKeyB64,
                sendCount: sealedExisting.session.sendCount,
                pqStepsSinceRekey: sealedExisting.session.pqStepsSinceRekey,
                updatedAt: sealedExisting.session.updatedAt,
              }
            : sealedExisting.session;
          await saveRatchetSession(merged);
        });
        return;
      }

      const bundle =
        prefetchedBundle ??
        (await fetchUserBundleViaHomeRelay({
          homeRelayUrl: this.identity.homeRelayUrl,
          targetRelayUrl: contact.homeRelayUrl,
          handleOrUserId: contact.handle,
          accessKey: contact.deliveryToken,
        }));
      const devBundle =
        bundle.devices.find((d) => d.mailboxId === targetMailboxId) ?? bundle.devices[0];
      if (!devBundle) {
        throw new Error('Recipient has no registered device bundle.');
      }

      const { envelope, session } = await sealPqxdhInitEnvelope({
        identity: this.identity,
        localDevice: this.localDevice,
        recipientUserKeys: bundle.userPublicKeys,
        recipientBundle: devBundle,
        content,
      });

      await forwardEnvelopeViaHomeRelay({
        homeRelayUrl: this.identity.homeRelayUrl,
        localDevice: this.localDevice,
        targetRelayUrl: contact.homeRelayUrl,
        targetMailboxId: devBundle.mailboxId,
        deliveryToken: contact.deliveryToken,
        envelope,
        priority,
        envelopeId,
      });

      await this.withRatchetLock(devBundle.mailboxId, async () => {
        await saveRatchetSession(session);
      });
    });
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
