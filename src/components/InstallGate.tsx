import React, { useState } from 'react';
import {
  ArrowRight,
  Bell,
  Download,
  KeyRound,
  Lock,
  Share,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface InstallGateProps {
  onBypassPreview?: () => void;
  hasPendingInvite?: boolean;
}

export const InstallGate: React.FC<InstallGateProps> = ({
  onBypassPreview,
  hasPendingInvite,
}) => {
  const { isInstallable, isIOS, isInIframe, install } = usePWAInstall();
  const [installFeedback, setInstallFeedback] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const handleInstall = async () => {
    setInstalling(true);
    setInstallFeedback(null);
    try {
      const outcome = await install();
      if (outcome === 'accepted') {
        setInstallFeedback('Installing MeshVault… open it from your Home Screen once ready.');
      } else if (outcome === 'dismissed') {
        setInstallFeedback('Installation canceled. You can install anytime from your browser menu.');
      } else {
        setInstallFeedback(
          'Use your browser menu (⋮ or Share) and choose "Install app" or "Add to Home Screen".'
        );
      }
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[var(--mv-bg)] text-[var(--mv-text)] flex flex-col justify-center px-5 py-8 pt-safe pb-safe">
      <div className="w-full max-w-md mx-auto space-y-6">
        <div className="text-center space-y-3">
          <div className="w-16 h-16 mx-auto rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] flex items-center justify-center shadow-sm">
            <ShieldCheck className="w-8 h-8 text-[var(--mv-accent)]" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Install MeshVault</h1>
            <p className="text-sm text-[var(--mv-text-muted)] leading-relaxed">
              {hasPendingInvite
                ? 'A friend invited you to chat privately. Install MeshVault for full-screen messaging and instant alerts.'
                : 'Add MeshVault to your Home Screen for full-screen private chats, theft-locked storage, and instant notifications.'}
            </p>
          </div>
        </div>

        <div className="rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-5 space-y-3.5 shadow-sm">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-[var(--mv-accent)] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-semibold">Protected on Your Device</div>
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                Messages are encrypted end-to-end and can be locked with a Vault PIN so a lost or stolen phone stays private.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <Bell className="w-5 h-5 text-[var(--mv-accent)] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-semibold">Locked-Screen Alerts</div>
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                Receive alerts for new messages and voice notes even when your phone is locked.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <KeyRound className="w-5 h-5 text-[var(--mv-accent)] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-semibold">No Phone Number Needed</div>
              <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                Sign in across devices with a quick QR scan or your 12-word recovery phrase.
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          {isInstallable ? (
            <button
              type="button"
              onClick={() => void handleInstall()}
              disabled={installing}
              className="w-full min-h-[52px] rounded-2xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] font-semibold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>{installing ? 'Installing…' : 'Install MeshVault App'}</span>
            </button>
          ) : isIOS ? (
            <div className="rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-4 space-y-2 text-xs text-[var(--mv-text-secondary)]">
              <div className="font-semibold text-[var(--mv-text)] flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-[var(--mv-accent)]" />
                <span>Install on iPhone / iPad</span>
              </div>
              <p className="leading-relaxed">
                1. Tap the <Share className="inline w-3.5 h-3.5 mx-0.5 text-[var(--mv-accent)]" /> Share icon in Safari.
                <br />
                2. Scroll down and tap <strong>Add to Home Screen</strong>.
                <br />
                3. Open MeshVault from your Home Screen.
              </p>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void handleInstall()}
              className="w-full min-h-[52px] rounded-2xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>How to Install</span>
            </button>
          )}

          {installFeedback && (
            <p className="text-xs text-center text-[var(--mv-text-muted)]">{installFeedback}</p>
          )}

          {onBypassPreview && (
            <button
              type="button"
              onClick={onBypassPreview}
              className="w-full min-h-[46px] rounded-2xl bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-xs font-semibold text-[var(--mv-text-secondary)] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>{isInIframe ? 'Continue in Browser Preview' : 'Continue in Browser'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
