export interface UserPublicKeyBundle {
  ed25519PublicKey: string; // base64 (32 bytes)
  mlDsa65PublicKey: string; // base64 (1952 bytes)
}

export interface UserIdentitySecrets {
  userId: string;
  displayName: string;
  ed25519PublicKey: string;
  ed25519SecretKey: string;
  mlDsa65PublicKey: string;
  mlDsa65SecretKey: string;
  networkSecret: string; // base64 32-byte secret for self multi-device rendezvous
  createdAt: number;
}

export interface DevicePublicKeyBundle {
  deviceId: string;
  userId: string;
  label: string;
  os: string;
  x25519PublicKey: string; // base64 (32 bytes)
  mlKem768PublicKey: string; // base64 (1184 bytes)
  ed25519PublicKey: string; // base64 (32 bytes)
  issuedAt: number;
  /** Hybrid cross-signature by the User Identity Keypair */
  ed25519CertSignature: string;
  mlDsa65CertSignature: string;
}

export interface LocalDeviceSecrets {
  deviceId: string;
  userId: string;
  label: string;
  os: string;
  x25519PublicKey: string;
  x25519SecretKey: string;
  mlKem768PublicKey: string;
  mlKem768SecretKey: string;
  ed25519PublicKey: string;
  ed25519SecretKey: string;
  cert: DevicePublicKeyBundle;
}

export interface EncryptedBlobPayload {
  nonce: string; // base64 12-byte IV
  ciphertext: string; // base64 AES-256-GCM ciphertext
}

/** IndexedDB Table Records */
export interface UserRecord {
  userId: string;
  displayName: string;
  isSelf: boolean;
  addedAt: number;
  publicKeys: UserPublicKeyBundle;
  /** Full 256-bit SHA-256(ed25519_pub || mlDsa65_pub) commitment pinned from compact QR */
  expectedKeyHash?: string;
  rendezvousSecret: string; // base64 32-byte shared secret for blind topic hashing
  /** Additional shared rendezvous secrets (e.g. when both peers scan each other's QR codes) */
  extraRendezvousSecrets?: string[];
  safetyNumber: string; // 12-group human-verifiable fingerprint
  verified?: boolean;
}

export interface DeviceRecord {
  deviceId: string;
  userId: string;
  label: string;
  os: string;
  lastSeen: number;
  isOnline: boolean;
  publicKeyBundle: DevicePublicKeyBundle;
}

export type MessageDeliveryStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

export interface MessageRecord {
  msgId: string;
  chatUserId: string;
  senderUserId: string;
  senderDeviceId: string;
  timestamp: number;
  status: MessageDeliveryStatus;
  encryptedPayload: EncryptedBlobPayload;
}

export interface DecryptedMessageContent {
  kind: 'text' | 'file' | 'call_log' | 'system';
  text?: string;
  fileId?: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  fileHash?: string;
  callType?: 'audio' | 'video';
  callOutcome?: 'answered' | 'missed' | 'rejected' | 'claimed';
  callDurationSec?: number;
  claimedBy?: string;
  readByDevice?: string;
  readAt?: number;
}

export interface DecryptedMessage extends Omit<MessageRecord, 'encryptedPayload'> {
  content: DecryptedMessageContent;
}

export interface FileRecord {
  fileId: string;
  msgId: string;
  fileName: string;
  mimeType: string;
  size: number;
  encryptedBlob: EncryptedBlobPayload;
}

export interface SettingRecord {
  key: string;
  value: unknown;
}

/** QR Code Payloads (Full v1 JSON + Compact Scannable v2 QR with 256-bit PQ key commitment) */
export interface DeviceLinkQRPayload {
  v: 1;
  kind: 'device_link';
  userId: string;
  displayName: string;
  networkSecret: string;
  deviceLinkToken: string;
  userPublicKeys: UserPublicKeyBundle;
  /** Signed challenge proving ownership of UserID */
  challenge: string;
  ed25519Signature: string;
  sourceDeviceId: string;
  sourceDeviceLabel: string;
  relayUrl?: string;
}

