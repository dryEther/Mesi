import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileArchive,
  KeyRound,
  QrCode,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { SiloLogo } from './SiloLogo';
import type {
  ContactRecord,
  EncryptedVaultArchiveV1,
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
import { decryptDeviceLinkToken, isDeviceLinkToken } from '../crypto/deviceLink';
import { decryptVaultArchive } from '../crypto/vaultLock';
import {
  DEFAULT_APP_SETTINGS,
  decryptVaultBackupSnapshot,
  importFullVaultData,
  saveAppSettings,
  saveContact,
  saveIdentity,
  saveLocalDevice,
  saveOneTimePrekeys,
  saveSignedPrekey,
  type FullVaultArchiveData,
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
  onOpenHelp?: () => void;
  notice?: string | null;
  onDismissNotice?: () => void;
}

function suggestHandleFromName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 24);
}

export const Onboarding: React.FC<OnboardingProps> = ({
  onComplete,
  onOpenHelp,
  notice,
  onDismissNotice,
}) => {
  const [mode, setMode] = useState<'create' | 'signin'>('create');
  const [signInMethod, setSignInMethod] = useState<'phrase' | 'backup' | 'qr'>('phrase');

  // Post-signup 12-word recovery phrase confirmation card
  const [createdSession, setCreatedSession] = useState<{
    identity: UserIdentitySecrets;
    device: LocalDeviceSecrets;
    caps: RelayCapabilities | null;
  } | null>(null);
  const [copiedPhrase, setCopiedPhrase] = useState(false);

  // Create / Phrase Sign-in fields
  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle] = useState('');
  const [handleTouched, setHandleTouched] = useState(false);
  const [recoveryPhrase, setRecoveryPhrase] = useState('');

  // QR Device Linking fields
  const [linkTokenInput, setLinkTokenInput] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [scanningQr, setScanningQr] = useState(false);
  const scannerRef = useRef<Html5Qrcode | null>(null);

  // Optional backup file during sign-in (or primary file in 'backup' sign-in mode)
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const [pendingBackupFile, setPendingBackupFile] = useState<{
    name: string;
    archive: EncryptedVaultArchiveV1;
  } | null>(null);
  const [backupFilePass, setBackupFilePass] = useState('');

  // Advanced private server
  const [showCustomServer, setShowCustomServer] = useState(false);
  const [customRelayInput, setCustomRelayInput] = useState('');
  const [inviteCode, setInviteCode] = useState('');

  const [relayCaps, setRelayCaps] = useState<RelayCapabilities | null>(null);
  const [checkingHandle, setCheckingHandle] = useState(false);
  const [handleAvailable, setHandleAvailable] = useState<boolean | null>(null);
  const [handleNote, setHandleNote] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeRelayUrl = useMemo(() => {
    if (!showCustomServer || !customRelayInput.trim()) return DEFAULT_PUBLIC_RELAY_URL;
    return normalizeRelayUrl(customRelayInput) || '';
  }, [showCustomServer, customRelayInput]);

  useEffect(() => {
    if (!activeRelayUrl) {
      setRelayCaps(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const caps = await fetchRelayCapabilities(activeRelayUrl);
      if (!cancelled) setRelayCaps(caps);
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeRelayUrl]);

  useEffect(() => {
    if (mode !== 'create') return;
    const norm = normalizeHandle(handle);
    if (!norm || !activeRelayUrl || !isValidHandle(norm)) {
      setHandleAvailable(null);
      setHandleNote(null);
      return;
    }
    let cancelled = false;
    setCheckingHandle(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await checkHandleAvailable(activeRelayUrl, norm);
        if (!cancelled) {
          setHandleAvailable(res.available);
          setHandleNote(res.available ? 'Available' : res.reason || 'Already taken');
        }
      } catch {
        if (!cancelled) {
          setHandleAvailable(null);
          setHandleNote(null);
        }
      } finally {
        if (!cancelled) setCheckingHandle(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [handle, activeRelayUrl, mode]);

  const stopScanner = async () => {
    if (scannerRef.current) {
      try {
        await scannerRef.current.stop();
        await scannerRef.current.clear();
      } catch {
        // Ignore stop error
      }
      scannerRef.current = null;
    }
    setScanningQr(false);
  };

  useEffect(() => {
    return () => {
      void stopScanner();
    };
  }, []);

  const startQrScanner = async () => {
    setError(null);
    setScanningQr(true);
    window.setTimeout(async () => {
      try {
        const scanner = new Html5Qrcode('mv-link-qr-scanner');
        scannerRef.current = scanner;
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 220, height: 220 } },
          (decodedText) => {
            if (isDeviceLinkToken(decodedText)) {
              setLinkTokenInput(decodedText.trim());
              void stopScanner();
            }
          },
          () => {}
        );
      } catch {
        setScanningQr(false);
        setError('Camera access was blocked. Copy and paste the Link Code from your other device instead.');
      }
    }, 80);
  };

  const handleNameChange = (val: string) => {
    setDisplayName(val);
    if (!handleTouched && mode === 'create') {
      setHandle(suggestHandleFromName(val));
    }
  };

  const handleSelectBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as EncryptedVaultArchiveV1;
      if (parsed.format !== 'meshvault-archive' || parsed.v !== 1) {
        throw new Error('Please choose a valid Silo .mvault backup file.');
      }
      setPendingBackupFile({ name: file.name, archive: parsed });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read backup file.');
    }
  };

  const completeSignInOrCreate = async (params: {
    phrase: string;
    normHandle: string;
    resolvedName: string;
    relayUrl: string;
    isRestore: boolean;
    preDecryptedArchive?: FullVaultArchiveData;
  }) => {
    const caps =
      params.relayUrl === activeRelayUrl && relayCaps
        ? relayCaps
        : await fetchRelayCapabilities(params.relayUrl);
    if (!caps.reachable) {
      throw new Error('Could not connect to the server. Check your internet connection and try again.');
    }
    if (caps.mode === 'invite-only' && !inviteCode.trim()) {
      setShowCustomServer(true);
      throw new Error('This private server requires an invite code.');
    }

    const identity = await deriveUserIdentityFromPhrase({
      seedPhrase: params.phrase,
      handle: params.normHandle,
      homeRelayUrl: params.relayUrl,
      displayName: params.resolvedName || params.normHandle,
    });

    if (params.preDecryptedArchive?.account?.avatarDataUrl) {
      identity.avatarDataUrl = params.preDecryptedArchive.account.avatarDataUrl;
    }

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

    // Restore contacts & profile photo automatically when signing in on a reinstalled/new device
    if (params.isRestore) {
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
        // Continue cleanly even if no server contact backup exists yet
      }

      if (params.preDecryptedArchive) {
        await importFullVaultData(params.preDecryptedArchive);
      } else if (pendingBackupFile) {
        const pass =
          pendingBackupFile.archive.keyMode === 'recovery-phrase'
            ? identity.seedPhrase
            : backupFilePass.trim();
        const data = await decryptVaultArchive<FullVaultArchiveData>(
          pass,
          pendingBackupFile.archive
        );
        await importFullVaultData(data);
      }
    }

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
    });

    if (!params.isRestore) {
      // Show 12-word recovery phrase backup card so the user can always sign back in after reinstalling
      setCreatedSession({ identity, device, caps });
      return;
    }

    onComplete(identity, device, caps);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (mode === 'signin' && signInMethod === 'qr') {
        if (!linkTokenInput.trim()) {
          throw new Error('Scan the QR code or paste the Link Code from your other device.');
        }
        const linked = await decryptDeviceLinkToken(linkTokenInput, pairingCode);
        await completeSignInOrCreate({
          phrase: linked.seedPhrase,
          normHandle: normalizeHandle(linked.handle),
          resolvedName: linked.displayName,
          relayUrl: linked.homeRelayUrl,
          isRestore: true,
        });
        return;
      }

      if (mode === 'signin' && signInMethod === 'backup') {
        if (!pendingBackupFile) {
          throw new Error('Choose your .mvault backup file first.');
        }
        const usesPhrase = pendingBackupFile.archive.keyMode === 'recovery-phrase';
        const secret = usesPhrase
          ? normalizeRecoveryPhrase(recoveryPhrase)
          : backupFilePass.trim();
        if (usesPhrase && !isValidRecoveryPhrase(secret)) {
          throw new Error('This backup uses your 12-word recovery phrase to unlock.');
        }
        if (!usesPhrase && secret.length < 6) {
          throw new Error('Enter the backup password you created for this file.');
        }
        const archiveData = await decryptVaultArchive<FullVaultArchiveData>(
          secret,
          pendingBackupFile.archive
        );
        if (!archiveData.account?.seedPhrase || !archiveData.account?.handle) {
          throw new Error(
            'This older backup file only contains chats. Switch to the 12-Word Phrase tab and attach this file below to restore.'
          );
        }
        await completeSignInOrCreate({
          phrase: archiveData.account.seedPhrase,
          normHandle: normalizeHandle(archiveData.account.handle),
          resolvedName: archiveData.account.displayName || archiveData.account.handle,
          relayUrl: archiveData.account.homeRelayUrl || DEFAULT_PUBLIC_RELAY_URL,
          isRestore: true,
          preDecryptedArchive: archiveData,
        });
        return;
      }

      const normHandle = normalizeHandle(handle);
      if (!isValidHandle(normHandle)) {
        throw new Error('Username must be 3–28 lowercase letters, numbers, dots, or dashes.');
      }
      if (mode === 'create' && !displayName.trim()) {
        throw new Error('Please enter your name.');
      }
      if (!activeRelayUrl) {
        throw new Error('Enter a valid private server address starting with https://.');
      }

      const phrase =
        mode === 'create'
          ? createRecoveryPhrase(12)
          : normalizeRecoveryPhrase(recoveryPhrase);

      if (mode === 'signin' && !isValidRecoveryPhrase(phrase)) {
        throw new Error('Please enter your valid 12-word recovery phrase.');
      }

      if (
        mode === 'signin' &&
        pendingBackupFile &&
        pendingBackupFile.archive.keyMode !== 'recovery-phrase' &&
        backupFilePass.trim().length < 6
      ) {
        throw new Error('Enter the password for your backup file.');
      }

      await completeSignInOrCreate({
        phrase,
        normHandle,
        resolvedName: displayName.trim() || normHandle,
        relayUrl: activeRelayUrl,
        isRestore: mode === 'signin',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadRecoveryCard = () => {
    if (!createdSession) return;
    const { identity } = createdSession;
    const text = [
      'Silo Account Recovery Card',
      'Keep this file private and safe. Anyone with these 12 words can sign in to your account.',
      '',
      `Username: @${identity.handle}`,
      `Server: ${identity.homeRelayUrl}`,
      `12-Word Recovery Phrase:`,
      identity.seedPhrase,
    ].join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `silo-recovery-${identity.handle}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  if (createdSession) {
    const words = createdSession.identity.seedPhrase.split(' ');
    return (
      <div className="min-h-[100dvh] bg-[var(--mv-bg)] text-[var(--mv-text)] flex flex-col justify-center px-4 py-6 pt-safe pb-safe">
        <div className="w-full max-w-md mx-auto rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-5 sm:p-6 space-y-5 shadow-sm mv-sheet-spring-in">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[var(--mv-accent-soft)] flex items-center justify-center shrink-0">
              <KeyRound className="w-5 h-5 text-[var(--mv-accent)]" />
            </div>
            <div className="space-y-1">
              <h2 className="text-lg font-bold">Save your 12-word recovery phrase</h2>
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                If you ever delete and reinstall Silo or switch phones, you will need these 12 words (or an encrypted backup file) to sign back in to{' '}
                <strong className="text-[var(--mv-text)]">@{createdSession.identity.handle}</strong>.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 p-3 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)]">
            {words.map((word, idx) => (
              <div
                key={idx}
                className="px-2 py-1.5 rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] flex items-center gap-1.5 text-xs font-mono"
              >
                <span className="text-[10px] text-[var(--mv-text-muted)] tabular-nums">
                  {idx + 1}.
                </span>
                <span className="text-[var(--mv-text)] font-medium truncate">{word}</span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard
                  .writeText(createdSession.identity.seedPhrase)
                  .catch(() => {});
                setCopiedPhrase(true);
                window.setTimeout(() => setCopiedPhrase(false), 1800);
              }}
              className="min-h-[44px] px-3 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-xs font-semibold text-[var(--mv-text)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {copiedPhrase ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[var(--mv-success)]" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                  <span>Copy Words</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleDownloadRecoveryCard}
              className="min-h-[44px] px-3 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-xs font-semibold text-[var(--mv-text)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
              <span>Save Card</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              onComplete(
                createdSession.identity,
                createdSession.device,
                createdSession.caps
              )
            }
            className="w-full min-h-[50px] rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] font-semibold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
          >
            <span>I&apos;ve Saved It · Continue to Chats</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-[var(--mv-bg)] text-[var(--mv-text)] flex flex-col justify-center px-4 py-6 pt-safe pb-safe">
      <div className="w-full max-w-md mx-auto space-y-6">
        {/* Brand Header */}
        <div className="text-center space-y-3">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] flex items-center justify-center shadow-sm">
            <SiloLogo className="w-8 h-8 text-[var(--mv-text)]" />
          </div>
          <div className="space-y-1">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Silo</h1>
            <p className="text-sm text-[var(--mv-text-muted)]">
              {mode === 'create'
                ? 'Private messaging that stays locked on your device.'
                : 'Sign in on this device with a QR code or your 12-word phrase.'}
            </p>
          </div>
        </div>

        {notice && (
          <div className="rounded-2xl bg-[var(--mv-danger-soft)] border border-[var(--mv-danger)]/35 p-3.5 flex items-start gap-2.5 text-xs text-[var(--mv-danger)]">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="flex-1 leading-relaxed">{notice}</div>
            {onDismissNotice && (
              <button
                type="button"
                onClick={onDismissNotice}
                className="text-[11px] font-semibold underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {/* Main Card */}
        <form
          onSubmit={handleSubmit}
          className="rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-5 sm:p-6 space-y-4 shadow-sm"
        >
          {/* Mode Switcher */}
          <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-[var(--mv-surface-2)]">
            <button
              type="button"
              onClick={() => {
                void stopScanner();
                setMode('create');
                setError(null);
              }}
              className={`min-h-[42px] rounded-xl text-sm font-semibold transition cursor-pointer ${
                mode === 'create'
                  ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] shadow-sm'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`min-h-[42px] rounded-xl text-sm font-semibold transition cursor-pointer ${
                mode === 'signin'
                  ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] shadow-sm'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
              }`}
            >
              Sign In
            </button>
          </div>

          {/* SIGN IN METHOD TABS */}
          {mode === 'signin' && (
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void stopScanner();
                  setSignInMethod('phrase');
                  setError(null);
                }}
                className={`min-h-[42px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1 transition cursor-pointer ${
                  signInMethod === 'phrase'
                    ? 'bg-[var(--mv-accent-soft)] border-[var(--mv-accent)]/50 text-[var(--mv-accent)]'
                    : 'bg-[var(--mv-bg)] border-[var(--mv-border)] text-[var(--mv-text-muted)]'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5 shrink-0" />
                <span>12 Words</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void stopScanner();
                  setSignInMethod('backup');
                  setError(null);
                }}
                className={`min-h-[42px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1 transition cursor-pointer ${
                  signInMethod === 'backup'
                    ? 'bg-[var(--mv-accent-soft)] border-[var(--mv-accent)]/50 text-[var(--mv-accent)]'
                    : 'bg-[var(--mv-bg)] border-[var(--mv-border)] text-[var(--mv-text-muted)]'
                }`}
              >
                <FileArchive className="w-3.5 h-3.5 shrink-0" />
                <span>Backup</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSignInMethod('qr');
                  setError(null);
                }}
                className={`min-h-[42px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1 transition cursor-pointer ${
                  signInMethod === 'qr'
                    ? 'bg-[var(--mv-accent-soft)] border-[var(--mv-accent)]/50 text-[var(--mv-accent)]'
                    : 'bg-[var(--mv-bg)] border-[var(--mv-border)] text-[var(--mv-text-muted)]'
                }`}
              >
                <QrCode className="w-3.5 h-3.5 shrink-0" />
                <span>Scan QR</span>
              </button>
            </div>
          )}

          {/* SIGN IN VIA .MVAULT BACKUP FILE */}
          {mode === 'signin' && signInMethod === 'backup' ? (
            <div className="space-y-3.5">
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                Reinstalled the app? Choose your latest <strong className="text-[var(--mv-text)]">.mvault</strong> backup file to restore your account, contacts, and full chat history in one step.
              </p>

              <input
                ref={backupFileRef}
                type="file"
                accept=".mvault,application/json,application/octet-stream"
                onChange={(e) => void handleSelectBackupFile(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => backupFileRef.current?.click()}
                className="w-full min-h-[50px] px-4 rounded-xl bg-[var(--mv-bg)] hover:bg-[var(--mv-surface-2)] border border-dashed border-[var(--mv-border)] text-xs font-medium text-[var(--mv-text)] flex items-center justify-center gap-2 cursor-pointer"
              >
                {pendingBackupFile ? (
                  <>
                    <Check className="w-4 h-4 text-[var(--mv-success)]" />
                    <span className="truncate">{pendingBackupFile.name}</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4 text-[var(--mv-accent)]" />
                    <span>Choose .mvault Backup File</span>
                  </>
                )}
              </button>

              {pendingBackupFile &&
                (pendingBackupFile.archive.keyMode === 'recovery-phrase' ? (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--mv-text-muted)]">
                      12-Word Recovery Phrase (to unlock backup)
                    </label>
                    <textarea
                      rows={3}
                      value={recoveryPhrase}
                      onChange={(e) => setRecoveryPhrase(e.target.value)}
                      placeholder="Enter your 12 words separated by spaces"
                      className="w-full p-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm font-mono text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)] resize-none"
                    />
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--mv-text-muted)]">
                      Backup File Password
                    </label>
                    <input
                      type="password"
                      value={backupFilePass}
                      onChange={(e) => setBackupFilePass(e.target.value)}
                      placeholder="Enter the password for this backup"
                      className="w-full min-h-[48px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm text-[var(--mv-text)]"
                    />
                  </div>
                ))}
            </div>
          ) : mode === 'signin' && signInMethod === 'qr' ? (
            <div className="space-y-3.5">
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                On your existing device, open <strong className="text-[var(--mv-text)]">Settings → Link Another Device</strong>, then scan the QR code or paste the Link Code below.
              </p>

              {!scanningQr ? (
                <button
                  type="button"
                  onClick={() => void startQrScanner()}
                  className="w-full min-h-[48px] rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-sm font-semibold text-[var(--mv-text)] flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-[var(--mv-accent)]" />
                  <span>{linkTokenInput ? 'QR Scanned · Scan Again' : 'Open Camera to Scan QR'}</span>
                </button>
              ) : (
                <div className="space-y-2">
                  <div
                    id="mv-link-qr-scanner"
                    className="w-full rounded-2xl overflow-hidden border border-[var(--mv-border)]"
                  />
                  <button
                    type="button"
                    onClick={() => void stopScanner()}
                    className="w-full min-h-[42px] rounded-xl bg-[var(--mv-surface-2)] text-xs font-medium text-[var(--mv-text-muted)] cursor-pointer"
                  >
                    Cancel Camera
                  </button>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--mv-text-muted)]">
                  Or paste Link Code
                </label>
                <input
                  type="text"
                  value={linkTokenInput}
                  onChange={(e) => setLinkTokenInput(e.target.value)}
                  placeholder="mvlink1:..."
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-xs font-mono text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--mv-text-muted)]">
                  6-Digit Confirmation Code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={7}
                  value={pairingCode}
                  onChange={(e) => setPairingCode(e.target.value)}
                  placeholder="123 456"
                  className="w-full min-h-[48px] px-4 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-center text-lg font-mono tracking-[0.2em] text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)] placeholder:tracking-normal"
                />
              </div>
            </div>
          ) : (
            /* CREATE ACCOUNT OR 12-WORD PHRASE SIGN-IN */
            <div className="space-y-3.5">
              {mode === 'create' && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--mv-text-muted)]">
                    Your Name
                  </label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => handleNameChange(e.target.value)}
                    placeholder="e.g. Maya Patel"
                    autoComplete="name"
                    className="w-full min-h-[48px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-medium text-[var(--mv-text-muted)]">Username</label>
                  {mode === 'create' && (
                    <span
                      className={
                        checkingHandle
                          ? 'text-[var(--mv-text-muted)]'
                          : handleAvailable === true
                            ? 'text-[var(--mv-success)] font-medium'
                            : handleAvailable === false
                              ? 'text-[var(--mv-danger)] font-medium'
                              : 'text-[var(--mv-text-muted)]'
                      }
                    >
                      {checkingHandle ? 'Checking…' : handleNote || ''}
                    </span>
                  )}
                </div>
                <div className="flex items-center rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus-within:border-[var(--mv-accent)] px-3.5">
                  <span className="text-[var(--mv-text-muted)] font-mono text-sm select-none">@</span>
                  <input
                    type="text"
                    value={handle}
                    onChange={(e) => {
                      setHandleTouched(true);
                      setHandle(e.target.value.toLowerCase());
                    }}
                    placeholder="maya.patel"
                    autoCapitalize="none"
                    autoCorrect="off"
                    className="flex-1 min-h-[48px] bg-transparent pl-1.5 outline-none text-sm font-mono text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
                  />
                </div>
              </div>

              {mode === 'signin' && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--mv-text-muted)] flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                    <span>12-Word Recovery Phrase</span>
                  </label>
                  <textarea
                    rows={3}
                    value={recoveryPhrase}
                    onChange={(e) => setRecoveryPhrase(e.target.value)}
                    placeholder="Enter your 12 words separated by spaces"
                    className="w-full p-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm font-mono text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)] resize-none"
                  />
                </div>
              )}

              {/* Optional Custom Server (tucked cleanly away) */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowCustomServer((v) => !v)}
                  className="text-xs text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Use a custom server</span>
                  {showCustomServer ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
                {showCustomServer && (
                  <div className="mt-2.5 space-y-2 p-3 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)]">
                    <input
                      type="url"
                      value={customRelayInput}
                      onChange={(e) => setCustomRelayInput(e.target.value)}
                      placeholder="https://server.your-group.workers.dev"
                      className="w-full min-h-[44px] px-3 rounded-lg bg-[var(--mv-surface)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-xs font-mono text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
                    />
                    <input
                      type="text"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      placeholder="Server invite code (if required)"
                      className="w-full min-h-[44px] px-3 rounded-lg bg-[var(--mv-surface)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-xs text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Optional .mvault Backup File Restore during Phrase or QR Sign In */}
          {mode === 'signin' && signInMethod !== 'backup' && (
            <div className="pt-1 border-t border-[var(--mv-border)]/70 space-y-2">
              <input
                ref={backupFileRef}
                type="file"
                accept=".mvault,application/json,application/octet-stream"
                onChange={(e) => void handleSelectBackupFile(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => backupFileRef.current?.click()}
                className="w-full min-h-[42px] px-3 rounded-xl bg-[var(--mv-bg)] hover:bg-[var(--mv-surface-2)] border border-dashed border-[var(--mv-border)] text-xs text-[var(--mv-text-muted)] flex items-center justify-center gap-2 cursor-pointer"
              >
                {pendingBackupFile ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[var(--mv-success)]" />
                    <span className="text-[var(--mv-text)] truncate">
                      Restore chats from {pendingBackupFile.name}
                    </span>
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                    <span>Optional: Include .mvault backup file</span>
                  </>
                )}
              </button>
              {pendingBackupFile &&
                pendingBackupFile.archive.keyMode !== 'recovery-phrase' && (
                  <input
                    type="password"
                    value={backupFilePass}
                    onChange={(e) => setBackupFilePass(e.target.value)}
                    placeholder="Backup file password"
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-xs text-[var(--mv-text)]"
                  />
                )}
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-[var(--mv-danger-soft)] border border-[var(--mv-danger)]/30 text-xs text-[var(--mv-danger)] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || (mode === 'create' && handleAvailable === false)}
            className="w-full min-h-[50px] rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] disabled:opacity-50 text-[var(--mv-accent-text)] font-semibold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
          >
            <span>
              {submitting
                ? mode === 'create'
                  ? 'Creating Account…'
                  : 'Signing In…'
                : mode === 'create'
                  ? 'Create Account'
                  : signInMethod === 'qr'
                    ? 'Link This Device'
                    : signInMethod === 'backup'
                      ? 'Restore from Backup'
                      : 'Sign In & Restore'}
            </span>
            {!submitting && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>

        {/* Bottom Help & Privacy Footer */}
        <div className="flex flex-col items-center gap-2.5 text-center">
          <p className="text-xs text-[var(--mv-text-muted)]">
            No phone number · No ads · Encrypted on your device
          </p>
          {onOpenHelp && (
            <button
              type="button"
              onClick={onOpenHelp}
              className="min-h-[40px] px-3.5 rounded-xl text-xs font-medium text-[var(--mv-accent)] hover:bg-[var(--mv-accent-soft)] inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>How Silo works · User Guide</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
