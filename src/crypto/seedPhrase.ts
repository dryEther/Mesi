import { generateMnemonic, mnemonicToSeed, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

const encoder = new TextEncoder();

export function createRecoveryPhrase(wordCount: 12 | 24 = 12): string {
  const strength = wordCount === 24 ? 256 : 128;
  return generateMnemonic(wordlist, strength);
}

export function normalizeRecoveryPhrase(phrase: string): string {
  return phrase
    .trim()
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ');
}

export function isValidRecoveryPhrase(phrase: string): boolean {
  const normalized = normalizeRecoveryPhrase(phrase);
  const words = normalized.split(' ').filter(Boolean);
  if (words.length !== 12 && words.length !== 24) return false;
  return validateMnemonic(normalized, wordlist);
}

export function splitRecoveryWords(phrase: string): string[] {
  return normalizeRecoveryPhrase(phrase).split(' ').filter(Boolean);
}

async function hkdfDerive32(
  masterSeed: Uint8Array,
  info: string
): Promise<Uint8Array<ArrayBuffer>> {
  const seedCopy = new Uint8Array(new ArrayBuffer(masterSeed.byteLength));
  seedCopy.set(masterSeed);
  const baseKey = await crypto.subtle.importKey('raw', seedCopy, 'HKDF', false, ['deriveBits']);
  const salt = encoder.encode('meshvault-v2-seed-kdf-salt');
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: encoder.encode(info),
    },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

export interface DerivedRootMaterial {
  ed25519Seed: Uint8Array<ArrayBuffer>;
  mlDsa65Seed: Uint8Array<ArrayBuffer>;
  vaultBackupKey: Uint8Array<ArrayBuffer>;
  accessKeyBytes: Uint8Array<ArrayBuffer>;
}

/**
 * Deterministically derives domain-separated 256-bit seeds for:
 *  - Classical Ed25519 root identity
 *  - Post-Quantum FIPS 204 ML-DSA-65 root identity
 *  - AES-256-GCM encrypted cloud vault backup key
 *  - Zero-knowledge per-user delivery/discovery access key
 */
export async function deriveRootMaterialFromPhrase(
  phrase: string
): Promise<DerivedRootMaterial> {
  const normalized = normalizeRecoveryPhrase(phrase);
  if (!isValidRecoveryPhrase(normalized)) {
    throw new Error('Invalid 12 or 24-word recovery phrase.');
  }
  const masterSeed = await mnemonicToSeed(normalized, 'meshvault-v2');
  const [ed25519Seed, mlDsa65Seed, vaultBackupKey, accessKeyBytes] = await Promise.all([
    hkdfDerive32(masterSeed, 'meshvault-v2/root/ed25519'),
    hkdfDerive32(masterSeed, 'meshvault-v2/root/mldsa65'),
    hkdfDerive32(masterSeed, 'meshvault-v2/vault-backup/aes256gcm'),
    hkdfDerive32(masterSeed, 'meshvault-v2/mailbox-access-key'),
  ]);
  return { ed25519Seed, mlDsa65Seed, vaultBackupKey, accessKeyBytes };
}
