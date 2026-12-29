import type {
  EncryptedBlobPayload,
  LocalDeviceSecrets,
  OneTimePrekeyPublic,
  RelayCapabilities,
  RemoteUserBundle,
  SealedSenderEnvelope,
  SignedPrekeyPublic,
  UserIdentitySecrets,
} from '../types/protocol';
import {
  decryptRawAesGcm,
  encryptRawAesGcm,
  fromBase64,
  randomBytes,
  signEd25519Message,
  toBase64,
} from '../crypto/pqIdentity';
import { normalizeRelayUrl } from '../utils/inviteLink';

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 12_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

function safeOrigin(relayUrl: string): string {
  const norm = normalizeRelayUrl(relayUrl);
  if (!norm) throw new Error('Invalid or unsafe relay URL.');
  return norm;
}

export async function fetchRelayCapabilities(relayUrl: string): Promise<RelayCapabilities> {
  const origin = safeOrigin(relayUrl);
  const start = performance.now();
  try {
    const resp = await fetchWithTimeout(`${origin}/v1/info`, { method: 'GET' }, 8000);
    const latencyMs = Math.round(performance.now() - start);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = await resp.json();
    // Handle v1 legacy relay gracefully if user hasn't deployed v2 worker yet
    if (data.service === 'meshvault-blind-relay') {
      return {
        url: origin,
        service: data.service,
        version: '1.0.0-legacy',
        name: 'Legacy v1 Relay (Upgrade Required)',
        mode: 'open',
        pushEnabled: false,
        vapidPublicKey: null,
        turnEnabled: false,
        maxEnvelopeBytes: 262_144,
        maxMediaBytes: 4 * 1024 * 1024,
        shards: 1,
        reachable: true,
        latencyMs,
      };
    }
    return {
      url: origin,
      service: data.service || 'meshvault-federated-relay',
      version: data.version || '2.0.0',
      name: data.name || 'MeshVault Federated Relay',
      mode: data.mode === 'invite-only' ? 'invite-only' : 'open',
      pushEnabled: Boolean(data.pushEnabled),
      vapidPublicKey: data.vapidPublicKey || null,
      turnEnabled: Boolean(data.turnEnabled),
      maxEnvelopeBytes: Number(data.maxEnvelopeBytes || 262_144),
      maxMediaBytes: Number(data.maxMediaBytes || 4 * 1024 * 1024),
      shards: Number(data.shards || 64),
      reachable: true,
      latencyMs,
    };
  } catch {
    return {
      url: origin,
      service: 'unreachable',
      version: '0.0.0',
      name: 'Unreachable Relay',
      mode: 'open',
      pushEnabled: false,
      vapidPublicKey: null,
      turnEnabled: false,
      maxEnvelopeBytes: 262_144,
      maxMediaBytes: 4 * 1024 * 1024,
      shards: 0,
      reachable: false,
    };
  }
}

export async function checkHandleAvailable(
  relayUrl: string,
  handle: string
): Promise<{ available: boolean; reason?: string }> {
  const origin = safeOrigin(relayUrl);
  const resp = await fetchWithTimeout(
    `${origin}/v1/handle/check?handle=${encodeURIComponent(handle.trim().toLowerCase())}`
  );
  const data = await resp.json().catch(() => ({}));
  return {
    available: Boolean(data.available),
    reason: data.reason,
  };
}

export async function registerAccountAndDevice(params: {
  identity: UserIdentitySecrets;
  device: LocalDeviceSecrets;
  signedPrekey: SignedPrekeyPublic;
  oneTimePrekeys: OneTimePrekeyPublic[];
  inviteCode?: string;
}): Promise<void> {
  const { identity, device, signedPrekey, oneTimePrekeys, inviteCode } = params;
  const origin = safeOrigin(identity.homeRelayUrl);
  const ts = Date.now();
  const rootPayload = `meshvault-register-v2:${identity.handle}:${identity.userId}:${device.mailboxId}:${ts}`;
  const rootSignature = signEd25519Message(rootPayload, identity.ed25519SecretKey);

  const resp = await fetchWithTimeout(`${origin}/v1/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      handle: identity.handle,
      userId: identity.userId,
      displayName: identity.displayName,
      mailboxId: device.mailboxId,
      ts,
      rootSignature,
      inviteCode: inviteCode?.trim() || undefined,
      userPublicKeys: {
        ed25519PublicKey: identity.ed25519PublicKey,
        mlDsa65PublicKey: identity.mlDsa65PublicKey,
      },
      device: device.cert,
      signedPrekey: {
        keyId: signedPrekey.keyId,
        x25519PublicKey: signedPrekey.x25519PublicKey,
        mlKem768PublicKey: signedPrekey.mlKem768PublicKey,
        createdAt: signedPrekey.createdAt,
        ed25519Signature: signedPrekey.ed25519Signature,
      },
      oneTimePrekeys: oneTimePrekeys.map((pk) => ({
        keyId: pk.keyId,
        x25519PublicKey: pk.x25519PublicKey,
        mlKem768PublicKey: pk.mlKem768PublicKey,
      })),
    }),
  });

  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: `http_${resp.status}` }));
    if (err.error === 'handle_taken') {
      throw new Error(`Handle @${identity.handle} is already claimed on this relay.`);
    }
    if (err.error === 'invite_code_required') {
      throw new Error('This private relay requires a valid invite code to register.');
    }
    throw new Error(`Relay registration failed (${err.error || resp.status}).`);
  }
}

export async function uploadPrekeys(params: {
  homeRelayUrl: string;
  device: LocalDeviceSecrets;
  signedPrekey?: SignedPrekeyPublic;
  oneTimePrekeys?: OneTimePrekeyPublic[];
}): Promise<number> {
  const origin = safeOrigin(params.homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-prekeys-v2:${params.device.mailboxId}:${ts}`,
    params.device.ed25519SecretKey
  );
  const resp = await fetchWithTimeout(`${origin}/v1/prekeys`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mailboxId: params.device.mailboxId,
      ts,
      sig,
      signedPrekey: params.signedPrekey,
      oneTimePrekeys: params.oneTimePrekeys,
    }),
  });
  if (!resp.ok) throw new Error(`Prekey upload failed (${resp.status})`);
  const data = await resp.json();
  return Number(data.remainingOneTimePrekeys ?? 0);
}