export interface CompactDeviceLinkQR {
  v: 2;
  k: 'dl';
  u: string; // userId
  n: string; // displayName
  h: string; // base64 SHA-256(ed25519_pub || mlDsa65_pub)
  e: string; // base64 ed25519PublicKey
  s: string; // base64 networkSecret
  t: string; // deviceLinkToken
  c: string; // challenge
  g: string; // ed25519Signature
  d: string; // sourceDeviceLabel
  r?: string; // optional custom relayUrl
}

export interface ContactInviteQRPayload {
  v: 1;
  kind: 'contact_invite';
  userId: string;
  displayName: string;
  userPublicKeys: UserPublicKeyBundle;
  rendezvousSecret: string;
  activeDevices: Array<{
    deviceId: string;
    label: string;
    os: string;
  }>;
  relayUrl?: string;
}

export interface CompactContactInviteQR {
  v: 2;
  k: 'ci';
  u: string; // userId
  n: string; // displayName
  h: string; // base64 SHA-256(ed25519_pub || mlDsa65_pub) — full 256-bit PQ key commitment
  e: string; // base64 ed25519PublicKey
  s: string; // base64 rendezvousSecret
  r?: string; // optional custom relayUrl
}

export type AnyContactInvitePayload = ContactInviteQRPayload | CompactContactInviteQR;
export type AnyDeviceLinkPayload = DeviceLinkQRPayload | CompactDeviceLinkQR;

/** Blind Signaling Wire Format */
export interface BlindEnvelope {
  topic: string; // 64-char hex SHA-256(secret || UTC_hour_window)
  nonce: string; // base64 12-byte IV
  ciphertext: string; // base64 AES-256-GCM of SignalingPayload JSON
}

export type SignalingPayload =
  | {
      type: 'presence_hello';
      fromUserId: string;
      fromDeviceId: string;
      displayName: string;
      deviceCert: DevicePublicKeyBundle;
      userPublicKeys: UserPublicKeyBundle;
      /** Map of peerDeviceId -> active roomHash so half-open sessions self-heal immediately */
      activeRoomHashes?: Record<string, string>;
      ts: number;
    }
  | {
      type: 'pq_offer';
      fromUserId: string;
      fromDeviceId: string;
      toDeviceId: string;
      roomHash: string;
      ephemeralX25519Pub: string;
      mlKem768Pub: string;
      sdp: RTCSessionDescriptionInit;
      deviceCert: DevicePublicKeyBundle;
      userPublicKeys?: UserPublicKeyBundle;
    }
  | {
      type: 'pq_answer';
      fromUserId: string;
      fromDeviceId: string;
      toDeviceId: string;
      roomHash: string;
      ephemeralX25519Pub: string;
      mlKem768Ciphertext: string;
      sdp: RTCSessionDescriptionInit;
      deviceCert: DevicePublicKeyBundle;
      userPublicKeys?: UserPublicKeyBundle;
    }
  | {
      type: 'ice_candidate';
      fromUserId: string;
      fromDeviceId: string;
      toDeviceId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'pq_relay_packet';
      fromUserId: string;
      fromDeviceId: string;
      toDeviceId: string;
      roomHash: string;
      frame: string; // AES-256-GCM EncryptedChannelFrame JSON using hybrid ML-KEM-768 + X25519 sessionKey
    }
  | {
      type: 'pq_session_reset';
      fromUserId: string;
      fromDeviceId: string;
      toDeviceId: string;
      rejectedRoomHash: string;
    }
  | {
      type: 'device_link_request';
      token: string;
      newDeviceId: string;
      label: string;
      os: string;
      x25519PublicKey: string;
      mlKem768PublicKey: string;
      ed25519PublicKey: string;
      challengeSignature: string;
    }
  | {
      type: 'device_link_approved';
      token: string;
      targetDeviceId: string;
      identitySecrets: UserIdentitySecrets;
      deviceCert: DevicePublicKeyBundle;
      contacts: UserRecord[];
      knownDevices: DeviceRecord[];
    };

/** Encrypted WebRTC DataChannel Packets (inside AES-256-GCM session frame) */
export interface EncryptedChannelFrame {
  nonce: string; // base64 12-byte IV
  ciphertext: string; // base64 AES-256-GCM ciphertext
}

