import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import type {
  DevicePublicKeyBundle,
  EncryptedBlobPayload,
  LocalDeviceSecrets,
  OneTimePrekeySecrets,
  SignedPrekeyPublic,
  SignedPrekeySecrets,
  UserIdentitySecrets,
  UserPublicKeyBundle,
} from '../types/protocol';
import {
  createRecoveryPhrase,
  deriveRootMaterialFromPhrase,
  normalizeRecoveryPhrase,
} from './seedPhrase';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const binary = atob(norm + pad);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function concatBytes(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const buffer = new ArrayBuffer(total);
  const out = new Uint8Array(buffer);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(length);
  const out = new Uint8Array(buffer);
  crypto.getRandomValues(out);
  return out;
}

export async function sha256(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
  copy.set(data);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return new Uint8Array(digest);
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  return toHex(await sha256(bytes));
}

export async function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  byteLength: number
): Promise<Uint8Array<ArrayBuffer>> {
  const ikmCopy = new Uint8Array(new ArrayBuffer(ikm.byteLength));
  ikmCopy.set(ikm);
  const saltCopy = new Uint8Array(new ArrayBuffer(salt.byteLength));
  saltCopy.set(salt);
  const baseKey = await crypto.subtle.importKey('raw', ikmCopy, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltCopy,
      info: encoder.encode(info),
    },
    baseKey,
    byteLength * 8
  );
  return new Uint8Array(bits);
}

export async function deriveUserId(
  ed25519Pub: Uint8Array,
  mlDsa65Pub: Uint8Array
): Promise<string> {
  const hash = await sha256(concatBytes(ed25519Pub, mlDsa65Pub));
  return toHex(hash.slice(0, 16));
}

export async function computeUserPublicKeyHash(keys: UserPublicKeyBundle): Promise<string> {
  const hash = await sha256(
    concatBytes(fromBase64(keys.ed25519PublicKey), fromBase64(keys.mlDsa65PublicKey))
  );
  return toBase64(hash);
}

export async function computeSafetyNumber(
  keysA: UserPublicKeyBundle,
  keysB: UserPublicKeyBundle
): Promise<string> {
  const a = `${keysA.ed25519PublicKey}:${keysA.mlDsa65PublicKey}`;
  const b = `${keysB.ed25519PublicKey}:${keysB.mlDsa65PublicKey}`;
  const ordered = a < b ? `${a}|${b}` : `${b}|${a}`;
  const digest = await sha256(encoder.encode(ordered));
  const groups: string[] = [];
  for (let i = 0; i < 24; i += 2) {
    const val = ((digest[i] << 8) | digest[i + 1]) % 10000;
    groups.push(val.toString().padStart(4, '0'));
  }
  return groups.join(' ');
}

export function detectDeviceOS(): string {
  if (typeof navigator === 'undefined') return 'Web';
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Web';
}

/**
 * Deterministically create or restore a post-quantum User Identity (Ed25519 + ML-DSA-65)
 * from a 12 or 24-word BIP-39 Seed Phrase.
 */
export async function deriveUserIdentityFromPhrase(params: {
  seedPhrase?: string;
  handle: string;
  homeRelayUrl: string;
  displayName: string;
  wordCount?: 12 | 24;
}): Promise<UserIdentitySecrets> {
  const phrase = params.seedPhrase
    ? normalizeRecoveryPhrase(params.seedPhrase)
    : createRecoveryPhrase(params.wordCount ?? 12);

  const { ed25519Seed, mlDsa65Seed, vaultBackupKey, accessKeyBytes } =
    await deriveRootMaterialFromPhrase(phrase);
  const edKeys = ed25519.keygen(ed25519Seed);
  const dsaKeys = ml_dsa65.keygen(mlDsa65Seed);
  const userId = await deriveUserId(edKeys.publicKey, dsaKeys.publicKey);
  const accessKey = toHex(accessKeyBytes.slice(0, 16));

  return {
    userId,
    handle: params.handle.trim().toLowerCase().replace(/^@/, ''),
    homeRelayUrl: params.homeRelayUrl.trim().replace(/\/+$/, ''),
    displayName: params.displayName.trim() || params.handle.trim(),
    seedPhrase: phrase,
    ed25519PublicKey: toBase64(edKeys.publicKey),
    ed25519SecretKey: toBase64(edKeys.secretKey),
    mlDsa65PublicKey: toBase64(dsaKeys.publicKey),
    mlDsa65SecretKey: toBase64(dsaKeys.secretKey),
    vaultBackupKeyB64: toBase64(vaultBackupKey),
    accessKey,
    createdAt: Date.now(),
  };
}

