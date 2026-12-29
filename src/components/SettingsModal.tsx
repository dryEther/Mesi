import React, { useEffect, useState } from 'react';
import {
  Check,
  Database,
  Download,
  Globe,
  Laptop,
  Lock,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  AnyContactInvitePayload,
  DeviceRecord,
  LocalDeviceSecrets,
  UserIdentitySecrets,
} from '../types/protocol';
import { DEFAULT_RELAY_URL, PLACEHOLDER_RELAY_URL, exportEncryptedVaultSnapshot } from '../storage/db';
import { triggerBlobDownload } from '../network/fileTransfer';
import { normalizeRelayUrl, type RelayConnectionState } from '../network/signaling';
import type { UpdateCheckStatus } from '../hooks/usePWAUpdate';
import { buildShareableInviteUrl, parseInviteInput } from '../utils/inviteLink';
import { QrDisplayCard, QrScannerPanel } from './QrCodeTools';

export type SettingsTab = 'contact' | 'device' | 'network' | 'vault';

interface SettingsModalProps {
  open: boolean;
  initialTab: SettingsTab;
  identity: UserIdentitySecrets;
  localDevice: LocalDeviceSecrets;
  ownDevices: DeviceRecord[];
  connectedDeviceIds: string[];
  relayUrl: string;
  relayState: RelayConnectionState;
  strictPqCalls: boolean;
  autoApplyUpdates: boolean;
  updateAvailable: boolean;
  checkingUpdate: boolean;
  applyingUpdate: boolean;
  updateCheckStatus: UpdateCheckStatus;
  onClose: () => void;
  onGenerateContactInvite: () => Promise<string>;
  onImportContactInvite: (invite: AnyContactInvitePayload) => Promise<string>;
  onGenerateDeviceLinkQR: () => Promise<string>;
  onUpdateRelayUrl: (url: string) => Promise<void>;
  onToggleStrictPqCalls: (enabled: boolean) => Promise<void>;
  onToggleAutoApplyUpdates: (enabled: boolean) => Promise<void>;
  onCheckForUpdate: () => Promise<void>;
  onApplyUpdate: () => Promise<void>;
  onWipeDatabase: () => Promise<void>;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab,
  identity,
  localDevice,
  ownDevices,
  connectedDeviceIds,
  relayUrl,
  relayState,
  strictPqCalls,
  autoApplyUpdates,
  updateAvailable,
  checkingUpdate,
  applyingUpdate,
  updateCheckStatus,
  onClose,
  onGenerateContactInvite,
  onImportContactInvite,
  onGenerateDeviceLinkQR,
  onUpdateRelayUrl,
  onToggleStrictPqCalls,
  onToggleAutoApplyUpdates,
  onCheckForUpdate,
  onApplyUpdate,
  onWipeDatabase,
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [contactMode, setContactMode] = useState<'share' | 'scan'>('share');
  const [contactInviteJson, setContactInviteJson] = useState<string>('');
  const [deviceLinkJson, setDeviceLinkJson] = useState<string>('');
  const [relayDraft, setRelayDraft] = useState(relayUrl);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setRelayDraft(relayUrl);
      setFeedback(null);
      setError(null);
      setConfirmWipe(false);
    }
  }, [open, initialTab, relayUrl]);

  useEffect(() => {
    // Regenerate invite/link QR payloads whenever the configured relay URL changes
    setContactInviteJson('');
    setDeviceLinkJson('');
  }, [relayUrl]);

  useEffect(() => {
    if (!open) return;
    if (tab === 'contact' && contactMode === 'share' && !contactInviteJson) {
      void onGenerateContactInvite().then(setContactInviteJson);
    }
    if (tab === 'device' && !deviceLinkJson) {
      void onGenerateDeviceLinkQR().then(setDeviceLinkJson);
    }
  }, [open, tab, contactMode, contactInviteJson, deviceLinkJson, onGenerateContactInvite, onGenerateDeviceLinkQR]);

  if (!open) return null;

  const connectedSet = new Set(connectedDeviceIds);

  const handleImportContact = async (raw: string) => {
    setError(null);
    setFeedback(null);
    try {
      const cleaned = parseInviteInput(raw);
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(cleaned) as Record<string, unknown>;
      } catch {
        throw new Error(
          'Could not read invite. Scan a MeshVault Contact Invite QR or paste a MeshVault invite link.'
        );
      }

      if (parsed.k === 'dl' || parsed.kind === 'device_link') {
        throw new Error(
          'That is a "Link My Device" QR, not a Contact Invite. Ask your contact to open Settings → Add Contact → Share My Invite QR.'
        );
      }

      const isCompact = parsed.v === 2 && parsed.k === 'ci';
      const isLegacy = parsed.v === 1 && parsed.kind === 'contact_invite';
      if (!isCompact && !isLegacy) {
        if (typeof parsed.v === 'number' && parsed.v > 2) {
          throw new Error(
            'This QR was created by a newer version of MeshVault. Update the app in Settings → Vault Data → Check for Updates.'
          );
        }
        throw new Error(
          'Invalid MeshVault Contact Invite QR payload. Make sure both devices are updated to the latest version and sharing a Contact Invite QR.'
        );
      }
      const addedName = await onImportContactInvite(parsed as unknown as AnyContactInvitePayload);
      setFeedback(`Paired with "${addedName}" and synced blind rendezvous topic.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse invite payload.');
    }
  };

  const handleSaveRelay = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const normalized = normalizeRelayUrl(relayDraft);
    setRelayDraft(normalized);
    await onUpdateRelayUrl(normalized);
    setFeedback(
      normalized
        ? `Saved relay (${normalized}) and connecting...`
        : 'Cleared relay URL. Cross-device discovery requires a wss:// relay.'
    );
  };

  const handleExportBackup = async () => {
    const json = await exportEncryptedVaultSnapshot();
    const blob = new Blob([json], { type: 'application/json' });
    triggerBlobDownload(blob, `meshvault-encrypted-backup-${identity.userId.slice(0, 8)}.json`);
    setFeedback('Exported encrypted IndexedDB snapshot. Plaintext keys were never exported.');
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#232A35] bg-[#11151B] shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-[#1D232D] px-6 py-4">
          <div>
            <h2 className="font-display text-lg font-bold text-[#F2F4F7]">
              Vault Settings &amp; Pairing
            </h2>
            <p className="font-mono text-xs text-[#94A0B2]">
              User ID: {identity.userId}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[#94A0B2] hover:bg-[#1A212C] hover:text-[#F2F4F7]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-[#1D232D] bg-[#0C0F14] px-4 py-2">
          {(
            [
              { id: 'contact', label: 'Add Contact', icon: UserPlus },
              { id: 'device', label: 'Link My Device', icon: QrCode },
              { id: 'network', label: 'Network & PQ', icon: Globe },
              { id: 'vault', label: 'Vault Data', icon: Database },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setFeedback(null);
                setError(null);
              }}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                tab === id
                  ? 'bg-[#E2A43B] text-[#090B0E] font-semibold'
                  : 'text-[#94A0B2] hover:bg-[#161B23] hover:text-[#F2F4F7]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {feedback && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-300">
              <Check className="h-4 w-4 shrink-0" />
              <span>{feedback}</span>
            </div>
          )}
          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* TAB 1: ADD CONTACT */}
          {tab === 'contact' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#232A35] bg-[#090B0E] p-1">
                <button
                  type="button"
                  onClick={() => setContactMode('share')}
                  className={`rounded-lg py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                    contactMode === 'share'
                      ? 'bg-[#1D2532] text-[#F2F4F7]'
                      : 'text-[#94A0B2] hover:text-[#F2F4F7]'
                  }`}
                >
                  Share My Invite QR
                </button>
                <button
                  type="button"
                  onClick={() => setContactMode('scan')}
                  className={`rounded-lg py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                    contactMode === 'scan'
                      ? 'bg-[#1D2532] text-[#F2F4F7]'
                      : 'text-[#94A0B2] hover:text-[#F2F4F7]'
                  }`}
                >
                  Scan / Import Friend QR
                </button>
              </div>

              {contactMode === 'share' ? (
                <div className="space-y-4">
                  {relayState !== 'connected' && (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                      <span>
                        Relay is not connected on this device. Connect your Cloudflare Worker relay
                        first so your QR embeds the working relay URL.
                      </span>
                      <button
                        type="button"
                        onClick={() => setTab('network')}
                        className="font-semibold text-[#E2A43B] underline whitespace-nowrap shrink-0"
                      >
                        Set Relay
                      </button>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-[#94A0B2]">
                      One-time out-of-band pairing bundle with a fresh blind rendezvous secret.
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        void onGenerateContactInvite().then(setContactInviteJson)
                      }
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#E2A43B] hover:text-[#F0B85A] whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Rotate</span>
                    </button>
                  </div>
                  {contactInviteJson && (
                    <QrDisplayCard
                      payload={contactInviteJson}
                      shareUrl={buildShareableInviteUrl(contactInviteJson)}
                      shareTitle={`Connect with ${identity.displayName} on MeshVault`}
                      caption="Scan this QR in person or tap Share Invite Link to send a private 1-tap pairing link."
                    />
                  )}
                </div>
              ) : (
                <QrScannerPanel
                  onResult={(decoded) => void handleImportContact(decoded)}
                  placeholder="Paste your friend's MeshVault invite link or code..."
                />
              )}
            </div>
          )}

          {/* TAB 2: LINK MY DEVICE */}
          {tab === 'device' && (
            <div className="space-y-6">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[#F2F4F7]">
                    Link a New Physical Device
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      void onGenerateDeviceLinkQR().then(setDeviceLinkJson)
                    }
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#E2A43B] hover:text-[#F0B85A]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>New Token</span>
                  </button>
                </div>
                <p className="text-xs text-[#94A0B2] leading-relaxed">
                  Scan this QR from MeshVault&apos;s onboarding screen on your other phone or
                  laptop. Keep this device open so it can cross-sign the new device&apos;s
                  ML-KEM-768 certificate and sync your contact roster.
                </p>
                {deviceLinkJson && (
                  <QrDisplayCard
                    payload={deviceLinkJson}
                    caption={`Authorizes a new device under "${identity.displayName}" (valid 10 minutes).`}
                  />
                )}
              </div>

              <div className="border-t border-[#1D232D] pt-5">
                <h3 className="text-sm font-semibold text-[#F2F4F7]">
                  Your Linked Devices ({ownDevices.length})
                </h3>
                <div className="mt-3 divide-y divide-[#1D232D] rounded-xl border border-[#232A35] bg-[#0C0F14]">
                  {ownDevices.map((dev) => {
                    const isThis = dev.deviceId === localDevice.deviceId;
                    const isOnline = isThis || connectedSet.has(dev.deviceId);
                    return (
                      <div
                        key={dev.deviceId}
                        className="flex items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {dev.os === 'iOS' || dev.os === 'Android' ? (
                            <Smartphone className="h-4 w-4 text-[#E2A43B] shrink-0" />
                          ) : (
                            <Laptop className="h-4 w-4 text-[#E2A43B] shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[#F2F4F7] truncate">
                              {dev.label} {isThis ? '(This Device)' : ''}
                            </p>
                            <p className="font-mono text-[11px] text-[#6B778C] truncate">
                              {dev.os} · {dev.deviceId}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`text-xs font-medium whitespace-nowrap ${
                            isOnline ? 'text-emerald-400' : 'text-[#6B778C]'
                          }`}
                        >
                          {isOnline ? 'Active' : 'Offline'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: NETWORK & POST-QUANTUM */}
          {tab === 'network' && (
            <div className="space-y-6">
              <form onSubmit={handleSaveRelay} className="space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="block text-sm font-semibold text-[#F2F4F7]">
                    Stateless Blind Signaling Relay URL
                  </label>
                  <span
                    className={`text-xs font-medium ${
                      relayState === 'connected'
                        ? 'text-emerald-400'
                        : relayState === 'connecting'
                        ? 'text-[#E2A43B]'
                        : 'text-rose-400'
                    }`}
                  >
                    {relayState === 'connected'
                      ? 'Connected'
                      : relayState === 'connecting'
                      ? 'Connecting...'
                      : 'Not connected (same-device only)'}
                  </span>
                </div>
                <p className="text-xs text-[#94A0B2] leading-relaxed">
                  Paste your Cloudflare Worker URL (e.g.{' '}
                  <span className="font-mono text-[#CBD5E1]">wss://mesi-relay.yourname.workers.dev</span>
                  ). Both devices must be connected to the same relay to discover each other.{' '}
                  <span className="text-[#CBD5E1]">https://</span> links are converted to{' '}
                  <span className="font-mono text-[#CBD5E1]">wss://</span> automatically.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={relayDraft}
                    onChange={(e) => setRelayDraft(e.target.value)}
                    placeholder="wss://mesi-relay.<subdomain>.workers.dev"
                    className="flex-1 rounded-xl border border-[#232A35] bg-[#090B0E] px-4 py-2.5 font-mono text-xs text-[#F2F4F7] focus:border-[#E2A43B] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-[#E2A43B] px-5 py-2.5 text-xs font-semibold text-[#090B0E] hover:bg-[#ECA83E] transition-colors whitespace-nowrap min-h-[42px]"
                  >
                    Save Relay
                  </button>
                </div>
                {(relayUrl === PLACEHOLDER_RELAY_URL || relayUrl === DEFAULT_RELAY_URL) &&
                  relayState !== 'connected' && (
                    <p className="text-xs text-amber-300/90">
                      Not connected to a live relay yet. Enter your Cloudflare Worker URL above on
                      both devices (or set VITE_DEFAULT_RELAY_URL in GitHub Actions Variables so all
                      users connect automatically).
                    </p>
                  )}
              </form>

              <div className="flex items-start justify-between gap-4 rounded-xl border border-[#232A35] bg-[#0C0F14] p-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Lock className="h-4 w-4 text-[#E2A43B]" />
                    <span className="text-sm font-semibold text-[#F2F4F7]">
                      Strict PQ Call Mode (WebRTC Encoded Transform)
                    </span>
                  </div>
                  <p className="text-xs text-[#94A0B2] leading-relaxed">
                    Engages a dedicated Web Worker to apply per-frame AES-256-GCM encryption using
                    a sub-key derived from your hybrid ML-KEM-768 + X25519 session. Leave off for
                    maximum hardware-accelerated 1080p DTLS-SRTP performance over WireGuard.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={strictPqCalls}
                  onClick={() => void onToggleStrictPqCalls(!strictPqCalls)}
                  className={`relative mt-1 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                    strictPqCalls ? 'bg-[#E2A43B]' : 'bg-[#232A35]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-[#090B0E] transition-transform ${
                      strictPqCalls ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="rounded-xl border border-[#232A35] bg-[#0C0F14] p-4 space-y-2">
                <p className="text-xs font-semibold text-[#F2F4F7]">
                  Active Cryptographic Suite
                </p>
                <div className="grid grid-cols-1 gap-2 font-mono text-[11px] text-[#94A0B2] sm:grid-cols-2">
                  <div>Identity: Ed25519 + ML-DSA-65</div>
                  <div>Key Exchange: X25519 + ML-KEM-768</div>
                  <div>Session KDF: HKDF-SHA256</div>
                  <div>Cipher: AES-256-GCM (96-bit IV)</div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: VAULT DATA */}
          {tab === 'vault' && (
            <div className="space-y-5">
              {/* Zero-Data-Loss PWA Updates */}
              <div className="rounded-xl border border-[#232A35] bg-[#0C0F14] p-5 space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-[#F2F4F7]">
                      App Updates (Zero Data Loss)
                    </h3>
                    <p className="text-xs text-[#94A0B2] leading-relaxed">
                      MeshVault automatically checks for new releases in the background. Updating
                      refreshes only the static app shell—your encrypted IndexedDB vault, keys,
                      contacts, and messages are never touched.
                    </p>
                  </div>

                  {updateAvailable ? (
                    <button
                      type="button"
                      onClick={() => void onApplyUpdate()}
                      disabled={applyingUpdate}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E2A43B] px-4 py-2.5 text-xs font-semibold text-[#090B0E] hover:bg-[#ECA83E] disabled:opacity-50 transition-colors min-h-[42px] whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className={`h-4 w-4 ${applyingUpdate ? 'animate-spin' : ''}`} />
                      <span>{applyingUpdate ? 'Updating...' : 'Update Now'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void onCheckForUpdate()}
                      disabled={checkingUpdate}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#2A3342] bg-[#161B23] px-4 py-2.5 text-xs font-semibold text-[#F2F4F7] hover:bg-[#1E2530] disabled:opacity-50 transition-colors min-h-[42px] whitespace-nowrap shrink-0"
                    >
                      <RefreshCw
                        className={`h-4 w-4 text-[#E2A43B] ${checkingUpdate ? 'animate-spin' : ''}`}
                      />
                      <span>{checkingUpdate ? 'Checking...' : 'Check for Updates'}</span>
                    </button>
                  )}
                </div>

                {updateCheckStatus === 'up-to-date' && !updateAvailable && (
                  <p className="text-xs text-emerald-400">
                    You are running the latest deployed version of MeshVault.
                  </p>
                )}
                {updateAvailable && (
                  <p className="text-xs text-[#E2A43B]">
                    A new version is downloaded and ready. Click Update Now to reload safely.
                  </p>
                )}
                {updateCheckStatus === 'error' && (
                  <p className="text-xs text-rose-400">
                    Could not reach update server. Check your internet connection and retry.
                  </p>
                )}

                <div className="flex items-start justify-between gap-4 border-t border-[#1D232D] pt-4">
                  <div className="space-y-0.5">
                    <span className="text-xs font-semibold text-[#F2F4F7]">
                      Auto-Update When Idle
                    </span>
                    <p className="text-xs text-[#94A0B2]">
                      Automatically apply detected updates when no call or file transfer is active.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoApplyUpdates}
                    onClick={() => void onToggleAutoApplyUpdates(!autoApplyUpdates)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                      autoApplyUpdates ? 'bg-[#E2A43B]' : 'bg-[#232A35]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-[#090B0E] transition-transform ${
                        autoApplyUpdates ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-[#232A35] bg-[#0C0F14] p-5 space-y-3">
                <h3 className="text-sm font-semibold text-[#F2F4F7]">
                  Export Encrypted Local Database
                </h3>
                <p className="text-xs text-[#94A0B2] leading-relaxed">
                  Downloads a JSON archive of your Dexie IndexedDB tables. Messages, media blobs,
                  and private keys remain AES-256-GCM encrypted inside the export file.
                </p>
                <button
                  type="button"
                  onClick={() => void handleExportBackup()}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#2A3342] bg-[#161B23] px-4 py-2.5 text-xs font-semibold text-[#F2F4F7] hover:bg-[#1E2530] transition-colors min-h-[42px]"
                >
                  <Download className="h-4 w-4 text-[#E2A43B]" />
                  <span>Download Encrypted Backup</span>
                </button>
              </div>

              <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-5 space-y-3">
                <div className="flex items-center gap-2 text-rose-400">
                  <ShieldAlert className="h-4 w-4" />
                  <h3 className="text-sm font-semibold">Wipe Local Encrypted Vault</h3>
                </div>
                <p className="text-xs text-[#94A0B2] leading-relaxed">
                  Permanently destroys this device&apos;s IndexedDB database, private keys,
                  contacts, messages, and cached media blobs. Cannot be undone.
                </p>

                {!confirmWipe ? (
                  <button
                    type="button"
                    onClick={() => setConfirmWipe(true)}
                    className="inline-flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 transition-colors min-h-[42px]"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>Wipe Local Database</span>
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => void onWipeDatabase()}
                      className="rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-rose-500 transition-colors min-h-[42px]"
                    >
                      Confirm Permanent Wipe
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmWipe(false)}
                      className="rounded-xl border border-[#2A3342] px-4 py-2.5 text-xs font-medium text-[#CBD5E1] hover:bg-[#1A212C] min-h-[42px]"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
