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
      setError('Give your encrypted group a name.');
      return;
    }
    const chosen = contacts.filter((c) => selectedIds.has(c.userId));
    if (chosen.length === 0) {
      setError('Select at least one contact to add to the group.');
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
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#11151B] border border-[#232A35] p-5 space-y-4 max-h-[88dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-[#E2A43B]" />
            <h2 className="text-base font-semibold text-[#F3F5F8]">New Encrypted Group</h2>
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

        <form onSubmit={handleSubmit} className="space-y-4 flex-1 flex flex-col min-h-0">
          <div className="space-y-2.5">
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Group name (e.g. Family Vault, Dev Ops)"
              maxLength={60}
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-sm text-[#F3F5F8] placeholder:text-[#5B6575]"
            />
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional topic or note"
              maxLength={120}
              className="w-full min-h-[40px] px-3.5 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-xs text-[#F3F5F8] placeholder:text-[#5B6575]"
            />
          </div>

          <div className="flex-1 min-h-[140px] flex flex-col space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#8C96A6]">
              <span>Select members (works across any relays)</span>
              <span className="font-mono tabular-nums">{selectedIds.size} selected</span>
            </div>

            {contacts.length === 0 ? (
              <div className="p-4 rounded-2xl bg-[#090B0E] border border-[#232A35] text-xs text-[#8C96A6] text-center">
                Add at least one contact before creating an encrypted group.
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto divide-y divide-[#232A35]/60 rounded-2xl bg-[#090B0E] border border-[#232A35]">
                {contacts.map((contact) => {
                  const checked = selectedIds.has(contact.userId);
                  return (
                    <button
                      key={contact.userId}
                      type="button"
                      onClick={() => toggleMember(contact.userId)}
                      className="w-full min-h-[56px] px-3.5 py-2 flex items-center justify-between gap-3 hover:bg-[#171C24] text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar
                          name={contact.displayName}
                          avatarDataUrl={contact.avatarDataUrl}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-[#F3F5F8] truncate">
                            {contact.displayName}
                          </div>
                          <div className="text-[11px] font-mono text-[#8C96A6] truncate">
                            {contact.fullHandle}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                          checked
                            ? 'bg-[#E2A43B] border-[#E2A43B] text-[#090B0E]'
                            : 'border-[#5B6575]'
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

          <div className="flex items-center gap-2 text-[11px] text-[#8C96A6]">
            <Lock className="w-3.5 h-3.5 text-[#E2A43B] shrink-0" />
            <span>
              Zero server-side group state. Epoch keys rotate automatically when members are added or removed.
            </span>
          </div>

          {error && <div className="text-xs text-[#F8A5A5]">{error}</div>}

          <button
            type="submit"
            disabled={creating || contacts.length === 0}
            className="w-full min-h-[48px] rounded-xl bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] text-sm font-semibold cursor-pointer disabled:opacity-50"
          >
            {creating ? 'Sealing Group Keys...' : 'Create Encrypted Group'}
          </button>
        </form>
      </div>
    </div>
  );
};
