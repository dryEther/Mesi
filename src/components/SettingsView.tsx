import React, { useRef, useState } from 'react';
import {
  Bell,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  Copy,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Lock,
  Server,
  ShieldAlert,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  ContactRecord,
  EncryptedVaultArchiveV1,
  LocalDeviceSecrets,
  RelayCapabilities,
  UserIdentitySecrets,
  VaultLockConfig,
} from '../types/protocol';
import {
  encryptVaultBackupSnapshot,
  exportFullVaultData,
  importFullVaultData,
  type FullVaultArchiveData,
  type LocalAppSettings,
} from '../storage/db';
import {
  createVaultLockConfig,
  decryptVaultArchive,
  encryptVaultArchive,
} from '../crypto/vaultLock';
import {
  updateRelayPrivacySettings,
  uploadEncryptedVaultBackup,
} from '../network/relayClient';
import { disableWebPushForDevice, enableWebPushForDevice } from '../network/pushManager';
import { splitRecoveryWords } from '../crypto/seedPhrase';
import { formatFullHandle, getRelayHost } from '../utils/inviteLink';
import { cropAndCompressAvatar } from '../utils/mediaHelpers';
import { Avatar } from './Avatar';

interface SettingsViewProps {
  identity: UserIdentitySecrets;
  localDevice: LocalDeviceSecrets;
  contacts: ContactRecord[];
  relayCaps: RelayCapabilities | null;
  settings: LocalAppSettings;
  vaultLockConfig: VaultLockConfig | null;
  onUpdateSettings: (next: LocalAppSettings) => Promise<void>;
  onUpdateVaultLock: (next: VaultLockConfig | null) => Promise<void>;
  onLockNow: () => void;
  onUpdateAvatar: (avatarDataUrl: string | undefined) => Promise<void>;
  onRefreshRelay: () => Promise<void>;
  onArchiveImported: () => Promise<void>;
  onCheckAppUpdate: () => Promise<void>;
  updateCheckStatus: string;
  onWipeVault: () => Promise<void>;
}

const SELF_HOST_SNIPPET = `# Deploy your own Family / College / Team Relay (push keys auto-generate!)
cd relay && npx wrangler deploy

# Optional: Private invite-only group mode
npx wrangler secret put RELAY_INVITE_CODE

# Optional: Encrypted Offline Media Outbox (Cloudflare R2 / S3 / Local FS, off by default)
# Bind R2 bucket in wrangler.toml and set MEDIA_OUTBOX_PROVIDER="r2" & MEDIA_OUTBOX_CAP_GB="8"`;

