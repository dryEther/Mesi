import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import type {
  DevicePublicKeyBundle,
  EncryptedBlobPayload,
  LocalDeviceSecrets,
  UserIdentitySecrets,
  UserPublicKeyBundle,
} from '../types/protocol';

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
  const binary = atob(b64);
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

/**
 * Derive UserID = Hex(SHA-256(ed25519_pub || mldsa65_pub)).slice(0, 32) (16 bytes)
 */
export async function deriveUserId(
  ed25519Pub: Uint8Array,
  mlDsa65Pub: Uint8Array
): Promise<string> {
  const hash = await sha256(concatBytes(ed25519Pub, mlDsa65Pub));
  return toHex(hash.slice(0, 16));
}

/**
 * Full 256-bit SHA-256 commitment over Ed25519 + ML-DSA-65 public keys for compact QR codes.
 */
export async function computeUserPublicKeyHash(
  keys: UserPublicKeyBundle
): Promise<string> {
  const hash = await sha256(
    concatBytes(fromBase64(keys.ed25519PublicKey), fromBase64(keys.mlDsa65PublicKey))
  );
  return toBase64(hash);
}

/**
 * Compute a deterministic human-verifiable safety number from two public key bundles.
 */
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
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Web';
}

/**
 * Generate a new Logical User Identity Keypair (Ed25519 + ML-DSA-65).
 */
export async function generateUserIdentity(displayName: string): Promise<UserIdentitySecrets> {
  const edKeys = ed25519.keygen();
  const dsaKeys = ml_dsa65.keygen();
  const userId = await deriveUserId(edKeys.publicKey, dsaKeys.publicKey);
  const networkSecret = toBase64(randomBytes(32));

  return {
    userId,
    displayName: displayName.trim(),
    ed25519PublicKey: toBase64(edKeys.publicKey),
    ed25519SecretKey: toBase64(edKeys.secretKey),
    mlDsa65PublicKey: toBase64(dsaKeys.publicKey),
    mlDsa65SecretKey: toBase64(dsaKeys.secretKey),
    networkSecret,
    createdAt: Date.now(),
  };
}

function buildDeviceCertPayload(cert: Omit<DevicePublicKeyBundle, 'ed25519CertSignature' | 'mlDsa65CertSignature'>): Uint8Array {
  const canonical = JSON.stringify({
    deviceId: cert.deviceId,
    userId: cert.userId,
    label: cert.label,
    os: cert.os,
    x25519PublicKey: cert.x25519PublicKey,
    mlKem768PublicKey: cert.mlKem768PublicKey,
    ed25519PublicKey: cert.ed25519PublicKey,
    issuedAt: cert.issuedAt,
  });
  return encoder.encode(`meshvault-device-cert-v1:${canonical}`);
}

/**
 * Cross-sign a Device Sub-Keypair with the User Identity Keypair (Ed25519 + ML-DSA-65).
 */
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

/**
 * Verify that a DevicePublicKeyBundle was legitimately signed by the User Identity Keypair.
 */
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
      userId: cert.userId,
      label: cert.label,
      os: cert.os,
      x25519PublicKey: cert.x25519PublicKey,
      mlKem768PublicKey: cert.mlKem768PublicKey,
      ed25519PublicKey: cert.ed25519PublicKey,
      issuedAt: cert.issuedAt,
    });

    const edOk = ed25519.verify(
      fromBase64(cert.ed25519CertSignature),
      payload,
      fromBase64(userPublicKeys.ed25519PublicKey)
    );
    if (!edOk) return false;

    const dsaOk = ml_dsa65.verify(
      fromBase64(cert.mlDsa65CertSignature),
      payload,
      fromBase64(userPublicKeys.mlDsa65PublicKey)
    );
    return dsaOk;
  } catch {
    return false;
  }
}

/**
 * Generate a physical Device Sub-Keypair (X25519 + ML-KEM-768 + Ed25519)
 * and optionally cross-sign it immediately when identity secrets are present.
 */
export async function generateLocalDevice(
  userId: string,
  label: string,
  identity?: UserIdentitySecrets
): Promise<LocalDeviceSecrets> {
  const xKeys = x25519.keygen();
  const kemKeys = ml_kem768.keygen();
  const edKeys = ed25519.keygen();
  const os = detectDeviceOS();

  const deviceIdHash = await sha256(
    concatBytes(xKeys.publicKey, edKeys.publicKey, randomBytes(8))
  );
  const deviceId = `dev_${toHex(deviceIdHash.slice(0, 12))}`;

  const unsignedCert = {
    deviceId,
    userId,
    label: label.trim() || `${os} Device`,
    os,
    x25519PublicKey: toBase64(xKeys.publicKey),
    mlKem768PublicKey: toBase64(kemKeys.publicKey),
    ed25519PublicKey: toBase64(edKeys.publicKey),
    issuedAt: Date.now(),
  };

  const cert: DevicePublicKeyBundle = identity
    ? signDeviceCertificate(identity, unsignedCert)
    : {
        ...unsignedCert,
        ed25519CertSignature: '',
        mlDsa65CertSignature: '',
      };

  return {
    deviceId,
    userId,
    label: unsignedCert.label,
    os,
    x25519PublicKey: unsignedCert.x25519PublicKey,
    x25519SecretKey: toBase64(xKeys.secretKey),
    mlKem768PublicKey: unsignedCert.mlKem768PublicKey,
    mlKem768SecretKey: toBase64(kemKeys.secretKey),
    ed25519PublicKey: unsignedCert.ed25519PublicKey,
    ed25519SecretKey: toBase64(edKeys.secretKey),
    cert,
  };
}

export function signChallengeEd25519(challenge: string, ed25519SecretKeyB64: string): string {
  const sig = ed25519.sign(encoder.encode(challenge), fromBase64(ed25519SecretKeyB64));
  return toBase64(sig);
}

export function verifyChallengeEd25519(
  challenge: string,
  sigB64: string,
  ed25519PublicKeyB64: string
): boolean {
  try {
    return ed25519.verify(
      fromBase64(sigB64),
      encoder.encode(challenge),
      fromBase64(ed25519PublicKeyB64)
    );
  } catch {
    return false;
  }
}

/**
 * Local Storage Master Key helpers (Web Crypto AES-256-GCM).
 * Generates a non-exportable CryptoKey stored directly in IndexedDB,
 * or derives one from an optional local passphrase via PBKDF2-SHA256.
 */
export async function generateNonExportableMasterKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false, // non-exportable key handle
    ['encrypt', 'decrypt']
  );
}

export async function deriveMasterKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>
): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: 310_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function aesGcmEncryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array
): Promise<EncryptedBlobPayload> {
  const nonce = randomBytes(12);
  const copy = new Uint8Array(new ArrayBuffer(plaintext.byteLength));
  copy.set(plaintext);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    key,
    copy
  );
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
