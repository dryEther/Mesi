import type { InvitePayloadV2 } from '../types/protocol';

export const DEFAULT_PUBLIC_RELAY_URL = 'https://mesi-relay.meghdude-host.workers.dev';

export const HANDLE_REGEX = /^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/;

export function normalizeHandle(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, '');
}

export function isValidHandle(handle: string): boolean {
  return HANDLE_REGEX.test(normalizeHandle(handle));
}

/**
 * Validates and normalizes a federated relay URL.
 * Enforces HTTPS (allowing http://localhost only for local developer testing)
 * and rejects private/link-local/metadata IP ranges to prevent SSRF abuse.
 */
export function normalizeRelayUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    const host = parsed.hostname.toLowerCase();
    const isLocalhost = host === 'localhost' || host === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhost)) {
      return null;
    }
    // Block cloud metadata & RFC1918 private IPs in federated lookups
    if (
      /^169\.254\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === '0.0.0.0' ||
      host === '[::1]'
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getRelayHost(relayUrl: string): string {
  try {
    return new URL(relayUrl).host;
  } catch {
    return relayUrl.replace(/^https?:\/\//, '');
  }
}

export function formatFullHandle(handle: string, relayUrl: string): string {
  return `@${normalizeHandle(handle)}@${getRelayHost(relayUrl)}`;
}

/**
 * Parses either:
 *  - `@alice@relay.college.edu`  (cross-relay federated handle)
 *  - `alice@relay.college.edu`
 *  - `@alice` or `alice`         (local handle on user's current Home Relay)
 */
export function parseFederatedHandle(
  input: string,
  defaultHomeRelayUrl: string
): { handle: string; relayUrl: string; fullHandle: string } | null {
  const trimmed = input.trim().replace(/^@/, '');
  if (!trimmed) return null;

  const atIndex = trimmed.indexOf('@');
  if (atIndex === -1) {
    const handle = normalizeHandle(trimmed);
    if (!isValidHandle(handle)) return null;
    const relayUrl = normalizeRelayUrl(defaultHomeRelayUrl);
    if (!relayUrl) return null;
    return { handle, relayUrl, fullHandle: formatFullHandle(handle, relayUrl) };
  }

  const handle = normalizeHandle(trimmed.slice(0, atIndex));
  const rawHost = trimmed.slice(atIndex + 1).trim();
  if (!isValidHandle(handle) || !rawHost) return null;
  const relayUrl = normalizeRelayUrl(rawHost);
  if (!relayUrl) return null;
  return { handle, relayUrl, fullHandle: formatFullHandle(handle, relayUrl) };
}

export function encodeInviteLink(payload: InvitePayloadV2): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const encoded = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}#invite=${encoded}`;
}

export function decodeInviteLink(raw: string): InvitePayloadV2 | null {
  try {
    let token = raw.trim();
    const marker = '#invite=';
    const idx = token.indexOf(marker);
    if (idx !== -1) {
      token = token.slice(idx + marker.length);
    }
    const norm = token.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
    const bin = atob(norm + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<InvitePayloadV2>;
    if (
      parsed.v === 2 &&
      typeof parsed.handle === 'string' &&
      typeof parsed.relayUrl === 'string' &&
      typeof parsed.userId === 'string' &&
      typeof parsed.pkHash === 'string'
    ) {
      const safeRelay = normalizeRelayUrl(parsed.relayUrl);
      if (!safeRelay) return null;
      return {
        v: 2,
        handle: normalizeHandle(parsed.handle),
        relayUrl: safeRelay,
        userId: parsed.userId,
        displayName: parsed.displayName || parsed.handle,
        pkHash: parsed.pkHash,
        ak: typeof parsed.ak === 'string' && parsed.ak.length >= 16 ? parsed.ak.slice(0, 64) : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function getInviteFromCurrentUrl(): InvitePayloadV2 | null {
  if (typeof window === 'undefined') return null;
  if (!window.location.hash.includes('#invite=')) return null;
  return decodeInviteLink(window.location.hash);
}

export function clearInviteFromUrl(): void {
  if (typeof window === 'undefined') return;
  if (window.location.hash.includes('#invite=')) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
}
