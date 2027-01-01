/**
 * MeshVault v2.1 — Zero-Setup Federated Blind Relay (Cloudflare Worker + SQLite Durable Objects)
 *
 * Enterprise Zero-Trust Guarantees:
 * - Zero manual VAPID setup: Auto-generates its own P-256 VAPID keypair on first boot inside
 *   private SQLite Durable Object storage — no human ever generates, copies, or sees the push key.
 * - Zero-Knowledge Blind Storage: Never inspects, logs, or possesses plaintext messages, files, or calls.
 * - Zero Media Storage Overhead: Large files stay on the sender's device and stream directly on demand
 *   when the receiver is ready — preserving the 5 GB SQLite quota exclusively for tiny encrypted envelopes.
 * - True Worker-to-Worker Federation: Clients talk ONLY to their own Home Worker. Cross-relay messages
 *   and key lookups are forwarded server-to-server with automatic SQLite retry queues.
 */

const MAX_ENVELOPE_BYTES = 262_144; // 256 KB max encrypted envelope
const MAX_VAULT_BYTES = 512 * 1024; // 512 KB encrypted contact vault backup
const MAX_PENDING_ENVELOPES = 500;
const MSG_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days blind dropbox retention
const CALL_TTL_MS = 45 * 1000; // 45 seconds for live call rings
const FED_RETRY_MAX_MS = 48 * 60 * 60 * 1000; // 48 hours server-to-server forwarding retry window
const AUTH_WINDOW_MS = 5 * 60 * 1000; // ±5 minutes replay window

const HANDLE_REGEX = /^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/;
const MAILBOX_REGEX = /^[a-f0-9]{16,64}$/i;
const USER_ID_REGEX = /^[a-f0-9]{16,64}$/i;

const ACCESS_KEY_HASH_REGEX = /^[a-f0-9]{64}$/i;
const PUSH_COALESCE_MS = 5_000; // Max 1 normal push wake per 5s per mailbox

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers':
    'content-type, x-mv-mailbox, x-mv-userid, x-mv-ts, x-mv-sig, x-mv-pubkey, x-mv-invite, x-mv-access-key',
  'access-control-max-age': '86400',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function b64ToBytes(b64) {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bytesToB64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function concatBytes(...arrays) {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

async function sha256Hex(str) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str || '')));
  return bytesToHex(new Uint8Array(digest));
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function getCallerIpHash(request) {
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  const full = await sha256Hex(`mv-ip-bucket-v2:${ip}`);
  return full.slice(0, 24);
}

/**
 * SSRF protection for Worker-to-Worker federation.
 * Allows strictly public HTTPS federated relay origins.
 */
function normalizeSafeFederatedOrigin(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^169\.254\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

async function verifyEd25519(message, sigB64, pubKeyB64) {
  try {
    const pubBytes = b64ToBytes(pubKeyB64);
    const sigBytes = b64ToBytes(sigB64);
    const msgBytes = typeof message === 'string' ? new TextEncoder().encode(message) : message;
    const key = await crypto.subtle.importKey('raw', pubBytes, { name: 'Ed25519' }, false, [
      'verify',
    ]);
    return await crypto.subtle.verify('Ed25519', key, sigBytes, msgBytes);
  } catch {
    return false;
  }
}

function getMailboxShardName(mailboxId, env) {
  const shardCount = Math.max(1, Math.min(4096, Number(env.MAILBOX_SHARDS || 64)));
  const prefixHex = mailboxId.slice(0, 4);
  const numeric = parseInt(prefixHex, 16) || 0;
  const bucket = (numeric % shardCount).toString(16).padStart(3, '0');
  return `mbx:${bucket}`;
}

function getDirectoryStub(env) {
  return env.RELAY_HUB.get(env.RELAY_HUB.idFromName('dir:global'));
}

function getMailboxStub(env, mailboxId) {
  return env.RELAY_HUB.get(env.RELAY_HUB.idFromName(getMailboxShardName(mailboxId, env)));
}

/* -------------------------------------------------------------------------- */
/*  Auto-Bootstrapped Native Web Crypto VAPID (RFC 8292 + RFC 8291 aes128gcm) */
/* -------------------------------------------------------------------------- */

async function generateAutoVapidKeys() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwkPriv = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return {
    publicKey: bytesToB64Url(rawPub),
    privateKey: jwkPriv.d,
    subject: 'mailto:relay@meshvault.app',
  };
}

async function fetchWorkerVapidConfig(env) {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
    return {
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT || 'mailto:relay@meshvault.app',
    };
  }
  const resp = await getDirectoryStub(env).fetch(new Request('https://internal/dir/vapid-full'));
  if (!resp.ok) return null;
  return await resp.json();
}

