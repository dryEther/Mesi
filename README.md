<p align="center">
  <img src="./public/icons/icon.svg" alt="Silo logo" width="88" height="88" />
</p>

<h1 align="center">Silo</h1>

<p align="center">
  <strong>Private, post-quantum encrypted messenger you can self-host anywhere — no phone number, no central lock-in, no custom domain required.</strong>
</p>

---

## Why Silo?

- **End-to-End Encrypted by Default** — Messages, voice notes, photos, stickers, polls, and groups are encrypted on your device using hybrid post-quantum **PQXDH + Double Ratchet** (`X25519 + ML-KEM-768`, `Ed25519 + ML-DSA-65`) inside sealed-sender envelopes.
- **Zero-Knowledge Relays** — Relays only queue opaque encrypted envelopes until your device picks them up. Host your own relay for free on Cloudflare Workers (`*.workers.dev`), Tailscale (`*.ts.net` private or public), Docker, or Node.js.
- **Built for Everyday Mobile & Desktop Use** — Installable PWA with Face ID / Fingerprint + Vault PIN unlock, Emergency Wipe PIN, swipe gestures (Pin, Mute, Archive, Swipe-to-Reply), in-app camera with photo captions, voice notes with live waveform scrubbing, disappearing messages, View-Once media, stickers/GIFs, custom chat wallpapers, custom accent colors, and adjustable bubble corner radii.
- **Local Ownership & Portability** — Link multiple devices via QR code, revoke a single lost phone from Settings, and keep automatic rolling encrypted `.mvault` backups in any folder you choose.

---

## Deploy the Web App to GitHub Pages

Silo ships with a ready-to-run GitHub Pages workflow at [`.github/workflows/deploy-pages.yml`](./.github/workflows/deploy-pages.yml):

1. Push this repository to GitHub (on the `main` branch).
2. In your repository, go to **Settings → Pages** and set **Source** to **GitHub Actions**.
3. *(Optional)* To point your GitHub Pages site at your own default relay, go to **Settings → Secrets and variables → Actions → Variables** and add:
   - `VITE_DEFAULT_RELAY_URL` = `https://<your-relay-url>`
4. Push any commit (or run **Actions → Deploy Silo to GitHub Pages → Run workflow**) to publish your live HTTPS PWA.

---

## Deploy Your Own Relay (No Custom Domain Needed)

Every relay option runs the exact same core ([`relay/worker.js`](./relay/worker.js)). Pick whichever fits your setup:

| Option | Folder | Free HTTPS Without a Domain? |
| :--- | :--- | :--- |
| **Cloudflare Workers** | [`relay/cloudflare/`](./relay/cloudflare/README.md) | Yes — automatic `*.workers.dev` |
| **Tailscale (Private or Public)** | [`relay/tailscale/`](./relay/tailscale/README.md) | Yes — automatic `*.ts.net` (Tailnet-only or Funnel) |
| **Docker / Docker Compose** | [`relay/docker/`](./relay/docker/README.md) | Works with Tailscale, or auto-HTTPS Caddy if you own a domain |
| **Standalone Node.js + SQLite** | [`relay/node/`](./relay/node/README.md) | Yes — works on Render, Koyeb, Fly.io, or Tailscale |

See [`relay/README.md`](./relay/README.md) for the plain-English comparison table and step-by-step setup guides.

---

## Local Development

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
```

---

## Architecture

See [`docs/ARCHITECTURE_ROADMAP.md`](./docs/ARCHITECTURE_ROADMAP.md) for protocol details, local vault encryption design, and optional encrypted media outbox specifications.
