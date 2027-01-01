import {
  SAVED_VAULT_PEER_ID,
  type ContactRecord,
  type DecryptedEnvelopeContent,
  type GroupMemberRef,
  type GroupRecord,
  type LocalDeviceSecrets,
  type MediaAttachmentMeta,
  type MessageRecord,
  type MessageReplyRef,
  type OutboxRecord,
  type PollOption,
  type RatchetSessionState,
  type RemoteUserBundle,
  type SealedSenderEnvelope,
  type UserIdentitySecrets,
} from '../types/protocol';
import {
  computeSafetyNumber,
  generateOneTimePrekeyBatch,
  randomBytes,
  toBase64,
  toHex,
} from '../crypto/pqIdentity';
import {
  computeSenderMailboxTag,
  sealPqxdhInitEnvelope,
  sealRatchetEnvelope,
  unsealEnvelope,
} from '../crypto/pqxdh';
import { formatStickerAwarePreview } from '../data/stickers';
import {
  deleteGroup,
  deleteLocalMediaBlob,
  deleteMessageById,
  deleteOneTimePrekey,
  deleteOutboxItem,
  getContact,
  getGroup,
  getMessageById,
  getOneTimePrekey,
  getRatchetSession,
  getSignedPrekey,
  listContacts,
  listGroups,
  listMessages,
  listOutboxItems,
  listRatchetSessions,
  saveContact,
  saveGroup,
  saveMessage,
  saveOneTimePrekeys,
  saveOutboxItem,
  saveRatchetSession,
  updateMessageStatus,
} from '../storage/db';
import {
  ackEnvelopesHttp,
  buildAuthenticatedWsUrl,
  checkAccountOrDeviceStatusOnRelay,
  fetchUserBundleViaHomeRelay,
  forwardEnvelopeViaHomeRelay,
  MailboxAuthError,
  pollMailbox,
  uploadPrekeys,
  type IncomingRawEnvelope,
} from './relayClient';
import type { MediaSignal } from './mediaTransferEngine';
import { formatFullHandle } from '../utils/inviteLink';
import { getMediaPreviewLabel } from '../utils/mediaHelpers';

export type ConnectionPhase = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export type ThreadTarget =
  | { kind: 'contact'; contact: ContactRecord }
  | { kind: 'group'; group: GroupRecord }
  | { kind: 'saved_vault' };

export interface SendMessageOptions {
  replyTo?: MessageReplyRef;
  burnAfterSec?: number;
  silent?: boolean;
  viewOnce?: boolean;
  unlockAt?: number;
  forwarded?: boolean;
  mentions?: string[];
}

export interface SyncEngineCallbacks {
  onConnectionChange: (phase: ConnectionPhase) => void;
  onContactsChanged: () => void;
  onGroupsChanged: () => void;
  onMessageReceived: (
    msg: MessageRecord,
    senderContact: ContactRecord | null,
    meta: { isLiveDelivery: boolean; silent?: boolean }
  ) => void;
  onThreadUpdated: (threadId: string) => void;
  onTypingChanged: (threadId: string, isTyping: boolean, senderName?: string) => void;
  onMediaSignal: (senderContact: ContactRecord, signal: MediaSignal) => void;
  onAccountDeletedRemotely?: (reason: 'account_deleted' | 'device_revoked') => void;
}