async function createVapidAuthHeader(endpoint, vapid) {
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const headerB64 = bytesToB64Url(
    new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))
  );
  const payloadB64 = bytesToB64Url(
    new TextEncoder().encode(
      JSON.stringify({
        aud: audience,
        exp,
        sub: vapid.subject || 'mailto:relay@meshvault.app',
      })
    )
  );
  const unsigned = `${headerB64}.${payloadB64}`;

  const pubRaw = b64ToBytes(vapid.publicKey);
  if (pubRaw.length !== 65 || pubRaw[0] !== 0x04) {
    throw new Error('Invalid VAPID public key');
  }
  const x = bytesToB64Url(pubRaw.slice(1, 33));
  const y = bytesToB64Url(pubRaw.slice(33, 65));
  const d = vapid.privateKey.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d, ext: false },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      new TextEncoder().encode(unsigned)
    )
  );

  const jwt = `${unsigned}.${bytesToB64Url(signature)}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

async function hkdfSha256(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    key,
    length * 8
  );
  return new Uint8Array(bits);
}

async function encryptWebPushPayload(plaintextStr, p256dhB64, authB64) {
  const uaPublicBytes = b64ToBytes(p256dhB64);
  const authSecret = b64ToBytes(authB64);

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      asKeyPair.privateKey,
      256
    )
  );

  const keyInfo = concatBytes(
    new TextEncoder().encode('WebPush: info\0'),
    uaPublicBytes,
    asPublicBytes
  );
  const ikm = await hkdfSha256(authSecret, sharedSecret, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfSha256(
    salt,
    ikm,
    new TextEncoder().encode('Content-Encoding: aes128gcm\0'),
    16
  );
  const nonce = await hkdfSha256(
    salt,
    ikm,
    new TextEncoder().encode('Content-Encoding: nonce\0'),
    12
  );

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const padded = concatBytes(new TextEncoder().encode(plaintextStr), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded)
  );

  const header = new Uint8Array(16 + 4 + 1 + asPublicBytes.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublicBytes.length;
  header.set(asPublicBytes, 21);

  return concatBytes(header, ciphertext);
}

async function sendWebPushWakeup(sub, priority, vapid) {
  if (!vapid?.publicKey || !vapid?.privateKey) {
    return { sent: false, reason: 'vapid_unavailable' };
  }
  try {
    const authHeader = await createVapidAuthHeader(sub.endpoint, vapid);
    const payloadJson = JSON.stringify({
      t: priority === 'call' ? 'call' : 'msg',
      ts: Date.now(),
    });
    const encryptedBody = await encryptWebPushPayload(payloadJson, sub.p256dh, sub.auth);

    const resp = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: priority === 'call' ? '45' : '86400',
        Urgency: priority === 'call' ? 'high' : 'normal',
        Topic: priority === 'call' ? 'mv-call' : 'mv-msg',
      },
      body: encryptedBody,
    });

    if (resp.status === 404 || resp.status === 410) {
      return { sent: false, expired: true, status: resp.status };
    }
    return { sent: resp.ok, status: resp.status };
  } catch (err) {
    return { sent: false, error: String(err) };
  }
}

/* -------------------------------------------------------------------------- */
/*  Ephemeral TURN-over-TLS Credential Minting (Cloudflare Realtime / coturn) */
/* -------------------------------------------------------------------------- */

const DEFAULT_STUN_SERVERS = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.stunprotocol.org:3478' },
];
const TURN_CREDENTIAL_TTL_SEC = 900; // 15-minute short-lived call credentials
const TURN_FLOOR_BYTES_PER_MINT = 15 * 1024 * 1024; // 15 MB conservative floor per call mint
const TURN_MAX_REPORT_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB clamp per call report
const BYTES_PER_GB = 1024 * 1024 * 1024;

function hasTurnProviderConfigured(env) {
  return Boolean(
    (env.CF_TURN_TOKEN_ID && env.CF_TURN_API_TOKEN) ||
      (env.COTURN_URLS && env.COTURN_SECRET)
  );
}

/**
 * Parses host-configured TURN_MONTHLY_CAP_GB:
 *  - "0" or TURN_POLICY="disabled" -> 0 (TURN disabled, STUN/Mesh only)
 *  - "unlimited" | "none" | "-1"   -> null (no monthly cap)
 *  - positive number (e.g. "900")  -> hard monthly cap in GB
 *  - omitted: defaults to 900 GB for Cloudflare Realtime TURN (90% of 1 TB free tier),
 *             or null (unlimited) for self-hosted coturn.
 */
function parseTurnCapGb(env) {
  if (String(env.TURN_POLICY || '').trim().toLowerCase() === 'disabled') {
    return 0;
  }
  const raw = String(env.TURN_MONTHLY_CAP_GB ?? '').trim().toLowerCase();
  if (!raw) {
    if (env.CF_TURN_TOKEN_ID && env.CF_TURN_API_TOKEN) return 900;
    return null;
  }
  if (raw === 'unlimited' || raw === 'none' || raw === 'off' || raw === '-1') {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.round(parsed * 10) / 10;
}

function getCurrentMonthKey() {
  return new Date().toISOString().slice(0, 7); // YYYY-MM (UTC)
}

async function fetchCloudflareTurnExactBytes(env, monthKey) {
  if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_API_TOKEN) return null;
  try {
    const startIso = `${monthKey}-01T00:00:00Z`;
    const endIso = new Date().toISOString();
    const query = `query($accountTag: string!, $start: Time!, $end: Time!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          callsTurnUsageAdaptiveGroups(
            limit: 100
            filter: { datetime_geq: $start, datetime_leq: $end }
          ) {
            sum { egressBytes }
          }
        }
      }
    }`;
    const resp = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CF_ANALYTICS_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        variables: { accountTag: env.CF_ACCOUNT_ID, start: startIso, end: endIso },
      }),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const groups = data?.data?.viewer?.accounts?.[0]?.callsTurnUsageAdaptiveGroups;
    if (!Array.isArray(groups)) return null;
    let total = 0;
    for (const g of groups) {
      total += Number(g?.sum?.egressBytes || 0);
    }
    return Math.max(0, Math.floor(total));
  } catch {
    return null;
  }
}

async function mintTurnCredentials(env, userId) {
  if (env.CF_TURN_TOKEN_ID && env.CF_TURN_API_TOKEN) {
    try {
      const resp = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.CF_TURN_TOKEN_ID)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.CF_TURN_API_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: TURN_CREDENTIAL_TTL_SEC }),
        }
      );
      if (resp.ok) {
        const data = await resp.json();
        const servers = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
        return {
          turnConfigured: true,
          provider: 'cloudflare-realtime',
          ttl: TURN_CREDENTIAL_TTL_SEC,
          iceServers: [...servers, ...DEFAULT_STUN_SERVERS],
        };
      }
    } catch {
      // Fallback below
    }
  }

  if (env.COTURN_URLS && env.COTURN_SECRET) {
    const expiry = Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SEC;
    const username = `${expiry}:${userId.slice(0, 12)}`;
    const hmacKey = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(env.COTURN_SECRET),
      { name: 'HMAC', hash: 'SHA-1' },
      false,
      ['sign']
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(username))
    );
    const credential = bytesToB64(sig);
    const urls = env.COTURN_URLS.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      turnConfigured: true,
      provider: 'self-hosted-coturn',
      ttl: TURN_CREDENTIAL_TTL_SEC,
      iceServers: [{ urls, username, credential }, ...DEFAULT_STUN_SERVERS],
    };
  }

  return {
    turnConfigured: false,
    provider: 'stun-only',
    ttl: TURN_CREDENTIAL_TTL_SEC,
    iceServers: DEFAULT_STUN_SERVERS,
  };
}

/* -------------------------------------------------------------------------- */
/*  Worker HTTP / WebSocket Entry Point                                       */
/* -------------------------------------------------------------------------- */

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const selfOrigin = url.origin;

    // 1. Relay capability discovery (auto-bootstraps VAPID on first request!)
    if (request.method === 'GET' && (path === '/' || path === '/v1/info' || path === '/info')) {
      let vapidPublicKey = env.VAPID_PUBLIC_KEY || null;
      if (!vapidPublicKey) {
        const vResp = await getDirectoryStub(env).fetch(
          new Request('https://internal/dir/vapid-pub')
        );
        if (vResp.ok) {
          const vData = await vResp.json();
          vapidPublicKey = vData.publicKey || null;
        }
      }

      const providerReady = hasTurnProviderConfigured(env);
      const turnCapGb = parseTurnCapGb(env);
      let turnUsedGb = 0;
      let turnCapReached = false;

      if (providerReady && turnCapGb !== 0) {
        const tResp = await getDirectoryStub(env).fetch(
          new Request('https://internal/dir/turn-status')
        );
        if (tResp.ok) {
          const tData = await tResp.json();
          turnUsedGb = Number(tData.usedGb || 0);
          turnCapReached = Boolean(tData.capReached);
        }
      }

      const turnEnabled = providerReady && turnCapGb !== 0 && !turnCapReached;

      return json({
        service: 'meshvault-federated-relay',
        version: '2.4.0',
        name: env.RELAY_NAME || 'MeshVault Federated Relay',
        mode: env.RELAY_INVITE_CODE ? 'invite-only' : env.RELAY_MODE || 'open',
        pushEnabled: Boolean(vapidPublicKey),
        vapidPublicKey,
        turnEnabled,
        turnCallsOnly: true,
        turnCapGb: providerReady ? turnCapGb : 0,
        turnUsedGb,
        turnCapReached,
        federatedForwarding: true,
        privateByDefault: true,
        accountDeletionSupported: true,
        deviceRevocationSupported: true,
        maxEnvelopeBytes: MAX_ENVELOPE_BYTES,
        shards: Number(env.MAILBOX_SHARDS || 64),
      });
    }

    const ipHash = await getCallerIpHash(request);

    // 2. Check handle availability (rate-limited to prevent handle harvesting)
    if (request.method === 'GET' && path === '/v1/handle/check') {
      const handle = (url.searchParams.get('handle') || '').trim().toLowerCase();
      if (!HANDLE_REGEX.test(handle)) {
        return json({ available: false, reason: 'invalid_format' }, 400);
      }
      return getDirectoryStub(env).fetch(
        new Request(
          `https://internal/dir/check?handle=${encodeURIComponent(handle)}&ip=${encodeURIComponent(ipHash)}`
        )
      );
    }

    // 3. Register / update user handle + device identity + PQ prekey bundle (Private by default!)
    if (request.method === 'POST' && path === '/v1/register') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }

      if (env.RELAY_INVITE_CODE) {
        const provided = body.inviteCode || request.headers.get('x-mv-invite') || '';
        if (provided !== env.RELAY_INVITE_CODE) {
          return json({ error: 'invite_code_required' }, 403);
        }
      }

      const handle = String(body.handle || '').trim().toLowerCase();
      const userId = String(body.userId || '').trim();
      const mailboxId = String(body.mailboxId || '').trim();
      const ts = Number(body.ts || 0);
      const discoverable = body.discoverable === true ? 1 : 0;
      const accessKeyHash = ACCESS_KEY_HASH_REGEX.test(String(body.accessKeyHash || ''))
        ? String(body.accessKeyHash).toLowerCase()
        : '';

      if (!HANDLE_REGEX.test(handle) || !USER_ID_REGEX.test(userId) || !MAILBOX_REGEX.test(mailboxId)) {
        return json({ error: 'invalid_identifiers' }, 400);
      }
      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'timestamp_expired' }, 401);
      }

      const rootEdPub = body.userPublicKeys?.ed25519PublicKey;
      const rootSig = body.rootSignature;
      if (!rootEdPub || !rootSig) {
        return json({ error: 'missing_signature' }, 401);
      }
      const rootPayload = `meshvault-register-v2:${handle}:${userId}:${mailboxId}:${ts}`;
      const ok = await verifyEd25519(rootPayload, rootSig, rootEdPub);
      if (!ok) return json({ error: 'invalid_root_signature' }, 401);

      const dirResp = await getDirectoryStub(env).fetch(
        new Request(`https://internal/dir/register?ip=${encodeURIComponent(ipHash)}`, {
          method: 'POST',
          body: JSON.stringify({
            handle,
            userId,
            displayName: String(body.displayName || handle).slice(0, 64),
            userPublicKeys: body.userPublicKeys,
            mailboxId,
            deviceId: body.device?.deviceId || mailboxId,
            deviceLabel: String(body.device?.label || '').slice(0, 48),
            devicePlatform: String(body.device?.platform || '').slice(0, 32),
            discoverable,
            accessKeyHash,
          }),
        })
      );
      if (!dirResp.ok) return dirResp;

      const mbxResp = await getMailboxStub(env, mailboxId).fetch(
        new Request('https://internal/mbx/register-device', {
          method: 'POST',
          body: JSON.stringify({
            mailboxId,
            userId,
            handle,
            device: body.device,
            signedPrekey: body.signedPrekey,
            oneTimePrekeys: Array.isArray(body.oneTimePrekeys) ? body.oneTimePrekeys.slice(0, 100) : [],
            discoverable,
            accessKeyHash,
          }),
        })
      );
      if (!mbxResp.ok) return mbxResp;

      return json({ ok: true, handle, userId, mailboxId, discoverable: Boolean(discoverable) });
    }

    // 3b. Authenticated Privacy Settings Update (Toggle Username Search & Sync Access Key Hash)
    if (request.method === 'POST' && path === '/v1/privacy') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const userId = String(body.userId || '').toLowerCase();
      const discoverable = body.discoverable === true ? 1 : 0;
      const accessKeyHash = ACCESS_KEY_HASH_REGEX.test(String(body.accessKeyHash || ''))
        ? String(body.accessKeyHash).toLowerCase()
        : '';
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');

      if (!USER_ID_REGEX.test(userId) || Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }

      const dirResp = await getDirectoryStub(env).fetch(
        new Request('https://internal/dir/privacy', {
          method: 'POST',
          body: JSON.stringify({ userId, discoverable, accessKeyHash, ts, sig }),
        })
      );
      if (!dirResp.ok) return dirResp;
      const dirData = await dirResp.json();

      // Propagate privacy & access key hash across all registered device shards
      for (const devRef of dirData.mailboxes || []) {
        if (devRef?.mailboxId) {
          await getMailboxStub(env, devRef.mailboxId).fetch(
            new Request('https://internal/mbx/privacy', {
              method: 'POST',
              body: JSON.stringify({
                mailboxId: devRef.mailboxId,
                discoverable,
                accessKeyHash: dirData.accessKeyHash || accessKeyHash,
              }),
            })
          );
        }
      }

      return json({ ok: true, discoverable: Boolean(discoverable) });
    }

    // 3c. Authenticated Account Deletion — permanently releases @handle & purges server backup + device mailboxes
    if (request.method === 'POST' && path === '/v1/account/delete') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const userId = String(body.userId || '').trim().toLowerCase();
      const handle = String(body.handle || '').trim().toLowerCase();
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');

      if (
        !USER_ID_REGEX.test(userId) ||
        !HANDLE_REGEX.test(handle) ||
        !sig ||
        Math.abs(Date.now() - ts) > AUTH_WINDOW_MS
      ) {
        return json({ error: 'unauthorized' }, 401);
      }

      const dirResp = await getDirectoryStub(env).fetch(
        new Request('https://internal/dir/delete-account', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId, handle, ts, sig }),
        })
      );
      if (!dirResp.ok) return dirResp;
      const dirData = await dirResp.json();

      let purgedMailboxes = 0;
      for (const devRef of dirData.mailboxes || []) {
        if (devRef?.mailboxId && MAILBOX_REGEX.test(String(devRef.mailboxId))) {
          const mResp = await getMailboxStub(env, String(devRef.mailboxId)).fetch(
            new Request('https://internal/mbx/purge', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ mailboxId: String(devRef.mailboxId).toLowerCase(), userId }),
            })
          );
          if (mResp.ok) purgedMailboxes += 1;
        }
      }

      return json({
        ok: true,
        releasedHandle: handle,
        alreadyReleased: Boolean(dirData.alreadyReleased),
        purgedMailboxes,
      });
    }

    // 3c2. Authenticated Linked Devices List — returns all devices registered under this userId
    if (request.method === 'POST' && path === '/v1/devices/list') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const userId = String(body.userId || '').trim().toLowerCase();
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');
      if (!USER_ID_REGEX.test(userId) || !sig || Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }
      return getDirectoryStub(env).fetch(
        new Request('https://internal/dir/list-devices', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId, ts, sig }),
        })
      );
    }

    // 3c3. Authenticated Single-Device Revocation — removes one lost/stolen device without deleting the account
    if (request.method === 'POST' && path === '/v1/devices/revoke') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const userId = String(body.userId || '').trim().toLowerCase();
      const targetMailboxId = String(body.targetMailboxId || '').trim().toLowerCase();
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');
      if (
        !USER_ID_REGEX.test(userId) ||
        !MAILBOX_REGEX.test(targetMailboxId) ||
        !sig ||
        Math.abs(Date.now() - ts) > AUTH_WINDOW_MS
      ) {
        return json({ error: 'unauthorized' }, 401);
      }

      const dirResp = await getDirectoryStub(env).fetch(
        new Request('https://internal/dir/revoke-device', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId, targetMailboxId, ts, sig }),
        })
      );
      if (!dirResp.ok) return dirResp;
      const dirData = await dirResp.json();

      await getMailboxStub(env, targetMailboxId).fetch(
        new Request('https://internal/mbx/purge-single', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mailboxId: targetMailboxId, userId }),
        })
      );

      return json({
        ok: true,
        revokedMailboxId: targetMailboxId,
        devices: dirData.devices || [],
      });
    }

    // 3d. Relay Operator Full Reset — clears all claimed usernames, backups, and mailbox shards
    // Disabled by default unless RELAY_ADMIN_SECRET (>= 16 chars) is configured via `wrangler secret put`.
    if (request.method === 'POST' && path === '/v1/admin/reset') {
      const configuredSecret = String(env.RELAY_ADMIN_SECRET || '').trim();
      if (!configuredSecret || configuredSecret.length < 16) {
        return json({ error: 'admin_reset_disabled' }, 503);
      }

      const authHeader = String(request.headers.get('authorization') || '');
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      const headerToken = String(request.headers.get('x-mv-admin-secret') || '').trim();
      const providedSecret = bearerToken || headerToken;

      if (!timingSafeEqualStr(providedSecret, configuredSecret)) {
        return json({ error: 'forbidden' }, 403);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      if (body?.confirm !== 'RESET_ALL_USERNAMES') {
        return json(
          { error: 'confirmation_required', expected: 'RESET_ALL_USERNAMES' },
          400
        );
      }

      const totalShards = Math.max(1, Math.min(4096, Number(env.MAILBOX_SHARDS || 64)));
      const dirResp = await getDirectoryStub(env).fetch(
        new Request('https://internal/dir/admin-reset', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ resetVapid: body.resetVapid === true }),
        })
      );
      if (!dirResp.ok) return dirResp;
      const dirResult = await dirResp.json();

      // Purge active mailbox shards (staying safely under Cloudflare's 50 subrequests/request free-tier limit).
      const shardNames = new Set();
      if (body.allShards === true) {
        const start = Math.max(0, Math.floor(Number(body.shardStart || 0)));
        const limit = Math.max(1, Math.min(40, Math.floor(Number(body.shardLimit || 40))));
        const end = Math.min(totalShards, start + limit);
        for (let i = start; i < end; i++) {
          shardNames.add(`mbx:${i.toString(16).padStart(3, '0')}`);
        }
        const cleared = [];
        for (const name of shardNames) {
          const r = await env.RELAY_HUB.get(env.RELAY_HUB.idFromName(name)).fetch(
            new Request('https://internal/mbx/admin-reset', { method: 'POST' })
          );
          if (r.ok) cleared.push(name);
        }
        return json({
          ok: true,
          deletedHandles: dirResult.deletedHandles || 0,
          deletedBackups: dirResult.deletedBackups || 0,
          clearedShards: cleared.length,
          complete: end >= totalShards,
          nextShardStart: end < totalShards ? end : null,
        });
      }

      for (const mbxId of dirResult.mailboxIds || []) {
        if (typeof mbxId === 'string' && MAILBOX_REGEX.test(mbxId)) {
          shardNames.add(getMailboxShardName(mbxId, env));
        }
      }
      const uniqueShards = Array.from(shardNames);
      const batch = uniqueShards.slice(0, 40);
      let clearedShards = 0;
      for (const name of batch) {
        const r = await env.RELAY_HUB.get(env.RELAY_HUB.idFromName(name)).fetch(
          new Request('https://internal/mbx/admin-reset', { method: 'POST' })
        );
        if (r.ok) clearedShards += 1;
      }

      return json({
        ok: true,
        deletedHandles: dirResult.deletedHandles || 0,
        deletedBackups: dirResult.deletedBackups || 0,
        clearedShards,
        remainingActiveShards: Math.max(0, uniqueShards.length - batch.length),
        complete: uniqueShards.length <= batch.length,
      });
    }

    // 4. Replenish one-time PQ prekeys or rotate signed prekey
    if (request.method === 'POST' && path === '/v1/prekeys') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const mailboxId = String(body.mailboxId || '');
      if (!MAILBOX_REGEX.test(mailboxId)) return json({ error: 'invalid_mailbox' }, 400);
      return getMailboxStub(env, mailboxId).fetch(
        new Request('https://internal/mbx/prekeys', {
          method: 'POST',
          body: JSON.stringify(body),
        })
      );
    }

    // 5. Fetch local user's signed identity + device PQ prekey bundles (Private by default unless access key provided!)
    if (request.method === 'GET' && path.startsWith('/v1/bundle/')) {
      const lookup = decodeURIComponent(path.slice('/v1/bundle/'.length)).trim().toLowerCase();
      if (!lookup) return json({ error: 'missing_identifier' }, 400);
      const accessKey = (request.headers.get('x-mv-access-key') || '').trim();

      const dirHeaders = new Headers();
      if (accessKey) dirHeaders.set('x-mv-access-key', accessKey);

      const dirResp = await getDirectoryStub(env).fetch(
        new Request(
          `https://internal/dir/lookup?q=${encodeURIComponent(lookup)}&ip=${encodeURIComponent(ipHash)}`,
          { headers: dirHeaders }
        )
      );
      if (!dirResp.ok) return dirResp;
      const userRecord = await dirResp.json();

      const devices = [];
      for (const devRef of userRecord.mailboxes || []) {
        const mbxResp = await getMailboxStub(env, devRef.mailboxId).fetch(
          new Request(
            `https://internal/mbx/bundle?mailboxId=${encodeURIComponent(devRef.mailboxId)}&ip=${encodeURIComponent(ipHash)}&authed=${userRecord.accessKeyAuthorized ? '1' : '0'}`
          )
        );
        if (mbxResp.ok) {
          const bundle = await mbxResp.json();
          if (bundle && bundle.device) devices.push(bundle);
        }
      }

      return json({
        handle: userRecord.handle,
        userId: userRecord.userId,
        displayName: userRecord.displayName,
        userPublicKeys: userRecord.userPublicKeys,
        devices,
      });
    }

    // 6. Worker-to-Worker Federated Bundle Lookup Proxy (Client ONLY talks to its Home Worker!)
    if (request.method === 'GET' && path === '/v1/federation/bundle') {
      const targetRelayRaw = url.searchParams.get('relay') || '';
      const q = (url.searchParams.get('q') || '').trim().toLowerCase().replace(/^@/, '');
      if (!q) return json({ error: 'missing_identifier' }, 400);

      const targetOrigin = normalizeSafeFederatedOrigin(targetRelayRaw);
      if (!targetOrigin) return json({ error: 'invalid_federated_relay' }, 400);

      const accessKey = (request.headers.get('x-mv-access-key') || '').trim();
      const fwdHeaders = { accept: 'application/json' };
      if (accessKey) fwdHeaders['x-mv-access-key'] = accessKey;

      if (targetOrigin === selfOrigin) {
        const localHeaders = new Headers();
        if (accessKey) localHeaders.set('x-mv-access-key', accessKey);
        const dirResp = await getDirectoryStub(env).fetch(
          new Request(
            `https://internal/dir/lookup?q=${encodeURIComponent(q)}&ip=${encodeURIComponent(ipHash)}`,
            { headers: localHeaders }
          )
        );
        if (!dirResp.ok) return dirResp;
        const userRecord = await dirResp.json();
        const devices = [];
        for (const devRef of userRecord.mailboxes || []) {
          const mbxResp = await getMailboxStub(env, devRef.mailboxId).fetch(
            new Request(
              `https://internal/mbx/bundle?mailboxId=${encodeURIComponent(devRef.mailboxId)}&ip=${encodeURIComponent(ipHash)}&authed=${userRecord.accessKeyAuthorized ? '1' : '0'}`
            )
          );
          if (mbxResp.ok) {
            const bundle = await mbxResp.json();
            if (bundle && bundle.device) devices.push(bundle);
          }
        }
        return json({
          handle: userRecord.handle,
          userId: userRecord.userId,
          displayName: userRecord.displayName,
          userPublicKeys: userRecord.userPublicKeys,
          devices,
        });
      }

      try {
        const remoteResp = await fetch(`${targetOrigin}/v1/bundle/${encodeURIComponent(q)}`, {
          method: 'GET',
          headers: fwdHeaders,
        });
        const text = await remoteResp.text();
        return new Response(text, {
          status: remoteResp.status,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            ...CORS_HEADERS,
          },
        });
      } catch {
        return json({ error: 'remote_relay_unreachable' }, 502);
      }
    }

    // 7. Authenticated Home Worker Outbox Forwarder (Worker A -> Worker B with SQLite retry queue!)
    if (request.method === 'POST' && path === '/v1/outbox/forward') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }

      const senderMailboxId = String(body.senderMailboxId || '').toLowerCase();
      const targetMailboxId = String(body.targetMailboxId || '').toLowerCase();
      const targetRelayRaw = String(body.targetRelayUrl || '').trim();
      const deliveryToken = String(body.deliveryToken || '').trim().slice(0, 128);
      const envelopeId = String(body.envelopeId || crypto.randomUUID());
      const priority = body.priority === 'call' ? 'call' : 'normal';
      const payload = typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload || '');
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');

      if (
        !MAILBOX_REGEX.test(senderMailboxId) ||
        !MAILBOX_REGEX.test(targetMailboxId) ||
        !payload ||
        payload.length > MAX_ENVELOPE_BYTES
      ) {
        return json({ error: 'invalid_forward_request' }, 400);
      }
      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'timestamp_expired' }, 401);
      }

      // Verify sender belongs to this Home Worker via Ed25519 proof-of-possession
      const verifyResp = await getMailboxStub(env, senderMailboxId).fetch(
        new Request('https://internal/mbx/verify-auth', {
          method: 'POST',
          body: JSON.stringify({
            mailboxId: senderMailboxId,
            message: `meshvault-fwd-v2:${senderMailboxId}:${targetMailboxId}:${envelopeId}:${ts}`,
            sig,
          }),
        })
      );
      if (!verifyResp.ok) return json({ error: 'unauthorized' }, 401);

      const targetOrigin =
        targetRelayRaw === selfOrigin ? selfOrigin : normalizeSafeFederatedOrigin(targetRelayRaw);
      if (!targetOrigin) return json({ error: 'invalid_target_relay' }, 400);

      // Same Worker fast-path: deliver directly to local Mailbox Shard DO
      if (targetOrigin === selfOrigin) {
        const localHeaders = new Headers({ 'content-type': 'application/json' });
        if (deliveryToken) localHeaders.set('x-mv-access-key', deliveryToken);
        return getMailboxStub(env, targetMailboxId).fetch(
          new Request(
            `https://internal/mbx/deliver?mailboxId=${targetMailboxId}&ip=${encodeURIComponent(ipHash)}`,
            {
              method: 'POST',
              headers: localHeaders,
              body: JSON.stringify({ envelopeId, priority, payload }),
            }
          )
        );
      }

      // Cross-Worker Server-to-Server Forwarding (Worker A -> Worker B)
      try {
        const fwdHeaders = { 'content-type': 'application/json' };
        if (deliveryToken) fwdHeaders['x-mv-access-key'] = deliveryToken;

        const remoteResp = await fetch(
          `${targetOrigin}/v1/inbox/${encodeURIComponent(targetMailboxId)}/deliver`,
          {
            method: 'POST',
            headers: fwdHeaders,
            body: JSON.stringify({ envelopeId, priority, payload }),
          }
        );

        if (remoteResp.ok) {
          const data = await remoteResp.json().catch(() => ({ ok: true, id: envelopeId }));
          return json({ ...data, forwarded: true }, 202);
        }
        if (remoteResp.status === 403) {
          return json({ error: 'delivery_unauthorized' }, 403);
        }
        if (remoteResp.status === 404) {
          return json({ error: 'mailbox_not_found' }, 404);
        }
        if (remoteResp.status === 429) {
          return json({ error: 'rate_limited' }, 429);
        }
      } catch {
        // Remote Worker B momentarily unreachable — fall through to durable server-side retry queue
      }

      // If remote Worker B is temporarily unreachable for a normal message, queue on Worker A for automatic retries!
      if (priority !== 'call') {
        await getMailboxStub(env, senderMailboxId).fetch(
          new Request('https://internal/mbx/queue-fed-outbox', {
            method: 'POST',
            body: JSON.stringify({
              envelopeId,
              targetOrigin,
              targetMailboxId,
              deliveryToken,
              priority,
              payload,
            }),
          })
        );
        return json({ ok: true, id: envelopeId, queuedForFederation: true }, 202);
      }

      return json({ error: 'remote_relay_unreachable' }, 502);
    }

    // 8. Inbound Federated Blind Inbox Delivery (Protected by Per-Mailbox Delivery Token + Rate Limiting!)
    const deliverMatch = path.match(/^\/v1\/inbox\/([a-f0-9]{16,64})\/deliver$/i);
    if (request.method === 'POST' && deliverMatch) {
      const mailboxId = deliverMatch[1].toLowerCase();
      const rawText = await request.text();
      if (rawText.length > MAX_ENVELOPE_BYTES) {
        return json({ error: 'envelope_too_large' }, 413);
      }
      const deliverHeaders = new Headers({ 'content-type': 'application/json' });
      const accessKey = (request.headers.get('x-mv-access-key') || '').trim();
      if (accessKey) deliverHeaders.set('x-mv-access-key', accessKey);

      return getMailboxStub(env, mailboxId).fetch(
        new Request(
          `https://internal/mbx/deliver?mailboxId=${mailboxId}&ip=${encodeURIComponent(ipHash)}`,
          {
            method: 'POST',
            headers: deliverHeaders,
            body: rawText,
          }
        )
      );
    }

    // 9. Authenticated HTTP Inbox Poll & ACK
    const pollMatch = path.match(/^\/v1\/inbox\/([a-f0-9]{16,64})\/(poll|ack)$/i);
    if (pollMatch) {
      const mailboxId = pollMatch[1].toLowerCase();
      const action = pollMatch[2];
      const headers = new Headers();
      for (const h of ['x-mv-ts', 'x-mv-sig', 'content-type']) {
        const v = request.headers.get(h);
        if (v) headers.set(h, v);
      }
      return getMailboxStub(env, mailboxId).fetch(
        new Request(`https://internal/mbx/${action}?mailboxId=${mailboxId}`, {
          method: request.method,
          headers,
          body: request.method === 'POST' ? await request.text() : undefined,
        })
      );
    }

    // 10. Authenticated Web Push Subscription management
    if (request.method === 'POST' && (path === '/v1/push/subscribe' || path === '/v1/push/unsubscribe')) {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const mailboxId = String(body.mailboxId || '').toLowerCase();
      if (!MAILBOX_REGEX.test(mailboxId)) return json({ error: 'invalid_mailbox' }, 400);
      const op = path.endsWith('unsubscribe') ? 'push-unsub' : 'push-sub';
      return getMailboxStub(env, mailboxId).fetch(
        new Request(`https://internal/mbx/${op}`, {
          method: 'POST',
          body: JSON.stringify(body),
        })
      );
    }

    // 11. Encrypted Contact Vault Backup (Seed-Phrase Recovery Store)
    if (path === '/v1/vault/backup' && request.method === 'POST') {
      const text = await request.text();
      if (text.length > MAX_VAULT_BYTES) return json({ error: 'vault_too_large' }, 413);
      return getDirectoryStub(env).fetch(
        new Request('https://internal/dir/vault-put', { method: 'POST', body: text })
      );
    }
    const vaultGetMatch = path.match(/^\/v1\/vault\/backup\/([a-f0-9]{16,64})$/i);
    if (vaultGetMatch && request.method === 'GET') {
      const userId = vaultGetMatch[1].toLowerCase();
      const ts = request.headers.get('x-mv-ts') || url.searchParams.get('ts') || '';
      const sig = request.headers.get('x-mv-sig') || url.searchParams.get('sig') || '';
      return getDirectoryStub(env).fetch(
        new Request(
          `https://internal/dir/vault-get?userId=${userId}&ts=${encodeURIComponent(ts)}&sig=${encodeURIComponent(sig)}`
        )
      );
    }

    // 12. Authenticated Ephemeral Calls-Only TURN-over-TLS Credentials (with host-configurable monthly hard cap)
    if (request.method === 'POST' && path === '/v1/turn-credentials') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const mailboxId = String(body.mailboxId || '').toLowerCase();
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');
      const purpose = String(body.purpose || 'call').toLowerCase();
      if (!MAILBOX_REGEX.test(mailboxId) || Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }
      const verifyResp = await getMailboxStub(env, mailboxId).fetch(
        new Request('https://internal/mbx/verify-auth', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            mailboxId,
            message: `meshvault-turn-v2:${mailboxId}:${ts}`,
            sig,
          }),
        })
      );
      if (!verifyResp.ok) return json({ error: 'invalid_signature' }, 401);
      const { userId } = await verifyResp.json();

      // Strict calls-only enforcement: never issue TURN for file transfers or background traffic
      if (purpose !== 'call') {
        return json({
          turnConfigured: false,
          turnBlockedReason: 'calls_only',
          provider: 'stun-only',
          ttl: TURN_CREDENTIAL_TTL_SEC,
          iceServers: DEFAULT_STUN_SERVERS,
        });
      }

      const providerReady = hasTurnProviderConfigured(env);
      const capGb = parseTurnCapGb(env);
      if (!providerReady || capGb === 0) {
        return json({
          turnConfigured: false,
          turnBlockedReason: providerReady ? 'disabled_by_host' : 'not_configured',
          monthlyCapGb: providerReady ? 0 : null,
          monthlyUsedGb: 0,
          provider: 'stun-only',
          ttl: TURN_CREDENTIAL_TTL_SEC,
          iceServers: DEFAULT_STUN_SERVERS,
        });
      }

      const gateResp = await getDirectoryStub(env).fetch(
        new Request('https://internal/dir/turn-authorize', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: userId || mailboxId }),
        })
      );
      const gate = await gateResp.json();
      if (!gate.allowed) {
        return json({
          turnConfigured: false,
          turnBlockedReason: gate.reason || 'monthly_cap_reached',
          monthlyCapGb: gate.capGb ?? capGb,
          monthlyUsedGb: gate.usedGb ?? 0,
          provider: 'stun-only',
          ttl: TURN_CREDENTIAL_TTL_SEC,
          iceServers: DEFAULT_STUN_SERVERS,
        });
      }

      const creds = await mintTurnCredentials(env, userId || mailboxId);
      return json({
        ...creds,
        monthlyCapGb: gate.capGb ?? capGb,
        monthlyUsedGb: gate.usedGb ?? 0,
      });
    }

    // 12b. Authenticated call-end TURN relayed byte reporting (feeds SQLite monthly cap)
    if (request.method === 'POST' && path === '/v1/turn-usage') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const mailboxId = String(body.mailboxId || '').toLowerCase();
      const bytes = Math.max(
        0,
        Math.min(TURN_MAX_REPORT_BYTES, Math.floor(Number(body.bytes || 0)))
      );
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');
      if (!MAILBOX_REGEX.test(mailboxId) || Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }
      const verifyResp = await getMailboxStub(env, mailboxId).fetch(
        new Request('https://internal/mbx/verify-auth', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            mailboxId,
            message: `meshvault-turn-usage-v2:${mailboxId}:${bytes}:${ts}`,
            sig,
          }),
        })
      );
      if (!verifyResp.ok) return json({ error: 'invalid_signature' }, 401);
      if (bytes === 0) return json({ ok: true });

      return getDirectoryStub(env).fetch(
        new Request('https://internal/dir/turn-report', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ bytes }),
        })
      );
    }

    // 13. Authenticated Hibernating Home Relay WebSocket
    if (path === '/v1/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      if (!MAILBOX_REGEX.test(mailboxId)) return json({ error: 'invalid_mailbox' }, 400);
      return getMailboxStub(env, mailboxId).fetch(request);
    }

    return json({ error: 'not_found' }, 404);
  },
};

