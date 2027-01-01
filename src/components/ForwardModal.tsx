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
  const matchingGroups = groups.filter(
    (g) => !q || g.name.toLowerCase().includes(q)
  );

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
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#11151B] border border-[#232A35] p-5 space-y-3.5 max-h-[85dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Forward className="w-5 h-5 text-[#E2A43B]" />
            <h2 className="text-base font-semibold text-[#F3F5F8]">Forward to...</h2>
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

        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-[#5B6575] absolute left-3" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter contacts or groups..."
            className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-xs text-[#F3F5F8] placeholder:text-[#5B6575]"
          />
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#232A35]/60 rounded-2xl bg-[#090B0E] border border-[#232A35]">
          <button
            type="button"
            disabled={Boolean(sendingTo)}
            onClick={() => void handlePick('saved', { kind: 'saved_vault' })}
            className="w-full min-h-[56px] px-3.5 py-2.5 flex items-center gap-3 hover:bg-[#171C24] text-left cursor-pointer"
          >
            <div className="w-9 h-9 rounded-full bg-[#E2A43B]/15 border border-[#E2A43B]/35 flex items-center justify-center shrink-0">
              <Bookmark className="w-4 h-4 text-[#E2A43B]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-[#F3F5F8]">Saved Vault</div>
              <div className="text-[11px] text-[#8C96A6]">Note to self · Encrypted locally</div>
            </div>
          </button>

          {matchingGroups.map((group) => (
            <button
              key={group.groupId}
              type="button"
              disabled={Boolean(sendingTo)}
              onClick={() => void handlePick(group.groupId, { kind: 'group', group })}
              className="w-full min-h-[56px] px-3.5 py-2.5 flex items-center gap-3 hover:bg-[#171C24] text-left cursor-pointer"
            >
              <div className="w-9 h-9 rounded-full bg-[#171C24] border border-[#232A35] flex items-center justify-center shrink-0">
                <Users className="w-4 h-4 text-[#E2A43B]" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-[#F3F5F8] truncate">{group.name}</div>
                <div className="text-[11px] text-[#8C96A6]">
                  {group.members.length} members · Epoch {group.epoch}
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
              className="w-full min-h-[56px] px-3.5 py-2.5 flex items-center gap-3 hover:bg-[#171C24] text-left cursor-pointer"
            >
              <Avatar
                name={contact.displayName}
                avatarDataUrl={contact.avatarDataUrl}
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-[#F3F5F8] truncate">
                  {contact.displayName}
                </div>
                <div className="text-[11px] font-mono text-[#8C96A6] truncate">
                  {contact.fullHandle}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
