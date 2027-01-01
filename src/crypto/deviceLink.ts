import { fromBase64, randomBytes, toBase64 } from './pqIdentity';
import type {
  DeviceLinkEnvelopeV1,
  DeviceLinkPayloadV1,
  UserIdentitySecrets,
} from '../types/protocol';

const LINK_PREFIX = 'mvlink1:';
const LINK_PBKDF2_ITERATIONS = 120_000;

export function generatePairingCode(): string {
  const bytes = randomBytes(4);
  const num =
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  return String(num % 1_000_000).padStart(6, '0');
}

export function formatPairingCode(code: string): string {
  const digits = code.replace(/\D/g, '').slice(0, 6);
  if (digits.length <= 3) return digits;
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

async function derivePairingKey(
  pairingCode: string,
  salt: Uint8Array<ArrayBuffer>
): Promise<CryptoKey> {
  const normalized = pairingCode.replace(/\s+/g, '');
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`meshvault-device-link:${normalized}`),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: LINK_PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64u: string): string {
  const bytes = fromBase64(b64u);
  return new TextDecoder().decode(bytes);
}

/**
 * Creates a short-lived encrypted QR/text token so another device can sign in
 * without typing the 12-word recovery phrase. Protected by a 6-digit pairing code.
 */
export async function createDeviceLinkToken(params: {
  identity: UserIdentitySecrets;
  pairingCode: string;
  ttlMs?: number;
}): Promise<{ token: string; expiresAt: number }> {
  const now = Date.now();
  const expiresAt = now + (params.ttlMs ?? 120_000);
  const payload: DeviceLinkPayloadV1 = {
    handle: params.identity.handle,
    displayName: params.identity.displayName,
    homeRelayUrl: params.identity.homeRelayUrl,
    seedPhrase: params.identity.seedPhrase,
    createdAt: now,
  };

  const salt = randomBytes(12);
  const nonce = randomBytes(12);
  const key = await derivePairingKey(params.pairingCode, salt);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    key,
    new TextEncoder().encode(JSON.stringify(payload))
  );

  const envelope: DeviceLinkEnvelopeV1 = {
    v: 1,
    exp: expiresAt,
    s: toBase64(salt),
    n: toBase64(nonce),
    c: toBase64(new Uint8Array(ctBuf)),
  };

  return {
    token: `${LINK_PREFIX}${toBase64Url(JSON.stringify(envelope))}`,
    expiresAt,
  };
}

export function isDeviceLinkToken(raw: string): boolean {
  return raw.trim().startsWith(LINK_PREFIX);
}

/**
 * Verifies expiry and decrypts a scanned/pasted device link token using the 6-digit code.
 */
export async function decryptDeviceLinkToken(
  rawToken: string,
  pairingCode: string
): Promise<DeviceLinkPayloadV1> {
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith(LINK_PREFIX)) {
    throw new Error('This QR code is not a valid MeshVault device link.');
  }

  let envelope: DeviceLinkEnvelopeV1;
  try {
    envelope = JSON.parse(fromBase64Url(trimmed.slice(LINK_PREFIX.length))) as DeviceLinkEnvelopeV1;
  } catch {
    throw new Error('Could not read the link code. Try refreshing it on your other device.');
  }

  if (envelope.v !== 1 || !envelope.s || !envelope.n || !envelope.c) {
    throw new Error('Unsupported device link format.');
  }
  if (Date.now() > envelope.exp) {
    throw new Error('This link code expired. Tap Refresh Code on your other device and try again.');
  }

  const digits = pairingCode.replace(/\D/g, '');
  if (digits.length !== 6) {
    throw new Error('Enter the 6-digit confirmation code shown on your other device.');
  }

  try {
    const key = await derivePairingKey(digits, fromBase64(envelope.s));
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(envelope.n) },
      key,
      fromBase64(envelope.c)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf)) as DeviceLinkPayloadV1;
  } catch {
    throw new Error('The 6-digit confirmation code did not match. Please double-check and try again.');
  }
}
