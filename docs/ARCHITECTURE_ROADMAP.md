# MeshVault Architecture & Future Roadmap

## 1. Zero-Storage Baseline (Current Release)

MeshVault's core design guarantees that **no user media is stored on any third-party server by default**:

- **Messages:** End-to-end encrypted with Hybrid Post-Quantum PQXDH + Double Ratchet (X25519 + ML-KEM-768, Ed25519 + ML-DSA-65). Envelopes wait briefly in a blind dropbox only until the recipient device ACKs receipt, then are immediately deleted.
- **Media (Images, Audio, Video, Files):** Strictly **sender-hosted on-demand**. Full files stay inside the sender's encrypted local vault (IndexedDB).
  - If the receiver is **online** when sent (with Auto-Download Live Media enabled), the file streams directly to the receiver device with zero clicks.
  - If the receiver is **offline**, only a lightweight placeholder (and tiny image thumbnail) is delivered; when the receiver comes online later, they tap **Download** to pull directly from the sender's device.
- **Voice & Video Calls:** Direct WebRTC DTLS-SRTP media with smart transport priority:
  1. Direct LAN / Wi-Fi & overlay mesh networks (**Tailscale, ZeroTier, NetBird**) — **0 relay bytes**.
  2. Public STUN hole-punching — **0 relay bytes**.
  3. Optional relay-host-controlled **Calls-Only TURN** (Cloudflare Realtime TURN or self-hosted `coturn`), off by default on public relays and protected by a host-configurable monthly hard GB cap (`TURN_MONTHLY_CAP_GB`).

---

## 2. Phase 2 (Planned): Optional Relay-Hosted Encrypted Media Outbox (Cloudflare R2)

Mobile operating systems (iOS & Android) suspend locked PWAs within seconds, which means a locked sender phone cannot silently serve peer-to-peer file pulls in the background. To support convenient offline media pulls **without compromising the zero-storage baseline**, Phase 2 introduces an **opt-in, relay-host-controlled encrypted media outbox**:

- **Off by default — Host's decision:** Enabling object storage uses the relay host's own account/quota, so it is strictly opt-in per relay. Public relays can keep it disabled (`mediaOutboxEnabled: false`), while private/family/team relays can enable it.
- **Relay capability advertisement (`/v1/info`):**
  ```json
  {
    "mediaOutboxEnabled": true,
    "mediaOutboxProvider": "r2",
    "mediaOutboxMaxFileMb": 25,
    "mediaOutboxTtlHours": 168,
    "mediaOutboxMonthlyCapGb": 8
  }
  ```
- **User opt-in:** Even when a relay advertises encrypted outbox support, users can toggle in Settings whether to upload encrypted offline media blobs or stay strictly sender-hosted.
- **Strict Zero-Knowledge Cryptography:**
  1. Before upload, the sender generates a fresh random 256-bit AES-GCM key (`fileKey`) and encrypts the file locally.
  2. Only the opaque ciphertext is uploaded via a short-lived signed URL / authenticated relay endpoint with an automatic TTL (e.g., 7 days or delete-on-download).
  3. The `{ blobId, blobUrl, fileKey, sha256 }` metadata travels exclusively inside the PQ-encrypted `media_offer` envelope. The storage provider never sees plaintext, filenames, MIME types, or who is talking to whom.
- **Cost control:** Cloudflare R2's free tier provides 10 GB storage and $0 egress fees, plus lifecycle auto-expiration rules and a relay-enforced hard quota cap.

---

## 3. Phase 3 (Planned): Vendor-Agnostic Self-Hosted Relay & Pluggable Storage

MeshVault must **never be locked into Cloudflare**. Phase 3 defines a portable, self-hostable backend that implements the exact same MeshVault Federated Relay v2 HTTP/WebSocket contract so self-hosted relays federate seamlessly with Cloudflare-hosted relays:

### A. Standalone Self-Hosted Relay Server
- **Runtime:** Lightweight Node.js / Bun / Go single-binary or Docker container (`docker compose up`).
- **Local persistence:** Embedded **SQLite** (or optional PostgreSQL) for handles, prekeys, blind inbox envelopes, federation outbox retry queue, and VAPID push keys.
- **Real-time transport:** Native WebSockets (`/v1/ws`) behind any reverse proxy (Caddy, Nginx, Traefik, or Tailscale Funnel).
- **Calls:** Pairs cleanly with a self-hosted **coturn** instance (`COTURN_URLS` + `COTURN_SECRET`) or runs over a private mesh overlay (**Tailscale / ZeroTier / NetBird**) with zero TURN cost.

### B. Pluggable Encrypted Object Storage Interface
All optional encrypted media outbox operations sit behind a minimal storage adapter interface:
```ts
interface EncryptedBlobStore {
  putEncryptedBlob(id: string, bytes: Uint8Array, ttlSec: number): Promise<void>;
  getEncryptedBlob(id: string): Promise<ReadableStream | null>;
  deleteEncryptedBlob(id: string): Promise<void>;
  getUsageBytes(): Promise<number>;
}
```
Supported adapters:
1. **`none` (Baseline Default):** Zero server-side media storage; sender-hosted P2P only.
2. **`r2`:** Cloudflare R2 bucket binding on Cloudflare Workers.
3. **`s3`:** Any S3-compatible self-hosted or cloud object store (**MinIO**, **Garage**, **SeaweedFS**, Backblaze B2, Wasabi, AWS S3).
4. **`fs`:** Local encrypted blob directory on a self-hosted VPS, Raspberry Pi, or home NAS with automatic TTL cleanup.
