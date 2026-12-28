import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import type { EncryptedChannelFrame } from '../types/protocol';
import {
  aesGcmDecryptJson,
  aesGcmEncryptJson,
  concatBytes,
  fromBase64,
  sha256,
  toBase64,
  toHex,
} from './pqIdentity';

const encoder = new TextEncoder();

export interface InitiatorHandshakeState {
  roomHash: string;
  ephemeralX25519PublicKey: string;
  ephemeralX25519SecretKey: Uint8Array;
  mlKem768PublicKey: string;
  mlKem768SecretKey: Uint8Array;
}

export interface HybridSessionKeys {
  sessionKey: CryptoKey; // AES-256-GCM key for WebRTC DataChannels
  mediaRawKey: Uint8Array<ArrayBuffer>; // 32-byte raw sub-key transferred to mediaWorker for Strict PQ Calls
  fingerprint: string; // Short verifiable session key confirmation hash
}

/**
 * Derive SessionKey = HKDF-SHA256(ikm = x25519_secret || mlkem_secret, salt = room_hash, info = "meshvault-v1")
 * plus an isolated sub-key for optional Strict PQ frame-level media encryption.
 */
async function deriveHybridSessionKeys(
  x25519Secret: Uint8Array,
  mlKemSecret: Uint8Array,
  roomHash: string
): Promise<HybridSessionKeys> {
  const ikm = concatBytes(x25519Secret, mlKemSecret);
  const saltBytes = encoder.encode(roomHash);

  const hkdfBase = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, [
    'deriveKey',
    'deriveBits',
  ]);

  const sessionKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltBytes,
      info: encoder.encode('meshvault-v1'),
    },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  const mediaBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltBytes,
      info: encoder.encode('meshvault-v1-media-e2ee'),
    },
    hkdfBase,
    256
  );

  const fpBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltBytes,
      info: encoder.encode('meshvault-v1-fingerprint'),
    },
    hkdfBase,
    64
  );

  return {
    sessionKey,
    mediaRawKey: new Uint8Array(mediaBits),
    fingerprint: toHex(new Uint8Array(fpBits)).toUpperCase(),
  };
}

/**
 * Step 1 (Initiator): Generate ephemeral X25519 + ML-KEM-768 keypairs for a peer connection.
 */
export async function createInitiatorHandshake(
  deviceA: string,
  deviceB: string
): Promise<InitiatorHandshakeState> {
  const ordered = deviceA < deviceB ? `${deviceA}:${deviceB}` : `${deviceB}:${deviceA}`;
  const roomHash = toHex(await sha256(encoder.encode(`meshvault-room:${ordered}:${Date.now()}`)));

  const xKeys = x25519.keygen();
  const kemKeys = ml_kem768.keygen();

  return {
    roomHash,
    ephemeralX25519PublicKey: toBase64(xKeys.publicKey),
    ephemeralX25519SecretKey: xKeys.secretKey,
    mlKem768PublicKey: toBase64(kemKeys.publicKey),
    mlKem768SecretKey: kemKeys.secretKey,
  };
}

/**
 * Step 2 (Responder): Perform X25519 DH + ML-KEM-768 Encapsulate against Initiator's public keys.
 */
export async function respondToHybridHandshake(
  remoteX25519PubB64: string,
  remoteMlKem768PubB64: string,
  roomHash: string
): Promise<{
  ephemeralX25519PublicKey: string;
  mlKem768Ciphertext: string;
  keys: HybridSessionKeys;
}> {
  const xKeys = x25519.keygen();
  const x25519Shared = x25519.getSharedSecret(
    xKeys.secretKey,
    fromBase64(remoteX25519PubB64)
  );

  const { cipherText, sharedSecret: mlKemShared } = ml_kem768.encapsulate(
    fromBase64(remoteMlKem768PubB64)
  );

  const keys = await deriveHybridSessionKeys(x25519Shared, mlKemShared, roomHash);

  return {
    ephemeralX25519PublicKey: toBase64(xKeys.publicKey),
    mlKem768Ciphertext: toBase64(cipherText),
    keys,
  };
}

/**
 * Step 3 (Initiator): Complete X25519 DH + ML-KEM-768 Decapsulate using Responder's answer.
 */
export async function finalizeInitiatorHandshake(
  state: InitiatorHandshakeState,
  remoteX25519PubB64: string,
  mlKem768CiphertextB64: string
): Promise<HybridSessionKeys> {
  const x25519Shared = x25519.getSharedSecret(
    state.ephemeralX25519SecretKey,
    fromBase64(remoteX25519PubB64)
  );
  const mlKemShared = ml_kem768.decapsulate(
    fromBase64(mlKem768CiphertextB64),
    state.mlKem768SecretKey
  );

  // Wipe ephemeral secret key material after deriving session keys
  state.ephemeralX25519SecretKey.fill(0);
  state.mlKem768SecretKey.fill(0);

  return deriveHybridSessionKeys(x25519Shared, mlKemShared, state.roomHash);
}

/**
 * Encrypt / decrypt structured WebRTC DataChannel packets with the hybrid AES-256-GCM session key.
 */
export async function encryptChannelPacket<T>(
  sessionKey: CryptoKey,
  packet: T
): Promise<string> {
  const frame: EncryptedChannelFrame = await aesGcmEncryptJson(sessionKey, packet);
  return JSON.stringify(frame);
}

export async function decryptChannelPacket<T>(
  sessionKey: CryptoKey,
  rawMessage: string
): Promise<T> {
  const frame = JSON.parse(rawMessage) as EncryptedChannelFrame;
  return aesGcmDecryptJson<T>(sessionKey, frame);
}

/**
 * Derive an AES-256-GCM signaling envelope key from a rendezvous/network secret + UTC hour window.
 */
export async function deriveBlindTopicAndKey(
  secretB64: string,
  hourOffset = 0
): Promise<{ topic: string; envelopeKey: CryptoKey }> {
  const utcHour = Math.floor(Date.now() / 3_600_000) + hourOffset;
  const secretBytes = fromBase64(secretB64);
  const windowBytes = encoder.encode(`:${utcHour}`);
  const topicBytes = await sha256(concatBytes(secretBytes, windowBytes));
  const topic = toHex(topicBytes);

  const hkdfKey = await crypto.subtle.importKey('raw', secretBytes, 'HKDF', false, ['deriveKey']);
  const envelopeKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: topicBytes,
      info: encoder.encode('meshvault-blind-signaling-v1'),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  return { topic, envelopeKey };
}

/**
 * Derive a deterministic pairwise blind rendezvous secret from two paired users'
 * out-of-band exchanged Ed25519 public keys and UserIDs.
 * Allows mutually added contacts to rediscover each other reliably even if
 * ephemeral QR invite secrets were rotated or lost across reloads.
 */
export async function derivePairwiseSecret(
  userIdA: string,
  ed25519PubA: string,
  userIdB: string,
  ed25519PubB: string
): Promise<string> {
  const a = `${userIdA}:${ed25519PubA}`;
  const b = `${userIdB}:${ed25519PubB}`;
  const ordered = a < b ? `${a}|${b}` : `${b}|${a}`;
  const digest = await sha256(encoder.encode(`meshvault-pairwise-rendezvous-v1:${ordered}`));
  return toBase64(digest);
}
