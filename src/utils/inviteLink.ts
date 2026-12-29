import type { AnyContactInvitePayload } from '../types/protocol';

const PENDING_INVITE_STORAGE_KEY = 'mv_pending_contact_invite_v1';

function encodeUtf8ToBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64UrlToUtf8(encoded: string): string {
  const padded = encoded
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(encoded.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Builds a zero-knowledge shareable invite link using the URL hash fragment (#invite=...).
 * Hash fragments are never transmitted in HTTP requests to static hosting servers.
 */
export function buildShareableInviteUrl(payloadJson: string): string {
  if (typeof window === 'undefined' || !payloadJson) return '';
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const encoded = encodeUtf8ToBase64Url(payloadJson);
  return `${window.location.origin}${normalizedBase}#invite=${encoded}`;
}

/**
 * Accepts either raw MeshVault JSON or a full shareable #invite=... link
 * and extracts the underlying JSON string.
 */
export function parseInviteInput(raw: string): string {
  const trimmed = raw.trim();
  const hashIdx = trimmed.indexOf('#invite=');
  if (hashIdx !== -1) {
    const tokenPart = trimmed.slice(hashIdx + '#invite='.length).split(/[\s&#]/)[0];
    if (tokenPart) {
      try {
        return decodeBase64UrlToUtf8(tokenPart);
      } catch {
        return trimmed;
      }
    }
  }
  return trimmed;
}

export function isValidContactInvite(parsed: unknown): parsed is AnyContactInvitePayload {
  if (!parsed || typeof parsed !== 'object') return false;
  const obj = parsed as Record<string, unknown>;
  const isCompact = obj.v === 2 && obj.k === 'ci' && typeof obj.u === 'string' && typeof obj.s === 'string';
  const isLegacy =
    obj.v === 1 &&
    obj.kind === 'contact_invite' &&
    typeof obj.userId === 'string' &&
    typeof obj.rendezvousSecret === 'string';
  return isCompact || isLegacy;
}

/**
 * Reads any #invite=... fragment from window.location.hash (or previously captured sessionStorage),
 * cleans the URL bar so refreshes don't re-prompt, and returns the parsed invite.
 */
export function capturePendingInviteFromUrl(): AnyContactInvitePayload | null {
  if (typeof window === 'undefined') return null;

  const hash = window.location.hash || '';
  if (hash.includes('#invite=')) {
    try {
      const jsonStr = parseInviteInput(hash);
      const parsed: unknown = JSON.parse(jsonStr);
      if (isValidContactInvite(parsed)) {
        try {
          window.sessionStorage.setItem(PENDING_INVITE_STORAGE_KEY, jsonStr);
        } catch {
          // ignore storage quota/privacy restrictions
        }
        try {
          window.history.replaceState(
            null,
            '',
            `${window.location.pathname}${window.location.search}`
          );
        } catch {
          // ignore history restrictions
        }
        return parsed;
      }
    } catch {
      // ignore invalid hash
    }
  }

  try {
    const stored = window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY);
    if (stored) {
      const parsed: unknown = JSON.parse(stored);
      if (isValidContactInvite(parsed)) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }

  return null;
}

export function clearPendingInviteStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
  } catch {
    // ignore
  }
}