export async function fetchUserBundle(
  relayUrl: string,
  handleOrUserId: string
): Promise<RemoteUserBundle> {
  const origin = safeOrigin(relayUrl);
  const resp = await fetchWithTimeout(
    `${origin}/v1/bundle/${encodeURIComponent(handleOrUserId.trim().toLowerCase().replace(/^@/, ''))}`
  );
  if (resp.status === 404) {
    throw new Error(`User "${handleOrUserId}" was not found on ${new URL(origin).host}.`);
  }
  if (!resp.ok) {
    throw new Error(`Could not fetch key bundle (${resp.status}).`);
  }
  const data = await resp.json();
  return {
    handle: data.handle,
    userId: data.userId,
    displayName: data.displayName || data.handle,
    homeRelayUrl: origin,
    userPublicKeys: data.userPublicKeys,
    devices: Array.isArray(data.devices) ? data.devices : [],
  };
}

export async function deliverBlindEnvelope(params: {
  targetRelayUrl: string;
  targetMailboxId: string;
  envelope: SealedSenderEnvelope;
  priority: 'normal' | 'call';
  envelopeId: string;
}): Promise<{ id: string; deliveredLive: boolean; pushed: boolean }> {
  const origin = safeOrigin(params.targetRelayUrl);
  const resp = await fetchWithTimeout(
    `${origin}/v1/inbox/${encodeURIComponent(params.targetMailboxId)}/deliver`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        envelopeId: params.envelopeId,
        priority: params.priority,
        payload: JSON.stringify(params.envelope),
      }),
    },
    10_000
  );
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || `Delivery failed (${resp.status})`);
  }
  return resp.json();
}

export interface IncomingRawEnvelope {
  id: string;
  priority: 'normal' | 'call';
  createdAt: number;
  payload: string;
}

export async function pollMailbox(
  homeRelayUrl: string,
  device: LocalDeviceSecrets
): Promise<{ envelopes: IncomingRawEnvelope[]; remainingOneTimePrekeys: number }> {
  const origin = safeOrigin(homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-poll-v2:${device.mailboxId}:${ts}`,
    device.ed25519SecretKey
  );
  const resp = await fetchWithTimeout(`${origin}/v1/inbox/${device.mailboxId}/poll`, {
    method: 'GET',
    headers: {
      'x-mv-ts': String(ts),
      'x-mv-sig': sig,
    },
  });
  if (!resp.ok) throw new Error(`Mailbox poll failed (${resp.status})`);
  return resp.json();
}

export async function ackEnvelopesHttp(
  homeRelayUrl: string,
  device: LocalDeviceSecrets,
  ids: string[]
): Promise<void> {
  if (ids.length === 0) return;
  const origin = safeOrigin(homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-ack-v2:${device.mailboxId}:${ts}`,
    device.ed25519SecretKey
  );
  await fetchWithTimeout(`${origin}/v1/inbox/${device.mailboxId}/ack`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-mv-ts': String(ts),
      'x-mv-sig': sig,
    },
    body: JSON.stringify({ ids }),
  });
}

export async function registerPushSubscriptionOnRelay(
  homeRelayUrl: string,
  device: LocalDeviceSecrets,
  subscription: PushSubscriptionJSON
): Promise<void> {
  const origin = safeOrigin(homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-push-v2:${device.mailboxId}:${ts}`,
    device.ed25519SecretKey
  );
  const resp = await fetchWithTimeout(`${origin}/v1/push/subscribe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mailboxId: device.mailboxId,
      ts,
      sig,
      subscription,
    }),
  });
  if (!resp.ok) throw new Error(`Push registration failed (${resp.status})`);
}

export async function unregisterPushSubscriptionOnRelay(
  homeRelayUrl: string,
  device: LocalDeviceSecrets
): Promise<void> {
  const origin = safeOrigin(homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-push-unsub-v2:${device.mailboxId}:${ts}`,
    device.ed25519SecretKey
  );
  await fetchWithTimeout(`${origin}/v1/push/unsubscribe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mailboxId: device.mailboxId,
      ts,
      sig,
    }),
  });
}

