import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BookOpen,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  Copy,
  Download,
  Eye,
  EyeOff,
  Fingerprint,
  FolderOpen,
  FolderSync,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import type {
  BackupSchedule,
  ContactRecord,
  EncryptedVaultArchiveV1,
  LinkedDeviceSummary,
  LocalDeviceSecrets,
  MessageTextSize,
  RelayCapabilities,
  UserIdentitySecrets,
  VaultLockConfig,
} from '../types/protocol';
import {
  disableBiometricUnlock,
  disablePinWrappedVault,
  enableBiometricUnlock,
  enableOrUpdatePinWrappedVault,
  encryptVaultBackupSnapshot,
  importFullVaultData,
  type FullVaultArchiveData,
  type LocalAppSettings,
} from '../storage/db';
import { decryptVaultArchive } from '../crypto/vaultLock';
import { isBiometricUnlockSupported } from '../crypto/biometricUnlock';
import {
  disconnectBackupFolder,
  downloadEncryptedBackupFile,
  getBackupFolderStatus,
  isFolderPickerSupported,
  pickBackupFolder,
  requestSavedFolderPermission,
  writeEncryptedBackupToFolder,
  type FolderPermissionStatus,
} from '../storage/folderBackup';
import {
  listLinkedDevicesOnRelay,
  revokeLinkedDeviceOnRelay,
  updateRelayPrivacySettings,
  uploadEncryptedVaultBackup,
} from '../network/relayClient';
import { disableWebPushForDevice, enableWebPushForDevice } from '../network/pushManager';
import { splitRecoveryWords } from '../crypto/seedPhrase';
import { formatFullHandle, getRelayHost } from '../utils/inviteLink';
import { cropAndCompressAvatar } from '../utils/mediaHelpers';
import {
  compressWallpaperImage,
  getChatWallpaperStyle,
  getMessageTextSizeClass,
  WALLPAPER_PRESETS,
} from '../data/wallpapers';
import {
  ACCENT_PRESETS,
  BUBBLE_RADIUS_PRESETS,
  clampBubbleRadius,
  DEFAULT_ACCENT_COLOR,
  DEFAULT_BUBBLE_RADIUS,
  DEFAULT_CUSTOM_ACCENT_HEX,
  MAX_BUBBLE_RADIUS,
  MIN_BUBBLE_RADIUS,
  normalizeHexColor,
} from '../data/appearance';
import { triggerHaptic } from '../utils/haptics';
import type { ThemePreference } from '../hooks/useTheme';
import { Avatar } from './Avatar';

interface SettingsViewProps {
  identity: UserIdentitySecrets;
  localDevice: LocalDeviceSecrets;
  contacts: ContactRecord[];
  relayCaps: RelayCapabilities | null;
  settings: LocalAppSettings;
  vaultLockConfig: VaultLockConfig | null;
  themePreference: ThemePreference;
  focusSection?: 'vault-pin' | 'backups' | null;
  onClearFocusSection?: () => void;
  onChangeTheme: (next: ThemePreference) => void;
  onUpdateSettings: (next: LocalAppSettings) => Promise<void>;
  onUpdateVaultLock: (next: VaultLockConfig | null) => Promise<void>;
  onLockNow: () => void;
  onOpenLinkDevice: () => void;
  onOpenHelp: () => void;
  onUpdateAvatar: (avatarDataUrl: string | undefined) => Promise<void>;
  onRefreshRelay: () => Promise<void>;
  onArchiveImported: () => Promise<void>;
  onCheckAppUpdate: () => Promise<void>;
  updateCheckStatus: string;
  onWipeVault: (opts?: { releaseUsernameOnRelay?: boolean }) => Promise<void>;
}

const AUTO_LOCK_OPTIONS = [
  { label: 'When hidden', ms: 0 },
  { label: '1 min', ms: 60_000 },
  { label: '5 min', ms: 300_000 },
  { label: '15 min', ms: 900_000 },
  { label: 'Manual', ms: -1 },
];

const SCHEDULE_OPTIONS: Array<{ value: BackupSchedule; label: string }> = [
  { value: '6h', label: 'Every 6h' },
  { value: '24h', label: 'Daily' },
  { value: '7d', label: 'Weekly' },
];

const KEEP_OPTIONS: Array<3 | 5 | 10> = [3, 5, 10];

