# MeshVault Architecture & Roadmap

## 1. Zero-Storage Baseline & Post-Quantum Messaging Architecture

MeshVault is a zero-knowledge, post-quantum federated messenger designed for **100% reliable asynchronous delivery** across every browser, mobile PWA, Wi-Fi router, cellular CGNAT, and independent relay server:

- **Messages & Rich Interactive Envelopes:** End-to-end encrypted with Hybrid Post-Quantum **PQXDH + Double Ratchet** (`X25519 + ML-KEM-768`, `Ed25519 + ML-DSA-65`) inside Sealed Sender envelopes. Envelopes rest briefly in a sharded blind SQLite dropbox only until the recipient device ACKs receipt, then are immediately deleted.
- **Zero-Knowledge Innovation Layer (Client-Executed):** Voice notes with live waveform scrubbing, quoted replies, emoji reactions, message edits, cryptographic Delete-for-Everyone tombstones, read-triggered disappearing burn timers, hold-to-reveal View-Once secrets, silent whispers, inline `||spoilers||`, time-locked dead-drop capsules, federated cross-relay encrypted groups (epoch key rotation), `@mentions`, zero-knowledge polls, XSS-safe Markdown/code blocks/interactive checklists, Note-to-Self **Saved Vault**, and local full-text search all execute strictly on-device inside sealed PQ envelopes—relays never see metadata, group rosters, polls, or search queries.
- **Media (Images, Voice Notes, Audio, Video, Files):** Strictly **sender-hosted on-demand** by default (0 bytes stored on Cloudflare Workers):
  - If the receiver is **online** when sent (with Auto-Download Live Media enabled), the file streams directly via WebRTC DataChannel with automatic encrypted relay-stream fallback when UDP is restricted.
  - If the receiver is **offline**, a lightweight placeholder (and tiny image thumbnail / waveform metadata) is delivered; when both devices are reachable, the receiver taps **Download** to pull directly from the sender's encrypted vault.

---

## 2. Deferred to Native Apps: Voice & Video Calling

Real-time WebRTC voice and video calling has been **intentionally removed from the Web / PWA client and formally deferred to dedicated native apps** (iOS, Android, macOS, Windows, Linux).

### Why Browser Calling Without Centralized TURN Was Deferred
Live packet-level WebRTC diagnostics across real mobile and desktop devices revealed structural browser-sandbox limitations that cannot be solved reliably inside a Web/PWA client without paying for centralized high-bandwidth TURN relays:

1. **Mobile Browser VPN / Mesh Interface Hiding:** Mobile browsers (iOS Safari, Android Chrome) routinely omit or mask overlay VPN interfaces (`100.64.0.0/10` Tailscale/NetBird/ZeroTier CGNAT ranges) during ICE gathering even when the device is connected to the same tailnet, leaving the desktop peer exposing `Mesh 100.*` while the mobile browser only emits LAN/IPv6/STUN candidates.
2. **Wi-Fi Client / AP Isolation & OS Firewall Drops:** Packet-level `RTCPeerConnection.getStats()` traces (`v2.5-pairdiag`) confirmed that while PQ-encrypted signaling, SDP negotiation, and ICE candidate exchange succeeded with zero WebRTC errors (`iceErr=0`), real-world Wi-Fi routers and mobile OS firewalls dropped peer-to-peer UDP packets (`tx:14 / rx:0 / in:0` across LAN `10.10.0.*`, IPv6 host, and STUN pairs) whenever TURN was disabled.
3. **Locked-Screen Ringing & Background Keepalive Limits:** Web Push cannot ring a locked iPhone or Android device with native full-screen call UI or keep an audio/ICE session alive in the background without OS-level **CallKit / PushKit (iOS)** and **Telecom ConnectionService (Android)**.

### Preserved Federated Relay Contract for Future Native Clients
The MeshVault Federated Relay v2 protocol retains full forward compatibility so future native apps (e.g., built with Swift/Kotlin/Flutter/Rust via Antigravity) can implement rock-solid calling on the **exact same user accounts and relays**:

