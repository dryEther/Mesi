import React, { useRef, useState } from 'react';
import {
  Bell,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Server,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  ContactRecord,
  LocalDeviceSecrets,
  RelayCapabilities,
  UserIdentitySecrets,
} from '../types/protocol';
import type { LocalAppSettings } from '../storage/db';
import { encryptVaultBackupSnapshot } from '../storage/db';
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
  onUpdateSettings: (next: LocalAppSettings) => Promise<void>;
  onUpdateAvatar: (avatarDataUrl: string | undefined) => Promise<void>;
  onRefreshRelay: () => Promise<void>;
  onCheckAppUpdate: () => Promise<void>;
  updateCheckStatus: string;
  onWipeVault: () => Promise<void>;
}

const SELF_HOST_SNIPPET = `# Deploy your own Family / College / Team Relay (push keys auto-generate!)
cd relay && npx wrangler deploy

# Optional: Private invite-only group mode
npx wrangler secret put RELAY_INVITE_CODE

# Optional: Calls-only Cloudflare Realtime TURN (defaults to 900 GB free-tier hard cap)
npx wrangler secret put CF_TURN_TOKEN_ID
npx wrangler secret put CF_TURN_API_TOKEN

# Optional: Set TURN_MONTHLY_CAP_GB in wrangler.toml ("0" = off for public relays, "900", or "unlimited")`;

export const SettingsView: React.FC<SettingsViewProps> = ({
  identity,
  localDevice,
  contacts,
  relayCaps,
  settings,
  onUpdateSettings,
  onUpdateAvatar,
  onRefreshRelay,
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
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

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
          ? 'People can now find you by username. Calls still require contact approval.'
          : 'Private mode active — only people with your QR code or invite link can add you.'
      );
    } catch (err) {
      setPrivacyNote(
        err instanceof Error ? err.message : 'Could not update setting. Redeploy relay to v2.2.'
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

        {/* Notifications & Privacy */}
        <section className="rounded-2xl bg-[#11151B] border border-[#232A35] divide-y divide-[#232A35]">
          <div className="p-5 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold flex items-center gap-2">
                <Bell className="w-4 h-4 text-[#E2A43B]" />
                <span>Lock-Screen Notifications</span>
              </div>
              <p className="text-xs text-[#8C96A6]">
                Get alerted for new messages and calls when your phone is locked.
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
                Stream incoming photos, audio, and files automatically when you&apos;re online. Files sent while you were offline stay as placeholders until you tap Download.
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
                Let contacts see when you&apos;ve read their messages.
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
        </section>

        {/* Account Recovery & Backup */}
        <section className="rounded-2xl bg-[#11151B] border border-[#232A35] p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#E2A43B]" />
                <span>Recovery Phrase</span>
              </div>
              <p className="text-xs text-[#8C96A6]">
                Save these 12 words somewhere safe to restore your account on a new phone.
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
              <div className="text-sm font-medium">Contact Backup</div>
              <div className="text-xs text-[#8C96A6]">
                {backupNote
                  ? backupNote
                  : settings.lastBackupAt
                    ? `Saved ${new Date(settings.lastBackupAt).toLocaleDateString()}`
                    : 'Keep an encrypted copy of your contacts for recovery.'}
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
                <div className="text-sm font-semibold">Advanced & Self-Hosting</div>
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
                  <div className="text-[#8C96A6]">Server</div>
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
                  <div className="text-[#8C96A6]">Call TURN</div>
                  <div className="font-medium text-[#F3F5F8] mt-0.5 truncate">
                    {relayCaps?.turnCapReached
                      ? 'Cap reached (Direct/Mesh)'
                      : relayCaps?.turnEnabled
                        ? relayCaps.turnCapGb === null
                          ? 'Active · Unlimited'
                          : `Active · ${relayCaps.turnUsedGb ?? 0}/${relayCaps.turnCapGb ?? 900} GB`
                        : 'Direct / Mesh only'}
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
                    <span>Sign Out & Erase Device</span>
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
