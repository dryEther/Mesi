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

/**
 * Sender-Hosted On-Demand Media Metadata (0 bytes stored on Cloudflare Workers!).
 * Full encrypted bytes live on the sender's device and stream P2P/TURN when requested.
 */
export interface MediaAttachmentMeta {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  sha256: string;
  thumbDataUrl?: string; // Tiny preview thumbnail for images (< 8 KB)
  transferState: MediaTransferState;
}

export type DecryptedEnvelopeContent =
  | {
      kind: 'chat';
      messageId: string;
      text: string;
      timestamp: number;
    }
  | {
      kind: 'media_offer';
      messageId: string;
      caption?: string;
      media: Omit<MediaAttachmentMeta, 'transferState'>;
      timestamp: number;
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
      timestamp: number;
    }
  | {
      kind: 'call_ring';
      callId: string;
      mode: 'audio' | 'video';
      mediaKeyB64: string;
      preferredPath?: 'mesh' | 'lan' | 'stun' | 'turn' | null;
      timestamp: number;
    }
  | {
      kind: 'call_accept';
      callId: string;
      timestamp: number;
    }
  | {
      kind: 'call_offer';
      callId: string;
      mode: 'audio' | 'video';
      sdp: string;
      mediaKeyB64: string;
      isIceRestart?: boolean;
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
      kind: 'call_ice_batch';
      callId: string;
      candidates: RTCIceCandidateInit[];
      timestamp: number;
    }
  | {
      kind: 'call_end';
      callId: string;
      reason: 'hangup' | 'declined' | 'busy' | 'missed';
      timestamp: number;
    }
  | {
      kind: 'path_probe_offer';
      probeId: string;
      sdp: string;
      turnEnabled: boolean;
      callProto?: number;
      timestamp: number;
    }
  | {
      kind: 'path_probe_answer';
      probeId: string;
      sdp: string;
      turnEnabled: boolean;
      callProto?: number;
      timestamp: number;
    }
  | {
      kind: 'path_probe_ice';
      probeId: string;
      candidate: RTCIceCandidateInit;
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
  senderDeliveryToken?: string; // Exchanged inside PQ-encrypted envelope so replies bypass public lookup
  senderAvatarDataUrl?: string; // Included on initial handshake so contacts see your profile picture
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
  deliveryToken?: string; // Recipient's cryptographic access key (from QR/invite or verified reply)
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
  turnCallsOnly?: boolean;
  turnCapGb?: number | null;
  turnUsedGb?: number;
  turnCapReached?: boolean;
  federatedForwarding: boolean;
  privateByDefault?: boolean;
  maxEnvelopeBytes: number;
  shards: number;
  reachable: boolean;
  latencyMs?: number;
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

export interface InvitePayloadV2 {
  v: 2;
  handle: string;
  relayUrl: string;
  userId: string;
  displayName: string;
  pkHash: string;
  ak?: string; // Cryptographic access key so private-by-default users can be added via QR/link
}
