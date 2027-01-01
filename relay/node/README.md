# MeshVault Relay — Simple Node.js Deployment

Run your own MeshVault relay on **any Mac, Windows PC, Linux server, Raspberry Pi**, or **free cloud host** (Render, Koyeb, Fly.io) — no Cloudflare account and no custom domain required.

It uses **Node.js's built-in SQLite database**, so there is nothing to compile and only one tiny package (`ws`) to install.

---

## Option A: Run on Your Computer or Raspberry Pi (3 Steps)

### Prerequisite
Install **Node.js 22 or newer** from [nodejs.org](https://nodejs.org) (choose the LTS version).

### Step 1 — Install
Open Terminal (Mac/Linux) or PowerShell (Windows) inside `relay/node`:
```bash
cd relay/node
npm install
```

### Step 2 — Run the Guided Setup (optional)
Answer 4 plain-English questions (relay name, open vs. invite-only, port):
```bash
npm run setup
```
*(Or skip this step to start immediately with default open settings.)*

### Step 3 — Start the Relay
```bash
npm start
```
Test it in your browser: open `http://127.0.0.1:8787/v1/info`. You should see `"service": "meshvault-federated-relay"`.

---

## Getting a Free HTTPS Address (No Domain Needed)

Phones and installed PWAs require **HTTPS** (`https://...`) to connect. Pick whichever is easiest:

### Easiest: Free HTTPS via Tailscale (Private OR Public)
Install [Tailscale](https://tailscale.com/download) on the computer running the relay, then run **one** command:
- **Private (only your Tailscale devices / family):**
  ```bash
  tailscale serve --bg 8787
  ```
- **Public (anyone on the internet can connect):**
  ```bash
  tailscale funnel --bg 8787
  ```
Tailscale prints a permanent free HTTPS URL like `https://my-pc.tail1234.ts.net`. Paste that URL straight into MeshVault!

### Alternative: Free Public Cloud Hosts (No Domain Needed)
You can also deploy this repo directly to any free cloud host that gives you a free `https://` URL:

| Free Host | Free HTTPS URL You Get | Setup Settings |
| :--- | :--- | :--- |
| **Render** | `https://your-app.onrender.com` | New **Web Service** → Root Dir: `relay/node` (or use `relay/docker/Dockerfile`) → Build: `npm install` → Start: `npm start` |
| **Koyeb** | `https://your-app.koyeb.app` | Deploy from GitHub → Dockerfile path: `relay/docker/Dockerfile` → Port: `8787` |
| **Fly.io** | `https://your-app.fly.dev` | Run `fly launch` using `relay/docker/Dockerfile` with a 1 GB persistent volume mounted at `/data` |

> **Important for cloud hosts:** Attach a persistent disk/volume to `DATA_DIR` (e.g. `/data`) if you want registered usernames and offline queued messages to survive restarts.

---

## How to Reset All Usernames
Stop the relay, delete the `data/` folder inside `relay/node/`, and run `npm start` again—or call `/v1/admin/reset` with your `RELAY_ADMIN_SECRET`.
