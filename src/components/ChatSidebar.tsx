import React, { useMemo, useState } from 'react';
import {
  Download,
  Laptop,
  Search,
  Settings,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import type {
  DecryptedMessage,
  DeviceRecord,
  LocalDeviceSecrets,
  UserIdentitySecrets,
  UserRecord,
} from '../types/protocol';
import type { RelayConnectionState } from '../network/signaling';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface ChatSidebarProps {
  identity: UserIdentitySecrets;
  localDevice: LocalDeviceSecrets;
  users: UserRecord[];
  devices: DeviceRecord[];
  messages: DecryptedMessage[];
  connectedDeviceIds: string[];
  activeChatUserId: string | null;
  relayState: RelayConnectionState;
  onSelectChat: (userId: string) => void;
  onOpenSettings: (tab?: 'contact' | 'device' | 'network' | 'vault') => void;
}

function formatShortTime(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export const ChatSidebar: React.FC<ChatSidebarProps> = ({
  identity,
  localDevice,
  users,
  devices,
  messages,
  connectedDeviceIds,
  activeChatUserId,
  relayState,
  onSelectChat,
  onOpenSettings,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const { isInstallable, isInstalled, install } = usePWAInstall();

  const connectedSet = useMemo(() => new Set(connectedDeviceIds), [connectedDeviceIds]);

  const ownDevices = useMemo(
    () => devices.filter((d) => d.userId === identity.userId),
    [devices, identity.userId]
  );

  const contacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = users.filter((u) => !u.isSelf);
    if (!q) return list;
    return list.filter(
      (u) =>
        u.displayName.toLowerCase().includes(q) ||
        u.userId.toLowerCase().includes(q)
    );
  }, [users, searchQuery]);

  const chatSummaries = useMemo(() => {
    const map = new Map<
      string,
      { lastMessage?: DecryptedMessage; unreadCount: number }
    >();
    for (const msg of messages) {
      const prev = map.get(msg.chatUserId) ?? { unreadCount: 0 };
      if (!prev.lastMessage || msg.timestamp >= prev.lastMessage.timestamp) {
        prev.lastMessage = msg;
      }
      if (msg.senderUserId !== identity.userId && msg.status !== 'read') {
        prev.unreadCount += 1;
      }
      map.set(msg.chatUserId, prev);
    }
    return map;
  }, [messages, identity.userId]);

  const selfSummary = chatSummaries.get(identity.userId);
  const selfOnlineCount = ownDevices.filter(
    (d) => d.deviceId === localDevice.deviceId || connectedSet.has(d.deviceId)
  ).length;

  return (
    <aside className="flex h-full w-full flex-col border-r border-[#1D232D] bg-[#0C0F14] md:w-80 lg:w-[340px] shrink-0">
      {/* Sidebar Header */}
      <div className="flex items-center justify-between gap-3 border-b border-[#1D232D] px-4 py-3.5 pt-safe">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <img
              src={`${import.meta.env.BASE_URL}icons/icon.svg`}
              alt="MeshVault"
              className="h-6 w-6 rounded-md shrink-0"
            />
            <span className="font-display text-base font-bold tracking-tight text-[#F2F4F7] truncate">
              MeshVault
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[#94A0B2] truncate">
            {identity.displayName} · {localDevice.label}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={() => void install()}
              title="Install MeshVault PWA"
              className="flex h-10 w-10 items-center justify-center rounded-lg text-[#E2A43B] hover:bg-[#161B23] transition-colors"
            >
              <Download className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenSettings('contact')}
            title="Add Contact"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-[#CBD5E1] hover:bg-[#161B23] hover:text-[#F2F4F7] transition-colors"
          >
            <UserPlus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onOpenSettings('device')}
            title="Settings & Pairing"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-[#CBD5E1] hover:bg-[#161B23] hover:text-[#F2F4F7] transition-colors"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Search Contacts */}
      <div className="px-4 py-3 border-b border-[#1D232D]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B778C]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search contacts..."
            className="w-full rounded-xl border border-[#1E2530] bg-[#11151B] pl-9 pr-3 py-2.5 text-sm text-[#F2F4F7] placeholder:text-[#5B6778] focus:border-[#E2A43B] focus:outline-none"
          />
        </div>
      </div>

      {/* Contact & Own-Device Thread List */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#171C24]">
        {/* Self Multi-Device Sync Channel ("My Devices") */}
        <button
          type="button"
          onClick={() => onSelectChat(identity.userId)}
          className={`flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors min-h-[68px] ${
            activeChatUserId === identity.userId
              ? 'bg-[#161C26]'
              : 'hover:bg-[#11151B]'
          }`}
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#1A212C] border border-[#273140] text-[#E2A43B]">
            <Laptop className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[#F2F4F7] truncate">
                My Devices
              </span>
              {selfSummary?.lastMessage && (
                <span className="font-mono text-[11px] tabular-nums text-[#6B778C] shrink-0">
                  {formatShortTime(selfSummary.lastMessage.timestamp)}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center justify-between gap-2">
              <p className="text-xs text-[#94A0B2] truncate">
                {selfSummary?.lastMessage
                  ? selfSummary.lastMessage.content.kind === 'file'
                    ? `File: ${selfSummary.lastMessage.content.fileName}`
                    : selfSummary.lastMessage.content.text
                  : `Sync notes & files · ${selfOnlineCount} active ${
                      selfOnlineCount === 1 ? 'device' : 'devices'
                    }`}
              </p>
            </div>
          </div>
        </button>

        {/* Paired Contacts */}
        {contacts.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <ShieldCheck className="mx-auto h-8 w-8 text-[#475569]" />
            <p className="mt-3 text-sm font-medium text-[#CBD5E1]">
              {searchQuery ? 'No matching contacts' : 'No paired contacts yet'}
            </p>
            <p className="mt-1.5 text-xs text-[#6B778C] leading-relaxed">
              {searchQuery
                ? 'Try a different display name or User ID.'
                : 'Share or scan an out-of-band post-quantum QR invite to add a peer.'}
            </p>
            {!searchQuery && (
              <button
                type="button"
                onClick={() => onOpenSettings('contact')}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#E2A43B] px-4 py-2 text-xs font-semibold text-[#090B0E] hover:bg-[#ECA83E] transition-colors min-h-[40px]"
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>Add Contact</span>
              </button>
            )}
          </div>
        ) : (
          contacts.map((contact) => {
            const peerDevices = devices.filter((d) => d.userId === contact.userId);
            const onlineDevices = peerDevices.filter((d) => connectedSet.has(d.deviceId));
            const isOnline = onlineDevices.length > 0;
            const summary = chatSummaries.get(contact.userId);
            const isActive = activeChatUserId === contact.userId;

            return (
              <button
                key={contact.userId}
                type="button"
                onClick={() => onSelectChat(contact.userId)}
                className={`flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors min-h-[68px] ${
                  isActive ? 'bg-[#161C26]' : 'hover:bg-[#11151B]'
                }`}
              >
                <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#161B23] border border-[#232A35] font-display text-sm font-semibold text-[#F2F4F7]">
                  {getInitials(contact.displayName)}
                  {isOnline && (
                    <span
                      aria-label="Online"
                      className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[#0C0F14] bg-emerald-400"
                    />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#F2F4F7] truncate">
                      {contact.displayName}
                    </span>
                    {summary?.lastMessage && (
                      <span className="font-mono text-[11px] tabular-nums text-[#6B778C] shrink-0">
                        {formatShortTime(summary.lastMessage.timestamp)}
                      </span>
                    )}
                  </div>

                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <p className="text-xs text-[#94A0B2] truncate">
                      {isOnline
                        ? `Online · ${onlineDevices.length} ${
                            onlineDevices.length === 1 ? 'device' : 'devices'
                          }`
                        : summary?.lastMessage
                        ? summary.lastMessage.content.kind === 'file'
                          ? `File: ${summary.lastMessage.content.fileName}`
                          : summary.lastMessage.content.text
                        : `Offline · ${peerDevices.length} ${
                            peerDevices.length === 1 ? 'device' : 'devices'
                          }`}
                    </p>

                    {summary && summary.unreadCount > 0 && (
                      <span className="font-mono text-xs font-semibold tabular-nums text-[#E2A43B] shrink-0">
                        {summary.unreadCount}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Minimal Signaling & Device Footer */}
      <div className="flex items-center justify-between gap-3 border-t border-[#1D232D] px-4 py-3 text-xs pb-safe">
        <button
          type="button"
          onClick={() => onOpenSettings('network')}
          className={`truncate text-left transition-colors hover:underline ${
            relayState === 'connected'
              ? 'text-emerald-400'
              : relayState === 'connecting'
              ? 'text-[#E2A43B]'
              : 'text-amber-300'
          }`}
        >
          {relayState === 'connected'
            ? 'Relay Connected'
            : relayState === 'connecting'
            ? 'Connecting Relay...'
            : 'Relay Disconnected · Setup'}
        </button>
        <button
          type="button"
          onClick={() => onOpenSettings('device')}
          className="font-mono text-[11px] text-[#94A0B2] hover:text-[#F2F4F7] transition-colors whitespace-nowrap shrink-0"
        >
          {ownDevices.length} {ownDevices.length === 1 ? 'device' : 'devices'}
        </button>
      </div>
    </aside>
  );
};