function formatBackupTime(ts?: number): string {
  if (!ts) return 'Not backed up yet';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return `Today at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  identity,
  localDevice,
  contacts,
  relayCaps,
  settings,
  vaultLockConfig,
  themePreference,
  focusSection,
  onClearFocusSection,
  onChangeTheme,
  onUpdateSettings,
  onUpdateVaultLock,
  onLockNow,
  onOpenLinkDevice,
  onOpenHelp,
  onUpdateAvatar,
  onRefreshRelay,
  onArchiveImported,
  onCheckAppUpdate,
  updateCheckStatus,
  onWipeVault,
}) => {
  const [showPhrase, setShowPhrase] = useState(false);
  const [copiedPhrase, setCopiedPhrase] = useState(false);
  const [copiedHandle, setCopiedHandle] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushNote, setPushNote] = useState<string | null>(null);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [releaseUsername, setReleaseUsername] = useState(false);
  const [wipeBusy, setWipeBusy] = useState(false);
  const [wipeError, setWipeError] = useState<string | null>(null);

  // Vault PIN & Theft Protection state
  const [showPinSetup, setShowPinSetup] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [duressPinInput, setDuressPinInput] = useState('');
  const [autoLockMs, setAutoLockMs] = useState<number>(vaultLockConfig?.autoLockMs ?? 300_000);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinNote, setPinNote] = useState<string | null>(null);

  // Biometric unlock state
  const [bioSupported, setBioSupported] = useState(false);
  const [showBioPrompt, setShowBioPrompt] = useState(false);
  const [bioCurrentPin, setBioCurrentPin] = useState('');
  const [bioBusy, setBioBusy] = useState(false);
  const [bioNote, setBioNote] = useState<string | null>(null);

  // Linked Devices management state
  const [linkedDevices, setLinkedDevices] = useState<LinkedDeviceSummary[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesNote, setDevicesNote] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // Custom wallpaper upload ref
  const wallpaperInputRef = useRef<HTMLInputElement | null>(null);
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const [wallpaperNote, setWallpaperNote] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void isBiometricUnlockSupported().then((ok) => {
      if (active) setBioSupported(ok);
    });
    return () => {
      active = false;
    };
  }, []);

  const refreshLinkedDevices = async () => {
    setDevicesLoading(true);
    setDevicesNote(null);
    try {
      const res = await listLinkedDevicesOnRelay(identity);
      if (res.unsupportedByRelay) {
        setLinkedDevices([
          {
            mailboxId: localDevice.mailboxId,
            deviceId: localDevice.deviceId,
            label: localDevice.cert.label,
            platform: localDevice.cert.os,
            updatedAt: localDevice.cert.issuedAt,
          },
        ]);
        setDevicesNote(
          'Redeploy the latest relay worker to view and revoke other linked devices remotely.'
        );
      } else {
        setLinkedDevices(res.devices);
      }
    } catch (err) {
      setDevicesNote(err instanceof Error ? err.message : 'Could not load linked devices.');
    } finally {
      setDevicesLoading(false);
    }
  };

  useEffect(() => {
    void refreshLinkedDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity.userId, identity.homeRelayUrl]);

  // Folder Backup & Archive Restore state
  const [folderStatus, setFolderStatus] = useState<FolderPermissionStatus>(
    isFolderPickerSupported() ? 'not-set' : 'unsupported'
  );
  const [folderName, setFolderName] = useState<string | undefined>(
    settings.folderBackup.folderName
  );
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderNote, setFolderNote] = useState<string | null>(null);
  const [customBackupPass, setCustomBackupPass] = useState('');
  const [importPass, setImportPass] = useState('');
  const [importPendingFile, setImportPendingFile] = useState<{
    name: string;
    archive: EncryptedVaultArchiveV1;
  } | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveNote, setArchiveNote] = useState<string | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const archiveInputRef = useRef<HTMLInputElement | null>(null);
  const pinSectionRef = useRef<HTMLElement | null>(null);
  const backupSectionRef = useRef<HTMLElement | null>(null);

  const fullHandle = formatFullHandle(identity.handle, identity.homeRelayUrl);
  const words = splitRecoveryWords(identity.seedPhrase);
  const folderSupported = isFolderPickerSupported();

  const refreshFolderStatus = async () => {
    const res = await getBackupFolderStatus();
    setFolderStatus(res.status);
    if (res.folderName) setFolderName(res.folderName);
  };

  useEffect(() => {
    void refreshFolderStatus();
  }, []);

  useEffect(() => {
    if (!focusSection) return;
    if (focusSection === 'vault-pin') {
      setShowPinSetup(true);
      pinSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (focusSection === 'backups') {
      backupSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    onClearFocusSection?.();
  }, [focusSection, onClearFocusSection]);

  const handleTogglePush = async () => {
    setPushBusy(true);
    setPushNote(null);
    try {
      if (settings.pushEnabled) {
        await disableWebPushForDevice(identity.homeRelayUrl, localDevice);
        await onUpdateSettings({ ...settings, pushEnabled: false });
        setPushNote('Background notifications turned off.');
      } else {
        const res = await enableWebPushForDevice({
          homeRelayUrl: identity.homeRelayUrl,
          device: localDevice,
          vapidPublicKey: relayCaps?.vapidPublicKey ?? null,
        });
        if (res.enabled) {
          await onUpdateSettings({ ...settings, pushEnabled: true });
          setPushNote('Notifications are active — you will be alerted even when closed.');
        } else {
          setPushNote(res.reason || 'Could not enable notifications on this browser.');
        }
      }
    } catch (err) {
      setPushNote(err instanceof Error ? err.message : 'Notification setup failed.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleToggleDiscoverable = async () => {
    setPrivacyBusy(true);
    try {
      const next = !settings.allowUsernameSearch;
      await updateRelayPrivacySettings({ identity, discoverable: next });
      await onUpdateSettings({ ...settings, allowUsernameSearch: next });
    } finally {
      setPrivacyBusy(false);
    }
  };

  const handleSyncContactsToCloud = async () => {
    setBackupBusy(true);
    setBackupNote(null);
    try {
      const encryptedBlob = await encryptVaultBackupSnapshot(identity, contacts);
      await uploadEncryptedVaultBackup(identity, encryptedBlob);
      const now = Date.now();
      await onUpdateSettings({ ...settings, lastBackupAt: now });
      setBackupNote('Encrypted contacts synced for your other devices.');
    } catch (err) {
      setBackupNote(err instanceof Error ? err.message : 'Could not sync right now.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleSaveVaultLock = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinBusy(true);
    setPinNote(null);
    try {
      const cfg = await enableOrUpdatePinWrappedVault({
        pin: pinInput,
        duressPin: duressPinInput || undefined,
        autoLockMs,
        displayNameHint: identity.displayName,
      });
      await onUpdateVaultLock(cfg);
      setPinInput('');
      setDuressPinInput('');
      setShowPinSetup(false);
      setPinNote(
        cfg.duressPinHashB64
          ? 'Local encryption locked with your Vault PIN · Emergency Wipe PIN armed.'
          : 'Local storage is now locked with your Vault PIN against device theft.'
      );
    } catch (err) {
      setPinNote(err instanceof Error ? err.message : 'Could not save Vault PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleDisableVaultLock = async () => {
    setPinBusy(true);
    setPinNote(null);
    try {
      await disablePinWrappedVault();
      await onUpdateVaultLock(null);
      setShowPinSetup(false);
      setPinNote('Vault PIN removed.');
    } catch (err) {
      setPinNote(err instanceof Error ? err.message : 'Could not disable Vault PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleChooseFolder = async () => {
    setFolderBusy(true);
    setFolderNote(null);
    try {
      const picked = await pickBackupFolder();
      setFolderName(picked.folderName);
      setFolderStatus('granted');
      const nextFb = {
        ...settings.folderBackup,
        enabled: true,
        folderName: picked.folderName,
      };
      // Write an immediate first backup into the chosen folder!
      const written = await writeEncryptedBackupToFolder({
        identity,
        config: nextFb,
        customPassword:
          nextFb.encryptionMode === 'custom-password' ? customBackupPass : undefined,
        requestPermissionIfNeeded: true,
      });
      await onUpdateSettings({
        ...settings,
        folderBackup: {
          ...nextFb,
          lastAutoBackupAt: written.writtenAt,
          lastAutoBackupFile: written.fileName,
        },
      });
      setFolderNote(`Saved ${written.fileName} into "${picked.folderName}". Automatic backups are on.`);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setFolderNote(err instanceof Error ? err.message : 'Could not choose folder.');
      }
    } finally {
      setFolderBusy(false);
    }
  };

  const handleBackupNow = async () => {
    setFolderBusy(true);
    setFolderNote(null);
    try {
      if (folderSupported && folderStatus !== 'not-set' && settings.folderBackup.enabled) {
        const written = await writeEncryptedBackupToFolder({
          identity,
          config: settings.folderBackup,
          customPassword:
            settings.folderBackup.encryptionMode === 'custom-password'
              ? customBackupPass
              : undefined,
          requestPermissionIfNeeded: true,
        });
        setFolderStatus('granted');
        await onUpdateSettings({
          ...settings,
          folderBackup: {
            ...settings.folderBackup,
            lastAutoBackupAt: written.writtenAt,
            lastAutoBackupFile: written.fileName,
          },
        });
        setFolderNote(`Backed up cleanly (${written.fileName}).`);
      } else {
        const res = await downloadEncryptedBackupFile({
          identity,
          encryptionMode: settings.folderBackup.encryptionMode,
          customPassword:
            settings.folderBackup.encryptionMode === 'custom-password'
              ? customBackupPass
              : undefined,
        });
        await onUpdateSettings({
          ...settings,
          folderBackup: {
            ...settings.folderBackup,
            lastAutoBackupAt: res.writtenAt,
            lastAutoBackupFile: res.fileName,
          },
        });
        setFolderNote(`Downloaded encrypted backup (${res.fileName}).`);
      }
    } catch (err) {
      setFolderNote(err instanceof Error ? err.message : 'Backup failed.');
    } finally {
      setFolderBusy(false);
    }
  };

  const handleAllowFolderPermission = async () => {
    setFolderBusy(true);
    setFolderNote(null);
    try {
      const ok = await requestSavedFolderPermission();
      await refreshFolderStatus();
      if (ok) {
        await handleBackupNow();
      } else {
        setFolderNote('Permission was declined. Tap Choose Folder to pick another location.');
      }
    } finally {
      setFolderBusy(false);
    }
  };

  const handleDisconnectFolder = async () => {
    await disconnectBackupFolder();
    setFolderName(undefined);
    setFolderStatus(folderSupported ? 'not-set' : 'unsupported');
    await onUpdateSettings({
      ...settings,
      folderBackup: {
        ...settings.folderBackup,
        enabled: false,
        folderName: undefined,
      },
    });
    setFolderNote('Disconnected automatic backup folder.');
  };

  const handleSelectRestoreArchive = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setArchiveNote(null);
    try {
      const parsed = JSON.parse(await file.text()) as EncryptedVaultArchiveV1;
      if (parsed.format !== 'meshvault-archive' || parsed.v !== 1) {
        throw new Error('Please select a valid .mvault backup file.');
      }
      // If encrypted with recovery phrase, unlock & restore immediately!
      if (parsed.keyMode === 'recovery-phrase') {
        setArchiveBusy(true);
        const restored = await decryptVaultArchive<FullVaultArchiveData>(
          identity.seedPhrase,
          parsed
        );
        const stats = await importFullVaultData(restored);
        await onArchiveImported();
        setArchiveNote(
          `Restored ${stats.messagesImported} messages, ${stats.contactsImported} contacts, and ${stats.groupsImported} groups.`
        );
        setArchiveBusy(false);
      } else {
        setImportPendingFile({ name: file.name, archive: parsed });
      }
    } catch (err) {
      setArchiveBusy(false);
      setArchiveNote(err instanceof Error ? err.message : 'Could not read backup file.');
    }
  };

  const handleUnlockPasswordArchive = async () => {
    if (!importPendingFile) return;
    setArchiveBusy(true);
    setArchiveNote(null);
    try {
      const restored = await decryptVaultArchive<FullVaultArchiveData>(
        importPass,
        importPendingFile.archive
      );
      const stats = await importFullVaultData(restored);
      await onArchiveImported();
      setImportPendingFile(null);
      setImportPass('');
      setArchiveNote(
        `Restored ${stats.messagesImported} messages, ${stats.contactsImported} contacts, and ${stats.groupsImported} groups.`
      );
    } catch (err) {
      setArchiveNote(err instanceof Error ? err.message : 'Incorrect backup password.');
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAvatarBusy(true);
    try {
      const dataUrl = await cropAndCompressAvatar(file);
      await onUpdateAvatar(dataUrl);
    } finally {
      setAvatarBusy(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 pb-24 lg:pb-10">
      <div className="max-w-2xl mx-auto space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[var(--mv-text)]">Settings</h1>
            <p className="text-xs text-[var(--mv-text-muted)]">
              Appearance, theft protection, automatic backups &amp; linked devices
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenHelp}
            className="min-h-[42px] px-3.5 rounded-xl bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-xs font-semibold text-[var(--mv-text)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <BookOpen className="w-4 h-4 text-[var(--mv-accent)]" />
            <span>Help Guide</span>
          </button>
        </div>

        {/* Profile & Multi-Device Linking Card */}
        <section className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-3.5">
            <div className="relative shrink-0">
              <Avatar
                name={identity.displayName}
                avatarDataUrl={identity.avatarDataUrl}
                size="xl"
              />
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarSelected}
                className="hidden"
              />
              <button
                type="button"
                disabled={avatarBusy}
                onClick={() => avatarInputRef.current?.click()}
                aria-label="Change profile photo"
                className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] flex items-center justify-center shadow-sm cursor-pointer"
              >
                <Camera className="w-4 h-4" />
              </button>
            </div>

            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-base font-bold text-[var(--mv-text)] truncate">
                {identity.displayName}
              </div>
              <div className="text-xs font-mono text-[var(--mv-text-muted)] truncate">
                @{identity.handle}
              </div>
              {identity.avatarDataUrl && (
                <button
                  type="button"
                  onClick={() => void onUpdateAvatar(undefined)}
                  className="text-[11px] text-[var(--mv-text-muted)] hover:text-[var(--mv-danger)] cursor-pointer"
                >
                  Remove photo
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(fullHandle).catch(() => {});
                setCopiedHandle(true);
                window.setTimeout(() => setCopiedHandle(false), 1800);
              }}
              aria-label="Copy username"
              className="min-h-[42px] px-3 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-medium text-[var(--mv-text)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              {copiedHandle ? (
                <Check className="w-3.5 h-3.5 text-[var(--mv-success)]" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
              )}
              <span className="hidden sm:inline">{copiedHandle ? 'Copied' : 'Copy'}</span>
            </button>
          </div>

          <div className="pt-3 border-t border-[var(--mv-border)] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-[var(--mv-text)] flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-[var(--mv-accent)]" />
                  <span>Linked Devices</span>
                </div>
                <p className="text-xs text-[var(--mv-text-muted)]">
                  Link another phone or laptop with a QR code, or revoke a lost device anytime.
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={devicesLoading}
                  onClick={() => void refreshLinkedDevices()}
                  aria-label="Refresh linked devices"
                  className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] inline-flex items-center justify-center cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${devicesLoading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={onOpenLinkDevice}
                  className="min-h-[44px] px-4 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] text-xs font-semibold inline-flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
                >
                  <Smartphone className="w-4 h-4" />
                  <span>Link Device</span>
                </button>
              </div>
            </div>

            {devicesNote && (
              <div className="text-xs text-[var(--mv-text-muted)] leading-relaxed">{devicesNote}</div>
            )}

            {linkedDevices.length > 0 && (
              <div className="divide-y divide-[var(--mv-border)] rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] overflow-hidden">
                {linkedDevices.map((dev) => {
                  const isCurrent =
                    dev.mailboxId.toLowerCase() === localDevice.mailboxId.toLowerCase();
                  const isConfirming = confirmRevokeId === dev.mailboxId;
                  const isRevoking = revokingId === dev.mailboxId;
                  return (
                    <div
                      key={dev.mailboxId}
                      className="px-3.5 py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--mv-text)] truncate">
                          {dev.label || (isCurrent ? localDevice.cert.label : `Device ${dev.deviceId.slice(0, 6)}`)}
                          {isCurrent ? ' · This device' : ''}
                        </div>
                        <div className="text-[11px] text-[var(--mv-text-muted)] truncate">
                          {(dev.platform || (isCurrent ? localDevice.cert.os : 'Linked device'))} · Active{' '}
                          {formatBackupTime(dev.updatedAt)}
                        </div>
                      </div>
                      {!isCurrent && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isConfirming ? (
                            <>
                              <button
                                type="button"
                                disabled={isRevoking}
                                onClick={async () => {
                                  setRevokingId(dev.mailboxId);
                                  setDevicesNote(null);
                                  try {
                                    const res = await revokeLinkedDeviceOnRelay(
                                      identity,
                                      dev.mailboxId
                                    );
                                    if (res.unsupportedByRelay) {
                                      setDevicesNote(
                                        'This relay server needs to be updated to support single-device revocation.'
                                      );
                                    } else {
                                      setLinkedDevices(res.devices);
                                      setDevicesNote(
                                        'Device revoked. Its mailbox was purged and it will wipe automatically.'
                                      );
                                    }
                                  } catch (err) {
                                    setDevicesNote(
                                      err instanceof Error
                                        ? err.message
                                        : 'Could not revoke device.'
                                    );
                                  } finally {
                                    setRevokingId(null);
                                    setConfirmRevokeId(null);
                                  }
                                }}
                                className="min-h-[36px] px-3 rounded-lg bg-[var(--mv-danger)] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-60"
                              >
                                {isRevoking ? 'Revoking…' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                disabled={isRevoking}
                                onClick={() => setConfirmRevokeId(null)}
                                className="min-h-[36px] px-2.5 rounded-lg bg-[var(--mv-surface-2)] text-[var(--mv-text)] text-[11px] font-medium cursor-pointer"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(dev.mailboxId)}
                              className="min-h-[36px] px-3 rounded-lg bg-[var(--mv-danger-soft)] text-[var(--mv-danger)] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <LogOut className="w-3.5 h-3.5" />
                              <span>Revoke</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Appearance (Theme, Text Size & Chat Wallpaper) */}
        <section className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-4 sm:p-5 space-y-4">
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-[var(--mv-text)]">Appearance</div>
            <p className="text-xs text-[var(--mv-text-muted)]">
              Theme, message text size, and custom chat wallpapers.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[var(--mv-surface-2)]">
            {(
              [
                { id: 'system', label: 'System', Icon: Monitor },
                { id: 'light', label: 'Light', Icon: Sun },
                { id: 'dark', label: 'Dark', Icon: Moon },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = themePreference === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onChangeTheme(id)}
                  className={`min-h-[42px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                    active
                      ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] shadow-sm'
                      : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Message Text Size */}
          <div className="pt-3 border-t border-[var(--mv-border)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[var(--mv-text)] flex items-center gap-1.5">
                <Type className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                <span>Message Text Size</span>
              </div>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--mv-surface-2)]">
                {(
                  [
                    { id: 'small', label: 'Small' },
                    { id: 'medium', label: 'Normal' },
                    { id: 'large', label: 'Large' },
                  ] as Array<{ id: MessageTextSize; label: string }>
                ).map(({ id, label }) => {
                  const active = (settings.textSize || 'medium') === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => void onUpdateSettings({ ...settings, textSize: id })}
                      className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        active
                          ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] shadow-sm'
                          : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] p-3 flex justify-end">
              <div
                className={`px-3.5 py-2 rounded-[var(--mv-bubble-radius)] rounded-br-[var(--mv-bubble-tail-radius)] bg-[var(--mv-bubble-me)] border border-[var(--mv-bubble-me-border)] text-[var(--mv-text)] ${getMessageTextSizeClass(
                  settings.textSize || 'medium'
                )}`}
              >
                Preview: Messages look clear and comfortable at this size.
              </div>
            </div>
          </div>

          {/* Chat Wallpaper */}
          <div className="pt-3 border-t border-[var(--mv-border)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[var(--mv-text)] flex items-center gap-1.5">
                <ImageIcon className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                <span>Chat Wallpaper</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={wallpaperInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setWallpaperBusy(true);
                    setWallpaperNote(null);
                    try {
                      const dataUrl = await compressWallpaperImage(file);
                      await onUpdateSettings({
                        ...settings,
                        chatWallpaper: 'custom',
                        customWallpaperDataUrl: dataUrl,
                      });
                      setWallpaperNote('Custom photo wallpaper saved.');
                    } catch (err) {
                      setWallpaperNote(
                        err instanceof Error ? err.message : 'Could not set wallpaper photo.'
                      );
                    } finally {
                      setWallpaperBusy(false);
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={wallpaperBusy}
                  onClick={() => wallpaperInputRef.current?.click()}
                  className="min-h-[34px] px-3 rounded-lg bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-semibold text-[var(--mv-text)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{wallpaperBusy ? 'Saving…' : 'Custom Photo'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {WALLPAPER_PRESETS.map((preset) => {
                const active = (settings.chatWallpaper || 'default') === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      void onUpdateSettings({ ...settings, chatWallpaper: preset.id })
                    }
                    className={`rounded-xl p-1.5 border text-left transition cursor-pointer ${
                      active
                        ? 'border-[var(--mv-accent)] ring-1 ring-[var(--mv-accent)]'
                        : 'border-[var(--mv-border)] hover:border-[var(--mv-text-subtle)]'
                    }`}
                  >
                    <div
                      className="h-12 rounded-lg border border-[var(--mv-border)]/60"
                      style={preset.swatchStyle}
                    />
                    <div className="mt-1.5 text-[11px] font-medium text-[var(--mv-text)] truncate text-center">
                      {preset.name}
                    </div>
                  </button>
                );
              })}
            </div>

            {settings.customWallpaperDataUrl && (
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--mv-text-muted)]">
                <span>
                  {settings.chatWallpaper === 'custom'
                    ? 'Using your custom photo wallpaper'
                    : 'Custom photo saved'}
                </span>
                <div className="flex items-center gap-2">
                  {settings.chatWallpaper !== 'custom' && (
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateSettings({ ...settings, chatWallpaper: 'custom' })
                      }
                      className="text-[var(--mv-accent)] font-semibold cursor-pointer"
                    >
                      Use Photo
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdateSettings({
                        ...settings,
                        chatWallpaper: 'default',
                        customWallpaperDataUrl: undefined,
                      })
                    }
                    className="text-[var(--mv-danger)] font-medium cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              </div>
            )}

            {wallpaperNote && (
              <div className="text-xs text-[var(--mv-accent)]">{wallpaperNote}</div>
            )}
          </div>
        </section>

        {/* Chat Style: Custom Color Accents & Bubble Corner Radii */}
        {(() => {
          const activeAccent = settings.accentColor || DEFAULT_ACCENT_COLOR;
          const activeCustomHex = normalizeHexColor(
            settings.customAccentHex || DEFAULT_CUSTOM_ACCENT_HEX
          );
          const activeRadius = clampBubbleRadius(settings.bubbleRadius ?? DEFAULT_BUBBLE_RADIUS);
          const isCustomized =
            activeAccent !== DEFAULT_ACCENT_COLOR || activeRadius !== DEFAULT_BUBBLE_RADIUS;

          return (
            <section className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-4 sm:p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-sm font-semibold text-[var(--mv-text)] flex items-center gap-1.5">
                    <Palette className="w-4 h-4 text-[var(--mv-accent)]" />
                    <span>Chat Style &amp; Accent</span>
                  </div>
                  <p className="text-xs text-[var(--mv-text-muted)]">
                    Customize your accent color and message bubble corner radius.
                  </p>
                </div>
                {isCustomized && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      void onUpdateSettings({
                        ...settings,
                        accentColor: DEFAULT_ACCENT_COLOR,
                        bubbleRadius: DEFAULT_BUBBLE_RADIUS,
                      });
                    }}
                    className="min-h-[34px] px-2.5 rounded-lg bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-semibold text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>

              {/* Live Two-Bubble Chat Preview */}
              <div
                className="rounded-xl border border-[var(--mv-border)] p-3.5 space-y-2.5 overflow-hidden"
                style={getChatWallpaperStyle(
                  settings.chatWallpaper || 'default',
                  settings.customWallpaperDataUrl
                )}
              >
                <div className="flex justify-start">
                  <div
                    className={`max-w-[82%] px-3.5 py-2 rounded-[var(--mv-bubble-radius)] rounded-bl-[var(--mv-bubble-tail-radius)] bg-[var(--mv-bubble-peer)] border border-[var(--mv-bubble-peer-border)] text-[var(--mv-text)] shadow-xs transition-[border-radius] duration-150 ${getMessageTextSizeClass(
                      settings.textSize || 'medium'
                    )}`}
                  >
                    <p>Hey! How does this corner shape feel?</p>
                    <div className="mt-0.5 text-[10px] text-[var(--mv-text-subtle)] font-mono">
                      10:24 AM
                    </div>
                  </div>
                </div>
                <div className="flex justify-end">
                  <div
                    className={`max-w-[82%] px-3.5 py-2 rounded-[var(--mv-bubble-radius)] rounded-br-[var(--mv-bubble-tail-radius)] bg-[var(--mv-bubble-me)] border border-[var(--mv-bubble-me-border)] text-[var(--mv-text)] shadow-xs transition-[border-radius,background-color,border-color] duration-150 ${getMessageTextSizeClass(
                      settings.textSize || 'medium'
                    )}`}
                  >
                    <p>Super crisp — love the new accent tint!</p>
                    <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-[var(--mv-text-subtle)] font-mono">
                      <span>10:25 AM</span>
                      <CheckCheck className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                    </div>
                  </div>
                </div>
              </div>

              {/* Color Accent Picker */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--mv-text)]">Accent Color</span>
                  <span className="text-[11px] font-mono text-[var(--mv-text-muted)] uppercase">
                    {activeAccent === 'custom'
                      ? activeCustomHex
                      : ACCENT_PRESETS.find((p) => p.id === activeAccent)?.name || 'Amber'}
                  </span>
                </div>

                <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
                  {ACCENT_PRESETS.map((preset) => {
                    const selected = activeAccent === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-label={`Accent color: ${preset.name}`}
                        aria-pressed={selected}
                        onClick={() => {
                          triggerHaptic('light');
                          void onUpdateSettings({ ...settings, accentColor: preset.id });
                        }}
                        className={`min-h-[58px] rounded-xl p-1.5 border flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                          selected
                            ? 'border-[var(--mv-accent)] bg-[var(--mv-accent-soft)]'
                            : 'border-[var(--mv-border)] bg-[var(--mv-bg)]/50 hover:border-[var(--mv-text-subtle)]'
                        }`}
                      >
                        <span
                          className="w-6 h-6 rounded-full flex items-center justify-center shadow-xs border border-black/10"
                          style={{ backgroundColor: preset.swatchHex }}
                        >
                          {selected && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                        </span>
                        <span className="text-[10px] font-medium text-[var(--mv-text-secondary)] truncate max-w-full">
                          {preset.name}
                        </span>
                      </button>
                    );
                  })}

                  {/* Custom Hex Color Picker */}
                  <label
                    aria-label="Pick custom accent color"
                    className={`relative min-h-[58px] rounded-xl p-1.5 border flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                      activeAccent === 'custom'
                        ? 'border-[var(--mv-accent)] bg-[var(--mv-accent-soft)]'
                        : 'border-[var(--mv-border)] bg-[var(--mv-bg)]/50 hover:border-[var(--mv-text-subtle)]'
                    }`}
                  >
                    <input
                      type="color"
                      value={activeCustomHex}
                      onChange={(e) => {
                        const nextHex = normalizeHexColor(e.target.value);
                        void onUpdateSettings({
                          ...settings,
                          accentColor: 'custom',
                          customAccentHex: nextHex,
                        });
                      }}
                      className="sr-only"
                    />
                    <span
                      className="w-6 h-6 rounded-full flex items-center justify-center shadow-xs border border-black/15"
                      style={{
                        background:
                          activeAccent === 'custom'
                            ? activeCustomHex
                            : 'conic-gradient(#f43f5e, #f59e0b, #10b981, #0ea5e9, #6366f1, #ec4899, #f43f5e)',
                      }}
                    >
                      {activeAccent === 'custom' && (
                        <Check className="w-3.5 h-3.5 text-white drop-shadow stroke-[3]" />
                      )}
                    </span>
                    <span className="text-[10px] font-medium text-[var(--mv-text-secondary)]">
                      Custom
                    </span>
                  </label>
                </div>
              </div>

              {/* Bubble Corner Radius */}
              <div className="pt-3 border-t border-[var(--mv-border)] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--mv-text)]">
                    Bubble Corner Radius
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[var(--mv-accent)] font-semibold">
                    {activeRadius}px
                  </span>
                </div>

                {/* Preset Buttons */}
                <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[var(--mv-surface-2)]">
                  {BUBBLE_RADIUS_PRESETS.map((preset) => {
                    const selected = activeRadius === preset.px;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          void onUpdateSettings({ ...settings, bubbleRadius: preset.px });
                        }}
                        className={`min-h-[38px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                          selected
                            ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] shadow-sm'
                            : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
                        }`}
                      >
                        <span
                          className="w-3.5 h-3.5 border-2 border-current opacity-80 shrink-0"
                          style={{
                            borderRadius: `${Math.min(7, Math.max(2, Math.round(preset.px / 3)))}px`,
                          }}
                        />
                        <span>{preset.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Precision Slider */}
                <div className="flex items-center gap-3">
                  <span className="text-[11px] font-mono text-[var(--mv-text-subtle)] shrink-0">
                    {MIN_BUBBLE_RADIUS}px
                  </span>
                  <input
                    type="range"
                    aria-label="Bubble corner radius in pixels"
                    min={MIN_BUBBLE_RADIUS}
                    max={MAX_BUBBLE_RADIUS}
                    step={1}
                    value={activeRadius}
                    onChange={(e) => {
                      const nextRadius = clampBubbleRadius(Number(e.target.value));
                      void onUpdateSettings({ ...settings, bubbleRadius: nextRadius });
                    }}
                    className="flex-1 h-2 rounded-lg appearance-none bg-[var(--mv-surface-2)] accent-[var(--mv-accent)] cursor-pointer"
                  />
                  <span className="text-[11px] font-mono text-[var(--mv-text-subtle)] shrink-0">
                    {MAX_BUBBLE_RADIUS}px
                  </span>
                </div>
              </div>
            </section>
          );
        })()}

        {/* Vault PIN & Device-Theft Protection */}
        <section
          ref={pinSectionRef}
          className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-4 sm:p-5 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[var(--mv-text)] flex items-center gap-2">
                <Lock className="w-4 h-4 text-[var(--mv-accent)]" />
                <span>Vault PIN &amp; Theft Protection</span>
              </div>
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                {vaultLockConfig?.enabled
                  ? `Local storage locked with your PIN · Auto-lock: ${
                      AUTO_LOCK_OPTIONS.find((o) => o.ms === vaultLockConfig.autoLockMs)?.label ||
                      '5 min'
                    }${vaultLockConfig.biometric?.enabled ? ' · Biometrics on' : ''}${
                      vaultLockConfig.duressPinHashB64 ? ' · Emergency Wipe armed' : ''
                    }`
                  : 'Locks your local database encryption key with a PIN so messages stay unreadable if your device is stolen.'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {vaultLockConfig?.enabled && (
                <button
                  type="button"
                  onClick={onLockNow}
                  className="min-h-[42px] px-3 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] text-xs font-semibold cursor-pointer"
                >
                  Lock Now
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowPinSetup((v) => !v)}
                className="min-h-[42px] px-3.5 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-semibold text-[var(--mv-text)] cursor-pointer"
              >
                {vaultLockConfig?.enabled ? 'Change' : 'Set PIN'}
              </button>
            </div>
          </div>

          {vaultLockConfig?.enabled && vaultLockConfig.wrappedDek && (
            <div className="flex items-center gap-2 text-xs text-[var(--mv-success)]">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Encryption key clears from memory whenever locked or closed.</span>
            </div>
          )}

          {/* Face ID / Fingerprint Biometric Unlock */}
          {vaultLockConfig?.enabled && vaultLockConfig.wrappedDek && (
            <div className="pt-3 border-t border-[var(--mv-border)] space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[var(--mv-text)] flex items-center gap-1.5">
                    <Fingerprint className="w-4 h-4 text-[var(--mv-accent)]" />
                    <span>Face ID / Fingerprint Unlock</span>
                  </div>
                  <p className="text-[11px] text-[var(--mv-text-muted)] leading-relaxed">
                    {vaultLockConfig.biometric?.enabled
                      ? 'Enabled. Unlock quickly with biometrics, or use your Vault PIN anytime.'
                      : bioSupported
                        ? 'Unlock your encrypted vault with Face ID, Touch ID, or Fingerprint instead of typing your PIN every time.'
                        : 'Set up a device screen lock (Face ID, Touch ID, or Fingerprint) to use biometric unlock in this browser.'}
                  </p>
                </div>

                {vaultLockConfig.biometric?.enabled ? (
                  <button
                    type="button"
                    disabled={bioBusy}
                    onClick={async () => {
                      setBioBusy(true);
                      setBioNote(null);
                      try {
                        const updated = await disableBiometricUnlock();
                        await onUpdateVaultLock(updated);
                        setBioNote('Biometric unlock disabled. Your Vault PIN remains active.');
                      } finally {
                        setBioBusy(false);
                      }
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-semibold text-[var(--mv-text)] shrink-0 cursor-pointer"
                  >
                    {bioBusy ? 'Turning off…' : 'Turn Off'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!bioSupported || bioBusy}
                    onClick={() => {
                      setShowBioPrompt((v) => !v);
                      setBioNote(null);
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] disabled:opacity-45 text-[var(--mv-accent-text)] text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    Enable
                  </button>
                )}
              </div>

              {showBioPrompt && !vaultLockConfig.biometric?.enabled && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!bioCurrentPin.trim() || bioBusy) return;
                    setBioBusy(true);
                    setBioNote(null);
                    try {
                      const updated = await enableBiometricUnlock({
                        currentPin: bioCurrentPin,
                        userId: identity.userId,
                        displayName: identity.displayName,
                      });
                      await onUpdateVaultLock(updated);
                      setBioCurrentPin('');
                      setShowBioPrompt(false);
                      setBioNote('Face ID / Fingerprint unlock is now enabled.');
                    } catch (err) {
                      setBioNote(
                        err instanceof Error
                          ? err.message
                          : 'Could not enable biometric unlock.'
                      );
                    } finally {
                      setBioBusy(false);
                    }
                  }}
                  className="flex flex-col sm:flex-row gap-2 pt-1"
                >
                  <input
                    type="password"
                    value={bioCurrentPin}
                    onChange={(e) => setBioCurrentPin(e.target.value)}
                    placeholder="Enter current Vault PIN to confirm"
                    className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm font-mono text-[var(--mv-text)]"
                  />
                  <button
                    type="submit"
                    disabled={bioBusy || !bioCurrentPin.trim()}
                    className="min-h-[44px] px-4 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] disabled:opacity-50 text-[var(--mv-accent-text)] text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    {bioBusy ? 'Verifying…' : 'Set Up Biometrics'}
                  </button>
                </form>
              )}

              {bioNote && <div className="text-xs text-[var(--mv-accent)]">{bioNote}</div>}
            </div>
          )}

          {pinNote && <div className="text-xs text-[var(--mv-accent)]">{pinNote}</div>}

          {showPinSetup && (
            <form
              onSubmit={handleSaveVaultLock}
              className="pt-3 border-t border-[var(--mv-border)] space-y-3.5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--mv-text-muted)]">
                    Vault PIN or Passphrase
                  </label>
                  <input
                    type="password"
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="At least 4 characters"
                    className="w-full min-h-[46px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm font-mono text-[var(--mv-text)]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--mv-danger)] inline-flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>Optional Emergency Wipe PIN</span>
                  </label>
                  <input
                    type="password"
                    value={duressPinInput}
                    onChange={(e) => setDuressPinInput(e.target.value)}
                    placeholder="Silently wipes app if entered"
                    className="w-full min-h-[46px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-danger)] outline-none text-sm font-mono text-[var(--mv-text)]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-medium text-[var(--mv-text-muted)]">Auto-Lock After</div>
                <div className="flex flex-wrap gap-1.5">
                  {AUTO_LOCK_OPTIONS.map((opt) => (
                    <button
                      key={opt.ms}
                      type="button"
                      onClick={() => setAutoLockMs(opt.ms)}
                      className={`min-h-[38px] px-3 rounded-xl text-xs font-medium cursor-pointer ${
                        autoLockMs === opt.ms
                          ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)] font-semibold'
                          : 'bg-[var(--mv-surface-2)] text-[var(--mv-text-secondary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                {vaultLockConfig?.enabled ? (
                  <button
                    type="button"
                    disabled={pinBusy}
                    onClick={() => void handleDisableVaultLock()}
                    className="text-xs font-medium text-[var(--mv-danger)] hover:underline cursor-pointer"
                  >
                    Turn Off Vault PIN
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="submit"
                  disabled={pinBusy || pinInput.trim().length < 4}
                  className="min-h-[44px] px-4 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {pinBusy ? 'Locking Local Data…' : 'Save & Encrypt Local Data'}
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Automatic Encrypted Folder Backups & Restore */}
        <section
          ref={backupSectionRef}
          className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[var(--mv-text)] flex items-center gap-2">
                <FolderSync className="w-4 h-4 text-[var(--mv-accent)]" />
                <span>Automatic Encrypted Backups</span>
              </div>
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                Automatically saves encrypted <span className="font-mono">.mvault</span> backups to a folder you choose (works great with Google Drive, iCloud Drive, OneDrive, or a local folder).
              </p>
            </div>
          </div>

          {/* Folder Status & Actions */}
          <div className="p-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] space-y-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-[var(--mv-text-muted)]">Backup Location</span>
              <span className="font-medium text-[var(--mv-text)] truncate">
                {folderSupported
                  ? folderName
                    ? `Folder: ${folderName}`
                    : 'No folder chosen yet'
                  : 'Manual file download (browser limit)'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-[var(--mv-text-muted)]">Last Saved</span>
              <span className="font-mono tabular-nums text-[var(--mv-text-secondary)]">
                {formatBackupTime(settings.folderBackup.lastAutoBackupAt)}
              </span>
            </div>

            {folderStatus === 'needs-permission' && (
              <button
                type="button"
                disabled={folderBusy}
                onClick={() => void handleAllowFolderPermission()}
                className="w-full min-h-[44px] px-4 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <FolderOpen className="w-4 h-4" />
                <span>Allow Access to &ldquo;{folderName}&rdquo; &amp; Resume Auto-Backups</span>
              </button>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {folderSupported && (
                <button
                  type="button"
                  disabled={folderBusy}
                  onClick={() => void handleChooseFolder()}
                  className="min-h-[44px] px-3.5 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>{folderName ? 'Change Backup Folder' : 'Choose Backup Folder'}</span>
                </button>
              )}

              <button
                type="button"
                disabled={folderBusy}
                onClick={() => void handleBackupNow()}
                className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 ${
                  folderSupported
                    ? 'bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-[var(--mv-text)]'
                    : 'bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] sm:col-span-2'
                }`}
              >
                <Download className="w-4 h-4" />
                <span>
                  {folderBusy
                    ? 'Saving Backup…'
                    : folderSupported && folderName
                      ? 'Back Up Now'
                      : 'Save Encrypted Backup File'}
                </span>
              </button>
            </div>

            {folderName && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleDisconnectFolder()}
                  className="text-[11px] text-[var(--mv-text-muted)] hover:text-[var(--mv-danger)] cursor-pointer"
                >
                  Disconnect folder
                </button>
              </div>
            )}
          </div>

          {/* Schedule, Retention & Backup Lock */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--mv-text-muted)]">Backup Frequency</span>
              <div className="flex items-center gap-1 p-1 rounded-xl bg-[var(--mv-surface-2)]">
                {SCHEDULE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      void onUpdateSettings({
                        ...settings,
                        folderBackup: { ...settings.folderBackup, schedule: opt.value },
                      })
                    }
                    className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium cursor-pointer ${
                      settings.folderBackup.schedule === opt.value
                        ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] font-semibold shadow-sm'
                        : 'text-[var(--mv-text-muted)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {folderSupported && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--mv-text-muted)]">
                  Keep Latest Backups
                </span>
                <div className="flex items-center gap-1 p-1 rounded-xl bg-[var(--mv-surface-2)]">
                  {KEEP_OPTIONS.map((count) => (
                    <button
                      key={count}
                      type="button"
                      onClick={() =>
                        void onUpdateSettings({
                          ...settings,
                          folderBackup: { ...settings.folderBackup, keepCount: count },
                        })
                      }
                      className={`min-h-[34px] px-3 rounded-lg text-xs font-mono cursor-pointer ${
                        settings.folderBackup.keepCount === count
                          ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] font-semibold shadow-sm'
                          : 'text-[var(--mv-text-muted)]'
                      }`}
                    >
                      {count}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--mv-text-muted)]">Lock Backups With</span>
              <div className="flex items-center gap-1 p-1 rounded-xl bg-[var(--mv-surface-2)]">
                <button
                  type="button"
                  onClick={() =>
                    void onUpdateSettings({
                      ...settings,
                      folderBackup: { ...settings.folderBackup, encryptionMode: 'account-key' },
                    })
                  }
                  className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium cursor-pointer ${
                    settings.folderBackup.encryptionMode === 'account-key'
                      ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] font-semibold shadow-sm'
                      : 'text-[var(--mv-text-muted)]'
                  }`}
                >
                  My Account Key
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void onUpdateSettings({
                      ...settings,
                      folderBackup: { ...settings.folderBackup, encryptionMode: 'custom-password' },
                    })
                  }
                  className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium cursor-pointer ${
                    settings.folderBackup.encryptionMode === 'custom-password'
                      ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] font-semibold shadow-sm'
                      : 'text-[var(--mv-text-muted)]'
                  }`}
                >
                  Custom Password
                </button>
              </div>
            </div>

            {settings.folderBackup.encryptionMode === 'custom-password' && (
              <input
                type="password"
                value={customBackupPass}
                onChange={(e) => setCustomBackupPass(e.target.value)}
                placeholder="Custom backup password (6+ characters)"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-xs text-[var(--mv-text)]"
              />
            )}
          </div>

          {folderNote && <div className="text-xs text-[var(--mv-accent)]">{folderNote}</div>}

          {/* Restore from .mvault File */}
          <div className="pt-3 border-t border-[var(--mv-border)] space-y-2.5">
            <input
              ref={archiveInputRef}
              type="file"
              accept=".mvault,application/json,application/octet-stream"
              onChange={(e) => void handleSelectRestoreArchive(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={archiveBusy}
              onClick={() => archiveInputRef.current?.click()}
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-semibold text-[var(--mv-text)] flex items-center justify-center gap-2 cursor-pointer"
            >
              <Upload className="w-4 h-4 text-[var(--mv-accent)]" />
              <span>{archiveBusy ? 'Restoring Backup…' : 'Restore Chats from a .mvault File'}</span>
            </button>

            {importPendingFile && (
              <div className="p-3 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] space-y-2">
                <div className="text-xs text-[var(--mv-text)] font-medium truncate">
                  Password for {importPendingFile.name}
                </div>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={importPass}
                    onChange={(e) => setImportPass(e.target.value)}
                    placeholder="Enter backup password"
                    className="flex-1 min-h-[42px] px-3 rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-xs text-[var(--mv-text)]"
                  />
                  <button
                    type="button"
                    disabled={archiveBusy || importPass.trim().length < 6}
                    onClick={() => void handleUnlockPasswordArchive()}
                    className="min-h-[42px] px-4 rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Restore
                  </button>
                </div>
              </div>
            )}

            {archiveNote && <div className="text-xs text-[var(--mv-success)]">{archiveNote}</div>}
          </div>
        </section>

        {/* Recovery Phrase */}
        <section className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[var(--mv-text)] flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[var(--mv-accent)]" />
                <span>12-Word Recovery Phrase</span>
              </div>
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                Your master key for recovering your account and unlocking backups if you lose your phone. Write it down somewhere safe.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPhrase((v) => !v)}
              className="min-h-[40px] px-3 rounded-xl bg-[var(--mv-surface-2)] text-xs font-semibold text-[var(--mv-text)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              {showPhrase ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{showPhrase ? 'Hide' : 'Reveal'}</span>
            </button>
          </div>

          {showPhrase && (
            <div className="space-y-3 pt-1">
              <div className="grid grid-cols-3 gap-2">
                {words.map((word, idx) => (
                  <div
                    key={idx}
                    className="px-2.5 py-2 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] text-xs font-mono flex items-center gap-1.5"
                  >
                    <span className="text-[var(--mv-text-subtle)] text-[10px] tabular-nums">
                      {idx + 1}.
                    </span>
                    <span className="text-[var(--mv-text)] truncate">{word}</span>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(identity.seedPhrase).catch(() => {});
                  setCopiedPhrase(true);
                  window.setTimeout(() => setCopiedPhrase(false), 2000);
                }}
                className="w-full min-h-[42px] rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-semibold text-[var(--mv-text)] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedPhrase ? (
                  <Check className="w-3.5 h-3.5 text-[var(--mv-success)]" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
                )}
                <span>{copiedPhrase ? 'Copied Recovery Phrase' : 'Copy 12 Words'}</span>
              </button>
            </div>
          )}
        </section>

        {/* Everyday Privacy & Notifications */}
        <section className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] divide-y divide-[var(--mv-border)]">
          {/* Notifications */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="text-sm font-semibold text-[var(--mv-text)] flex items-center gap-2">
                <Bell className="w-4 h-4 text-[var(--mv-accent)]" />
                <span>Push Notifications</span>
              </div>
              <p className="text-xs text-[var(--mv-text-muted)]">
                Get notified about new messages even when Silo is closed.
              </p>
              {pushNote && <p className="text-xs text-[var(--mv-accent)] pt-1">{pushNote}</p>}
            </div>
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void handleTogglePush()}
              className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold shrink-0 cursor-pointer transition ${
                settings.pushEnabled
                  ? 'bg-[var(--mv-success-soft)] text-[var(--mv-success)]'
                  : 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
              }`}
            >
              {pushBusy ? '…' : settings.pushEnabled ? 'On' : 'Turn On'}
            </button>
          </div>

          {/* Read Receipts */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[var(--mv-text)]">Read Receipts</div>
              <p className="text-xs text-[var(--mv-text-muted)]">
                Let contacts see when you have read their messages.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                void onUpdateSettings({ ...settings, readReceipts: !settings.readReceipts })
              }
              className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold shrink-0 cursor-pointer ${
                settings.readReceipts
                  ? 'bg-[var(--mv-accent-soft)] text-[var(--mv-accent)]'
                  : 'bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)]'
              }`}
            >
              {settings.readReceipts ? 'On' : 'Off'}
            </button>
          </div>

          {/* Auto-download Photos & Voice Notes */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[var(--mv-text)]">
                Auto-Download Media
              </div>
              <p className="text-xs text-[var(--mv-text-muted)]">
                Automatically load photos and voice notes when you are online.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                void onUpdateSettings({
                  ...settings,
                  autoDownloadMedia: !settings.autoDownloadMedia,
                })
              }
              className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold shrink-0 cursor-pointer ${
                settings.autoDownloadMedia
                  ? 'bg-[var(--mv-accent-soft)] text-[var(--mv-accent)]'
                  : 'bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)]'
              }`}
            >
              {settings.autoDownloadMedia ? 'On' : 'Off'}
            </button>
          </div>

          {/* Username Search Privacy */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[var(--mv-text)]">
                Allow Username Search
              </div>
              <p className="text-xs text-[var(--mv-text-muted)]">
                Off by default so strangers can only add you with your private QR code or invite link.
              </p>
            </div>
            <button
              type="button"
              disabled={privacyBusy}
              onClick={() => void handleToggleDiscoverable()}
              className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold shrink-0 cursor-pointer ${
                settings.allowUsernameSearch
                  ? 'bg-[var(--mv-accent-soft)] text-[var(--mv-accent)]'
                  : 'bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)]'
              }`}
            >
              {privacyBusy ? '…' : settings.allowUsernameSearch ? 'On' : 'Off'}
            </button>
          </div>

          {/* Sync Contacts for New Devices */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[var(--mv-text)] flex items-center gap-2">
                <CloudUpload className="w-4 h-4 text-[var(--mv-accent)]" />
                <span>Sync Contacts for Other Devices</span>
              </div>
              <p className="text-xs text-[var(--mv-text-muted)]">
                Stores an encrypted copy of your contact list so new devices start with all your friends.
              </p>
              {backupNote && <p className="text-xs text-[var(--mv-success)] pt-1">{backupNote}</p>}
            </div>
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => void handleSyncContactsToCloud()}
              className="min-h-[40px] px-3.5 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-semibold text-[var(--mv-text)] shrink-0 cursor-pointer"
            >
              {backupBusy ? 'Syncing…' : 'Sync'}
            </button>
          </div>
        </section>

        {/* Advanced & Server Details (Collapsed by default to keep Settings calm) */}
        <section className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="w-full px-4 sm:px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--mv-surface-2)]/60 cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <Server className="w-4 h-4 text-[var(--mv-text-muted)]" />
              <span className="text-sm font-semibold text-[var(--mv-text)]">
                Advanced &amp; Server Info
              </span>
            </div>
            {showAdvanced ? (
              <ChevronUp className="w-4 h-4 text-[var(--mv-text-muted)]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[var(--mv-text-muted)]" />
            )}
          </button>

          {showAdvanced && (
            <div className="px-4 sm:px-5 pb-5 pt-2 border-t border-[var(--mv-border)] space-y-4 text-xs">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--mv-text-muted)]">Connected Server</span>
                  <span className="font-mono text-[var(--mv-text)]">
                    {getRelayHost(identity.homeRelayUrl)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--mv-text-muted)]">Status</span>
                  <span className="font-medium text-[var(--mv-text)]">
                    {relayCaps?.reachable
                      ? `Online${relayCaps.latencyMs ? ` · ${relayCaps.latencyMs}ms` : ''}`
                      : 'Checking…'}
                  </span>
                </div>
              </div>

              {relayCaps?.mediaOutboxEnabled && (
                <div className="p-3 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-semibold text-[var(--mv-text)] flex items-center gap-1.5">
                      <HardDrive className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                      <span>Offline File Delivery</span>
                    </div>
                    <p className="text-[11px] text-[var(--mv-text-muted)]">
                      Lets friends download encrypted files even when your phone is offline.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdateSettings({
                        ...settings,
                        useEncryptedMediaOutbox: !settings.useEncryptedMediaOutbox,
                      })
                    }
                    className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold shrink-0 cursor-pointer ${
                      settings.useEncryptedMediaOutbox
                        ? 'bg-[var(--mv-accent-soft)] text-[var(--mv-accent)]'
                        : 'bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)]'
                    }`}
                  >
                    {settings.useEncryptedMediaOutbox ? 'On' : 'Off'}
                  </button>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void onRefreshRelay()}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-medium text-[var(--mv-text)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Check Server</span>
                </button>
                <button
                  type="button"
                  onClick={() => void onCheckAppUpdate()}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-medium text-[var(--mv-text)] cursor-pointer"
                >
                  {updateCheckStatus === 'checking'
                    ? 'Checking…'
                    : updateCheckStatus === 'up-to-date'
                      ? 'Up to Date'
                      : 'Check for App Updates'}
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Sign Out / Erase Device Data */}
        <section className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-danger)]/30 p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[var(--mv-danger)] flex items-center gap-2">
                <Trash2 className="w-4 h-4" />
                <span>Erase Data on This Device</span>
              </div>
              <p className="text-xs text-[var(--mv-text-muted)]">
                Permanently deletes local chats, keys, and settings from this device. Make sure you have your 12-word recovery phrase saved first.
              </p>
            </div>
          </div>
          {!confirmWipe ? (
            <button
              type="button"
              onClick={() => {
                setConfirmWipe(true);
                setReleaseUsername(false);
                setWipeError(null);
              }}
              className="min-h-[42px] px-4 rounded-xl bg-[var(--mv-danger-soft)] text-[var(--mv-danger)] text-xs font-semibold cursor-pointer"
            >
              Sign Out &amp; Erase Device
            </button>
          ) : (
            <div className="space-y-3">
              <label
                className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                  releaseUsername
                    ? 'bg-[var(--mv-danger-soft)] border-[var(--mv-danger)]/40'
                    : 'bg-[var(--mv-surface-2)] border-[var(--mv-border)]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={releaseUsername}
                  disabled={wipeBusy}
                  onChange={(e) => {
                    setReleaseUsername(e.target.checked);
                    setWipeError(null);
                  }}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--mv-danger)] cursor-pointer"
                />
                <div className="space-y-1 min-w-0">
                  <div className="text-xs font-semibold text-[var(--mv-text)]">
                    Also permanently release <span className="text-[var(--mv-danger)]">@{identity.handle}</span> &amp; delete all linked devices
                  </div>
                  <p className="text-[11px] leading-relaxed text-[var(--mv-text-muted)]">
                    {releaseUsername
                      ? `Permanently deletes your account and every linked device on ${getRelayHost(identity.homeRelayUrl)}, wipes your server backup, and frees @${identity.handle} so someone else can claim it. Any other signed-in devices under this account will be automatically signed out and erased.`
                      : `Leave unchecked to erase only this device and keep @${identity.handle} reserved so you can sign back in later with your 12-word recovery phrase.`}
                  </p>
                </div>
              </label>

              {wipeError && (
                <div className="rounded-xl bg-[var(--mv-danger-soft)] border border-[var(--mv-danger)]/35 p-3 space-y-2">
                  <p className="text-xs text-[var(--mv-danger)] leading-relaxed">{wipeError}</p>
                  <button
                    type="button"
                    disabled={wipeBusy}
                    onClick={async () => {
                      setWipeBusy(true);
                      setWipeError(null);
                      try {
                        await onWipeVault({ releaseUsernameOnRelay: false });
                      } finally {
                        setWipeBusy(false);
                      }
                    }}
                    className="min-h-[38px] px-3 rounded-lg bg-[var(--mv-surface)] border border-[var(--mv-danger)]/40 text-[var(--mv-danger)] text-xs font-semibold cursor-pointer"
                  >
                    Erase This Device Anyway (Keep Username)
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={wipeBusy}
                  onClick={async () => {
                    setWipeBusy(true);
                    setWipeError(null);
                    try {
                      await onWipeVault({ releaseUsernameOnRelay: releaseUsername });
                    } catch (err) {
                      setWipeError(
                        err instanceof Error
                          ? err.message
                          : 'Could not reach the relay to release your username.'
                      );
                    } finally {
                      setWipeBusy(false);
                    }
                  }}
                  className="min-h-[44px] px-4 rounded-xl bg-[var(--mv-danger)] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {wipeBusy
                    ? releaseUsername
                      ? `Releasing @${identity.handle}…`
                      : 'Erasing…'
                    : releaseUsername
                      ? `Delete Account & Release @${identity.handle}`
                      : 'Yes, Erase Everything Here'}
                </button>
                <button
                  type="button"
                  disabled={wipeBusy}
                  onClick={() => {
                    setConfirmWipe(false);
                    setReleaseUsername(false);
                    setWipeError(null);
                  }}
                  className="min-h-[44px] px-4 rounded-xl bg-[var(--mv-surface-2)] text-[var(--mv-text)] text-xs font-medium cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
