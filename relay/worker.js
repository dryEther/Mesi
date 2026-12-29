/**
 * MeshVault v2 — Enterprise Federated Blind Relay & Dropbox (Cloudflare Worker + SQLite Durable Objects)
 *
 * Zero-Knowledge Guarantees:
 * - Never inspects, logs, or possesses plaintext messages, files, calls, or contact lists.
 * - Stores only opaque post-quantum encrypted envelopes (PQXDH + Sealed Sender) with automatic TTL expiry.
 * - Uses WebSocket Hibernation API + Sharded SQLite Durable Objects for massive horizontal scale.
 * - Sends zero-knowledge RFC 8292 (VAPID) + RFC 8291 (aes128gcm) Web Push wakeups directly via Web Crypto.
 * - Mints short-lived TURN-over-TLS credentials (Cloudflare Realtime TURN or self-hosted coturn) for CGNAT calls.
 * - Works identically as a Public Sharded Hub or a Self-Hosted Family / College / Enterprise Relay.
 */

const MAX_ENVELOPE_BYTES = 262_144; // 256 KB max encrypted envelope
const MAX_MEDIA_BYTES = 4 * 1024 * 1024; // 4 MB encrypted blind blob
const MAX_VAULT_BYTES = 512 * 1024; // 512 KB encrypted vault backup
const MAX_PENDING_ENVELOPES = 500;
const MSG_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const CALL_TTL_MS = 45 * 1000; // 45 seconds for call ring invites
const MEDIA_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const AUTH_WINDOW_MS = 5 * 60 * 1000; // ±5 minutes replay window

const HANDLE_REGEX = /^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/;
const MAILBOX_REGEX = /^[a-f0-9]{16,64}$/i;
const USER_ID_REGEX = /^[a-f0-9]{16,64}$/i;

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers':
    'content-type, x-mv-mailbox, x-mv-userid, x-mv-ts, x-mv-sig, x-mv-pubkey, x-mv-invite',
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
/*  Native Web Crypto VAPID (RFC 8292) + Web Push Encryption (RFC 8291)       */
/* -------------------------------------------------------------------------- */