function buildDeviceCertPayload(
  cert: Omit<DevicePublicKeyBundle, 'ed25519CertSignature' | 'mlDsa65CertSignature'>
): Uint8Array {
  const canonical = JSON.stringify({
    deviceId: cert.deviceId,
    mailboxId: cert.mailboxId,
    userId: cert.userId,
    label: cert.label,
    os: cert.os,
    ed25519PublicKey: cert.ed25519PublicKey,
    x25519PublicKey: cert.x25519PublicKey,
    mlKem768PublicKey: cert.mlKem768PublicKey,
    issuedAt: cert.issuedAt,
  });
  return encoder.encode(`meshvault-device-cert-v2:${canonical}`);
}

export function signDeviceCertificate(
  identity: UserIdentitySecrets,
  unsignedCert: Omit<DevicePublicKeyBundle, 'ed25519CertSignature' | 'mlDsa65CertSignature'>
): DevicePublicKeyBundle {
  const payload = buildDeviceCertPayload(unsignedCert);
  const edSig = ed25519.sign(payload, fromBase64(identity.ed25519SecretKey));
  const dsaSig = ml_dsa65.sign(payload, fromBase64(identity.mlDsa65SecretKey));
  return {
    ...unsignedCert,
    ed25519CertSignature: toBase64(edSig),
    mlDsa65CertSignature: toBase64(dsaSig),
  };
}

export async function verifyDeviceCertificate(
  cert: DevicePublicKeyBundle,
  userPublicKeys: UserPublicKeyBundle
): Promise<boolean> {
  try {
    const expectedUserId = await deriveUserId(
      fromBase64(userPublicKeys.ed25519PublicKey),
      fromBase64(userPublicKeys.mlDsa65PublicKey)
    );
    if (expectedUserId !== cert.userId) return false;

    const payload = buildDeviceCertPayload({
      deviceId: cert.deviceId,
      mailboxId: cert.mailboxId,
      userId: cert.userId,
      label: cert.label,
      os: cert.os,
      ed25519PublicKey: cert.ed25519PublicKey,
      x25519PublicKey: cert.x25519PublicKey,
      mlKem768PublicKey: cert.mlKem768PublicKey,
      issuedAt: cert.issuedAt,
    });

    const edOk = ed25519.verify(
      fromBase64(cert.ed25519CertSignature),
      payload,
      fromBase64(userPublicKeys.ed25519PublicKey)
    );
    if (!edOk) return false;

    return ml_dsa65.verify(
      fromBase64(cert.mlDsa65CertSignature),
      payload,
      fromBase64(userPublicKeys.mlDsa65PublicKey)
    );
  } catch {
    return false;
  }
}

export async function generateLocalDevice(
  identity: UserIdentitySecrets,
  label?: string
): Promise<LocalDeviceSecrets> {
  const edKeys = ed25519.keygen();
  const xKeys = x25519.keygen();
  const kemKeys = ml_kem768.keygen();
  const os = detectDeviceOS();

  const deviceDigest = await sha256(
    concatBytes(edKeys.publicKey, xKeys.publicKey, randomBytes(12))
  );
  const deviceId = `dev_${toHex(deviceDigest.slice(0, 10))}`;
  const mailboxDigest = await sha256(
    concatBytes(encoder.encode('meshvault-mailbox-v2:'), edKeys.publicKey, randomBytes(16))
  );
  const mailboxId = toHex(mailboxDigest.slice(0, 16));

  const unsignedCert = {
    deviceId,
    mailboxId,
    userId: identity.userId,
    label: label?.trim() || `${os} Device`,
    os,
    ed25519PublicKey: toBase64(edKeys.publicKey),
    x25519PublicKey: toBase64(xKeys.publicKey),
    mlKem768PublicKey: toBase64(kemKeys.publicKey),
    issuedAt: Date.now(),
  };

  const cert = signDeviceCertificate(identity, unsignedCert);

  return {
    deviceId,
    mailboxId,
    userId: identity.userId,
    label: unsignedCert.label,
    os,
    ed25519PublicKey: unsignedCert.ed25519PublicKey,
    ed25519SecretKey: toBase64(edKeys.secretKey),
    x25519PublicKey: unsignedCert.x25519PublicKey,
    x25519SecretKey: toBase64(xKeys.secretKey),
    mlKem768PublicKey: unsignedCert.mlKem768PublicKey,
    mlKem768SecretKey: toBase64(kemKeys.secretKey),
    cert,
  };
}

function buildSignedPrekeyPayload(spk: Omit<SignedPrekeyPublic, 'ed25519Signature'>): Uint8Array {
  return encoder.encode(
    `meshvault-spk-v2:${spk.keyId}:${spk.x25519PublicKey}:${spk.mlKem768PublicKey}:${spk.createdAt}`
  );
}

