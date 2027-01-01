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
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)] p-5 pb-safe space-y-4 max-h-[88dvh] overflow-y-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-5 h-5 text-[var(--mv-accent)] shrink-0" />
            <h2 className="text-base font-semibold truncate">Group Info</h2>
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

        <div className="rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] p-4 space-y-3">
          {editingName ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                className="flex-1 min-h-[42px] px-3 rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-accent)] outline-none text-sm text-[var(--mv-text)]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveName()}
                className="min-h-[42px] px-3.5 rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] text-xs font-semibold cursor-pointer"
              >
                <Check className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-base font-semibold text-[var(--mv-text)] truncate">
                  {group.name}
                </div>
                <div className="text-xs text-[var(--mv-text-muted)] mt-0.5">
                  Private group · {group.members.length} members
                </div>
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setEditingName(true)}
                  className="text-xs font-medium text-[var(--mv-accent)] hover:underline shrink-0 cursor-pointer"
                >
                  Rename
                </button>
              )}
            </div>
          )}

          <div className="pt-2.5 border-t border-[var(--mv-border)] flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void onToggleMute()}
              className="min-h-[42px] px-3 rounded-xl bg-[var(--mv-surface)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-xs font-medium text-[var(--mv-text)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              {group.muted ? (
                <>
                  <BellOff className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                  <span>Muted</span>
                </>
              ) : (
                <>
                  <Bell className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
                  <span>Notifications On</span>
                </>
              )}
            </button>

            {isAdmin && addableContacts.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAddPicker((v) => !v)}
                className="min-h-[42px] px-3 rounded-xl bg-[var(--mv-accent-soft)] border border-[var(--mv-accent)]/40 text-xs font-semibold text-[var(--mv-accent)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Add Member</span>
              </button>
            )}
          </div>
        </div>

        {showAddPicker && addableContacts.length > 0 && (
          <div className="rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-accent)]/40 divide-y divide-[var(--mv-border)]">
            <div className="px-3.5 py-2 text-[11px] text-[var(--mv-accent)] font-medium">
              Tap a contact to add to this group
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
                className="w-full min-h-[52px] px-3.5 py-2 flex items-center gap-3 hover:bg-[var(--mv-surface-2)] text-left cursor-pointer"
              >
                <Avatar name={c.displayName} avatarDataUrl={c.avatarDataUrl} size="sm" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--mv-text)] truncate">
                    {c.displayName}
                  </div>
                  <div className="text-[11px] font-mono text-[var(--mv-text-muted)] truncate">
                    @{c.handle}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[var(--mv-text-muted)] px-1">Members</div>
          <div className="rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] divide-y divide-[var(--mv-border)]">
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
                      <div className="text-sm font-medium text-[var(--mv-text)] truncate flex items-center gap-1.5">
                        <span className="truncate">
                          {m.displayName}
                          {isSelf ? ' (You)' : ''}
                        </span>
                        {contactMatch?.verified && (
                          <ShieldCheck className="w-3.5 h-3.5 text-[var(--mv-success)] shrink-0" />
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-[var(--mv-text-muted)] truncate">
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
                      title="Remove member"
                      className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[var(--mv-danger-soft)] text-[var(--mv-text-muted)] hover:text-[var(--mv-danger)] flex items-center justify-center shrink-0 cursor-pointer"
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
          className="w-full min-h-[46px] rounded-xl bg-[var(--mv-danger-soft)] hover:opacity-90 border border-[var(--mv-danger)]/30 text-xs font-semibold text-[var(--mv-danger)] inline-flex items-center justify-center gap-2 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>Leave Group</span>
        </button>
      </div>
    </div>
  );
};
