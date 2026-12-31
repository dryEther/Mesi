import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  KeyRound,
  ShieldCheck,
} from 'lucide-react';
import type {
  ContactRecord,
  LocalDeviceSecrets,
  RelayCapabilities,
  UserIdentitySecrets,
} from '../types/protocol';
import {
  createRecoveryPhrase,
  isValidRecoveryPhrase,
  normalizeRecoveryPhrase,
} from '../crypto/seedPhrase';
import {
  computeSafetyNumber,
  deriveUserIdentityFromPhrase,
  generateLocalDevice,
  generateOneTimePrekeyBatch,
  generateSignedPrekey,
} from '../crypto/pqIdentity';
import {
  decryptVaultBackupSnapshot,
  saveAppSettings,
  saveContact,
  saveIdentity,
  saveLocalDevice,
  saveOneTimePrekeys,
  saveSignedPrekey,
  DEFAULT_APP_SETTINGS,
} from '../storage/db';
import {
  checkHandleAvailable,
  downloadEncryptedVaultBackup,
  fetchRelayCapabilities,
  registerAccountAndDevice,
} from '../network/relayClient';
import { enableWebPushForDevice } from '../network/pushManager';
import {
  DEFAULT_PUBLIC_RELAY_URL,
  formatFullHandle,
  isValidHandle,
  normalizeHandle,
  normalizeRelayUrl,
} from '../utils/inviteLink';

interface OnboardingProps {
  onComplete: (
    identity: UserIdentitySecrets,
    device: LocalDeviceSecrets,
    relayCaps: RelayCapabilities | null
  ) => void;
}

function suggestHandleFromName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 24);
}

