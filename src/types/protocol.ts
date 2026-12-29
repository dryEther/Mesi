export interface UserPublicKeyBundle {
  ed25519PublicKey: string; // Base64 32 bytes
  mlDsa65PublicKey: string; // Base64 1952 bytes (FIPS 204 ML-DSA-65)
}

export interface UserIdentitySecrets {
  userId: string; // 32-char hex SHA-256 prefix of (Ed25519 || ML-DSA-65)
  handle: string; // normalized local handle (e.g. "alice")
  homeRelayUrl: string; // normalized https:// origin (e.g. "https://mesi-relay.example.workers.dev")
  displayName: string;
  seedPhrase: string; // 12 or 24-word BIP-39 mnemonic
  ed25519PublicKey: string;
  ed25519SecretKey: string;
  mlDsa65PublicKey: string;
  mlDsa65SecretKey: string;
  vaultBackupKeyB64: string; // 32-byte AES-256-GCM key derived from seedPhrase
  createdAt: number;
}

export interface DevicePublicKeyBundle {
  deviceId: string;
  mailboxId: string; // 32-char hex blind dropbox identifier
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
  ed25519Signature: string; // signed by device Ed25519 key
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
  nonce: string; // Base64 12 bytes
  ciphertext: string; // Base64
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
  skippedKeys: Record<string, string>; // "dhPub:msgNum" -> base64 messageKey
  updatedAt: number;
}

export interface MediaAttachmentMeta {
  blobId: string;
  relayUrl: string;
  mailboxId: string;
  fileName: string;
  mimeType: string;
  size: number;
  keyB64: string;
  nonceB64: string;
  localDataUrl?: string;
}

export type DecryptedEnvelopeContent =
  | {
      kind: 'chat';
      messageId: string;
      text: string;
      timestamp: number;
    }
  | {
      kind: 'media';
      messageId: string;
      caption?: string;
      media: Omit<MediaAttachmentMeta, 'localDataUrl'>;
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
      timestamp: number;
    }
  | {
      kind: 'call_offer';
      callId: string;
      mode: 'audio' | 'video';
      sdp: string;
      mediaKeyB64: string; // 256-bit PQ-derived frame encryption key
      timestamp: number;
    }
  | {
      kind: 'call_answer';
      callId: string;
      sdp: string;
      timestamp: number;
    }
  | {
      kind: 'call_ice';
      callId: string;
      candidate: RTCIceCandidateInit;
      timestamp: number;
    }
  | {
      kind: 'call_end';
      callId: string;
      reason: 'hangup' | 'declined' | 'busy' | 'missed';
      timestamp: number;
    };

/**
 * Sealed Sender Envelope transported through any Federated Blind Relay.
 * The relay only sees `recipientMailboxId` in the URL and opaque ciphertext here.
 */
export interface SealedSenderEnvelope {
  v: 2;
  mode: 'pqxdh_init' | 'ratchet';
  // Present in pqxdh_init:
  ephX25519Pub?: string;
  spkId?: string;
  spkKemCt?: string; // ML-KEM-768 ciphertext against recipient signed prekey
  otpkId?: string;
  otpkKemCt?: string; // Optional ML-KEM-768 ciphertext against popped one-time prekey
  // Present in ratchet:
  senderMailboxTag?: string; // 16-byte blind lookup hint (SHA-256(peerMailboxId || rootKey) or senderMailboxId encrypted inside sealed header)
  dhPub?: string;
  msgNum?: number;
  pqRekeyCt?: string; // Periodic ML-KEM-768 post-compromise ratchet ciphertext
  // Always present:
  nonce: string;
  ciphertext: string; // Encrypts SealedInnerPayload (includes sender identity + cert + DecryptedEnvelopeContent)
}

export interface SealedInnerPayload {
  senderUserId: string;
  senderHandle: string;
  senderRelayUrl: string;
  senderDisplayName: string;
  senderUserPublicKeys: UserPublicKeyBundle;
  senderDeviceCert: DevicePublicKeyBundle;
  senderMailboxId: string;
  signature: string; // Ed25519 device signature over canonical content JSON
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
  fullHandle: string; // @handle@host
  displayName: string;
  userPublicKeys: UserPublicKeyBundle;
  safetyNumber: string;
  verified: boolean;
  keyChangedWarning?: boolean;
  devices: ContactDeviceRef[];
  unreadCount: number;
  lastMessagePreview?: string;
  lastMessageAt?: number;
  createdAt: number;
}

export type MessageStatus = 'queued' | 'stored' | 'delivered' | 'read' | 'failed';

export interface MessageRecord {
  id: string;
  peerUserId: string;
  senderUserId: string;
  direction: 'outgoing' | 'incoming';
  kind: 'text' | 'media' | 'call_log';
  text: string;
  media?: MediaAttachmentMeta;
  callMeta?: {
    callId: string;
    mode: 'audio' | 'video';
    outcome: 'completed' | 'missed' | 'declined' | 'outgoing';
    durationSec?: number;
  };
  status: MessageStatus;
  timestamp: number;
}

export interface OutboxRecord {
  id: string;
  messageId?: string;
  targetUserId: string;
  targetHandle: string;
  targetRelayUrl: string;
  priority: 'normal' | 'call';
  content: DecryptedEnvelopeContent;
  attempts: number;
  nextRetryAt: number;
  createdAt: number;
}

export interface CallLogRecord {
  id: string;
  peerUserId: string;
  peerName: string;
  peerFullHandle: string;
  direction: 'incoming' | 'outgoing';
  mode: 'audio' | 'video';
  outcome: 'completed' | 'missed' | 'declined';
  durationSec: number;
  timestamp: number;
}

export interface RelayCapabilities {
  url: string;
  service: string;
  version: string;
  name: string;
  mode: 'open' | 'invite-only';
  pushEnabled: boolean;
  vapidPublicKey: string | null;
  turnEnabled: boolean;
  maxEnvelopeBytes: number;
  maxMediaBytes: number;
  shards: number;
  reachable: boolean;
  latencyMs?: number;
}

export interface VaultBackupSnapshot {
  v: 2;
  handle: string;
  homeRelayUrl: string;
  displayName: string;
  contacts: Array<{
    userId: string;
    handle: string;
    homeRelayUrl: string;
    displayName: string;
    userPublicKeys: UserPublicKeyBundle;
    verified: boolean;
  }>;
  updatedAt: number;
}

export interface InvitePayloadV2 {
  v: 2;
  handle: string;
  relayUrl: string;
  userId: string;
  displayName: string;
  pkHash: string; // 256-bit SHA-256 commitment over Ed25519 || ML-DSA-65 for out-of-band verification
}
