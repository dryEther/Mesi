import React, { useState } from 'react';
import { Bookmark, Forward, Search, Users, X } from 'lucide-react';
import type { ContactRecord, GroupRecord } from '../types/protocol';
import type { ThreadTarget } from '../network/syncEngine';
import { Avatar } from './Avatar';

interface ForwardModalProps {
  contacts: ContactRecord[];
  groups: GroupRecord[];
  onSelectTarget: (target: ThreadTarget) => Promise<void>;
  onClose: () => void;
}

export const ForwardModal: React.FC<ForwardModalProps> = ({
  contacts,
  groups,
  onSelectTarget,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [sendingTo, setSendingTo] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const matchingContacts = contacts.filter(
    (c) => !q || c.displayName.toLowerCase().includes(q) || c.fullHandle.toLowerCase().includes(q)
  );
  const matchingGroups = groups.filter((g) => !q || g.name.toLowerCase().includes(q));

  const handlePick = async (key: string, target: ThreadTarget) => {
    setSendingTo(key);
    try {
      await onSelectTarget(target);
      onClose();
    } finally {
      setSendingTo(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)] p-5 pb-safe space-y-3.5 max-h-[85dvh] flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Forward className="w-5 h-5 text-[var(--mv-accent)]" />
            <h2 className="text-base font-semibold">Forward to...</h2>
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

        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-[var(--mv-text-subtle)] absolute left-3" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter contacts or groups..."
            className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm sm:text-xs text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
          />
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[var(--mv-border)] rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)]">
          <button
            type="button"
            disabled={Boolean(sendingTo)}
            onClick={() => void handlePick('saved', { kind: 'saved_vault' })}
            className="w-full min-h-[56px] px-3.5 py-2.5 flex items-center gap-3 hover:bg-[var(--mv-surface-2)] text-left cursor-pointer"
          >
            <div className="w-9 h-9 rounded-full bg-[var(--mv-accent-soft)] border border-[var(--mv-accent)]/35 flex items-center justify-center shrink-0">
              <Bookmark className="w-4 h-4 text-[var(--mv-accent)]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-[var(--mv-text)]">Saved Vault</div>
              <div className="text-[11px] text-[var(--mv-text-muted)]">
                Private notes on this device
              </div>
            </div>
          </button>

          {matchingGroups.map((group) => (
            <button
              key={group.groupId}
              type="button"
              disabled={Boolean(sendingTo)}
              onClick={() => void handlePick(group.groupId, { kind: 'group', group })}
              className="w-full min-h-[56px] px-3.5 py-2.5 flex items-center gap-3 hover:bg-[var(--mv-surface-2)] text-left cursor-pointer"
            >
              <div className="w-9 h-9 rounded-full bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center shrink-0">
                <Users className="w-4 h-4 text-[var(--mv-accent)]" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-[var(--mv-text)] truncate">
                  {group.name}
                </div>
                <div className="text-[11px] text-[var(--mv-text-muted)]">
                  {group.members.length} members
                </div>
              </div>
            </button>
          ))}

          {matchingContacts.map((contact) => (
            <button
              key={contact.userId}
              type="button"
              disabled={Boolean(sendingTo)}
              onClick={() => void handlePick(contact.userId, { kind: 'contact', contact })}
              className="w-full min-h-[56px] px-3.5 py-2.5 flex items-center gap-3 hover:bg-[var(--mv-surface-2)] text-left cursor-pointer"
            >
              <Avatar
                name={contact.displayName}
                avatarDataUrl={contact.avatarDataUrl}
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-[var(--mv-text)] truncate">
                  {contact.displayName}
                </div>
                <div className="text-[11px] font-mono text-[var(--mv-text-muted)] truncate">
                  @{contact.handle}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
