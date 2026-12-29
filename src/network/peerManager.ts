import type {
  ActiveFileTransfer,
  AnyContactInvitePayload,
  CallState,
  CompactContactInviteQR,
  CompactDeviceLinkQR,
  DataChannelPacket,
  DecryptedMessage,
  DevicePublicKeyBundle,
  DeviceRecord,
  LocalDeviceSecrets,
  SignalingPayload,
  UserIdentitySecrets,
  UserPublicKeyBundle,
  UserRecord,
} from '../types/protocol';
import {
  computeSafetyNumber,
  computeUserPublicKeyHash,
  fromBase64,
  randomBytes,
  signChallengeEd25519,
  signDeviceCertificate,
  toBase64,
  verifyChallengeEd25519,
  verifyDeviceCertificate,
} from '../crypto/pqIdentity';
import {
  createInitiatorHandshake,
  decryptChannelPacket,
  derivePairwiseSecret,
  encryptChannelPacket,
  finalizeInitiatorHandshake,
  respondToHybridHandshake,
  type HybridSessionKeys,
  type InitiatorHandshakeState,
} from '../crypto/pqHandshake';
import {
  DEFAULT_RELAY_URL,
  PLACEHOLDER_RELAY_URL,
  deleteContact,
  getAllDevices,
  getAllUsers,
  getPendingOutgoingMessages,
  getSetting,
  loadDecryptedFile,
  saveEncryptedFile,
  saveEncryptedMessage,
  setDeviceOnlineState,
  setSetting,
  updateMessageStatus,
  upsertDevice,
  upsertUser,
} from '../storage/db';
import {
  BlindSignalingClient,
  normalizeRelayUrl,
  type RelayConnectionState,
} from './signaling';
import { ChunkedFileTransferEngine } from './fileTransfer';

const PENDING_INVITE_SECRETS_KEY = 'pendingInviteSecrets';
const MAX_PENDING_INVITE_SECRETS = 20;
const RELAY_FILE_CHUNK_SIZE = 32 * 1024; // 32 KB chunks for double-encrypted blind relay file fallback
export const MAX_RELAY_FILE_BYTES = 5 * 1024 * 1024; // 5 MB max over cellular/NAT relay; unlimited over direct P2P

export type PeerTransportMode = 'direct-mesh' | 'webrtc-p2p' | 'pq-relay' | 'offline';

interface InboundRelayFile {
  fileId: string;
  msgId: string;
  chatUserId: string;
  senderUserId: string;
  senderDeviceId: string;
  fileName: string;
  mimeType: string;
  size: number;
  totalChunks: number;
  fileSha256: string;
  chunks: Array<Uint8Array | null>;
  receivedCount: number;
  receivedBytes: number;
  startedAt: number;
}

interface PeerConnectionEntry {
  peerUserId: string;
  peerDeviceId: string;
  peerDeviceLabel: string;
  peerOs: string;
  secretB64: string;
  roomHash: string;
  pc: RTCPeerConnection;
  chatChannel: RTCDataChannel | null;
  fileChannel: RTCDataChannel | null;
  handshakeState: InitiatorHandshakeState | null;
  keys: HybridSessionKeys | null;
  isDirectMesh: boolean;
  connected: boolean;
  relayConfirmed: boolean;
  createdAt: number;
  lastSeenAt: number;
  pendingIce: RTCIceCandidateInit[];
}

export interface PeerManagerEvents {
  onRelayState?: (state: RelayConnectionState) => void;
  onRosterUpdated?: () => void;
  onMessage?: (message: DecryptedMessage) => void;
  onReceipt?: (msgId: string, status: 'delivered' | 'read', byDevice: string) => void;
  onFileTransferProgress?: (transfer: ActiveFileTransfer) => void;
  onCallStateChange?: (callState: CallState) => void;
  onMediaStreamsChange?: (localStream: MediaStream | null, remoteStream: MediaStream | null) => void;
  onDeviceLinked?: (deviceLabel: string) => void;
}

/**
 * Inspect ICE candidate string to prioritize Tailscale CGNAT (100.64.0.0/10),
 * Tailscale IPv6 (fd7a:115c:a1e0::), and RFC1918 LAN IPs over public/relay candidates.
 */
function isDirectMeshCandidate(candidateStr: string): boolean {
  if (!candidateStr) return false;
  // Tailscale IPv4 CGNAT: 100.64.0.0 – 100.127.255.255
  const cgnatMatch = candidateStr.match(/\b100\.(\d{1,3})\.\d{1,3}\.\d{1,3}\b/);
  if (cgnatMatch) {
    const secondOctet = Number(cgnatMatch[1]);
    if (secondOctet >= 64 && secondOctet <= 127) return true;
  }
  // Tailscale IPv6 ULA
  if (/fd7a:115c:a1e0:/i.test(candidateStr)) return true;
  // RFC1918 LAN IPs & mDNS .local host candidates
  if (
    /\b192\.168\.\d{1,3}\.\d{1,3}\b/.test(candidateStr) ||
    /\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(candidateStr) ||
    /\b172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}\b/.test(candidateStr) ||
    /\.local\b/.test(candidateStr) ||
    /\btyp host\b/.test(candidateStr)
  ) {
    return true;
  }
  return false;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    // Lightweight public STUN fallback; direct Tailscale/LAN host candidates are prioritized first
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 4,
};

/**
 * MeshVault Multi-Device WebRTC PeerManager
 *
 * Orchestrates:
 * - Blind signaling presence & hybrid X25519 + ML-KEM-768 handshakes
 * - Multi-device fan-out messaging & own-device shadow sync
 * - Cross-device read-receipt synchronization
 * - Simultaneous ringing & first-to-answer call claiming
 * - Optional Strict PQ Call Mode via WebRTC Encoded Transform Web Worker
 * - 64 KB chunked encrypted P2P file transfers
 * - Cross-signed Device Linking ("Add My Device")
 */
export class MeshPeerManager {
  public readonly signaling: BlindSignalingClient;
  public readonly fileEngine: ChunkedFileTransferEngine;

  private identity: UserIdentitySecrets;
  private localDevice: LocalDeviceSecrets;
  private events: PeerManagerEvents;

  private peers = new Map<string, PeerConnectionEntry>(); // keyed by peerDeviceId
  private earlyIceBuffer = new Map<string, RTCIceCandidateInit[]>(); // keyed by fromDeviceId
  private initiatingPeers = new Set<string>(); // prevents duplicate concurrent offers to same device
  private flushingPeers = new Set<string>(); // prevents concurrent outbox flushes per device
  private lastResetSentAt = new Map<string, number>(); // throttles pq_session_reset per device
  private inboundRelayFiles = new Map<string, InboundRelayFile>();
  private presenceTimer: number | null = null;
  private livenessTimer: number | null = null;
  private deliveryRetryTimer: number | null = null;
  private pendingLinkToken: { token: string; challenge: string; expiresAt: number } | null = null;
  private handleOnlineEvent: (() => void) | null = null;
  private handleVisibilityEvent: (() => void) | null = null;
  private handleWakeEvent: (() => void) | null = null;

  // Voice / Video Call state
  private callState: CallState = { phase: 'idle' };
  private callPc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private mediaWorker: Worker | null = null;
  private activeCallPeerDeviceId: string | null = null;
  private pendingCallIce: RTCIceCandidateInit[] = [];

  constructor(
    identity: UserIdentitySecrets,
    localDevice: LocalDeviceSecrets,
    relayUrl: string,
    events: PeerManagerEvents
  ) {
    this.identity = identity;
    this.localDevice = localDevice;
    this.events = events;

    this.signaling = new BlindSignalingClient(relayUrl);
    this.signaling.onStateChange((state) => {
      this.events.onRelayState?.(state);
      // Immediately subscribe & announce presence whenever WebSocket finishes connecting/reconnecting
      if (state === 'connected') {
        void this.subscribeAllTopics().then(() => this.broadcastPresence(true));
      } else {
        this.events.onRosterUpdated?.();
      }
    });
    this.signaling.onMessage((payload, secret) => {
      void this.handleSignalingPayload(payload, secret);
    });

    this.fileEngine = new ChunkedFileTransferEngine({
      onProgress: (transfer) => this.events.onFileTransferProgress?.(transfer),
      onReceiveComplete: (meta) => {
        void this.handleInboundFileCompleted(meta);
      },
    });
  }

