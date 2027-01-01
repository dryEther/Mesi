import React, { useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  LogOut,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { ContactRecord, GroupRecord } from '../types/protocol';
import { Avatar } from './Avatar';

interface GroupInfoDrawerProps {
  group: GroupRecord;
  currentUserId: string;
  allContacts: ContactRecord[];
  onRenameGroup: (name: string) => Promise<void>;
  onAddMember: (contact: ContactRecord) => Promise<void>;
  onRemoveMember: (userId: string) => Promise<void>;
  onToggleMute: () => Promise<void>;
  onLeaveGroup: () => Promise<void>;
  onInspectContactSafety?: (contact: ContactRecord) => void;
  onClose: () => void;
}

export const GroupInfoDrawer: React.FC<GroupInfoDrawerProps> = ({
  group,
  currentUserId,
  allContacts,
  onRenameGroup,
  onAddMember,
  onRemoveMember,
  onToggleMute,
  onLeaveGroup,
  onInspectContactSafety,
  onClose,
}) => {
  const isAdmin = group.adminUserIds.includes(currentUserId);
  const [nameInput, setNameInput] = useState(group.name);
  const [editingName, setEditingName] = useState(false);
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [busy, setBusy] = useState(false);

  const memberIds = new Set(group.members.map((m) => m.userId));
  const addableContacts = allContacts.filter((c) => !memberIds.has(c.userId));

  const handleSaveName = async () => {
    const trimmed = nameInput.trim();
    if (!trimmed || trimmed === group.name) {
      setEditingName(false);
      return;
    }
    setBusy(true);
    try {
      await onRenameGroup(trimmed);
      setEditingName(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#11151B] border border-[#232A35] p-5 space-y-4 max-h-[88dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-5 h-5 text-[#E2A43B] shrink-0" />
            <h2 className="text-base font-semibold text-[#F3F5F8] truncate">Group Info</h2>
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

        <div className="rounded-2xl bg-[#090B0E] border border-[#232A35] p-4 space-y-3">
          {editingName ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#11151B] border border-[#E2A43B] outline-none text-sm text-[#F3F5F8]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveName()}
                className="min-h-[40px] px-3 rounded-xl bg-[#E2A43B] text-[#090B0E] text-xs font-semibold cursor-pointer"
              >
                <Check className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-base font-semibold text-[#F3F5F8] truncate">{group.name}</div>
                <div className="text-xs text-[#8C96A6] font-mono tabular-nums mt-0.5">
                  {group.members.length} members · Epoch {group.epoch} · Forward-Secret E2EE
                </div>
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setEditingName(true)}
                  className="text-xs text-[#E2A43B] hover:underline shrink-0 cursor-pointer"
                >
                  Rename
                </button>
              )}
            </div>
          )}

          <div className="pt-2.5 border-t border-[#232A35] flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void onToggleMute()}
              className="min-h-[40px] px-3 rounded-xl bg-[#171C24] border border-[#232A35] text-xs font-medium text-[#F3F5F8] inline-flex items-center gap-1.5 cursor-pointer"
            >
              {group.muted ? (
                <>
                  <BellOff className="w-3.5 h-3.5 text-[#E2A43B]" />
                  <span>Muted</span>
                </>
              ) : (
                <>
                  <Bell className="w-3.5 h-3.5 text-[#8C96A6]" />
                  <span>Notifications On</span>
                </>
              )}
            </button>

            {isAdmin && addableContacts.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAddPicker((v) => !v)}
                className="min-h-[40px] px-3 rounded-xl bg-[#E2A43B]/15 border border-[#E2A43B]/40 text-xs font-semibold text-[#E2A43B] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Add Member</span>
              </button>
            )}
          </div>
        </div>

        {showAddPicker && addableContacts.length > 0 && (
          <div className="rounded-2xl bg-[#090B0E] border border-[#E2A43B]/40 divide-y divide-[#232A35]/60">
            <div className="px-3.5 py-2 text-[11px] text-[#E2A43B] font-medium">
              Tap a contact to add (rotates to Epoch {group.epoch + 1})
            </div>
            {addableContacts.map((c) => (
              <button
                key={c.userId}
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onAddMember(c);
                    setShowAddPicker(false);
                  } finally {
                    setBusy(false);
                  }
                }}
                className="w-full min-h-[50px] px-3.5 py-2 flex items-center gap-3 hover:bg-[#171C24] text-left cursor-pointer"
              >
                <Avatar name={c.displayName} avatarDataUrl={c.avatarDataUrl} size="sm" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#F3F5F8] truncate">{c.displayName}</div>
                  <div className="text-[11px] font-mono text-[#8C96A6] truncate">{c.fullHandle}</div>
                </div>
              </button>
            ))}
          </div>
        )}

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[#8C96A6] px-1">Members</div>
          <div className="rounded-2xl bg-[#090B0E] border border-[#232A35] divide-y divide-[#232A35]/60">
            {group.members.map((m) => {
              const contactMatch = allContacts.find((c) => c.userId === m.userId);
              const memberIsAdmin = group.adminUserIds.includes(m.userId);
              const isSelf = m.userId === currentUserId;
              return (
                <div
                  key={m.userId}
                  className="min-h-[56px] px-3.5 py-2 flex items-center justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (contactMatch && onInspectContactSafety) {
                        onClose();
                        onInspectContactSafety(contactMatch);
                      }
                    }}
                    className="flex items-center gap-3 min-w-0 text-left cursor-pointer"
                  >
                    <Avatar
                      name={m.displayName}
                      avatarDataUrl={contactMatch?.avatarDataUrl || m.avatarDataUrl}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#F3F5F8] truncate flex items-center gap-1.5">
                        <span className="truncate">
                          {m.displayName}
                          {isSelf ? ' (You)' : ''}
                        </span>
                        {contactMatch?.verified && (
                          <ShieldCheck className="w-3.5 h-3.5 text-[#34C77B] shrink-0" />
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-[#8C96A6] truncate">
                        @{m.handle}
                        {memberIsAdmin ? ' · Admin' : ''}
                      </div>
                    </div>
                  </button>

                  {isAdmin && !isSelf && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await onRemoveMember(m.userId);
                        } finally {
                          setBusy(false);
                        }
                      }}
                      title="Remove member and rotate group epoch key"
                      className="min-h-[38px] min-w-[38px] rounded-xl hover:bg-[#E85D5D]/15 text-[#8C96A6] hover:text-[#E85D5D] flex items-center justify-center shrink-0 cursor-pointer"
                      aria-label={`Remove ${m.displayName}`}
                    >
                      <UserMinus className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onLeaveGroup();
              onClose();
            } finally {
              setBusy(false);
            }
          }}
          className="w-full min-h-[44px] rounded-xl bg-[#E85D5D]/10 hover:bg-[#E85D5D]/20 border border-[#E85D5D]/30 text-xs font-semibold text-[#F8A5A5] inline-flex items-center justify-center gap-2 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>Leave Encrypted Group</span>
        </button>
      </div>
    </div>
  );
};
