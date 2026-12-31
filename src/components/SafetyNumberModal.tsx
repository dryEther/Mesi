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
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#11151B] border border-[#232A35] p-6 space-y-5">
        <div className="w-10 h-1.5 rounded-full bg-[#232A35] mx-auto sm:hidden" />

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {contact.verified ? (
              <ShieldCheck className="w-5 h-5 text-[#34C77B]" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-[#E2A43B]" />
            )}
            <h2 className="text-base font-semibold">Verify Safety Number</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#8C96A6] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex items-center gap-3">
          <Avatar name={contact.displayName} avatarDataUrl={contact.avatarDataUrl} size="lg" />
          <div className="min-w-0 space-y-0.5">
            <div className="text-sm font-semibold text-[#F3F5F8] truncate">{contact.displayName}</div>
            <div className="text-xs font-mono text-[#8C96A6] truncate">{contact.fullHandle}</div>
          </div>
        </div>

        {contact.keyChangedWarning && (
          <div className="p-3 rounded-xl bg-[#E85D5D]/10 border border-[#E85D5D]/30 text-xs text-[#F8A5A5]">
            This contact&apos;s cryptographic identity keys changed (for example, after reinstalling without a seed phrase). Compare the numbers below in person or over a call before trusting.
          </div>
        )}

        <div className="p-4 rounded-2xl bg-[#090B0E] border border-[#232A35] grid grid-cols-4 gap-y-3 gap-x-2 text-center font-mono text-sm tracking-wider text-[#F3F5F8]">
          {groups.map((grp, i) => (
            <span key={i}>{grp}</span>
          ))}
        </div>

        <p className="text-xs text-[#8C96A6] leading-relaxed">
          Compare these 48 digits with <strong className="text-[#F3F5F8]">{contact.displayName}</strong> out-of-band. They are computed from both users&apos; hybrid Ed25519 + ML-DSA-65 root keys.
        </p>

        <button
          type="button"
          onClick={() => onToggleVerified(contact, !contact.verified)}
          className={`w-full min-h-[48px] rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer ${
            contact.verified
              ? 'bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-[#C8D0DC]'
              : 'bg-[#34C77B] hover:bg-[#2EB870] text-[#090B0E]'
          }`}
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{contact.verified ? 'Remove Verification Mark' : 'Mark as Verified'}</span>
        </button>
      </div>
    </div>
  );
};
