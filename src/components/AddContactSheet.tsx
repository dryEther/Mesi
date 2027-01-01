import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Html5Qrcode } from 'html5-qrcode';
import {
  AlertCircle,
  Camera,
  Check,
  Copy,
  Link2,
  QrCode,
  Search,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  ContactRecord,
  InvitePayloadV2,
  RemoteUserBundle,
  UserIdentitySecrets,
} from '../types/protocol';
import {
  computeSafetyNumber,
  computeUserPublicKeyHash,
  verifyDeviceCertificate,
} from '../crypto/pqIdentity';
import { fetchUserBundleViaHomeRelay } from '../network/relayClient';
import {
  decodeInviteLink,
  encodeInviteLink,
  formatFullHandle,
  parseFederatedHandle,
} from '../utils/inviteLink';
import { Avatar } from './Avatar';

interface AddContactSheetProps {
  identity: UserIdentitySecrets;
  initialInvite?: InvitePayloadV2 | null;
  onAddContact: (contact: ContactRecord) => Promise<void>;
  onClose: () => void;
}

export const AddContactSheet: React.FC<AddContactSheetProps> = ({
  identity,
  initialInvite,
  onAddContact,
  onClose,
}) => {
  const [tab, setTab] = useState<'qr' | 'find'>(initialInvite ? 'find' : 'qr');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [foundBundle, setFoundBundle] = useState<{
    bundle: RemoteUserBundle;
    safetyNumber: string;
    verifiedOutOfBand: boolean;
    deliveryToken?: string;
  } | null>(null);

  const [myQrDataUrl, setMyQrDataUrl] = useState<string>('');
  const [myInviteUrl, setMyInviteUrl] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedHandle, setCopiedHandle] = useState(false);

  const [scanning, setScanning] = useState(false);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const [adding, setAdding] = useState(false);

  const myFullHandle = formatFullHandle(identity.handle, identity.homeRelayUrl);

  useEffect(() => {
    let active = true;
    void (async () => {
      const pkHash = await computeUserPublicKeyHash({
        ed25519PublicKey: identity.ed25519PublicKey,
        mlDsa65PublicKey: identity.mlDsa65PublicKey,
      });
      const link = encodeInviteLink({
        v: 2,
        handle: identity.handle,
        relayUrl: identity.homeRelayUrl,
        userId: identity.userId,
        displayName: identity.displayName,
        pkHash,
        ak: identity.accessKey,
      });
      const dataUrl = await QRCode.toDataURL(link, {
        width: 220,
        margin: 2,
        color: { dark: '#090B0E', light: '#FFFFFF' },
      });
      if (active) {
        setMyInviteUrl(link);
        setMyQrDataUrl(dataUrl);
      }
    })();
    return () => {
      active = false;
    };
  }, [identity]);

  const stopScanner = async () => {
    if (scannerRef.current) {
      try {
        if (scannerRef.current.isScanning) await scannerRef.current.stop();
        scannerRef.current.clear();
      } catch {
        // Ignore cleanup errors
      }
      scannerRef.current = null;
    }
    setScanning(false);
  };

  useEffect(() => {
    return () => {
      void stopScanner();
    };
  }, []);

  const lookupInvitePayload = async (invite: InvitePayloadV2) => {
    setError(null);
    setFoundBundle(null);
    setSearching(true);
    try {
      if (invite.userId === identity.userId) {
        throw new Error('That is your own invite link.');
      }
      const bundle = await fetchUserBundleViaHomeRelay({
        homeRelayUrl: identity.homeRelayUrl,
        targetRelayUrl: invite.relayUrl,
        handleOrUserId: invite.handle,
        accessKey: invite.ak,
      });
      const fetchedHash = await computeUserPublicKeyHash(bundle.userPublicKeys);
      if (fetchedHash !== invite.pkHash) {
        throw new Error('This invite link could not be verified. Ask your friend for a fresh link.');
      }
      if (bundle.devices.length > 0) {
        const certOk = await verifyDeviceCertificate(
          bundle.devices[0].device,
          bundle.userPublicKeys
        );
        if (!certOk) {
          throw new Error('Could not verify this contact.');
        }
      }
      const safetyNumber = await computeSafetyNumber(
        {
          ed25519PublicKey: identity.ed25519PublicKey,
          mlDsa65PublicKey: identity.mlDsa65PublicKey,
        },
        bundle.userPublicKeys
      );
      setFoundBundle({
        bundle,
        safetyNumber,
        verifiedOutOfBand: true,
        deliveryToken: invite.ak,
      });
      setTab('find');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not find this person.');
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (initialInvite) void lookupInvitePayload(initialInvite);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInvite]);

  const handleLookup = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setFoundBundle(null);

    const raw = query.trim();
    if (!raw) return;

    if (raw.includes('#invite=')) {
      const parsed = decodeInviteLink(raw);
      if (!parsed) {
        setError('That invite link looks incomplete.');
        return;
      }
      await lookupInvitePayload(parsed);
      return;
    }

    const parsed = parseFederatedHandle(raw, identity.homeRelayUrl);
    if (!parsed) {
      setError('Enter a username like @alex (or @alex@server.com for someone on another server).');
      return;
    }

    setSearching(true);
    try {
      const bundle = await fetchUserBundleViaHomeRelay({
        homeRelayUrl: identity.homeRelayUrl,
        targetRelayUrl: parsed.relayUrl,
        handleOrUserId: parsed.handle,
      });
      if (bundle.userId === identity.userId) {
        throw new Error('That is your own username.');
      }
      if (bundle.devices.length > 0) {
        const certOk = await verifyDeviceCertificate(
          bundle.devices[0].device,
          bundle.userPublicKeys
        );
        if (!certOk) throw new Error('Could not verify this contact.');
      }
      const safetyNumber = await computeSafetyNumber(
        {
          ed25519PublicKey: identity.ed25519PublicKey,
          mlDsa65PublicKey: identity.mlDsa65PublicKey,
        },
        bundle.userPublicKeys
      );
      setFoundBundle({ bundle, safetyNumber, verifiedOutOfBand: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'User not found.');
    } finally {
      setSearching(false);
    }
  };

  const startQrScan = async () => {
    setError(null);
    setScanning(true);
    window.setTimeout(async () => {
      try {
        const scanner = new Html5Qrcode('mv-qr-scanner');
        scannerRef.current = scanner;
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 220, height: 220 } },
          (decodedText) => {
            const invite = decodeInviteLink(decodedText);
            if (invite) {
              void stopScanner();
              void lookupInvitePayload(invite);
            }
          },
          () => {}
        );
      } catch {
        setScanning(false);
        setError('Camera access unavailable. You can paste an invite link in the Search box.');
      }
    }, 100);
  };

  const confirmAdd = async () => {
    if (!foundBundle) return;
    setAdding(true);
    try {
      const { bundle, safetyNumber, verifiedOutOfBand, deliveryToken } = foundBundle;
      const contact: ContactRecord = {
        userId: bundle.userId,
        handle: bundle.handle,
        homeRelayUrl: bundle.homeRelayUrl,
        fullHandle: formatFullHandle(bundle.handle, bundle.homeRelayUrl),
        displayName: bundle.displayName || bundle.handle,
        userPublicKeys: bundle.userPublicKeys,
        safetyNumber,
        verified: verifiedOutOfBand,
        deliveryToken,
        devices: bundle.devices.map((d) => ({
          mailboxId: d.mailboxId,
          deviceId: d.device.deviceId,
          updatedAt: Date.now(),
        })),
        unreadCount: 0,
        createdAt: Date.now(),
      };
      await onAddContact(contact);
      onClose();
    } finally {
      setAdding(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        void stopScanner();
        onClose();
      }}
    >
      <div
        className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)] p-5 sm:p-6 pb-safe space-y-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />

        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">New Chat</h2>
          <button
            type="button"
            onClick={() => {
              void stopScanner();
              onClose();
            }}
            className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center text-[var(--mv-text-muted)] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)]">
          <button
            type="button"
            onClick={() => setTab('qr')}
            className={`min-h-[44px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              tab === 'qr'
                ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] shadow-sm'
                : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
            }`}
          >
            <QrCode className="w-4 h-4" />
            <span>QR &amp; Invite Link</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void stopScanner();
              setTab('find');
            }}
            className={`min-h-[44px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              tab === 'find'
                ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] shadow-sm'
                : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
            }`}
          >
            <Search className="w-4 h-4" />
            <span>Paste Link / Search</span>
          </button>
        </div>

        {tab === 'find' && (
          <div className="space-y-4">
            <form onSubmit={handleLookup} className="space-y-2.5">
              <div className="flex gap-2">
                <input
                  type="text"
                  autoFocus
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Paste invite link or @username"
                  className="flex-1 min-h-[48px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
                />
                <button
                  type="submit"
                  disabled={searching || !query.trim()}
                  className="min-h-[48px] px-5 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] font-semibold text-sm transition-colors cursor-pointer disabled:opacity-50"
                >
                  {searching ? '...' : 'Find'}
                </button>
              </div>
              <p className="text-xs text-[var(--mv-text-muted)]">
                Accounts stay private by default to block spam. Paste a friend&apos;s invite link, or search by <span className="font-mono">@username</span> if they enabled Username Search.
              </p>
            </form>

            {error && (
              <div className="p-3 rounded-xl bg-[var(--mv-danger-soft)] border border-[var(--mv-danger)]/30 text-xs text-[var(--mv-danger)] flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {foundBundle && (
              <div className="p-4 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-full bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center text-base font-bold text-[var(--mv-accent)] shrink-0">
                      {foundBundle.bundle.displayName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-base font-semibold text-[var(--mv-text)] truncate">
                        {foundBundle.bundle.displayName}
                      </div>
                      <div className="text-xs font-mono text-[var(--mv-text-muted)] truncate">
                        @{foundBundle.bundle.handle}
                      </div>
                    </div>
                  </div>
                  {foundBundle.verifiedOutOfBand && (
                    <div className="flex items-center gap-1 text-xs font-semibold text-[var(--mv-success)] shrink-0">
                      <ShieldCheck className="w-4 h-4" />
                      <span>Verified</span>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={confirmAdd}
                  disabled={adding}
                  className="w-full min-h-[48px] rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{adding ? 'Starting...' : 'Message'}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'qr' && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] flex flex-col items-center gap-3">
              {myQrDataUrl && (
                <div className="p-2.5 rounded-2xl bg-white border border-[var(--mv-border)]">
                  <img
                    src={myQrDataUrl}
                    alt="Your MeshVault QR code"
                    className="w-44 h-44 rounded-lg"
                  />
                </div>
              )}
              <div className="flex items-center gap-2.5">
                <Avatar
                  name={identity.displayName}
                  avatarDataUrl={identity.avatarDataUrl}
                  size="sm"
                />
                <div className="text-left">
                  <div className="text-sm font-semibold">{identity.displayName}</div>
                  <div className="text-xs font-mono text-[var(--mv-text-muted)]">
                    @{identity.handle}
                  </div>
                </div>
              </div>
              <div className="w-full grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(myFullHandle).catch(() => {});
                    setCopiedHandle(true);
                    window.setTimeout(() => setCopiedHandle(false), 2000);
                  }}
                  className="min-h-[44px] px-3 rounded-xl bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {copiedHandle ? (
                    <Check className="w-3.5 h-3.5 text-[var(--mv-success)]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
                  )}
                  <span>{copiedHandle ? 'Copied' : 'Copy Username'}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(myInviteUrl).catch(() => {});
                    setCopiedLink(true);
                    window.setTimeout(() => setCopiedLink(false), 2000);
                  }}
                  className="min-h-[44px] px-3 rounded-xl bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {copiedLink ? (
                    <Check className="w-3.5 h-3.5 text-[var(--mv-success)]" />
                  ) : (
                    <Link2 className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                  )}
                  <span>{copiedLink ? 'Copied' : 'Share Link'}</span>
                </button>
              </div>
            </div>

            {!scanning ? (
              <button
                type="button"
                onClick={startQrScan}
                className="w-full min-h-[48px] rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-sm font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                <Camera className="w-4 h-4 text-[var(--mv-accent)]" />
                <span>Scan Friend&apos;s QR Code</span>
              </button>
            ) : (
              <div className="space-y-2">
                <div
                  id="mv-qr-scanner"
                  className="w-full rounded-2xl overflow-hidden border border-[var(--mv-border)]"
                />
                <button
                  type="button"
                  onClick={() => void stopScanner()}
                  className="w-full min-h-[44px] rounded-xl bg-[var(--mv-surface-2)] text-xs text-[var(--mv-text-muted)] cursor-pointer"
                >
                  Cancel Scan
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
