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
    const result = await install();
    setInstalling(false);
    if (result === 'dismissed') {
      setInstallFeedback('Tap Install MeshVault whenever you are ready.');
    } else if (result === 'unavailable') {
      setInstallFeedback(
        isIOS
          ? 'In Safari, tap the Share button below and choose "Add to Home Screen".'
          : 'Open your browser menu (⋮) and choose "Install app" or "Add to Home screen".'
      );
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#090B0E] text-[#F3F5F8] flex flex-col justify-between px-5 py-8 sm:px-8">
      <div className="max-w-4xl w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#171C24] border border-[#232A35] flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-[#E2A43B]" />
          </div>
          <span className="text-base font-semibold tracking-tight">MeshVault</span>
        </div>

        {(isInIframe || onBypassPreview) && (
          <button
            type="button"
            onClick={onBypassPreview}
            className="min-h-[44px] px-4 rounded-xl border border-[#232A35] bg-[#11151B] hover:bg-[#171C24] text-xs font-medium text-[#C8D0DC] transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <span>Open Preview</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <main className="max-w-4xl w-full mx-auto my-auto py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
        <div className="lg:col-span-7 space-y-5">
          {hasPendingInvite && (
            <div className="p-3.5 rounded-xl bg-[#171C24] border border-[#E2A43B]/40 text-sm text-[#F3F5F8]">
              Someone invited you to chat on MeshVault. Install the app to connect privately.
            </div>
          )}

          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight leading-[1.1] text-[#F3F5F8]">
            Private messaging built to stay private forever.
          </h1>
          <p className="text-base text-[#8C96A6] leading-relaxed max-w-lg">
            Chats, voice notes, encrypted groups, and disappearing secrets protected with next-generation post-quantum encryption—delivering reliably even when your phone is locked.
          </p>

          <div className="space-y-2.5 pt-2 text-sm text-[#C8D0DC]">
            <div className="flex items-center gap-3">
              <Lock className="w-4 h-4 text-[#E2A43B] shrink-0" />
              <span>Messages, voice notes, and files stay encrypted inside your local vault</span>
            </div>
            <div className="flex items-center gap-3">
              <Bell className="w-4 h-4 text-[#E2A43B] shrink-0" />
              <span>Instant notifications even when the screen is locked</span>
            </div>
            <div className="flex items-center gap-3">
              <KeyRound className="w-4 h-4 text-[#E2A43B] shrink-0" />
              <span>No phone number or email required · 12-word recovery</span>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5">
          <div className="rounded-3xl bg-[#11151B] border border-[#232A35] p-6 space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[#E2A43B]/15 border border-[#E2A43B]/30 flex items-center justify-center shrink-0">
                <Smartphone className="w-5 h-5 text-[#E2A43B]" />
              </div>
              <div>
                <h2 className="text-base font-semibold">Install MeshVault</h2>
                <p className="text-xs text-[#8C96A6]">Takes a second · works offline</p>
              </div>
            </div>

            {isIOS ? (
              <ol className="space-y-2.5 text-sm text-[#C8D0DC]">
                <li className="flex items-start gap-3 p-3 rounded-xl bg-[#171C24] border border-[#232A35]">
                  <span className="text-xs font-semibold text-[#E2A43B] mt-0.5">1.</span>
                  <span>
                    Tap <Share className="inline w-3.5 h-3.5 mx-0.5 text-[#E2A43B]" />{' '}
                    <strong className="text-[#F3F5F8]">Share</strong> in Safari.
                  </span>
                </li>
                <li className="flex items-start gap-3 p-3 rounded-xl bg-[#171C24] border border-[#232A35]">
                  <span className="text-xs font-semibold text-[#E2A43B] mt-0.5">2.</span>
                  <span>
                    Tap <strong className="text-[#F3F5F8]">Add to Home Screen</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-3 p-3 rounded-xl bg-[#171C24] border border-[#232A35]">
                  <span className="text-xs font-semibold text-[#E2A43B] mt-0.5">3.</span>
                  <span>
                    Open <strong className="text-[#F3F5F8]">MeshVault</strong> from your Home Screen.
                  </span>
                </li>
              </ol>
            ) : (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={handleInstall}
                  disabled={installing}
                  className="w-full min-h-[48px] px-5 rounded-xl bg-[#E2A43B] hover:bg-[#EDA93E] active:scale-[0.99] text-[#090B0E] font-semibold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-4 h-4" />
                  <span>{installing ? 'Installing...' : 'Install MeshVault'}</span>
                </button>

                {!isInstallable && !installFeedback && (
                  <p className="text-xs text-[#8C96A6] leading-relaxed">
                    {isInIframe
                      ? 'Open the app link directly in your browser to install, or tap Open Preview above.'
                      : 'You can also tap your browser menu and select "Install app" or "Add to Home screen".'}
                  </p>
                )}

                {installFeedback && (
                  <div className="p-3 rounded-xl bg-[#171C24] border border-[#232A35] text-xs text-[#C8D0DC]">
                    {installFeedback}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="max-w-4xl w-full mx-auto text-center text-xs text-[#5B6575]">
        End-to-end encrypted · Quantum-resistant
      </footer>
    </div>
  );
};
