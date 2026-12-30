# MeshVault v2.1 — Zero-Setup Federated Blind Relay

Deploy your own **Public**, **Family**, **College**, or **Organization** relay in **one command** on Cloudflare Workers (Free tier supported):

```bash
cd relay
npx wrangler deploy
```

That's it! On first boot, the Worker automatically generates its own private VAPID push keys inside isolated SQLite Durable Object storage—no manual secrets or scripts needed. Large media files stay on the sender's device and stream directly on demand, so the 5 GB free tier handles millions of encrypted messages.

## Optional Add-Ons

- **Private Invite-Only Mode** (for families, schools, or teams):
  ```bash
  npx wrangler secret put RELAY_INVITE_CODE
  ```
- **CGNAT-Proof Calls Everywhere** (Cloudflare Realtime TURN):
  ```bash
  npx wrangler secret put CF_TURN_TOKEN_ID
  npx wrangler secret put CF_TURN_API_TOKEN
  ```