export const Onboarding: React.FC<OnboardingProps> = ({ onComplete }) => {
  const [mode, setMode] = useState<'create' | 'restore'>('create');
  const [displayName, setDisplayName] = useState('');
  const [handleInput, setHandleInput] = useState('');
  const [handleManuallyEdited, setHandleManuallyEdited] = useState(false);
  const [handleStatus, setHandleStatus] = useState<'idle' | 'available' | 'taken'>('idle');

  // Optional advanced server section (hidden by default so normal users never see it)
  const [showCustomServer, setShowCustomServer] = useState(false);
  const [customRelayInput, setCustomRelayInput] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [relayCaps, setRelayCaps] = useState<RelayCapabilities | null>(null);

  // Restore flow
  const [recoveryPhrase, setRecoveryPhrase] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeRelayUrl = useMemo(() => {
    if (!showCustomServer || !customRelayInput.trim()) return DEFAULT_PUBLIC_RELAY_URL;
    return normalizeRelayUrl(customRelayInput) || '';
  }, [showCustomServer, customRelayInput]);

  // Silently probe relay capabilities in background
  useEffect(() => {
    if (!activeRelayUrl) {
      setRelayCaps(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const caps = await fetchRelayCapabilities(activeRelayUrl);
      if (!cancelled) setRelayCaps(caps);
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeRelayUrl]);

  // Quietly check username availability while typing
  useEffect(() => {
    if (mode !== 'create') return;
    const norm = normalizeHandle(handleInput);
    if (!isValidHandle(norm) || !relayCaps?.reachable || relayCaps.version.startsWith('1.0')) {
      setHandleStatus('idle');
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await checkHandleAvailable(relayCaps.url, norm);
        if (!cancelled) setHandleStatus(res.available ? 'available' : 'taken');
      } catch {
        if (!cancelled) setHandleStatus('idle');
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, handleInput, relayCaps]);

  const handleNameChange = (value: string) => {
    setDisplayName(value);
    if (!handleManuallyEdited && mode === 'create') {
      setHandleInput(suggestHandleFromName(value));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const normHandle = normalizeHandle(handleInput);
    if (!isValidHandle(normHandle)) {
      setError('Choose a username (3–30 letters, numbers, dots, or hyphens).');
      return;
    }
    if (!activeRelayUrl) {
      setError('Enter a valid private server address (starting with https://).');
      return;
    }
    if (mode === 'create' && handleStatus === 'taken') {
      setError(`@${normHandle} is already taken. Try adding a number or dot.`);
      return;
    }

    const phrase =
      mode === 'create'
        ? createRecoveryPhrase(12)
        : normalizeRecoveryPhrase(recoveryPhrase);

    if (mode === 'restore' && !isValidRecoveryPhrase(phrase)) {
      setError('Please enter your valid 12-word or 24-word recovery phrase.');
      return;
    }

    setSubmitting(true);
    try {
      const caps = relayCaps ?? (await fetchRelayCapabilities(activeRelayUrl));
      if (!caps.reachable) {
        throw new Error('Could not connect to the server. Check your internet connection and try again.');
      }
      if (caps.version.startsWith('1.0')) {
        throw new Error(
          'This relay server needs to be updated to v2 (`cd relay && npx wrangler deploy`) before creating an account.'
        );
      }
      if (caps.mode === 'invite-only' && !inviteCode.trim()) {
        setShowCustomServer(true);
        throw new Error('This private server requires an invite code.');
      }

      const identity = await deriveUserIdentityFromPhrase({
        seedPhrase: phrase,
        handle: normHandle,
        homeRelayUrl: activeRelayUrl,
        displayName: displayName.trim() || normHandle,
      });

      const device = await generateLocalDevice(identity);
      const spk = generateSignedPrekey(device);
      const otpks = generateOneTimePrekeyBatch(30);

      await registerAccountAndDevice({
        identity,
        device,
        signedPrekey: spk,
        oneTimePrekeys: otpks,
        inviteCode: inviteCode.trim() || undefined,
      });

      await saveIdentity(identity);
      await saveLocalDevice(device);
      await saveSignedPrekey(spk);
      await saveOneTimePrekeys(otpks);

      // Silently restore backed-up contacts & profile picture when restoring with recovery phrase
      if (mode === 'restore') {
        try {
          const backup = await downloadEncryptedVaultBackup(identity);
          if (backup?.encryptedBlob) {
            const snapshot = await decryptVaultBackupSnapshot(
              identity.vaultBackupKeyB64,
              backup.encryptedBlob
            );
            if (snapshot.avatarDataUrl) {
              identity.avatarDataUrl = snapshot.avatarDataUrl;
              await saveIdentity(identity);
            }
            const myPub = {
              ed25519PublicKey: identity.ed25519PublicKey,
              mlDsa65PublicKey: identity.mlDsa65PublicKey,
            };
            for (const c of snapshot.contacts) {
              const safetyNumber = await computeSafetyNumber(myPub, c.userPublicKeys);
              const contact: ContactRecord = {
                userId: c.userId,
                handle: c.handle,
                homeRelayUrl: c.homeRelayUrl,
                fullHandle: formatFullHandle(c.handle, c.homeRelayUrl),
                displayName: c.displayName,
                avatarDataUrl: c.avatarDataUrl,
                userPublicKeys: c.userPublicKeys,
                safetyNumber,
                verified: c.verified,
                deliveryToken: c.deliveryToken,
                devices: [],
                unreadCount: 0,
                createdAt: Date.now(),
              };
              await saveContact(contact);
            }
          }
        } catch {
          // Continue even if no previous cloud backup exists
        }
      }

      // Smoothly enable notifications if browser & server already support it
      let pushEnabled = false;
      if (caps.pushEnabled && 'Notification' in window && Notification.permission === 'granted') {
        const res = await enableWebPushForDevice({
          homeRelayUrl: identity.homeRelayUrl,
          device,
          vapidPublicKey: caps.vapidPublicKey,
        }).catch(() => ({ enabled: false }));
        pushEnabled = res.enabled;
      }

      await saveAppSettings({
        ...DEFAULT_APP_SETTINGS,
        pushEnabled,
        customRelays: showCustomServer && customRelayInput.trim() ? [activeRelayUrl] : [],
      });

      onComplete(identity, device, caps);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#090B0E] text-[#F3F5F8] flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-md rounded-3xl bg-[#11151B] border border-[#232A35] p-6 sm:p-8 space-y-6">
        <div className="space-y-2 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#171C24] border border-[#232A35] flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6 text-[#E2A43B]" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight pt-1">
            {mode === 'create' ? 'Welcome to MeshVault' : 'Restore Your Account'}
          </h1>
          <p className="text-sm text-[#8C96A6]">
            {mode === 'create'
              ? 'Pick a name and username to start messaging privately.'
              : 'Enter your username and 12-word recovery phrase.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'create' && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#8C96A6]">Your Name</label>
              <input
                type="text"
                autoFocus
                value={displayName}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="e.g. Maya Patel"
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-sm text-[#F3F5F8] placeholder:text-[#5B6575]"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-[#8C96A6]">Username</label>
              {mode === 'create' && handleStatus === 'available' && (
                <span className="text-xs text-[#34C77B] font-medium">Available</span>
              )}
              {mode === 'create' && handleStatus === 'taken' && (
                <span className="text-xs text-[#E85D5D] font-medium">Already taken</span>
              )}
            </div>
            <div className="relative flex items-center">
              <span className="absolute left-4 text-sm text-[#8C96A6] font-mono">@</span>
              <input
                type="text"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={handleInput}
                onChange={(e) => {
                  setHandleManuallyEdited(true);
                  setHandleInput(e.target.value.replace(/[^a-zA-Z0-9._-]/g, ''));
                }}
                placeholder="maya.patel"
                className="w-full min-h-[48px] pl-9 pr-4 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-sm font-mono text-[#F3F5F8] placeholder:text-[#5B6575]"
              />
            </div>
          </div>

          {mode === 'restore' && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#8C96A6]">
                12-Word Recovery Phrase
              </label>
              <textarea
                rows={3}
                value={recoveryPhrase}
                onChange={(e) => setRecoveryPhrase(e.target.value)}
                placeholder="Enter your 12 words separated by spaces"
                className="w-full p-3.5 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-sm font-mono resize-none placeholder:text-[#5B6575]"
              />
            </div>
          )}

          {/* Optional Private Family / College / Company Server — collapsed by default */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowCustomServer((v) => !v)}
              className="w-full min-h-[40px] px-1 flex items-center justify-between text-xs text-[#8C96A6] hover:text-[#F3F5F8] transition-colors cursor-pointer"
            >
              <span>Using a private family, school, or team server?</span>
              {showCustomServer ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>

            {showCustomServer && (
              <div className="mt-2 p-3.5 rounded-2xl bg-[#090B0E] border border-[#232A35] space-y-2.5">
                <input
                  type="url"
                  value={customRelayInput}
                  onChange={(e) => setCustomRelayInput(e.target.value)}
                  placeholder="https://relay.your-group.workers.dev"
                  className="w-full min-h-[44px] px-3 rounded-xl bg-[#11151B] border border-[#232A35] focus:border-[#E2A43B] outline-none text-xs font-mono text-[#F3F5F8] placeholder:text-[#5B6575]"
                />
                {(relayCaps?.mode === 'invite-only' || inviteCode) && (
                  <input
                    type="password"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="Group invite code"
                    className="w-full min-h-[44px] px-3 rounded-xl bg-[#11151B] border border-[#232A35] focus:border-[#E2A43B] outline-none text-xs text-[#F3F5F8] placeholder:text-[#5B6575]"
                  />
                )}
              </div>
            )}
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-[#E85D5D]/10 border border-[#E85D5D]/30 text-xs text-[#F8A5A5] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[48px] rounded-xl bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
          >
            <span>
              {submitting
                ? 'Setting up...'
                : mode === 'create'
                  ? 'Get Started'
                  : 'Restore Account'}
            </span>
            {!submitting && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>

        <div className="pt-2 border-t border-[#232A35] text-center">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setMode(mode === 'create' ? 'restore' : 'create');
            }}
            className="min-h-[44px] px-3 text-xs font-medium text-[#8C96A6] hover:text-[#F3F5F8] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-[#E2A43B]" />
            <span>
              {mode === 'create'
                ? 'Already have a recovery phrase? Restore account'
                : 'New here? Create a new account'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
