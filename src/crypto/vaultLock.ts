import { fromBase64, randomBytes, toBase64 } from './pqIdentity';
import type {
  EncryptedVaultArchiveV1,
  VaultLockConfig,
  WrappedDekBlob,
} from '../types/protocol';

const PIN_PBKDF2_ITERATIONS = 180_000;
const WRAP_PBKDF2_ITERATIONS = 200_000;
const ARCHIVE_PBKDF2_ITERATIONS = 200_000;

async function derivePbkdf2Bits(
  secret: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number
): Promise<Uint8Array<ArrayBuffer>> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

async function derivePbkdf2AesKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Wraps a raw 256-bit local Database Encryption Key (DEK) using a PBKDF2-SHA256
 * Key Encryption Key (KEK) derived from the user's Vault PIN so stolen storage
 * cannot be decrypted without the PIN.
 */
export async function wrapLocalDekWithPin(
  rawDek: Uint8Array<ArrayBuffer>,
  pin: string
): Promise<WrappedDekBlob> {
  const cleanPin = pin.trim();
  if (cleanPin.length < 4) {
    throw new Error('Your PIN or password must be at least 4 characters.');
  }
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const kek = await derivePbkdf2AesKey(cleanPin, salt, WRAP_PBKDF2_ITERATIONS);
  const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, kek, rawDek);
  return {
    saltB64: toBase64(salt),
    nonceB64: toBase64(nonce),
    ciphertextB64: toBase64(new Uint8Array(ctBuf)),
    iterations: WRAP_PBKDF2_ITERATIONS,
  };
}

/**
 * Unwraps the raw 256-bit local DEK bytes using the Vault PIN.
 * Callers MUST immediately zero the returned Uint8Array after wrapping or importing.
 */
export async function unwrapRawLocalDekWithPin(
  wrapped: WrappedDekBlob,
  pin: string
): Promise<Uint8Array<ArrayBuffer>> {
  const salt = fromBase64(wrapped.saltB64);
  const nonce = fromBase64(wrapped.nonceB64);
  const ct = fromBase64(wrapped.ciphertextB64);
  const iterations = Math.max(100_000, Math.min(500_000, wrapped.iterations || WRAP_PBKDF2_ITERATIONS));
  const kek = await derivePbkdf2AesKey(pin.trim(), salt, iterations);
  const rawBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, kek, ct);
  return new Uint8Array(rawBuf);
}

/**
 * Unwraps the local Database Encryption Key (DEK) in memory using the user's Vault PIN.
 * Returns a non-extractable AES-256-GCM CryptoKey that lives strictly in RAM.
 */
export async function unwrapLocalDekWithPin(
  wrapped: WrappedDekBlob,
  pin: string
): Promise<CryptoKey> {
  const raw = await unwrapRawLocalDekWithPin(wrapped, pin);
  try {
    return await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
  } finally {
    raw.fill(0);
  }
}

export async function createVaultLockConfig(params: {
  pin: string;
  duressPin?: string;
  autoLockMs: number;
  wrappedDek?: WrappedDekBlob;
  displayNameHint?: string;
}): Promise<VaultLockConfig> {
  const cleanPin = params.pin.trim();
  if (cleanPin.length < 4) {
    throw new Error('Your PIN or password must be at least 4 characters.');
  }
  const cleanDuress = params.duressPin?.trim() || '';
  if (cleanDuress && cleanDuress.length < 4) {
    throw new Error('Your Emergency Wipe PIN must be at least 4 characters.');
  }
  if (cleanDuress && cleanDuress === cleanPin) {
    throw new Error('Your Emergency Wipe PIN must be different from your Vault PIN.');
  }

  const salt = randomBytes(16);
  const hash = await derivePbkdf2Bits(cleanPin, salt, PIN_PBKDF2_ITERATIONS);

  let duressSaltB64: string | undefined;
  let duressPinHashB64: string | undefined;
  if (cleanDuress) {
    const dSalt = randomBytes(16);
    const dHash = await derivePbkdf2Bits(cleanDuress, dSalt, PIN_PBKDF2_ITERATIONS);
    duressSaltB64 = toBase64(dSalt);
    duressPinHashB64 = toBase64(dHash);
  }

  return {
    enabled: true,
    saltB64: toBase64(salt),
    pinHashB64: toBase64(hash),
    duressSaltB64,
    duressPinHashB64,
    wrappedDek: params.wrappedDek,
    displayNameHint: params.displayNameHint,
    autoLockMs: params.autoLockMs,
    updatedAt: Date.now(),
  };
}

export async function verifyVaultPin(
  config: VaultLockConfig,
  candidate: string
): Promise<'unlock' | 'duress' | 'invalid'> {
  const clean = candidate.trim();
  if (!clean) return 'invalid';

  const primaryHash = await derivePbkdf2Bits(
    clean,
    fromBase64(config.saltB64),
    PIN_PBKDF2_ITERATIONS
  );
  if (constantTimeEqual(primaryHash, fromBase64(config.pinHashB64))) {
    return 'unlock';
  }

  if (config.duressSaltB64 && config.duressPinHashB64) {
    const duressHash = await derivePbkdf2Bits(
      clean,
      fromBase64(config.duressSaltB64),
      PIN_PBKDF2_ITERATIONS
    );
    if (constantTimeEqual(duressHash, fromBase64(config.duressPinHashB64))) {
      return 'duress';
    }
  }

  return 'invalid';
}

export async function encryptVaultArchive(
  passphrase: string,
  archivePayload: unknown,
  keyMode: 'password' | 'recovery-phrase' = 'password'
): Promise<EncryptedVaultArchiveV1> {
  const clean = passphrase.trim();
  if (clean.length < 6) {
    throw new Error('Choose a backup password of at least 6 characters.');
  }
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = await derivePbkdf2AesKey(clean, salt, ARCHIVE_PBKDF2_ITERATIONS);
  const plaintext = new TextEncoder().encode(JSON.stringify(archivePayload));
  const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plaintext);
  return {
    format: 'meshvault-archive',
    v: 1,
    keyMode,
    exportedAt: Date.now(),
    saltB64: toBase64(salt),
    iterations: ARCHIVE_PBKDF2_ITERATIONS,
    nonce: toBase64(nonce),
    ciphertext: toBase64(new Uint8Array(ctBuf)),
  };
}

export async function decryptVaultArchive<T>(
  passphrase: string,
  archive: EncryptedVaultArchiveV1
): Promise<T> {
  if (!archive || archive.format !== 'meshvault-archive' || archive.v !== 1) {
    throw new Error('This file is not a valid MeshVault backup (.mvault).');
  }
  const salt = fromBase64(archive.saltB64);
  const nonce = fromBase64(archive.nonce);
  const ct = fromBase64(archive.ciphertext);
  const key = await derivePbkdf2AesKey(
    passphrase.trim(),
    salt,
    Math.max(100_000, Math.min(500_000, archive.iterations || ARCHIVE_PBKDF2_ITERATIONS))
  );
  try {
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ct);
    return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
  } catch {
    throw new Error(
      archive.keyMode === 'recovery-phrase'
        ? 'Could not unlock backup. Make sure you are signed into the same account or enter your 12-word recovery phrase.'
        : 'Incorrect backup password or damaged backup file.'
    );
  }
}
