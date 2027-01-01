import React, { useEffect } from 'react';
import {
  Copy,
  Edit3,
  Forward,
  Info,
  Pin,
  PinOff,
  Reply,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { MessageRecord } from '../types/protocol';
import { parseExpressionToken } from '../data/stickers';
import { hapticMenuOpen, hapticSelection } from '../utils/haptics';

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '✅'];

interface MessageActionSheetProps {
  message: MessageRecord;
  isMe: boolean;
  isSavedVault: boolean;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onCopy: () => void;
  onEdit?: () => void;
  onTogglePin: () => void;
  onToggleStar: () => void;
  onForward: () => void;
  onInspectInfo: () => void;
  onDeleteForMe: () => void;
  onDeleteForEveryone?: () => void;
  onClose: () => void;
}

export const MessageActionSheet: React.FC<MessageActionSheetProps> = ({
  message,
  isMe,
  isSavedVault,
  onReact,
  onReply,
  onCopy,
  onEdit,
  onTogglePin,
  onToggleStar,
  onForward,
  onInspectInfo,
  onDeleteForMe,
  onDeleteForEveryone,
  onClose,
}) => {
  const isSticker = Boolean(parseExpressionToken(message.text));
  const canEdit =
    isMe &&
    message.kind === 'text' &&
    !isSticker &&
    !message.deleted &&
    !message.viewOnce &&
    Boolean(onEdit);
  const canCopy = !isSticker && !message.deleted && !message.viewOnce && Boolean(message.text);

  useEffect(() => {
    hapticMenuOpen();
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 mv-scrim-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Message actions"
    >
      <div
        className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)] p-4 pb-safe space-y-3 shadow-2xl mv-sheet-spring-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />

        {!message.deleted && (
          <div className="flex items-center justify-between gap-1 px-1 py-1.5 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)]">
            {QUICK_EMOJIS.map((emoji, idx) => (
              <button
                key={emoji}
                type="button"
                onClick={() => {
                  onReact(emoji);
                  onClose();
                }}
                style={{ animationDelay: `${idx * 18}ms` }}
                className="min-w-[40px] min-h-[44px] flex-1 rounded-xl hover:bg-[var(--mv-surface-2)] text-lg flex items-center justify-center transition-transform duration-150 hover:scale-115 active:scale-90 cursor-pointer mv-emoji-spring-in"
                aria-label={`React with ${emoji}`}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        <div
          style={{ animationDelay: '40ms' }}
          className="divide-y divide-[var(--mv-border)] rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] overflow-hidden text-sm mv-menu-row-in"
        >
          {!message.deleted && (
            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onReply();
                onClose();
              }}
              className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)] active:bg-[var(--mv-surface-2)] transition-colors cursor-pointer"
            >
              <Reply className="w-4 h-4 text-[var(--mv-accent)]" />
              <span>Reply</span>
            </button>
          )}

          {canCopy && (
            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onCopy();
                onClose();
              }}
              className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)] active:bg-[var(--mv-surface-2)] transition-colors cursor-pointer"
            >
              <Copy className="w-4 h-4 text-[var(--mv-text-muted)]" />
              <span>Copy Text</span>
            </button>
          )}

          {canEdit && (
            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onEdit?.();
                onClose();
              }}
              className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)] active:bg-[var(--mv-surface-2)] transition-colors cursor-pointer"
            >
              <Edit3 className="w-4 h-4 text-[var(--mv-text-muted)]" />
              <span>Edit Message</span>
            </button>
          )}

          {!message.deleted && !message.viewOnce && (
            <button
              type="button"
              onClick={() => {
                onTogglePin();
                onClose();
              }}
              className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)] active:bg-[var(--mv-surface-2)] transition-colors cursor-pointer"
            >
              {message.pinned ? (
                <PinOff className="w-4 h-4 text-[var(--mv-accent)]" />
              ) : (
                <Pin className="w-4 h-4 text-[var(--mv-text-muted)]" />
              )}
              <span>{message.pinned ? 'Unpin Message' : 'Pin to Chat'}</span>
            </button>
          )}

          {!message.deleted && !message.viewOnce && (
            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onToggleStar();
                onClose();
              }}
              className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)] active:bg-[var(--mv-surface-2)] transition-colors cursor-pointer"
            >
              <Star
                className={`w-4 h-4 ${
                  message.starred
                    ? 'text-[var(--mv-accent)] fill-[var(--mv-accent)]'
                    : 'text-[var(--mv-text-muted)]'
                }`}
              />
              <span>{message.starred ? 'Remove Star' : 'Star Message'}</span>
            </button>
          )}

          {!message.deleted && !message.viewOnce && (
            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onForward();
                onClose();
              }}
              className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)] active:bg-[var(--mv-surface-2)] transition-colors cursor-pointer"
            >
              <Forward className="w-4 h-4 text-[var(--mv-text-muted)]" />
              <span>Forward</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              hapticSelection();
              onInspectInfo();
              onClose();
            }}
            className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)] active:bg-[var(--mv-surface-2)] transition-colors cursor-pointer"
          >
            <Info className="w-4 h-4 text-[var(--mv-text-muted)]" />
            <span>Message Details</span>
          </button>

          <button
            type="button"
            onClick={() => {
              hapticSelection();
              onDeleteForMe();
              onClose();
            }}
            className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-danger)] hover:bg-[var(--mv-surface-2)] active:bg-[var(--mv-surface-2)] transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4 text-[var(--mv-danger)]" />
            <span>Delete for Me</span>
          </button>

          {isMe && !isSavedVault && !message.deleted && onDeleteForEveryone && (
            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onDeleteForEveryone();
                onClose();
              }}
              className="w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[var(--mv-danger)] font-medium hover:bg-[var(--mv-danger-soft)] active:bg-[var(--mv-danger-soft)] transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4 text-[var(--mv-danger)]" />
              <span>Delete for Everyone</span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full min-h-[46px] rounded-2xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-xs font-semibold text-[var(--mv-text-secondary)] inline-flex items-center justify-center gap-1.5 transition-transform active:scale-[0.98] cursor-pointer"
        >
          <X className="w-4 h-4" />
          <span>Cancel</span>
        </button>
      </div>
    </div>
  );
};
