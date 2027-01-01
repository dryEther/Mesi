import React, { useState } from 'react';
import { Lock, ShieldCheck, Unlock } from 'lucide-react';
import type { VaultLockConfig } from '../types/protocol';
import { unlockLocalVaultWithPin } from '../storage/db';

interface VaultLockScreenProps {
  lockConfig: VaultLockConfig;
  displayName?: string;
  onUnlock: () => Promise<void> | void;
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

  const labelName = displayName || lockConfig.displayNameHint;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim() || checking) return;
    setChecking(true);
    setError(null);
    try {
      const verdict = await unlockLocalVaultWithPin(lockConfig, pin);
      if (verdict === 'unlock') {
        setPin('');
        await onUnlock();
      } else if (verdict === 'duress') {
        // Silent Emergency Wipe: clears local device data into a fresh empty state
        setPin('');
        await onDuressWipe();
      } else {
        setError('Incorrect PIN. Please try again.');
        setPin('');
      }
    } catch {
      setError('Could not unlock. Please try again.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[var(--mv-bg)] text-[var(--mv-text)] flex flex-col items-center justify-center p-5 pt-safe pb-safe">
      <div className="w-full max-w-sm rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-6 sm:p-7 space-y-6 shadow-sm">
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="w-14 h-14 rounded-2xl bg-[var(--mv-accent-soft)] border border-[var(--mv-accent)]/30 flex items-center justify-center">
            <Lock className="w-6 h-6 text-[var(--mv-accent)]" />
          </div>
          <div className="space-y-1">
            <h1 className="text-xl font-bold tracking-tight">MeshVault is Locked</h1>
            <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
              {labelName
                ? `Enter your PIN to unlock ${labelName}'s messages on this device.`
                : 'Enter your PIN to unlock your encrypted messages on this device.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="password"
            inputMode="text"
            autoFocus
            autoComplete="current-password"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="Enter Vault PIN"
            className="w-full min-h-[50px] px-4 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-center text-base font-mono tracking-widest text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)] placeholder:tracking-normal"
          />

          {error && (
            <div className="text-xs text-[var(--mv-danger)] text-center font-medium">{error}</div>
          )}

          <button
            type="submit"
            disabled={checking || !pin.trim()}
            className="w-full min-h-[50px] rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] disabled:opacity-50 text-[var(--mv-accent-text)] font-semibold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
          >
            <Unlock className="w-4 h-4" />
            <span>{checking ? 'Unlocking…' : 'Unlock Vault'}</span>
          </button>
        </form>

        <div className="pt-2 border-t border-[var(--mv-border)] flex items-center justify-center gap-1.5 text-[11px] text-[var(--mv-text-muted)]">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--mv-success)] shrink-0" />
          <span>
            {lockConfig.wrappedDek
              ? 'Local data stays encrypted until unlocked'
              : 'Protected by your local Vault PIN'}
          </span>
        </div>
      </div>
    </div>
  );
};
