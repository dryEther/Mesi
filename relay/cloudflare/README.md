# MeshVault Relay — Cloudflare Workers (Free Public HTTPS, No Domain Needed)

The fastest way to put a **free, always-on, public** MeshVault relay online with **zero servers to manage** and **no domain to buy**.

Cloudflare gives every free account an automatic HTTPS address like:
`https://mesi-relay.<your-subdomain>.workers.dev`

---

## 2-Minute Setup (3 Steps)

### Step 1 — Create a Free Cloudflare Account
Sign up at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up). No domain purchase is needed.

### Step 2 — Open Terminal & Log In
Make sure you have [Node.js](https://nodejs.org) installed, then run:
```bash
cd relay/cloudflare
npx wrangler login
```
Your browser will open—click **Allow** to connect Wrangler to your free Cloudflare account.

### Step 3 — Deploy!
```bash
npx wrangler deploy
```
At the end of the output, Cloudflare prints your live HTTPS URL:
```text
https://mesi-relay.<your-subdomain>.workers.dev
```
Copy that URL and paste it into MeshVault when creating or switching a relay. That's it! Push notification keys and the encrypted SQLite store are created automatically on first boot.

---

## Optional Add-Ons

### Lock Your Relay to Friends & Family (Invite-Only Mode)
Set a secret invite code that people must enter to register:
```bash
npx wrangler secret put RELAY_INVITE_CODE
```

### Enable One-Click Admin Reset (Clear All Usernames Without Changing URL)
1. Set a strong secret (at least 16 characters):
   ```bash
   npx wrangler secret put RELAY_ADMIN_SECRET
   ```
2. Whenever you want to wipe all usernames and start fresh:
   ```bash
   curl -X POST https://mesi-relay.<your-subdomain>.workers.dev/v1/admin/reset \
     -H "Authorization: Bearer YOUR_ADMIN_SECRET" \
     -H "Content-Type: application/json" \
     -d '{"confirm":"RESET_ALL_USERNAMES"}'
   ```

### Or Wipe Completely & Redeploy
```bash
npx wrangler delete
npx wrangler deploy
```
