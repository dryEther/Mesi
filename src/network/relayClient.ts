import type {
  EncryptedBlobPayload,
  LinkedDeviceSummary,
  LocalDeviceSecrets,
  MediaOutboxProvider,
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

function parseOutboxProvider(raw: unknown): MediaOutboxProvider {
  if (raw === 'r2' || raw === 's3' || raw === 'fs') return raw;
  return 'none';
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
        federatedForwarding: false,
        maxEnvelopeBytes: 262_144,
        shards: 1,
        reachable: true,
        latencyMs,
        mediaOutboxEnabled: false,
        mediaOutboxProvider: 'none',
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
      federatedForwarding: Boolean(data.federatedForwarding),
      privateByDefault: Boolean(data.privateByDefault),
      maxEnvelopeBytes: Number(data.maxEnvelopeBytes || 262_144),
      shards: Number(data.shards || 64),
      reachable: true,
      latencyMs,
      mediaOutboxEnabled: Boolean(data.mediaOutboxEnabled),
      mediaOutboxProvider: parseOutboxProvider(data.mediaOutboxProvider),
      mediaOutboxMaxFileMb:
        typeof data.mediaOutboxMaxFileMb === 'number' ? data.mediaOutboxMaxFileMb : 25,
      mediaOutboxTtlHours:
        typeof data.mediaOutboxTtlHours === 'number' ? data.mediaOutboxTtlHours : 168,
      mediaOutboxMonthlyCapGb:
        data.mediaOutboxMonthlyCapGb === null
          ? null
          : typeof data.mediaOutboxMonthlyCapGb === 'number'
            ? data.mediaOutboxMonthlyCapGb
            : undefined,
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
      federatedForwarding: false,
      maxEnvelopeBytes: 262_144,
      shards: 0,
      reachable: false,
      mediaOutboxEnabled: false,
      mediaOutboxProvider: 'none',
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

export interface DeleteAccountRelayResult {
  released: boolean;
  alreadyReleased?: boolean;
  unsupportedByRelay?: boolean;
}

export async function deleteAccountOnRelay(
  identity: UserIdentitySecrets
): Promise<DeleteAccountRelayResult> {
  const origin = safeOrigin(identity.homeRelayUrl);
  const ts = Date.now();
  const handle = identity.handle.trim().toLowerCase();
  const userId = identity.userId.trim().toLowerCase();
  const sig = signEd25519Message(
    `meshvault-delete-account-v2:${userId}:${handle}:${ts}`,
    identity.ed25519SecretKey
  );

  const resp = await fetchWithTimeout(`${origin}/v1/account/delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      userId,
      handle,
      ts,
      sig,
    }),
  });

  if (resp.status === 404) {
    const err = await resp.json().catch(() => ({}));
    if (err.error === 'account_not_found') {
      return { released: true, alreadyReleased: true };
    }
    return { released: false, unsupportedByRelay: true };
  }

  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(
      err.error === 'invalid_signature'
        ? 'Could not verify your account key with the relay.'
        : `Could not release @${handle} on the relay (${err.error || resp.status}).`
    );
  }

  const data = await resp.json().catch(() => ({}));
  return {
    released: true,
    alreadyReleased: Boolean(data.alreadyReleased),
  };
}

/**
 * Fail-safe check used by linked devices after receiving a 401 on mailbox poll.
 * Distinguishes between full account deletion vs single-device revocation.
 */
export async function checkAccountOrDeviceStatusOnRelay(
  identity: UserIdentitySecrets,
  localMailboxId: string
): Promise<'active' | 'device_revoked' | 'account_deleted'> {
  try {
    const origin = safeOrigin(identity.homeRelayUrl);
    const headers: Record<string, string> = {};
    if (identity.accessKey) {
      headers['x-mv-access-key'] = identity.accessKey;
    }
    const resp = await fetchWithTimeout(
      `${origin}/v1/bundle/${encodeURIComponent(identity.userId)}`,
      { method: 'GET', headers },
      8_000
    );
    if (resp.status === 404) {
      const err = await resp.json().catch(() => ({}));
      return err.error === 'user_not_found' ? 'account_deleted' : 'active';
    }
    if (resp.ok) {
      const data = await resp.json().catch(() => null);
      if (data && Array.isArray(data.devices)) {
        const lowerLocal = localMailboxId.toLowerCase();
        const stillPresent = data.devices.some(
          (d: { mailboxId?: string }) => String(d?.mailboxId || '').toLowerCase() === lowerLocal
        );
        if (!stillPresent) {
          return 'device_revoked';
        }
      }
    }
    return 'active';
  } catch {
    return 'active';
  }
}

export async function listLinkedDevicesOnRelay(
  identity: UserIdentitySecrets
): Promise<{ devices: LinkedDeviceSummary[]; unsupportedByRelay?: boolean }> {
  const origin = safeOrigin(identity.homeRelayUrl);
  const ts = Date.now();
  const userId = identity.userId.trim().toLowerCase();
  const sig = signEd25519Message(
    `meshvault-list-devices-v2:${userId}:${ts}`,
    identity.ed25519SecretKey
  );
  const resp = await fetchWithTimeout(`${origin}/v1/devices/list`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId, ts, sig }),
  });
  if (resp.status === 404) {
    return { devices: [], unsupportedByRelay: true };
  }
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || `Could not load linked devices (${resp.status}).`);
  }
  const data = await resp.json();
  return { devices: Array.isArray(data.devices) ? data.devices : [] };
}

export async function revokeLinkedDeviceOnRelay(
  identity: UserIdentitySecrets,
  targetMailboxId: string
): Promise<{ devices: LinkedDeviceSummary[]; unsupportedByRelay?: boolean }> {
  const origin = safeOrigin(identity.homeRelayUrl);
  const ts = Date.now();
  const userId = identity.userId.trim().toLowerCase();
  const target = targetMailboxId.trim().toLowerCase();
  const sig = signEd25519Message(
    `meshvault-revoke-device-v2:${userId}:${target}:${ts}`,
    identity.ed25519SecretKey
  );
  const resp = await fetchWithTimeout(`${origin}/v1/devices/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId, targetMailboxId: target, ts, sig }),
  });
  if (resp.status === 404) {
    return { devices: [], unsupportedByRelay: true };
  }
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || `Could not revoke device (${resp.status}).`);
  }
  const data = await resp.json();
  return { devices: Array.isArray(data.devices) ? data.devices : [] };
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

export async function forwardEnvelopeViaHomeRelay(params: {
  homeRelayUrl: string;
  localDevice: LocalDeviceSecrets;
  targetRelayUrl: string;
  targetMailboxId: string;
  deliveryToken?: string;
  envelope: SealedSenderEnvelope;
  priority?: 'normal';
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
        priority: params.priority ?? 'normal',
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
  priority: 'normal';
  createdAt: number;
  payload: string;
}

export class MailboxAuthError extends Error {
  public readonly status: number;
  constructor(status: number) {
    super(`Mailbox poll unauthorized (${status})`);
    this.name = 'MailboxAuthError';
    this.status = status;
  }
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
  if (resp.status === 401) throw new MailboxAuthError(401);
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

// Used solely by SenderHostedMediaEngine for direct WebRTC DataChannel file transfers
export const FREE_STUN_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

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
