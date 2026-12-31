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
import { sha256Hex, signEd25519Message } from '../crypto/pqIdentity';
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
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();

    if (data.service === 'meshvault-blind-relay') {
      return {
        url: origin,
        service: data.service,
        version: '1.0.0-legacy',
        name: 'Legacy v1 Relay',
        mode: 'open',
        pushEnabled: false,
        vapidPublicKey: null,
        turnEnabled: false,
        federatedForwarding: false,
        maxEnvelopeBytes: 262_144,
        shards: 1,
        reachable: true,
        latencyMs,
      };
    }

    return {
      url: origin,
      service: data.service || 'meshvault-federated-relay',
      version: data.version || '2.1.0',
      name: data.name || 'MeshVault Federated Relay',
      mode: data.mode === 'invite-only' ? 'invite-only' : 'open',
      pushEnabled: Boolean(data.pushEnabled),
      vapidPublicKey: data.vapidPublicKey || null,
      turnEnabled: Boolean(data.turnEnabled),
      turnCallsOnly: data.turnCallsOnly !== false,
      turnCapGb:
        data.turnCapGb === null
          ? null
          : typeof data.turnCapGb === 'number'
            ? data.turnCapGb
            : undefined,
      turnUsedGb: typeof data.turnUsedGb === 'number' ? data.turnUsedGb : 0,
      turnCapReached: Boolean(data.turnCapReached),
      federatedForwarding: Boolean(data.federatedForwarding),
      privateByDefault: Boolean(data.privateByDefault),
      maxEnvelopeBytes: Number(data.maxEnvelopeBytes || 262_144),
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
      federatedForwarding: false,
      maxEnvelopeBytes: 262_144,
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
  return { available: Boolean(data.available), reason: data.reason };
}

export async function registerAccountAndDevice(params: {
  identity: UserIdentitySecrets;
  device: LocalDeviceSecrets;
  signedPrekey: SignedPrekeyPublic;
  oneTimePrekeys: OneTimePrekeyPublic[];
  inviteCode?: string;
  discoverable?: boolean;
}): Promise<void> {
  const { identity, device, signedPrekey, oneTimePrekeys, inviteCode, discoverable = false } = params;
  const origin = safeOrigin(identity.homeRelayUrl);
  const ts = Date.now();
  const rootPayload = `meshvault-register-v2:${identity.handle}:${identity.userId}:${device.mailboxId}:${ts}`;
  const rootSignature = signEd25519Message(rootPayload, identity.ed25519SecretKey);
  const accessKeyHash = identity.accessKey ? await sha256Hex(identity.accessKey) : '';

  const resp = await fetchWithTimeout(`${origin}/v1/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      handle: identity.handle,
      userId: identity.userId,
      displayName: identity.displayName,
      mailboxId: device.mailboxId,
      discoverable,
      accessKeyHash,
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
      throw new Error(`Username @${identity.handle} is already taken.`);
    }
    if (err.error === 'invite_code_required') {
      throw new Error('This private server requires an invite code.');
    }
    if (err.error === 'rate_limited') {
      throw new Error('Too many attempts. Please wait a minute and try again.');
    }
    throw new Error(`Account setup failed (${err.error || resp.status}).`);
  }
}

export async function updateRelayPrivacySettings(params: {
  identity: UserIdentitySecrets;
  discoverable: boolean;
}): Promise<boolean> {
  const { identity, discoverable } = params;
  const origin = safeOrigin(identity.homeRelayUrl);
  const ts = Date.now();
  const flag = discoverable ? 1 : 0;
  const sig = signEd25519Message(
    `meshvault-privacy-v2:${identity.userId}:${flag}:${ts}`,
    identity.ed25519SecretKey
  );
  const accessKeyHash = identity.accessKey ? await sha256Hex(identity.accessKey) : '';

  const resp = await fetchWithTimeout(`${origin}/v1/privacy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      userId: identity.userId,
      discoverable,
      accessKeyHash,
      ts,
      sig,
    }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || `Could not update privacy setting (${resp.status})`);
  }
  const data = await resp.json();
  return Boolean(data.discoverable);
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

/**
 * Single-Worker Client Model:
 * Fetches a contact's signed public key bundle strictly through the user's OWN Home Worker.
 * If the contact lives on another federated Worker, our Home Worker fetches it server-to-server
 * (hiding our IP address while our device still verifies all Ed25519 + ML-DSA-65 signatures locally!).
 */
