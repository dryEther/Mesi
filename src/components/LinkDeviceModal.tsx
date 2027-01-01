import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import type { ContactRecord, UserIdentitySecrets } from '../types/protocol';
import {
  createDeviceLinkToken,
  formatPairingCode,
  generatePairingCode,
} from '../crypto/deviceLink';
import { encryptVaultBackupSnapshot } from '../storage/db';
import { uploadEncryptedVaultBackup } from '../network/relayClient';
import { downloadEncryptedBackupFile } from '../storage/folderBackup';

interface LinkDeviceModalProps {
  identity: UserIdentitySecrets;
  contacts: ContactRecord[];
  onClose: () => void;
}

export const LinkDeviceModal: React.FC<LinkDeviceModalProps> = ({
  identity,
  contacts,
  onClose,
}) => {
  const [pairingCode, setPairingCode] = useState('');
  const [linkToken, setLinkToken] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [expiresAt, setExpiresAt] = useState(0);
  const [remainingSec, setRemainingSec] = useState(120);
  const [copied, setCopied] = useState(false);
  const [syncStatus, setSyncStatus] = useState<'syncing' | 'ready' | 'offline'>('syncing');
  const [downloadingHistory, setDownloadingHistory] = useState(false);
  const [historyNote, setHistoryNote] = useState<string | null>(null);

  const regenerate = useCallback(async () => {
    const code = generatePairingCode();
    const { token, expiresAt: exp } = await createDeviceLinkToken({
      identity,
      pairingCode: code,
      ttlMs: 120_000,
    });
    const qr = await QRCode.toDataURL(token, {
      width: 240,
      margin: 2,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    });
    setPairingCode(code);
    setLinkToken(token);
    setQrDataUrl(qr);
    setExpiresAt(exp);
    setRemainingSec(120);
    setCopied(false);
  }, [identity]);

  useEffect(() => {
    void regenerate();
    // Refresh encrypted contact & profile backup on the server so the new device gets contacts right away
    void (async () => {
      try {
        const blob = await encryptVaultBackupSnapshot(identity, contacts);
        await uploadEncryptedVaultBackup(identity, blob);
        setSyncStatus('ready');
      } catch {
        setSyncStatus('offline');
      }
    })();
  }, [contacts, identity, regenerate]);

  useEffect(() => {
    if (!expiresAt) return;
    const id = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      setRemainingSec(left);
    }, 500);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  const handleCopyToken = async () => {
    if (!linkToken) return;
    await navigator.clipboard.writeText(linkToken).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleSaveHistoryFile = async () => {
    setDownloadingHistory(true);
    setHistoryNote(null);
    try {
      const res = await downloadEncryptedBackupFile({
        identity,
        encryptionMode: 'account-key',
      });
      setHistoryNote(
        `Saved ${res.fileName}. Transfer it to your new device and import it in Settings -> Backups (unlocks automatically with your account).`
      );
    } catch (err) {
      setHistoryNote(err instanceof Error ? err.message : 'Could not create backup file.');
    } finally {
      setDownloadingHistory(false);
    }
  };

  const expired = remainingSec <= 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md max-h-[92dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-5 sm:p-6 pb-safe space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-[var(--mv-accent)]" />
            <h2 className="text-base font-bold text-[var(--mv-text)]">Link Another Device</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center text-[var(--mv-text-muted)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <ol className="text-xs text-[var(--mv-text-muted)] space-y-1.5 list-decimal list-inside leading-relaxed">
          <li>Open MeshVault on your other phone or computer and tap <strong className="text-[var(--mv-text)]">Sign In</strong>.</li>
          <li>Choose <strong className="text-[var(--mv-text)]">Scan QR Code</strong> (or paste the code below).</li>
          <li>Enter the 6-digit confirmation code to finish linking.</li>
        </ol>

        <div className="p-4 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] flex flex-col items-center gap-3">
          {qrDataUrl && (
            <div className="relative p-3 rounded-2xl bg-white shadow-sm">
              <img
                src={qrDataUrl}
                alt="Device linking QR code"
                className={`w-48 h-48 ${expired ? 'opacity-25 blur-[2px]' : ''}`}
              />
              {expired && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <button
                    type="button"
                    onClick={() => void regenerate()}
                    className="min-h-[44px] px-4 rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] text-xs font-semibold flex items-center gap-1.5 shadow cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Refresh QR</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="text-center space-y-1">
            <div className="text-[11px] text-[var(--mv-text-muted)]">6-Digit Confirmation Code</div>
            <div className="text-2xl font-bold font-mono tracking-[0.2em] tabular-nums text-[var(--mv-accent)]">
              {formatPairingCode(pairingCode)}
            </div>
            <div className="text-[11px] text-[var(--mv-text-muted)] font-mono tabular-nums">
              {expired
                ? 'Code expired — refresh to generate a new one'
                : `Expires in ${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, '0')}`}
            </div>
          </div>

          <div className="w-full grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={handleCopyToken}
              disabled={expired}
              className="min-h-[44px] px-3 rounded-xl bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-[var(--mv-success)]" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
              )}
              <span>{copied ? 'Copied' : 'Copy Link Code'}</span>
            </button>
            <button
              type="button"
              onClick={() => void regenerate()}
              className="min-h-[44px] px-3 rounded-xl bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
              <span>New Code</span>
            </button>
          </div>
        </div>

        {/* Optional Chat History Carry-Over */}
        <div className="p-3.5 rounded-2xl bg-[var(--mv-surface-2)]/70 border border-[var(--mv-border)] space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-[var(--mv-text)]">
                Want your older chat history on the new device?
              </div>
              <p className="text-[11px] text-[var(--mv-text-muted)] leading-relaxed">
                Contacts &amp; future messages sync automatically. To also copy past chats, save an encrypted backup file and open it on the new device.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleSaveHistoryFile()}
            disabled={downloadingHistory}
            className="w-full min-h-[42px] px-3 rounded-xl bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-xs font-semibold text-[var(--mv-text)] flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
            <span>{downloadingHistory ? 'Preparing Backup…' : 'Save Encrypted Chat History File'}</span>
          </button>
          {historyNote && (
            <p className="text-[11px] text-[var(--mv-success)] leading-relaxed">{historyNote}</p>
          )}
        </div>

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-[var(--mv-text-muted)]">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--mv-success)] shrink-0" />
          <span>
            {syncStatus === 'ready'
              ? 'Contacts synced · Both devices can stay signed in together'
              : 'Your QR code is locked with the 6-digit confirmation code'}
          </span>
        </div>
      </div>
    </div>
  );
};
