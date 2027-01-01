import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Flame, Lock, ShieldCheck, X } from 'lucide-react';
import type { MessageRecord } from '../types/protocol';
import { formatBurnDurationLabel } from '../network/syncEngine';

interface MessageInfoModalProps {
  message: MessageRecord;
  onClose: () => void;
}

function formatFullTs(ts?: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function friendlyStatus(status: MessageRecord['status']): string {
  switch (status) {
    case 'queued':
      return 'Waiting to send';
    case 'stored':
      return 'Sent';
    case 'delivered':
      return 'Delivered';
    case 'read':
      return 'Read';
    case 'failed':
      return 'Could not send';
    default:
      return status;
  }
}

export const MessageInfoModal: React.FC<MessageInfoModalProps> = ({ message, onClose }) => {
  const [showTech, setShowTech] = useState(false);

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)] p-5 pb-safe space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[var(--mv-success)]" />
            <h2 className="text-base font-semibold">Message Details</h2>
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

        <div className="rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] p-4 space-y-3 text-xs">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-[var(--mv-accent)] shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-[var(--mv-text)]">
                Protected with end-to-end encryption
              </div>
              <div className="text-[var(--mv-text-muted)] mt-0.5 leading-relaxed">
                Only you and the people in this chat can read this message. Delivery servers cannot read it and delete it right after pickup.
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[var(--mv-border)] grid grid-cols-2 gap-3 font-mono tabular-nums">
            <div>
              <div className="font-sans text-[var(--mv-text-muted)]">Sent</div>
              <div className="text-[var(--mv-text)] mt-0.5">{formatFullTs(message.timestamp)}</div>
            </div>
            <div>
              <div className="font-sans text-[var(--mv-text-muted)]">Delivered</div>
              <div className="text-[var(--mv-text)] mt-0.5">
                {formatFullTs(message.cryptoMeta?.deliveredAt)}
              </div>
            </div>
            <div>
              <div className="font-sans text-[var(--mv-text-muted)]">Read</div>
              <div className="text-[var(--mv-text)] mt-0.5">
                {formatFullTs(message.cryptoMeta?.readAt)}
              </div>
            </div>
            <div>
              <div className="font-sans text-[var(--mv-text-muted)]">Status</div>
              <div className="font-sans text-[var(--mv-text)] mt-0.5">
                {friendlyStatus(message.status)}
              </div>
            </div>
          </div>

          {(Boolean(message.burnAfterSec && message.burnAfterSec > 0) || message.silent) && (
            <div className="pt-3 border-t border-[var(--mv-border)] space-y-1.5">
              {message.burnAfterSec && message.burnAfterSec > 0 && (
                <div className="flex items-center justify-between text-[var(--mv-accent)]">
                  <span className="inline-flex items-center gap-1">
                    <Flame className="w-3.5 h-3.5" />
                    <span>Disappearing Timer</span>
                  </span>
                  <span className="font-mono">
                    {formatBurnDurationLabel(message.burnAfterSec)}
                    {message.expiresAt
                      ? ` · ends ${formatFullTs(message.expiresAt)}`
                      : ' · starts on read'}
                  </span>
                </div>
              )}
              {message.silent && (
                <div className="flex items-center justify-between">
                  <span className="text-[var(--mv-text-muted)]">Delivery Mode</span>
                  <span className="text-[var(--mv-text-secondary)]">Sent silently</span>
                </div>
              )}
            </div>
          )}

          {/* Optional Collapsible Technical Details */}
          <div className="pt-3 border-t border-[var(--mv-border)]">
            <button
              type="button"
              onClick={() => setShowTech((v) => !v)}
              className="w-full flex items-center justify-between text-[11px] font-medium text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] cursor-pointer"
            >
              <span>Technical details</span>
              {showTech ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>

            {showTech && (
              <div className="mt-2.5 space-y-1.5 text-[11px] text-[var(--mv-text-muted)]">
                <div>
                  <div>Encryption protocol</div>
                  <div className="font-mono text-[var(--mv-text)] mt-0.5 break-words">
                    {message.cryptoMeta?.cipher ||
                      'PQXDH + Double Ratchet (ML-KEM-768 / AES-256-GCM)'}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>Message ID</span>
                  <span className="font-mono text-[var(--mv-text-secondary)] truncate max-w-[200px]">
                    {message.id}
                  </span>
                </div>
                {message.cryptoMeta?.senderDeviceId && (
                  <div className="flex items-center justify-between gap-2">
                    <span>Sender device</span>
                    <span className="font-mono text-[var(--mv-text-secondary)] truncate max-w-[200px]">
                      {message.cryptoMeta.senderDeviceId}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