export async function fetchUserBundleViaHomeRelay(params: {
  homeRelayUrl: string;
  targetRelayUrl: string;
  handleOrUserId: string;
  accessKey?: string;
}): Promise<RemoteUserBundle> {
  const homeOrigin = safeOrigin(params.homeRelayUrl);
  const targetOrigin = safeOrigin(params.targetRelayUrl);
  const q = params.handleOrUserId.trim().toLowerCase().replace(/^@/, '');

  const url =
    homeOrigin === targetOrigin
      ? `${homeOrigin}/v1/bundle/${encodeURIComponent(q)}`
      : `${homeOrigin}/v1/federation/bundle?relay=${encodeURIComponent(targetOrigin)}&q=${encodeURIComponent(q)}`;

  const headers: Record<string, string> = {};
  if (params.accessKey) headers['x-mv-access-key'] = params.accessKey;

  const resp = await fetchWithTimeout(url, { method: 'GET', headers });
  if (resp.status === 404) {
    throw new Error(
      `Could not find @${q}. Username search is private by default — ask them for their QR code or invite link.`
    );
  }
  if (resp.status === 429) {
    throw new Error('Too many lookups. Please wait a moment and try again.');
  }
  if (!resp.ok) {
    throw new Error(`Lookup failed (${resp.status}).`);
  }
  const data = await resp.json();
  return {
    handle: data.handle,
    userId: data.userId,
    displayName: data.displayName || data.handle,
    homeRelayUrl: targetOrigin,
    userPublicKeys: data.userPublicKeys,
    devices: Array.isArray(data.devices) ? data.devices : [],
  };
}

/**
 * Worker-to-Worker Federated Outbox Forwarding:
 * Hands the opaque Sealed Sender envelope strictly to the user's OWN Home Worker.
 * Our Home Worker delivers locally (same Worker) or forwards server-to-server to the
 * recipient's Worker B (with durable SQLite retry queue if Worker B is momentarily offline!).
 */
export async function forwardEnvelopeViaHomeRelay(params: {
  homeRelayUrl: string;
  localDevice: LocalDeviceSecrets;
  targetRelayUrl: string;
  targetMailboxId: string;
  deliveryToken?: string;
  envelope: SealedSenderEnvelope;
  priority: 'normal' | 'call';
  envelopeId: string;
}): Promise<{ id: string; deliveredLive?: boolean; pushed?: boolean; queuedForFederation?: boolean }> {
  const homeOrigin = safeOrigin(params.homeRelayUrl);
  const targetOrigin = safeOrigin(params.targetRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-fwd-v2:${params.localDevice.mailboxId}:${params.targetMailboxId}:${params.envelopeId}:${ts}`,
    params.localDevice.ed25519SecretKey
  );

  const resp = await fetchWithTimeout(
    `${homeOrigin}/v1/outbox/forward`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        senderMailboxId: params.localDevice.mailboxId,
        targetRelayUrl: targetOrigin,
        targetMailboxId: params.targetMailboxId,
        deliveryToken: params.deliveryToken || '',
        envelopeId: params.envelopeId,
        priority: params.priority,
        payload: JSON.stringify(params.envelope),
        ts,
        sig,
      }),
    },
    12_000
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
    headers: { 'x-mv-ts': String(ts), 'x-mv-sig': sig },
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
    body: JSON.stringify({ mailboxId: device.mailboxId, ts, sig }),
  });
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
      headers: { 'x-mv-ts': String(ts), 'x-mv-sig': sig },
    }
  );
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`Vault backup fetch failed (${resp.status})`);
  return resp.json();
}

export interface TurnCredentialsResponse {
  turnConfigured: boolean;
  turnBlockedReason?:
    | 'calls_only'
    | 'disabled_by_host'
    | 'not_configured'
    | 'monthly_cap_reached'
    | 'rate_limited';
  monthlyCapGb?: number | null;
  monthlyUsedGb?: number;
  provider: string;
  ttl: number;
  iceServers: RTCIceServer[];
}

export const FREE_STUN_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.stunprotocol.org:3478' },
];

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
        purpose: 'call',
        ts,
        sig,
      }),
    });
    if (resp.ok) return await resp.json();
  } catch {
    // Graceful STUN fallback
  }
  return {
    turnConfigured: false,
    turnBlockedReason: 'not_configured',
    provider: 'stun-fallback',
    ttl: 900,
    iceServers: FREE_STUN_ICE_SERVERS,
  };
}

export async function reportTurnUsageBytes(
  homeRelayUrl: string,
  device: LocalDeviceSecrets,
  bytes: number
): Promise<void> {
  const safeBytes = Math.max(0, Math.floor(bytes));
  if (safeBytes <= 0) return;
  const origin = safeOrigin(homeRelayUrl);
  const ts = Date.now();
  const sig = signEd25519Message(
    `meshvault-turn-usage-v2:${device.mailboxId}:${safeBytes}:${ts}`,
    device.ed25519SecretKey
  );
  await fetchWithTimeout(
    `${origin}/v1/turn-usage`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mailboxId: device.mailboxId,
        bytes: safeBytes,
        ts,
        sig,
      }),
    },
    6000
  ).catch(() => {});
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