- **Native Transport Advantages:** Native apps can bind directly to Tailscale/ZeroTier/NetBird `utun`/`tun0` sockets, run `libwebrtc` with full host/LAN/mesh interface visibility, integrate Apple CallKit/PushKit and Android Telecom, and optionally connect to host-operated `coturn` or Cloudflare Realtime TURN.
- **Preserved Relay Endpoints & Envelopes:**
  - Relay priority delivery (`priority: 'call'`, 45s ring TTL) and `/v1/turn-credentials` + `/v1/turn-usage` (`TURN_MONTHLY_CAP_GB`) remain compatible on the relay server.
  - Web clients silently acknowledge and ignore any future incoming `call_*` or `path_probe_*` envelopes from native peers so Double Ratchet sessions never desynchronize across mixed Web + Native multi-device setups.

---

## 3. Four-Wave Web / PWA Messaging Innovation Architecture

- **Wave 1 — Core Daily Messaging Excellence:** Zero-knowledge voice note recorder & seekable waveform player (`1×/1.5×/2×`), quoted replies with scroll-and-highlight navigation, encrypted emoji reactions, message editing, Delete-for-Me & cryptographic Delete-for-Everyone, forwarding, persistent per-chat drafts, date dividers, unread jump chevron, and live typing indicators.
- **Wave 2 — Standout Zero-Knowledge Privacy Innovations:** Read-triggered disappearing burn timers (`Off / 30s / 5m / 1h / 24h / 7d`) with background IndexedDB & media blob shredding, View-Once hold-to-reveal media & secret text with `view_once_opened` receipts, Silent Whispers, inline `||spoilers||`, time-locked dead-drop / scheduled capsules, and per-message Cryptographic Info inspection.
- **Wave 3 — Federated Groups, Mentions, Polls & Rich Formatting:** Cross-relay E2EE groups using pairwise PQXDH-distributed **Group Epoch Keys** (automatic epoch rotation on member add/remove for forward secrecy), interactive `@mentions`, zero-knowledge encrypted polls with client-side live tallies, and an XSS-proof pure React AST renderer for Markdown, syntax-styled code blocks with Copy, quotes, spoilers, and synced interactive `- [ ]` checklists.
- **Wave 4 — Vault Hardening, Saved Vault, Search & Optional Offline Media Outbox:** Salted PBKDF2 Vault PIN lock, auto-lock timeout, opt-in **Panic Duress PIN** (silent cryptographic wipe into a clean empty decoy vault), Note-to-Self **Saved Vault**, pinned messages (up to 3 per thread), Starred bookmarks, instant 100% local full-text search (global & in-chat), AES-256-GCM `.mvault` archive export/import, and optional host-controlled encrypted media outbox support.

---

## 4. Optional Relay-Hosted Encrypted Media Outbox & Vendor-Agnostic Self-Hosting

Mobile OSes suspend locked PWAs within seconds, preventing background P2P file pulls. To support convenient offline media pulls **without compromising the zero-storage baseline**, MeshVault defines an **opt-in, host-controlled encrypted media outbox** behind a pluggable storage adapter:

- **Off by default — Host & User Opt-In:** Public relays keep `mediaOutboxEnabled: false` (`none` adapter). Private/family/team relays can advertise:
  ```json
  {
    "mediaOutboxEnabled": true,
    "mediaOutboxProvider": "r2",
    "mediaOutboxMaxFileMb": 25,
    "mediaOutboxTtlHours": 168,
    "mediaOutboxMonthlyCapGb": 8
  }
  ```
- **Strict Zero-Knowledge Upload:** Before upload, the client generates a fresh random 256-bit AES-GCM key (`fileKey`) and encrypts the file locally. Only opaque ciphertext is uploaded with automatic TTL expiry; `{ blobId, blobUrl, fileKeyB64, nonceB64 }` travels solely inside the PQ-encrypted `media_offer` envelope.
- **Pluggable `EncryptedBlobStore` Interface:**
  ```ts
  export interface EncryptedBlobStore {
    readonly provider: 'none' | 'r2' | 's3' | 'fs';
    putEncryptedBlob(id: string, ciphertext: Uint8Array, ttlSec: number): Promise<{ blobUrl: string }>;
    getEncryptedBlob(id: string, blobUrl?: string): Promise<Uint8Array | null>;
    deleteEncryptedBlob(id: string): Promise<void>;
    getUsageBytes(): Promise<number>;
  }
  ```
  Supported adapters: `none` (baseline P2P default), `r2` (Cloudflare R2), `s3` (MinIO, Garage, SeaweedFS, Backblaze B2, AWS S3), and `fs` (self-hosted VPS/NAS local encrypted directory with TTL cleanup).