export function formatBurnDurationLabel(sec?: number): string {
  if (!sec || sec <= 0) return 'Off';
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h`;
  return `${Math.round(sec / 86400)}d`;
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
  private remoteDeletionHandled = false;

  private processedEnvelopeIds = new Set<string>();
  private inboundQueue: Promise<void> = Promise.resolve();
  private ratchetLocks = new Map<string, Promise<void>>();
  private sendQueues = new Map<string, Promise<void>>();
  private activeThreadId: string | null = null;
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

  public setActivePeer(threadId: string | null): void {
    this.activeThreadId = threadId;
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
      contacts.map((contact) => this.queueEnvelope(contact, payload).catch(() => {}))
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
        if (frame.op === 'account_deleted') {
          this.triggerRemoteAccountDeletion('account_deleted');
          return;
        }
        if (frame.op === 'device_revoked') {
          this.triggerRemoteAccountDeletion('device_revoked');
          return;
        }
        if (frame.op === 'envelope' && frame.id && frame.payload) {
          this.enqueueInbound(
            {
              id: String(frame.id),
              priority: 'normal',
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

    socket.onclose = (event) => {
      if (this.ws === socket) this.ws = null;
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (event.code === 4100 || event.reason === 'account_deleted') {
        this.triggerRemoteAccountDeletion('account_deleted');
        return;
      }
      if (event.code === 4101 || event.reason === 'device_revoked') {
        this.triggerRemoteAccountDeletion('device_revoked');
        return;
      }
      if (!this.stopped) this.scheduleReconnect();
    };
  }

  private triggerRemoteAccountDeletion(reason: 'account_deleted' | 'device_revoked'): void {
    if (this.remoteDeletionHandled) return;
    this.remoteDeletionHandled = true;
    this.stop();
    this.callbacks.onAccountDeletedRemotely?.(reason);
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
    } catch (err) {
      if (err instanceof MailboxAuthError && !this.stopped && !this.remoteDeletionHandled) {
        const status = await checkAccountOrDeviceStatusOnRelay(
          this.identity,
          this.localDevice.mailboxId
        );
        if (status === 'account_deleted' || status === 'device_revoked') {
          this.triggerRemoteAccountDeletion(status);
        }
      }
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

  private async resolveGroupRecipients(group: GroupRecord): Promise<ContactRecord[]> {
    const resolved: ContactRecord[] = [];
    for (const member of group.members) {
      if (member.userId === this.identity.userId) continue;
      let contact = await getContact(member.userId);
      if (!contact && member.userPublicKeys) {
        const myPubKeys = {
          ed25519PublicKey: this.identity.ed25519PublicKey,
          mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
        };
        const safetyNumber = await computeSafetyNumber(myPubKeys, member.userPublicKeys);
        contact = {
          userId: member.userId,
          handle: member.handle,
          homeRelayUrl: member.homeRelayUrl,
          fullHandle: formatFullHandle(member.handle, member.homeRelayUrl),
          displayName: member.displayName || member.handle,
          avatarDataUrl: member.avatarDataUrl,
          userPublicKeys: member.userPublicKeys,
          safetyNumber,
          verified: false,
          deliveryToken: member.deliveryToken,
          devices: [],
          unreadCount: 0,
          createdAt: Date.now(),
        };
        await saveContact(contact);
      }
      if (contact) resolved.push(contact);
    }
    return resolved;
  }

  private async fanOutToTarget(
    target: ThreadTarget,
    content: DecryptedEnvelopeContent,
    messageId?: string
  ): Promise<void> {
    if (target.kind === 'saved_vault') return;
    if (target.kind === 'contact') {
      await this.queueEnvelope(target.contact, content, messageId);
      return;
    }
    const recipients = await this.resolveGroupRecipients(target.group);
    await Promise.all(
      recipients.map((c) => this.queueEnvelope(c, content, messageId).catch(() => {}))
    );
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

      // Silently ignore legacy call_* or path_probe_* envelopes from older/native clients
      // while keeping the Double Ratchet session cleanly synchronized.
      const rawKind = (inner.content as { kind?: string })?.kind || '';
      if (rawKind.startsWith('call_') || rawKind.startsWith('path_probe_')) {
        return;
      }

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
      const now = Date.now();

      if (content.kind === 'chat' || content.kind === 'media_offer') {
        const threadId = content.groupId || contact.userId;
        const isGroupMsg = Boolean(content.groupId);
        const isActive = this.activeThreadId === threadId;

        if (isGroupMsg) {
          const grp = await getGroup(threadId);
          // Enforce group membership & epoch forward secrecy
          if (!grp || !grp.members.some((m) => m.userId === contact!.userId)) {
            await saveContact(contact);
            return;
          }
          if (typeof content.groupEpoch === 'number' && content.groupEpoch < grp.epoch) {
            await saveContact(contact);
            return;
          }
        }

        const isVoice =
          content.kind === 'media_offer' && Boolean(content.media.voiceMeta);
        const mediaMeta: MediaAttachmentMeta | undefined =
          content.kind === 'media_offer'
            ? {
                ...content.media,
                transferState: 'available',
              }
            : undefined;

        const burnAfterSec = content.burnAfterSec;
        // Read-triggered burn timer: starts ticking only when the message is actively read
        const expiresAt =
          isActive && burnAfterSec && burnAfterSec > 0 && !content.viewOnce
            ? now + burnAfterSec * 1000
            : undefined;

        const msg: MessageRecord = {
          id: content.messageId,
          peerUserId: threadId,
          senderUserId: contact.userId,
          senderDisplayName: contact.displayName,
          direction: 'incoming',
          kind:
            content.kind === 'media_offer' ? (isVoice ? 'voice' : 'media') : 'text',
          text:
            content.kind === 'media_offer'
              ? content.caption || (isVoice ? 'Voice note' : content.media.fileName)
              : content.text,
          media: mediaMeta,
          replyTo: content.replyTo,
          burnAfterSec,
          expiresAt,
          silent: content.silent,
          viewOnce: content.viewOnce,
          unlockAt: content.unlockAt,
          forwarded: content.forwarded,
          mentions: content.kind === 'chat' ? content.mentions : undefined,
          cryptoMeta: {
            cipher: 'PQXDH + Double Ratchet (X25519 + ML-KEM-768 / AES-256-GCM)',
            deliveredAt: now,
            readAt: isActive ? now : undefined,
            senderDeviceId: inner.senderDeviceCert.deviceId,
          },
          status: isActive ? 'read' : 'delivered',
          timestamp: content.timestamp || now,
        };
        await saveMessage(msg);

        const previewText = content.viewOnce
          ? 'View-once secret'
          : content.unlockAt && content.unlockAt > now
            ? 'Time-locked capsule'
            : content.kind === 'media_offer'
              ? isVoice
                ? 'Voice note'
                : getMediaPreviewLabel(content.media.mimeType, content.media.fileName)
              : formatStickerAwarePreview(content.text);

        if (isGroupMsg) {
          await saveContact(contact);
          const grp = await getGroup(threadId);
          if (grp) {
            await saveGroup({
              ...grp,
              lastMessagePreview: `${contact.displayName}: ${previewText}`,
              lastMessageAt: msg.timestamp,
              unreadCount: isActive ? 0 : (grp.unreadCount || 0) + 1,
              updatedAt: now,
            });
            this.callbacks.onGroupsChanged();
          }
        } else {
          contact.lastMessagePreview = previewText;
          contact.lastMessageAt = msg.timestamp;
          contact.unreadCount = isActive ? 0 : (contact.unreadCount || 0) + 1;
          await saveContact(contact);
          this.callbacks.onContactsChanged();
        }

        this.callbacks.onMessageReceived(msg, contact, {
          isLiveDelivery,
          silent: Boolean(content.silent),
        });
        this.callbacks.onThreadUpdated(threadId);

        if (!isGroupMsg) {
          void this.queueEnvelope(contact, {
            kind: 'receipt',
            messageIds: [msg.id],
            receiptType: isActive && this.readReceiptsEnabled ? 'read' : 'delivered',
            timestamp: now,
          });
        }
      } else if (content.kind === 'receipt') {
        await saveContact(contact);
        const nextStatus = content.receiptType === 'read' ? 'read' : 'delivered';
        for (const msgId of content.messageIds) {
          await updateMessageStatus(msgId, nextStatus);
        }
        this.callbacks.onThreadUpdated(contact.userId);
      } else if (content.kind === 'typing') {
        const threadId = content.groupId || contact.userId;
        this.callbacks.onTypingChanged(threadId, content.isTyping, contact.displayName);
      } else if (content.kind === 'reaction') {
        await saveContact(contact);
        const msg = await getMessageById(content.messageId);
        if (msg) {
          const reactions: Record<string, string[]> = { ...(msg.reactions || {}) };
          const current = new Set(reactions[content.emoji] || []);
          if (content.action === 'add') current.add(contact.userId);
          else current.delete(contact.userId);
          if (current.size === 0) delete reactions[content.emoji];
          else reactions[content.emoji] = Array.from(current);
          await saveMessage({ ...msg, reactions });
          this.callbacks.onThreadUpdated(msg.peerUserId);
        }
      } else if (content.kind === 'message_edit') {
        await saveContact(contact);
        const msg = await getMessageById(content.messageId);
        if (msg && msg.senderUserId === contact.userId && !msg.deleted) {
          await saveMessage({
            ...msg,
            text: content.newText,
            editedAt: content.timestamp || now,
          });
          this.callbacks.onThreadUpdated(msg.peerUserId);
        }
      } else if (content.kind === 'message_delete') {
        await saveContact(contact);
        const msg = await getMessageById(content.messageId);
        if (msg && msg.senderUserId === contact.userId) {
          if (msg.media?.fileId) {
            await deleteLocalMediaBlob(msg.media.fileId).catch(() => {});
          }
          await saveMessage({
            ...msg,
            deleted: true,
            text: '',
            media: undefined,
            poll: undefined,
            pinned: false,
            reactions: undefined,
          });
          this.callbacks.onThreadUpdated(msg.peerUserId);
        }
      } else if (content.kind === 'timer_update') {
        const threadId = content.groupId || contact.userId;
        if (content.groupId) {
          await saveContact(contact);
          const grp = await getGroup(content.groupId);
          if (grp) {
            await saveGroup({ ...grp, defaultBurnAfterSec: content.burnAfterSec, updatedAt: now });
            this.callbacks.onGroupsChanged();
          }
        } else {
          contact.defaultBurnAfterSec = content.burnAfterSec;
          await saveContact(contact);
          this.callbacks.onContactsChanged();
        }
        const label =
          content.burnAfterSec > 0
            ? `${contact.displayName} set disappearing timer to ${formatBurnDurationLabel(content.burnAfterSec)} after reading`
            : `${contact.displayName} turned off disappearing messages`;
        await saveMessage({
          id: `sys_${now}_${toHex(randomBytes(4))}`,
          peerUserId: threadId,
          senderUserId: contact.userId,
          direction: 'incoming',
          kind: 'system',
          text: label,
          status: 'read',
          timestamp: content.timestamp || now,
        });
        this.callbacks.onThreadUpdated(threadId);
      } else if (content.kind === 'view_once_opened') {
        await saveContact(contact);
        const msg = await getMessageById(content.messageId);
        if (msg) {
          if (msg.media?.fileId) {
            await deleteLocalMediaBlob(msg.media.fileId).catch(() => {});
          }
          await saveMessage({
            ...msg,
            viewOnceConsumed: true,
            viewOnceOpenedAt: content.timestamp || now,
            text: msg.kind === 'text' ? '' : msg.text,
          });
          this.callbacks.onThreadUpdated(msg.peerUserId);
        }
      } else if (content.kind === 'checklist_toggle') {
        await saveContact(contact);
        const msg = await getMessageById(content.messageId);
        if (msg && !msg.deleted) {
          const checklistState = {
            ...(msg.checklistState || {}),
            [content.itemIndex]: content.checked,
          };
          await saveMessage({ ...msg, checklistState });
          this.callbacks.onThreadUpdated(msg.peerUserId);
        }
      } else if (content.kind === 'poll_create') {
        const threadId = content.groupId || contact.userId;
        const isActive = this.activeThreadId === threadId;
        const msg: MessageRecord = {
          id: content.messageId,
          peerUserId: threadId,
          senderUserId: contact.userId,
          senderDisplayName: contact.displayName,
          direction: 'incoming',
          kind: 'poll',
          text: content.question,
          silent: content.silent,
          burnAfterSec: content.burnAfterSec,
          expiresAt:
            isActive && content.burnAfterSec && content.burnAfterSec > 0
              ? now + content.burnAfterSec * 1000
              : undefined,
          poll: {
            pollId: content.pollId,
            question: content.question,
            options: content.options,
            multiSelect: content.multiSelect,
            anonymous: content.anonymous,
            closed: false,
            createdByUserId: contact.userId,
            votes: {},
          },
          cryptoMeta: {
            cipher: 'PQXDH + Double Ratchet (Zero-Knowledge Poll)',
            deliveredAt: now,
          },
          status: isActive ? 'read' : 'delivered',
          timestamp: content.timestamp || now,
        };
        await saveMessage(msg);
        if (content.groupId) {
          await saveContact(contact);
          const grp = await getGroup(content.groupId);
          if (grp) {
            await saveGroup({
              ...grp,
              lastMessagePreview: `${contact.displayName} created poll: ${content.question}`,
              lastMessageAt: msg.timestamp,
              unreadCount: isActive ? 0 : (grp.unreadCount || 0) + 1,
              updatedAt: now,
            });
            this.callbacks.onGroupsChanged();
          }
        } else {
          contact.lastMessagePreview = `Poll: ${content.question}`;
          contact.lastMessageAt = msg.timestamp;
          contact.unreadCount = isActive ? 0 : (contact.unreadCount || 0) + 1;
          await saveContact(contact);
          this.callbacks.onContactsChanged();
        }
        this.callbacks.onMessageReceived(msg, contact, {
          isLiveDelivery,
          silent: Boolean(content.silent),
        });
        this.callbacks.onThreadUpdated(threadId);
      } else if (content.kind === 'poll_vote') {
        await saveContact(contact);
        const msg = await getMessageById(content.messageId);
        if (msg?.poll && !msg.poll.closed) {
          const validIds = new Set(msg.poll.options.map((o) => o.id));
          const chosen = content.optionIds.filter((id) => validIds.has(id));
          const nextVotes = {
            ...msg.poll.votes,
            [contact.userId]: msg.poll.multiSelect ? chosen : chosen.slice(0, 1),
          };
          await saveMessage({ ...msg, poll: { ...msg.poll, votes: nextVotes } });
          this.callbacks.onThreadUpdated(msg.peerUserId);
        }
      } else if (content.kind === 'poll_close') {
        await saveContact(contact);
        const msg = await getMessageById(content.messageId);
        if (msg?.poll && msg.poll.createdByUserId === contact.userId) {
          await saveMessage({ ...msg, poll: { ...msg.poll, closed: true } });
          this.callbacks.onThreadUpdated(msg.peerUserId);
        }
      } else if (content.kind === 'pin_update') {
        await saveContact(contact);
        const msg = await getMessageById(content.messageId);
        if (msg && !msg.deleted) {
          await saveMessage({ ...msg, pinned: content.pinned });
          this.callbacks.onThreadUpdated(msg.peerUserId);
        }
      } else if (content.kind === 'group_create') {
        await saveContact(contact);
        const grp: GroupRecord = {
          groupId: content.groupId,
          name: content.name,
          description: content.description,
          epoch: content.epoch,
          epochKeyB64: content.epochKeyB64,
          adminUserIds: content.adminUserIds,
          members: content.members,
          defaultBurnAfterSec: content.burnAfterSec,
          unreadCount: 1,
          lastMessagePreview: `${contact.displayName} created the encrypted group`,
          lastMessageAt: content.timestamp || now,
          createdAt: content.timestamp || now,
          updatedAt: now,
        };
        await saveGroup(grp);
        await saveMessage({
          id: `sys_${now}_${toHex(randomBytes(4))}`,
          peerUserId: grp.groupId,
          senderUserId: contact.userId,
          direction: 'incoming',
          kind: 'system',
          text: `${contact.displayName} created "${grp.name}"`,
          status: 'read',
          timestamp: content.timestamp || now,
        });
        this.callbacks.onGroupsChanged();
        this.callbacks.onThreadUpdated(grp.groupId);
      } else if (content.kind === 'group_update') {
        await saveContact(contact);
        const existing = await getGroup(content.groupId);
        const stillMember = content.members.some((m) => m.userId === this.identity.userId);
        if (!stillMember) {
          await deleteGroup(content.groupId);
          this.callbacks.onGroupsChanged();
          return;
        }
        const updated: GroupRecord = {
          groupId: content.groupId,
          name: content.name,
          description: content.description,
          epoch: content.epoch,
          epochKeyB64: content.epochKeyB64,
          adminUserIds: content.adminUserIds,
          members: content.members,
          muted: existing?.muted,
          defaultBurnAfterSec: existing?.defaultBurnAfterSec,
          unreadCount: existing?.unreadCount ?? 0,
          lastMessagePreview: content.actionText,
          lastMessageAt: content.timestamp || now,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        await saveGroup(updated);
        await saveMessage({
          id: `sys_${now}_${toHex(randomBytes(4))}`,
          peerUserId: updated.groupId,
          senderUserId: contact.userId,
          direction: 'incoming',
          kind: 'system',
          text: content.actionText,
          status: 'read',
          timestamp: content.timestamp || now,
        });
        this.callbacks.onGroupsChanged();
        this.callbacks.onThreadUpdated(updated.groupId);
      } else if (content.kind === 'group_leave') {
        await saveContact(contact);
        const existing = await getGroup(content.groupId);
        if (existing) {
          const nextMembers = existing.members.filter((m) => m.userId !== contact!.userId);
          await saveGroup({
            ...existing,
            members: nextMembers,
            lastMessagePreview: `${contact.displayName} left the group`,
            lastMessageAt: content.timestamp || now,
            updatedAt: now,
          });
          await saveMessage({
            id: `sys_${now}_${toHex(randomBytes(4))}`,
            peerUserId: existing.groupId,
            senderUserId: contact.userId,
            direction: 'incoming',
            kind: 'system',
            text: `${contact.displayName} left the group`,
            status: 'read',
            timestamp: content.timestamp || now,
          });
          this.callbacks.onGroupsChanged();
          this.callbacks.onThreadUpdated(existing.groupId);
        }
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

  /* ------------------------------------------------------------------------ */
  /*  Public Outbound Messaging Operations (Waves 1–4)                        */
  /* ------------------------------------------------------------------------ */

  public async sendTextMessage(
    target: ThreadTarget,
    text: string,
    opts: SendMessageOptions = {}
  ): Promise<MessageRecord> {
    const trimmed = text.trim();
    const messageId = `msg_${Date.now()}_${toHex(randomBytes(6))}`;
    const now = Date.now();
    const threadId =
      target.kind === 'saved_vault'
        ? SAVED_VAULT_PEER_ID
        : target.kind === 'group'
          ? target.group.groupId
          : target.contact.userId;

    const effectiveBurn =
      opts.burnAfterSec !== undefined
        ? opts.burnAfterSec
        : target.kind === 'contact'
          ? target.contact.defaultBurnAfterSec
          : target.kind === 'group'
            ? target.group.defaultBurnAfterSec
            : undefined;

    const msg: MessageRecord = {
      id: messageId,
      peerUserId: threadId,
      senderUserId: this.identity.userId,
      senderDisplayName: this.identity.displayName,
      direction: 'outgoing',
      kind: 'text',
      text: trimmed,
      replyTo: opts.replyTo,
      burnAfterSec: effectiveBurn && effectiveBurn > 0 ? effectiveBurn : undefined,
      expiresAt:
        target.kind === 'saved_vault' && effectiveBurn && effectiveBurn > 0
          ? now + effectiveBurn * 1000
          : undefined,
      silent: opts.silent,
      viewOnce: opts.viewOnce,
      unlockAt: opts.unlockAt,
      forwarded: opts.forwarded,
      mentions: opts.mentions,
      cryptoMeta: {
        cipher:
          target.kind === 'saved_vault'
            ? 'Local Vault AES-256-GCM (Non-Exportable Key)'
            : 'PQXDH + Double Ratchet (X25519 + ML-KEM-768 / AES-256-GCM)',
        storedAt: target.kind === 'saved_vault' ? now : undefined,
        senderDeviceId: this.localDevice.deviceId,
      },
      status: target.kind === 'saved_vault' ? 'read' : 'queued',
      timestamp: now,
    };

    await saveMessage(msg);
    const preview = opts.viewOnce
      ? 'View-once secret'
      : opts.unlockAt && opts.unlockAt > now
        ? 'Time-locked capsule'
        : formatStickerAwarePreview(trimmed);

    if (target.kind === 'contact') {
      await saveContact({
        ...target.contact,
        lastMessagePreview: preview,
        lastMessageAt: now,
      });
      this.callbacks.onContactsChanged();
    } else if (target.kind === 'group') {
      await saveGroup({
        ...target.group,
        lastMessagePreview: `You: ${preview}`,
        lastMessageAt: now,
        updatedAt: now,
      });
      this.callbacks.onGroupsChanged();
    }

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(
        target,
        {
          kind: 'chat',
          messageId,
          text: trimmed,
          timestamp: now,
          replyTo: opts.replyTo,
          burnAfterSec: msg.burnAfterSec,
          silent: opts.silent,
          viewOnce: opts.viewOnce,
          unlockAt: opts.unlockAt,
          forwarded: opts.forwarded,
          groupId: target.kind === 'group' ? target.group.groupId : undefined,
          groupEpoch: target.kind === 'group' ? target.group.epoch : undefined,
          mentions: opts.mentions,
        },
        messageId
      );
    }

    this.callbacks.onThreadUpdated(threadId);
    return msg;
  }

  public async sendMediaOfferMessage(
    target: ThreadTarget,
    prepared: Omit<MediaAttachmentMeta, 'transferState'>,
    caption?: string,
    opts: SendMessageOptions = {}
  ): Promise<MessageRecord> {
    const messageId = `med_${Date.now()}_${toHex(randomBytes(6))}`;
    const now = Date.now();
    const isVoice = Boolean(prepared.voiceMeta);
    const threadId =
      target.kind === 'saved_vault'
        ? SAVED_VAULT_PEER_ID
        : target.kind === 'group'
          ? target.group.groupId
          : target.contact.userId;

    const effectiveBurn =
      opts.burnAfterSec !== undefined
        ? opts.burnAfterSec
        : target.kind === 'contact'
          ? target.contact.defaultBurnAfterSec
          : target.kind === 'group'
            ? target.group.defaultBurnAfterSec
            : undefined;

    const msg: MessageRecord = {
      id: messageId,
      peerUserId: threadId,
      senderUserId: this.identity.userId,
      senderDisplayName: this.identity.displayName,
      direction: 'outgoing',
      kind: isVoice ? 'voice' : 'media',
      text: caption?.trim() || (isVoice ? 'Voice note' : prepared.fileName),
      media: {
        ...prepared,
        transferState: target.kind === 'saved_vault' ? 'downloaded' : 'hosted_on_sender',
      },
      replyTo: opts.replyTo,
      burnAfterSec: effectiveBurn && effectiveBurn > 0 ? effectiveBurn : undefined,
      silent: opts.silent,
      viewOnce: opts.viewOnce,
      unlockAt: opts.unlockAt,
      forwarded: opts.forwarded,
      cryptoMeta: {
        cipher:
          target.kind === 'saved_vault'
            ? 'Local Vault AES-256-GCM'
            : 'PQXDH + Ephemeral AES-256-GCM Media Stream',
        senderDeviceId: this.localDevice.deviceId,
      },
      status: target.kind === 'saved_vault' ? 'read' : 'queued',
      timestamp: now,
    };

    await saveMessage(msg);
    const preview = opts.viewOnce
      ? 'View-once media'
      : isVoice
        ? 'Voice note'
        : getMediaPreviewLabel(prepared.mimeType, prepared.fileName);

    if (target.kind === 'contact') {
      await saveContact({
        ...target.contact,
        lastMessagePreview: preview,
        lastMessageAt: now,
      });
      this.callbacks.onContactsChanged();
    } else if (target.kind === 'group') {
      await saveGroup({
        ...target.group,
        lastMessagePreview: `You: ${preview}`,
        lastMessageAt: now,
        updatedAt: now,
      });
      this.callbacks.onGroupsChanged();
    }

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(
        target,
        {
          kind: 'media_offer',
          messageId,
          caption: caption?.trim() || undefined,
          media: prepared,
          timestamp: now,
          replyTo: opts.replyTo,
          burnAfterSec: msg.burnAfterSec,
          silent: opts.silent,
          viewOnce: opts.viewOnce,
          unlockAt: opts.unlockAt,
          forwarded: opts.forwarded,
          groupId: target.kind === 'group' ? target.group.groupId : undefined,
          groupEpoch: target.kind === 'group' ? target.group.epoch : undefined,
        },
        messageId
      );
    }

    this.callbacks.onThreadUpdated(threadId);
    return msg;
  }

  public async sendTyping(target: ThreadTarget, isTyping: boolean): Promise<void> {
    if (target.kind === 'saved_vault') return;
    const payload: DecryptedEnvelopeContent = {
      kind: 'typing',
      isTyping,
      groupId: target.kind === 'group' ? target.group.groupId : undefined,
      timestamp: Date.now(),
    };
    if (target.kind === 'contact') {
      await this.deliverContentToContact(target.contact, payload).catch(() => {});
    } else {
      const recipients = await this.resolveGroupRecipients(target.group);
      await Promise.all(
        recipients.map((c) => this.deliverContentToContact(c, payload).catch(() => {}))
      );
    }
  }

  public async sendReaction(
    target: ThreadTarget,
    messageId: string,
    emoji: string
  ): Promise<void> {
    const msg = await getMessageById(messageId);
    if (!msg) return;
    const reactions: Record<string, string[]> = { ...(msg.reactions || {}) };
    const current = new Set(reactions[emoji] || []);
    const action: 'add' | 'remove' = current.has(this.identity.userId) ? 'remove' : 'add';
    if (action === 'add') current.add(this.identity.userId);
    else current.delete(this.identity.userId);
    if (current.size === 0) delete reactions[emoji];
    else reactions[emoji] = Array.from(current);

    await saveMessage({ ...msg, reactions });
    this.callbacks.onThreadUpdated(msg.peerUserId);

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(target, {
        kind: 'reaction',
        messageId,
        emoji,
        action,
        groupId: target.kind === 'group' ? target.group.groupId : undefined,
        timestamp: Date.now(),
      });
    }
  }

  public async sendMessageEdit(
    target: ThreadTarget,
    messageId: string,
    newText: string
  ): Promise<void> {
    const trimmed = newText.trim();
    if (!trimmed) return;
    const msg = await getMessageById(messageId);
    if (!msg || msg.senderUserId !== this.identity.userId || msg.deleted) return;
    const now = Date.now();
    await saveMessage({ ...msg, text: trimmed, editedAt: now });
    this.callbacks.onThreadUpdated(msg.peerUserId);

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(target, {
        kind: 'message_edit',
        messageId,
        newText: trimmed,
        groupId: target.kind === 'group' ? target.group.groupId : undefined,
        timestamp: now,
      });
    }
  }

  public async deleteMessage(
    target: ThreadTarget,
    messageId: string,
    forEveryone: boolean
  ): Promise<void> {
    const msg = await getMessageById(messageId);
    if (!msg) return;

    if (!forEveryone || target.kind === 'saved_vault') {
      await deleteMessageById(messageId);
      this.callbacks.onThreadUpdated(msg.peerUserId);
      return;
    }

    if (msg.media?.fileId) {
      await deleteLocalMediaBlob(msg.media.fileId).catch(() => {});
    }
    await saveMessage({
      ...msg,
      deleted: true,
      text: '',
      media: undefined,
      poll: undefined,
      pinned: false,
      reactions: undefined,
    });
    this.callbacks.onThreadUpdated(msg.peerUserId);

    await this.fanOutToTarget(target, {
      kind: 'message_delete',
      messageId,
      groupId: target.kind === 'group' ? target.group.groupId : undefined,
      timestamp: Date.now(),
    });
  }

  public async setBurnTimer(target: ThreadTarget, burnAfterSec: number): Promise<void> {
    const now = Date.now();
    const threadId =
      target.kind === 'saved_vault'
        ? SAVED_VAULT_PEER_ID
        : target.kind === 'group'
          ? target.group.groupId
          : target.contact.userId;

    if (target.kind === 'contact') {
      await saveContact({ ...target.contact, defaultBurnAfterSec: burnAfterSec });
      this.callbacks.onContactsChanged();
    } else if (target.kind === 'group') {
      await saveGroup({ ...target.group, defaultBurnAfterSec: burnAfterSec, updatedAt: now });
      this.callbacks.onGroupsChanged();
    }

    const label =
      burnAfterSec > 0
        ? `You set disappearing timer to ${formatBurnDurationLabel(burnAfterSec)} after reading`
        : 'You turned off disappearing messages';

    await saveMessage({
      id: `sys_${now}_${toHex(randomBytes(4))}`,
      peerUserId: threadId,
      senderUserId: this.identity.userId,
      direction: 'outgoing',
      kind: 'system',
      text: label,
      status: 'read',
      timestamp: now,
    });
    this.callbacks.onThreadUpdated(threadId);

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(target, {
        kind: 'timer_update',
        burnAfterSec,
        groupId: target.kind === 'group' ? target.group.groupId : undefined,
        timestamp: now,
      });
    }
  }

  public async markViewOnceConsumed(target: ThreadTarget, messageId: string): Promise<void> {
    const msg = await getMessageById(messageId);
    if (!msg || msg.viewOnceConsumed) return;
    if (msg.media?.fileId) {
      await deleteLocalMediaBlob(msg.media.fileId).catch(() => {});
    }
    const now = Date.now();
    await saveMessage({
      ...msg,
      viewOnceConsumed: true,
      viewOnceOpenedAt: now,
      text: msg.kind === 'text' ? '' : msg.text,
    });
    this.callbacks.onThreadUpdated(msg.peerUserId);

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(target, {
        kind: 'view_once_opened',
        messageId,
        groupId: target.kind === 'group' ? target.group.groupId : undefined,
        timestamp: now,
      });
    }
  }

  public async toggleChecklistItem(
    target: ThreadTarget,
    messageId: string,
    itemIndex: number,
    checked: boolean
  ): Promise<void> {
    const msg = await getMessageById(messageId);
    if (!msg || msg.deleted) return;
    const checklistState = { ...(msg.checklistState || {}), [itemIndex]: checked };
    await saveMessage({ ...msg, checklistState });
    this.callbacks.onThreadUpdated(msg.peerUserId);

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(target, {
        kind: 'checklist_toggle',
        messageId,
        itemIndex,
        checked,
        groupId: target.kind === 'group' ? target.group.groupId : undefined,
        timestamp: Date.now(),
      });
    }
  }

  public async sendPoll(
    target: ThreadTarget,
    params: {
      question: string;
      options: string[];
      multiSelect: boolean;
      anonymous: boolean;
      silent?: boolean;
      burnAfterSec?: number;
    }
  ): Promise<MessageRecord> {
    const now = Date.now();
    const messageId = `pol_${now}_${toHex(randomBytes(6))}`;
    const pollId = `poll_${toHex(randomBytes(6))}`;
    const threadId =
      target.kind === 'saved_vault'
        ? SAVED_VAULT_PEER_ID
        : target.kind === 'group'
          ? target.group.groupId
          : target.contact.userId;

    const options: PollOption[] = params.options
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 8)
      .map((text, idx) => ({ id: `opt_${idx}_${toHex(randomBytes(2))}`, text }));

    const msg: MessageRecord = {
      id: messageId,
      peerUserId: threadId,
      senderUserId: this.identity.userId,
      senderDisplayName: this.identity.displayName,
      direction: 'outgoing',
      kind: 'poll',
      text: params.question.trim(),
      silent: params.silent,
      burnAfterSec: params.burnAfterSec && params.burnAfterSec > 0 ? params.burnAfterSec : undefined,
      poll: {
        pollId,
        question: params.question.trim(),
        options,
        multiSelect: params.multiSelect,
        anonymous: params.anonymous,
        closed: false,
        createdByUserId: this.identity.userId,
        votes: {},
      },
      cryptoMeta: {
        cipher: 'PQXDH + Double Ratchet (Zero-Knowledge Poll)',
        senderDeviceId: this.localDevice.deviceId,
      },
      status: target.kind === 'saved_vault' ? 'read' : 'queued',
      timestamp: now,
    };

    await saveMessage(msg);
    if (target.kind === 'contact') {
      await saveContact({
        ...target.contact,
        lastMessagePreview: `Poll: ${msg.text}`,
        lastMessageAt: now,
      });
      this.callbacks.onContactsChanged();
    } else if (target.kind === 'group') {
      await saveGroup({
        ...target.group,
        lastMessagePreview: `You created poll: ${msg.text}`,
        lastMessageAt: now,
        updatedAt: now,
      });
      this.callbacks.onGroupsChanged();
    }

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(
        target,
        {
          kind: 'poll_create',
          messageId,
          pollId,
          question: msg.text,
          options,
          multiSelect: params.multiSelect,
          anonymous: params.anonymous,
          groupId: target.kind === 'group' ? target.group.groupId : undefined,
          burnAfterSec: msg.burnAfterSec,
          silent: params.silent,
          timestamp: now,
        },
        messageId
      );
    }

    this.callbacks.onThreadUpdated(threadId);
    return msg;
  }

  public async votePoll(
    target: ThreadTarget,
    messageId: string,
    optionIds: string[]
  ): Promise<void> {
    const msg = await getMessageById(messageId);
    if (!msg?.poll || msg.poll.closed) return;
    const chosen = msg.poll.multiSelect ? optionIds : optionIds.slice(0, 1);
    const nextVotes = {
      ...msg.poll.votes,
      [this.identity.userId]: chosen,
    };
    await saveMessage({ ...msg, poll: { ...msg.poll, votes: nextVotes } });
    this.callbacks.onThreadUpdated(msg.peerUserId);

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(target, {
        kind: 'poll_vote',
        messageId,
        pollId: msg.poll.pollId,
        optionIds: chosen,
        groupId: target.kind === 'group' ? target.group.groupId : undefined,
        timestamp: Date.now(),
      });
    }
  }

  public async closePoll(target: ThreadTarget, messageId: string): Promise<void> {
    const msg = await getMessageById(messageId);
    if (!msg?.poll || msg.poll.closed || msg.poll.createdByUserId !== this.identity.userId) return;
    await saveMessage({ ...msg, poll: { ...msg.poll, closed: true } });
    this.callbacks.onThreadUpdated(msg.peerUserId);

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(target, {
        kind: 'poll_close',
        messageId,
        pollId: msg.poll.pollId,
        groupId: target.kind === 'group' ? target.group.groupId : undefined,
        timestamp: Date.now(),
      });
    }
  }

  public async togglePinMessage(target: ThreadTarget, messageId: string): Promise<void> {
    const msg = await getMessageById(messageId);
    if (!msg || msg.deleted) return;
    const nextPinned = !msg.pinned;

    // Enforce max 3 pinned messages per thread (unpin oldest if exceeding 3)
    if (nextPinned) {
      const threadMsgs = await listMessages(msg.peerUserId);
      const pinned = threadMsgs
        .filter((m) => m.pinned && m.id !== msg.id)
        .sort((a, b) => a.timestamp - b.timestamp);
      if (pinned.length >= 3) {
        const oldest = pinned[0];
        await saveMessage({ ...oldest, pinned: false });
      }
    }

    await saveMessage({ ...msg, pinned: nextPinned });
    this.callbacks.onThreadUpdated(msg.peerUserId);

    if (target.kind !== 'saved_vault') {
      await this.fanOutToTarget(target, {
        kind: 'pin_update',
        messageId,
        pinned: nextPinned,
        groupId: target.kind === 'group' ? target.group.groupId : undefined,
        timestamp: Date.now(),
      });
    }
  }

  public async toggleStarMessage(messageId: string): Promise<void> {
    const msg = await getMessageById(messageId);
    if (!msg || msg.deleted) return;
    await saveMessage({ ...msg, starred: !msg.starred });
    this.callbacks.onThreadUpdated(msg.peerUserId);
  }

  /* ------------------------------------------------------------------------ */
  /*  Federated Encrypted Group Management (Pairwise PQXDH + Epoch Keys)      */
  /* ------------------------------------------------------------------------ */

  public async createFederatedGroup(params: {
    name: string;
    description?: string;
    memberContacts: ContactRecord[];
  }): Promise<GroupRecord> {
    const now = Date.now();
    const groupId = `grp_${now}_${toHex(randomBytes(6))}`;
    const epochKeyB64 = toBase64(randomBytes(32));

    const selfMember: GroupMemberRef = {
      userId: this.identity.userId,
      handle: this.identity.handle,
      homeRelayUrl: this.identity.homeRelayUrl,
      displayName: this.identity.displayName,
      avatarDataUrl: this.identity.avatarDataUrl,
      userPublicKeys: {
        ed25519PublicKey: this.identity.ed25519PublicKey,
        mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
      },
      deliveryToken: this.identity.accessKey,
    };

    const otherMembers: GroupMemberRef[] = params.memberContacts
      .filter((c) => c.userId !== this.identity.userId)
      .map((c) => ({
        userId: c.userId,
        handle: c.handle,
        homeRelayUrl: c.homeRelayUrl,
        displayName: c.displayName,
        avatarDataUrl: c.avatarDataUrl,
        userPublicKeys: c.userPublicKeys,
        deliveryToken: c.deliveryToken,
      }));

    const members = [selfMember, ...otherMembers];
    const group: GroupRecord = {
      groupId,
      name: params.name.trim(),
      description: params.description?.trim() || undefined,
      epoch: 1,
      epochKeyB64,
      adminUserIds: [this.identity.userId],
      members,
      unreadCount: 0,
      lastMessagePreview: 'Encrypted group created',
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await saveGroup(group);
    await saveMessage({
      id: `sys_${now}_${toHex(randomBytes(4))}`,
      peerUserId: groupId,
      senderUserId: this.identity.userId,
      direction: 'outgoing',
      kind: 'system',
      text: `You created "${group.name}" with ${members.length} members`,
      status: 'read',
      timestamp: now,
    });

    await Promise.all(
      params.memberContacts.map((c) =>
        this.queueEnvelope(c, {
          kind: 'group_create',
          groupId,
          name: group.name,
          description: group.description,
          epoch: 1,
          epochKeyB64,
          adminUserIds: group.adminUserIds,
          members,
          timestamp: now,
        }).catch(() => {})
      )
    );

    this.callbacks.onGroupsChanged();
    this.callbacks.onThreadUpdated(groupId);
    return group;
  }

  public async updateFederatedGroup(
    group: GroupRecord,
    updates: {
      name?: string;
      description?: string;
      addContact?: ContactRecord;
      removeUserId?: string;
    }
  ): Promise<GroupRecord> {
    const now = Date.now();
    let nextMembers = [...group.members];
    let actionText = `${this.identity.displayName} updated group settings`;

    if (updates.addContact && !nextMembers.some((m) => m.userId === updates.addContact!.userId)) {
      const c = updates.addContact;
      nextMembers.push({
        userId: c.userId,
        handle: c.handle,
        homeRelayUrl: c.homeRelayUrl,
        displayName: c.displayName,
        avatarDataUrl: c.avatarDataUrl,
        userPublicKeys: c.userPublicKeys,
        deliveryToken: c.deliveryToken,
      });
      actionText = `${this.identity.displayName} added ${c.displayName}`;
    }

    if (updates.removeUserId) {
      const removed = nextMembers.find((m) => m.userId === updates.removeUserId);
      nextMembers = nextMembers.filter((m) => m.userId !== updates.removeUserId);
      actionText = `${this.identity.displayName} removed ${removed?.displayName || 'a member'}`;
    }

    const nextName = updates.name?.trim() || group.name;
    if (updates.name && updates.name.trim() !== group.name) {
      actionText = `${this.identity.displayName} renamed group to "${nextName}"`;
    }

    // Rotate 256-bit group epoch key on any membership or metadata change
    const nextEpoch = group.epoch + 1;
    const nextEpochKeyB64 = toBase64(randomBytes(32));

    const updated: GroupRecord = {
      ...group,
      name: nextName,
      description: updates.description !== undefined ? updates.description : group.description,
      epoch: nextEpoch,
      epochKeyB64: nextEpochKeyB64,
      members: nextMembers,
      lastMessagePreview: actionText,
      lastMessageAt: now,
      updatedAt: now,
    };

    await saveGroup(updated);
    await saveMessage({
      id: `sys_${now}_${toHex(randomBytes(4))}`,
      peerUserId: updated.groupId,
      senderUserId: this.identity.userId,
      direction: 'outgoing',
      kind: 'system',
      text: actionText,
      status: 'read',
      timestamp: now,
    });

    const recipients = await this.resolveGroupRecipients(updated);
    await Promise.all(
      recipients.map((c) =>
        this.queueEnvelope(c, {
          kind: 'group_update',
          groupId: updated.groupId,
          name: updated.name,
          description: updated.description,
          epoch: updated.epoch,
          epochKeyB64: updated.epochKeyB64,
          adminUserIds: updated.adminUserIds,
          members: updated.members,
          actionText,
          timestamp: now,
        }).catch(() => {})
      )
    );

    this.callbacks.onGroupsChanged();
    this.callbacks.onThreadUpdated(updated.groupId);
    return updated;
  }

  public async leaveFederatedGroup(group: GroupRecord): Promise<void> {
    const recipients = await this.resolveGroupRecipients(group);
    await Promise.all(
      recipients.map((c) =>
        this.queueEnvelope(c, {
          kind: 'group_leave',
          groupId: group.groupId,
          timestamp: Date.now(),
        }).catch(() => {})
      )
    );
    await deleteGroup(group.groupId);
    this.callbacks.onGroupsChanged();
  }

  public async sendMediaSignal(
    contact: ContactRecord,
    signal: MediaSignal,
    opts?: { direct?: boolean }
  ): Promise<void> {
    if (opts?.direct) {
      await this.deliverContentToContact(contact, signal);
      return;
    }
    if (signal.kind === 'media_ack') {
      await this.queueEnvelope(contact, signal);
    } else {
      await this.deliverContentToContact(contact, signal);
    }
  }

  public async sendReadReceipt(contact: ContactRecord, messageIds: string[]): Promise<void> {
    if (!this.readReceiptsEnabled || messageIds.length === 0) return;
    await this.queueEnvelope(contact, {
      kind: 'receipt',
      messageIds,
      receiptType: 'read',
      timestamp: Date.now(),
    });
  }

  /**
   * Starts read-triggered burn countdowns for any unread incoming messages with burnAfterSec
   * when the user opens a thread.
   */
  public async activateBurnTimersOnRead(threadId: string): Promise<boolean> {
    const msgs = await listMessages(threadId);
    const now = Date.now();
    let changed = false;
    for (const msg of msgs) {
      if (
        msg.direction === 'incoming' &&
        msg.burnAfterSec &&
        msg.burnAfterSec > 0 &&
        !msg.expiresAt &&
        !msg.viewOnce
      ) {
        await saveMessage({
          ...msg,
          status: 'read',
          expiresAt: now + msg.burnAfterSec * 1000,
        });
        changed = true;
      }
    }
    if (changed) this.callbacks.onThreadUpdated(threadId);
    return changed;
  }

  private async queueEnvelope(
    contact: ContactRecord,
    content: DecryptedEnvelopeContent,
    messageId?: string
  ): Promise<void> {
    const outboxItem: OutboxRecord = {
      id: `out_${Date.now()}_${toHex(randomBytes(6))}`,
      messageId,
      targetUserId: contact.userId,
      targetHandle: contact.handle,
      targetRelayUrl: contact.homeRelayUrl,
      priority: 'normal',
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
          await this.deliverContentToContact(contact, item.content);
          await deleteOutboxItem(item.id);
          if (item.messageId) {
            const updated = await updateMessageStatus(item.messageId, 'stored');
            this.callbacks.onThreadUpdated(updated?.peerUserId || contact.userId);
          }
        } catch {
          const attempts = item.attempts + 1;
          if (attempts >= 12) {
            await deleteOutboxItem(item.id);
            if (item.messageId) {
              const updated = await updateMessageStatus(item.messageId, 'failed');
              this.callbacks.onThreadUpdated(updated?.peerUserId || contact.userId);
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
          bundleCache
        );
        deliveredAtLeastOne = true;
      } catch (err) {
        const errObj = err instanceof Error ? err : new Error(String(err || 'delivery_failed'));
        lastError = errObj;
        const msg = errObj.message;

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
              priority: 'normal',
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
    prefetchedBundle: RemoteUserBundle | null
  ): Promise<void> {
    return this.withSendQueue(targetMailboxId, async () => {
      const envelopeId = `env_${Date.now()}_${toHex(randomBytes(6))}`;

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
          priority: 'normal',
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
        priority: 'normal',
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

  public async getAllGroups(): Promise<GroupRecord[]> {
    return listGroups();
  }
}
