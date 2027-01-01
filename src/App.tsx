import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquare,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  UserPlus,
  Users,
  Video,
} from 'lucide-react';
import type {
  CallLogRecord,
  ContactRecord,
  InvitePayloadV2,
  LocalDeviceSecrets,
  MessageRecord,
  RelayCapabilities,
  UserIdentitySecrets,
} from './types/protocol';
import {
  DEFAULT_APP_SETTINGS,
  listCallLogs,
  listContacts,
  listMessages,
  loadAppSettings,
  loadIdentity,
  loadLocalDevice,
  saveAppSettings,
  saveCallLog,
  saveContact,
  saveIdentity,
  wipeEntireVault,
  type LocalAppSettings,
} from './storage/db';
import { deriveRootMaterialFromPhrase } from './crypto/seedPhrase';
import { toHex } from './crypto/pqIdentity';
import { fetchRelayCapabilities, updateRelayPrivacySettings } from './network/relayClient';
import { FederatedSyncEngine, type ConnectionPhase } from './network/syncEngine';
import { FederatedCallEngine, type ActiveCallState } from './network/callEngine';
import { SenderHostedMediaEngine } from './network/mediaTransferEngine';
import {
  formatPathLabel,
  PeerPathProbeEngine,
  type PeerCallReadiness,
} from './network/pathProbeEngine';
import { hasDevBypass, usePWAInstall } from './hooks/usePWAInstall';
import { usePWAUpdate } from './hooks/usePWAUpdate';
import {
  clearInviteFromUrl,
  formatFullHandle,
  getInviteFromCurrentUrl,
} from './utils/inviteLink';
import { InstallGate } from './components/InstallGate';
import { Onboarding } from './components/Onboarding';
import { ChatThread } from './components/ChatThread';
import { AddContactSheet } from './components/AddContactSheet';
import { SafetyNumberModal } from './components/SafetyNumberModal';
import { CallOverlay } from './components/CallOverlay';
import { SettingsView } from './components/SettingsView';
import { Avatar } from './components/Avatar';

type NavTab = 'chats' | 'calls' | 'contacts' | 'settings';

function formatShortTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function App() {
  const { isInstalled, isInIframe } = usePWAInstall();
  const {
    showBanner: showUpdateBanner,
    updating,
    checkStatus: updateCheckStatus,
    checkForUpdate,
    applyUpdate,
    dismissPrompt: dismissUpdate,
  } = usePWAUpdate();

  const [previewBypass, setPreviewBypass] = useState<boolean>(() => hasDevBypass());
  const [booting, setBooting] = useState(true);
  const [identity, setIdentity] = useState<UserIdentitySecrets | null>(null);
  const [localDevice, setLocalDevice] = useState<LocalDeviceSecrets | null>(null);
  const [settings, setSettings] = useState<LocalAppSettings>(DEFAULT_APP_SETTINGS);
  const [relayCaps, setRelayCaps] = useState<RelayCapabilities | null>(null);
  const [connectionPhase, setConnectionPhase] = useState<ConnectionPhase>('offline');

  const [navTab, setNavTab] = useState<NavTab>('chats');
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [callLogs, setCallLogs] = useState<CallLogRecord[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [activePeerId, setActivePeerId] = useState<string | null>(null);
  const [activeMessages, setActiveMessages] = useState<MessageRecord[]>([]);
  const [typingPeers, setTypingPeers] = useState<Record<string, boolean>>({});

  const [showAddContact, setShowAddContact] = useState(false);
  const [pendingInvite, setPendingInvite] = useState<InvitePayloadV2 | null>(() =>
    getInviteFromCurrentUrl()
  );
  const [safetyContact, setSafetyContact] = useState<ContactRecord | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [mediaProgress, setMediaProgress] = useState<Record<string, number>>({});
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({});
  const [callReadinessByPeer, setCallReadinessByPeer] = useState<Record<string, PeerCallReadiness>>({});
  const [toastError, setToastError] = useState<string | null>(null);

  const syncEngineRef = useRef<FederatedSyncEngine | null>(null);
  const callEngineRef = useRef<FederatedCallEngine | null>(null);
  const mediaEngineRef = useRef<SenderHostedMediaEngine | null>(null);
  const pathProbeEngineRef = useRef<PeerPathProbeEngine | null>(null);
  const callReadinessRef = useRef<Record<string, PeerCallReadiness>>({});
  const relayTurnEnabledRef = useRef<boolean>(false);
  const activePeerRef = useRef<string | null>(null);
  const messagesLoadSeqRef = useRef(0);
  const autoDownloadRef = useRef<boolean>(DEFAULT_APP_SETTINGS.autoDownloadMedia);

  useEffect(() => {
    activePeerRef.current = activePeerId;
    syncEngineRef.current?.setActivePeer(activePeerId);
  }, [activePeerId]);

  useEffect(() => {
    autoDownloadRef.current = settings.autoDownloadMedia;
  }, [settings.autoDownloadMedia]);

  // Boot local encrypted vault
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [savedId, savedDev, savedSettings, savedContacts, savedCalls] = await Promise.all([
          loadIdentity(),
          loadLocalDevice(),
          loadAppSettings(),
          listContacts(),
          listCallLogs(),
        ]);
        if (!active) return;
        let resolvedId = savedId;
        if (resolvedId && !resolvedId.accessKey && resolvedId.seedPhrase) {
          try {
            const mat = await deriveRootMaterialFromPhrase(resolvedId.seedPhrase);
            resolvedId = {
              ...resolvedId,
              accessKey: toHex(mat.accessKeyBytes.slice(0, 16)),
            };
            await saveIdentity(resolvedId);
            void updateRelayPrivacySettings({
              identity: resolvedId,
              discoverable: Boolean(savedSettings.allowUsernameSearch),
            }).catch(() => {});
          } catch {
            // Keep existing identity if seed derivation unavailable
          }
        }
        setIdentity(resolvedId);
        setLocalDevice(savedDev);
        setSettings({
          ...DEFAULT_APP_SETTINGS,
          ...savedSettings,
        });
        setContacts(savedContacts);
        setCallLogs(savedCalls);
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const reloadContacts = useCallback(async () => {
    const list = await listContacts();
    setContacts(list);
  }, []);

  const reloadActiveMessages = useCallback(async (peerUserId: string | null) => {
    const seq = ++messagesLoadSeqRef.current;
    if (!peerUserId) {
      setActiveMessages([]);
      return;
    }
    const msgs = await listMessages(peerUserId);
    if (seq === messagesLoadSeqRef.current && activePeerRef.current === peerUserId) {
      setActiveMessages(msgs);
    }
  }, []);

  const refreshRelayCaps = useCallback(async (url?: string) => {
    const target = url || identity?.homeRelayUrl;
    if (!target) return;
    const caps = await fetchRelayCapabilities(target);
    setRelayCaps(caps);
  }, [identity?.homeRelayUrl]);

  // Start FederatedSyncEngine + FederatedCallEngine once identity & local device exist
  useEffect(() => {
    if (!identity || !localDevice) return;

    void refreshRelayCaps(identity.homeRelayUrl);

    const syncEngine = new FederatedSyncEngine(identity, localDevice, {
      onConnectionChange: (phase) => setConnectionPhase(phase),
      onContactsChanged: () => {
        void reloadContacts();
      },
      onMessageReceived: (msg, contact, meta) => {
        if (activePeerRef.current === msg.peerUserId) {
          void reloadActiveMessages(msg.peerUserId);
        }
        if (
          meta.isLiveDelivery &&
          callReadinessRef.current[contact.userId]?.status === 'unavailable'
        ) {
          void pathProbeEngineRef.current?.probePeer(contact, { force: true });
        }
        // Stream automatically only when the receiver is online live as the sender sends the file.
        // If the receiver was offline and received a stored placeholder later, let them tap Download.
        if (
          autoDownloadRef.current &&
          meta.isLiveDelivery &&
          msg.kind === 'media' &&
          msg.media &&
          msg.direction === 'incoming' &&
          msg.media.transferState === 'available'
        ) {
          void mediaEngineRef.current
            ?.requestMediaFromSender(contact, msg.id, msg.media.fileId, { isAutoLive: true })
            .catch(() => {});
        }
      },
      onMessageStatusChanged: (peerUserId) => {
        if (activePeerRef.current === peerUserId) {
          void reloadActiveMessages(peerUserId);
          if (callReadinessRef.current[peerUserId]?.status === 'unavailable') {
            void listContacts().then((list) => {
              const peer = list.find((c) => c.userId === peerUserId);
              if (peer) void pathProbeEngineRef.current?.probePeer(peer, { force: true });
            });
          }
        }
      },
      onTypingChanged: (peerUserId, isTyping) => {
        setTypingPeers((prev) => ({ ...prev, [peerUserId]: isTyping }));
      },
      onCallSignal: (sender, signal, senderMailboxId) => {
        void callEngineRef.current?.handleIncomingSignal(sender, signal, senderMailboxId);
      },
      onMediaSignal: (sender, signal) => {
        void mediaEngineRef.current?.handleSignal(sender, signal);
      },
      onPathProbeSignal: (sender, signal, senderMailboxId) => {
        void pathProbeEngineRef.current?.handleSignal(sender, signal, senderMailboxId);
      },
    });

    const callEngine = new FederatedCallEngine({
      homeRelayUrl: identity.homeRelayUrl,
      localDevice,
      syncEngine,
      strictPqEnabled: settings.strictPqCalls,
      localTurnEnabled: relayTurnEnabledRef.current,
      onStateChange: (nextCall) => setActiveCall(nextCall),
      onCallFinished: async (summary) => {
        const log: CallLogRecord = {
          id: `clog_${Date.now()}`,
          peerUserId: summary.peer.userId,
          peerName: summary.peer.displayName,
          peerFullHandle: summary.peer.fullHandle,
          direction: summary.direction,
          mode: summary.mode,
          outcome: summary.outcome,
          durationSec: summary.durationSec,
          timestamp: Date.now(),
        };
        await saveCallLog(log);
        setCallLogs(await listCallLogs());
      },
    });

    const mediaEngine = new SenderHostedMediaEngine({
      homeRelayUrl: identity.homeRelayUrl,
      localDevice,
      syncEngine,
      onProgress: (messageId, pct) => {
        setMediaProgress((prev) => ({ ...prev, [messageId]: pct }));
      },
      onMediaUpdated: (peerUserId) => {
        if (activePeerRef.current === peerUserId) {
          void reloadActiveMessages(peerUserId);
        }
      },
      onMediaError: (_peerUserId, messageId, error) => {
        setMediaErrors((prev) => {
          if (!error) {
            if (!(messageId in prev)) return prev;
            const next = { ...prev };
            delete next[messageId];
            return next;
          }
          return { ...prev, [messageId]: error };
        });
      },
    });

    const pathProbeEngine = new PeerPathProbeEngine({
      syncEngine,
      localTurnEnabled: relayTurnEnabledRef.current,
      onReadinessChange: (peerUserId, readiness) => {
        callReadinessRef.current = { ...callReadinessRef.current, [peerUserId]: readiness };
        setCallReadinessByPeer((prev) => ({ ...prev, [peerUserId]: readiness }));
      },
    });

    syncEngine.setReadReceiptsEnabled(settings.readReceipts);
    syncEngine.setActivePeer(activePeerRef.current);

    syncEngineRef.current = syncEngine;
    callEngineRef.current = callEngine;
    mediaEngineRef.current = mediaEngine;
    pathProbeEngineRef.current = pathProbeEngine;
    syncEngine.start();

    return () => {
      pathProbeEngine.stopAll();
      mediaEngine.stopAll();
      syncEngine.stop();
      syncEngineRef.current = null;
      callEngineRef.current = null;
      mediaEngineRef.current = null;
      pathProbeEngineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.userId, localDevice?.mailboxId]);

  useEffect(() => {
    const enabled = Boolean(relayCaps?.turnEnabled);
    relayTurnEnabledRef.current = enabled;
    pathProbeEngineRef.current?.setLocalTurnEnabled(enabled);
    callEngineRef.current?.setLocalTurnEnabled(enabled);
  }, [relayCaps?.turnEnabled]);

  useEffect(() => {
    syncEngineRef.current?.setReadReceiptsEnabled(settings.readReceipts);
    callEngineRef.current?.setStrictPqEnabled(settings.strictPqCalls);
  }, [settings.readReceipts, settings.strictPqCalls]);

  // Open pending #invite= automatically once signed in
  useEffect(() => {
    if (identity && pendingInvite) {
      setShowAddContact(true);
      clearInviteFromUrl();
    }
  }, [identity, pendingInvite]);

  const activeContact = useMemo(
    () => contacts.find((c) => c.userId === activePeerId) || null,
    [contacts, activePeerId]
  );

  // Auto-probe direct Wi-Fi/LAN, Mesh, STUN, or TURN reachability whenever a chat opens or returns online
  useEffect(() => {
    if (!activeContact || !pathProbeEngineRef.current) return;
    void pathProbeEngineRef.current.probePeer(activeContact);

    const onReconnect = () => {
      if (document.visibilityState === 'hidden') return;
      const prev = callReadinessRef.current[activeContact.userId];
      void pathProbeEngineRef.current?.probePeer(activeContact, {
        force: !prev || prev.status === 'unavailable',
      });
    };
    window.addEventListener('online', onReconnect);
    document.addEventListener('visibilitychange', onReconnect);
    return () => {
      window.removeEventListener('online', onReconnect);
      document.removeEventListener('visibilitychange', onReconnect);
    };
  }, [activeContact?.userId]);

  const openChat = async (contact: ContactRecord) => {
    setNavTab('chats');
    setActivePeerId(contact.userId);
    const msgs = await listMessages(contact.userId);
    setActiveMessages(msgs);

    if (contact.unreadCount > 0) {
      const updated = { ...contact, unreadCount: 0 };
      await saveContact(updated);
      await reloadContacts();
      const unreadIncomingIds = msgs
        .filter((m) => m.direction === 'incoming' && m.status !== 'read')
        .map((m) => m.id);
      if (unreadIncomingIds.length > 0) {
        void syncEngineRef.current?.sendReadReceipt(updated, unreadIncomingIds);
      }
    }
  };

  const handleAddContact = async (contact: ContactRecord) => {
    await saveContact(contact);
    await reloadContacts();
    setPendingInvite(null);
    await openChat(contact);
  };

  const handleSendText = async (text: string) => {
    if (!activeContact || !syncEngineRef.current) return;
    await syncEngineRef.current.sendTextMessage(activeContact, text);
    await reloadActiveMessages(activeContact.userId);
  };

  const handleSendFile = async (file: File) => {
    if (!activeContact || !syncEngineRef.current || !mediaEngineRef.current) return;
    const prepared = await mediaEngineRef.current.prepareOutgoingFile(file);
    await syncEngineRef.current.sendMediaOfferMessage(activeContact, prepared);
    await reloadActiveMessages(activeContact.userId);
  };

  const handleRequestMedia = async (msg: MessageRecord, force = false) => {
    if (!activeContact || !mediaEngineRef.current || !msg.media) return;
    try {
      setToastError(null);
      await mediaEngineRef.current.requestMediaFromSender(
        activeContact,
        msg.id,
        msg.media.fileId,
        { force, isAutoLive: false }
      );
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Unable to request file.');
    }
  };

  const handleStartCall = async (contact: ContactRecord, mode: 'audio' | 'video') => {
    if (!callEngineRef.current) return;
    pathProbeEngineRef.current?.cancelPeerProbe(contact.userId);
    const readiness = callReadinessRef.current[contact.userId] ?? null;
    try {
      setToastError(null);
      await callEngineRef.current.startCall(contact, mode, readiness);
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Unable to place call.');
    }
  };

  const handleRecheckCallPath = async (contact: ContactRecord, unlockMic = false) => {
    if (unlockMic) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const t of stream.getTracks()) t.stop();
      } catch {
        setToastError('Microphone permission was denied — local IP discovery may stay masked.');
      }
    }
    void pathProbeEngineRef.current?.probePeer(contact, { force: true });
  };

  const handleToggleVerified = async (contact: ContactRecord, verified: boolean) => {
    const updated: ContactRecord = {
      ...contact,
      verified,
      keyChangedWarning: false,
    };
    await saveContact(updated);
    await reloadContacts();
    setSafetyContact(updated);
  };

  const handleUpdateSettings = async (next: LocalAppSettings) => {
    setSettings(next);
    await saveAppSettings(next);
  };

  const handleUpdateAvatar = async (avatarDataUrl: string | undefined) => {
    if (!identity) return;
    const updatedIdentity: UserIdentitySecrets = {
      ...identity,
      avatarDataUrl,
    };
    setIdentity(updatedIdentity);
    await saveIdentity(updatedIdentity);
    syncEngineRef.current?.updateIdentity(updatedIdentity);
    const latestContacts = await listContacts();
    if (latestContacts.length > 0) {
      void syncEngineRef.current?.broadcastProfileUpdate(latestContacts);
    }
  };

  const handleWipeVault = async () => {
    pathProbeEngineRef.current?.stopAll();
    mediaEngineRef.current?.stopAll();
    syncEngineRef.current?.stop();
    await wipeEntireVault();
    callReadinessRef.current = {};
    setCallReadinessByPeer({});
    setIdentity(null);
    setLocalDevice(null);
    setContacts([]);
    setCallLogs([]);
    setActivePeerId(null);
    setActiveMessages([]);
    setSettings(DEFAULT_APP_SETTINGS);
  };

  const filteredContacts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.displayName.toLowerCase().includes(q) ||
        c.fullHandle.toLowerCase().includes(q)
    );
  }, [contacts, searchTerm]);

  const totalUnread = useMemo(
    () => contacts.reduce((sum, c) => sum + (c.unreadCount || 0), 0),
    [contacts]
  );

  // 1. Strict PWA Installation Gate (allow preview entry inside embedded iframe or ?dev=1)
  if (!isInstalled && !previewBypass) {
    return (
      <InstallGate
        hasPendingInvite={Boolean(pendingInvite)}
        onBypassPreview={isInIframe || hasDevBypass() ? () => setPreviewBypass(true) : undefined}
      />
    );
  }

  if (booting) {
    return (
      <div className="min-h-[100dvh] bg-[#090B0E] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-[#8C96A6]">
          <ShieldCheck className="w-5 h-5 text-[#E2A43B]" />
          <span>Unlocking Encrypted Vault...</span>
        </div>
      </div>
    );
  }

  // 2. Guided Onboarding (New Vault or Seed Phrase Restore)
  if (!identity || !localDevice) {
    return (
      <Onboarding
        onComplete={(newId, newDev, caps) => {
          setIdentity(newId);
          setLocalDevice(newDev);
          if (caps) setRelayCaps(caps);
          void reloadContacts();
        }}
      />
    );
  }

  const showMobileThread = navTab === 'chats' && Boolean(activeContact);

  return (
    <div className="h-[100dvh] w-full bg-[#090B0E] text-[#F3F5F8] flex flex-col lg:flex-row overflow-hidden">
      {/* Desktop Slim Navigation Rail */}
      <aside className="hidden lg:flex w-[72px] shrink-0 flex-col items-center justify-between py-5 bg-[#0D1015] border-r border-[#232A35]">
        <div className="flex flex-col items-center gap-4">
          <div
            className="w-10 h-10 rounded-xl bg-[#171C24] border border-[#232A35] flex items-center justify-center"
            title="MeshVault Federated Post-Quantum Messenger"
          >
            <ShieldCheck className="w-5 h-5 text-[#E2A43B]" />
          </div>

          <nav className="flex flex-col items-center gap-2 pt-2">
            {(
              [
                { id: 'chats', icon: MessageSquare, label: 'Chats', badge: totalUnread },
                { id: 'calls', icon: Phone, label: 'Calls', badge: 0 },
                { id: 'contacts', icon: Users, label: 'Contacts', badge: 0 },
                { id: 'settings', icon: Settings, label: 'Settings', badge: 0 },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = navTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setNavTab(item.id)}
                  title={item.label}
                  className={`relative w-12 h-12 rounded-2xl flex items-center justify-center transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#E2A43B]/15 text-[#E2A43B]'
                      : 'text-[#8C96A6] hover:bg-[#171C24] hover:text-[#F3F5F8]'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  {item.badge > 0 && (
                    <span className="absolute top-1.5 right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#E2A43B] text-[#090B0E] text-[10px] font-bold flex items-center justify-center">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={() => setNavTab('settings')}
            title={`${identity.displayName} · Settings`}
            className="rounded-full focus:outline-none focus:ring-2 focus:ring-[#E2A43B] cursor-pointer"
          >
            <Avatar
              name={identity.displayName}
              avatarDataUrl={identity.avatarDataUrl}
              size="md"
            />
          </button>

          <button
            type="button"
            onClick={() => setShowAddContact(true)}
            title="Add Contact"
            className="w-11 h-11 rounded-2xl bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] flex items-center justify-center transition-colors cursor-pointer"
          >
            <Plus className="w-5 h-5" />
          </button>
        </div>
      </aside>

      {/* Left Column: Chats / Calls / Contacts List (Hidden on mobile when inside active chat or settings) */}
      {navTab !== 'settings' && (
        <section
          className={`${
            showMobileThread ? 'hidden lg:flex' : 'flex'
          } flex-col w-full lg:w-[340px] xl:w-[380px] shrink-0 h-full bg-[#11151B] border-r border-[#232A35]`}
        >
          {/* Compact Top App Bar (52px) */}
          <header className="h-[52px] shrink-0 px-4 border-b border-[#232A35] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-base font-bold tracking-tight">
                {navTab === 'chats' && 'Messages'}
                {navTab === 'calls' && 'Calls'}
                {navTab === 'contacts' && 'Contacts'}
              </div>
            </div>

            <div className="flex items-center gap-1">
              {connectionPhase === 'offline' && (
                <span className="text-[11px] text-[#E2A43B] mr-1">Offline</span>
              )}
              <button
                type="button"
                onClick={() => setShowAddContact(true)}
                className="min-h-[44px] min-w-[44px] -mr-1 rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#E2A43B] cursor-pointer"
                aria-label="New chat"
              >
                <UserPlus className="w-5 h-5" />
              </button>
            </div>
          </header>

          {/* Optional PWA Zero-Data-Loss Update Bar */}
          {showUpdateBanner && (
            <div className="px-4 py-2 bg-[#171C24] border-b border-[#E2A43B]/30 flex items-center justify-between gap-2 text-xs">
              <span className="text-[#F3F5F8]">Update available</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void applyUpdate()}
                  disabled={updating}
                  className="px-2.5 py-1 rounded-lg bg-[#E2A43B] text-[#090B0E] font-semibold cursor-pointer"
                >
                  {updating ? 'Updating...' : 'Reload'}
                </button>
                <button
                  type="button"
                  onClick={dismissUpdate}
                  className="text-[#8C96A6] hover:text-[#F3F5F8] cursor-pointer"
                >
                  Later
                </button>
              </div>
            </div>
          )}

          {/* Search Input (Chats & Contacts) */}
          {(navTab === 'chats' || navTab === 'contacts') && (
            <div className="px-4 py-2.5 border-b border-[#232A35]/70">
              <div className="relative flex items-center">
                <Search className="w-4 h-4 text-[#5B6575] absolute left-3" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search chats..."
                  className="w-full min-h-[40px] pl-9 pr-3 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-xs text-[#F3F5F8] placeholder:text-[#5B6575]"
                />
              </div>
            </div>
          )}

          {/* List Body */}
          <div className="flex-1 overflow-y-auto pb-20 lg:pb-4 divide-y divide-[#232A35]/60">
            {navTab === 'chats' && (
              <>
                {filteredContacts.length === 0 ? (
                  <div className="p-8 text-center space-y-4">
                    <div className="w-12 h-12 rounded-2xl bg-[#171C24] border border-[#232A35] flex items-center justify-center mx-auto">
                      <MessageSquare className="w-5 h-5 text-[#E2A43B]" />
                    </div>
                    <div className="space-y-1">
                      <div className="text-sm font-semibold">No messages yet</div>
                      <p className="text-xs text-[#8C96A6] leading-relaxed">
                        Start a private chat by username or QR code.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAddContact(true)}
                      className="min-h-[44px] px-4 rounded-xl bg-[#E2A43B] text-[#090B0E] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <UserPlus className="w-4 h-4" />
                      <span>Start a Chat</span>
                    </button>
                  </div>
                ) : (
                  filteredContacts.map((contact) => {
                    const selected = activePeerId === contact.userId;
                    return (
                      <button
                        key={contact.userId}
                        type="button"
                        onClick={() => void openChat(contact)}
                        className={`w-full min-h-[68px] px-4 py-3 flex items-center gap-3 text-left transition-colors cursor-pointer ${
                          selected ? 'bg-[#171C24]' : 'hover:bg-[#171C24]/50'
                        }`}
                      >
                        <Avatar
                          name={contact.displayName}
                          avatarDataUrl={contact.avatarDataUrl}
                          size="lg"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-[#F3F5F8] truncate flex items-center gap-1.5">
                              <span className="truncate">{contact.displayName}</span>
                              {contact.verified && (
                                <ShieldCheck className="w-3.5 h-3.5 text-[#34C77B] shrink-0" />
                              )}
                            </span>
                            <span className="text-[11px] text-[#8C96A6] tabular-nums shrink-0">
                              {formatShortTime(contact.lastMessageAt)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <span className="text-xs text-[#8C96A6] truncate">
                              {typingPeers[contact.userId]
                                ? 'typing...'
                                : contact.lastMessagePreview || contact.fullHandle}
                            </span>
                            {contact.unreadCount > 0 && (
                              <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#E2A43B] text-[#090B0E] text-[11px] font-bold flex items-center justify-center shrink-0">
                                {contact.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </>
            )}

            {navTab === 'contacts' && (
              <>
                <div className="p-3.5 bg-[#090B0E]/60 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#8C96A6]">Your Federated Handle</div>
                    <div className="text-xs font-mono text-[#F3F5F8] truncate">
                      {formatFullHandle(identity.handle, identity.homeRelayUrl)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddContact(true)}
                    className="min-h-[38px] px-3 rounded-lg bg-[#171C24] border border-[#232A35] text-xs font-medium text-[#E2A43B] shrink-0 cursor-pointer"
                  >
                    Share QR
                  </button>
                </div>

                {filteredContacts.map((contact) => {
                  const readiness = callReadinessByPeer[contact.userId];
                  const ready = readiness?.status === 'ready' || Boolean(relayCaps?.turnEnabled);
                  const pathHint = readiness?.bestPath
                    ? formatPathLabel(readiness.bestPath)
                    : relayCaps?.turnEnabled
                      ? 'TURN Relay'
                      : 'Open chat to check direct connection';
                  return (
                    <div
                      key={contact.userId}
                      className="min-h-[68px] px-4 py-3 flex items-center justify-between gap-3"
                    >
                      <button
                        type="button"
                        onClick={() => void openChat(contact)}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <Avatar
                          name={contact.displayName}
                          avatarDataUrl={contact.avatarDataUrl}
                          size="md"
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate flex items-center gap-1.5">
                            <span className="truncate">{contact.displayName}</span>
                            {contact.verified && (
                              <ShieldCheck className="w-3.5 h-3.5 text-[#34C77B] shrink-0" />
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-[#8C96A6] truncate">
                            {contact.fullHandle}
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            ready ? void handleStartCall(contact, 'audio') : void openChat(contact)
                          }
                          aria-disabled={!ready}
                          title={ready ? `Voice call · ${pathHint}` : pathHint}
                          className={`min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center cursor-pointer ${
                            ready
                              ? 'text-[#C8D0DC] hover:text-[#E2A43B]'
                              : 'text-[#5B6575] opacity-40'
                          }`}
                          aria-label={`Voice call ${contact.displayName}`}
                        >
                          <Phone className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            ready ? void handleStartCall(contact, 'video') : void openChat(contact)
                          }
                          aria-disabled={!ready}
                          title={ready ? `Video call · ${pathHint}` : pathHint}
                          className={`min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center cursor-pointer ${
                            ready
                              ? 'text-[#C8D0DC] hover:text-[#E2A43B]'
                              : 'text-[#5B6575] opacity-40'
                          }`}
                          aria-label={`Video call ${contact.displayName}`}
                        >
                          <Video className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </>
            )}

            {navTab === 'calls' && (
              <>
                {callLogs.length === 0 ? (
                  <div className="p-8 text-center space-y-2">
                    <Phone className="w-6 h-6 text-[#8C96A6] mx-auto" />
                    <div className="text-sm font-semibold">No recent calls</div>
                    <p className="text-xs text-[#8C96A6]">
                      Start a private voice or video call from any chat or contact.
                    </p>
                  </div>
                ) : (
                  callLogs.map((log) => {
                    const peer = contacts.find((c) => c.userId === log.peerUserId);
                    return (
                      <div
                        key={log.id}
                        className="min-h-[64px] px-4 py-3 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="relative shrink-0">
                            <Avatar
                              name={peer?.displayName || log.peerName}
                              avatarDataUrl={peer?.avatarDataUrl}
                              size="md"
                            />
                            <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[#11151B] border border-[#232A35] flex items-center justify-center">
                              {log.outcome === 'missed' ? (
                                <PhoneMissed className="w-2.5 h-2.5 text-[#E85D5D]" />
                              ) : log.direction === 'incoming' ? (
                                <PhoneIncoming className="w-2.5 h-2.5 text-[#34C77B]" />
                              ) : (
                                <PhoneOutgoing className="w-2.5 h-2.5 text-[#E2A43B]" />
                              )}
                            </span>
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold truncate">{log.peerName}</div>
                            <div className="text-[11px] text-[#8C96A6]">
                              {log.mode === 'video' ? 'Video' : 'Voice'} · {log.outcome}
                              {log.durationSec > 0 ? ` · ${log.durationSec}s` : ''} ·{' '}
                              {formatShortTime(log.timestamp)}
                            </div>
                          </div>
                        </div>

                        {peer && (() => {
                          const readiness = callReadinessByPeer[peer.userId];
                          const ready =
                            readiness?.status === 'ready' || Boolean(relayCaps?.turnEnabled);
                          return (
                            <button
                              type="button"
                              onClick={() =>
                                ready ? void handleStartCall(peer, log.mode) : void openChat(peer)
                              }
                              aria-disabled={!ready}
                              title={
                                ready
                                  ? `Call ${log.peerName} back`
                                  : 'Open chat to check direct connection'
                              }
                              className={`min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center cursor-pointer ${
                                ready ? 'text-[#E2A43B]' : 'text-[#5B6575] opacity-40'
                              }`}
                              aria-label={`Call ${log.peerName} back`}
                            >
                              {log.mode === 'video' ? (
                                <Video className="w-4 h-4" />
                              ) : (
                                <Phone className="w-4 h-4" />
                              )}
                            </button>
                          );
                        })()}
                      </div>
                    );
                  })
                )}
              </>
            )}
          </div>
        </section>
      )}

      {/* Right Main Pane: Active Chat Thread OR Full Settings Console */}
      <main
        className={`${
          !showMobileThread && navTab !== 'settings' ? 'hidden lg:flex' : 'flex'
        } flex-1 flex-col min-w-0 h-full bg-[#090B0E]`}
      >
        {navTab === 'settings' ? (
          <SettingsView
            identity={identity}
            localDevice={localDevice}
            contacts={contacts}
            relayCaps={relayCaps}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onUpdateAvatar={handleUpdateAvatar}
            onRefreshRelay={() => refreshRelayCaps()}
            onCheckAppUpdate={checkForUpdate}
            updateCheckStatus={updateCheckStatus}
            onWipeVault={handleWipeVault}
          />
        ) : activeContact ? (
          <ChatThread
            contact={activeContact}
            messages={activeMessages}
            isTyping={Boolean(typingPeers[activeContact.userId])}
            mediaProgress={mediaProgress}
            mediaErrors={mediaErrors}
            onBack={() => setActivePeerId(null)}
            onSendText={handleSendText}
            onSendFile={handleSendFile}
            onRequestMedia={handleRequestMedia}
            onStartCall={(mode) => void handleStartCall(activeContact, mode)}
            onInspectSafety={() => setSafetyContact(activeContact)}
            callReadiness={callReadinessByPeer[activeContact.userId]}
            onRecheckCallPath={(unlockMic) => void handleRecheckCallPath(activeContact, unlockMic)}
          />
        ) : (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center space-y-4">
            <div className="w-16 h-16 rounded-3xl bg-[#11151B] border border-[#232A35] flex items-center justify-center">
              <ShieldCheck className="w-8 h-8 text-[#E2A43B]" />
            </div>
            <div className="space-y-1.5 max-w-xs">
              <h2 className="text-lg font-semibold">MeshVault</h2>
              <p className="text-xs text-[#8C96A6] leading-relaxed">
                Select a chat or start a new conversation. Everything is end-to-end encrypted.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddContact(true)}
              className="min-h-[44px] px-5 rounded-xl bg-[#E2A43B] text-[#090B0E] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <UserPlus className="w-4 h-4" />
              <span>New Chat</span>
            </button>
          </div>
        )}
      </main>

      {/* Mobile Fixed Bottom Tab Bar (Hidden inside an active chat thread to preserve 85%+ viewport) */}
      {!showMobileThread && (
        <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#11151B]/95 backdrop-blur-md border-t border-[#232A35] grid grid-cols-4 h-16 pb-safe">
          {(
            [
              { id: 'chats', icon: MessageSquare, label: 'Chats', badge: totalUnread },
              { id: 'calls', icon: Phone, label: 'Calls', badge: 0 },
              { id: 'contacts', icon: Users, label: 'Contacts', badge: 0 },
              { id: 'settings', icon: Settings, label: 'Settings', badge: 0 },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = navTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setNavTab(item.id)}
                className={`relative flex flex-col items-center justify-center gap-1 cursor-pointer ${
                  active ? 'text-[#E2A43B]' : 'text-[#8C96A6]'
                }`}
              >
                <div className="relative">
                  <Icon className="w-5 h-5" />
                  {item.badge > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#E2A43B] text-[#090B0E] text-[9px] font-bold flex items-center justify-center">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </div>
                <span className="text-[10px] font-medium tracking-tight">{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Toast Notification for Call / Media Errors */}
      {toastError && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-[#171C24] border border-[#E85D5D]/50 text-xs text-[#F8A5A5] shadow-xl flex items-center gap-3">
          <span>{toastError}</span>
          <button
            type="button"
            onClick={() => setToastError(null)}
            className="text-[#F3F5F8] font-semibold cursor-pointer"
          >
            OK
          </button>
        </div>
      )}

      {/* Modals & Overlays */}
      {showAddContact && (
        <AddContactSheet
          identity={identity}
          initialInvite={pendingInvite}
          onAddContact={handleAddContact}
          onClose={() => {
            setShowAddContact(false);
            setPendingInvite(null);
          }}
        />
      )}

      {safetyContact && (
        <SafetyNumberModal
          contact={safetyContact}
          onClose={() => setSafetyContact(null)}
          onToggleVerified={handleToggleVerified}
        />
      )}

      {activeCall && (
        <CallOverlay
          call={activeCall}
          onAccept={() => {
            pathProbeEngineRef.current?.cancelPeerProbe(activeCall.peer.userId);
            const readiness = callReadinessRef.current[activeCall.peer.userId] ?? null;
            void callEngineRef.current?.acceptIncomingCall(readiness).catch((err) => {
              setToastError(err instanceof Error ? err.message : 'Could not accept call.');
            });
          }}
          onDecline={() => void callEngineRef.current?.declineIncomingCall()}
          onHangup={() => void callEngineRef.current?.hangup('hangup')}
          onRetry={() => void callEngineRef.current?.retryIceConnection()}
          onToggleMute={() => callEngineRef.current?.toggleMute()}
          onToggleCamera={() => callEngineRef.current?.toggleCamera()}
        />
      )}
    </div>
  );
}

export default App;
