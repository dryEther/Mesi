import React, { useState } from 'react';
import { Lock, ShieldCheck, Unlock } from 'lucide-react';
import type { VaultLockConfig } from '../types/protocol';
import { verifyVaultPin } from '../crypto/vaultLock';

interface VaultLockScreenProps {
  lockConfig: VaultLockConfig;
  displayName?: string;
  onUnlock: () => void;
  onDuressWipe: () => Promise<void>;
}

export const VaultLockScreen: React.FC<VaultLockScreenProps> = ({
  lockConfig,
  displayName,
  onUnlock,
  onDuressWipe,
}) => {
  const [pin, setPin] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim() || checking) return;
    setChecking(true);
    setError(null);
    try {
      const verdict = await verifyVaultPin(lockConfig, pin);
      if (verdict === 'unlock') {
        setPin('');
        onUnlock();
      } else if (verdict === 'duress') {
        // Silent Panic Duress Wipe: atomically destroys local vault & opens clean empty state
        setPin('');
        await onDuressWipe();
      } else {
        setError('Incorrect PIN or passphrase.');
        setPin('');
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] bg-[#090B0E] text-[#F3F5F8] flex items-center justify-center px-5">
      <div className="w-full max-w-sm rounded-3xl bg-[#11151B] border border-[#232A35] p-6 sm:p-7 space-y-6">
        <div className="text-center space-y-2.5">
          <div className="w-14 h-14 rounded-2xl bg-[#171C24] border border-[#232A35] flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6 text-[#E2A43B]" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">Vault Locked</h1>
          <p className="text-xs text-[#8C96A6]">
            {displayName ? `Enter PIN to unlock ${displayName}'s encrypted vault.` : 'Enter your PIN or passphrase to unlock MeshVault.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            value={pin}
            onChange={(e) => {
              setPin(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Enter Vault PIN"
            className="w-full min-h-[50px] px-4 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-center font-mono text-base tracking-[0.25em] text-[#F3F5F8] placeholder:tracking-normal placeholder:font-sans placeholder:text-sm placeholder:text-[#5B6575]"
          />

          {error && <div className="text-xs text-center text-[#F8A5A5]">{error}</div>}

          <button
            type="submit"
            disabled={!pin.trim() || checking}
            className="w-full min-h-[48px] rounded-xl bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Unlock className="w-4 h-4" />
            <span>{checking ? 'Verifying...' : 'Unlock Vault'}</span>
          </button>
        </form>

        <div className="pt-2 border-t border-[#232A35] flex items-center justify-center gap-1.5 text-[11px] text-[#8C96A6]">
          <ShieldCheck className="w-3.5 h-3.5 text-[#34C77B]" />
          <span>Local keys protected · Zero-knowledge storage</span>
        </div>
      </div>
    </div>
  );
};
