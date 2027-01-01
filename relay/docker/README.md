# MeshVault Relay — One-Command Docker Deployment

Start a complete, persistent MeshVault relay in **one command** on any machine with Docker (Mac, Windows Docker Desktop, Linux VPS, Raspberry Pi, Synology, Unraid, or Coolify).

---

## Quick Start (Out of the Box)

```bash
cd relay/docker
docker compose up -d
```

That's it! Your relay is now running on port `8787` with automatic SQLite storage in a persistent Docker volume.

Verify it is running:
```bash
curl http://127.0.0.1:8787/v1/info
```

---

## Optional: Lock Your Relay to Friends & Family

1. Copy the example settings file:
   ```bash
   cp .env.example .env
   ```
2. Open `.env` and set a name and invite code:
   ```env
   RELAY_NAME=Smith Family Relay
   RELAY_MODE=invite-only
   RELAY_INVITE_CODE=our-secret-word
   ```
3. Apply the change:
   ```bash
   docker compose up -d
   ```

---

## Getting HTTPS for Phones

MeshVault requires an `https://` address on phones and installed apps:

- **No domain? Use Tailscale (recommended!):** See [`../tailscale/README.md`](../tailscale/README.md) for a plug-and-play Docker Compose setup that gives you a free `https://meshvault-relay.<your-tailnet>.ts.net` URL (either private to your Tailnet or open to the public internet).
- **Have your own domain?** Point your domain's DNS A record to this server, set `RELAY_DOMAIN=relay.yourdomain.com` in `.env`, and run:
  ```bash
  docker compose --profile https up -d
  ```
  Caddy automatically gets and renews a free Let's Encrypt HTTPS certificate!

---

## Useful Commands

| Task | Command |
| :--- | :--- |
| View live logs | `docker compose logs -f relay` |
| Update & restart | `docker compose up -d --build` |
| Stop relay (keeps data) | `docker compose down` |
| **Wipe all usernames & start fresh** | `docker compose down -v && docker compose up -d` |