  public async start(): Promise<void> {
    await this.subscribeAllTopics();
    this.signaling.connect();
    await this.broadcastPresence(true);

    // Lightweight keepalive: tiny encrypted heartbeats for connected peers, presence_hello only for offline peers
    this.presenceTimer = window.setInterval(() => {
      void this.runPeriodicKeepalive();
    }, 15_000);

    // Fast 3.5s sweep to automatically re-deliver any unacknowledged outgoing messages over PQ relay
    this.deliveryRetryTimer = window.setInterval(() => {
      void this.retryUnacknowledgedMessages();
    }, 3_500);

    // Expire relay-only peer sessions only if no heartbeat/packet arrives for > 90s (tolerates mobile tab throttling)
    this.livenessTimer = window.setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const entry of this.peers.values()) {
        const hasOpenDc = entry.chatChannel?.readyState === 'open';
        if (this.isEntryReachable(entry) && now - entry.lastSeenAt > 35_000) {
          void this.sendPacketToPeer(
            entry,
            { type: 'pq_heartbeat', roomHash: entry.roomHash, ts: now },
            { preferRelay: true }
          );
        }
        if (!hasOpenDc && entry.relayConfirmed && now - entry.lastSeenAt > 90_000) {
          entry.relayConfirmed = false;
          entry.connected = false;
          void setDeviceOnlineState(entry.peerDeviceId, false);
          changed = true;
        }
      }
      if (changed) {
        this.events.onRosterUpdated?.();
      }
    }, 20_000);

    const wakeAndRefresh = () => {
      this.signaling.pingNow();
      void this.subscribeAllTopics().then(() => this.broadcastPresence(true));
    };
    this.handleOnlineEvent = wakeAndRefresh;
    this.handleWakeEvent = wakeAndRefresh;
    this.handleVisibilityEvent = () => {
      if (document.visibilityState === 'visible') {
        wakeAndRefresh();
      }
    };
    window.addEventListener('online', this.handleOnlineEvent);
    window.addEventListener('focus', this.handleWakeEvent);
    window.addEventListener('pageshow', this.handleWakeEvent);
    document.addEventListener('visibilitychange', this.handleVisibilityEvent);
  }

  private async getPendingInviteSecrets(): Promise<string[]> {
    const saved = await getSetting<string[]>(PENDING_INVITE_SECRETS_KEY, []);
    return Array.isArray(saved) ? saved.filter((s) => typeof s === 'string' && s.length > 0) : [];
  }

  private async savePendingInviteSecret(secret: string): Promise<void> {
    const existing = await this.getPendingInviteSecrets();
    const next = [secret, ...existing.filter((s) => s !== secret)].slice(0, MAX_PENDING_INVITE_SECRETS);
    await setSetting(PENDING_INVITE_SECRETS_KEY, next);
  }

  private async collectAllRendezvousSecrets(): Promise<Set<string>> {
    const [users, pendingSecrets] = await Promise.all([
      getAllUsers(),
      this.getPendingInviteSecrets(),
    ]);
    const secrets = new Set<string>([this.identity.networkSecret]);
    for (const u of users) {
      if (u.rendezvousSecret) secrets.add(u.rendezvousSecret);
      if (Array.isArray(u.extraRendezvousSecrets)) {
        for (const extra of u.extraRendezvousSecrets) {
          if (extra) secrets.add(extra);
        }
      }
      // Deterministic pairwise topic so mutually added contacts always share a matching blind topic
      if (!u.isSelf && u.publicKeys?.ed25519PublicKey) {
        const pairSecret = await derivePairwiseSecret(
          this.identity.userId,
          this.identity.ed25519PublicKey,
          u.userId,
          u.publicKeys.ed25519PublicKey
        );
        secrets.add(pairSecret);
      }
    }
    for (const pending of pendingSecrets) {
      secrets.add(pending);
    }
    return secrets;
  }

  public async removeContact(userId: string): Promise<void> {
    if (userId === this.identity.userId) return;
    const users = await getAllUsers();
    const target = users.find((u) => u.userId === userId);

    for (const [devId, entry] of this.peers.entries()) {
      if (entry.peerUserId === userId) {
        try {
          entry.pc.close();
        } catch {
          // ignore
        }
        this.peers.delete(devId);
        this.earlyIceBuffer.delete(devId);
      }
    }

    if (target) {
      if (target.rendezvousSecret) {
        this.signaling.unsubscribeSecret(target.rendezvousSecret);
      }
      for (const extra of target.extraRendezvousSecrets ?? []) {
        this.signaling.unsubscribeSecret(extra);
      }
      if (target.publicKeys?.ed25519PublicKey) {
        const pairSecret = await derivePairwiseSecret(
          this.identity.userId,
          this.identity.ed25519PublicKey,
          target.userId,
          target.publicKeys.ed25519PublicKey
        );
        this.signaling.unsubscribeSecret(pairSecret);
      }
    }

    await deleteContact(userId);
    this.events.onRosterUpdated?.();
  }

  public async subscribeAllTopics(): Promise<void> {
    const secrets = await this.collectAllRendezvousSecrets();
    for (const secret of secrets) {
      await this.signaling.subscribeSecret(secret);
    }
  }

  private buildActiveRoomHashes(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const entry of this.peers.values()) {
      if (this.isEntryReachable(entry) && entry.roomHash) {
        map[entry.peerDeviceId] = entry.roomHash;
      }
    }
    return map;
  }

  /** Collect secrets to actively announce on (never floods unused pendingInviteSecrets!) */
  private async collectPresenceBroadcastSecrets(includeConnected: boolean): Promise<Set<string>> {
    const [users, allDevices] = await Promise.all([getAllUsers(), getAllDevices()]);
    const secrets = new Set<string>();

    // Only announce on own networkSecret if we have other linked devices or on full sync
    const otherOwnDevices = allDevices.filter(
      (d) => d.userId === this.identity.userId && d.deviceId !== this.localDevice.deviceId
    );
    if (includeConnected || otherOwnDevices.length > 0) {
      secrets.add(this.identity.networkSecret);
    }

    for (const u of users) {
      if (u.isSelf) continue;
      const connectedEntries = Array.from(this.peers.values()).filter(
        (e) => e.peerUserId === u.userId && this.isEntryReachable(e)
      );
      if (connectedEntries.length > 0) {
        if (includeConnected) {
          // Only publish on the single active topic for already-connected contacts
          secrets.add(connectedEntries[0].secretB64);
        }
        continue;
      }

      // Contact is currently offline: announce on their deterministic pairwise topic + invite secrets
      if (u.publicKeys?.ed25519PublicKey) {
        const pairSecret = await derivePairwiseSecret(
          this.identity.userId,
          this.identity.ed25519PublicKey,
          u.userId,
          u.publicKeys.ed25519PublicKey
        );
        secrets.add(pairSecret);
      }
      if (u.rendezvousSecret) secrets.add(u.rendezvousSecret);
      if (Array.isArray(u.extraRendezvousSecrets)) {
        for (const extra of u.extraRendezvousSecrets) {
          if (extra) secrets.add(extra);
        }
      }
    }
    return secrets;
  }

  private async runPeriodicKeepalive(): Promise<void> {
    const now = Date.now();
    // 1. Tiny ~120-byte encrypted heartbeat for connected peers (keeps NAT/relay fresh without 9KB cert floods)
    for (const entry of this.peers.values()) {
      if (this.isEntryReachable(entry) && entry.roomHash) {
        void this.sendPacketToPeer(entry, {
          type: 'pq_heartbeat',
          roomHash: entry.roomHash,
          ts: now,
        });
      }
    }
    // 2. Announce presence_hello only for offline contacts (or own linked devices)
    await this.broadcastPresence(false);
  }

  public async broadcastPresence(includeConnected = true): Promise<void> {
    const secrets = await this.collectPresenceBroadcastSecrets(includeConnected);
    if (secrets.size === 0) return;

    const hello: SignalingPayload = {
      type: 'presence_hello',
      fromUserId: this.identity.userId,
      fromDeviceId: this.localDevice.deviceId,
      displayName: this.identity.displayName,
      deviceCert: this.localDevice.cert,
      userPublicKeys: {
        ed25519PublicKey: this.identity.ed25519PublicKey,
        mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
      },
      activeRoomHashes: this.buildActiveRoomHashes(),
      ts: Date.now(),
    };

    for (const secret of secrets) {
      await this.signaling.publish(secret, hello);
    }
  }

  private isEntryReachable(entry: PeerConnectionEntry): boolean {
    if (!entry.keys) return false;
    if (entry.chatChannel?.readyState === 'open') return true;
    return entry.relayConfirmed && this.signaling.getState() === 'connected';
  }

  /** Force a clean handshake reset on all peers, check relay health, and immediately re-pair */
  public async forceReconnect(): Promise<void> {
    for (const [devId, entry] of this.peers.entries()) {
      try {
        entry.pc.close();
      } catch {
        // ignore
      }
      this.peers.delete(devId);
      this.earlyIceBuffer.delete(devId);
    }
    this.initiatingPeers.clear();
    this.flushingPeers.clear();
    this.signaling.pingNow();
    await this.subscribeAllTopics();
    await this.broadcastPresence(true);
    this.events.onRosterUpdated?.();
  }

  public getConnectedDeviceIds(): string[] {
    const ids: string[] = [];
    for (const [devId, entry] of this.peers.entries()) {
      if (this.isEntryReachable(entry)) {
        ids.push(devId);
      }
    }
    return ids;
  }

  public getTransportModeForDevice(deviceId: string): PeerTransportMode {
    const entry = this.peers.get(deviceId);
    if (!entry || !entry.keys) return 'offline';
    if (entry.chatChannel?.readyState === 'open') {
      return entry.isDirectMesh ? 'direct-mesh' : 'webrtc-p2p';
    }
    if (entry.relayConfirmed && this.signaling.getState() === 'connected') {
      return 'pq-relay';
    }
    return 'offline';
  }

  public getSessionFingerprintForDevice(deviceId: string): string | null {
    return this.peers.get(deviceId)?.keys?.fingerprint ?? null;
  }

  public isDeviceDirectMesh(deviceId: string): boolean {
    const entry = this.peers.get(deviceId);
    return Boolean(entry?.isDirectMesh && entry.chatChannel?.readyState === 'open');
  }

  public getCallState(): CallState {
    return this.callState;
  }

  private setCallState(next: CallState): void {
    this.callState = next;
    this.events.onCallStateChange?.(next);
  }

  // ---------------------------------------------------------------------------
  // QR Invite & Device Linking Builders
  // ---------------------------------------------------------------------------

  public async createDeviceLinkQR(): Promise<CompactDeviceLinkQR> {
    const token = toBase64(randomBytes(24));
    const challenge = `mv:${this.identity.userId.slice(0, 12)}:${Date.now()}:${toBase64(randomBytes(8))}`;
    const ed25519Signature = signChallengeEd25519(challenge, this.identity.ed25519SecretKey);
    const keyHash = await computeUserPublicKeyHash({
      ed25519PublicKey: this.identity.ed25519PublicKey,
      mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
    });

    this.pendingLinkToken = {
      token,
      challenge,
      expiresAt: Date.now() + 10 * 60_000, // 10 minutes
    };

    const currentRelay = this.signaling.getRelayUrl();
    return {
      v: 2,
      k: 'dl',
      u: this.identity.userId,
      n: this.identity.displayName,
      h: keyHash,
      e: this.identity.ed25519PublicKey,
      s: this.identity.networkSecret,
      t: token,
      c: challenge,
      g: ed25519Signature,
      d: this.localDevice.label,
      ...(currentRelay && currentRelay !== PLACEHOLDER_RELAY_URL ? { r: currentRelay } : {}),
    };
  }

  public async createContactInviteQR(): Promise<CompactContactInviteQR> {
    const rendezvousSecret = toBase64(randomBytes(32));
    // Persist pending secret so reloading/backgrounding before contact scans never breaks pairing
    await this.savePendingInviteSecret(rendezvousSecret);
    // Subscribe immediately so when the friend scans this QR, we hear their presence_hello right away!
    await this.signaling.subscribeSecret(rendezvousSecret);

    const keyHash = await computeUserPublicKeyHash({
      ed25519PublicKey: this.identity.ed25519PublicKey,
      mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
    });
    const currentRelay = this.signaling.getRelayUrl();

    return {
      v: 2,
      k: 'ci',
      u: this.identity.userId,
      n: this.identity.displayName,
      h: keyHash,
      e: this.identity.ed25519PublicKey,
      s: rendezvousSecret,
      ...(currentRelay && currentRelay !== PLACEHOLDER_RELAY_URL ? { r: currentRelay } : {}),
    };
  }

  public async addContactFromInvite(invite: AnyContactInvitePayload): Promise<UserRecord> {
    const userId = invite.v === 2 ? invite.u : invite.userId;
    const displayName = invite.v === 2 ? invite.n : invite.displayName;
    const rendezvousSecret = invite.v === 2 ? invite.s : invite.rendezvousSecret;
    const rawInviteRelay = invite.v === 2 ? invite.r : invite.relayUrl;
    const inviteRelay = rawInviteRelay ? normalizeRelayUrl(rawInviteRelay) : '';

    if (userId === this.identity.userId) {
      throw new Error('This invite belongs to your own identity. Use "Link My Device" instead.');
    }

    // Auto-adopt the inviter's working relay URL if we are on placeholder/empty relay or not connected
    const currentRelay = this.signaling.getRelayUrl();
    if (
      inviteRelay &&
      inviteRelay !== PLACEHOLDER_RELAY_URL &&
      (!currentRelay ||
        currentRelay === PLACEHOLDER_RELAY_URL ||
        currentRelay === DEFAULT_RELAY_URL ||
        this.signaling.getState() !== 'connected')
    ) {
      this.signaling.setRelayUrl(inviteRelay);
      await setSetting('signalingUrl', inviteRelay);
    }

    const existingUsers = await getAllUsers();
    const existing = existingUsers.find((u) => u.userId === userId);

    const expectedKeyHash =
      invite.v === 2
        ? invite.h
        : await computeUserPublicKeyHash(invite.userPublicKeys);

    // Preserve already-verified full ML-DSA-65 keys if re-scanning a compact v2 QR for the same key hash
    const keepExistingKeys =
      invite.v === 2 &&
      existing &&
      existing.publicKeys.mlDsa65PublicKey &&
      (!existing.expectedKeyHash || existing.expectedKeyHash === expectedKeyHash);

    const publicKeys = keepExistingKeys
      ? existing.publicKeys
      : invite.v === 2
      ? { ed25519PublicKey: invite.e, mlDsa65PublicKey: '' }
      : invite.userPublicKeys;

    const safetyNumber = keepExistingKeys
      ? existing.safetyNumber
      : invite.v === 2
      ? `PINNED ${invite.h.slice(0, 12).toUpperCase()}`
      : await computeSafetyNumber(
          {
            ed25519PublicKey: this.identity.ed25519PublicKey,
            mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
          },
          invite.userPublicKeys
        );

    // Merge rendezvous secrets so mutual QR scanning never drops the other peer's topic
    const extraSet = new Set<string>(existing?.extraRendezvousSecrets ?? []);
    if (existing?.rendezvousSecret && existing.rendezvousSecret !== rendezvousSecret) {
      extraSet.add(existing.rendezvousSecret);
    }
    extraSet.delete(rendezvousSecret);
    const extraRendezvousSecrets = Array.from(extraSet);

    const contact: UserRecord = {
      userId,
      displayName,
      isSelf: false,
      addedAt: existing?.addedAt ?? Date.now(),
      publicKeys,
      expectedKeyHash,
      rendezvousSecret,
      extraRendezvousSecrets,
      safetyNumber,
      verified: true,
    };

    await upsertUser(contact);

    if (invite.v === 1) {
      for (const dev of invite.activeDevices) {
        await upsertDevice({
          deviceId: dev.deviceId,
          userId,
          label: dev.label,
          os: dev.os,
          lastSeen: Date.now(),
          isOnline: false,
          publicKeyBundle: {
            deviceId: dev.deviceId,
            userId,
            label: dev.label,
            os: dev.os,
            x25519PublicKey: '',
            mlKem768PublicKey: '',
            ed25519PublicKey: '',
            issuedAt: 0,
            ed25519CertSignature: '',
            mlDsa65CertSignature: '',
          },
        });
      }
    }

    await this.signaling.subscribeSecret(rendezvousSecret);
    for (const extra of extraRendezvousSecrets) {
      await this.signaling.subscribeSecret(extra);
    }
    await this.broadcastPresence();
    await this.syncRosterToOwnDevices();
    this.events.onRosterUpdated?.();
    return contact;
  }

  // ---------------------------------------------------------------------------
  // Blind Signaling Handler & Hybrid PQ WebRTC Negotiation
  // ---------------------------------------------------------------------------

  private async handleSignalingPayload(
    payload: SignalingPayload,
    secretB64: string
  ): Promise<void> {
    if (payload.type === 'device_link_request') {
      await this.handleDeviceLinkRequest(payload, secretB64);
      return;
    }

    if (payload.type === 'device_link_approved') {
      // Handled during Onboarding before MeshPeerManager starts
      return;
    }

    if (payload.fromDeviceId === this.localDevice.deviceId) return;

    if (payload.type === 'presence_hello') {
      // Verify hybrid cross-signed device certificate (Ed25519 + ML-DSA-65)
      const certValid = await verifyDeviceCertificate(payload.deviceCert, payload.userPublicKeys);
      if (!certValid) return;

      const resolvedUser = await this.resolveAndUpgradePeerUser(
        payload.fromUserId,
        payload.displayName,
        payload.userPublicKeys,
        secretB64,
        true
      );
      if (!resolvedUser && payload.fromUserId !== this.identity.userId) return;

      await upsertDevice({
        deviceId: payload.fromDeviceId,
        userId: payload.fromUserId,
        label: payload.deviceCert.label,
        os: payload.deviceCert.os,
        lastSeen: Date.now(),
        isOnline: true,
        publicKeyBundle: payload.deviceCert,
      });
      this.events.onRosterUpdated?.();

      // Deterministic glare avoidance: lexicographically smaller deviceId initiates the PQ offer
      const existing = this.peers.get(payload.fromDeviceId);
      if (existing) {
        existing.lastSeenAt = Date.now();
        // Keep active secret aligned with the topic the peer actually reached us on
        existing.secretB64 = secretB64;
      }

      const alreadyReachable = existing ? this.isEntryReachable(existing) : false;
      const recentlyCreated = existing ? Date.now() - existing.createdAt < 6_000 : false;

      // Detect half-open / asymmetric sessions immediately via activeRoomHashes!
      const peerReportedRoomHash = payload.activeRoomHashes?.[this.localDevice.deviceId];
      const sessionMismatch = Boolean(
        existing &&
          alreadyReachable &&
          !recentlyCreated &&
          payload.activeRoomHashes !== undefined &&
          peerReportedRoomHash !== existing.roomHash
      );

      const isStaleAttempt =
        existing &&
        !alreadyReachable &&
        Date.now() - existing.createdAt > 10_000;
      const needsConnection =
        !existing ||
        sessionMismatch ||
        (!alreadyReachable &&
          !recentlyCreated &&
          (existing.pc.connectionState === 'failed' ||
            existing.pc.connectionState === 'closed' ||
            existing.pc.connectionState === 'disconnected' ||
            existing.pc.iceConnectionState === 'failed' ||
            Boolean(isStaleAttempt)));

      if (needsConnection) {
        if (this.localDevice.deviceId < payload.fromDeviceId) {
          if (!this.initiatingPeers.has(payload.fromDeviceId)) {
            this.initiatingPeers.add(payload.fromDeviceId);
            try {
              await this.initiatePeerConnection(
                payload.fromUserId,
                payload.deviceCert,
                secretB64
              );
            } finally {
              this.initiatingPeers.delete(payload.fromDeviceId);
            }
          }
        } else {
          if (sessionMismatch && existing) {
            // We are responder and detected a mismatch; notify initiator to re-handshake right away
            await this.sendSessionReset(payload.fromDeviceId, existing.roomHash, secretB64);
          } else {
            // Reply with our own presence_hello so the smaller deviceId hears us immediately
            await this.signaling.publish(secretB64, {
              type: 'presence_hello',
              fromUserId: this.identity.userId,
              fromDeviceId: this.localDevice.deviceId,
              displayName: this.identity.displayName,
              deviceCert: this.localDevice.cert,
              userPublicKeys: {
                ed25519PublicKey: this.identity.ed25519PublicKey,
                mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
              },
              activeRoomHashes: this.buildActiveRoomHashes(),
              ts: Date.now(),
            });
          }
        }
      } else if (existing && alreadyReachable) {
        // Both sides match cleanly — flush any queued messages right away
        void this.flushPendingMessagesToPeer(existing);
      }
      return;
    }

    if (payload.type === 'pq_offer') {
      if (payload.toDeviceId !== this.localDevice.deviceId) return;
      await this.handlePqOffer(payload, secretB64);
      return;
    }

    if (payload.type === 'pq_answer') {
      if (payload.toDeviceId !== this.localDevice.deviceId) return;
      await this.handlePqAnswer(payload);
      return;
    }

    if (payload.type === 'pq_session_reset') {
      if (payload.toDeviceId !== this.localDevice.deviceId) return;
      await this.handleSessionReset(payload, secretB64);
      return;
    }

    if (payload.type === 'pq_relay_packet') {
      if (payload.toDeviceId !== this.localDevice.deviceId) return;
      const entry = this.peers.get(payload.fromDeviceId);
      if (
        !entry ||
        !entry.keys ||
        (entry.roomHash && payload.roomHash && entry.roomHash !== payload.roomHash)
      ) {
        // Tell sender immediately that we don't have this session key so it re-handshakes in <200ms
        await this.sendSessionReset(payload.fromDeviceId, payload.roomHash, secretB64);
        return;
      }
      entry.lastSeenAt = Date.now();
      entry.secretB64 = secretB64;
      await this.handleEncryptedChatPacket(entry, payload.frame, 'relay');
      return;
    }

    if (payload.type === 'ice_candidate') {
      if (payload.toDeviceId !== this.localDevice.deviceId) return;
      const entry = this.peers.get(payload.fromDeviceId);
      if (!entry) {
        const buf = this.earlyIceBuffer.get(payload.fromDeviceId) ?? [];
        if (buf.length < 30) {
          buf.push(payload.candidate);
          this.earlyIceBuffer.set(payload.fromDeviceId, buf);
        }
        return;
      }
      if (entry.pc.remoteDescription) {
        await entry.pc.addIceCandidate(payload.candidate).catch(() => {});
      } else {
        entry.pendingIce.push(payload.candidate);
      }
    }
  }

  private async handleDeviceLinkRequest(
    req: Extract<SignalingPayload, { type: 'device_link_request' }>,
    secretB64: string
  ): Promise<void> {
    if (secretB64 !== this.identity.networkSecret) return;
    if (!this.pendingLinkToken || Date.now() > this.pendingLinkToken.expiresAt) return;
    if (req.token !== this.pendingLinkToken.token) return;

    const sigOk = verifyChallengeEd25519(
      this.pendingLinkToken.challenge,
      req.challengeSignature,
      req.ed25519PublicKey
    );
    if (!sigOk) return;

    const cert = signDeviceCertificate(this.identity, {
      deviceId: req.newDeviceId,
      userId: this.identity.userId,
      label: req.label,
      os: req.os,
      x25519PublicKey: req.x25519PublicKey,
      mlKem768PublicKey: req.mlKem768PublicKey,
      ed25519PublicKey: req.ed25519PublicKey,
      issuedAt: Date.now(),
    });

    await upsertDevice({
      deviceId: cert.deviceId,
      userId: this.identity.userId,
      label: cert.label,
      os: cert.os,
      lastSeen: Date.now(),
      isOnline: true,
      publicKeyBundle: cert,
    });

    const [contacts, knownDevices] = await Promise.all([getAllUsers(), getAllDevices()]);

    await this.signaling.publish(this.identity.networkSecret, {
      type: 'device_link_approved',
      token: req.token,
      targetDeviceId: req.newDeviceId,
      identitySecrets: this.identity,
      deviceCert: cert,
      contacts: contacts.filter((u) => !u.isSelf),
      knownDevices,
    });

    this.pendingLinkToken = null;
    this.events.onDeviceLinked?.(cert.label);
    this.events.onRosterUpdated?.();
  }

  /**
   * Look up a peer UserRecord, verify any out-of-band compact QR key commitment,
   * upgrade empty ML-DSA-65 keys when full userPublicKeys arrive, and persist any
   * newly discovered rendezvous secret so mutual QR scans stay permanently linked.
   */
  private async resolveAndUpgradePeerUser(
    fromUserId: string,
    displayName: string | undefined,
    incomingPublicKeys: UserPublicKeyBundle | undefined,
    secretB64: string,
    allowCreateIfMissing: boolean
  ): Promise<UserRecord | null> {
    const users = await getAllUsers();
    let knownUser = users.find((u) => u.userId === fromUserId);

    if (fromUserId === this.identity.userId) {
      return knownUser ?? null;
    }

    if (incomingPublicKeys && incomingPublicKeys.mlDsa65PublicKey) {
      const receivedKeyHash = await computeUserPublicKeyHash(incomingPublicKeys);
      if (knownUser && knownUser.expectedKeyHash && knownUser.expectedKeyHash !== receivedKeyHash) {
        // Key hash does not match out-of-band QR commitment — drop potential MITM
        return null;
      }

      if (knownUser) {
        let changed = false;
        let updated = { ...knownUser };
        if (!updated.publicKeys.mlDsa65PublicKey) {
          const safetyNumber = await computeSafetyNumber(
            {
              ed25519PublicKey: this.identity.ed25519PublicKey,
              mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
            },
            incomingPublicKeys
          );
          updated = {
            ...updated,
            publicKeys: incomingPublicKeys,
            expectedKeyHash: updated.expectedKeyHash ?? receivedKeyHash,
            safetyNumber,
            verified: true,
          };
          changed = true;
        }
        // Permanently remember secretB64 if peer reached us on an alternate/pending secret
        if (
          secretB64 &&
          updated.rendezvousSecret !== secretB64 &&
          !(updated.extraRendezvousSecrets ?? []).includes(secretB64)
        ) {
          updated = {
            ...updated,
            extraRendezvousSecrets: [...(updated.extraRendezvousSecrets ?? []), secretB64],
          };
          changed = true;
        }
        if (changed) {
          knownUser = updated;
          await upsertUser(knownUser);
        }
      } else if (allowCreateIfMissing) {
        const safetyNumber = await computeSafetyNumber(
          {
            ed25519PublicKey: this.identity.ed25519PublicKey,
            mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
          },
          incomingPublicKeys
        );
        knownUser = {
          userId: fromUserId,
          displayName: displayName || fromUserId.slice(0, 12),
          isSelf: false,
          addedAt: Date.now(),
          publicKeys: incomingPublicKeys,
          expectedKeyHash: receivedKeyHash,
          rendezvousSecret: secretB64,
          extraRendezvousSecrets: [],
          safetyNumber,
          verified: true,
        };
        await upsertUser(knownUser);
      }
    }

    return knownUser ?? null;
  }

  private createPeerEntry(
    peerUserId: string,
    cert: DevicePublicKeyBundle,
    secretB64: string
  ): PeerConnectionEntry {
    const existing = this.peers.get(cert.deviceId);
    if (existing) {
      try {
        existing.pc.close();
      } catch {
        // ignore
      }
    }

    const bufferedEarlyIce = this.earlyIceBuffer.get(cert.deviceId) ?? [];
    this.earlyIceBuffer.delete(cert.deviceId);

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const entry: PeerConnectionEntry = {
      peerUserId,
      peerDeviceId: cert.deviceId,
      peerDeviceLabel: cert.label,
      peerOs: cert.os,
      secretB64,
      roomHash: '',
      pc,
      chatChannel: null,
      fileChannel: null,
      handshakeState: null,
      keys: null,
      isDirectMesh: false,
      connected: false,
      relayConfirmed: false,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
      pendingIce: [...bufferedEarlyIce],
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const candInit = event.candidate.toJSON();
      const isDirect = isDirectMeshCandidate(candInit.candidate || '');
      if (isDirect) {
        entry.isDirectMesh = true;
      }
      // Prioritize Tailscale/LAN host candidates immediately; slight 150ms yield for non-direct candidates
      const sendCand = () => {
        void this.signaling.publish(entry.secretB64, {
          type: 'ice_candidate',
          fromUserId: this.identity.userId,
          fromDeviceId: this.localDevice.deviceId,
          toDeviceId: cert.deviceId,
          candidate: candInit,
        });
      };
      if (isDirect) {
        sendCand();
      } else {
        window.setTimeout(sendCand, 150);
      }
    };

    const handleStateTransition = () => {
      const state = pc.connectionState;
      const iceState = pc.iceConnectionState;
      if (state === 'connected' || iceState === 'connected' || iceState === 'completed') {
        if (entry.chatChannel?.readyState === 'open') {
          entry.connected = true;
          entry.lastSeenAt = Date.now();
          void setDeviceOnlineState(cert.deviceId, true);
          this.events.onRosterUpdated?.();
        }
      } else if (
        state === 'disconnected' ||
        state === 'failed' ||
        state === 'closed' ||
        iceState === 'failed' ||
        iceState === 'closed'
      ) {
        // Keep session online if PQ encrypted relay transport is confirmed and relay is connected
        const stillReachable = entry.relayConfirmed && this.signaling.getState() === 'connected';
        entry.connected = stillReachable;
        if (!stillReachable) {
          void setDeviceOnlineState(cert.deviceId, false);
        }
        this.events.onRosterUpdated?.();
      }
    };

    pc.onconnectionstatechange = handleStateTransition;
    pc.oniceconnectionstatechange = handleStateTransition;

    this.peers.set(cert.deviceId, entry);
    return entry;
  }

  private wireDataChannel(entry: PeerConnectionEntry, dc: RTCDataChannel): void {
    if (dc.label === 'chat-control') {
      entry.chatChannel = dc;
      const markOpen = () => {
        entry.connected = true;
        // Both sides share verified hybrid PQ keys — enable seamless relay failover if UDP pinhole drops later
        entry.relayConfirmed = true;
        entry.lastSeenAt = Date.now();
        void setDeviceOnlineState(entry.peerDeviceId, true);
        this.events.onRosterUpdated?.();
        // Sync device roster and flush any queued offline messages immediately
        void this.sendRosterSyncToPeer(entry);
        void this.flushPendingMessagesToPeer(entry);
      };
      dc.onopen = markOpen;
      dc.onclose = () => {
        const stillReachable = entry.relayConfirmed && this.signaling.getState() === 'connected';
        entry.connected = stillReachable;
        if (!stillReachable) {
          void setDeviceOnlineState(entry.peerDeviceId, false);
        }
        this.events.onRosterUpdated?.();
      };
      dc.onmessage = (event) => {
        if (typeof event.data !== 'string' || !entry.keys) return;
        entry.lastSeenAt = Date.now();
        void this.handleEncryptedChatPacket(entry, event.data, 'dc');
      };
      // Handle responder channels that arrive already in 'open' state
      if (dc.readyState === 'open') {
        markOpen();
      }
    } else if (dc.label === 'file-transfer') {
      entry.fileChannel = dc;
      dc.onmessage = (event) => {
        if (typeof event.data !== 'string' || !entry.keys) return;
        entry.lastSeenAt = Date.now();
        void this.fileEngine.handleIncomingRawFrame(event.data, entry.keys.sessionKey, dc);
      };
    }
  }

  private async initiatePeerConnection(
    peerUserId: string,
    cert: DevicePublicKeyBundle,
    secretB64: string
  ): Promise<void> {
    const entry = this.createPeerEntry(peerUserId, cert, secretB64);

    // Create ordered chat & dedicated 64KB file-transfer DataChannels
    const chatDc = entry.pc.createDataChannel('chat-control', { ordered: true });
    const fileDc = entry.pc.createDataChannel('file-transfer', { ordered: true });
    this.wireDataChannel(entry, chatDc);
    this.wireDataChannel(entry, fileDc);

    // Hybrid PQ Handshake Step 1: X25519 + ML-KEM-768
    const hs = await createInitiatorHandshake(this.localDevice.deviceId, cert.deviceId);
    entry.handshakeState = hs;
    entry.roomHash = hs.roomHash;

    const offer = await entry.pc.createOffer();
    await entry.pc.setLocalDescription(offer);

    await this.signaling.publish(secretB64, {
      type: 'pq_offer',
      fromUserId: this.identity.userId,
      fromDeviceId: this.localDevice.deviceId,
      toDeviceId: cert.deviceId,
      roomHash: hs.roomHash,
      ephemeralX25519Pub: hs.ephemeralX25519PublicKey,
      mlKem768Pub: hs.mlKem768PublicKey,
      sdp: offer,
      deviceCert: this.localDevice.cert,
      userPublicKeys: {
        ed25519PublicKey: this.identity.ed25519PublicKey,
        mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
      },
    });
  }

  private async handlePqOffer(
    offer: Extract<SignalingPayload, { type: 'pq_offer' }>,
    secretB64: string
  ): Promise<void> {
    const peerUser = await this.resolveAndUpgradePeerUser(
      offer.fromUserId,
      undefined,
      offer.userPublicKeys,
      secretB64,
      true
    );
    if (!peerUser || !peerUser.publicKeys.mlDsa65PublicKey) return;

    const certValid = await verifyDeviceCertificate(offer.deviceCert, peerUser.publicKeys);
    if (!certValid) return;

    await upsertDevice({
      deviceId: offer.deviceCert.deviceId,
      userId: offer.fromUserId,
      label: offer.deviceCert.label,
      os: offer.deviceCert.os,
      lastSeen: Date.now(),
      isOnline: true,
      publicKeyBundle: offer.deviceCert,
    });

    const existing = this.peers.get(offer.deviceCert.deviceId);
    // Ignore duplicate retransmissions of an offer we already accepted
    if (existing && existing.roomHash === offer.roomHash && existing.keys) {
      return;
    }

    const entry = this.createPeerEntry(offer.fromUserId, offer.deviceCert, secretB64);
    entry.roomHash = offer.roomHash;
    entry.pc.ondatachannel = (event) => {
      this.wireDataChannel(entry, event.channel);
    };

    // Hybrid PQ Handshake Step 2: X25519 DH + ML-KEM-768 Encapsulate
    const { ephemeralX25519PublicKey, mlKem768Ciphertext, keys } =
      await respondToHybridHandshake(
        offer.ephemeralX25519Pub,
        offer.mlKem768Pub,
        offer.roomHash
      );
    entry.keys = keys;

    await entry.pc.setRemoteDescription(new RTCSessionDescription(offer.sdp));
    for (const c of entry.pendingIce) {
      await entry.pc.addIceCandidate(c).catch(() => {});
    }
    entry.pendingIce = [];

    const answer = await entry.pc.createAnswer();
    await entry.pc.setLocalDescription(answer);

    await this.signaling.publish(secretB64, {
      type: 'pq_answer',
      fromUserId: this.identity.userId,
      fromDeviceId: this.localDevice.deviceId,
      toDeviceId: offer.fromDeviceId,
      roomHash: offer.roomHash,
      ephemeralX25519Pub: ephemeralX25519PublicKey,
      mlKem768Ciphertext,
      sdp: answer,
      deviceCert: this.localDevice.cert,
      userPublicKeys: {
        ed25519PublicKey: this.identity.ed25519PublicKey,
        mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
      },
    });
  }

  private async handlePqAnswer(
    answer: Extract<SignalingPayload, { type: 'pq_answer' }>
  ): Promise<void> {
    const entry = this.peers.get(answer.fromDeviceId);
    if (!entry || !entry.handshakeState) return;
    // Ignore stale answers that don't match our current offer's roomHash
    if (entry.handshakeState.roomHash !== answer.roomHash) return;

    const peerUser = await this.resolveAndUpgradePeerUser(
      answer.fromUserId,
      undefined,
      answer.userPublicKeys,
      entry.secretB64,
      false
    );
    if (!peerUser || !peerUser.publicKeys.mlDsa65PublicKey) return;

    const certValid = await verifyDeviceCertificate(answer.deviceCert, peerUser.publicKeys);
    if (!certValid) return;

    // Hybrid PQ Handshake Step 3: X25519 DH + ML-KEM-768 Decapsulate -> AES-256-GCM SessionKey
    entry.keys = await finalizeInitiatorHandshake(
      entry.handshakeState,
      answer.ephemeralX25519Pub,
      answer.mlKem768Ciphertext
    );
    entry.handshakeState = null;
    entry.relayConfirmed = true;
    entry.connected = true;
    entry.lastSeenAt = Date.now();

    void setDeviceOnlineState(entry.peerDeviceId, true);
    this.events.onRosterUpdated?.();

    // Confirm PQ session to responder immediately so chat works even behind strict cellular/symmetric NAT
    await this.sendPacketToPeer(entry, {
      type: 'pq_session_ack',
      roomHash: entry.roomHash,
      fromDeviceId: this.localDevice.deviceId,
      ts: Date.now(),
    });
    void this.sendRosterSyncToPeer(entry);
    void this.flushPendingMessagesToPeer(entry);

    // Continue direct WebRTC ICE negotiation in background; upgrades seamlessly to direct P2P when open
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(answer.sdp));
      for (const c of entry.pendingIce) {
        await entry.pc.addIceCandidate(c).catch(() => {});
      }
      entry.pendingIce = [];
    } catch {
      // Direct WebRTC negotiation failed; PQ encrypted relay transport remains active
    }
  }

  private async sendSessionReset(
    toDeviceId: string,
    rejectedRoomHash: string,
    secretB64: string
  ): Promise<void> {
    const now = Date.now();
    const last = this.lastResetSentAt.get(toDeviceId) ?? 0;
    if (now - last < 2_500) return;
    this.lastResetSentAt.set(toDeviceId, now);
    await this.signaling.publish(secretB64, {
      type: 'pq_session_reset',
      fromUserId: this.identity.userId,
      fromDeviceId: this.localDevice.deviceId,
      toDeviceId,
      rejectedRoomHash,
    });
  }

  private async handleSessionReset(
    reset: Extract<SignalingPayload, { type: 'pq_session_reset' }>,
    secretB64: string
  ): Promise<void> {
    const existing = this.peers.get(reset.fromDeviceId);
    // Ignore reset for an already-replaced older roomHash
    if (existing && reset.rejectedRoomHash && existing.roomHash !== reset.rejectedRoomHash) {
      return;
    }

    if (this.localDevice.deviceId < reset.fromDeviceId) {
      if (this.initiatingPeers.has(reset.fromDeviceId)) return;
      const allDevices = await getAllDevices();
      const peerDev = allDevices.find((d) => d.deviceId === reset.fromDeviceId);
      if (!peerDev || !peerDev.publicKeyBundle?.ed25519CertSignature) {
        // Don't have full cert yet — ask peer for presence_hello
        await this.broadcastPresence(true);
        return;
      }
      this.initiatingPeers.add(reset.fromDeviceId);
      try {
        await this.initiatePeerConnection(
          reset.fromUserId,
          peerDev.publicKeyBundle,
          secretB64
        );
      } finally {
        this.initiatingPeers.delete(reset.fromDeviceId);
      }
    } else {
      // Responder: drop stale session and immediately announce presence so initiator offers fresh keys
      if (existing) {
        try {
          existing.pc.close();
        } catch {
          // ignore
        }
        this.peers.delete(reset.fromDeviceId);
      }
      await this.signaling.publish(secretB64, {
        type: 'presence_hello',
        fromUserId: this.identity.userId,
        fromDeviceId: this.localDevice.deviceId,
        displayName: this.identity.displayName,
        deviceCert: this.localDevice.cert,
        userPublicKeys: {
          ed25519PublicKey: this.identity.ed25519PublicKey,
          mlDsa65PublicKey: this.identity.mlDsa65PublicKey,
        },
        activeRoomHashes: this.buildActiveRoomHashes(),
        ts: Date.now(),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Encrypted Multi-Device Fan-Out Messaging & Synced Read Receipts
  // ---------------------------------------------------------------------------

  private async sendPacketToPeer(
    entry: PeerConnectionEntry,
    packet: DataChannelPacket,
    options?: { preferRelay?: boolean }
  ): Promise<boolean> {
    if (!entry.keys) return false;
    try {
      const frame = await encryptChannelPacket(entry.keys.sessionKey, packet);
      const canUseRelay =
        (entry.relayConfirmed || entry.chatChannel?.readyState === 'open') &&
        Boolean(entry.roomHash) &&
        this.signaling.getState() === 'connected';
      const canUseDc = Boolean(entry.chatChannel && entry.chatChannel.readyState === 'open');

      const sendViaRelay = async (): Promise<boolean> => {
        if (!canUseRelay) return false;
        await this.signaling.publish(entry.secretB64, {
          type: 'pq_relay_packet',
          fromUserId: this.identity.userId,
          fromDeviceId: this.localDevice.deviceId,
          toDeviceId: entry.peerDeviceId,
          roomHash: entry.roomHash,
          frame,
        });
        return true;
      };

      const sendViaDc = (): boolean => {
        if (!canUseDc || !entry.chatChannel) return false;
        try {
          entry.chatChannel.send(frame);
          return true;
        } catch {
          return false;
        }
      };

      if (options?.preferRelay) {
        if (await sendViaRelay()) return true;
        return sendViaDc();
      }

      // 1. Primary path: Direct WebRTC P2P DataChannel (LAN / Tailscale / STUN)
      if (sendViaDc()) return true;

      // 2. Fallback path: Double-encrypted PQ frame over zero-knowledge blind relay (CGNAT / Cellular NAT)
      return await sendViaRelay();
    } catch {
      return false;
    }
  }

  private async fanOutPacketToUser(
    targetUserId: string,
    packet: DataChannelPacket
  ): Promise<number> {
    let sentCount = 0;
    for (const entry of this.peers.values()) {
      if (entry.peerUserId === targetUserId) {
        const ok = await this.sendPacketToPeer(entry, packet);
        if (ok) sentCount += 1;
      }
    }
    return sentCount;
  }

  public async sendTextMessage(chatUserId: string, text: string): Promise<DecryptedMessage> {
    const msgId = `msg_${crypto.randomUUID()}`;
    const timestamp = Date.now();
    const content = { kind: 'text' as const, text: text.trim() };

    const packet: DataChannelPacket = {
      type: 'chat_message',
      msgId,
      chatUserId,
      senderUserId: this.identity.userId,
      senderDeviceId: this.localDevice.deviceId,
      senderDeviceLabel: this.localDevice.label,
      timestamp,
      content,
    };

    // Fan-out to all active devices of the recipient contact
    const deliveredToPeer = await this.fanOutPacketToUser(chatUserId, packet);

    // Shadow-sync to all of our own other linked devices (e.g., Mobile <-> Laptop)
    if (chatUserId !== this.identity.userId) {
      await this.fanOutPacketToUser(this.identity.userId, packet);
    }

    const saved = await saveEncryptedMessage({
      msgId,
      chatUserId,
      senderUserId: this.identity.userId,
      senderDeviceId: this.localDevice.deviceId,
      timestamp,
      // Wait for receiver's delivered receipt on peer chats so dropped/offline packets auto-flush on reconnect
      status: chatUserId === this.identity.userId && deliveredToPeer > 0 ? 'delivered' : 'sent',
      content,
    });

    this.events.onMessage?.(saved);
    return saved;
  }

  /**
   * Periodic fast sweep: any outgoing text message still unacknowledged after 2.5s
   * is automatically re-sent over the PQ Encrypted Relay (bypassing silently dead NAT DataChannels).
   */
  private async retryUnacknowledgedMessages(): Promise<void> {
    const now = Date.now();
    const seenUsers = new Set<string>();
    for (const entry of this.peers.values()) {
      if (!this.isEntryReachable(entry)) continue;
      if (entry.peerUserId === this.identity.userId) continue;
      if (seenUsers.has(entry.peerUserId)) continue;
      seenUsers.add(entry.peerUserId);

      const pending = await getPendingOutgoingMessages(
        entry.peerUserId,
        this.identity.userId
      );
      const stale = pending.filter(
        (m) => m.content.kind === 'text' && now - m.timestamp >= 2_500
      );
      if (stale.length === 0) continue;

      const userEntries = Array.from(this.peers.values()).filter(
        (e) => e.peerUserId === entry.peerUserId && this.isEntryReachable(e)
      );
      for (const msg of stale) {
        const packet: DataChannelPacket = {
          type: 'chat_message',
          msgId: msg.msgId,
          chatUserId: msg.chatUserId,
          senderUserId: msg.senderUserId,
          senderDeviceId: msg.senderDeviceId,
          senderDeviceLabel: this.localDevice.label,
          timestamp: msg.timestamp,
          content: msg.content,
        };
        for (const targetEntry of userEntries) {
          await this.sendPacketToPeer(targetEntry, packet, { preferRelay: true });
        }
      }
    }
  }

  /**
   * Automatically deliver any locally queued outgoing messages/small files
   * whenever a contact (or one of our own devices) comes online.
   */
  private async flushPendingMessagesToPeer(entry: PeerConnectionEntry): Promise<void> {
    if (!this.isEntryReachable(entry)) return;
    if (this.flushingPeers.has(entry.peerDeviceId)) return;
    this.flushingPeers.add(entry.peerDeviceId);
    try {
      const pending = await getPendingOutgoingMessages(
        entry.peerUserId,
        this.identity.userId
      );
      for (const msg of pending) {
        if (!this.isEntryReachable(entry)) break;
        if (msg.content.kind === 'text') {
          await this.sendPacketToPeer(entry, {
            type: 'chat_message',
            msgId: msg.msgId,
            chatUserId: msg.chatUserId,
            senderUserId: msg.senderUserId,
            senderDeviceId: msg.senderDeviceId,
            senderDeviceLabel: this.localDevice.label,
            timestamp: msg.timestamp,
            content: msg.content,
          });
        } else if (
          msg.content.kind === 'file' &&
          msg.content.fileId &&
          (msg.content.fileSize ?? 0) <= MAX_RELAY_FILE_BYTES
        ) {
          const loaded = await loadDecryptedFile(msg.content.fileId);
          if (loaded) {
            const bytes = new Uint8Array(await loaded.blob.arrayBuffer());
            await this.sendFileOverRelayToEntries({
              bytes,
              fileId: msg.content.fileId,
              msgId: msg.msgId,
              chatUserId: msg.chatUserId,
              fileName: loaded.fileName,
              mimeType: loaded.mimeType,
              fileSha256: msg.content.fileHash ?? '',
              entries: [entry],
            });
          }
        }
      }
    } finally {
      this.flushingPeers.delete(entry.peerDeviceId);
    }
  }

  private async sendFileOverRelayToEntries(params: {
    bytes: Uint8Array;
    fileId: string;
    msgId: string;
    chatUserId: string;
    fileName: string;
    mimeType: string;
    fileSha256: string;
    entries: PeerConnectionEntry[];
  }): Promise<boolean> {
    const { bytes, fileId, msgId, chatUserId, fileName, mimeType, fileSha256, entries } = params;
    const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / RELAY_FILE_CHUNK_SIZE));
    const startedAt = Date.now();

    const emitProgress = (
      chunksCompleted: number,
      transferredBytes: number,
      status: ActiveFileTransfer['status'],
      error?: string
    ) => {
      const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
      this.events.onFileTransferProgress?.({
        fileId,
        msgId,
        chatUserId,
        fileName,
        mimeType,
        size: bytes.byteLength,
        direction: 'upload',
        transferredBytes,
        chunksCompleted,
        totalChunks,
        status,
        speedBytesPerSec: Math.round(transferredBytes / elapsedSec),
        error,
      });
    };

    emitProgress(0, 0, 'transferring');

    const startPacket: DataChannelPacket = {
      type: 'relay_file_start',
      fileId,
      msgId,
      chatUserId,
      senderUserId: this.identity.userId,
      senderDeviceId: this.localDevice.deviceId,
      fileName,
      mimeType,
      size: bytes.byteLength,
      totalChunks,
      fileSha256,
    };

    let anySent = false;
    for (const entry of entries) {
      const ok = await this.sendPacketToPeer(entry, startPacket);
      if (ok) anySent = true;
    }
    if (!anySent) {
      emitProgress(0, 0, 'failed', 'Contact went offline before transfer started.');
      return false;
    }

    let transferredBytes = 0;
    for (let i = 0; i < totalChunks; i += 1) {
      const slice = bytes.subarray(
        i * RELAY_FILE_CHUNK_SIZE,
        Math.min(bytes.byteLength, (i + 1) * RELAY_FILE_CHUNK_SIZE)
      );
      const chunkPacket: DataChannelPacket = {
        type: 'relay_file_chunk',
        fileId,
        index: i,
        totalChunks,
        data: toBase64(slice),
      };
      for (const entry of entries) {
        await this.sendPacketToPeer(entry, chunkPacket);
      }
      transferredBytes += slice.byteLength;
      emitProgress(i + 1, transferredBytes, 'transferring');
      // Yield gently every 4 chunks so UI and WebSocket stay smooth on mobile
      if ((i + 1) % 4 === 0) {
        await new Promise((r) => window.setTimeout(r, 15));
      }
    }

    const endPacket: DataChannelPacket = {
      type: 'relay_file_end',
      fileId,
      msgId,
    };
    for (const entry of entries) {
      await this.sendPacketToPeer(entry, endPacket);
    }

    emitProgress(totalChunks, bytes.byteLength, 'completed');
    return true;
  }

  public async sendFileMessage(chatUserId: string, file: File): Promise<DecryptedMessage> {
    const directTargets: Array<{ dc: RTCDataChannel; sessionKey: CryptoKey }> = [];
    const relayTargets: PeerConnectionEntry[] = [];

    for (const entry of this.peers.values()) {
      const isRecipientOrOwn =
        entry.peerUserId === chatUserId || entry.peerUserId === this.identity.userId;
      if (!isRecipientOrOwn || !entry.keys) continue;
      if (entry.fileChannel?.readyState === 'open') {
        directTargets.push({ dc: entry.fileChannel, sessionKey: entry.keys.sessionKey });
      } else if (this.isEntryReachable(entry)) {
        relayTargets.push(entry);
      }
    }

    if (directTargets.length === 0 && file.size > MAX_RELAY_FILE_BYTES) {
      throw new Error(
        'Files over 5 MB require a direct Wi-Fi or Tailscale connection. Send files up to 5 MB over cellular relay, or connect both devices on Wi-Fi.'
      );
    }

    const msgId = `msg_${crypto.randomUUID()}`;
    const fileId = `file_${crypto.randomUUID()}`;
    const timestamp = Date.now();
    const fileSha256 = await this.fileEngine.hashFile(file);

    // Save local encrypted copy immediately so sender sees inline preview right away
    const fileBytes = new Uint8Array(await file.arrayBuffer());
    await saveEncryptedFile({
      fileId,
      msgId,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      bytes: fileBytes,
    });

    const content = {
      kind: 'file' as const,
      fileId,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
      fileHash: fileSha256,
    };

    const hasTargets = directTargets.length > 0 || relayTargets.length > 0;

    const saved = await saveEncryptedMessage({
      msgId,
      chatUserId,
      senderUserId: this.identity.userId,
      senderDeviceId: this.localDevice.deviceId,
      timestamp,
      status: hasTargets ? 'sending' : 'sent',
      content,
    });
    this.events.onMessage?.(saved);

    if (directTargets.length > 0) {
      void this.fileEngine
        .sendFileOverChannels({
          file,
          fileId,
          msgId,
          chatUserId,
          senderUserId: this.identity.userId,
          senderDeviceId: this.localDevice.deviceId,
          fileSha256,
          targets: directTargets,
        })
        .then(async () => {
          await updateMessageStatus(msgId, 'delivered');
          this.events.onReceipt?.(msgId, 'delivered', this.localDevice.label);
        });
    }

    if (relayTargets.length > 0 && file.size <= MAX_RELAY_FILE_BYTES) {
      void this.sendFileOverRelayToEntries({
        bytes: fileBytes,
        fileId,
        msgId,
        chatUserId,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        fileSha256,
        entries: relayTargets,
      }).then(async (ok) => {
        if (ok) {
          await updateMessageStatus(msgId, 'delivered');
          this.events.onReceipt?.(msgId, 'delivered', this.localDevice.label);
        }
      });
    }

    return saved;
  }

  /**
   * Synced Read Receipts:
   * Sends read receipt both to all of our OWN other linked devices (clearing unread badge everywhere)
   * AND to all active devices of the message sender (turning ticks double-blue immediately).
   */
  public async sendReadReceipts(chatUserId: string, msgIds: string[]): Promise<void> {
    if (msgIds.length === 0) return;
    const ts = Date.now();

    for (const msgId of msgIds) {
      await updateMessageStatus(msgId, 'read', {
        readByDevice: this.localDevice.label,
        readAt: ts,
      });

      const receipt: DataChannelPacket = {
        type: 'receipt',
        status: 'read',
        msgId,
        chatUserId,
        byUserId: this.identity.userId,
        byDevice: this.localDevice.label,
        byDeviceId: this.localDevice.deviceId,
        ts,
      };

      // 1. Sync to our own other linked devices
      await this.fanOutPacketToUser(this.identity.userId, receipt);
      // 2. Sync to all active devices of the sender contact
      if (chatUserId !== this.identity.userId) {
        await this.fanOutPacketToUser(chatUserId, receipt);
      }
    }
  }

  private async sendRosterSyncToPeer(entry: PeerConnectionEntry): Promise<void> {
    const ownDevices = (await getAllDevices()).filter(
      (d) => d.userId === this.identity.userId
    );
    const isOwnDevice = entry.peerUserId === this.identity.userId;
    const contacts = isOwnDevice
      ? (await getAllUsers()).filter((u) => !u.isSelf)
      : undefined;

    await this.sendPacketToPeer(entry, {
      type: 'roster_sync',
      userId: this.identity.userId,
      devices: ownDevices,
      contacts,
    });
  }

  private async syncRosterToOwnDevices(): Promise<void> {
    for (const entry of this.peers.values()) {
      if (entry.peerUserId === this.identity.userId) {
        await this.sendRosterSyncToPeer(entry);
      }
    }
  }

  private async handleInboundFileCompleted(meta: {
    fileId: string;
    msgId: string;
    chatUserId: string;
    senderUserId: string;
    senderDeviceId: string;
    fileName: string;
    mimeType: string;
    size: number;
    fileHash: string;
  }): Promise<void> {
    const resolvedChatUserId =
      meta.senderUserId === this.identity.userId ? meta.chatUserId : meta.senderUserId;

    const saved = await saveEncryptedMessage({
      msgId: meta.msgId,
      chatUserId: resolvedChatUserId,
      senderUserId: meta.senderUserId,
      senderDeviceId: meta.senderDeviceId,
      timestamp: Date.now(),
      status: 'delivered',
      content: {
        kind: 'file',
        fileId: meta.fileId,
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        fileSize: meta.size,
        fileHash: meta.fileHash,
      },
    });
    this.events.onMessage?.(saved);
  }

  private async handleEncryptedChatPacket(
    entry: PeerConnectionEntry,
    rawFrame: string,
    receivedVia: 'dc' | 'relay'
  ): Promise<void> {
    if (!entry.keys) return;
    let packet: DataChannelPacket;
    try {
      packet = await decryptChannelPacket<DataChannelPacket>(
        entry.keys.sessionKey,
        rawFrame
      );
    } catch {
      return;
    }

    const replyOptions = receivedVia === 'relay' ? { preferRelay: true } : undefined;

    // Any validly decrypted packet proves both peers hold matching hybrid PQ keys
    if (!entry.relayConfirmed) {
      entry.relayConfirmed = true;
      entry.connected = true;
      void setDeviceOnlineState(entry.peerDeviceId, true);
      this.events.onRosterUpdated?.();
    }

    switch (packet.type) {
      case 'chat_message': {
        // Resolve logical conversation ID: if sent by our own other device, preserve target chatUserId;
        // if sent by a contact, group under senderUserId!
        const logicalChatId =
          packet.senderUserId === this.identity.userId
            ? packet.chatUserId
            : packet.senderUserId;

        const saved = await saveEncryptedMessage({
          msgId: packet.msgId,
          chatUserId: logicalChatId,
          senderUserId: packet.senderUserId,
          senderDeviceId: packet.senderDeviceId,
          timestamp: packet.timestamp,
          status: 'delivered',
          content: packet.content,
        });
        this.events.onMessage?.(saved);

        // Immediately send delivered receipt back over the same working path
        if (packet.senderUserId !== this.identity.userId) {
          await this.sendPacketToPeer(
            entry,
            {
              type: 'receipt',
              status: 'delivered',
              msgId: packet.msgId,
              chatUserId: logicalChatId,
              byUserId: this.identity.userId,
              byDevice: this.localDevice.label,
              byDeviceId: this.localDevice.deviceId,
              ts: Date.now(),
            },
            replyOptions
          );
        }
        break;
      }

      case 'receipt': {
        await updateMessageStatus(packet.msgId, packet.status, {
          readByDevice: packet.byDevice,
          readAt: packet.ts,
        });
        this.events.onReceipt?.(packet.msgId, packet.status, packet.byDevice);
        break;
      }

      case 'pq_session_ack': {
        entry.relayConfirmed = true;
        entry.connected = true;
        entry.lastSeenAt = Date.now();
        void setDeviceOnlineState(entry.peerDeviceId, true);
        this.events.onRosterUpdated?.();
        void this.sendRosterSyncToPeer(entry);
        void this.flushPendingMessagesToPeer(entry);
        break;
      }

      case 'pq_heartbeat': {
        entry.lastSeenAt = Date.now();
        await this.sendPacketToPeer(
          entry,
          {
            type: 'pq_heartbeat_ack',
            roomHash: entry.roomHash,
            ts: Date.now(),
          },
          replyOptions
        );
        break;
      }

      case 'pq_heartbeat_ack': {
        entry.lastSeenAt = Date.now();
        break;
      }

      case 'relay_file_start': {
        if (packet.size > MAX_RELAY_FILE_BYTES) return;
        const resolvedChatUserId =
          packet.senderUserId === this.identity.userId
            ? packet.chatUserId
            : packet.senderUserId;
        this.inboundRelayFiles.set(packet.fileId, {
          fileId: packet.fileId,
          msgId: packet.msgId,
          chatUserId: resolvedChatUserId,
          senderUserId: packet.senderUserId,
          senderDeviceId: packet.senderDeviceId,
          fileName: packet.fileName,
          mimeType: packet.mimeType,
          size: packet.size,
          totalChunks: packet.totalChunks,
          fileSha256: packet.fileSha256,
          chunks: new Array<Uint8Array | null>(packet.totalChunks).fill(null),
          receivedCount: 0,
          receivedBytes: 0,
          startedAt: Date.now(),
        });
        this.events.onFileTransferProgress?.({
          fileId: packet.fileId,
          msgId: packet.msgId,
          chatUserId: resolvedChatUserId,
          fileName: packet.fileName,
          mimeType: packet.mimeType,
          size: packet.size,
          direction: 'download',
          transferredBytes: 0,
          chunksCompleted: 0,
          totalChunks: packet.totalChunks,
          status: 'transferring',
          speedBytesPerSec: 0,
        });
        break;
      }

      case 'relay_file_chunk': {
        const state = this.inboundRelayFiles.get(packet.fileId);
        if (!state || packet.index < 0 || packet.index >= state.totalChunks) return;
        if (state.chunks[packet.index] === null) {
          const bytes = fromBase64(packet.data);
          state.chunks[packet.index] = bytes;
          state.receivedCount += 1;
          state.receivedBytes += bytes.byteLength;
          const elapsedSec = Math.max(0.1, (Date.now() - state.startedAt) / 1000);
          this.events.onFileTransferProgress?.({
            fileId: state.fileId,
            msgId: state.msgId,
            chatUserId: state.chatUserId,
            fileName: state.fileName,
            mimeType: state.mimeType,
            size: state.size,
            direction: 'download',
            transferredBytes: state.receivedBytes,
            chunksCompleted: state.receivedCount,
            totalChunks: state.totalChunks,
            status: 'transferring',
            speedBytesPerSec: Math.round(state.receivedBytes / elapsedSec),
          });
        }
        break;
      }

      case 'relay_file_end': {
        const state = this.inboundRelayFiles.get(packet.fileId);
        if (!state) return;
        this.inboundRelayFiles.delete(packet.fileId);

        if (state.receivedCount < state.totalChunks) {
          this.events.onFileTransferProgress?.({
            fileId: state.fileId,
            msgId: state.msgId,
            chatUserId: state.chatUserId,
            fileName: state.fileName,
            mimeType: state.mimeType,
            size: state.size,
            direction: 'download',
            transferredBytes: state.receivedBytes,
            chunksCompleted: state.receivedCount,
            totalChunks: state.totalChunks,
            status: 'failed',
            speedBytesPerSec: 0,
            error: 'Transfer incomplete. Ask sender to retry.',
          });
          return;
        }

        const merged = new Uint8Array(state.receivedBytes);
        let offset = 0;
        for (const chunk of state.chunks) {
          if (chunk) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
          }
        }

        // Verify SHA-256 integrity if provided
        if (state.fileSha256) {
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', merged));
          const computedHex = Array.from(digest)
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
          if (computedHex !== state.fileSha256) {
            this.events.onFileTransferProgress?.({
              fileId: state.fileId,
              msgId: state.msgId,
              chatUserId: state.chatUserId,
              fileName: state.fileName,
              mimeType: state.mimeType,
              size: state.size,
              direction: 'download',
              transferredBytes: state.receivedBytes,
              chunksCompleted: state.receivedCount,
              totalChunks: state.totalChunks,
              status: 'failed',
              speedBytesPerSec: 0,
              error: 'File SHA-256 integrity check failed.',
            });
            return;
          }
        }

        await saveEncryptedFile({
          fileId: state.fileId,
          msgId: state.msgId,
          fileName: state.fileName,
          mimeType: state.mimeType,
          bytes: merged,
        });

        await this.handleInboundFileCompleted({
          fileId: state.fileId,
          msgId: state.msgId,
          chatUserId: state.chatUserId,
          senderUserId: state.senderUserId,
          senderDeviceId: state.senderDeviceId,
          fileName: state.fileName,
          mimeType: state.mimeType,
          size: merged.byteLength,
          fileHash: state.fileSha256,
        });

        this.events.onFileTransferProgress?.({
          fileId: state.fileId,
          msgId: state.msgId,
          chatUserId: state.chatUserId,
          fileName: state.fileName,
          mimeType: state.mimeType,
          size: merged.byteLength,
          direction: 'download',
          transferredBytes: merged.byteLength,
          chunksCompleted: state.totalChunks,
          totalChunks: state.totalChunks,
          status: 'completed',
          speedBytesPerSec: 0,
        });

        if (state.senderUserId !== this.identity.userId) {
          await this.sendPacketToPeer(entry, {
            type: 'receipt',
            status: 'delivered',
            msgId: state.msgId,
            chatUserId: state.chatUserId,
            byUserId: this.identity.userId,
            byDevice: this.localDevice.label,
            byDeviceId: this.localDevice.deviceId,
            ts: Date.now(),
          });
        }
        break;
      }

      case 'roster_sync': {
        for (const dev of packet.devices) {
          if (dev.deviceId !== this.localDevice.deviceId) {
            await upsertDevice(dev);
          }
        }
        if (packet.contacts && entry.peerUserId === this.identity.userId) {
          for (const contact of packet.contacts) {
            if (!contact.isSelf) {
              await upsertUser(contact);
              await this.signaling.subscribeSecret(contact.rendezvousSecret);
              for (const extra of contact.extraRendezvousSecrets ?? []) {
                await this.signaling.subscribeSecret(extra);
              }
            }
          }
        }
        this.events.onRosterUpdated?.();
        break;
      }

      case 'call_offer': {
        if (this.callState.phase !== 'idle') {
          await this.sendPacketToPeer(entry, {
            type: 'call_rejected',
            callId: packet.callId,
            byDevice: this.localDevice.label,
            reason: 'busy',
          });
          return;
        }
        this.setCallState({
          phase: 'incoming',
          callId: packet.callId,
          peerUserId: packet.fromUserId,
          peerDisplayName: packet.fromDisplayName,
          fromDeviceId: packet.fromDeviceId,
          fromDeviceLabel: packet.fromDeviceLabel,
          mediaType: packet.mediaType,
          strictPq: packet.strictPq,
          offerSdp: packet.sdp,
        });
        break;
      }

      case 'call_answer': {
        if (
          this.callState.phase === 'outgoing' &&
          this.callState.callId === packet.callId &&
          this.callPc
        ) {
          this.activeCallPeerDeviceId = packet.fromDeviceId;
          await this.callPc.setRemoteDescription(new RTCSessionDescription(packet.sdp));
          for (const cand of this.pendingCallIce) {
            await this.callPc.addIceCandidate(cand).catch(() => {});
          }
          this.pendingCallIce = [];

          this.setCallState({
            phase: 'active',
            callId: packet.callId,
            peerUserId: this.callState.peerUserId,
            peerDisplayName: this.callState.peerDisplayName,
            peerDeviceId: packet.fromDeviceId,
            peerDeviceLabel: packet.fromDeviceLabel,
            mediaType: this.callState.mediaType,
            strictPq: this.callState.strictPq,
            connectedAt: Date.now(),
          });
        }
        break;
      }

      case 'call_ice': {
        if (
          this.callPc &&
          this.callState.phase !== 'idle' &&
          this.callState.phase !== 'claimed_elsewhere' &&
          this.callState.callId === packet.callId
        ) {
          if (this.callPc.remoteDescription) {
            await this.callPc.addIceCandidate(packet.candidate).catch(() => {});
          } else {
            this.pendingCallIce.push(packet.candidate);
          }
        }
        break;
      }

      case 'call_claimed': {
        // First-to-answer wins: stop ringing on this device and inform user which device answered
        if (
          this.callState.phase === 'incoming' &&
          this.callState.callId === packet.callId
        ) {
          const peerDisplayName = this.callState.peerDisplayName;
          this.setCallState({
            phase: 'claimed_elsewhere',
            callId: packet.callId,
            peerDisplayName,
            claimedBy: packet.claimedBy,
          });
          window.setTimeout(() => {
            if (
              this.callState.phase === 'claimed_elsewhere' &&
              this.callState.callId === packet.callId
            ) {
              this.setCallState({ phase: 'idle' });
            }
          }, 4000);
        }
        break;
      }

      case 'call_rejected': {
        if (
          (this.callState.phase === 'outgoing' || this.callState.phase === 'incoming') &&
          this.callState.callId === packet.callId
        ) {
          this.cleanupCallResources();
          this.setCallState({ phase: 'idle' });
        }
        break;
      }

      case 'call_ended': {
        if (
          this.callState.phase !== 'idle' &&
          this.callState.phase !== 'claimed_elsewhere' &&
          this.callState.callId === packet.callId
        ) {
          this.cleanupCallResources();
          this.setCallState({ phase: 'idle' });
        }
        break;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Voice & Video Calling (Simultaneous Ringing + Call Claiming + Strict PQ)
  // ---------------------------------------------------------------------------

  private setupStrictPqMediaWorker(mediaRawKey: Uint8Array<ArrayBuffer>): Worker {
    if (this.mediaWorker) {
      this.mediaWorker.terminate();
    }
    const worker = new Worker(new URL('../crypto/mediaWorker.ts', import.meta.url), {
      type: 'module',
    });
    const copy = new Uint8Array(new ArrayBuffer(mediaRawKey.byteLength));
    copy.set(mediaRawKey);
    worker.postMessage({ type: 'setKey', rawKey: copy.buffer }, [copy.buffer]);
    this.mediaWorker = worker;
    return worker;
  }

  private applyStrictPqTransform(
    pc: RTCPeerConnection,
    worker: Worker
  ): void {
    const ScriptTransformCtor = (
      window as unknown as {
        RTCRtpScriptTransform?: new (
          w: Worker,
          opts?: Record<string, unknown>
        ) => unknown;
      }
    ).RTCRtpScriptTransform;

    for (const sender of pc.getSenders()) {
      const s = sender as unknown as {
        transform?: unknown;
        createEncodedStreams?: () => { readable: ReadableStream; writable: WritableStream };
      };
      if (ScriptTransformCtor) {
        s.transform = new ScriptTransformCtor(worker, { operation: 'encrypt' });
      } else if (typeof s.createEncodedStreams === 'function') {
        try {
          const { readable, writable } = s.createEncodedStreams();
          worker.postMessage(
            { type: 'attachStreams', operation: 'encrypt', readable, writable },
            [readable as unknown as Transferable, writable as unknown as Transferable]
          );
        } catch {
          // Graceful fallback to DTLS-SRTP if browser restricts encoded streams
        }
      }
    }

    pc.ontrack = (event) => {
      const receiver = event.receiver as unknown as {
        transform?: unknown;
        createEncodedStreams?: () => { readable: ReadableStream; writable: WritableStream };
      };
      if (ScriptTransformCtor) {
        receiver.transform = new ScriptTransformCtor(worker, { operation: 'decrypt' });
      } else if (typeof receiver.createEncodedStreams === 'function') {
        try {
          const { readable, writable } = receiver.createEncodedStreams();
          worker.postMessage(
            { type: 'attachStreams', operation: 'decrypt', readable, writable },
            [readable as unknown as Transferable, writable as unknown as Transferable]
          );
        } catch {
          // Fallback to DTLS-SRTP
        }
      }
      this.attachRemoteTrack(event);
    };
  }

  private attachRemoteTrack(event: RTCTrackEvent): void {
    if (!this.remoteStream) {
      this.remoteStream = new MediaStream();
    }
    const stream = event.streams[0] ?? this.remoteStream;
    if (!event.streams[0]) {
      this.remoteStream.addTrack(event.track);
    } else {
      this.remoteStream = stream;
    }
    this.events.onMediaStreamsChange?.(this.localStream, this.remoteStream);
  }

  public async startCall(
    peerUserId: string,
    peerDisplayName: string,
    mediaType: 'audio' | 'video',
    strictPq: boolean
  ): Promise<void> {
    if (this.callState.phase !== 'idle') return;

    const callId = `call_${crypto.randomUUID()}`;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: mediaType === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
    });
    this.localStream = stream;
    this.remoteStream = new MediaStream();
    this.events.onMediaStreamsChange?.(this.localStream, this.remoteStream);

    const pcConfig: RTCConfiguration & { encodedInsertableStreams?: boolean } = {
      ...RTC_CONFIG,
      ...(strictPq ? { encodedInsertableStreams: true } : {}),
    };
    const pc = new RTCPeerConnection(pcConfig);
    this.callPc = pc;

    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }

    // Grab first connected peer's hybrid media sub-key when Strict PQ mode is toggled on
    const peerEntries = Array.from(this.peers.values()).filter(
      (p) => p.peerUserId === peerUserId && p.keys
    );
    if (strictPq && peerEntries[0]?.keys) {
      const worker = this.setupStrictPqMediaWorker(peerEntries[0].keys.mediaRawKey);
      this.applyStrictPqTransform(pc, worker);
    } else {
      pc.ontrack = (event) => this.attachRemoteTrack(event);
    }

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const packet: DataChannelPacket = {
        type: 'call_ice',
        callId,
        fromDeviceId: this.localDevice.deviceId,
        candidate: event.candidate.toJSON(),
      };
      if (this.activeCallPeerDeviceId) {
        const target = this.peers.get(this.activeCallPeerDeviceId);
        if (target) void this.sendPacketToPeer(target, packet);
      } else {
        void this.fanOutPacketToUser(peerUserId, packet);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    this.setCallState({
      phase: 'outgoing',
      callId,
      peerUserId,
      peerDisplayName,
      mediaType,
      strictPq,
      startedAt: Date.now(),
    });

    // Simultaneous Ringing: fan-out call_offer to ALL online devices of peerUserId
    await this.fanOutPacketToUser(peerUserId, {
      type: 'call_offer',
      callId,
      fromUserId: this.identity.userId,
      fromDisplayName: this.identity.displayName,
      fromDeviceId: this.localDevice.deviceId,
      fromDeviceLabel: this.localDevice.label,
      mediaType,
      strictPq,
      sdp: offer,
    });
  }

  public async acceptIncomingCall(): Promise<void> {
    if (this.callState.phase !== 'incoming') return;
    const incoming = this.callState;

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video:
        incoming.mediaType === 'video'
          ? { width: { ideal: 1280 }, height: { ideal: 720 } }
          : false,
    });
    this.localStream = stream;
    this.remoteStream = new MediaStream();
    this.events.onMediaStreamsChange?.(this.localStream, this.remoteStream);

    const pcConfig: RTCConfiguration & { encodedInsertableStreams?: boolean } = {
      ...RTC_CONFIG,
      ...(incoming.strictPq ? { encodedInsertableStreams: true } : {}),
    };
    const pc = new RTCPeerConnection(pcConfig);
    this.callPc = pc;
    this.activeCallPeerDeviceId = incoming.fromDeviceId;

    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }

    const callerPeer = this.peers.get(incoming.fromDeviceId);
    if (incoming.strictPq && callerPeer?.keys) {
      const worker = this.setupStrictPqMediaWorker(callerPeer.keys.mediaRawKey);
      this.applyStrictPqTransform(pc, worker);
    } else {
      pc.ontrack = (event) => this.attachRemoteTrack(event);
    }

    pc.onicecandidate = (event) => {
      if (!event.candidate || !callerPeer) return;
      void this.sendPacketToPeer(callerPeer, {
        type: 'call_ice',
        callId: incoming.callId,
        fromDeviceId: this.localDevice.deviceId,
        candidate: event.candidate.toJSON(),
      });
    };

    await pc.setRemoteDescription(new RTCSessionDescription(incoming.offerSdp));
    for (const cand of this.pendingCallIce) {
      await pc.addIceCandidate(cand).catch(() => {});
    }
    this.pendingCallIce = [];

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    // 1. Send call_answer directly to caller device
    if (callerPeer) {
      await this.sendPacketToPeer(callerPeer, {
        type: 'call_answer',
        callId: incoming.callId,
        fromUserId: this.identity.userId,
        fromDeviceId: this.localDevice.deviceId,
        fromDeviceLabel: this.localDevice.label,
        sdp: answer,
      });
    }

    // 2. First-to-Answer Wins: broadcast call_claimed to all our OWN other linked devices
    await this.fanOutPacketToUser(this.identity.userId, {
      type: 'call_claimed',
      callId: incoming.callId,
      claimedBy: this.localDevice.label,
      claimedByDeviceId: this.localDevice.deviceId,
      ts: Date.now(),
    });

    this.setCallState({
      phase: 'active',
      callId: incoming.callId,
      peerUserId: incoming.peerUserId,
      peerDisplayName: incoming.peerDisplayName,
      peerDeviceId: incoming.fromDeviceId,
      peerDeviceLabel: incoming.fromDeviceLabel,
      mediaType: incoming.mediaType,
      strictPq: incoming.strictPq,
      connectedAt: Date.now(),
    });
  }

  public async rejectIncomingCall(): Promise<void> {
    if (this.callState.phase !== 'incoming') return;
    const { callId, peerUserId } = this.callState;
    const rejectPacket: DataChannelPacket = {
      type: 'call_rejected',
      callId,
      byDevice: this.localDevice.label,
    };
    await this.fanOutPacketToUser(peerUserId, rejectPacket);
    await this.fanOutPacketToUser(this.identity.userId, rejectPacket);
    this.cleanupCallResources();
    this.setCallState({ phase: 'idle' });
  }

  public async endCall(): Promise<void> {
    if (this.callState.phase === 'idle' || this.callState.phase === 'claimed_elsewhere') {
      return;
    }
    const callId = this.callState.callId;
    const peerUserId = this.callState.peerUserId;
    await this.fanOutPacketToUser(peerUserId, {
      type: 'call_ended',
      callId,
      byDevice: this.localDevice.label,
    });
    this.cleanupCallResources();
    this.setCallState({ phase: 'idle' });
  }

  public toggleMute(muted: boolean): void {
    this.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = !muted;
    });
  }

  public toggleCamera(cameraOff: boolean): void {
    this.localStream?.getVideoTracks().forEach((t) => {
      t.enabled = !cameraOff;
    });
  }

  public async toggleScreenShare(enable: boolean): Promise<boolean> {
    if (!this.callPc || !this.localStream) return false;
    try {
      if (enable) {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        const screenTrack = screenStream.getVideoTracks()[0];
        const sender = this.callPc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender && screenTrack) {
          await sender.replaceTrack(screenTrack);
          screenTrack.onended = () => {
            void this.toggleScreenShare(false);
          };
          return true;
        }
        return false;
      } else {
        const camTrack = this.localStream.getVideoTracks()[0];
        const sender = this.callPc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender && camTrack) {
          await sender.replaceTrack(camTrack);
        }
        return false;
      }
    } catch {
      return false;
    }
  }

  private cleanupCallResources(): void {
    if (this.callPc) {
      try {
        this.callPc.close();
      } catch {
        // ignore
      }
      this.callPc = null;
    }
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    this.remoteStream = null;
    this.activeCallPeerDeviceId = null;
    this.pendingCallIce = [];
    if (this.mediaWorker) {
      this.mediaWorker.postMessage({ type: 'clearKey' });
      this.mediaWorker.terminate();
      this.mediaWorker = null;
    }
    this.events.onMediaStreamsChange?.(null, null);
  }

  public destroy(): void {
    if (this.presenceTimer !== null) window.clearInterval(this.presenceTimer);
    if (this.livenessTimer !== null) window.clearInterval(this.livenessTimer);
    if (this.deliveryRetryTimer !== null) window.clearInterval(this.deliveryRetryTimer);
    if (this.handleOnlineEvent) {
      window.removeEventListener('online', this.handleOnlineEvent);
      this.handleOnlineEvent = null;
    }
    if (this.handleWakeEvent) {
      window.removeEventListener('focus', this.handleWakeEvent);
      window.removeEventListener('pageshow', this.handleWakeEvent);
      this.handleWakeEvent = null;
    }
    if (this.handleVisibilityEvent) {
      document.removeEventListener('visibilitychange', this.handleVisibilityEvent);
      this.handleVisibilityEvent = null;
    }
    this.cleanupCallResources();
    for (const entry of this.peers.values()) {
      try {
        entry.pc.close();
      } catch {
        // ignore
      }
    }
    this.peers.clear();
    this.earlyIceBuffer.clear();
    this.initiatingPeers.clear();
    this.flushingPeers.clear();
    this.lastResetSentAt.clear();
    this.inboundRelayFiles.clear();
    this.signaling.destroy();
  }
}