async function createVapidAuthHeader(endpoint, vapidPublicKeyB64Url, vapidPrivateKeyB64Url, subject) {
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const headerB64 = bytesToB64Url(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = bytesToB64Url(
    new TextEncoder().encode(
      JSON.stringify({
        aud: audience,
        exp,
        sub: subject || 'mailto:relay@meshvault.app',
      })
    )
  );
  const unsigned = `${headerB64}.${payloadB64}`;

  // Convert raw 65-byte uncompressed P-256 public key + 32-byte private key into JWK
  const pubRaw = b64ToBytes(vapidPublicKeyB64Url);
  if (pubRaw.length !== 65 || pubRaw[0] !== 0x04) {
    throw new Error('Invalid VAPID_PUBLIC_KEY (expected 65-byte uncompressed P-256 key)');
  }
  const x = bytesToB64Url(pubRaw.slice(1, 33));
  const y = bytesToB64Url(pubRaw.slice(33, 65));
  const d = vapidPrivateKeyB64Url.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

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
  return `vapid t=${jwt}, k=${vapidPublicKeyB64Url}`;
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

/**
 * Encrypt a tiny zero-knowledge wake payload (e.g. `{"t":"msg"}` or `{"t":"call"}`)
 * per RFC 8291 (`aes128gcm`) so iOS Safari, Android Chrome, and Firefox wake reliably.
 */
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

  // RFC 8188 header: salt(16) || rs(4, big-endian 4096) || idlen(1, 65) || keyid(65)
  const header = new Uint8Array(16 + 4 + 1 + asPublicBytes.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublicBytes.length;
  header.set(asPublicBytes, 21);

  return concatBytes(header, ciphertext);
}

async function sendWebPushWakeup(sub, priority, env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    return { sent: false, reason: 'vapid_not_configured' };
  }

  try {
    const authHeader = await createVapidAuthHeader(
      sub.endpoint,
      env.VAPID_PUBLIC_KEY,
      env.VAPID_PRIVATE_KEY,
      env.VAPID_SUBJECT
    );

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

async function mintTurnCredentials(env, userId) {
  const defaultIce = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
  ];

  // Option A: Cloudflare Realtime TURN (Recommended)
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
          body: JSON.stringify({ ttl: 3600 }),
        }
      );
      if (resp.ok) {
        const data = await resp.json();
        const servers = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
        return {
          turnConfigured: true,
          provider: 'cloudflare-realtime',
          ttl: 3600,
          iceServers: [...servers, ...defaultIce],
        };
      }
    } catch {
      // Fall through to coturn / STUN
    }
  }

  // Option B: Self-hosted coturn (TURN REST API HMAC-SHA1)
  if (env.COTURN_URLS && env.COTURN_SECRET) {
    const expiry = Math.floor(Date.now() / 1000) + 3600;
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
      ttl: 3600,
      iceServers: [{ urls, username, credential }, ...defaultIce],
    };
  }

  return {
    turnConfigured: false,
    provider: 'stun-only',
    ttl: 3600,
    iceServers: defaultIce,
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

    // 1. Relay capability discovery
    if (request.method === 'GET' && (path === '/' || path === '/v1/info')) {
      return json({
        service: 'meshvault-federated-relay',
        version: '2.0.0',
        name: env.RELAY_NAME || 'MeshVault Federated Relay',
        mode: env.RELAY_INVITE_CODE ? 'invite-only' : env.RELAY_MODE || 'open',
        pushEnabled: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
        vapidPublicKey: env.VAPID_PUBLIC_KEY || null,
        turnEnabled: Boolean(
          (env.CF_TURN_TOKEN_ID && env.CF_TURN_API_TOKEN) ||
            (env.COTURN_URLS && env.COTURN_SECRET)
        ),
        maxEnvelopeBytes: MAX_ENVELOPE_BYTES,
        maxMediaBytes: MAX_MEDIA_BYTES,
        shards: Number(env.MAILBOX_SHARDS || 64),
      });
    }

    // 2. Check handle availability
    if (request.method === 'GET' && path === '/v1/handle/check') {
      const handle = (url.searchParams.get('handle') || '').trim().toLowerCase();
      if (!HANDLE_REGEX.test(handle)) {
        return json({ available: false, reason: 'invalid_format' }, 400);
      }
      return getDirectoryStub(env).fetch(
        new Request(`https://internal/dir/check?handle=${encodeURIComponent(handle)}`)
      );
    }

    // 3. Register / update user handle + device identity + PQ prekey bundle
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

      if (!HANDLE_REGEX.test(handle) || !USER_ID_REGEX.test(userId) || !MAILBOX_REGEX.test(mailboxId)) {
        return json({ error: 'invalid_identifiers' }, 400);
      }
      if (Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'timestamp_expired' }, 401);
      }

      // Verify Ed25519 root identity proof-of-possession
      const rootEdPub = body.userPublicKeys?.ed25519PublicKey;
      const rootSig = body.rootSignature;
      if (!rootEdPub || !rootSig) {
        return json({ error: 'missing_signature' }, 401);
      }
      const rootPayload = `meshvault-register-v2:${handle}:${userId}:${mailboxId}:${ts}`;
      const ok = await verifyEd25519(rootPayload, rootSig, rootEdPub);
      if (!ok) {
        return json({ error: 'invalid_root_signature' }, 401);
      }

      // Register in Directory DO first (enforces handle ownership by root public key)
      const dirResp = await getDirectoryStub(env).fetch(
        new Request('https://internal/dir/register', {
          method: 'POST',
          body: JSON.stringify({
            handle,
            userId,
            displayName: String(body.displayName || handle).slice(0, 64),
            userPublicKeys: body.userPublicKeys,
            mailboxId,
            deviceId: body.device?.deviceId || mailboxId,
          }),
        })
      );

      if (!dirResp.ok) {
        return dirResp;
      }

      // Register device prekeys in its dedicated Mailbox Shard DO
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
          }),
        })
      );

      if (!mbxResp.ok) {
        return mbxResp;
      }

      return json({ ok: true, handle, userId, mailboxId });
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

    // 5. Fetch a user's signed identity + device PQ prekey bundles (federated lookup)
    if (request.method === 'GET' && path.startsWith('/v1/bundle/')) {
      const lookup = decodeURIComponent(path.slice('/v1/bundle/'.length)).trim().toLowerCase();
      if (!lookup) return json({ error: 'missing_identifier' }, 400);

      const dirResp = await getDirectoryStub(env).fetch(
        new Request(`https://internal/dir/lookup?q=${encodeURIComponent(lookup)}`)
      );
      if (!dirResp.ok) return dirResp;
      const userRecord = await dirResp.json();

      const devices = [];
      for (const devRef of userRecord.mailboxes || []) {
        const mbxResp = await getMailboxStub(env, devRef.mailboxId).fetch(
          new Request(
            `https://internal/mbx/bundle?mailboxId=${encodeURIComponent(devRef.mailboxId)}`
          )
        );
        if (mbxResp.ok) {
          const bundle = await mbxResp.json();
          if (bundle && bundle.device) {
            devices.push(bundle);
          }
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

    // 6. Federated Blind Inbox Delivery (Stateless HTTPS POST from any relay/client)
    const deliverMatch = path.match(/^\/v1\/inbox\/([a-f0-9]{16,64})\/deliver$/i);
    if (request.method === 'POST' && deliverMatch) {
      const mailboxId = deliverMatch[1].toLowerCase();
      const rawText = await request.text();
      if (rawText.length > MAX_ENVELOPE_BYTES) {
        return json({ error: 'envelope_too_large' }, 413);
      }
      return getMailboxStub(env, mailboxId).fetch(
        new Request(`https://internal/mbx/deliver?mailboxId=${mailboxId}`, {
          method: 'POST',
          body: rawText,
        })
      );
    }

    // 7. Authenticated HTTP Inbox Poll & ACK (fallback + fast wake pickup)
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

    // 8. Authenticated Web Push Subscription management
    if (request.method === 'POST' && (path === '/v1/push/subscribe' || path === '/v1/push/unsubscribe')) {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      const mailboxId = String(body.mailboxId || '').toLowerCase();
      if (!MAILBOX_REGEX.test(mailboxId)) return json({ error: 'invalid_mailbox' }, 400);
      const op = path.endsWith('subscribe') && !path.endsWith('unsubscribe') ? 'push-sub' : 'push-unsub';
      return getMailboxStub(env, mailboxId).fetch(
        new Request(`https://internal/mbx/${op}`, {
          method: 'POST',
          body: JSON.stringify(body),
        })
      );
    }

    // 9. Blind Encrypted Media Dropbox (Upload / Download)
    const mediaUploadMatch = path.match(/^\/v1\/media\/([a-f0-9]{16,64})\/upload$/i);
    if (request.method === 'POST' && mediaUploadMatch) {
      const mailboxId = mediaUploadMatch[1].toLowerCase();
      const len = Number(request.headers.get('content-length') || 0);
      if (len > MAX_MEDIA_BYTES) return json({ error: 'media_too_large' }, 413);
      const buf = await request.arrayBuffer();
      if (buf.byteLength > MAX_MEDIA_BYTES) return json({ error: 'media_too_large' }, 413);
      return getMailboxStub(env, mailboxId).fetch(
        new Request(`https://internal/mbx/media-upload?mailboxId=${mailboxId}`, {
          method: 'POST',
          body: buf,
        })
      );
    }

    const mediaGetMatch = path.match(/^\/v1\/media\/([a-f0-9]{16,64})\/([a-z0-9_-]{8,64})$/i);
    if (request.method === 'GET' && mediaGetMatch) {
      const mailboxId = mediaGetMatch[1].toLowerCase();
      const blobId = mediaGetMatch[2];
      return getMailboxStub(env, mailboxId).fetch(
        new Request(`https://internal/mbx/media-get?mailboxId=${mailboxId}&blobId=${encodeURIComponent(blobId)}`)
      );
    }

    // 10. Encrypted Vault Backup (Seed-Phrase Recovery Store)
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

    // 11. Authenticated Ephemeral TURN-over-TLS Credentials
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
      if (!MAILBOX_REGEX.test(mailboxId) || Math.abs(Date.now() - ts) > AUTH_WINDOW_MS) {
        return json({ error: 'unauthorized' }, 401);
      }
      // Verify mailbox device signature via shard DO
      const verifyResp = await getMailboxStub(env, mailboxId).fetch(
        new Request('https://internal/mbx/verify-auth', {
          method: 'POST',
          body: JSON.stringify({
            mailboxId,
            message: `meshvault-turn-v2:${mailboxId}:${ts}`,
            sig,
          }),
        })
      );
      if (!verifyResp.ok) return json({ error: 'invalid_signature' }, 401);
      const { userId } = await verifyResp.json();
      const creds = await mintTurnCredentials(env, userId || mailboxId);
      return json(creds);
    }

    // 12. Authenticated Hibernating Home Relay WebSocket
    if (path === '/v1/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      if (!MAILBOX_REGEX.test(mailboxId)) {
        return json({ error: 'invalid_mailbox' }, 400);
      }
      return getMailboxStub(env, mailboxId).fetch(request);
    }

    return json({ error: 'not_found' }, 404);
  },
};

