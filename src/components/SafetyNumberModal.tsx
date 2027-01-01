import React from 'react';
import { CheckCircle2, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { ContactRecord } from '../types/protocol';
import { Avatar } from './Avatar';

interface SafetyNumberModalProps {
  contact: ContactRecord;
  onClose: () => void;
  onToggleVerified: (contact: ContactRecord, verified: boolean) => void;
}

export const SafetyNumberModal: React.FC<SafetyNumberModalProps> = ({
  contact,
  onClose,
  onToggleVerified,
}) => {
  const groups = contact.safetyNumber.split(' ');

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)] p-5 sm:p-6 pb-safe space-y-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {contact.verified ? (
              <ShieldCheck className="w-5 h-5 text-[var(--mv-success)]" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-[var(--mv-accent)]" />
            )}
            <h2 className="text-base font-semibold">Verify Security Code</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center text-[var(--mv-text-muted)] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex items-center gap-3">
          <Avatar name={contact.displayName} avatarDataUrl={contact.avatarDataUrl} size="lg" />
          <div className="min-w-0 space-y-0.5">
            <div className="text-sm font-semibold text-[var(--mv-text)] truncate">
              {contact.displayName}
            </div>
            <div className="text-xs font-mono text-[var(--mv-text-muted)] truncate">
              @{contact.handle}
            </div>
          </div>
        </div>

        {contact.keyChangedWarning && (
          <div className="p-3 rounded-xl bg-[var(--mv-danger-soft)] border border-[var(--mv-danger)]/30 text-xs text-[var(--mv-danger)]">
            {contact.displayName}&apos;s security code changed (for example, after reinstalling on a new device). Compare these numbers in person or on another channel to confirm it&apos;s really them.
          </div>
        )}

        <div className="p-4 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] grid grid-cols-4 gap-y-3 gap-x-2 text-center font-mono text-sm tracking-wider text-[var(--mv-text)]">
          {groups.map((grp, i) => (
            <span key={i}>{grp}</span>
          ))}
        </div>

        <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
          If these numbers match what <strong className="text-[var(--mv-text)]">{contact.displayName}</strong> sees on their screen, your chat is protected and nobody is in the middle.
        </p>

        <button
          type="button"
          onClick={() => onToggleVerified(contact, !contact.verified)}
          className={`w-full min-h-[48px] rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer ${
            contact.verified
              ? 'bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[var(--mv-text-secondary)]'
              : 'bg-[var(--mv-success)] hover:opacity-90 text-white'
          }`}
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{contact.verified ? 'Remove Verification Mark' : 'Mark as Verified'}</span>
        </button>
      </div>
    </div>
  );
};
