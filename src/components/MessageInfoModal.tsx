import React from 'react';
import { Flame, Lock, ShieldCheck, X } from 'lucide-react';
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

export const MessageInfoModal: React.FC<MessageInfoModalProps> = ({ message, onClose }) => {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#11151B] border border-[#232A35] p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#34C77B]" />
            <h2 className="text-base font-semibold text-[#F3F5F8]">Message Security Info</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#8C96A6] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="rounded-2xl bg-[#090B0E] border border-[#232A35] p-3.5 space-y-2.5 text-xs">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-[#E2A43B] shrink-0 mt-0.5" />
            <div>
              <div className="text-[#8C96A6]">Cipher Suite</div>
              <div className="font-mono text-[#F3F5F8] mt-0.5">
                {message.cryptoMeta?.cipher || 'PQXDH + Double Ratchet (ML-KEM-768 / AES-256-GCM)'}
              </div>
            </div>
          </div>

          <div className="pt-2.5 border-t border-[#232A35] grid grid-cols-2 gap-3 font-mono tabular-nums">
            <div>
              <div className="font-sans text-[#8C96A6]">Sent</div>
              <div className="text-[#F3F5F8] mt-0.5">{formatFullTs(message.timestamp)}</div>
            </div>
            <div>
              <div className="font-sans text-[#8C96A6]">Relay Dropbox</div>
              <div className="text-[#F3F5F8] mt-0.5">{formatFullTs(message.cryptoMeta?.storedAt)}</div>
            </div>
            <div>
              <div className="font-sans text-[#8C96A6]">Delivered</div>
              <div className="text-[#F3F5F8] mt-0.5">
                {formatFullTs(message.cryptoMeta?.deliveredAt)}
              </div>
            </div>
            <div>
              <div className="font-sans text-[#8C96A6]">Read</div>
              <div className="text-[#F3F5F8] mt-0.5">{formatFullTs(message.cryptoMeta?.readAt)}</div>
            </div>
          </div>

          <div className="pt-2.5 border-t border-[#232A35] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[#8C96A6]">Delivery Status</span>
              <span className="font-mono text-[#F3F5F8] capitalize">{message.status}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#8C96A6]">Message ID</span>
              <span className="font-mono text-[#C8D0DC] truncate max-w-[200px]">{message.id}</span>
            </div>
            {message.cryptoMeta?.senderDeviceId && (
              <div className="flex items-center justify-between">
                <span className="text-[#8C96A6]">Device ID</span>
                <span className="font-mono text-[#C8D0DC] truncate max-w-[200px]">
                  {message.cryptoMeta.senderDeviceId}
                </span>
              </div>
            )}
            {message.burnAfterSec && message.burnAfterSec > 0 && (
              <div className="flex items-center justify-between text-[#E2A43B]">
                <span className="inline-flex items-center gap-1">
                  <Flame className="w-3.5 h-3.5" />
                  <span>Disappearing Timer</span>
                </span>
                <span className="font-mono">
                  {formatBurnDurationLabel(message.burnAfterSec)}
                  {message.expiresAt ? ` · expires ${formatFullTs(message.expiresAt)}` : ' · starts on read'}
                </span>
              </div>
            )}
            {message.silent && (
              <div className="flex items-center justify-between">
                <span className="text-[#8C96A6]">Delivery Mode</span>
                <span className="text-[#C8D0DC]">Silent Whisper</span>
              </div>
            )}
          </div>
        </div>

        <p className="text-[11px] text-[#8C96A6] leading-relaxed">
          Sealed end-to-end before leaving the sender&apos;s device. Federated relays only forward opaque ciphertext and delete envelopes immediately after delivery acknowledgement.
        </p>
      </div>
    </div>
  );
};
