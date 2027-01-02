export const SAVED_VAULT_PEER_ID = '__saved_vault__';

export interface UserPublicKeyBundle {
  ed25519PublicKey: string; // Base64 32 bytes
  mlDsa65PublicKey: string; // Base64 1952 bytes (FIPS 204 ML-DSA-65)
}

export interface UserIdentitySecrets {
  userId: string; // 32-char hex SHA-256 prefix of (Ed25519 || ML-DSA-65)
  handle: string; // normalized local handle (e.g. "alice")
  homeRelayUrl: string; // normalized https:// origin
  displayName: string;
  avatarDataUrl?: string; // Compact client-cropped JPEG data URL, shared only inside E2E encrypted envelopes
  seedPhrase: string; // 12 or 24-word BIP-39 mnemonic
  ed25519PublicKey: string;
  ed25519SecretKey: string;
  mlDsa65PublicKey: string;
  mlDsa65SecretKey: string;
  vaultBackupKeyB64: string; // 32-byte AES-256-GCM key derived from seedPhrase
  accessKey: string; // 32-char hex per-user cryptographic delivery & discovery key (derived from seedPhrase)
  createdAt: number;
}

export interface DevicePublicKeyBundle {
  deviceId: string;
  mailboxId: string;
  userId: string;
  label: string;
  os: string;
  ed25519PublicKey: string;
  x25519PublicKey: string;
  mlKem768PublicKey: string; // FIPS 203 ML-KEM-768
  issuedAt: number;
  ed25519CertSignature: string;
  mlDsa65CertSignature: string;
}

export interface LocalDeviceSecrets {
  deviceId: string;
  mailboxId: string;
  userId: string;
  label: string;
  os: string;
  ed25519PublicKey: string;
  ed25519SecretKey: string;
  x25519PublicKey: string;
  x25519SecretKey: string;
  mlKem768PublicKey: string;
  mlKem768SecretKey: string;
  cert: DevicePublicKeyBundle;
}

export interface SignedPrekeyPublic {
  keyId: string;
  x25519PublicKey: string;
  mlKem768PublicKey: string;
  createdAt: number;
  ed25519Signature: string;
}

export interface SignedPrekeySecrets extends SignedPrekeyPublic {
  x25519SecretKey: string;
  mlKem768SecretKey: string;
}

export interface OneTimePrekeyPublic {
  keyId: string;
  x25519PublicKey: string;
  mlKem768PublicKey: string;
}

export interface OneTimePrekeySecrets extends OneTimePrekeyPublic {
  x25519SecretKey: string;
  mlKem768SecretKey: string;
  createdAt: number;
}

export interface RemoteDeviceBundle {
  mailboxId: string;
  device: DevicePublicKeyBundle;
  signedPrekey: SignedPrekeyPublic;
  oneTimePrekey: OneTimePrekeyPublic | null;
}

export interface RemoteUserBundle {
  handle: string;
  userId: string;
  displayName: string;
  homeRelayUrl: string;
  userPublicKeys: UserPublicKeyBundle;
  devices: RemoteDeviceBundle[];
}

export interface EncryptedBlobPayload {
  nonce: string;
  ciphertext: string;
}

export interface RatchetSessionState {
  peerMailboxId: string;
  peerUserId: string;
  rootKeyB64: string;
  sendChainKeyB64: string;
  recvChainKeyB64: string;
  sendCount: number;
  recvCount: number;
  localDhPublicKey: string;
  localDhSecretKey: string;
  remoteDhPublicKey: string;
  remoteKemPublicKey: string;
  pqStepsSinceRekey: number;
  skippedKeys: Record<string, string>;
  updatedAt: number;
}

export type MediaTransferState =
  | 'hosted_on_sender'
  | 'available'
  | 'requested'
  | 'transferring'
  | 'downloaded'
  | 'failed';

export interface VoiceNoteMeta {
  durationMs: number;
  waveformPeaks: number[]; // Normalized 0..100 amplitude peaks (32–48 bars)
}

export interface EncryptedOutboxRef {
  blobId: string;
  blobUrl: string;
  fileKeyB64: string;
  nonceB64: string;
  provider: 'r2' | 's3' | 'fs';
}

/**
 * Sender-Hosted On-Demand Media Metadata (0 bytes stored on Cloudflare Workers by default!).
 * Full encrypted bytes live on the sender's device and stream P2P / encrypted fallback when requested.
 */
export interface MediaAttachmentMeta {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  sha256: string;
  thumbDataUrl?: string; // Tiny preview thumbnail for images (< 8 KB)
  transferState: MediaTransferState;
  voiceMeta?: VoiceNoteMeta;
  outboxRef?: EncryptedOutboxRef;
}

