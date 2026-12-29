import React, { useState } from 'react';
import {
  ArrowRight,
  Download,
  ExternalLink,
  Share,
  ShieldCheck,
  Smartphone,
  Terminal,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface LandingPageProps {
  onDevBypass: () => void;
}

const HERO_IMAGE_URL = `${import.meta.env.BASE_URL}src/assets/images/hero_meshvault_architecture_1798306177047.jpg`;

export const LandingPage: React.FC<LandingPageProps> = ({ onDevBypass }) => {
  const { isInstallable, isIOS, isAndroid, isInIframe, install } = usePWAInstall();
  const [installFeedback, setInstallFeedback] = useState<string | null>(null);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [setupTab, setSetupTab] = useState<'desktop' | 'ios' | 'tailscale'>(
    isIOS ? 'ios' : 'desktop'
  );
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const handleInstallClick = async () => {
    if (isInstallable) {
      const outcome = await install();
      if (outcome === 'accepted') {
        setShowInstallModal(false);
        setInstallFeedback('MeshVault installed. Launch it from your home screen or app dock.');
        return;
      }
      if (outcome === 'dismissed') {
        setInstallFeedback('Installation dismissed. Click Install App anytime to try again.');
        return;
      }
    }

    setSetupTab(isIOS ? 'ios' : 'desktop');
    setShowInstallModal(true);
  };

  return (
    <div className="min-h-screen bg-[#090B0E] text-[#F2F4F7]">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-[#1D232D] bg-[#090B0E]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-[#F2F4F7] whitespace-nowrap shrink-0"
          >
            MeshVault
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#94A0B2]">
            <a
              href="#architecture"
              className="hover:text-[#F2F4F7] transition-colors whitespace-nowrap shrink-0"
            >
              Architecture
            </a>
            <a
              href="#cryptography"
              className="hover:text-[#F2F4F7] transition-colors whitespace-nowrap shrink-0"
            >
              Cryptography
            </a>
            <a
              href="#multidevice"
              className="hover:text-[#F2F4F7] transition-colors whitespace-nowrap shrink-0"
            >
              Multi-Device
            </a>
            <a
              href="#setup"
              className="hover:text-[#F2F4F7] transition-colors whitespace-nowrap shrink-0"
            >
              Install Guide
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleInstallClick}
              className="inline-flex items-center gap-2 rounded-lg bg-[#E2A43B] px-4 py-2 text-sm font-semibold text-[#090B0E] hover:bg-[#ECA83E] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Download className="h-4 w-4" />
              <span>Install App</span>
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Split */}
        <section className="mx-auto max-w-6xl px-6 pt-14 pb-16 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#94A0B2]">
                <span>ML-KEM-768 + X25519</span>
                <span aria-hidden="true">·</span>
                <span>Zero Backend</span>
                <span aria-hidden="true">·</span>
                <span>Tailscale &amp; LAN Native</span>
              </div>

              <h1
                className="mt-5 font-display font-bold tracking-tight text-[#F2F4F7] leading-[1.08]"
                style={{
                  fontSize: 'clamp(2.25rem, 4vw, 3.6rem)',
                  textWrap: 'balance',
                }}
              >
                Serverless Post-Quantum Mesh Chat
              </h1>

              <p className="mt-5 max-w-xl text-base leading-relaxed text-[#A3AEBF]">
                Peer-to-peer messaging, unlimited 64 KB chunked file transfers, and encrypted
                voice and video calls over WireGuard mesh VPNs and local networks. Every key,
                message, and media file stays encrypted inside your device.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={handleInstallClick}
                  className="inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#E2A43B] px-6 py-3.5 text-sm font-semibold text-[#090B0E] hover:bg-[#ECA83E] active:scale-[0.99] transition-all min-h-[48px] whitespace-nowrap shrink-0"
                >
                  <Download className="h-4 w-4" />
                  <span>{isInstallable ? 'Install MeshVault PWA' : 'Install App to Unlock'}</span>
                </button>

                <a
                  href="#setup"
                  className="inline-flex items-center gap-1.5 px-2 py-2.5 text-sm font-medium text-[#CBD5E1] hover:text-[#F2F4F7] transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Setup guide</span>
                  <ArrowRight className="h-4 w-4" />
                </a>
              </div>

              {installFeedback && (
                <p className="mt-4 text-sm text-[#E2A43B] leading-relaxed">{installFeedback}</p>
              )}

              <p className="mt-6 text-xs text-[#6B778C]">
                Standalone PWA Gate active — the encrypted client unlocks only when launched as an
                installed app, isolating local IndexedDB storage from ordinary browser tabs.
              </p>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-full min-h-[280px] overflow-hidden rounded-2xl border border-[#232A35] bg-[#11151B]">
                {!heroImgFailed ? (
                  <img
                    src={HERO_IMAGE_URL}
                    alt="MeshVault obsidian cryptographic hardware vault modules interconnected with optical filaments"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full min-h-[300px] flex-col items-center justify-center bg-gradient-to-br from-[#141922] via-[#0E1218] to-[#090B0E] p-8 text-center">
                    <ShieldCheck className="h-12 w-12 text-[#E2A43B]" />
                    <p className="mt-3 font-display text-lg font-semibold text-[#F2F4F7]">
                      MeshVault Hardware-Isolated Key Store
                    </p>
                  </div>
                )}
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090B0E]/85 via-[#090B0E]/20 to-transparent" />
                <div className="absolute bottom-5 left-5 right-5 flex flex-wrap items-center justify-between gap-4 text-xs text-[#CBD5E1]">
                  <span className="font-mono tabular-nums">AES-256-GCM · HKDF-SHA256</span>
                  <span className="font-mono tabular-nums">100.64.0.0/10 Direct Mesh</span>
                </div>
              </div>
            </div>
          </div>

          {/* 4-Column Quantified Specification Strip (Full-Width Row Below Hero Split) */}
          <div className="mt-12 grid grid-cols-2 gap-6 border-t border-[#1D232D] pt-8 md:grid-cols-4">
            <div>
              <p className="font-mono text-xl font-semibold tabular-nums text-[#F2F4F7]">
                ML-KEM-768
              </p>
              <p className="mt-1 text-xs text-[#94A0B2]">
                Hybrid NIST FIPS-203 + X25519 key exchange
              </p>
            </div>
            <div>
              <p className="font-mono text-xl font-semibold tabular-nums text-[#F2F4F7]">
                0 Bytes
              </p>
              <p className="mt-1 text-xs text-[#94A0B2]">
                Server-side database, accounts, or analytics
              </p>
            </div>
            <div>
              <p className="font-mono text-xl font-semibold tabular-nums text-[#F2F4F7]">
                64 KB
              </p>
              <p className="mt-1 text-xs text-[#94A0B2]">
                SHA-256 verified backpressure-aware file chunks
              </p>
            </div>
            <div>
              <p className="font-mono text-xl font-semibold tabular-nums text-[#F2F4F7]">
                AES-256-GCM
              </p>
              <p className="mt-1 text-xs text-[#94A0B2]">
                Encrypted IndexedDB vault and DataChannels
              </p>
            </div>
          </div>
        </section>

        {/* Asymmetric Architecture Bento Grid */}
        <section
          id="architecture"
          className="border-t border-[#1D232D] bg-[#0C0F14] py-16 lg:py-24"
        >
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl">
              <h2
                className="font-display text-2xl font-bold tracking-tight text-[#F2F4F7] sm:text-3xl"
                style={{ textWrap: 'balance' }}
              >
                Zero-knowledge isolation engineered for private mesh networks
              </h2>
              <p className="mt-3 text-base text-[#94A0B2]">
                Designed for static hosting on GitHub Pages with direct WebRTC paths over
                Tailscale WireGuard tunnels and local LAN interfaces.
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-3">
              {/* Wide Marquee Card (col-span-2) */}
              <article
                id="cryptography"
                className="lg:col-span-2 rounded-2xl border border-[#1E2530] bg-[#11151B] p-7"
              >
                <h3 className="font-display text-lg font-semibold text-[#F2F4F7]">
                  01. Hybrid Post-Quantum Identity &amp; Session Keys
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-[#A3AEBF]">
                  First launch silently generates a long-term Ed25519 + ML-DSA-65 User Identity
                  and a per-device X25519 + ML-KEM-768 sub-keypair cross-signed by your root key.
                  Every WebRTC peer session performs an ephemeral hybrid encapsulation combined
                  through HKDF-SHA256 to derive 256-bit AES-GCM keys.
                </p>
                <div className="mt-6 grid grid-cols-1 gap-4 border-t border-[#1D232D] pt-5 sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-medium text-[#94A0B2]">Identity Signatures</p>
                    <p className="mt-1 font-mono text-sm text-[#F2F4F7]">
                      Ed25519 + ML-DSA-65 (FIPS-204)
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-[#94A0B2]">Session Derivation</p>
                    <p className="mt-1 font-mono text-sm text-[#F2F4F7]">
                      HKDF-SHA256(X25519 || ML-KEM-768)
                    </p>
                  </div>
                </div>
              </article>

              {/* Single Column Card */}
              <article className="rounded-2xl border border-[#1E2530] bg-[#11151B] p-7">
                <h3 className="font-display text-lg font-semibold text-[#F2F4F7]">
                  02. Blind Rotating Rendezvous
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-[#A3AEBF]">
                  Signaling envelopes route strictly under rotating hourly SHA-256 blind topic
                  hashes. Peers on separate networks or pairing secrets hash to disjoint topics and
                  cannot enumerate or discover each other.
                </p>
                <p className="mt-5 font-mono text-xs text-[#94A0B2]">
                  topic = SHA-256(secret || UTC_hour)
                </p>
              </article>

              {/* Single Column Card */}
              <article
                id="multidevice"
                className="rounded-2xl border border-[#1E2530] bg-[#11151B] p-7"
              >
                <h3 className="font-display text-lg font-semibold text-[#F2F4F7]">
                  03. Logical Multi-Device Identity
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-[#A3AEBF]">
                  Link your phone and laptop via cross-signed QR certificates under one User ID.
                  Messages fan out to all online devices, read receipts clear badges across your
                  devices instantly, and incoming calls ring everywhere with first-to-answer
                  claiming.
                </p>
              </article>

              {/* Wide Card (col-span-2) */}
              <article className="lg:col-span-2 rounded-2xl border border-[#1E2530] bg-[#11151B] p-7">
                <h3 className="font-display text-lg font-semibold text-[#F2F4F7]">
                  04. Direct WireGuard Media &amp; Strict PQ Call Mode
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-[#A3AEBF]">
                  ICE negotiation prioritizes Tailscale CGNAT (100.64.0.0/10) and RFC1918 LAN host
                  candidates so media flows device-to-device with zero relay overhead. Default calls
                  run hardware-accelerated DTLS-SRTP for 1080p stability, while Strict PQ Call Mode
                  engages a WebRTC Encoded Transform Web Worker for per-frame AES-256-GCM
                  encryption.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* Platform Install & Setup Guide */}
        <section id="setup" className="border-t border-[#1D232D] py-16 lg:py-24">
          <div className="mx-auto max-w-6xl px-6">
            <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
              <div className="max-w-xl">
                <h2 className="font-display text-2xl font-bold tracking-tight text-[#F2F4F7] sm:text-3xl">
                  Install the standalone vault
                </h2>
                <p className="mt-2 text-sm text-[#94A0B2]">
                  MeshVault requires standalone PWA mode before initializing your local encrypted
                  IndexedDB key store.
                </p>
              </div>

              {/* Interactive segmented platform selector */}
              <div className="inline-flex items-center gap-1 rounded-xl border border-[#232A35] bg-[#11151B] p-1 self-start">
                <button
                  type="button"
                  onClick={() => setSetupTab('desktop')}
                  className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[36px] ${
                    setupTab === 'desktop'
                      ? 'bg-[#E2A43B] text-[#090B0E] font-semibold'
                      : 'text-[#94A0B2] hover:text-[#F2F4F7]'
                  }`}
                >
                  Chrome / Android
                </button>
                <button
                  type="button"
                  onClick={() => setSetupTab('ios')}
                  className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[36px] ${
                    setupTab === 'ios'
                      ? 'bg-[#E2A43B] text-[#090B0E] font-semibold'
                      : 'text-[#94A0B2] hover:text-[#F2F4F7]'
                  }`}
                >
                  iOS Safari
                </button>
                <button
                  type="button"
                  onClick={() => setSetupTab('tailscale')}
                  className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[36px] ${
                    setupTab === 'tailscale'
                      ? 'bg-[#E2A43B] text-[#090B0E] font-semibold'
                      : 'text-[#94A0B2] hover:text-[#F2F4F7]'
                  }`}
                >
                  Self-Host Relay
                </button>
              </div>
            </div>

            <div className="mt-8 rounded-2xl border border-[#1E2530] bg-[#11151B] p-7">
              {setupTab === 'desktop' && (
                <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
                  <div>
                    <p className="font-mono text-xs text-[#E2A43B]">Step 1</p>
                    <h3 className="mt-2 text-base font-semibold text-[#F2F4F7]">
                      Install from browser
                    </h3>
                    <p className="mt-2 text-sm text-[#94A0B2] leading-relaxed">
                      Click the <strong className="text-[#F2F4F7]">Install App</strong> button in
                      the header, or open Chrome / Edge / Brave menu and choose{' '}
                      <strong className="text-[#F2F4F7]">Install MeshVault</strong>.
                    </p>
                  </div>
                  <div>
                    <p className="font-mono text-xs text-[#E2A43B]">Step 2</p>
                    <h3 className="mt-2 text-base font-semibold text-[#F2F4F7]">
                      Launch standalone window
                    </h3>
                    <p className="mt-2 text-sm text-[#94A0B2] leading-relaxed">
                      Open MeshVault from your OS app launcher or home screen. The install gate
                      detects standalone mode automatically and opens the onboarding wizard.
                    </p>
                  </div>
                  <div>
                    <p className="font-mono text-xs text-[#E2A43B]">Step 3</p>
                    <h3 className="mt-2 text-base font-semibold text-[#F2F4F7]">
                      Pair contacts &amp; devices
                    </h3>
                    <p className="mt-2 text-sm text-[#94A0B2] leading-relaxed">
                      Generate your post-quantum identity, link additional devices with a QR scan,
                      and add contacts out-of-band to establish direct mesh sessions.
                    </p>
                  </div>
                </div>
              )}

              {setupTab === 'ios' && (
                <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
                  <div className="flex flex-col">
                    <Share className="h-5 w-5 text-[#E2A43B]" />
                    <h3 className="mt-3 text-base font-semibold text-[#F2F4F7]">
                      1. Tap Safari Share
                    </h3>
                    <p className="mt-2 text-sm text-[#94A0B2] leading-relaxed">
                      Open this URL in Safari on iPhone or iPad and tap the Share icon in the
                      bottom browser toolbar.
                    </p>
                  </div>
                  <div className="flex flex-col">
                    <Smartphone className="h-5 w-5 text-[#E2A43B]" />
                    <h3 className="mt-3 text-base font-semibold text-[#F2F4F7]">
                      2. Add to Home Screen
                    </h3>
                    <p className="mt-2 text-sm text-[#94A0B2] leading-relaxed">
                      Scroll down the share sheet and tap{' '}
                      <strong className="text-[#F2F4F7]">Add to Home Screen</strong>, then confirm
                      by tapping <strong className="text-[#F2F4F7]">Add</strong>.
                    </p>
                  </div>
                  <div className="flex flex-col">
                    <ShieldCheck className="h-5 w-5 text-[#E2A43B]" />
                    <h3 className="mt-3 text-base font-semibold text-[#F2F4F7]">
                      3. Open from Home Screen
                    </h3>
                    <p className="mt-2 text-sm text-[#94A0B2] leading-relaxed">
                      Launch the MeshVault icon on your Home Screen so iOS allocates isolated
                      persistent IndexedDB storage and unlocks the chat client.
                    </p>
                  </div>
                </div>
              )}

              {setupTab === 'tailscale' && (
                <div className="space-y-4">
                  <div className="flex items-start gap-3">
                    <Terminal className="mt-0.5 h-5 w-5 shrink-0 text-[#E2A43B]" />
                    <div>
                      <h3 className="text-base font-semibold text-[#F2F4F7]">
                        Optional 50-line Cloudflare Worker Blind Relay
                      </h3>
                      <p className="mt-1.5 text-sm text-[#94A0B2] leading-relaxed">
                        Deploy the included <code className="font-mono text-[#CBD5E1]">/relay/worker.js</code>{' '}
                        stateless Durable Object relay to your own Cloudflare account, then paste
                        your <code className="font-mono text-[#CBD5E1]">wss://</code> URL into Settings → Signaling Relay.
                        Once WebRTC ICE connects over Tailscale (100.64.0.0/10) or LAN, all chat,
                        files, and media flow directly peer-to-peer.
                      </p>
                    </div>
                  </div>
                  <pre className="overflow-x-auto rounded-xl border border-[#232A35] bg-[#090B0E] p-4 font-mono text-xs text-[#CBD5E1]">
                    {`npx wrangler login\nnpx wrangler deploy -c relay/wrangler.toml\n# Paste wss://meshvault-relay.<your-subdomain>.workers.dev into Settings → Network & PQ`}
                  </pre>
                </div>
              )}
            </div>

            {/* Clean Developer / Local Preview Bypass Bar */}
            <div className="mt-8 flex flex-col gap-4 rounded-2xl border border-[#1E2530] bg-[#0D1016] px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-medium text-[#F2F4F7]">
                  Testing in a browser tab?
                </p>
                <p className="mt-0.5 text-xs text-[#94A0B2]">
                  Append <code className="font-mono text-[#CBD5E1]">?dev=1</code> to bypass the
                  standalone PWA gate during local development or multi-tab P2P testing.
                </p>
              </div>
              <button
                type="button"
                onClick={onDevBypass}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#2A3342] bg-[#161B23] px-4 py-2.5 text-xs font-medium text-[#F2F4F7] hover:bg-[#1E2530] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
              >
                <span>Open Client (?dev=1)</span>
                <ExternalLink className="h-3.5 w-3.5 text-[#E2A43B]" />
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#1D232D] py-8">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-6 text-xs text-[#6B778C] sm:flex-row sm:items-center">
          <span className="font-display text-sm font-semibold text-[#94A0B2]">MeshVault</span>
          <span>100% static client · IndexedDB AES-256-GCM · No telemetry</span>
        </div>
      </footer>

      {/* Platform-Aware Install Instructions Modal when browser does not expose beforeinstallprompt */}
      {showInstallModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-[#232A35] bg-[#11151B] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#F2F4F7]">
                  Install MeshVault App
                </h2>
                <p className="mt-1 text-xs text-[#94A0B2]">
                  {isInIframe
                    ? 'Embedded previews block native PWA install prompts.'
                    : isIOS
                    ? 'Safari requires adding to Home Screen manually.'
                    : 'Install directly from your browser menu to unlock standalone mode.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                aria-label="Close install instructions"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#94A0B2] hover:bg-[#1A212C] hover:text-[#F2F4F7]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-5 space-y-3 rounded-xl border border-[#1E2530] bg-[#0C0F14] p-4 text-sm text-[#CBD5E1] leading-relaxed">
              {isInIframe ? (
                <p className="text-xs text-[#A3AEBF]">
                  Open your deployed GitHub Pages URL directly in Chrome, Edge, or Safari (outside
                  an embedded preview), or launch the vault directly below for testing.
                </p>
              ) : isIOS ? (
                <ol className="list-decimal space-y-2 pl-4 text-xs text-[#A3AEBF]">
                  <li>
                    Tap the <strong className="text-[#F2F4F7]">Share</strong> icon in Safari&apos;s
                    toolbar.
                  </li>
                  <li>
                    Scroll down and tap <strong className="text-[#F2F4F7]">Add to Home Screen</strong>.
                  </li>
                  <li>
                    Tap <strong className="text-[#F2F4F7]">Add</strong>, then launch{' '}
                    <strong className="text-[#F2F4F7]">MeshVault</strong> from your Home Screen.
                  </li>
                </ol>
              ) : isAndroid ? (
                <ol className="list-decimal space-y-2 pl-4 text-xs text-[#A3AEBF]">
                  <li>
                    Tap the <strong className="text-[#F2F4F7]">three-dot menu (⋮)</strong> in
                    Chrome or Edge.
                  </li>
                  <li>
                    Tap <strong className="text-[#F2F4F7]">Install app</strong> or{' '}
                    <strong className="text-[#F2F4F7]">Add to Home screen</strong>.
                  </li>
                  <li>
                    If you already installed MeshVault, open it directly from your app drawer.
                  </li>
                </ol>
              ) : (
                <ol className="list-decimal space-y-2 pl-4 text-xs text-[#A3AEBF]">
                  <li>
                    Click the <strong className="text-[#F2F4F7]">install icon</strong> in the right
                    side of your browser address bar, or open the browser menu and select{' '}
                    <strong className="text-[#F2F4F7]">Install MeshVault</strong>.
                  </li>
                  <li>
                    If MeshVault is already installed on this computer, launch it from your OS app
                    launcher or look for the <strong className="text-[#F2F4F7]">Open in app</strong>{' '}
                    icon in the address bar.
                  </li>
                </ol>
              )}
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
              {isInstallable && (
                <button
                  type="button"
                  onClick={() => void handleInstallClick()}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#E2A43B] px-4 py-2.5 text-xs font-semibold text-[#090B0E] hover:bg-[#ECA83E] min-h-[40px]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Install Now</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowInstallModal(false);
                  onDevBypass();
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-[#2A3342] bg-[#161B23] px-4 py-2.5 text-xs font-medium text-[#F2F4F7] hover:bg-[#1E2530] min-h-[40px]"
              >
                <span>Open in Browser (?dev=1)</span>
                <ExternalLink className="h-3.5 w-3.5 text-[#E2A43B]" />
              </button>
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="rounded-xl px-3.5 py-2.5 text-xs font-medium text-[#94A0B2] hover:text-[#F2F4F7] min-h-[40px]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