/* -------------------------------------------------------------------------- */
/*  SQLite Durable Object: RelayHub (Handles both Directory & Mailbox Shards) */
/* -------------------------------------------------------------------------- */

export class RelayHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.initSchema();
  }

  initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS handles (
        handle TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        user_pub_keys TEXT NOT NULL,
        mailboxes_json TEXT NOT NULL,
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

      CREATE TABLE IF NOT EXISTS media_blobs (
        blob_id TEXT PRIMARY KEY,
        mailbox_id TEXT NOT NULL,
        data BLOB NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_media_exp ON media_blobs(expires_at);
    `);
  }

  async scheduleCleanupAlarm() {
    const current = await this.ctx.storage.getAlarm();
    if (!current || current > Date.now() + 60 * 60 * 1000) {
      await this.ctx.storage.setAlarm(Date.now() + 15 * 60 * 1000);
    }
  }

  async alarm() {
    const now = Date.now();
    this.sql.exec('DELETE FROM envelopes WHERE expires_at <= ?', now);
    this.sql.exec('DELETE FROM media_blobs WHERE expires_at <= ?', now);
  }

  getDeviceRow(mailboxId) {
    const rows = this.sql
      .exec('SELECT * FROM devices WHERE mailbox_id = ?', mailboxId)
      .toArray();
    return rows[0] || null;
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
      if (!deviceRow) {
        return json({ error: 'invalid_device_signature' }, 401);
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      // Hibernating WebSocket tagged by mailboxId for O(1) delivery across hibernation cycles
      this.ctx.acceptWebSocket(server, [mailboxId]);
      server.serializeAttachment({ mailboxId, userId: deviceRow.user_id });

      // Immediately flush any queued blind dropbox envelopes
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

      return new Response(null, { status: 101, webSocket: client });
    }

    // --- Directory Routes ---
    if (path === '/dir/check') {
      const handle = (url.searchParams.get('handle') || '').toLowerCase();
      const existing = this.sql
        .exec('SELECT user_id FROM handles WHERE handle = ?', handle)
        .toArray();
      return json({ available: existing.length === 0, handle });
    }

    if (path === '/dir/register') {
      const data = await request.json();
      const now = Date.now();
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
          updatedAt: now,
        });
        // Keep up to 8 active devices per user
        const trimmed = filtered.slice(0, 8);
        this.sql.exec(
          'UPDATE handles SET display_name = ?, mailboxes_json = ?, updated_at = ? WHERE handle = ?',
          data.displayName,
          JSON.stringify(trimmed),
          now,
          data.handle
        );
        return json({ ok: true });
      }

      // If this userId previously had a different handle, keep latest handle clean
      this.sql.exec(
        'INSERT INTO handles (handle, user_id, display_name, user_pub_keys, mailboxes_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        data.handle,
        data.userId,
        data.displayName,
        JSON.stringify(data.userPublicKeys),
        JSON.stringify([{ mailboxId: data.mailboxId, deviceId: data.deviceId, updatedAt: now }]),
        now
      );
      return json({ ok: true });
    }

    if (path === '/dir/lookup') {
      const q = (url.searchParams.get('q') || '').toLowerCase().replace(/^@/, '');
      let row = this.sql.exec('SELECT * FROM handles WHERE handle = ?', q).toArray()[0];
      if (!row) {
        row = this.sql
          .exec('SELECT * FROM handles WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1', q)
          .toArray()[0];
      }
      if (!row) return json({ error: 'user_not_found' }, 404);
      return json({
        handle: row.handle,
        userId: row.user_id,
        displayName: row.display_name,
        userPublicKeys: JSON.parse(row.user_pub_keys),
        mailboxes: JSON.parse(row.mailboxes_json),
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

      this.sql.exec(
        `INSERT INTO devices (mailbox_id, user_id, handle, ed25519_pub, device_json, signed_prekey_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(mailbox_id) DO UPDATE SET
           handle = excluded.handle,
           ed25519_pub = excluded.ed25519_pub,
           device_json = excluded.device_json,
           signed_prekey_json = excluded.signed_prekey_json,
           updated_at = excluded.updated_at`,
        data.mailboxId,
        data.userId,
        data.handle,
        edPub,
        JSON.stringify(data.device),
        JSON.stringify(data.signedPrekey),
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
      const dev = this.getDeviceRow(mailboxId);
      if (!dev) return json({ error: 'device_not_found' }, 404);

      // Atomically pop one-time PQ prekey if available
      const otpkRow = this.sql
        .exec(
          'SELECT id, prekey_json FROM one_time_prekeys WHERE mailbox_id = ? ORDER BY id ASC LIMIT 1',
          mailboxId
        )
        .toArray()[0];
      let oneTimePrekey = null;
      if (otpkRow) {
        oneTimePrekey = JSON.parse(otpkRow.prekey_json);
        this.sql.exec('DELETE FROM one_time_prekeys WHERE id = ?', otpkRow.id);
      }

      return json({
        mailboxId: dev.mailbox_id,
        device: JSON.parse(dev.device_json),
        signedPrekey: JSON.parse(dev.signed_prekey_json),
        oneTimePrekey,
      });
    }

    if (path === '/mbx/deliver') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      const dev = this.getDeviceRow(mailboxId);
      if (!dev) return json({ error: 'mailbox_not_found' }, 404);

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
      const now = Date.now();
      const id =
        typeof body.envelopeId === 'string' && body.envelopeId.length >= 8 && body.envelopeId.length <= 64
          ? body.envelopeId
          : crypto.randomUUID();
      const ttlMs = priority === 'call' ? CALL_TTL_MS : MSG_TTL_MS;
      const expiresAt = now + ttlMs;

      // Enforce per-mailbox pending queue cap to prevent storage exhaustion
      const countRow = this.sql
        .exec('SELECT COUNT(*) as c FROM envelopes WHERE mailbox_id = ? AND expires_at > ?', mailboxId, now)
        .toArray()[0];
      if (Number(countRow?.c || 0) >= MAX_PENDING_ENVELOPES) {
        // Evict oldest normal message to keep mailbox healthy
        this.sql.exec(
          `DELETE FROM envelopes WHERE id IN (
            SELECT id FROM envelopes WHERE mailbox_id = ? ORDER BY created_at ASC LIMIT 20
          )`,
          mailboxId
        );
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
      await this.scheduleCleanupAlarm();

      // Deliver immediately to any connected hibernating WebSockets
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
          // Dead socket; will be cleaned up on close
        }
      }

      // Fire Web Push wakeup if recipient is sleeping/locked OR if it's an incoming call
      let pushResult = { sent: false, reason: 'delivered_live' };
      if (!deliveredLive || priority === 'call') {
        const subRow = this.sql
          .exec('SELECT * FROM push_subs WHERE mailbox_id = ?', mailboxId)
          .toArray()[0];
        if (subRow) {
          pushResult = await sendWebPushWakeup(subRow, priority, this.env);
          if (pushResult.expired) {
            this.sql.exec('DELETE FROM push_subs WHERE mailbox_id = ?', mailboxId);
          }
        } else {
          pushResult = { sent: false, reason: 'no_push_subscription' };
        }
      }

      return json(
        {
          ok: true,
          id,
          deliveredLive,
          pushed: Boolean(pushResult.sent),
        },
        202
      );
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

    if (path === '/mbx/media-upload') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      const dev = this.getDeviceRow(mailboxId);
      if (!dev) return json({ error: 'mailbox_not_found' }, 404);
      const data = new Uint8Array(await request.arrayBuffer());
      if (data.byteLength === 0 || data.byteLength > MAX_MEDIA_BYTES) {
        return json({ error: 'invalid_media_size' }, 400);
      }
      const blobId = crypto.randomUUID().replace(/-/g, '');
      const expiresAt = Date.now() + MEDIA_TTL_MS;
      this.sql.exec(
        'INSERT INTO media_blobs (blob_id, mailbox_id, data, expires_at) VALUES (?, ?, ?, ?)',
        blobId,
        mailboxId,
        data,
        expiresAt
      );
      await this.scheduleCleanupAlarm();
      return json({ ok: true, blobId, expiresAt }, 201);
    }

    if (path === '/mbx/media-get') {
      const mailboxId = (url.searchParams.get('mailboxId') || '').toLowerCase();
      const blobId = url.searchParams.get('blobId') || '';
      const row = this.sql
        .exec(
          'SELECT data FROM media_blobs WHERE blob_id = ? AND mailbox_id = ? AND expires_at > ?',
          blobId,
          mailboxId,
          Date.now()
        )
        .toArray()[0];
      if (!row) return json({ error: 'media_not_found' }, 404);
      return new Response(row.data, {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'cache-control': 'private, max-age=86400',
          ...CORS_HEADERS,
        },
      });
    }

    if (path === '/mbx/verify-auth') {
      const body = await request.json();
      const dev = await this.verifyMailboxAuth(body.mailboxId, body.message, body.sig);
      if (!dev) return json({ error: 'unauthorized' }, 401);
      return json({ ok: true, userId: dev.user_id });
    }

    return json({ error: 'not_found' }, 404);
  }

  // Hibernation WebSocket message handler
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
      // Drop malformed client frames silently
    }
  }

  async webSocketClose(ws) {
    try {
      ws.close();
    } catch {
      // Already closed
    }
  }
}