export type DataChannelPacket =
  | {
      type: 'chat_message';
      msgId: string;
      chatUserId: string; // Logical conversation counterpart or self sync
      senderUserId: string;
      senderDeviceId: string;
      senderDeviceLabel: string;
      timestamp: number;
      content: DecryptedMessageContent;
    }
  | {
      type: 'receipt';
      status: 'delivered' | 'read';
      msgId: string;
      chatUserId: string;
      byUserId: string;
      byDevice: string;
      byDeviceId: string;
      ts: number;
    }
  | {
      type: 'roster_sync';
      userId: string;
      devices: DeviceRecord[];
      contacts?: UserRecord[];
    }
  | {
      type: 'pq_session_ack';
      roomHash: string;
      fromDeviceId: string;
      ts: number;
    }
  | {
      type: 'pq_heartbeat';
      roomHash: string;
      ts: number;
    }
  | {
      type: 'pq_heartbeat_ack';
      roomHash: string;
      ts: number;
    }
  | {
      type: 'relay_file_start';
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
    }
  | {
      type: 'relay_file_chunk';
      fileId: string;
      index: number;
      totalChunks: number;
      data: string;
    }
  | {
      type: 'relay_file_end';
      fileId: string;
      msgId: string;
    }
  | {
      type: 'call_offer';
      callId: string;
      fromUserId: string;
      fromDisplayName: string;
      fromDeviceId: string;
      fromDeviceLabel: string;
      mediaType: 'audio' | 'video';
      strictPq: boolean;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'call_answer';
      callId: string;
      fromUserId: string;
      fromDeviceId: string;
      fromDeviceLabel: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'call_ice';
      callId: string;
      fromDeviceId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'call_claimed';
      callId: string;
      claimedBy: string;
      claimedByDeviceId: string;
      ts: number;
    }
  | {
      type: 'call_rejected';
      callId: string;
      byDevice: string;
      reason?: string;
    }
  | {
      type: 'call_ended';
      callId: string;
      byDevice: string;
    };

/** Dedicated File Transfer DataChannel Packets */
export type FileTransferPacket =
  | {
      type: 'file_meta';
      fileId: string;
      msgId: string;
      chatUserId: string;
      senderUserId: string;
      senderDeviceId: string;
      fileName: string;
      mimeType: string;
      size: number;
      chunkSize: number;
      totalChunks: number;
      fileSha256: string;
    }
  | {
      type: 'file_chunk';
      fileId: string;
      index: number;
      totalChunks: number;
      chunkSha256: string;
      data: string; // base64 chunk bytes (inner frame is AES-256-GCM encrypted)
    }
  | {
      type: 'file_ack';
      fileId: string;
      receivedIndex: number;
    }
  | {
      type: 'file_control';
      fileId: string;
      action: 'pause' | 'resume' | 'cancel';
      resumeFromIndex?: number;
    }
  | {
      type: 'file_complete';
      fileId: string;
      msgId: string;
      verified: boolean;
    };

export interface ActiveFileTransfer {
  fileId: string;
  msgId: string;
  chatUserId: string;
  fileName: string;
  mimeType: string;
  size: number;
  direction: 'upload' | 'download';
  transferredBytes: number;
  chunksCompleted: number;
  totalChunks: number;
  status: 'transferring' | 'paused' | 'completed' | 'failed' | 'cancelled';
  speedBytesPerSec: number;
  error?: string;
}

export type CallState =
  | { phase: 'idle' }
  | {
      phase: 'outgoing';
      callId: string;
      peerUserId: string;
      peerDisplayName: string;
      mediaType: 'audio' | 'video';
      strictPq: boolean;
      startedAt: number;
    }
  | {
      phase: 'incoming';
      callId: string;
      peerUserId: string;
      peerDisplayName: string;
      fromDeviceId: string;
      fromDeviceLabel: string;
      mediaType: 'audio' | 'video';
      strictPq: boolean;
      offerSdp: RTCSessionDescriptionInit;
    }
  | {
      phase: 'active';
      callId: string;
      peerUserId: string;
      peerDisplayName: string;
      peerDeviceId: string;
      peerDeviceLabel: string;
      mediaType: 'audio' | 'video';
      strictPq: boolean;
      connectedAt: number;
    }
  | {
      phase: 'claimed_elsewhere';
      callId: string;
      peerDisplayName: string;
      claimedBy: string;
    };