/* -------------------------------------------------------------------------- */
/*  SQLite Durable Object: RelayHub (Directory + Mailbox Shards + Fed Outbox) */
/* -------------------------------------------------------------------------- */

export class RelayHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.cachedVapid = null;
    this.initSchema();
  }

  initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS worker_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS handles (
        handle TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        user_pub_keys TEXT NOT NULL,
        mailboxes_json TEXT NOT NULL,
        discoverable INTEGER NOT NULL DEFAULT 0,
        access_key_hash TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_handles_userid ON handles(user_id);

      CREATE TABLE IF NOT EXISTS vault_backups (
        user_id TEXT PRIMARY KEY,
        root_ed_pub TEXT NOT NULL,
        blob_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS devices (
        mailbox_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        handle TEXT NOT NULL,
        ed25519_pub TEXT NOT NULL,
        device_json TEXT NOT NULL,
        signed_prekey_json TEXT NOT NULL,
        discoverable INTEGER NOT NULL DEFAULT 0,
        access_key_hash TEXT NOT NULL DEFAULT '',
        last_push_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS one_time_prekeys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mailbox_id TEXT NOT NULL,
        key_id TEXT NOT NULL,
        prekey_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(mailbox_id, key_id)
      );
      CREATE INDEX IF NOT EXISTS idx_otpk_mbx ON one_time_prekeys(mailbox_id, id);

      CREATE TABLE IF NOT EXISTS envelopes (
        id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL,
        priority TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_env_mbx ON envelopes(mailbox_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_env_exp ON envelopes(expires_at);

      CREATE TABLE IF NOT EXISTS push_subs (
        mailbox_id TEXT PRIMARY KEY,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS federation_outbox (
        id TEXT PRIMARY KEY,
        target_origin TEXT NOT NULL,
        target_mailbox_id TEXT NOT NULL,
        delivery_token TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL,
        payload TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        next_retry_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_fed_retry ON federation_outbox(next_retry_at);

      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_rl_reset ON rate_limits(reset_at);

      CREATE TABLE IF NOT EXISTS turn_usage (
        month TEXT PRIMARY KEY,
        reported_bytes INTEGER NOT NULL DEFAULT 0,
        floor_bytes INTEGER NOT NULL DEFAULT 0,
        mints INTEGER NOT NULL DEFAULT 0,
        cf_exact_bytes INTEGER NOT NULL DEFAULT 0,
        cf_checked_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
    `);

    // Live-migration-safe column additions for existing v2.0 / v2.1 Workers
    const migrations = [
      "ALTER TABLE handles ADD COLUMN discoverable INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE handles ADD COLUMN access_key_hash TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE devices ADD COLUMN discoverable INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE devices ADD COLUMN access_key_hash TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE devices ADD COLUMN last_push_at INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE federation_outbox ADD COLUMN delivery_token TEXT NOT NULL DEFAULT ''",
    ];
    for (const stmt of migrations) {
      try {
        this.sql.exec(stmt);
      } catch {
        // Column already exists
      }
    }
  }

  checkRateLimit(bucket, limit, windowMs) {
    const now = Date.now();
    const row = this.sql
      .exec('SELECT count, reset_at FROM rate_limits WHERE bucket = ?', bucket)
      .toArray()[0];

    if (!row || Number(row.reset_at) <= now) {
      this.sql.exec(
        'INSERT OR REPLACE INTO rate_limits (bucket, count, reset_at) VALUES (?, 1, ?)',
        bucket,
        now + windowMs
      );
      return true;
    }
    if (Number(row.count) >= limit) {
      return false;
    }
    this.sql.exec('UPDATE rate_limits SET count = count + 1 WHERE bucket = ?', bucket);
    return true;
  }

  async ensureAutoVapid() {
    const row = this.sql
      .exec("SELECT value FROM worker_config WHERE key = 'vapid_keys'")
      .toArray()[0];
    if (row) {
      return JSON.parse(row.value);
    }
    const generated = await generateAutoVapidKeys();
    this.sql.exec(
      "INSERT OR REPLACE INTO worker_config (key, value) VALUES ('vapid_keys', ?)",
      JSON.stringify(generated)
    );
    return generated;
  }

  async getVapidForPush() {
    if (this.cachedVapid) return this.cachedVapid;
    const vapid = await fetchWorkerVapidConfig(this.env);
    if (vapid) this.cachedVapid = vapid;
    return vapid;
  }

  async scheduleAlarm(delayMs = 15 * 60 * 1000) {
    const target = Date.now() + delayMs;
    const current = await this.ctx.storage.getAlarm();
    if (!current || current > target) {
      await this.ctx.storage.setAlarm(target);
    }
  }

  async alarm() {
    const now = Date.now();
    // 1. Clean up expired blind dropbox envelopes & rate-limit windows
    this.sql.exec('DELETE FROM envelopes WHERE expires_at <= ?', now);
    this.sql.exec('DELETE FROM federation_outbox WHERE expires_at <= ?', now);
    this.sql.exec('DELETE FROM rate_limits WHERE reset_at <= ?', now);

    // 2. Retry server-to-server Worker-to-Worker queued envelopes
    const due = this.sql
      .exec(
        'SELECT * FROM federation_outbox WHERE next_retry_at <= ? ORDER BY next_retry_at ASC LIMIT 25',
        now
      )
      .toArray();

    for (const item of due) {
      try {
        const headers = { 'content-type': 'application/json' };
        if (item.delivery_token) headers['x-mv-access-key'] = item.delivery_token;
        const resp = await fetch(
          `${item.target_origin}/v1/inbox/${encodeURIComponent(item.target_mailbox_id)}/deliver`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              envelopeId: item.id,
              priority: item.priority,
              payload: item.payload,
            }),
          }
        );
        if (resp.ok || resp.status === 404 || resp.status === 403) {
          this.sql.exec('DELETE FROM federation_outbox WHERE id = ?', item.id);
          continue;
        }
      } catch {
        // Still unreachable; back off
      }
      const nextAttempts = Number(item.attempts) + 1;
      const backoff = Math.min(30 * 60 * 1000, 15_000 * Math.pow(2, Math.min(nextAttempts, 8)));
      this.sql.exec(
        'UPDATE federation_outbox SET attempts = ?, next_retry_at = ? WHERE id = ?',
        nextAttempts,
        now + backoff,
        item.id
      );
    }

    const remaining = this.sql
      .exec('SELECT MIN(next_retry_at) as m FROM federation_outbox')
      .toArray()[0];
    if (remaining?.m) {
      await this.scheduleAlarm(Math.max(5000, Number(remaining.m) - Date.now()));
    }
  }

  getDeviceRow(mailboxId) {
    return this.sql.exec('SELECT * FROM devices WHERE mailbox_id = ?', mailboxId).toArray()[0] || null;
  }

  async verifyMailboxAuth(mailboxId, message, sig) {
    const row = this.getDeviceRow(mailboxId);
    if (!row) return null;
    const valid = await verifyEd25519(message, sig, row.ed25519_pub);
    return valid ? row : null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    // --- Auto-VAPID Directory Endpoints ---
    if (path === '/dir/vapid-pub') {
      const vapid = await this.ensureAutoVapid();
      return json({ publicKey: vapid.publicKey });
    }
    if (path === '/dir/vapid-full') {
      const vapid = await this.ensureAutoVapid();
      return json(vapid);
    }

    // --- WebSocket Hibernation Handler ---
    if (path === '/v1/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      const ts = Number(url.searchParams.get('ts') || 0);
      const sig = url.searchParams.get('sig') || '';

      if (!MAILBOX_REGEX.test(mailboxId) || Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }

      const deviceRow = await this.verifyMailboxAuth(
        mailboxId,
        `meshvault-ws-v2:${mailboxId}:${ts}`,
        sig
      );
      if (!deviceRow) return json({ error: 'invalid_device_signature' }, 401);

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      this.ctx.acceptWebSocket(server, [mailboxId]);
      server.serializeAttachment({ mailboxId, userId: deviceRow.user_id });

      const now = Date.now();
      const pending = this.sql
        .exec(
          'SELECT id, priority, payload, created_at FROM envelopes WHERE mailbox_id = ? AND expires_at > ? ORDER BY created_at ASC LIMIT 200',
          mailboxId,
          now
        )
        .toArray();

      try {
        server.send(
          JSON.stringify({
            op: 'welcome',
            mailboxId,
            pendingCount: pending.length,
            ts: now,
          })
        );
        for (const row of pending) {
          server.send(
            JSON.stringify({
              op: 'envelope',
              id: row.id,
              priority: row.priority,
              createdAt: row.created_at,
              payload: row.payload,
            })
          );
        }
      } catch {
        // Socket closed immediately
      }

      if (typeof globalThis.__mvCreateWsUpgradeResponse === 'function') {
        return globalThis.__mvCreateWsUpgradeResponse(client);
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    // --- Directory Routes ---
    if (path === '/dir/turn-status' || path === '/dir/turn-authorize') {
      const month = getCurrentMonthKey();
      const now = Date.now();
      const capGb = parseTurnCapGb(this.env);
      const row =
        this.sql
          .exec('SELECT * FROM turn_usage WHERE month = ?', month)
          .toArray()[0] || {
          month,
          reported_bytes: 0,
          floor_bytes: 0,
          mints: 0,
          cf_exact_bytes: 0,
          cf_checked_at: 0,
        };

      let cfExactBytes = Number(row.cf_exact_bytes || 0);
      let cfCheckedAt = Number(row.cf_checked_at || 0);
      if (
        this.env.CF_ACCOUNT_ID &&
        this.env.CF_ANALYTICS_API_TOKEN &&
        now - cfCheckedAt > 10 * 60_000
      ) {
        const fetched = await fetchCloudflareTurnExactBytes(this.env, month);
        if (fetched !== null) {
          cfExactBytes = fetched;
          cfCheckedAt = now;
          this.sql.exec(
            `INSERT INTO turn_usage (month, reported_bytes, floor_bytes, mints, cf_exact_bytes, cf_checked_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(month) DO UPDATE SET cf_exact_bytes = excluded.cf_exact_bytes, cf_checked_at = excluded.cf_checked_at, updated_at = excluded.updated_at`,
            month,
            Number(row.reported_bytes || 0),
            Number(row.floor_bytes || 0),
            Number(row.mints || 0),
            cfExactBytes,
            cfCheckedAt,
            now
          );
        }
      }

      const usedBytes = Math.max(
        Number(row.reported_bytes || 0),
        Number(row.floor_bytes || 0),
        cfExactBytes
      );
      const usedGb = Math.round((usedBytes / BYTES_PER_GB) * 100) / 100;
      const capReached =
        capGb === 0 || (capGb !== null && usedBytes >= capGb * BYTES_PER_GB);

      if (path === '/dir/turn-status') {
        return json({ month, usedGb, capGb, capReached });
      }

      const body = await request.json().catch(() => ({}));
      const uid = String(body.userId || 'anon');
      if (capGb === 0) {
        return json({ allowed: false, reason: 'disabled_by_host', usedGb, capGb });
      }
      if (capReached) {
        return json({ allowed: false, reason: 'monthly_cap_reached', usedGb, capGb });
      }
      // Per-user rate limit: max 20 TURN call mints per hour
      if (!this.checkRateLimit(`turn:${uid}`, 20, 60 * 60_000)) {
        return json({ allowed: false, reason: 'rate_limited', usedGb, capGb });
      }

      this.sql.exec(
        `INSERT INTO turn_usage (month, reported_bytes, floor_bytes, mints, cf_exact_bytes, cf_checked_at, updated_at)
         VALUES (?, 0, ?, 1, ?, ?, ?)
         ON CONFLICT(month) DO UPDATE SET
           floor_bytes = turn_usage.floor_bytes + ?,
           mints = turn_usage.mints + 1,
           updated_at = excluded.updated_at`,
        month,
        TURN_FLOOR_BYTES_PER_MINT,
        cfExactBytes,
        cfCheckedAt,
        now,
        TURN_FLOOR_BYTES_PER_MINT
      );

      return json({ allowed: true, usedGb, capGb });
    }

    if (path === '/dir/turn-report') {
      const body = await request.json().catch(() => ({}));
      const bytes = Math.max(0, Math.min(TURN_MAX_REPORT_BYTES, Math.floor(Number(body.bytes || 0))));
      const month = getCurrentMonthKey();
      const now = Date.now();
      this.sql.exec(
        `INSERT INTO turn_usage (month, reported_bytes, floor_bytes, mints, cf_exact_bytes, cf_checked_at, updated_at)
         VALUES (?, ?, 0, 0, 0, 0, ?)
         ON CONFLICT(month) DO UPDATE SET
           reported_bytes = turn_usage.reported_bytes + ?,
           updated_at = excluded.updated_at`,
        month,
        bytes,
        now,
        bytes
      );
      return json({ ok: true });
    }

    if (path === '/dir/check') {
      const ip = url.searchParams.get('ip') || 'unknown';
      if (!this.checkRateLimit(`chk:${ip}`, 20, 60_000)) {
        return json({ error: 'rate_limited' }, 429);
      }
      const handle = (url.searchParams.get('handle') || '').toLowerCase();
      const existing = this.sql
        .exec('SELECT user_id FROM handles WHERE handle = ?', handle)
        .toArray();
      return json({ available: existing.length === 0, handle });
    }

    if (path === '/dir/register') {
      const ip = url.searchParams.get('ip') || 'unknown';
      if (!this.checkRateLimit(`reg:${ip}`, 10, 10 * 60_000)) {
        return json({ error: 'rate_limited' }, 429);
      }
      const data = await request.json();
      const now = Date.now();
      const discoverable = data.discoverable === 1 ? 1 : 0;
      const accessKeyHash = String(data.accessKeyHash || '');
      const existing = this.sql
        .exec('SELECT * FROM handles WHERE handle = ?', data.handle)
        .toArray()[0];

      if (existing) {
        const existingKeys = JSON.parse(existing.user_pub_keys);
        if (existingKeys.ed25519PublicKey !== data.userPublicKeys.ed25519PublicKey) {
          return json({ error: 'handle_taken' }, 409);
        }
        const mailboxes = JSON.parse(existing.mailboxes_json);
        const filtered = mailboxes.filter((m) => m.mailboxId !== data.mailboxId);
        filtered.unshift({
          mailboxId: data.mailboxId,
          deviceId: data.deviceId,
          label: data.deviceLabel || undefined,
          platform: data.devicePlatform || undefined,
          updatedAt: now,
        });
        const nextHash = accessKeyHash || existing.access_key_hash || '';
        this.sql.exec(
          'UPDATE handles SET display_name = ?, mailboxes_json = ?, access_key_hash = ?, updated_at = ? WHERE handle = ?',
          data.displayName,
          JSON.stringify(filtered.slice(0, 8)),
          nextHash,
          now,
          data.handle
        );
        return json({ ok: true });
      }

      this.sql.exec(
        'INSERT INTO handles (handle, user_id, display_name, user_pub_keys, mailboxes_json, discoverable, access_key_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        data.handle,
        data.userId,
        data.displayName,
        JSON.stringify(data.userPublicKeys),
        JSON.stringify([
          {
            mailboxId: data.mailboxId,
            deviceId: data.deviceId,
            label: data.deviceLabel || undefined,
            platform: data.devicePlatform || undefined,
            updatedAt: now,
          },
        ]),
        discoverable,
        accessKeyHash,
        now
      );
      return json({ ok: true });
    }

    if (path === '/dir/privacy') {
      const body = await request.json();
      const userId = String(body.userId || '').toLowerCase();
      const discoverable = body.discoverable === 1 ? 1 : 0;
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');

      const row = this.sql
        .exec('SELECT * FROM handles WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1', userId)
        .toArray()[0];
      if (!row) return json({ error: 'user_not_found' }, 404);

      const userPubKeys = JSON.parse(row.user_pub_keys);
      const valid = await verifyEd25519(
        `meshvault-privacy-v2:${userId}:${discoverable}:${ts}`,
        sig,
        userPubKeys.ed25519PublicKey
      );
      if (!valid) return json({ error: 'invalid_signature' }, 401);

      const nextHash = body.accessKeyHash || row.access_key_hash || '';
      this.sql.exec(
        'UPDATE handles SET discoverable = ?, access_key_hash = ?, updated_at = ? WHERE user_id = ?',
        discoverable,
        nextHash,
        Date.now(),
        userId
      );

      return json({
        ok: true,
        discoverable: Boolean(discoverable),
        accessKeyHash: nextHash,
        mailboxes: JSON.parse(row.mailboxes_json || '[]'),
      });
    }

    if (path === '/dir/delete-account') {
      const body = await request.json();
      const userId = String(body.userId || '').toLowerCase();
      const handle = String(body.handle || '').toLowerCase();
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');

      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'timestamp_expired' }, 401);
      }

      const row = this.sql
        .exec('SELECT * FROM handles WHERE user_id = ? AND handle = ?', userId, handle)
        .toArray()[0];

      if (!row) {
        // Fallback: if handle was already released, still allow removing a leftover backup if signed by root key
        const backupRow = this.sql
          .exec('SELECT root_ed_pub FROM vault_backups WHERE user_id = ?', userId)
          .toArray()[0];
        if (backupRow?.root_ed_pub) {
          const validBackupSig = await verifyEd25519(
            `meshvault-delete-account-v2:${userId}:${handle}:${ts}`,
            sig,
            backupRow.root_ed_pub
          );
          if (!validBackupSig) return json({ error: 'invalid_signature' }, 401);
          this.sql.exec('DELETE FROM vault_backups WHERE user_id = ?', userId);
          return json({ ok: true, handle, alreadyReleased: true, mailboxes: [] });
        }
        return json({ error: 'account_not_found' }, 404);
      }

      const userPubKeys = JSON.parse(row.user_pub_keys);
      const valid = await verifyEd25519(
        `meshvault-delete-account-v2:${userId}:${handle}:${ts}`,
        sig,
        userPubKeys.ed25519PublicKey
      );
      if (!valid) return json({ error: 'invalid_signature' }, 401);

      // Collect every linked device mailbox registered under this userId
      const allUserRows = this.sql
        .exec('SELECT mailboxes_json FROM handles WHERE user_id = ?', userId)
        .toArray();
      const seenMailboxes = new Set();
      const mailboxes = [];
      for (const r of allUserRows) {
        try {
          const list = JSON.parse(r.mailboxes_json || '[]');
          for (const item of list) {
            const mbx = String(item?.mailboxId || '').toLowerCase();
            if (mbx && !seenMailboxes.has(mbx)) {
              seenMailboxes.add(mbx);
              mailboxes.push({ ...item, mailboxId: mbx });
            }
          }
        } catch {
          // Ignore malformed JSON
        }
      }

      this.sql.exec('DELETE FROM handles WHERE user_id = ?', userId);
      this.sql.exec('DELETE FROM vault_backups WHERE user_id = ?', userId);

      return json({
        ok: true,
        handle,
        alreadyReleased: false,
        mailboxes,
      });
    }

    if (path === '/dir/list-devices') {
      const body = await request.json();
      const userId = String(body.userId || '').toLowerCase();
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');
      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'timestamp_expired' }, 401);
      }
      const row = this.sql
        .exec('SELECT * FROM handles WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1', userId)
        .toArray()[0];
      if (!row) return json({ error: 'user_not_found' }, 404);

      const userPubKeys = JSON.parse(row.user_pub_keys);
      const valid = await verifyEd25519(
        `meshvault-list-devices-v2:${userId}:${ts}`,
        sig,
        userPubKeys.ed25519PublicKey
      );
      if (!valid) return json({ error: 'invalid_signature' }, 401);

      const devices = JSON.parse(row.mailboxes_json || '[]');
      return json({ ok: true, devices });
    }

    if (path === '/dir/revoke-device') {
      const body = await request.json();
      const userId = String(body.userId || '').toLowerCase();
      const targetMailboxId = String(body.targetMailboxId || '').toLowerCase();
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');
      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'timestamp_expired' }, 401);
      }
      const row = this.sql
        .exec('SELECT * FROM handles WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1', userId)
        .toArray()[0];
      if (!row) return json({ error: 'user_not_found' }, 404);

      const userPubKeys = JSON.parse(row.user_pub_keys);
      const valid = await verifyEd25519(
        `meshvault-revoke-device-v2:${userId}:${targetMailboxId}:${ts}`,
        sig,
        userPubKeys.ed25519PublicKey
      );
      if (!valid) return json({ error: 'invalid_signature' }, 401);

      const current = JSON.parse(row.mailboxes_json || '[]');
      const remaining = current.filter(
        (m) => String(m?.mailboxId || '').toLowerCase() !== targetMailboxId
      );
      this.sql.exec(
        'UPDATE handles SET mailboxes_json = ?, updated_at = ? WHERE user_id = ?',
        JSON.stringify(remaining),
        Date.now(),
        userId
      );
      return json({ ok: true, devices: remaining });
    }

    if (path === '/dir/admin-reset') {
      const body = await request.json().catch(() => ({}));
      const handleRows = this.sql.exec('SELECT mailboxes_json FROM handles').toArray();
      const backupCountRow = this.sql.exec('SELECT COUNT(*) as c FROM vault_backups').toArray()[0];
      const mailboxIds = [];
      for (const r of handleRows) {
        try {
          const list = JSON.parse(r.mailboxes_json || '[]');
          for (const item of list) {
            if (item?.mailboxId) mailboxIds.push(String(item.mailboxId).toLowerCase());
          }
        } catch {
          // Ignore malformed row
        }
      }

      this.sql.exec('DELETE FROM handles');
      this.sql.exec('DELETE FROM vault_backups');
      this.sql.exec('DELETE FROM rate_limits');
      if (body.resetVapid === true) {
        this.sql.exec('DELETE FROM worker_config');
        this.cachedVapid = null;
      }

      return json({
        ok: true,
        deletedHandles: handleRows.length,
        deletedBackups: Number(backupCountRow?.c || 0),
        mailboxIds,
      });
    }

    if (path === '/dir/lookup') {
      const ip = url.searchParams.get('ip') || 'unknown';
      if (!this.checkRateLimit(`lkp:${ip}`, 20, 60_000)) {
        return json({ error: 'rate_limited' }, 429);
      }

      const q = (url.searchParams.get('q') || '').toLowerCase().replace(/^@/, '');
      let row = this.sql.exec('SELECT * FROM handles WHERE handle = ?', q).toArray()[0];
      if (!row) {
        row = this.sql
          .exec('SELECT * FROM handles WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1', q)
          .toArray()[0];
      }
      if (!row) return json({ error: 'user_not_found' }, 404);

      // Private-by-default check: if discoverable === 0, require valid cryptographic access key!
      const providedKey = (request.headers.get('x-mv-access-key') || '').trim();
      let accessKeyAuthorized = false;
      if (providedKey && row.access_key_hash) {
        const providedHash = await sha256Hex(providedKey);
        accessKeyAuthorized = timingSafeEqualStr(providedHash, row.access_key_hash);
      }

      if (Number(row.discoverable) === 0 && !accessKeyAuthorized) {
        // Return identical 404 so attackers cannot enumerate whether a private handle exists
        return json({ error: 'user_not_found' }, 404);
      }

      return json({
        handle: row.handle,
        userId: row.user_id,
        displayName: row.display_name,
        userPublicKeys: JSON.parse(row.user_pub_keys),
        mailboxes: JSON.parse(row.mailboxes_json),
        accessKeyAuthorized,
      });
    }

    if (path === '/dir/vault-put') {
      const body = await request.json();
      const userId = String(body.userId || '').toLowerCase();
      const ts = Number(body.ts || 0);
      const sig = String(body.sig || '');
      const rootEdPub = String(body.rootEd25519PublicKey || '');
      if (!USER_ID_REGEX.test(userId) || Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }
      const existing = this.sql
        .exec('SELECT root_ed_pub FROM vault_backups WHERE user_id = ?', userId)
        .toArray()[0];
      const expectedPub = existing ? existing.root_ed_pub : rootEdPub;
      const valid = await verifyEd25519(
        `meshvault-vault-put-v2:${userId}:${ts}`,
        sig,
        expectedPub
      );
      if (!valid) return json({ error: 'invalid_signature' }, 401);

      this.sql.exec(
        `INSERT INTO vault_backups (user_id, root_ed_pub, blob_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET blob_json = excluded.blob_json, updated_at = excluded.updated_at`,
        userId,
        expectedPub,
        JSON.stringify(body.encryptedBlob),
        Date.now()
      );
      return json({ ok: true, updatedAt: Date.now() });
    }

    if (path === '/dir/vault-get') {
      const userId = (url.searchParams.get('userId') || '').toLowerCase();
      const ts = Number(url.searchParams.get('ts') || 0);
      const sig = url.searchParams.get('sig') || '';
      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'timestamp_expired' }, 401);
      }
      const row = this.sql
        .exec('SELECT * FROM vault_backups WHERE user_id = ?', userId)
        .toArray()[0];
      if (!row) return json({ error: 'backup_not_found' }, 404);
      const valid = await verifyEd25519(
        `meshvault-vault-get-v2:${userId}:${ts}`,
        sig,
        row.root_ed_pub
      );
      if (!valid) return json({ error: 'invalid_signature' }, 401);
      return json({
        userId,
        encryptedBlob: JSON.parse(row.blob_json),
        updatedAt: row.updated_at,
      });
    }

    // --- Mailbox Shard Routes ---
    if (path === '/mbx/register-device') {
      const data = await request.json();
      const now = Date.now();
      const edPub = data.device?.ed25519PublicKey;
      if (!edPub) return json({ error: 'missing_device_key' }, 400);
      const discoverable = data.discoverable === 1 ? 1 : 0;
      const accessKeyHash = String(data.accessKeyHash || '');

      this.sql.exec(
        `INSERT INTO devices (mailbox_id, user_id, handle, ed25519_pub, device_json, signed_prekey_json, discoverable, access_key_hash, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(mailbox_id) DO UPDATE SET
           handle = excluded.handle,
           ed25519_pub = excluded.ed25519_pub,
           device_json = excluded.device_json,
           signed_prekey_json = excluded.signed_prekey_json,
           discoverable = excluded.discoverable,
           access_key_hash = CASE WHEN excluded.access_key_hash != '' THEN excluded.access_key_hash ELSE devices.access_key_hash END,
           updated_at = excluded.updated_at`,
        data.mailboxId,
        data.userId,
        data.handle,
        edPub,
        JSON.stringify(data.device),
        JSON.stringify(data.signedPrekey),
        discoverable,
        accessKeyHash,
        now
      );

      for (const pk of data.oneTimePrekeys || []) {
        if (pk && pk.keyId) {
          this.sql.exec(
            'INSERT OR IGNORE INTO one_time_prekeys (mailbox_id, key_id, prekey_json, created_at) VALUES (?, ?, ?, ?)',
            data.mailboxId,
            String(pk.keyId),
            JSON.stringify(pk),
            now
          );
        }
      }
      return json({ ok: true });
    }

    if (path === '/mbx/privacy') {
      const data = await request.json();
      const mailboxId = String(data.mailboxId || '').toLowerCase();
      const discoverable = data.discoverable === 1 ? 1 : 0;
      const accessKeyHash = String(data.accessKeyHash || '');
      this.sql.exec(
        `UPDATE devices
         SET discoverable = ?,
             access_key_hash = CASE WHEN ? != '' THEN ? ELSE access_key_hash END,
             updated_at = ?
         WHERE mailbox_id = ?`,
        discoverable,
        accessKeyHash,
        accessKeyHash,
        Date.now(),
        mailboxId
      );
      return json({ ok: true });
    }

    if (path === '/mbx/prekeys') {
      const body = await request.json();
      const { mailboxId, ts, sig, signedPrekey, oneTimePrekeys } = body;
      if (Math.abs(Date.now() - Number(ts || 0)) > AUTH_WINDOW_MS) {
        return json({ error: 'timestamp_expired' }, 401);
      }
      const dev = await this.verifyMailboxAuth(
        mailboxId,
        `meshvault-prekeys-v2:${mailboxId}:${ts}`,
        sig
      );
      if (!dev) return json({ error: 'unauthorized' }, 401);

      const now = Date.now();
      if (signedPrekey) {
        this.sql.exec(
          'UPDATE devices SET signed_prekey_json = ?, updated_at = ? WHERE mailbox_id = ?',
          JSON.stringify(signedPrekey),
          now,
          mailboxId
        );
      }
      if (Array.isArray(oneTimePrekeys)) {
        for (const pk of oneTimePrekeys.slice(0, 100)) {
          if (pk && pk.keyId) {
            this.sql.exec(
              'INSERT OR IGNORE INTO one_time_prekeys (mailbox_id, key_id, prekey_json, created_at) VALUES (?, ?, ?, ?)',
              mailboxId,
              String(pk.keyId),
              JSON.stringify(pk),
              now
            );
          }
        }
      }
      const countRow = this.sql
        .exec('SELECT COUNT(*) as c FROM one_time_prekeys WHERE mailbox_id = ?', mailboxId)
        .toArray()[0];
      return json({ ok: true, remainingOneTimePrekeys: Number(countRow?.c || 0) });
    }

    if (path === '/mbx/bundle') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      const ip = url.searchParams.get('ip') || 'unknown';
      const authed = url.searchParams.get('authed') === '1';
      const dev = this.getDeviceRow(mailboxId);
      if (!dev) return json({ error: 'device_not_found' }, 404);

      // Protect one-time PQ prekeys against draining attacks:
      // Max 1 OTPK popped per (mailbox, caller IP) per minute, and reserve the last 5 for authorized contacts!
      let oneTimePrekey = null;
      const canPopOtpk = this.checkRateLimit(`otpk:${mailboxId}:${ip}`, 1, 60_000);
      if (canPopOtpk) {
        const countRow = this.sql
          .exec('SELECT COUNT(*) as c FROM one_time_prekeys WHERE mailbox_id = ?', mailboxId)
          .toArray()[0];
        const remaining = Number(countRow?.c || 0);
        if (remaining > 5 || (authed && remaining > 0)) {
          const otpkRow = this.sql
            .exec(
              'SELECT id, prekey_json FROM one_time_prekeys WHERE mailbox_id = ? ORDER BY id ASC LIMIT 1',
              mailboxId
            )
            .toArray()[0];
          if (otpkRow) {
            oneTimePrekey = JSON.parse(otpkRow.prekey_json);
            this.sql.exec('DELETE FROM one_time_prekeys WHERE id = ?', otpkRow.id);
          }
        }
      }

      return json({
        mailboxId: dev.mailbox_id,
        device: JSON.parse(dev.device_json),
        signedPrekey: JSON.parse(dev.signed_prekey_json),
        oneTimePrekey,
      });
    }

    if (path === '/mbx/queue-fed-outbox') {
      const body = await request.json();
      const now = Date.now();
      this.sql.exec(
        `INSERT OR REPLACE INTO federation_outbox
         (id, target_origin, target_mailbox_id, delivery_token, priority, payload, attempts, next_retry_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        body.envelopeId,
        body.targetOrigin,
        body.targetMailboxId,
        String(body.deliveryToken || ''),
        body.priority,
        body.payload,
        now + 15_000,
        now + FED_RETRY_MAX_MS
      );
      await this.scheduleAlarm(15_000);
      return json({ ok: true });
    }

    if (path === '/mbx/deliver') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      const ip = url.searchParams.get('ip') || 'unknown';
      const dev = this.getDeviceRow(mailboxId);
      if (!dev) return json({ error: 'mailbox_not_found' }, 404);

      // Rate limiting: per-caller & global mailbox burst caps
      if (
        !this.checkRateLimit(`dlv:${mailboxId}:${ip}`, 60, 60_000) ||
        !this.checkRateLimit(`dlv_all:${mailboxId}`, 120, 60_000)
      ) {
        return json({ error: 'rate_limited' }, 429);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }

      const payload = typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload || '');
      if (!payload || payload.length > MAX_ENVELOPE_BYTES) {
        return json({ error: 'invalid_payload' }, 400);
      }

      const priority = body.priority === 'call' ? 'call' : 'normal';

      // Cryptographic Delivery Token Gate (Blocks all unauthorized spam & push flooding!)
      const providedKey = (request.headers.get('x-mv-access-key') || '').trim();
      let hasValidToken = false;
      if (providedKey && dev.access_key_hash) {
        const providedHash = await sha256Hex(providedKey);
        hasValidToken = timingSafeEqualStr(providedHash, dev.access_key_hash);
      }

      if (dev.access_key_hash) {
        // Private-by-default mailboxes require a valid delivery token for ALL deliveries.
        // Live call rings ALWAYS require a valid delivery token (strangers can never ring your locked phone!).
        if ((Number(dev.discoverable) === 0 || priority === 'call') && !hasValidToken) {
          return json({ error: 'delivery_unauthorized' }, 403);
        }
      }

      const now = Date.now();
      const id =
        typeof body.envelopeId === 'string' && body.envelopeId.length >= 8 && body.envelopeId.length <= 64
          ? body.envelopeId
          : crypto.randomUUID();
      const ttlMs = priority === 'call' ? CALL_TTL_MS : MSG_TTL_MS;
      const expiresAt = now + ttlMs;

      // Anti-Eviction: Never delete older unread legitimate messages when full — reject new spam instead!
      const countRow = this.sql
        .exec('SELECT COUNT(*) as c FROM envelopes WHERE mailbox_id = ? AND expires_at > ?', mailboxId, now)
        .toArray()[0];
      if (Number(countRow?.c || 0) >= MAX_PENDING_ENVELOPES) {
        return json({ error: 'mailbox_full' }, 429);
      }

      this.sql.exec(
        'INSERT OR REPLACE INTO envelopes (id, mailbox_id, priority, payload, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        id,
        mailboxId,
        priority,
        payload,
        now,
        expiresAt
      );
      await this.scheduleAlarm(15 * 60 * 1000);

      const sockets = this.ctx.getWebSockets(mailboxId);
      let deliveredLive = false;
      const wireFrame = JSON.stringify({
        op: 'envelope',
        id,
        priority,
        createdAt: now,
        payload,
      });
      for (const ws of sockets) {
        try {
          ws.send(wireFrame);
          deliveredLive = true;
        } catch {
          // Dead socket
        }
      }

      let pushResult = { sent: false, reason: 'delivered_live' };
      if (!deliveredLive || priority === 'call') {
        const canPushNow =
          priority === 'call' || now - Number(dev.last_push_at || 0) >= PUSH_COALESCE_MS;
        if (canPushNow) {
          const subRow = this.sql
            .exec('SELECT * FROM push_subs WHERE mailbox_id = ?', mailboxId)
            .toArray()[0];
          if (subRow) {
            const vapid = await this.getVapidForPush();
            pushResult = await sendWebPushWakeup(subRow, priority, vapid);
            if (pushResult.sent) {
              this.sql.exec('UPDATE devices SET last_push_at = ? WHERE mailbox_id = ?', now, mailboxId);
            } else if (pushResult.expired) {
              this.sql.exec('DELETE FROM push_subs WHERE mailbox_id = ?', mailboxId);
            }
          } else {
            pushResult = { sent: false, reason: 'no_push_subscription' };
          }
        } else {
          pushResult = { sent: false, reason: 'push_coalesced' };
        }
      }

      return json({ ok: true, id, deliveredLive, pushed: Boolean(pushResult.sent) }, 202);
    }

    if (path === '/mbx/poll') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      const ts = Number(request.headers.get('x-mv-ts') || 0);
      const sig = request.headers.get('x-mv-sig') || '';
      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) return json({ error: 'unauthorized' }, 401);
      const dev = await this.verifyMailboxAuth(
        mailboxId,
        `meshvault-poll-v2:${mailboxId}:${ts}`,
        sig
      );
      if (!dev) return json({ error: 'unauthorized' }, 401);

      const now = Date.now();
      const rows = this.sql
        .exec(
          'SELECT id, priority, payload, created_at FROM envelopes WHERE mailbox_id = ? AND expires_at > ? ORDER BY created_at ASC LIMIT 200',
          mailboxId,
          now
        )
        .toArray();
      const otpkCount = this.sql
        .exec('SELECT COUNT(*) as c FROM one_time_prekeys WHERE mailbox_id = ?', mailboxId)
        .toArray()[0];
      return json({
        envelopes: rows.map((r) => ({
          id: r.id,
          priority: r.priority,
          createdAt: r.created_at,
          payload: r.payload,
        })),
        remainingOneTimePrekeys: Number(otpkCount?.c || 0),
      });
    }

    if (path === '/mbx/ack') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      const ts = Number(request.headers.get('x-mv-ts') || 0);
      const sig = request.headers.get('x-mv-sig') || '';
      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) return json({ error: 'unauthorized' }, 401);
      const dev = await this.verifyMailboxAuth(
        mailboxId,
        `meshvault-ack-v2:${mailboxId}:${ts}`,
        sig
      );
      if (!dev) return json({ error: 'unauthorized' }, 401);

      const body = await request.json();
      const ids = Array.isArray(body.ids) ? body.ids : [];
      for (const id of ids.slice(0, 200)) {
        this.sql.exec('DELETE FROM envelopes WHERE id = ? AND mailbox_id = ?', String(id), mailboxId);
      }
      return json({ ok: true, deleted: ids.length });
    }

    if (path === '/mbx/push-sub') {
      const body = await request.json();
      const { mailboxId, ts, sig, subscription } = body;
      if (Math.abs(Date.now() - Number(ts || 0)) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }
      const dev = await this.verifyMailboxAuth(
        mailboxId,
        `meshvault-push-v2:${mailboxId}:${ts}`,
        sig
      );
      if (!dev) return json({ error: 'unauthorized' }, 401);
      if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
        return json({ error: 'invalid_subscription' }, 400);
      }
      this.sql.exec(
        `INSERT INTO push_subs (mailbox_id, endpoint, p256dh, auth, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(mailbox_id) DO UPDATE SET
           endpoint = excluded.endpoint,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           updated_at = excluded.updated_at`,
        mailboxId,
        subscription.endpoint,
        subscription.keys.p256dh,
        subscription.keys.auth,
        Date.now()
      );
      return json({ ok: true });
    }

    if (path === '/mbx/push-unsub') {
      const body = await request.json();
      const { mailboxId, ts, sig } = body;
      if (Math.abs(Date.now() - Number(ts || 0)) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }
      const dev = await this.verifyMailboxAuth(
        mailboxId,
        `meshvault-push-unsub-v2:${mailboxId}:${ts}`,
        sig
      );
      if (!dev) return json({ error: 'unauthorized' }, 401);
      this.sql.exec('DELETE FROM push_subs WHERE mailbox_id = ?', mailboxId);
      return json({ ok: true });
    }

    if (path === '/mbx/verify-auth') {
      const body = await request.json();
      const dev = await this.verifyMailboxAuth(body.mailboxId, body.message, body.sig);
      if (!dev) return json({ error: 'unauthorized' }, 401);
      return json({ ok: true, userId: dev.user_id });
    }

    if (path === '/mbx/purge') {
      const body = await request.json();
      const mailboxId = String(body.mailboxId || '').toLowerCase();
      const userId = String(body.userId || '').toLowerCase();
      if (!MAILBOX_REGEX.test(mailboxId) || !USER_ID_REGEX.test(userId)) {
        return json({ error: 'invalid_identifiers' }, 400);
      }

      // Collect this mailbox plus any other devices belonging to userId on this shard
      const shardUserRows = this.sql
        .exec('SELECT mailbox_id FROM devices WHERE user_id = ?', userId)
        .toArray();
      const targetMailboxes = new Set([mailboxId]);
      for (const r of shardUserRows) {
        if (r?.mailbox_id) targetMailboxes.add(String(r.mailbox_id).toLowerCase());
      }

      const deleteNotice = JSON.stringify({
        op: 'account_deleted',
        reason: 'account_deleted',
        ts: Date.now(),
      });

      for (const mbx of targetMailboxes) {
        this.sql.exec('DELETE FROM devices WHERE mailbox_id = ? AND user_id = ?', mbx, userId);
        this.sql.exec('DELETE FROM one_time_prekeys WHERE mailbox_id = ?', mbx);
        this.sql.exec('DELETE FROM envelopes WHERE mailbox_id = ?', mbx);
        this.sql.exec('DELETE FROM push_subs WHERE mailbox_id = ?', mbx);

        for (const ws of this.ctx.getWebSockets(mbx)) {
          try {
            ws.send(deleteNotice);
          } catch {
            // Ignore send failure on closing socket
          }
          try {
            ws.close(4100, 'account_deleted');
          } catch {
            // Ignore closed socket
          }
        }
      }
      return json({ ok: true, purgedCount: targetMailboxes.size });
    }

    if (path === '/mbx/purge-single') {
      const body = await request.json();
      const mailboxId = String(body.mailboxId || '').toLowerCase();
      const userId = String(body.userId || '').toLowerCase();
      if (!MAILBOX_REGEX.test(mailboxId) || !USER_ID_REGEX.test(userId)) {
        return json({ error: 'invalid_identifiers' }, 400);
      }

      this.sql.exec('DELETE FROM devices WHERE mailbox_id = ? AND user_id = ?', mailboxId, userId);
      this.sql.exec('DELETE FROM one_time_prekeys WHERE mailbox_id = ?', mailboxId);
      this.sql.exec('DELETE FROM envelopes WHERE mailbox_id = ?', mailboxId);
      this.sql.exec('DELETE FROM push_subs WHERE mailbox_id = ?', mailboxId);

      const revokeNotice = JSON.stringify({
        op: 'device_revoked',
        reason: 'device_revoked',
        ts: Date.now(),
      });
      for (const ws of this.ctx.getWebSockets(mailboxId)) {
        try {
          ws.send(revokeNotice);
        } catch {
          // Ignore send failure
        }
        try {
          ws.close(4101, 'device_revoked');
        } catch {
          // Ignore closed socket
        }
      }
      return json({ ok: true });
    }

    if (path === '/mbx/admin-reset') {
      this.sql.exec('DELETE FROM devices');
      this.sql.exec('DELETE FROM one_time_prekeys');
      this.sql.exec('DELETE FROM envelopes');
      this.sql.exec('DELETE FROM push_subs');
      this.sql.exec('DELETE FROM federation_outbox');
      this.sql.exec('DELETE FROM rate_limits');

      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(1000, 'relay_reset');
        } catch {
          // Ignore closed socket
        }
      }
      return json({ ok: true });
    }

    return json({ error: 'not_found' }, 404);
  }

  async webSocketMessage(ws, message) {
    try {
      const meta = ws.deserializeAttachment();
      if (!meta || !meta.mailboxId) return;
      const frame = JSON.parse(typeof message === 'string' ? message : '');

      if (frame.op === 'ping') {
        ws.send(JSON.stringify({ op: 'pong', ts: Date.now() }));
      } else if (frame.op === 'ack' && Array.isArray(frame.ids)) {
        for (const id of frame.ids.slice(0, 200)) {
          this.sql.exec(
            'DELETE FROM envelopes WHERE id = ? AND mailbox_id = ?',
            String(id),
            meta.mailboxId
          );
        }
        ws.send(JSON.stringify({ op: 'acked', count: frame.ids.length }));
      } else if (frame.op === 'ack' && typeof frame.id === 'string') {
        this.sql.exec(
          'DELETE FROM envelopes WHERE id = ? AND mailbox_id = ?',
          frame.id,
          meta.mailboxId
        );
      }
    } catch {
      // Drop malformed frames
    }
  }

  async webSocketClose(ws) {
    try {
      ws.close();
    } catch {
      // Ignore
    }
  }
}
