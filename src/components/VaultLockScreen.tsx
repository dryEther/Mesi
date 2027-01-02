import React, { useState } from 'react';
import { Fingerprint, ShieldCheck, Unlock } from 'lucide-react';
import type { VaultLockConfig } from '../types/protocol';
import { unlockLocalVaultWithBiometric, unlockLocalVaultWithPin } from '../storage/db';
import { triggerHaptic } from '../utils/haptics';
import { SiloLogo } from './SiloLogo';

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
  const [bioChecking, setBioChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const labelName = displayName || lockConfig.displayNameHint;
  const biometricEnabled = Boolean(lockConfig.biometric?.enabled);

  const handleBiometricUnlock = async () => {
    if (bioChecking || checking) return;
    setBioChecking(true);
    setError(null);
    try {
      const ok = await unlockLocalVaultWithBiometric(lockConfig);
      if (ok) {
        triggerHaptic('success');
        await onUnlock();
      } else {
        setError('Biometric unlock unavailable. Enter your Vault PIN below.');
      }
    } catch (err) {
      triggerHaptic('warning');
      setError(
        err instanceof Error && err.name !== 'NotAllowedError'
          ? err.message
          : 'Biometric prompt cancelled. Enter your Vault PIN below.'
      );
    } finally {
      setBioChecking(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim() || checking || bioChecking) return;
    setChecking(true);
    setError(null);
    try {
      const verdict = await unlockLocalVaultWithPin(lockConfig, pin);
      if (verdict === 'unlock') {
        triggerHaptic('success');
        setPin('');
        await onUnlock();
      } else if (verdict === 'duress') {
        // Silent Emergency Wipe: clears local device data into a fresh empty state
        setPin('');
        await onDuressWipe();
      } else {
        triggerHaptic('warning');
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
      <div className="w-full max-w-sm rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] p-6 sm:p-7 space-y-5 shadow-sm">
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="w-14 h-14 rounded-2xl bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center shadow-xs">
            <SiloLogo className="w-8 h-8 text-[var(--mv-text)]" />
          </div>
          <div className="space-y-1">
            <h1 className="text-xl font-bold tracking-tight">Silo is Locked</h1>
            <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
              {labelName
                ? `Unlock ${labelName}'s messages on this device.`
                : 'Unlock your encrypted messages on this device.'}
            </p>
          </div>
        </div>

        {biometricEnabled && (
          <div className="space-y-3">
            <button
              type="button"
              disabled={bioChecking || checking}
              onClick={() => void handleBiometricUnlock()}
              className="w-full min-h-[52px] rounded-2xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] disabled:opacity-60 text-[var(--mv-accent-text)] font-semibold text-sm flex items-center justify-center gap-2.5 transition active:scale-[0.98] cursor-pointer"
            >
              <Fingerprint className="w-5 h-5" />
              <span>{bioChecking ? 'Verifying…' : 'Unlock with Face ID / Fingerprint'}</span>
            </button>
            <div className="flex items-center gap-3 text-[11px] text-[var(--mv-text-subtle)]">
              <div className="h-px flex-1 bg-[var(--mv-border)]" />
              <span>or enter Vault PIN</span>
              <div className="h-px flex-1 bg-[var(--mv-border)]" />
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <input
            type="password"
            inputMode="text"
            autoFocus={!biometricEnabled}
            autoComplete="current-password"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="Enter Vault PIN"
            className="w-full min-h-[50px] px-4 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-center text-base font-mono tracking-widest text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)] placeholder:tracking-normal"
          />

          {error && (
            <div className="text-xs text-[var(--mv-danger)] text-center font-medium leading-relaxed">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={checking || bioChecking || !pin.trim()}
            className={`w-full min-h-[50px] rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer disabled:opacity-50 ${
              biometricEnabled
                ? 'bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-[var(--mv-text)] border border-[var(--mv-border)]'
                : 'bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)]'
            }`}
          >
            <Unlock className="w-4 h-4" />
            <span>{checking ? 'Unlocking…' : 'Unlock with PIN'}</span>
          </button>
        </form>

        <div className="pt-2 border-t border-[var(--mv-border)] flex items-center justify-center gap-1.5 text-[11px] text-[var(--mv-text-muted)]">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--mv-success)] shrink-0" />
          <span>
            {lockConfig.biometric?.enabled
              ? lockConfig.biometric.mode === 'prf'
                ? 'Hardware biometric & PIN encryption active'
                : 'Biometric & Vault PIN protection active'
              : lockConfig.wrappedDek
                ? 'Local data stays encrypted until unlocked'
                : 'Protected by your local Vault PIN'}
          </span>
        </div>
      </div>
    </div>
  );
};