export function generateSignedPrekey(device: LocalDeviceSecrets): SignedPrekeySecrets {
  const xKeys = x25519.keygen();
  const kemKeys = ml_kem768.keygen();
  const keyId = `spk_${toHex(randomBytes(6))}`;
  const createdAt = Date.now();
  const unsigned = {
    keyId,
    x25519PublicKey: toBase64(xKeys.publicKey),
    mlKem768PublicKey: toBase64(kemKeys.publicKey),
    createdAt,
  };
  const sig = ed25519.sign(
    buildSignedPrekeyPayload(unsigned),
    fromBase64(device.ed25519SecretKey)
  );
  return {
    ...unsigned,
    ed25519Signature: toBase64(sig),
    x25519SecretKey: toBase64(xKeys.secretKey),
    mlKem768SecretKey: toBase64(kemKeys.secretKey),
  };
}

export function verifySignedPrekey(
  spk: SignedPrekeyPublic,
  deviceEd25519PublicKeyB64: string
): boolean {
  try {
    const payload = buildSignedPrekeyPayload({
      keyId: spk.keyId,
      x25519PublicKey: spk.x25519PublicKey,
      mlKem768PublicKey: spk.mlKem768PublicKey,
      createdAt: spk.createdAt,
    });
    return ed25519.verify(
      fromBase64(spk.ed25519Signature),
      payload,
      fromBase64(deviceEd25519PublicKeyB64)
    );
  } catch {
    return false;
  }
}

export function generateOneTimePrekeyBatch(count = 20): OneTimePrekeySecrets[] {
  const out: OneTimePrekeySecrets[] = [];
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const xKeys = x25519.keygen();
    const kemKeys = ml_kem768.keygen();
    out.push({
      keyId: `otpk_${toHex(randomBytes(6))}`,
      x25519PublicKey: toBase64(xKeys.publicKey),
      x25519SecretKey: toBase64(xKeys.secretKey),
      mlKem768PublicKey: toBase64(kemKeys.publicKey),
      mlKem768SecretKey: toBase64(kemKeys.secretKey),
      createdAt: now,
    });
  }
  return out;
}

export function signEd25519Message(message: string, ed25519SecretKeyB64: string): string {
  const sig = ed25519.sign(encoder.encode(message), fromBase64(ed25519SecretKeyB64));
  return toBase64(sig);
}

export function verifyEd25519Message(
  message: string,
  sigB64: string,
  ed25519PublicKeyB64: string
): boolean {
  try {
    return ed25519.verify(
      fromBase64(sigB64),
      encoder.encode(message),
      fromBase64(ed25519PublicKeyB64)
    );
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/*  Web Crypto AES-256-GCM Helpers (Local Vault & Backup Snapshots)           */
/* -------------------------------------------------------------------------- */

export async function generateNonExportableMasterKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function importRawAes256Key(rawKeyBytes: Uint8Array): Promise<CryptoKey> {
  const copy = new Uint8Array(new ArrayBuffer(rawKeyBytes.byteLength));
  copy.set(rawKeyBytes);
  return crypto.subtle.importKey('raw', copy, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function aesGcmEncryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array
): Promise<EncryptedBlobPayload> {
  const nonce = randomBytes(12);
  const copy = new Uint8Array(new ArrayBuffer(plaintext.byteLength));
  copy.set(plaintext);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, copy);
  return {
    nonce: toBase64(nonce),
    ciphertext: toBase64(new Uint8Array(encrypted)),
  };
}

export async function aesGcmDecryptBytes(
  key: CryptoKey,
  payload: EncryptedBlobPayload
): Promise<Uint8Array<ArrayBuffer>> {
  const nonce = fromBase64(payload.nonce);
  const ciphertext = fromBase64(payload.ciphertext);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce },
    key,
    ciphertext
  );
  return new Uint8Array(decrypted);
}

export async function aesGcmEncryptJson<T>(
  key: CryptoKey,
  data: T
): Promise<EncryptedBlobPayload> {
  return aesGcmEncryptBytes(key, encoder.encode(JSON.stringify(data)));
}

export async function aesGcmDecryptJson<T>(
  key: CryptoKey,
  payload: EncryptedBlobPayload
): Promise<T> {
  const bytes = await aesGcmDecryptBytes(key, payload);
  return JSON.parse(decoder.decode(bytes)) as T;
}

export async function encryptRawAesGcm(
  rawKeyBytes: Uint8Array,
  plaintext: Uint8Array
): Promise<EncryptedBlobPayload> {
  const key = await importRawAes256Key(rawKeyBytes);
  return aesGcmEncryptBytes(key, plaintext);
}

export async function decryptRawAesGcm(
  rawKeyBytes: Uint8Array,
  payload: EncryptedBlobPayload
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await importRawAes256Key(rawKeyBytes);
  return aesGcmDecryptBytes(key, payload);
}
