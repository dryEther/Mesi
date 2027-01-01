# MeshVault Relay — Deployment Guides

A MeshVault relay is a lightweight, zero-knowledge mailbox server that passes end-to-end encrypted messages between phones. It **never sees your messages, photos, or contacts**—it only routes encrypted envelopes.

**You do NOT need to own a domain** to host your own relay. Pick the folder below that matches what you already have:

---

## Which Deployment Should I Pick?

| Folder | Best For | Custom Domain Needed? | Always-On Cloud or Home Device? | Effort |
| :--- | :--- | :--- | :--- | :--- |
| **[`cloudflare/`](./cloudflare/README.md)** | Free public relay in 2 minutes with zero servers to maintain | **No** — free `*.workers.dev` HTTPS | Cloudflare Cloud (Free tier) | 1 command (`npx wrangler deploy`) |
| **[`tailscale/`](./tailscale/README.md)** | **Private Tailnet-only** family/team relay OR **free public** relay on a home PC / Raspberry Pi | **No** — free `*.ts.net` HTTPS | Your computer / Pi (no port forwarding) | 1 command (`docker compose up -d` or `./start-tailscale.sh`) |
| **[`docker/`](./docker/README.md)** | Self-hosting on a VPS, NAS (Synology/Unraid), Coolify, or Docker Desktop | Optional (auto-HTTPS with Caddy if you have one) | Your server or VPS | 1 command (`docker compose up -d`) |
| **[`node/`](./node/README.md)** | Running directly on Mac, Windows, Linux, Raspberry Pi, or free cloud hosts (**Render**, **Koyeb**, **Fly.io**) without Docker | **No** (works with free `*.onrender.com`, `*.fly.dev`, or Tailscale) | Computer, Pi, or Free PaaS | Guided wizard (`npm run setup && npm start`) |

---

## Quick Decision Helper

- **"I just want the easiest free public URL and don't want to leave a computer running."**
  → Open **[`cloudflare/README.md`](./cloudflare/README.md)**. You get a free `https://...workers.dev` URL in 2 minutes.

- **"I want a completely private relay that only my family/devices on Tailscale can reach (or a free public relay from my home PC without touching my router)."**
  → Open **[`tailscale/README.md`](./tailscale/README.md)**.

- **"I already use Docker on a home server, NAS, or VPS."**
  → Open **[`docker/README.md`](./docker/README.md)**.

- **"I don't use Cloudflare or Docker—I just want to run a simple app on my laptop, Raspberry Pi, or Render/Fly.io."**
  → Open **[`node/README.md`](./node/README.md)**.

---

## How All 4 Options Stay 100% Identical

Every folder runs the **exact same relay core** ([`worker.js`](./worker.js)), so every deployment automatically includes:
- Zero-knowledge end-to-end encrypted envelope routing & real-time WebSockets
- Auto-generated Web Push keys (no manual VAPID setup)
- Multi-device sync, remote single-device revocation, and full account deletion with username release
- Optional invite-only mode (`RELAY_INVITE_CODE`) and admin username reset (`RELAY_ADMIN_SECRET`)

*(Backwards compatibility: running `npx wrangler deploy` directly from `relay/` still works just like before.)*

---

## How to Connect MeshVault to Your Relay

1. Deploy using any folder above and copy your `https://...` URL.
2. Verify it works by opening `https://<your-relay-url>/v1/info` in a browser—you should see `"service": "meshvault-federated-relay"`.
3. In the MeshVault app, during onboarding (or when switching relay), choose **Custom Relay** and paste your `https://...` URL.
4. *(Optional)* If you set `RELAY_INVITE_CODE`, share that invite word with friends & family so only they can claim `@usernames` on your relay.
