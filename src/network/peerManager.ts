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
  deleteContact,
  getAllDevices,
  getAllUsers,
  getSetting,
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

interface PeerConnectionEntry {
  peerUserId: string;
  peerDeviceId: string;
  peerDeviceLabel: string;
  peerOs: string;
  secretB64: string;
  pc: RTCPeerConnection;
  chatChannel: RTCDataChannel | null;
  fileChannel: RTCDataChannel | null;
  handshakeState: InitiatorHandshakeState | null;
  keys: HybridSessionKeys | null;
  isDirectMesh: boolean;
  connected: boolean;
  createdAt: number;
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
  private presenceTimer: number | null = null;
  private pendingLinkToken: { token: string; challenge: string; expiresAt: number } | null = null;
  private handleOnlineEvent: (() => void) | null = null;
  private handleVisibilityEvent: (() => void) | null = null;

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
        void this.subscribeAllTopics().then(() => this.broadcastPresence());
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
    await this.broadcastPresence();

    this.presenceTimer = window.setInterval(() => {
      void this.broadcastPresence();
    }, 10_000);

    this.handleOnlineEvent = () => {
      this.signaling.ensureConnected();
      void this.broadcastPresence();
    };
    this.handleVisibilityEvent = () => {
      if (document.visibilityState === 'visible') {
        this.signaling.ensureConnected();
        void this.subscribeAllTopics().then(() => this.broadcastPresence());
      }
    };
    window.addEventListener('online', this.handleOnlineEvent);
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

  public async broadcastPresence(): Promise<void> {
    const secrets = await this.collectAllRendezvousSecrets();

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
      ts: Date.now(),
    };

