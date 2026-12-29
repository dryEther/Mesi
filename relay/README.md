# MeshVault v2 — Federated Blind Relay (Cloudflare Workers)

Run your own sovereign **Public Hub**, **Family Relay**, **College / Student Group Node**, or **Enterprise Relay** in under 2 minutes on Cloudflare Workers (free tier supports SQLite Durable Objects & Hibernating WebSockets).

## 1. Deploy the Relay

```bash
cd relay
npx wrangler deploy
```

## 2. Enable Locked-Phone Web Push Notifications (Recommended)

Generate a VAPID P-256 keypair once and upload it as Worker secrets:

```bash
node relay/generate-vapid.mjs
cd relay
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT
```

## 3. Enable CGNAT-Proof Calls Everywhere (TURN-over-TLS)

### Option A — Cloudflare Realtime TURN (Recommended)
1. In Cloudflare Dashboard → **Calls → TURN Keys**, create a TURN key.
2. Add the two secrets to your Worker:

```bash
npx wrangler secret put CF_TURN_TOKEN_ID
npx wrangler secret put CF_TURN_API_TOKEN
```

### Option B — Self-Hosted `coturn`
```bash
npx wrangler secret put COTURN_URLS     # e.g. turns:turn.yourdomain.com:443?transport=tcp
npx wrangler secret put COTURN_SECRET   # shared HMAC-SHA1 static-auth-secret
```

## 4. Private Family / College / Enterprise Mode (Optional)

Lock account registration on your relay behind an invite code so only your group can register handles on your domain (members can still communicate with friends on other federated relays):

```bash
npx wrangler secret put RELAY_INVITE_CODE
```
