import React from 'react';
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
  const canEdit =
    isMe && message.kind === 'text' && !message.deleted && !message.viewOnce && Boolean(onEdit);
  const canCopy = !message.deleted && !message.viewOnce && Boolean(message.text);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-[#11151B] border border-[#232A35] p-4 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 rounded-full bg-[#232A35] mx-auto sm:hidden" />

        {!message.deleted && (
          <div className="flex items-center justify-between gap-1 px-1 py-1.5 rounded-2xl bg-[#090B0E] border border-[#232A35]">
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => {
                  onReact(emoji);
                  onClose();
                }}
                className="w-9 h-9 rounded-xl hover:bg-[#171C24] text-lg flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
                aria-label={`React with ${emoji}`}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        <div className="divide-y divide-[#232A35]/70 rounded-2xl bg-[#090B0E] border border-[#232A35] overflow-hidden text-sm">
          {!message.deleted && (
            <button
              type="button"
              onClick={() => {
                onReply();
                onClose();
              }}
              className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#F3F5F8] hover:bg-[#171C24] cursor-pointer"
            >
              <Reply className="w-4 h-4 text-[#E2A43B]" />
              <span>Reply</span>
            </button>
          )}

          {canCopy && (
            <button
              type="button"
              onClick={() => {
                onCopy();
                onClose();
              }}
              className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#F3F5F8] hover:bg-[#171C24] cursor-pointer"
            >
              <Copy className="w-4 h-4 text-[#8C96A6]" />
              <span>Copy Text</span>
            </button>
          )}

          {canEdit && (
            <button
              type="button"
              onClick={() => {
                onEdit?.();
                onClose();
              }}
              className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#F3F5F8] hover:bg-[#171C24] cursor-pointer"
            >
              <Edit3 className="w-4 h-4 text-[#8C96A6]" />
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
              className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#F3F5F8] hover:bg-[#171C24] cursor-pointer"
            >
              {message.pinned ? (
                <PinOff className="w-4 h-4 text-[#E2A43B]" />
              ) : (
                <Pin className="w-4 h-4 text-[#8C96A6]" />
              )}
              <span>{message.pinned ? 'Unpin Message' : 'Pin to Chat'}</span>
            </button>
          )}

          {!message.deleted && !message.viewOnce && (
            <button
              type="button"
              onClick={() => {
                onToggleStar();
                onClose();
              }}
              className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#F3F5F8] hover:bg-[#171C24] cursor-pointer"
            >
              <Star
                className={`w-4 h-4 ${
                  message.starred ? 'text-[#E2A43B] fill-[#E2A43B]' : 'text-[#8C96A6]'
                }`}
              />
              <span>{message.starred ? 'Remove Star' : 'Star Message'}</span>
            </button>
          )}

          {!message.deleted && !message.viewOnce && (
            <button
              type="button"
              onClick={() => {
                onForward();
                onClose();
              }}
              className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#F3F5F8] hover:bg-[#171C24] cursor-pointer"
            >
              <Forward className="w-4 h-4 text-[#8C96A6]" />
              <span>Forward</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onInspectInfo();
              onClose();
            }}
            className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#F3F5F8] hover:bg-[#171C24] cursor-pointer"
          >
            <Info className="w-4 h-4 text-[#8C96A6]" />
            <span>Cryptographic Info</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onDeleteForMe();
              onClose();
            }}
            className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#F8A5A5] hover:bg-[#171C24] cursor-pointer"
          >
            <Trash2 className="w-4 h-4 text-[#E85D5D]" />
            <span>Delete for Me</span>
          </button>

          {isMe && !isSavedVault && !message.deleted && onDeleteForEveryone && (
            <button
              type="button"
              onClick={() => {
                onDeleteForEveryone();
                onClose();
              }}
              className="w-full min-h-[46px] px-4 flex items-center gap-3 text-left text-[#E85D5D] font-medium hover:bg-[#E85D5D]/10 cursor-pointer"
            >
              <Trash2 className="w-4 h-4 text-[#E85D5D]" />
              <span>Delete for Everyone</span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full min-h-[44px] rounded-2xl bg-[#171C24] hover:bg-[#1E2530] text-xs font-semibold text-[#C8D0DC] inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <X className="w-4 h-4" />
          <span>Cancel</span>
        </button>
      </div>
    </div>
  );
};
