# MeshVault Relay — Tailscale Deployment (Private Tailnet OR Free Public HTTPS)

Run your own MeshVault relay on a **home computer, old laptop, Raspberry Pi, or mini PC** with **automatic, browser-trusted HTTPS** (`https://meshvault-relay.<your-tailnet>.ts.net`) — **no domain to buy, no router port forwarding, and no SSL certificates to renew**.

### Pick Your Privacy Mode
- **Private Tailnet-Only (`serve-private.json` / `private`)**: Only devices logged into your Tailscale account (or shared with family/friends via Tailscale) can even see the relay. Completely invisible to the public internet.
- **Free Public Internet (`serve-public.json` / `public`)**: Uses **Tailscale Funnel** so anyone you invite on the public internet can connect to `https://meshvault-relay.<your-tailnet>.ts.net` over HTTPS without installing Tailscale on their phone!

---

## One-Time Tailscale Toggle (30 Seconds)

1. Open your [Tailscale Admin Console → DNS](https://login.tailscale.com/admin/dns).
2. Enable **MagicDNS** and click **Enable HTTPS Certificates**.
3. *(Only if you want Public mode)*: Make sure **Funnel** is enabled in your Tailscale access controls (Tailscale prompts you with a one-click enable link if it isn't on yet).

---

## Method 1: Plug-and-Play with Docker (Recommended)

1. Go to [Tailscale Admin Console → Settings → Keys](https://login.tailscale.com/admin/settings/keys) and click **Generate auth key** (toggle **Reusable** on if you want automatic restarts to stay seamless).
2. Copy the settings template and paste your key:
   ```bash
   cd relay/tailscale
   cp .env.example .env
   ```
   Edit `.env`:
   - Paste your key after `TS_AUTHKEY=`
   - Keep `TAILSCALE_SERVE_CONFIG=./serve-private.json` for **Private Tailnet-only**, OR change it to `./serve-public.json` for **Free Public Internet**.
3. Start it:
   ```bash
   docker compose up -d
   ```
4. Find your live HTTPS URL:
   ```bash
   docker exec meshvault-tailscale tailscale serve status
   ```
   Copy the `https://meshvault-relay.<your-tailnet>.ts.net` URL shown and paste it into MeshVault!

> **Security bonus:** In this Docker setup, the relay only listens on `127.0.0.1` inside Tailscale's private container network—it never opens any port on your home router or local Wi-Fi.

---

## Method 2: Without Docker (Mac / Linux / Raspberry Pi)

If you already have **Node.js 22+** and **Tailscale** installed on your computer:

- **For Private Tailnet-Only:**
  ```bash
  cd relay/tailscale
  chmod +x start-tailscale.sh
  ./start-tailscale.sh private
  ```
- **For Free Public Internet (Tailscale Funnel):**
  ```bash
  cd relay/tailscale
  chmod +x start-tailscale.sh
  ./start-tailscale.sh public
  ```

On Windows (PowerShell), start the relay in `relay/node` (`npm start`) and run either `tailscale serve --bg 8787` (private) or `tailscale funnel --bg 8787` (public).

---

## How to Reset All Usernames
- **Docker:** `docker compose down -v && docker compose up -d`
- **No Docker:** Stop the script, delete `relay/node/data/`, and start it again.
