import React, { useState } from 'react';
import { Check, Lock, Users, X } from 'lucide-react';
import type { ContactRecord } from '../types/protocol';
import { Avatar } from './Avatar';

interface GroupModalProps {
  contacts: ContactRecord[];
  onCreateGroup: (params: {
    name: string;
    description?: string;
    memberContacts: ContactRecord[];
  }) => Promise<void>;
  onClose: () => void;
}

export const GroupModal: React.FC<GroupModalProps> = ({
  contacts,
  onCreateGroup,
  onClose,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleMember = (userId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Give your group a name.');
      return;
    }
    const chosen = contacts.filter((c) => selectedIds.has(c.userId));
    if (chosen.length === 0) {
      setError('Select at least one person to add.');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await onCreateGroup({
        name: name.trim(),
        description: description.trim() || undefined,
        memberContacts: chosen,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create group.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)] p-5 pb-safe space-y-4 max-h-[88dvh] flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-[var(--mv-accent)]" />
            <h2 className="text-base font-semibold">New Group</h2>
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

        <form onSubmit={handleSubmit} className="space-y-4 flex-1 flex flex-col min-h-0">
          <div className="space-y-2.5">
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Group name (e.g. Family, Weekend Trip)"
              maxLength={60}
              className="w-full min-h-[46px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
            />
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional note or topic"
              maxLength={120}
              className="w-full min-h-[42px] px-3.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-xs text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
            />
          </div>

          <div className="flex-1 min-h-[140px] flex flex-col space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[var(--mv-text-muted)]">
              <span>Choose members</span>
              <span className="font-mono tabular-nums">{selectedIds.size} selected</span>
            </div>

            {contacts.length === 0 ? (
              <div className="p-4 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] text-xs text-[var(--mv-text-muted)] text-center">
                Add at least one contact before creating a group.
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto divide-y divide-[var(--mv-border)] rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)]">
                {contacts.map((contact) => {
                  const checked = selectedIds.has(contact.userId);
                  return (
                    <button
                      key={contact.userId}
                      type="button"
                      onClick={() => toggleMember(contact.userId)}
                      className="w-full min-h-[56px] px-3.5 py-2 flex items-center justify-between gap-3 hover:bg-[var(--mv-surface-2)] text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar
                          name={contact.displayName}
                          avatarDataUrl={contact.avatarDataUrl}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-[var(--mv-text)] truncate">
                            {contact.displayName}
                          </div>
                          <div className="text-[11px] font-mono text-[var(--mv-text-muted)] truncate">
                            @{contact.handle}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                          checked
                            ? 'bg-[var(--mv-accent)] border-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                            : 'border-[var(--mv-text-subtle)]'
                        }`}
                      >
                        {checked && <Check className="w-3 h-3 stroke-[3]" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[var(--mv-text-muted)]">
            <Lock className="w-3.5 h-3.5 text-[var(--mv-accent)] shrink-0" />
            <span>
              End-to-end encrypted. Group security updates automatically whenever members change.
            </span>
          </div>

          {error && <div className="text-xs text-[var(--mv-danger)]">{error}</div>}

          <button
            type="submit"
            disabled={creating || contacts.length === 0}
            className="w-full min-h-[48px] rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] text-sm font-semibold cursor-pointer disabled:opacity-50"
          >
            {creating ? 'Creating Group...' : 'Create Group'}
          </button>
        </form>
      </div>
    </div>
  );
};