/**
 * Encrypts a file locally with a fresh 256-bit AES-GCM key and uploads opaque ciphertext
 * to the recipient's blind media dropbox.
 */
export async function uploadEncryptedMedia(params: {
  targetRelayUrl: string;
  targetMailboxId: string;
  file: File;
}): Promise<{ blobId: string; keyB64: string; nonceB64: string }> {
  const origin = safeOrigin(params.targetRelayUrl);
  const rawBytes = new Uint8Array(await params.file.arrayBuffer());
  const fileKey = randomBytes(32);
  const encrypted = await encryptRawAesGcm(fileKey, rawBytes);
  const cipherBytes = fromBase64(encrypted.ciphertext);

  const resp = await fetchWithTimeout(
    `${origin}/v1/media/${encodeURIComponent(params.targetMailboxId)}/upload`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: cipherBytes,
    },
    30_000
  );
  if (!resp.ok) {
    throw new Error(`Encrypted media upload failed (${resp.status})`);
  }
  const data = await resp.json();
  return {
    blobId: data.blobId,
    keyB64: toBase64(fileKey),
    nonceB64: encrypted.nonce,
  };
}

export async function downloadAndDecryptMedia(params: {
  relayUrl: string;
  mailboxId: string;
  blobId: string;
  keyB64: string;
  nonceB64: string;
  mimeType: string;
}): Promise<string> {
  const origin = safeOrigin(params.relayUrl);
  const resp = await fetchWithTimeout(
    `${origin}/v1/media/${encodeURIComponent(params.mailboxId)}/${encodeURIComponent(params.blobId)}`,
    { method: 'GET' },
    30_000
  );
  if (!resp.ok) throw new Error(`Media download failed (${resp.status})`);
  const cipherBytes = new Uint8Array(await resp.arrayBuffer());
  const plainBytes = await decryptRawAesGcm(fromBase64(params.keyB64), {
    nonce: params.nonceB64,
    ciphertext: toBase64(cipherBytes),
  });
  const blob = new Blob([plainBytes], { type: params.mimeType || 'application/octet-stream' });
  return URL.createObjectURL(blob);
}

export async function uploadEncryptedVaultBackup(
  identity: UserIdentitySecrets,
  encryptedBlob: EncryptedBlobPayload
): Promise<number> {
  const origin = safeOrigin(identity.homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-vault-put-v2:${identity.userId}:${ts}`,
    identity.ed25519SecretKey
  );
  const resp = await fetchWithTimeout(`${origin}/v1/vault/backup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      userId: identity.userId,
      ts,
      sig,
      rootEd25519PublicKey: identity.ed25519PublicKey,
      encryptedBlob,
    }),
  });
  if (!resp.ok) throw new Error(`Vault backup upload failed (${resp.status})`);
  const data = await resp.json();
  return Number(data.updatedAt || Date.now());
}

export async function downloadEncryptedVaultBackup(
  identity: UserIdentitySecrets
): Promise<{ encryptedBlob: EncryptedBlobPayload; updatedAt: number } | null> {
  const origin = safeOrigin(identity.homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-vault-get-v2:${identity.userId}:${ts}`,
    identity.ed25519SecretKey
  );
  const resp = await fetchWithTimeout(
    `${origin}/v1/vault/backup/${encodeURIComponent(identity.userId)}`,
    {
      method: 'GET',
      headers: {
        'x-mv-ts': String(ts),
        'x-mv-sig': sig,
      },
    }
  );
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`Vault backup fetch failed (${resp.status})`);
  return resp.json();
}

export interface TurnCredentialsResponse {
  turnConfigured: boolean;
  provider: string;
  ttl: number;
  iceServers: RTCIceServer[];
}

export async function fetchTurnCredentials(
  homeRelayUrl: string,
  device: LocalDeviceSecrets
): Promise<TurnCredentialsResponse> {
  const origin = safeOrigin(homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-turn-v2:${device.mailboxId}:${ts}`,
    device.ed25519SecretKey
  );
  try {
    const resp = await fetchWithTimeout(`${origin}/v1/turn-credentials`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mailboxId: device.mailboxId,
        ts,
        sig,
      }),
    });
    if (resp.ok) {
      return await resp.json();
    }
  } catch {
    // Graceful STUN fallback
  }
  return {
    turnConfigured: false,
    provider: 'stun-fallback',
    ttl: 3600,
    iceServers: [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
    ],
  };
}

export function buildAuthenticatedWsUrl(
  homeRelayUrl: string,
  device: LocalDeviceSecrets
): string {
  const origin = safeOrigin(homeRelayUrl);
  const wsOrigin = origin.replace(/^http/, 'ws');
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-ws-v2:${device.mailboxId}:${ts}`,
    device.ed25519SecretKey
  );
  const params = new URLSearchParams({
    mailboxId: device.mailboxId,
    ts: String(ts),
    sig,
  });
  return `${wsOrigin}/v1/ws?${params.toString()}`;
}