    for (const secret of secrets) {
      await this.signaling.publish(secret, hello);
    }
  }

  /** Reset any stalled unconnected peers, ensure relay connection, and immediately ping peers */
  public async forceReconnect(): Promise<void> {
    for (const [devId, entry] of this.peers.entries()) {
      if (!entry.connected || entry.chatChannel?.readyState !== 'open') {
        try {
          entry.pc.close();
        } catch {
          // ignore
        }
        this.peers.delete(devId);
      }
    }
    this.signaling.ensureConnected();
    await this.subscribeAllTopics();
    await this.broadcastPresence();
    this.events.onRosterUpdated?.();
  }

  public getConnectedDeviceIds(): string[] {
    const ids: string[] = [];
    for (const [devId, entry] of this.peers.entries()) {
      if (entry.connected && entry.chatChannel?.readyState === 'open' && entry.keys) {
        ids.push(devId);
      }
    }
    return ids;
  }

  public getSessionFingerprintForDevice(deviceId: string): string | null {
    return this.peers.get(deviceId)?.keys?.fingerprint ?? null;
  }

  public isDeviceDirectMesh(deviceId: string): boolean {
    return this.peers.get(deviceId)?.isDirectMesh ?? false;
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
      ...(currentRelay && currentRelay !== DEFAULT_RELAY_URL ? { r: currentRelay } : {}),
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
      ...(currentRelay && currentRelay !== DEFAULT_RELAY_URL ? { r: currentRelay } : {}),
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

    // Auto-adopt the inviter's custom relay URL if we are on default/empty relay or not connected
    const currentRelay = this.signaling.getRelayUrl();
    if (
      inviteRelay &&
      inviteRelay !== DEFAULT_RELAY_URL &&
      (!currentRelay ||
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
      const isStaleAttempt =
        existing &&
        (!existing.connected || existing.chatChannel?.readyState !== 'open') &&
        Date.now() - existing.createdAt > 12_000;
      const needsConnection =
        !existing ||
        existing.pc.connectionState === 'failed' ||
        existing.pc.connectionState === 'closed' ||
        existing.pc.connectionState === 'disconnected' ||
        existing.pc.iceConnectionState === 'failed' ||
        Boolean(isStaleAttempt);

      if (needsConnection) {
        if (this.localDevice.deviceId < payload.fromDeviceId) {
          await this.initiatePeerConnection(
            payload.fromUserId,
            payload.deviceCert,
            secretB64
          );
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
            ts: Date.now(),
          });
        }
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
      pc,
      chatChannel: null,
      fileChannel: null,
      handshakeState: null,
      keys: null,
      isDirectMesh: false,
      connected: false,
      createdAt: Date.now(),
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
        void this.signaling.publish(secretB64, {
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
        entry.connected = false;
        void setDeviceOnlineState(cert.deviceId, false);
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
        if (entry.connected) return;
        entry.connected = true;
        void setDeviceOnlineState(entry.peerDeviceId, true);
        this.events.onRosterUpdated?.();
        // Sync device roster automatically on connect
        void this.sendRosterSyncToPeer(entry);
      };
      dc.onopen = markOpen;
      dc.onclose = () => {
        entry.connected = false;
        void setDeviceOnlineState(entry.peerDeviceId, false);
        this.events.onRosterUpdated?.();
      };
      dc.onmessage = (event) => {
        if (typeof event.data !== 'string' || !entry.keys) return;
        void this.handleEncryptedChatPacket(entry, event.data);
      };
      // Handle responder channels that arrive already in 'open' state
      if (dc.readyState === 'open') {
        markOpen();
      }
    } else if (dc.label === 'file-transfer') {
      entry.fileChannel = dc;
      dc.onmessage = (event) => {
        if (typeof event.data !== 'string' || !entry.keys) return;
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

    const entry = this.createPeerEntry(offer.fromUserId, offer.deviceCert, secretB64);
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

    await entry.pc.setRemoteDescription(new RTCSessionDescription(answer.sdp));
    for (const c of entry.pendingIce) {
      await entry.pc.addIceCandidate(c).catch(() => {});
    }
    entry.pendingIce = [];
  }

  // ---------------------------------------------------------------------------
  // Encrypted Multi-Device Fan-Out Messaging & Synced Read Receipts
  // ---------------------------------------------------------------------------

  private async sendPacketToPeer(
    entry: PeerConnectionEntry,
    packet: DataChannelPacket
  ): Promise<boolean> {
    if (!entry.chatChannel || entry.chatChannel.readyState !== 'open' || !entry.keys) {
      return false;
    }
    try {
      const frame = await encryptChannelPacket(entry.keys.sessionKey, packet);
      entry.chatChannel.send(frame);
      return true;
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
      status: deliveredToPeer > 0 ? 'delivered' : 'sent',
      content,
    });

    this.events.onMessage?.(saved);
    return saved;
  }

  public async sendFileMessage(chatUserId: string, file: File): Promise<DecryptedMessage> {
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

    const targets: Array<{ dc: RTCDataChannel; sessionKey: CryptoKey }> = [];
    for (const entry of this.peers.values()) {
      if (
        (entry.peerUserId === chatUserId || entry.peerUserId === this.identity.userId) &&
        entry.fileChannel?.readyState === 'open' &&
        entry.keys
      ) {
        targets.push({ dc: entry.fileChannel, sessionKey: entry.keys.sessionKey });
      }
    }

    const saved = await saveEncryptedMessage({
      msgId,
      chatUserId,
      senderUserId: this.identity.userId,
      senderDeviceId: this.localDevice.deviceId,
      timestamp,
      status: targets.length > 0 ? 'sending' : 'sent',
      content,
    });
    this.events.onMessage?.(saved);

    if (targets.length > 0) {
      void this.fileEngine
        .sendFileOverChannels({
          file,
          fileId,
          msgId,
          chatUserId,
          senderUserId: this.identity.userId,
          senderDeviceId: this.localDevice.deviceId,
          fileSha256,
          targets,
        })
        .then(async () => {
          await updateMessageStatus(msgId, 'delivered');
          this.events.onReceipt?.(msgId, 'delivered', this.localDevice.label);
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
    rawFrame: string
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

        // Immediately send delivered receipt back to sender
        if (packet.senderUserId !== this.identity.userId) {
          await this.sendPacketToPeer(entry, {
            type: 'receipt',
            status: 'delivered',
            msgId: packet.msgId,
            chatUserId: logicalChatId,
            byUserId: this.identity.userId,
            byDevice: this.localDevice.label,
            byDeviceId: this.localDevice.deviceId,
            ts: Date.now(),
          });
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
    if (this.handleOnlineEvent) {
      window.removeEventListener('online', this.handleOnlineEvent);
      this.handleOnlineEvent = null;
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
    this.signaling.destroy();
  }
}