const AUTO_LOCK_OPTIONS = [
  { label: 'Immediately', ms: 0 },
  { label: '1 min', ms: 60_000 },
  { label: '5 min', ms: 300_000 },
  { label: '15 min', ms: 900_000 },
  { label: 'Manual', ms: -1 },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  identity,
  localDevice,
  contacts,
  relayCaps,
  settings,
  vaultLockConfig,
  onUpdateSettings,
  onUpdateVaultLock,
  onLockNow,
  onUpdateAvatar,
  onRefreshRelay,
  onArchiveImported,
  onCheckAppUpdate,
  updateCheckStatus,
  onWipeVault,
}) => {
  const [revealSeed, setRevealSeed] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushNote, setPushNote] = useState<string | null>(null);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [privacyNote, setPrivacyNote] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarNote, setAvatarNote] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);

  // Vault PIN & Duress setup state
  const [showPinSetup, setShowPinSetup] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [duressPinInput, setDuressPinInput] = useState('');
  const [autoLockMs, setAutoLockMs] = useState<number>(vaultLockConfig?.autoLockMs ?? 300_000);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinNote, setPinNote] = useState<string | null>(null);

  // .mvault Encrypted Archive Export/Import
  const [archivePassword, setArchivePassword] = useState('');
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveNote, setArchiveNote] = useState<string | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const archiveInputRef = useRef<HTMLInputElement | null>(null);

  const fullHandle = formatFullHandle(identity.handle, identity.homeRelayUrl);
  const seedWords = splitRecoveryWords(identity.seedPhrase);

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAvatarBusy(true);
    setAvatarNote(null);
    try {
      const dataUrl = await cropAndCompressAvatar(file);
      await onUpdateAvatar(dataUrl);
      setAvatarNote('Profile photo updated and synced to your contacts.');
    } catch (err) {
      setAvatarNote(err instanceof Error ? err.message : 'Could not update profile photo.');
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setAvatarBusy(true);
    setAvatarNote(null);
    try {
      await onUpdateAvatar(undefined);
      setAvatarNote('Profile photo removed.');
    } finally {
      setAvatarBusy(false);
    }
  };

  const copyText = async (label: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(label);
    window.setTimeout(() => setCopiedKey(null), 2000);
  };

  const togglePush = async () => {
    setPushBusy(true);
    setPushNote(null);
    try {
      if (settings.pushEnabled) {
        await disableWebPushForDevice(identity.homeRelayUrl, localDevice);
        await onUpdateSettings({ ...settings, pushEnabled: false });
        setPushNote('Notifications turned off for this device.');
      } else {
        const res = await enableWebPushForDevice({
          homeRelayUrl: identity.homeRelayUrl,
          device: localDevice,
          vapidPublicKey: relayCaps?.vapidPublicKey ?? null,
        });
        if (res.enabled) {
          await onUpdateSettings({ ...settings, pushEnabled: true });
          setPushNote('Notifications turned on.');
        } else {
          setPushNote(res.reason || 'Could not enable notifications right now.');
        }
      }
    } finally {
      setPushBusy(false);
    }
  };

  const toggleUsernameSearch = async () => {
    setPrivacyBusy(true);
    setPrivacyNote(null);
    const nextValue = !settings.allowUsernameSearch;
    try {
      await updateRelayPrivacySettings({ identity, discoverable: nextValue });
      await onUpdateSettings({ ...settings, allowUsernameSearch: nextValue });
      setPrivacyNote(
        nextValue
          ? 'People can now find you by username across federated relays.'
          : 'Private mode active — only people with your QR code or invite link can add you.'
      );
    } catch (err) {
      setPrivacyNote(
        err instanceof Error ? err.message : 'Could not update setting right now.'
      );
    } finally {
      setPrivacyBusy(false);
    }
  };

  const handleCloudBackup = async () => {
    setBackupBusy(true);
    setBackupNote(null);
    try {
      const encryptedBlob = await encryptVaultBackupSnapshot(identity, contacts);
      const updatedAt = await uploadEncryptedVaultBackup(identity, encryptedBlob);
      await onUpdateSettings({ ...settings, lastBackupAt: updatedAt });
      setBackupNote('Contacts backed up securely.');
    } catch (err) {
      setBackupNote(err instanceof Error ? err.message : 'Backup failed.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleSaveVaultLock = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinBusy(true);
    setPinNote(null);
    try {
      const cfg = await createVaultLockConfig({
        pin: pinInput,
        duressPin: duressPinInput || undefined,
        autoLockMs,
      });
      await onUpdateVaultLock(cfg);
      setPinInput('');
      setDuressPinInput('');
      setShowPinSetup(false);
      setPinNote(
        cfg.duressPinHashB64
          ? 'Vault PIN and Panic Duress Wipe PIN enabled.'
          : 'Vault PIN lock enabled.'
      );
    } catch (err) {
      setPinNote(err instanceof Error ? err.message : 'Could not save Vault PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleExportArchive = async () => {
    if (archivePassword.trim().length < 6) {
      setArchiveNote('Enter a backup password (at least 6 characters) first.');
      return;
    }
    setArchiveBusy(true);
    setArchiveNote(null);
    try {
      const data = await exportFullVaultData();
      const encrypted = await encryptVaultArchive(archivePassword, data);
      const blob = new Blob([JSON.stringify(encrypted, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `meshvault-${identity.handle}-${new Date().toISOString().slice(0, 10)}.mvault`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      setArchiveNote(
        `Exported ${data.contacts.length} contacts, ${data.groups.length} groups, and ${data.messages.length} messages.`
      );
    } catch (err) {
      setArchiveNote(err instanceof Error ? err.message : 'Archive export failed.');
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleImportArchive = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!archivePassword.trim()) {
      setArchiveNote('Enter the archive password before importing a .mvault file.');
      return;
    }
    setArchiveBusy(true);
    setArchiveNote(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as EncryptedVaultArchiveV1;
      const decrypted = await decryptVaultArchive<FullVaultArchiveData>(
        archivePassword,
        parsed
      );
      const summary = await importFullVaultData(decrypted);
      await onArchiveImported();
      setArchiveNote(
        `Restored ${summary.contactsImported} contacts, ${summary.groupsImported} groups, and ${summary.messagesImported} messages.`
      );
    } catch (err) {
      setArchiveNote(err instanceof Error ? err.message : 'Archive import failed.');
    } finally {
      setArchiveBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6 pb-24 lg:pb-10">
      <div className="max-w-2xl mx-auto space-y-5">
        <h1 className="text-xl font-bold tracking-tight">Settings</h1>

        {/* Profile */}
        <section className="rounded-2xl bg-[#11151B] border border-[#232A35] p-5 space-y-4">
          <input
            ref={avatarInputRef}
            type="file"
            accept="image/*"
            onChange={handleAvatarSelected}
            className="hidden"
          />

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                disabled={avatarBusy}
                className="relative group rounded-full focus:outline-none focus:ring-2 focus:ring-[#E2A43B] shrink-0 cursor-pointer"
                aria-label="Change profile photo"
              >
                <Avatar
                  name={identity.displayName}
                  avatarDataUrl={identity.avatarDataUrl}
                  size="xl"
                />
                <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-[#E2A43B] text-[#090B0E] border-2 border-[#11151B] flex items-center justify-center">
                  <Camera className="w-3.5 h-3.5" />
                </span>
              </button>

              <div className="min-w-0">
                <div className="text-base font-semibold truncate">{identity.displayName}</div>
                <div className="text-xs font-mono text-[#8C96A6] truncate">@{identity.handle}</div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void copyText('handle', fullHandle)}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              {copiedKey === 'handle' ? (
                <Check className="w-4 h-4 text-[#34C77B]" />
              ) : (
                <Copy className="w-4 h-4 text-[#8C96A6]" />
              )}
              <span>{copiedKey === 'handle' ? 'Copied' : 'Copy Address'}</span>
            </button>
          </div>

          <div className="pt-3 border-t border-[#232A35] flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[#8C96A6]">
              {avatarNote || 'Profile photo is end-to-end encrypted and shared only with your contacts.'}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                disabled={avatarBusy}
                className="min-h-[40px] px-3 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-medium text-[#F3F5F8] cursor-pointer disabled:opacity-50"
              >
                {avatarBusy
                  ? 'Saving...'
                  : identity.avatarDataUrl
                    ? 'Change Photo'
                    : 'Add Photo'}
              </button>
              {identity.avatarDataUrl && (
                <button
                  type="button"
                  onClick={() => void handleRemoveAvatar()}
                  disabled={avatarBusy}
                  className="min-h-[40px] px-3 rounded-xl bg-[#090B0E] hover:bg-[#171C24] border border-[#232A35] text-xs font-medium text-[#8C96A6] hover:text-[#F8A5A5] cursor-pointer disabled:opacity-50"
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Vault Security: PIN Lock, Auto-Lock & Panic Duress Wipe */}
        <section className="rounded-2xl bg-[#11151B] border border-[#232A35] p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold flex items-center gap-2">
                <Lock className="w-4 h-4 text-[#E2A43B]" />
                <span>Vault PIN &amp; Panic Duress Wipe</span>
              </div>
              <p className="text-xs text-[#8C96A6]">
                {vaultLockConfig?.enabled
                  ? `Active · Auto-lock: ${
                      AUTO_LOCK_OPTIONS.find((o) => o.ms === vaultLockConfig.autoLockMs)?.label ||
                      '5 min'
                    }${vaultLockConfig.duressPinHashB64 ? ' · Panic Duress armed' : ''}`
                  : 'Lock MeshVault with a local PIN and optional silent Panic Duress wipe code.'}
              </p>
              {pinNote && <p className="text-xs text-[#E2A43B] pt-1">{pinNote}</p>}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {vaultLockConfig?.enabled && (
                <button
                  type="button"
                  onClick={onLockNow}
                  className="min-h-[40px] px-3 rounded-xl bg-[#E2A43B] text-[#090B0E] text-xs font-semibold cursor-pointer"
                >
                  Lock Now
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowPinSetup((v) => !v)}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-medium cursor-pointer"
              >
                {vaultLockConfig?.enabled ? 'Configure' : 'Set PIN'}
              </button>
            </div>
          </div>

          {showPinSetup && (
            <form
              onSubmit={handleSaveVaultLock}
              className="pt-3 border-t border-[#232A35] space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#8C96A6]">
                    Primary Vault PIN / Passphrase
                  </label>
                  <input
                    type="password"
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="At least 4 characters"
                    className="w-full min-h-[42px] px-3 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-xs font-mono text-[#F3F5F8]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#F8A5A5] inline-flex items-center gap-1">
                    <ShieldAlert className="w-3 h-3" />
                    <span>Optional Panic Duress PIN</span>
                  </label>
                  <input
                    type="password"
                    value={duressPinInput}
                    onChange={(e) => setDuressPinInput(e.target.value)}
                    placeholder="Silently wipes vault if entered"
                    className="w-full min-h-[42px] px-3 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E85D5D] outline-none text-xs font-mono text-[#F3F5F8]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[#8C96A6]">Auto-Lock Timeout</div>
                <div className="flex flex-wrap gap-1.5">
                  {AUTO_LOCK_OPTIONS.map((opt) => (
                    <button
                      key={opt.ms}
                      type="button"
                      onClick={() => setAutoLockMs(opt.ms)}
                      className={`min-h-[34px] px-3 rounded-lg text-xs cursor-pointer ${
                        autoLockMs === opt.ms
                          ? 'bg-[#E2A43B] text-[#090B0E] font-semibold'
                          : 'bg-[#090B0E] border border-[#232A35] text-[#C8D0DC]'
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
                    onClick={async () => {
                      await onUpdateVaultLock(null);
                      setShowPinSetup(false);
                      setPinNote('Vault PIN lock disabled.');
                    }}
                    className="text-xs text-[#F8A5A5] hover:underline cursor-pointer"
                  >
                    Disable Vault PIN
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="submit"
                  disabled={pinBusy || pinInput.trim().length < 4}
                  className="min-h-[40px] px-4 rounded-xl bg-[#E2A43B] text-[#090B0E] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {pinBusy ? 'Saving...' : 'Save Lock Settings'}
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Notifications & Privacy */}
        <section className="rounded-2xl bg-[#11151B] border border-[#232A35] divide-y divide-[#232A35]">
          <div className="p-5 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold flex items-center gap-2">
                <Bell className="w-4 h-4 text-[#E2A43B]" />
                <span>Lock-Screen Notifications</span>
              </div>
              <p className="text-xs text-[#8C96A6]">
                Get alerted for new messages and voice notes when your phone is locked.
              </p>
              {pushNote && <p className="text-xs text-[#E2A43B] pt-1">{pushNote}</p>}
            </div>
            <button
              type="button"
              onClick={() => void togglePush()}
              disabled={pushBusy}
              className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                settings.pushEnabled
                  ? 'bg-[#34C77B]/15 border border-[#34C77B]/40 text-[#34C77B]'
                  : 'bg-[#E2A43B] text-[#090B0E]'
              }`}
            >
              {pushBusy ? '...' : settings.pushEnabled ? 'On' : 'Turn On'}
            </button>
          </div>

          <div className="p-5 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold">Allow Username Search</div>
              <p className="text-xs text-[#8C96A6]">
                Off by default so strangers can&apos;t look up or spam you. Share your QR code or invite link instead.
              </p>
              {privacyNote && <p className="text-xs text-[#E2A43B] pt-1">{privacyNote}</p>}
            </div>
            <button
              type="button"
              onClick={() => void toggleUsernameSearch()}
              disabled={privacyBusy}
              className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold shrink-0 border transition-colors cursor-pointer ${
                settings.allowUsernameSearch
                  ? 'bg-[#171C24] border-[#E2A43B]/50 text-[#E2A43B]'
                  : 'bg-[#090B0E] border-[#232A35] text-[#8C96A6]'
              }`}
            >
              {privacyBusy ? '...' : settings.allowUsernameSearch ? 'On' : 'Off'}
            </button>
          </div>

          <div className="p-5 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold">Auto-Download Live Media</div>
              <p className="text-xs text-[#8C96A6]">
                Stream incoming photos, voice notes, and files automatically when you&apos;re online.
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
              className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold shrink-0 border transition-colors cursor-pointer ${
                settings.autoDownloadMedia
                  ? 'bg-[#171C24] border-[#E2A43B]/50 text-[#E2A43B]'
                  : 'bg-[#090B0E] border-[#232A35] text-[#8C96A6]'
              }`}
            >
              {settings.autoDownloadMedia ? 'On' : 'Off'}
            </button>
          </div>

          <div className="p-5 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold">Read Receipts</div>
              <p className="text-xs text-[#8C96A6]">
                Let contacts see when you&apos;ve read their messages and trigger read-based burn timers.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                void onUpdateSettings({ ...settings, readReceipts: !settings.readReceipts })
              }
              className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold shrink-0 border transition-colors cursor-pointer ${
                settings.readReceipts
                  ? 'bg-[#171C24] border-[#E2A43B]/50 text-[#E2A43B]'
                  : 'bg-[#090B0E] border-[#232A35] text-[#8C96A6]'
              }`}
            >
              {settings.readReceipts ? 'On' : 'Off'}
            </button>
          </div>

          <div className="p-5 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#8C96A6]" />
                <span>Encrypted Offline Media Outbox</span>
              </div>
              <p className="text-xs text-[#8C96A6]">
                {relayCaps?.mediaOutboxEnabled
                  ? `Supported by relay (${relayCaps.mediaOutboxProvider?.toUpperCase()} · TTL ${
                      relayCaps.mediaOutboxTtlHours ?? 168
                    }h). Files encrypt with a fresh 256-bit key before upload.`
                  : 'Zero-storage baseline active on this relay — media stays strictly sender-hosted P2P.'}
              </p>
            </div>
            {relayCaps?.mediaOutboxEnabled ? (
              <button
                type="button"
                onClick={() =>
                  void onUpdateSettings({
                    ...settings,
                    useEncryptedMediaOutbox: !settings.useEncryptedMediaOutbox,
                  })
                }
                className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold shrink-0 border transition-colors cursor-pointer ${
                  settings.useEncryptedMediaOutbox
                    ? 'bg-[#171C24] border-[#E2A43B]/50 text-[#E2A43B]'
                    : 'bg-[#090B0E] border-[#232A35] text-[#8C96A6]'
                }`}
              >
                {settings.useEncryptedMediaOutbox ? 'On' : 'Off'}
              </button>
            ) : (
              <span className="text-xs font-mono text-[#8C96A6] shrink-0">P2P only</span>
            )}
          </div>
        </section>

        {/* Account Recovery, Cloud Contacts & Encrypted .mvault Archive */}
        <section className="rounded-2xl bg-[#11151B] border border-[#232A35] p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#E2A43B]" />
                <span>Recovery Phrase</span>
              </div>
              <p className="text-xs text-[#8C96A6]">
                Save these 12 words somewhere safe to restore your account on a new device.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRevealSeed((v) => !v)}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              {revealSeed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{revealSeed ? 'Hide' : 'View'}</span>
            </button>
          </div>

          {revealSeed && (
            <div className="space-y-2.5 pt-1">
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {seedWords.map((w, i) => (
                  <div
                    key={`${w}-${i}`}
                    className="px-2.5 py-2 rounded-xl bg-[#090B0E] border border-[#232A35] flex items-center gap-1.5"
                  >
                    <span className="text-[10px] font-mono text-[#5B6575] w-4 text-right">
                      {i + 1}.
                    </span>
                    <span className="text-xs font-mono text-[#F3F5F8]">{w}</span>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void copyText('seed', identity.seedPhrase)}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#171C24] border border-[#232A35] text-xs text-[#C8D0DC] inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedKey === 'seed' ? (
                  <Check className="w-3.5 h-3.5 text-[#34C77B]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'seed' ? 'Copied' : 'Copy 12 Words'}</span>
              </button>
            </div>
          )}

          <div className="pt-3 border-t border-[#232A35] flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-medium">Encrypted Contact Backup</div>
              <div className="text-xs text-[#8C96A6]">
                {backupNote
                  ? backupNote
                  : settings.lastBackupAt
                    ? `Saved ${new Date(settings.lastBackupAt).toLocaleDateString()}`
                    : 'Keep an encrypted copy of your contacts on your home relay.'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCloudBackup()}
              disabled={backupBusy}
              className="min-h-[44px] px-4 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <CloudUpload className="w-4 h-4 text-[#E2A43B]" />
              <span>{backupBusy ? 'Saving...' : 'Back Up'}</span>
            </button>
          </div>

          {/* Local AES-256-GCM .mvault Archive Export/Import */}
          <div className="pt-3 border-t border-[#232A35] space-y-2.5">
            <input
              ref={archiveInputRef}
              type="file"
              accept=".mvault,application/json"
              onChange={handleImportArchive}
              className="hidden"
            />
            <div className="space-y-0.5">
              <div className="text-sm font-medium">Offline Encrypted Archive (.mvault)</div>
              <div className="text-xs text-[#8C96A6]">
                Export or import all messages, Saved Vault notes, groups, and contacts as an AES-256-GCM password-protected file.
              </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="password"
                value={archivePassword}
                onChange={(e) => setArchivePassword(e.target.value)}
                placeholder="Archive password (min 6 chars)"
                className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-xs text-[#F3F5F8] placeholder:text-[#5B6575]"
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={archiveBusy}
                  onClick={() => void handleExportArchive()}
                  className="min-h-[42px] px-3.5 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[#E2A43B]" />
                  <span>Export</span>
                </button>
                <button
                  type="button"
                  disabled={archiveBusy}
                  onClick={() => archiveInputRef.current?.click()}
                  className="min-h-[42px] px-3.5 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[#8C96A6]" />
                  <span>Import</span>
                </button>
              </div>
            </div>
            {archiveNote && <div className="text-xs text-[#E2A43B]">{archiveNote}</div>}
          </div>
        </section>

        {/* Advanced & Self-Hosting (Collapsed by Default) */}
        <section className="rounded-2xl bg-[#11151B] border border-[#232A35] overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="w-full min-h-[56px] px-5 flex items-center justify-between text-left hover:bg-[#171C24]/50 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <Server className="w-4 h-4 text-[#8C96A6]" />
              <div>
                <div className="text-sm font-semibold">Advanced &amp; Self-Hosting</div>
                <div className="text-xs text-[#8C96A6]">
                  Server details, self-hosting commands, and app updates
                </div>
              </div>
            </div>
            {showAdvanced ? (
              <ChevronUp className="w-4 h-4 text-[#8C96A6]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#8C96A6]" />
            )}
          </button>

          {showAdvanced && (
            <div className="px-5 pb-5 pt-2 border-t border-[#232A35] space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-[#090B0E] border border-[#232A35]">
                  <div className="text-[#8C96A6]">Home Relay</div>
                  <div className="font-mono text-[#F3F5F8] truncate mt-0.5">
                    {getRelayHost(identity.homeRelayUrl)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-[#090B0E] border border-[#232A35]">
                  <div className="text-[#8C96A6]">Push Service</div>
                  <div className="font-medium text-[#F3F5F8] mt-0.5">
                    {relayCaps?.pushEnabled ? 'Auto-active' : 'Offline'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-[#090B0E] border border-[#232A35]">
                  <div className="text-[#8C96A6]">Media Outbox</div>
                  <div className="font-medium text-[#F3F5F8] mt-0.5 truncate">
                    {relayCaps?.mediaOutboxEnabled
                      ? `${relayCaps.mediaOutboxProvider?.toUpperCase()} enabled`
                      : 'Zero-storage P2P'}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-[#8C96A6]">
                  Full address: <span className="font-mono text-[#C8D0DC]">{fullHandle}</span>
                </span>
                <button
                  type="button"
                  onClick={() => void onRefreshRelay()}
                  className="text-[#E2A43B] hover:underline shrink-0 cursor-pointer"
                >
                  Refresh
                </button>
              </div>

              <div className="space-y-2 pt-2 border-t border-[#232A35]">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">Self-Host a Private Server</span>
                  <button
                    type="button"
                    onClick={() => void copyText('cli', SELF_HOST_SNIPPET)}
                    className="text-xs text-[#E2A43B] inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'cli' ? (
                      <Check className="w-3.5 h-3.5 text-[#34C77B]" />
                    ) : (
                      <Terminal className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedKey === 'cli' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="p-3 rounded-xl bg-[#090B0E] border border-[#232A35] text-[11px] font-mono text-[#C8D0DC] overflow-x-auto leading-relaxed">
                  {SELF_HOST_SNIPPET}
                </pre>
              </div>

              <div className="pt-2 border-t border-[#232A35] flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => void onCheckAppUpdate()}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#171C24] border border-[#232A35] text-xs font-medium cursor-pointer"
                >
                  {updateCheckStatus === 'up-to-date' ? 'App Up to Date' : 'Check for Update'}
                </button>

                {!confirmWipe ? (
                  <button
                    type="button"
                    onClick={() => setConfirmWipe(true)}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#E85D5D]/10 border border-[#E85D5D]/30 text-xs font-semibold text-[#F8A5A5] flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Sign Out &amp; Erase Device</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void onWipeVault()}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#E85D5D] text-white text-xs font-semibold cursor-pointer"
                  >
                    Confirm Erase
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