export interface MessageReplyRef {
  messageId: string;
  senderName: string;
  preview: string;
  kind?: MessageRecord['kind'];
}

export interface PollOption {
  id: string;
  text: string;
}

export interface PollState {
  pollId: string;
  question: string;
  options: PollOption[];
  multiSelect: boolean;
  anonymous: boolean;
  closed: boolean;
  createdByUserId: string;
  votes: Record<string, string[]>; // userId -> optionIds[]
}

export interface GroupMemberRef {
  userId: string;
  handle: string;
  homeRelayUrl: string;
  displayName: string;
  avatarDataUrl?: string;
  userPublicKeys?: UserPublicKeyBundle;
  deliveryToken?: string;
}

export interface GroupRecord {
  groupId: string; // e.g. "grp_<hex>"
  name: string;
  description?: string;
  epoch: number;
  epochKeyB64: string; // 256-bit AES-GCM group key rotated on member add/remove
  adminUserIds: string[];
  members: GroupMemberRef[];
  muted?: boolean;
  pinned?: boolean;
  pinnedAt?: number;
  archived?: boolean;
  defaultBurnAfterSec?: number;
  unreadCount: number;
  lastMessagePreview?: string;
  lastMessageAt?: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * Extended Sealed-Sender Inner Envelope Content.
 * Real-time voice/video calling is formally deferred to future native clients
 * (see docs/ARCHITECTURE_ROADMAP.md); legacy incoming call/probe envelopes are
 * silently acknowledged and ignored so ratchets never desynchronize.
 */
export type DecryptedEnvelopeContent =
  | {
      kind: 'chat';
      messageId: string;
      text: string;
      timestamp: number;
      replyTo?: MessageReplyRef;
      burnAfterSec?: number;
      silent?: boolean;
      viewOnce?: boolean;
      unlockAt?: number;
      forwarded?: boolean;
      groupId?: string;
      groupEpoch?: number;
      mentions?: string[]; // mentioned userIds or handles
    }
  | {
      kind: 'media_offer';
      messageId: string;
      caption?: string;
      media: Omit<MediaAttachmentMeta, 'transferState'>;
      timestamp: number;
      replyTo?: MessageReplyRef;
      burnAfterSec?: number;
      silent?: boolean;
      viewOnce?: boolean;
      unlockAt?: number;
      forwarded?: boolean;
      groupId?: string;
      groupEpoch?: number;
    }
  | {
      kind: 'media_request';
      transferId: string;
      fileId: string;
      messageId: string;
      timestamp: number;
    }
  | {
      kind: 'media_webrtc_offer';
      transferId: string;
      fileId: string;
      messageId: string;
      sdp: string;
      transferKeyB64: string; // Ephemeral 256-bit AES-GCM chunk key
      timestamp: number;
    }
  | {
      kind: 'media_webrtc_answer';
      transferId: string;
      sdp: string;
      timestamp: number;
    }
  | {
      kind: 'media_webrtc_ice';
      transferId: string;
      candidate: RTCIceCandidateInit;
      timestamp: number;
    }
  | {
      kind: 'media_chunk';
      transferId: string;
      fileId: string;
      messageId: string;
      index: number;
      totalChunks: number;
      fileName: string;
      mimeType: string;
      nonce: string;
      ciphertext: string;
      transferKeyB64?: string;
      timestamp: number;
    }
  | {
      kind: 'media_ack';
      fileId: string;
      messageId: string;
      timestamp: number;
    }
  | {
      kind: 'media_unavailable';
      transferId: string;
      fileId: string;
      messageId: string;
      reason: 'file_deleted' | 'too_large_for_relay';
      timestamp: number;
    }
  | {
      kind: 'receipt';
      messageIds: string[];
      receiptType: 'delivered' | 'read';
      timestamp: number;
    }
  | {
      kind: 'typing';
      isTyping: boolean;
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'reaction';
      messageId: string;
      emoji: string;
      action: 'add' | 'remove';
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'message_edit';
      messageId: string;
      newText: string;
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'message_delete';
      messageId: string;
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'timer_update';
      burnAfterSec: number;
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'view_once_opened';
      messageId: string;
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'checklist_toggle';
      messageId: string;
      itemIndex: number;
      checked: boolean;
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'poll_create';
      messageId: string;
      pollId: string;
      question: string;
      options: PollOption[];
      multiSelect: boolean;
      anonymous: boolean;
      groupId?: string;
      burnAfterSec?: number;
      silent?: boolean;
      timestamp: number;
    }
  | {
      kind: 'poll_vote';
      messageId: string;
      pollId: string;
      optionIds: string[];
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'poll_close';
      messageId: string;
      pollId: string;
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'pin_update';
      messageId: string;
      pinned: boolean;
      groupId?: string;
      timestamp: number;
    }
  | {
      kind: 'group_create';
      groupId: string;
      name: string;
      description?: string;
      epoch: number;
      epochKeyB64: string;
      adminUserIds: string[];
      members: GroupMemberRef[];
      burnAfterSec?: number;
      timestamp: number;
    }
  | {
      kind: 'group_update';
      groupId: string;
      name: string;
      description?: string;
      epoch: number;
      epochKeyB64: string;
      adminUserIds: string[];
      members: GroupMemberRef[];
      actionText: string;
      timestamp: number;
    }
  | {
      kind: 'group_leave';
      groupId: string;
      timestamp: number;
    }
  | {
      kind: 'profile_update';
      displayName: string;
      avatarDataUrl: string | null;
      timestamp: number;
    };

export interface SealedSenderEnvelope {
  v: 2;
  mode: 'pqxdh_init' | 'ratchet';
  ephX25519Pub?: string;
  spkId?: string;
  spkKemCt?: string;
  otpkId?: string;
  otpkKemCt?: string;
  senderMailboxTag?: string;
  dhPub?: string;
  msgNum?: number;
  pqRekeyCt?: string;
  nonce: string;
  ciphertext: string;
}

export interface SealedInnerPayload {
  senderUserId: string;
  senderHandle: string;
  senderRelayUrl: string;
  senderDisplayName: string;
  senderUserPublicKeys: UserPublicKeyBundle;
  senderDeviceCert: DevicePublicKeyBundle;
  senderMailboxId: string;
  senderDeliveryToken?: string;
  senderAvatarDataUrl?: string;
  signature: string;
  content: DecryptedEnvelopeContent;
}

export interface ContactDeviceRef {
  mailboxId: string;
  deviceId: string;
  updatedAt: number;
}

export interface ContactRecord {
  userId: string;
  handle: string;
  homeRelayUrl: string;
  fullHandle: string;
  displayName: string;
  avatarDataUrl?: string;
  userPublicKeys: UserPublicKeyBundle;
  safetyNumber: string;
  verified: boolean;
  keyChangedWarning?: boolean;
  deliveryToken?: string;
  devices: ContactDeviceRef[];
  defaultBurnAfterSec?: number;
  muted?: boolean;
  pinned?: boolean;
  pinnedAt?: number;
  archived?: boolean;
  unreadCount: number;
  lastMessagePreview?: string;
  lastMessageAt?: number;
  createdAt: number;
}

export type MessageStatus = 'queued' | 'stored' | 'delivered' | 'read' | 'failed';

export interface MessageCryptoMeta {
  cipher: string;
  storedAt?: number;
  deliveredAt?: number;
  readAt?: number;
  senderDeviceId?: string;
}

export interface MessageRecord {
  id: string;
  peerUserId: string; // Contact userId, groupId ("grp_..."), or SAVED_VAULT_PEER_ID
  senderUserId: string;
  senderDisplayName?: string;
  direction: 'outgoing' | 'incoming';
  kind: 'text' | 'media' | 'voice' | 'poll' | 'system';
  text: string;
  media?: MediaAttachmentMeta;
  replyTo?: MessageReplyRef;
  reactions?: Record<string, string[]>; // emoji -> userIds[]
  editedAt?: number;
  deleted?: boolean;
  forwarded?: boolean;
  pinned?: boolean;
  starred?: boolean;
  silent?: boolean;
  burnAfterSec?: number;
  expiresAt?: number;
  viewOnce?: boolean;
  viewOnceOpenedAt?: number;
  viewOnceConsumed?: boolean;
  unlockAt?: number;
  poll?: PollState;
  checklistState?: Record<number, boolean>;
  mentions?: string[];
  cryptoMeta?: MessageCryptoMeta;
  status: MessageStatus;
  timestamp: number;
}

export interface OutboxRecord {
  id: string;
  messageId?: string;
  targetUserId: string;
  targetHandle: string;
  targetRelayUrl: string;
  priority: 'normal';
  content: DecryptedEnvelopeContent;
  attempts: number;
  nextRetryAt: number;
  createdAt: number;
}

export interface ScheduledMessageRecord {
  id: string;
  targetThreadId: string; // Contact userId or groupId
  isGroup: boolean;
  text: string;
  sendAt: number;
  silent?: boolean;
  burnAfterSec?: number;
  viewOnce?: boolean;
  replyTo?: MessageReplyRef;
  createdAt: number;
}

export interface WrappedDekBlob {
  saltB64: string;
  nonceB64: string;
  ciphertextB64: string;
  iterations: number;
}

export interface BiometricLockMeta {
  enabled: boolean;
  mode: 'prf' | 'platform-key';
  credentialIdB64: string;
  prfSaltB64?: string;
  spkiPublicKeyB64?: string;
  wrappedDek: {
    nonceB64: string;
    ciphertextB64: string;
  };
  enrolledAt: number;
}

export interface VaultLockConfig {
  enabled: boolean;
  saltB64: string;
  pinHashB64: string;
  duressSaltB64?: string;
  duressPinHashB64?: string;
  /** AES-256-GCM wrapped local database encryption key (present when PIN-locked at rest) */
  wrappedDek?: WrappedDekBlob;
  /** Optional Face ID / Touch ID / Fingerprint unlock metadata */
  biometric?: BiometricLockMeta;
  /** Optional non-sensitive display name shown on lock screen so user knows whose vault it is */
  displayNameHint?: string;
  autoLockMs: number; // 0 = immediate on hidden, 60000 = 1m, 300000 = 5m, 900000 = 15m, -1 = manual only
  updatedAt: number;
}

export interface LinkedDeviceSummary {
  mailboxId: string;
  deviceId: string;
  label?: string;
  platform?: string;
  updatedAt: number;
}

export type ChatWallpaperId =
  | 'default'
  | 'subtle-grid'
  | 'soft-aurora'
  | 'warm-linen'
  | 'midnight-slate'
  | 'deep-pine'
  | 'custom';

export type MessageTextSize = 'small' | 'medium' | 'large';

export type AccentColorId =
  | 'amber'
  | 'emerald'
  | 'ocean'
  | 'indigo'
  | 'violet'
  | 'rose'
  | 'teal'
  | 'custom';

export type BackupSchedule = '6h' | '24h' | '7d';

export interface FolderBackupConfig {
  enabled: boolean;
  folderName?: string;
  schedule: BackupSchedule;
  keepCount: 3 | 5 | 10;
  encryptionMode: 'account-key' | 'custom-password';
  lastAutoBackupAt?: number;
  lastAutoBackupFile?: string;
}

export type MediaOutboxProvider = 'none' | 'r2' | 's3' | 'fs';

export interface RelayCapabilities {
  url: string;
  service: string;
  version: string;
  name: string;
  mode: 'open' | 'invite-only';
  pushEnabled: boolean;
  vapidPublicKey: string | null;
  federatedForwarding: boolean;
  privateByDefault?: boolean;
  maxEnvelopeBytes: number;
  shards: number;
  reachable: boolean;
  latencyMs?: number;
  // Optional host-controlled encrypted offline media outbox (off by default)
  mediaOutboxEnabled?: boolean;
  mediaOutboxProvider?: MediaOutboxProvider;
  mediaOutboxMaxFileMb?: number;
  mediaOutboxTtlHours?: number;
  mediaOutboxMonthlyCapGb?: number | null;
}

export interface VaultBackupSnapshot {
  v: 2;
  handle: string;
  homeRelayUrl: string;
  displayName: string;
  avatarDataUrl?: string;
  contacts: Array<{
    userId: string;
    handle: string;
    homeRelayUrl: string;
    displayName: string;
    avatarDataUrl?: string;
    userPublicKeys: UserPublicKeyBundle;
    deliveryToken?: string;
    verified: boolean;
  }>;
  updatedAt: number;
}

export interface EncryptedVaultArchiveV1 {
  format: 'meshvault-archive';
  v: 1;
  keyMode?: 'password' | 'recovery-phrase';
  exportedAt: number;
  saltB64: string;
  iterations: number;
  nonce: string;
  ciphertext: string;
}

export interface DeviceLinkEnvelopeV1 {
  v: 1;
  exp: number;
  s: string; // PBKDF2 salt (base64)
  n: string; // AES-GCM nonce (base64)
  c: string; // AES-GCM ciphertext (base64)
}

export interface DeviceLinkPayloadV1 {
  handle: string;
  displayName: string;
  homeRelayUrl: string;
  seedPhrase: string;
  createdAt: number;
}

export interface InvitePayloadV2 {
  v: 2;
  handle: string;
  relayUrl: string;
  userId: string;
  displayName: string;
  pkHash: string;
  ak?: string; // Cryptographic access key so private-by-default users can be added via QR/link
}
