import React, { useEffect, useRef, useState } from 'react';
import { KeyRound, Laptop, Lock, QrCode, Shield, Smartphone } from 'lucide-react';
import type {
  AnyDeviceLinkPayload,
  LocalDeviceSecrets,
  SignalingPayload,
  UserIdentitySecrets,
} from '../types/protocol';
import {
  computeUserPublicKeyHash,
  detectDeviceOS,
  generateLocalDevice,
  generateUserIdentity,
  signChallengeEd25519,
  verifyChallengeEd25519,
  verifyDeviceCertificate,
} from '../crypto/pqIdentity';
import {
  DEFAULT_RELAY_URL,
  ensureMasterKey,
  loadLocalVaultIdentity,
  saveLocalVaultIdentity,
  setSetting,
  upsertDevice,
  upsertUser,
} from '../storage/db';
import { BlindSignalingClient } from '../network/signaling';
import { parseInviteInput } from '../utils/inviteLink';
import { QrScannerPanel } from './QrCodeTools';

interface OnboardingProps {
  requiresPassphraseUnlock: boolean;
  onComplete: (identity: UserIdentitySecrets, localDevice: LocalDeviceSecrets) => void;
}

export const Onboarding: React.FC<OnboardingProps> = ({
  requiresPassphraseUnlock,
  onComplete,
}) => {
  const [mode, setMode] = useState<'create' | 'link'>('create');
  const [displayName, setDisplayName] = useState('');
  const [deviceLabel, setDeviceLabel] = useState(() => `${detectDeviceOS()} Device`);
  const [passphrase, setPassphrase] = useState('');
  const [unlockPassphrase, setUnlockPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const linkingSignalingRef = useRef<BlindSignalingClient | null>(null);

  useEffect(() => {
    return () => {
      linkingSignalingRef.current?.destroy();
    };
  }, []);

  const handleUnlockVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockPassphrase) return;
    setBusy(true);
    setError(null);
    try {
      await ensureMasterKey(unlockPassphrase);
      const loaded = await loadLocalVaultIdentity();
      if (!loaded) {
        throw new Error('Vault identity could not be loaded.');
      }
      onComplete(loaded.identity, loaded.localDevice);
    } catch {
      setError('Incorrect local vault passphrase. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim() || !deviceLabel.trim()) return;
    setBusy(true);
    setError(null);
    setStatusMessage('Generating Ed25519 + ML-DSA-65 identity and ML-KEM-768 device keys...');

    try {
      // Allow UI paint before synchronous lattice key generation
      await new Promise((r) => window.setTimeout(r, 40));
      const identity = await generateUserIdentity(displayName.trim());
      const localDevice = await generateLocalDevice(
        identity.userId,
        deviceLabel.trim(),
        identity
      );

      setStatusMessage('Encrypting vault inside local IndexedDB (AES-256-GCM)...');
      await saveLocalVaultIdentity(
        identity,
        localDevice,
        passphrase.trim() || undefined
      );
      await setSetting('signalingUrl', DEFAULT_RELAY_URL);
      await setSetting('strictPqCalls', false);

      onComplete(identity, localDevice);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create post-quantum identity.');
    } finally {
      setBusy(false);
      setStatusMessage(null);
    }
  };

  const handleScannedLinkQR = async (rawText: string) => {
    setError(null);
    setBusy(true);
    setStatusMessage('Verifying signed device link QR...');

    try {
      const parsed = JSON.parse(parseInviteInput(rawText)) as AnyDeviceLinkPayload;
      if (
        !(parsed.v === 2 && parsed.k === 'dl') &&
        !(parsed.v === 1 && parsed.kind === 'device_link')
      ) {
        throw new Error('Not a valid MeshVault Device Link QR payload.');
      }

      const userId = parsed.v === 2 ? parsed.u : parsed.userId;
      const networkSecret = parsed.v === 2 ? parsed.s : parsed.networkSecret;
      const deviceLinkToken = parsed.v === 2 ? parsed.t : parsed.deviceLinkToken;
      const challenge = parsed.v === 2 ? parsed.c : parsed.challenge;
      const ed25519Signature = parsed.v === 2 ? parsed.g : parsed.ed25519Signature;
      const ed25519PublicKey =
        parsed.v === 2 ? parsed.e : parsed.userPublicKeys.ed25519PublicKey;
      const expectedKeyHash =
        parsed.v === 2
          ? parsed.h
          : await computeUserPublicKeyHash(parsed.userPublicKeys);
      const sourceDeviceLabel =
        parsed.v === 2 ? parsed.d : parsed.sourceDeviceLabel;
      const relayUrl =
        (parsed.v === 2 ? parsed.r : parsed.relayUrl) || DEFAULT_RELAY_URL;

      const sigValid = verifyChallengeEd25519(
        challenge,
        ed25519Signature,
        ed25519PublicKey
      );
      if (!sigValid) {
        throw new Error('Cryptographic challenge signature failed verification.');
      }

      const label = deviceLabel.trim() || `${detectDeviceOS()} Device`;
      setStatusMessage('Generating X25519 + ML-KEM-768 sub-keypair for this device...');
      const localDevice = await generateLocalDevice(userId, label);
      const challengeSignature = signChallengeEd25519(
        challenge,
        localDevice.ed25519SecretKey
      );

      linkingSignalingRef.current?.destroy();
      const sig = new BlindSignalingClient(relayUrl);
      linkingSignalingRef.current = sig;
      sig.connect();
      await sig.subscribeSecret(networkSecret);

      setStatusMessage(
        `Waiting for "${sourceDeviceLabel}" to cross-sign this device's certificate...`
      );

      const approved = await new Promise<
        Extract<SignalingPayload, { type: 'device_link_approved' }>
      >((resolve, reject) => {
        let retryInterval = 0;
        let unsubState: (() => void) | null = null;

        const cleanup = () => {
          window.clearTimeout(timeout);
          if (retryInterval) window.clearInterval(retryInterval);
          unsub();
          unsubState?.();
        };

        const timeout = window.setTimeout(() => {
          cleanup();
          reject(
            new Error(
              'Timed out waiting for approval from your primary device. Keep the Link Device QR open on your other device and retry.'
            )
          );
        }, 45_000);

        const unsub = sig.onMessage((payload) => {
          if (
            payload.type === 'device_link_approved' &&
            payload.token === deviceLinkToken &&
            payload.targetDeviceId === localDevice.deviceId
          ) {
            cleanup();
            resolve(payload);
          }
        });

        // Send device registration request immediately on connect and retry every 3s until approved
        const sendReq = () => {
          void sig.publish(networkSecret, {
            type: 'device_link_request',
            token: deviceLinkToken,
            newDeviceId: localDevice.deviceId,
            label: localDevice.label,
            os: localDevice.os,
            x25519PublicKey: localDevice.x25519PublicKey,
            mlKem768PublicKey: localDevice.mlKem768PublicKey,
            ed25519PublicKey: localDevice.ed25519PublicKey,
            challengeSignature,
          });
        };
        unsubState = sig.onStateChange((state) => {
          if (state === 'connected') {
            sendReq();
          }
        });
        sendReq();
        retryInterval = window.setInterval(sendReq, 3000);
      });

      const approvedPubKeys = {
        ed25519PublicKey: approved.identitySecrets.ed25519PublicKey,
        mlDsa65PublicKey: approved.identitySecrets.mlDsa65PublicKey,
      };
      const approvedHash = await computeUserPublicKeyHash(approvedPubKeys);
      if (approvedHash !== expectedKeyHash) {
        throw new Error('Received identity key hash does not match scanned QR commitment.');
      }

      const certOk = await verifyDeviceCertificate(approved.deviceCert, approvedPubKeys);
      if (!certOk) {
        throw new Error('Received invalid cross-signed device certificate.');
      }

      const finalizedDevice: LocalDeviceSecrets = {
        ...localDevice,
        cert: approved.deviceCert,
      };

      await saveLocalVaultIdentity(
        approved.identitySecrets,
        finalizedDevice,
        passphrase.trim() || undefined
      );
      await setSetting('signalingUrl', relayUrl);
      await setSetting('strictPqCalls', false);

      for (const contact of approved.contacts) {
        if (!contact.isSelf) {
          await upsertUser(contact);
        }
      }
      for (const dev of approved.knownDevices) {
        if (dev.deviceId !== finalizedDevice.deviceId) {
          await upsertDevice(dev);
        }
      }

      sig.destroy();
      linkingSignalingRef.current = null;
      onComplete(approved.identitySecrets, finalizedDevice);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Device linking failed.');
    } finally {
      setBusy(false);
      setStatusMessage(null);
    }
  };

  if (requiresPassphraseUnlock) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090B0E] px-4 py-10">
        <div className="w-full max-w-md rounded-2xl border border-[#1E2530] bg-[#11151B] p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#161B23] border border-[#232A35]">
              <Lock className="h-5 w-5 text-[#E2A43B]" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#F2F4F7]">Unlock MeshVault</h1>
              <p className="text-xs text-[#94A0B2]">Enter your local IndexedDB vault passphrase</p>
            </div>
          </div>

          <form onSubmit={handleUnlockVault} className="mt-6 space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#94A0B2]">Vault Passphrase</label>
              <input
                type="password"
                autoFocus
                value={unlockPassphrase}
                onChange={(e) => setUnlockPassphrase(e.target.value)}
                placeholder="Enter passphrase"
                className="mt-1.5 w-full rounded-xl border border-[#232A35] bg-[#090B0E] px-4 py-3 text-sm text-[#F2F4F7] placeholder:text-[#5B6778] focus:border-[#E2A43B] focus:outline-none"
              />
            </div>

            {error && <p className="text-xs text-rose-400">{error}</p>}

            <button
              type="submit"
              disabled={busy || !unlockPassphrase}
              className="w-full rounded-xl bg-[#E2A43B] px-4 py-3 text-sm font-semibold text-[#090B0E] hover:bg-[#ECA83E] disabled:opacity-50 transition-colors min-h-[48px]"
            >
              {busy ? 'Deriving Key (PBKDF2)...' : 'Unlock Local Vault'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#090B0E] px-4 py-10">
      <div className="w-full max-w-4xl grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
        {/* Left Identity Overview Column */}
        <div className="lg:col-span-5 space-y-6 lg:pt-4">
          <div className="flex items-center gap-3">
            <img
              src={`${import.meta.env.BASE_URL}icons/icon.svg`}
              alt="MeshVault emblem"
              className="h-10 w-10 rounded-xl"
            />
            <span className="font-display text-xl font-bold tracking-tight text-[#F2F4F7]">
              MeshVault
            </span>
          </div>

          <div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-[#F2F4F7] leading-tight">
              Initialize your post-quantum vault
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-[#94A0B2]">
              Your identity lives solely inside this device&apos;s encrypted IndexedDB store. No
              accounts, phone numbers, or central servers are ever created.
            </p>
          </div>

          <div className="space-y-4 border-t border-[#1D232D] pt-6 text-xs text-[#94A0B2]">
            <div className="flex items-start gap-3">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-[#E2A43B]" />
              <div>
                <p className="font-medium text-[#F2F4F7]">Ed25519 + ML-DSA-65 Identity</p>
                <p className="mt-0.5 leading-relaxed">
                  Derives your logical User ID and cross-signs each physical device certificate.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Shield className="mt-0.5 h-4 w-4 shrink-0 text-[#E2A43B]" />
              <div>
                <p className="font-medium text-[#F2F4F7]">X25519 + ML-KEM-768 Sessions</p>
                <p className="mt-0.5 leading-relaxed">
                  Per-peer hybrid encapsulation protects every chat message, file, and call signal.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Right Interactive Setup Card */}
        <div className="lg:col-span-7 rounded-2xl border border-[#1E2530] bg-[#11151B] p-6 sm:p-8">
          {/* Interactive Mode Switch */}
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#232A35] bg-[#090B0E] p-1">
            <button
              type="button"
              onClick={() => {
                setMode('create');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-xs font-semibold transition-colors min-h-[42px] whitespace-nowrap ${
                mode === 'create'
                  ? 'bg-[#E2A43B] text-[#090B0E]'
                  : 'text-[#94A0B2] hover:text-[#F2F4F7]'
              }`}
            >
              <Smartphone className="h-4 w-4 shrink-0" />
              <span>Create New Identity</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('link');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-xs font-semibold transition-colors min-h-[42px] whitespace-nowrap ${
                mode === 'link'
                  ? 'bg-[#E2A43B] text-[#090B0E]'
                  : 'text-[#94A0B2] hover:text-[#F2F4F7]'
              }`}
            >
              <QrCode className="h-4 w-4 shrink-0" />
              <span>Link Existing Device</span>
            </button>
          </div>

          {mode === 'create' ? (
            <form onSubmit={handleCreateIdentity} className="mt-6 space-y-5">
              <div>
                <label className="block text-xs font-medium text-[#CBD5E1]">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  maxLength={40}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g., Ritaban"
                  className="mt-1.5 w-full rounded-xl border border-[#232A35] bg-[#090B0E] px-4 py-3 text-sm text-[#F2F4F7] placeholder:text-[#5B6778] focus:border-[#E2A43B] focus:outline-none"
                />
                <p className="mt-1.5 text-xs text-[#6B778C]">
                  Shared with contacts you pair with. Groups all your devices under one name.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#CBD5E1]">
                  This Device Label
                </label>
                <div className="relative mt-1.5">
                  <Laptop className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B778C]" />
                  <input
                    type="text"
                    required
                    maxLength={32}
                    value={deviceLabel}
                    onChange={(e) => setDeviceLabel(e.target.value)}
                    placeholder="e.g., Pixel 7 Pro or MacBook Air"
                    className="w-full rounded-xl border border-[#232A35] bg-[#090B0E] pl-10 pr-4 py-3 text-sm text-[#F2F4F7] placeholder:text-[#5B6778] focus:border-[#E2A43B] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#CBD5E1]">
                  Optional Local Vault Passphrase
                </label>
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Leave blank to use non-exportable Web Crypto key handle"
                  className="mt-1.5 w-full rounded-xl border border-[#232A35] bg-[#090B0E] px-4 py-3 text-sm text-[#F2F4F7] placeholder:text-[#5B6778] focus:border-[#E2A43B] focus:outline-none"
                />
              </div>

              {statusMessage && (
                <p className="text-xs font-medium text-[#E2A43B]">{statusMessage}</p>
              )}
              {error && <p className="text-xs text-rose-400">{error}</p>}

              <button
                type="submit"
                disabled={busy || !displayName.trim() || !deviceLabel.trim()}
                className="w-full rounded-xl bg-[#E2A43B] px-5 py-3.5 text-sm font-semibold text-[#090B0E] hover:bg-[#ECA83E] disabled:opacity-45 disabled:cursor-not-allowed transition-colors min-h-[48px]"
              >
                {busy ? 'Generating Post-Quantum Keys...' : 'Create Encrypted Vault'}
              </button>
            </form>
          ) : (
            <div className="mt-6 space-y-5">
              <div>
                <label className="block text-xs font-medium text-[#CBD5E1]">
                  Label for This Device
                </label>
                <input
                  type="text"
                  maxLength={32}
                  value={deviceLabel}
                  onChange={(e) => setDeviceLabel(e.target.value)}
                  placeholder="e.g., Work Laptop"
                  className="mt-1.5 w-full rounded-xl border border-[#232A35] bg-[#090B0E] px-4 py-3 text-sm text-[#F2F4F7] placeholder:text-[#5B6778] focus:border-[#E2A43B] focus:outline-none"
                />
              </div>

              <p className="text-xs leading-relaxed text-[#94A0B2]">
                On your already-initialized device, open{' '}
                <strong className="text-[#F2F4F7]">Settings → Link My Device</strong> and scan the
                QR code below. Your primary device will cross-sign this device&apos;s certificate
                and sync contacts automatically.
              </p>

              {statusMessage && (
                <div className="rounded-xl border border-[#E2A43B]/30 bg-[#E2A43B]/10 px-4 py-3 text-xs text-[#F2D08A]">
                  {statusMessage}
                </div>
              )}
              {error && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
                  {error}
                </div>
              )}

              <QrScannerPanel
                onResult={(decoded) => void handleScannedLinkQR(decoded)}
                placeholder="Paste the Link My Device signed JSON bundle from your primary device..."
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
