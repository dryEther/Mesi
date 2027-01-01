import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Flame,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Star,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  SAVED_VAULT_PEER_ID,
  type ContactRecord,
  type GroupRecord,
  type InvitePayloadV2,
  type LocalDeviceSecrets,
  type MessageRecord,
  type RelayCapabilities,
  type ScheduledMessageRecord,
  type UserIdentitySecrets,
  type VaultLockConfig,
  type VoiceNoteMeta,
} from './types/protocol';
import {
  DEFAULT_APP_SETTINGS,
  deleteScheduledMessage,
  listContacts,
  listGroups,
  listMessages,
  listScheduledMessages,
  listStarredMessages,
  loadAllDrafts,
  loadAppSettings,
  loadIdentity,
  loadLocalDevice,
  loadLocalMediaBlob,
  loadVaultLockConfig,
  purgeExpiredMessages,
  saveAppSettings,
  saveContact,
  saveDraft,
  saveGroup,
  saveIdentity,
  saveScheduledMessage,
  saveVaultLockConfig,
  searchAllMessagesLocal,
  wipeEntireVault,
  type LocalAppSettings,
} from './storage/db';
import { deriveRootMaterialFromPhrase } from './crypto/seedPhrase';
import { randomBytes, toHex } from './crypto/pqIdentity';
import { fetchRelayCapabilities, updateRelayPrivacySettings } from './network/relayClient';
import { createEncryptedBlobStore } from './network/encryptedBlobStore';
import {
  FederatedSyncEngine,
  formatBurnDurationLabel,
  type ConnectionPhase,
  type SendMessageOptions,
  type ThreadTarget,
} from './network/syncEngine';
import { SenderHostedMediaEngine } from './network/mediaTransferEngine';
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
import { SettingsView } from './components/SettingsView';
import { GroupModal } from './components/GroupModal';
import { GroupInfoDrawer } from './components/GroupInfoDrawer';
import { ForwardModal } from './components/ForwardModal';
import { VaultLockScreen } from './components/VaultLockScreen';
import { Avatar } from './components/Avatar';

type NavTab = 'chats' | 'contacts' | 'starred' | 'settings';
type ChatFilter = 'all' | 'groups' | 'unread' | 'starred';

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
  const { isInstalled } = usePWAInstall();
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
  const [vaultLockConfig, setVaultLockConfig] = useState<VaultLockConfig | null>(null);
  const [vaultLocked, setVaultLocked] = useState(false);
  const [relayCaps, setRelayCaps] = useState<RelayCapabilities | null>(null);
  const [connectionPhase, setConnectionPhase] = useState<ConnectionPhase>('offline');

  const [navTab, setNavTab] = useState<NavTab>('chats');
  const [chatFilter, setChatFilter] = useState<ChatFilter>('all');
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [scheduledOutbox, setScheduledOutbox] = useState<ScheduledMessageRecord[]>([]);
  const [starredMessages, setStarredMessages] = useState<MessageRecord[]>([]);
  const [savedVaultMeta, setSavedVaultMeta] = useState<{ preview?: string; lastAt?: number }>({});

  const [searchTerm, setSearchTerm] = useState('');
  const [globalMessageHits, setGlobalMessageHits] = useState<MessageRecord[]>([]);

  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [activeMessages, setActiveMessages] = useState<MessageRecord[]>([]);
  const [jumpToMessageId, setJumpToMessageId] = useState<string | null>(null);
  const [typingByThread, setTypingByThread] = useState<Record<string, string>>({});

  const [showAddContact, setShowAddContact] = useState(false);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [pendingInvite, setPendingInvite] = useState<InvitePayloadV2 | null>(() =>
    getInviteFromCurrentUrl()
  );
  const [safetyContact, setSafetyContact] = useState<ContactRecord | null>(null);
  const [inspectGroupId, setInspectGroupId] = useState<string | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<MessageRecord | null>(null);

  const [mediaProgress, setMediaProgress] = useState<Record<string, number>>({});
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({});
  const [toastError, setToastError] = useState<string | null>(null);

  const syncEngineRef = useRef<FederatedSyncEngine | null>(null);
  const mediaEngineRef = useRef<SenderHostedMediaEngine | null>(null);
  const activeThreadRef = useRef<string | null>(null);
  const messagesLoadSeqRef = useRef(0);
  const autoDownloadRef = useRef<boolean>(DEFAULT_APP_SETTINGS.autoDownloadMedia);
  const lastActivityRef = useRef<number>(Date.now());
  const contactsRef = useRef<ContactRecord[]>([]);
  const groupsRef = useRef<GroupRecord[]>([]);

  useEffect(() => {
    contactsRef.current = contacts;
  }, [contacts]);

  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  useEffect(() => {
    activeThreadRef.current = activeThreadId;
    syncEngineRef.current?.setActivePeer(activeThreadId);
  }, [activeThreadId]);

  useEffect(() => {
    autoDownloadRef.current = settings.autoDownloadMedia;
  }, [settings.autoDownloadMedia]);

  const reloadContacts = useCallback(async () => {
    const list = await listContacts();
    setContacts(list);
  }, []);

  const reloadGroups = useCallback(async () => {
    const list = await listGroups();
    setGroups(list);
  }, []);

  const reloadStarred = useCallback(async () => {
    const list = await listStarredMessages();
    setStarredMessages(list);
  }, []);

  const reloadScheduled = useCallback(async () => {
    const list = await listScheduledMessages();
    setScheduledOutbox(list);
  }, []);

  const reloadSavedVaultMeta = useCallback(async () => {
    const list = await listMessages(SAVED_VAULT_PEER_ID);
    const last = list[list.length - 1];
    if (!last) {
      setSavedVaultMeta({});
      return;
    }
    const preview = last.deleted
      ? 'Message deleted'
      : last.kind === 'poll' && last.poll
        ? `Poll: ${last.poll.question}`
        : last.kind === 'voice'
          ? 'Voice note'
          : last.kind === 'media'
            ? last.media?.fileName || 'Encrypted attachment'
            : last.text || '';
    setSavedVaultMeta({ preview: preview.slice(0, 64), lastAt: last.timestamp });
  }, []);

  const reloadActiveMessages = useCallback(
    async (threadId: string | null) => {
      const seq = ++messagesLoadSeqRef.current;
      if (!threadId) {
        setActiveMessages([]);
        return;
      }
      const msgs = await listMessages(threadId);
      if (seq === messagesLoadSeqRef.current && activeThreadRef.current === threadId) {
        setActiveMessages(msgs);
      }
      if (threadId === SAVED_VAULT_PEER_ID) {
        void reloadSavedVaultMeta();
      }
    },
    [reloadSavedVaultMeta]
  );

  // Boot local encrypted vault
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [
          savedId,
          savedDev,
          savedSettings,
          savedLock,
          savedContacts,
          savedGroups,
          savedDrafts,
          savedScheduled,
          savedStarred,
        ] = await Promise.all([
          loadIdentity(),
          loadLocalDevice(),
          loadAppSettings(),
          loadVaultLockConfig(),
          listContacts(),
          listGroups(),
          loadAllDrafts(),
          listScheduledMessages(),
          listStarredMessages(),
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
        setVaultLockConfig(savedLock);
        if (resolvedId && savedLock?.enabled) {
          setVaultLocked(true);
        }
        setContacts(savedContacts);
        setGroups(savedGroups);
        setDrafts(savedDrafts);
        setScheduledOutbox(savedScheduled);
        setStarredMessages(savedStarred);
        await reloadSavedVaultMeta();
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [reloadSavedVaultMeta]);

  const refreshRelayCaps = useCallback(
    async (url?: string) => {
      const target = url || identity?.homeRelayUrl;
      if (!target) return;
      const caps = await fetchRelayCapabilities(target);
      setRelayCaps(caps);
    },
    [identity?.homeRelayUrl]
  );

  // Auto-lock listener when Vault PIN Lock is enabled
  useEffect(() => {
    if (!identity || !vaultLockConfig?.enabled || vaultLocked) return;

    const bump = () => {
      lastActivityRef.current = Date.now();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && vaultLockConfig.autoLockMs === 0) {
        setVaultLocked(true);
      } else if (document.visibilityState === 'visible') {
        if (
          vaultLockConfig.autoLockMs > 0 &&
          Date.now() - lastActivityRef.current >= vaultLockConfig.autoLockMs
        ) {
          setVaultLocked(true);
        }
      }
    };

    window.addEventListener('pointerdown', bump, { passive: true });
    window.addEventListener('keydown', bump, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);

    const idleTimer = window.setInterval(() => {
      if (
        vaultLockConfig.autoLockMs > 0 &&
        Date.now() - lastActivityRef.current >= vaultLockConfig.autoLockMs
      ) {
        setVaultLocked(true);
      }
    }, 5_000);

    return () => {
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(idleTimer);
    };
  }, [identity, vaultLockConfig, vaultLocked]);

  // Start FederatedSyncEngine + SenderHostedMediaEngine once identity & device exist
  useEffect(() => {
    if (!identity || !localDevice) return;

    void refreshRelayCaps(identity.homeRelayUrl);

    const syncEngine = new FederatedSyncEngine(identity, localDevice, {
      onConnectionChange: (phase) => setConnectionPhase(phase),
      onContactsChanged: () => {
        void reloadContacts();
      },
      onGroupsChanged: () => {
        void reloadGroups();
      },
      onMessageReceived: (msg, senderContact, meta) => {
        if (activeThreadRef.current === msg.peerUserId) {
          void reloadActiveMessages(msg.peerUserId);
          void syncEngine.activateBurnTimersOnRead(msg.peerUserId);
        }
        if (msg.peerUserId === SAVED_VAULT_PEER_ID) {
          void reloadSavedVaultMeta();
        }
        if (
          autoDownloadRef.current &&
          meta.isLiveDelivery &&
          senderContact &&
          (msg.kind === 'media' || msg.kind === 'voice') &&
          msg.media &&
          msg.direction === 'incoming' &&
          msg.media.transferState === 'available'
        ) {
          void mediaEngineRef.current
            ?.requestMediaFromSender(senderContact, msg.id, msg.media.fileId, {
              isAutoLive: true,
            })
            .catch(() => {});
        }
      },
      onThreadUpdated: (threadId) => {
        if (activeThreadRef.current === threadId) {
          void reloadActiveMessages(threadId);
        }
        if (threadId === SAVED_VAULT_PEER_ID) {
          void reloadSavedVaultMeta();
        }
        void reloadStarred();
      },
      onTypingChanged: (threadId, isTyping, senderName) => {
        setTypingByThread((prev) => {
          if (!isTyping) {
            if (!(threadId in prev)) return prev;
            const next = { ...prev };
            delete next[threadId];
            return next;
          }
          return { ...prev, [threadId]: senderName || 'Typing' };
        });
      },
      onMediaSignal: (contact, signal) => {
        void mediaEngineRef.current?.handleSignal(contact, signal);
      },
    });

    const mediaEngine = new SenderHostedMediaEngine({
      homeRelayUrl: identity.homeRelayUrl,
      localDevice,
      syncEngine,
      onProgress: (messageId, pct) => {
        setMediaProgress((prev) => {
          if (pct >= 100) {
            const next = { ...prev };
            delete next[messageId];
            return next;
          }
          return { ...prev, [messageId]: pct };
        });
      },
      onMediaUpdated: (peerUserId, messageId) => {
        setMediaErrors((prev) => {
          if (!prev[messageId]) return prev;
          const next = { ...prev };
          delete next[messageId];
          return next;
        });
        if (activeThreadRef.current === peerUserId || activeThreadRef.current) {
          void reloadActiveMessages(activeThreadRef.current);
        }
      },
      onMediaError: (_peerUserId, messageId, error) => {
        setMediaErrors((prev) => {
          if (!error) {
            if (!prev[messageId]) return prev;
            const next = { ...prev };
            delete next[messageId];
            return next;
          }
          return { ...prev, [messageId]: error };
        });
      },
    });

    syncEngineRef.current = syncEngine;
    mediaEngineRef.current = mediaEngine;
    syncEngine.setActivePeer(activeThreadRef.current);
    syncEngine.setReadReceiptsEnabled(settings.readReceipts);
    syncEngine.start();

    return () => {
      mediaEngine.stopAll();
      syncEngine.stop();
      syncEngineRef.current = null;
      mediaEngineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.userId, localDevice?.deviceId]);

  useEffect(() => {
    syncEngineRef.current?.setReadReceiptsEnabled(settings.readReceipts);
  }, [settings.readReceipts]);

  // Background Disappearing Burn Timer Sweeper (every 2 seconds)
  useEffect(() => {
    if (!identity) return;
    const sweep = async () => {
      const affected = await purgeExpiredMessages();
      if (affected.length === 0) return;
      if (activeThreadRef.current && affected.includes(activeThreadRef.current)) {
        void reloadActiveMessages(activeThreadRef.current);
      }
      if (affected.includes(SAVED_VAULT_PEER_ID)) {
        void reloadSavedVaultMeta();
      }
      void reloadContacts();
      void reloadGroups();
      void reloadStarred();
    };
    void sweep();
    const timer = window.setInterval(() => {
      void sweep();
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [identity, reloadActiveMessages, reloadContacts, reloadGroups, reloadSavedVaultMeta, reloadStarred]);

  // Background Scheduled Messages Dispatcher (every 3 seconds)
  useEffect(() => {
    if (!identity) return;
    let running = false;

    const dispatchDue = async () => {
      if (running || !syncEngineRef.current) return;
      running = true;
      try {
        const list = await listScheduledMessages();
        const now = Date.now();
        const due = list.filter((item) => item.sendAt <= now);
        if (due.length === 0) return;

        for (const item of due) {
          let target: ThreadTarget | null = null;
          if (item.targetThreadId === SAVED_VAULT_PEER_ID) {
            target = { kind: 'saved_vault' };
          } else {
            const g = groupsRef.current.find((gr) => gr.groupId === item.targetThreadId);
            if (g) {
              target = { kind: 'group', group: g };
            } else {
              const c = contactsRef.current.find((ct) => ct.userId === item.targetThreadId);
              if (c) target = { kind: 'contact', contact: c };
            }
          }
          if (target) {
            try {
              await syncEngineRef.current.sendTextMessage(target, item.text, {
                replyTo: item.replyTo,
                burnAfterSec: item.burnAfterSec,
                silent: item.silent,
                viewOnce: item.viewOnce,
              });
            } catch {
              // Keep queued for next tick if transient send error
              continue;
            }
          }
          await deleteScheduledMessage(item.id);
        }
        await reloadScheduled();
        if (activeThreadRef.current) {
          await reloadActiveMessages(activeThreadRef.current);
        }
      } finally {
        running = false;
      }
    };

    const timer = window.setInterval(() => {
      void dispatchDue();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [identity, reloadActiveMessages, reloadScheduled]);

  // Instant Local Full-Text Search across decrypted messages when searchTerm >= 2 chars
  useEffect(() => {
    const q = searchTerm.trim();
    if (!identity || q.length < 2) {
      setGlobalMessageHits([]);
      return;
    }
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void searchAllMessagesLocal(q).then((hits) => {
        if (!cancelled) setGlobalMessageHits(hits.slice(0, 20));
      });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [identity, searchTerm]);

  // Auto-open AddContactSheet if user arrived via a meshvault invite URL
  useEffect(() => {
    if (identity && pendingInvite) {
      setShowAddContact(true);
    }
  }, [identity, pendingInvite]);

  const activeTarget = useMemo<ThreadTarget | null>(() => {
    if (!activeThreadId) return null;
    if (activeThreadId === SAVED_VAULT_PEER_ID) return { kind: 'saved_vault' };
    const grp = groups.find((g) => g.groupId === activeThreadId);
    if (grp) return { kind: 'group', group: grp };
    const contact = contacts.find((c) => c.userId === activeThreadId);
    if (contact) return { kind: 'contact', contact };
    return null;
  }, [activeThreadId, contacts, groups]);

  const activeContact = activeTarget?.kind === 'contact' ? activeTarget.contact : null;
  const activeGroup = activeTarget?.kind === 'group' ? activeTarget.group : null;

  const inspectGroup = useMemo(
    () => (inspectGroupId ? groups.find((g) => g.groupId === inspectGroupId) || null : null),
    [groups, inspectGroupId]
  );

  // Load messages + mark read + trigger read-based burn timers when opening a thread
  useEffect(() => {
    if (!activeThreadId) {
      setActiveMessages([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      await reloadActiveMessages(activeThreadId);
      if (cancelled) return;

      const msgs = await listMessages(activeThreadId);
      const unreadIncomingIds = msgs
        .filter((m) => m.direction === 'incoming' && m.status !== 'read')
        .map((m) => m.id);

      const contact = contactsRef.current.find((c) => c.userId === activeThreadId);
      if (contact) {
        if (contact.unreadCount > 0) {
          await saveContact({ ...contact, unreadCount: 0 });
          await reloadContacts();
        }
        if (unreadIncomingIds.length > 0 && settings.readReceipts) {
          await syncEngineRef.current?.sendReadReceipt(contact, unreadIncomingIds);
        }
      } else {
        const grp = groupsRef.current.find((g) => g.groupId === activeThreadId);
        if (grp && grp.unreadCount > 0) {
          await saveGroup({ ...grp, unreadCount: 0 });
          await reloadGroups();
        }
      }

      const burnUpdated = await syncEngineRef.current?.activateBurnTimersOnRead(activeThreadId);
      if (burnUpdated && !cancelled) {
        await reloadActiveMessages(activeThreadId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeThreadId, reloadActiveMessages, reloadContacts, reloadGroups, settings.readReceipts]);

  const showError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setToastError(msg);
    window.setTimeout(() => {
      setToastError((prev) => (prev === msg ? null : prev));
    }, 5000);
  }, []);

  const getActiveOutboxStore = useCallback(() => {
    if (!identity || !localDevice || !settings.useEncryptedMediaOutbox || !relayCaps?.mediaOutboxEnabled) {
      return undefined;
    }
    return createEncryptedBlobStore({
      relayCaps,
      homeRelayUrl: identity.homeRelayUrl,
      device: localDevice,
      userOptIn: settings.useEncryptedMediaOutbox,
    });
  }, [identity, localDevice, relayCaps, settings.useEncryptedMediaOutbox]);

  const handleOnboardingComplete = (
    newIdentity: UserIdentitySecrets,
    newDevice: LocalDeviceSecrets,
    caps: RelayCapabilities | null
  ) => {
    setIdentity(newIdentity);
    setLocalDevice(newDevice);
    setRelayCaps(caps);
    void reloadContacts();
    void reloadGroups();
    void reloadSavedVaultMeta();
  };

  const handleAddContact = async (contact: ContactRecord) => {
    await saveContact(contact);
    await reloadContacts();
    setShowAddContact(false);
    setPendingInvite(null);
    clearInviteFromUrl();
    setNavTab('chats');
    setActiveThreadId(contact.userId);
  };

  const handleToggleVerified = async (contact: ContactRecord, verified: boolean) => {
    const updated = { ...contact, verified };
    await saveContact(updated);
    setSafetyContact(updated);
    await reloadContacts();
  };

  const handleCreateGroup = async (params: {
    name: string;
    description?: string;
    memberContacts: ContactRecord[];
  }) => {
    if (!syncEngineRef.current) return;
    const grp = await syncEngineRef.current.createFederatedGroup(params);
    await reloadGroups();
    setShowCreateGroup(false);
    setNavTab('chats');
    setActiveThreadId(grp.groupId);
  };

  const handleDraftChange = useCallback(
    (next: string) => {
      if (!activeThreadId) return;
      setDrafts((prev) => {
        if (!next.trim()) {
          if (!(activeThreadId in prev)) return prev;
          const copy = { ...prev };
          delete copy[activeThreadId];
          return copy;
        }
        return { ...prev, [activeThreadId]: next };
      });
      void saveDraft(activeThreadId, next);
    },
    [activeThreadId]
  );

  const handleSendText = async (text: string, opts?: SendMessageOptions) => {
    if (!activeTarget || !syncEngineRef.current) return;
    try {
      await syncEngineRef.current.sendTextMessage(activeTarget, text, opts);
      await reloadActiveMessages(activeThreadId);
      if (activeTarget.kind === 'contact') await reloadContacts();
      if (activeTarget.kind === 'group') await reloadGroups();
      if (activeTarget.kind === 'saved_vault') await reloadSavedVaultMeta();
    } catch (err) {
      showError(err);
    }
  };

  const handleScheduleMessage = async (params: {
    text: string;
    sendAt: number;
    opts?: SendMessageOptions;
  }) => {
    if (!activeThreadId || !activeTarget) return;
    const rec: ScheduledMessageRecord = {
      id: `sch_${Date.now()}_${toHex(randomBytes(4))}`,
      targetThreadId: activeThreadId,
      isGroup: activeTarget.kind === 'group',
      text: params.text,
      sendAt: params.sendAt,
      createdAt: Date.now(),
      replyTo: params.opts?.replyTo,
      burnAfterSec: params.opts?.burnAfterSec,
      silent: params.opts?.silent,
      viewOnce: params.opts?.viewOnce,
    };
    await saveScheduledMessage(rec);
    await reloadScheduled();
  };

  const handleCancelScheduled = async (id: string) => {
    await deleteScheduledMessage(id);
    await reloadScheduled();
  };

  const handleSendFile = async (file: File, opts?: SendMessageOptions) => {
    if (!activeTarget || !syncEngineRef.current || !mediaEngineRef.current) return;
    try {
      const outboxStore = getActiveOutboxStore();
      const prepared = await mediaEngineRef.current.prepareOutgoingFile(file, {
        outboxStore,
        outboxTtlHours: relayCaps?.mediaOutboxTtlHours,
      });
      await syncEngineRef.current.sendMediaOfferMessage(activeTarget, prepared, undefined, opts);
      await reloadActiveMessages(activeThreadId);
      if (activeTarget.kind === 'contact') await reloadContacts();
      if (activeTarget.kind === 'group') await reloadGroups();
      if (activeTarget.kind === 'saved_vault') await reloadSavedVaultMeta();
    } catch (err) {
      showError(err);
    }
  };

  const handleSendVoiceNote = async (
    blob: Blob,
    mimeType: string,
    voiceMeta: VoiceNoteMeta,
    opts?: SendMessageOptions
  ) => {
    if (!activeTarget || !syncEngineRef.current || !mediaEngineRef.current) return;
    try {
      const outboxStore = getActiveOutboxStore();
      const prepared = await mediaEngineRef.current.prepareOutgoingVoiceNote({
        blob,
        mimeType,
        voiceMeta,
        outboxStore,
        outboxTtlHours: relayCaps?.mediaOutboxTtlHours,
      });
      await syncEngineRef.current.sendMediaOfferMessage(activeTarget, prepared, undefined, opts);
      await reloadActiveMessages(activeThreadId);
      if (activeTarget.kind === 'contact') await reloadContacts();
      if (activeTarget.kind === 'group') await reloadGroups();
      if (activeTarget.kind === 'saved_vault') await reloadSavedVaultMeta();
    } catch (err) {
      showError(err);
    }
  };

  const handleSendPoll = async (params: {
    question: string;
    options: string[];
    multiSelect: boolean;
    anonymous: boolean;
    silent?: boolean;
    burnAfterSec?: number;
  }) => {
    if (!activeTarget || !syncEngineRef.current) return;
    try {
      await syncEngineRef.current.sendPoll(activeTarget, params);
      await reloadActiveMessages(activeThreadId);
      if (activeTarget.kind === 'contact') await reloadContacts();
      if (activeTarget.kind === 'group') await reloadGroups();
      if (activeTarget.kind === 'saved_vault') await reloadSavedVaultMeta();
    } catch (err) {
      showError(err);
    }
  };

  const handleVotePoll = async (messageId: string, optionIds: string[]) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.votePoll(activeTarget, messageId, optionIds);
    await reloadActiveMessages(activeThreadId);
  };

  const handleClosePoll = async (messageId: string) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.closePoll(activeTarget, messageId);
    await reloadActiveMessages(activeThreadId);
  };

  const handleReact = async (messageId: string, emoji: string) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.sendReaction(activeTarget, messageId, emoji);
    await reloadActiveMessages(activeThreadId);
  };

  const handleEditMessage = async (messageId: string, newText: string) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.sendMessageEdit(activeTarget, messageId, newText);
    await reloadActiveMessages(activeThreadId);
  };

  const handleDeleteMessage = async (messageId: string, forEveryone: boolean) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.deleteMessage(activeTarget, messageId, forEveryone);
    await reloadActiveMessages(activeThreadId);
    await reloadStarred();
  };

  const handleTogglePin = async (messageId: string) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.togglePinMessage(activeTarget, messageId);
    await reloadActiveMessages(activeThreadId);
  };

  const handleToggleStar = async (messageId: string) => {
    if (!syncEngineRef.current) return;
    await syncEngineRef.current.toggleStarMessage(messageId);
    await reloadActiveMessages(activeThreadId);
    await reloadStarred();
  };

  const handleSetBurnTimer = async (sec: number) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.setBurnTimer(activeTarget, sec);
    await reloadActiveMessages(activeThreadId);
    if (activeTarget.kind === 'contact') await reloadContacts();
    if (activeTarget.kind === 'group') await reloadGroups();
  };

  const handleConsumeViewOnce = async (messageId: string) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.markViewOnceConsumed(activeTarget, messageId);
    await reloadActiveMessages(activeThreadId);
  };

  const handleToggleChecklist = async (
    messageId: string,
    itemIndex: number,
    checked: boolean
  ) => {
    if (!activeTarget || !syncEngineRef.current) return;
    await syncEngineRef.current.toggleChecklistItem(activeTarget, messageId, itemIndex, checked);
    await reloadActiveMessages(activeThreadId);
  };

  const handleRequestMedia = async (msg: MessageRecord, force = false) => {
    if (!mediaEngineRef.current || !msg.media) return;
    const senderContact =
      (msg.senderUserId ? contacts.find((c) => c.userId === msg.senderUserId) : null) ||
      activeContact ||
      null;
    if (!senderContact) {
      showError('Sender device contact not found for encrypted media pull.');
      return;
    }
    try {
      await mediaEngineRef.current.requestMediaFromSender(senderContact, msg.id, msg.media.fileId, {
        force,
      });
    } catch (err) {
      showError(err);
    }
  };

  const handleForwardToTarget = async (target: ThreadTarget) => {
    if (!forwardingMessage || !syncEngineRef.current) return;
    try {
      if ((forwardingMessage.kind === 'media' || forwardingMessage.kind === 'voice') && forwardingMessage.media) {
        const localBlob = await loadLocalMediaBlob(forwardingMessage.media.fileId);
        if (localBlob && mediaEngineRef.current) {
          const outboxStore = getActiveOutboxStore();
          if (forwardingMessage.kind === 'voice' && forwardingMessage.media.voiceMeta) {
            const prepared = await mediaEngineRef.current.prepareOutgoingVoiceNote({
              blob: new Blob([localBlob.bytes], { type: localBlob.mimeType }),
              mimeType: localBlob.mimeType,
              voiceMeta: forwardingMessage.media.voiceMeta,
              outboxStore,
              outboxTtlHours: relayCaps?.mediaOutboxTtlHours,
            });
            await syncEngineRef.current.sendMediaOfferMessage(
              target,
              prepared,
              forwardingMessage.text,
              { forwarded: true }
            );
          } else {
            const f = new File([localBlob.bytes], localBlob.fileName, {
              type: localBlob.mimeType,
            });
            const prepared = await mediaEngineRef.current.prepareOutgoingFile(f, {
              outboxStore,
              outboxTtlHours: relayCaps?.mediaOutboxTtlHours,
            });
            await syncEngineRef.current.sendMediaOfferMessage(
              target,
              prepared,
              forwardingMessage.text,
              { forwarded: true }
            );
          }
        } else if (forwardingMessage.text) {
          await syncEngineRef.current.sendTextMessage(target, forwardingMessage.text, {
            forwarded: true,
          });
        }
      } else if (forwardingMessage.kind === 'poll' && forwardingMessage.poll) {
        await syncEngineRef.current.sendPoll(target, {
          question: forwardingMessage.poll.question,
          options: forwardingMessage.poll.options.map((o) => o.text),
          multiSelect: forwardingMessage.poll.multiSelect,
          anonymous: forwardingMessage.poll.anonymous,
        });
      } else if (forwardingMessage.text) {
        await syncEngineRef.current.sendTextMessage(target, forwardingMessage.text, {
          forwarded: true,
        });
      }

      const targetId =
        target.kind === 'saved_vault'
          ? SAVED_VAULT_PEER_ID
          : target.kind === 'group'
            ? target.group.groupId
            : target.contact.userId;
      await reloadContacts();
      await reloadGroups();
      await reloadSavedVaultMeta();
      setActiveThreadId(targetId);
    } catch (err) {
      showError(err);
    }
  };

  const handleUpdateSettings = async (next: LocalAppSettings) => {
    setSettings(next);
    await saveAppSettings(next);
  };

  const handleUpdateVaultLock = async (next: VaultLockConfig | null) => {
    setVaultLockConfig(next);
    await saveVaultLockConfig(next);
    if (!next?.enabled) {
      setVaultLocked(false);
    }
  };

  const handleUpdateAvatar = async (avatarDataUrl: string | undefined) => {
    if (!identity) return;
    const updated: UserIdentitySecrets = { ...identity, avatarDataUrl };
    await saveIdentity(updated);
    setIdentity(updated);
    syncEngineRef.current?.updateIdentity(updated);
    void syncEngineRef.current?.broadcastProfileUpdate(contacts).catch(() => {});
  };

  const handleArchiveImported = async () => {
    await Promise.all([
      reloadContacts(),
      reloadGroups(),
      reloadStarred(),
      reloadScheduled(),
      reloadSavedVaultMeta(),
    ]);
    if (activeThreadRef.current) {
      await reloadActiveMessages(activeThreadRef.current);
    }
  };

  const handleWipeVault = async () => {
    mediaEngineRef.current?.stopAll();
    syncEngineRef.current?.stop();
    await wipeEntireVault();
    setIdentity(null);
    setLocalDevice(null);
    setVaultLockConfig(null);
    setVaultLocked(false);
    setContacts([]);
    setGroups([]);
    setDrafts({});
    setScheduledOutbox([]);
    setStarredMessages([]);
    setSavedVaultMeta({});
    setActiveThreadId(null);
    setActiveMessages([]);
    setRelayCaps(null);
    setNavTab('chats');
  };

  const openThreadAndJump = (threadId: string, messageId?: string) => {
    setNavTab('chats');
    setActiveThreadId(threadId);
    if (messageId) {
      setJumpToMessageId(messageId);
    }
  };

  // Unified sorted conversation list (1:1 contacts + federated encrypted groups)
  type ThreadListItem =
    | { kind: 'contact'; id: string; contact: ContactRecord; sortAt: number; unread: number }
    | { kind: 'group'; id: string; group: GroupRecord; sortAt: number; unread: number };

  const conversationItems = useMemo<ThreadListItem[]>(() => {
    const q = searchTerm.trim().toLowerCase();
    const list: ThreadListItem[] = [];

    for (const c of contacts) {
      if (chatFilter === 'groups') continue;
      if (chatFilter === 'unread' && c.unreadCount <= 0) continue;
      if (
        q &&
        !c.displayName.toLowerCase().includes(q) &&
        !c.handle.toLowerCase().includes(q) &&
        !c.fullHandle.toLowerCase().includes(q)
      ) {
        continue;
      }
      list.push({
        kind: 'contact',
        id: c.userId,
        contact: c,
        sortAt: c.lastMessageAt || c.createdAt,
        unread: c.unreadCount,
      });
    }

    for (const g of groups) {
      if (chatFilter === 'unread' && g.unreadCount <= 0) continue;
      if (
        q &&
        !g.name.toLowerCase().includes(q) &&
        !(g.description || '').toLowerCase().includes(q)
      ) {
        continue;
      }
      list.push({
        kind: 'group',
        id: g.groupId,
        group: g,
        sortAt: g.lastMessageAt || g.createdAt,
        unread: g.unreadCount,
      });
    }

    return list.sort((a, b) => b.sortAt - a.sortAt);
  }, [chatFilter, contacts, groups, searchTerm]);

  const totalUnread = useMemo(
    () =>
      contacts.reduce((sum, c) => sum + c.unreadCount, 0) +
      groups.reduce((sum, g) => sum + g.unreadCount, 0),
    [contacts, groups]
  );

  const threadLabelById = useCallback(
    (threadId: string) => {
      if (threadId === SAVED_VAULT_PEER_ID) return 'Saved Vault';
      const g = groups.find((gr) => gr.groupId === threadId);
      if (g) return g.name;
      const c = contacts.find((ct) => ct.userId === threadId);
      if (c) return c.displayName;
      return 'Encrypted thread';
    },
    [contacts, groups]
  );

  const activeScheduled = useMemo(
    () =>
      activeThreadId
        ? scheduledOutbox.filter((item) => item.targetThreadId === activeThreadId)
        : [],
    [activeThreadId, scheduledOutbox]
  );

  // 1. PWA Installation Gate
  if (!isInstalled && !previewBypass) {
    return (
      <InstallGate
        hasPendingInvite={Boolean(pendingInvite)}
        onBypassPreview={() => setPreviewBypass(true)}
      />
    );
  }

  // 2. Local Vault Boot Spinner
  if (booting) {
    return (
      <div className="h-[100dvh] bg-[#090B0E] text-[#F1F5F9] flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 mx-auto rounded-2xl bg-[#11151B] border border-[#232A35] flex items-center justify-center animate-pulse">
            <ShieldCheck className="w-5 h-5 text-[#E2A43B]" />
          </div>
          <p className="text-xs text-[#94A3B8]">Opening encrypted vault…</p>
        </div>
      </div>
    );
  }

  // 3. Vault PIN Lock Screen (with silent Panic Duress Wipe)
  if (identity && vaultLockConfig?.enabled && vaultLocked) {
    return (
      <VaultLockScreen
        lockConfig={vaultLockConfig}
        displayName={identity.displayName}
        onUnlock={() => {
          lastActivityRef.current = Date.now();
          setVaultLocked(false);
        }}
        onDuressWipe={handleWipeVault}
      />
    );
  }

  // 4. First-Run Onboarding
  if (!identity || !localDevice) {
    return <Onboarding onComplete={handleOnboardingComplete} />;
  }

  const connectionDot =
    connectionPhase === 'connected'
      ? 'bg-[#34C77B]'
      : connectionPhase === 'connecting' || connectionPhase === 'reconnecting'
        ? 'bg-[#E2A43B] animate-pulse'
        : 'bg-[#64748B]';

  const activeTypingLabel = activeThreadId ? typingByThread[activeThreadId] || null : null;

  return (
    <div className="h-[100dvh] w-full bg-[#090B0E] text-[#F1F5F9] flex overflow-hidden">
      {/* Desktop Slim Icon Rail */}
      <aside className="hidden lg:flex w-[72px] shrink-0 flex-col items-center justify-between py-5 bg-[#090B0E] border-r border-[#232A35]">
        <div className="flex flex-col items-center gap-5">
          <div
            className="relative w-10 h-10 rounded-xl bg-[#11151B] border border-[#232A35] flex items-center justify-center"
            title={formatFullHandle(identity.handle, identity.homeRelayUrl)}
          >
            <Avatar name={identity.displayName} avatarDataUrl={identity.avatarDataUrl} size="sm" />
            <span
              className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#090B0E] ${connectionDot}`}
            />
          </div>

          <nav className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setNavTab('chats');
                setChatFilter('all');
              }}
              aria-label="Chats"
              className={`relative w-11 h-11 rounded-xl flex items-center justify-center transition ${
                navTab === 'chats' && activeThreadId !== SAVED_VAULT_PEER_ID
                  ? 'bg-[#E2A43B] text-[#090B0E]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#11151B]'
              }`}
              title="Chats"
            >
              <MessageSquare className="w-5 h-5" />
              {totalUnread > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#E2A43B] text-[#090B0E] text-[10px] font-bold flex items-center justify-center">
                  {totalUnread}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setNavTab('chats');
                setActiveThreadId(SAVED_VAULT_PEER_ID);
              }}
              aria-label="Saved Vault"
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition ${
                activeThreadId === SAVED_VAULT_PEER_ID && navTab === 'chats'
                  ? 'bg-[#E2A43B] text-[#090B0E]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#11151B]'
              }`}
              title="Saved Vault (Note to Self)"
            >
              <Bookmark className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setNavTab('starred')}
              aria-label="Starred"
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition ${
                navTab === 'starred'
                  ? 'bg-[#E2A43B] text-[#090B0E]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#11151B]'
              }`}
              title="Starred Messages"
            >
              <Star className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setNavTab('contacts')}
              aria-label="Contacts"
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition ${
                navTab === 'contacts'
                  ? 'bg-[#E2A43B] text-[#090B0E]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#11151B]'
              }`}
              title="Contacts"
            >
              <Users className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setNavTab('settings')}
              aria-label="Settings"
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition ${
                navTab === 'settings'
                  ? 'bg-[#E2A43B] text-[#090B0E]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#11151B]'
              }`}
              title="Settings"
            >
              <Settings className="w-5 h-5" />
            </button>
          </nav>
        </div>

        <div className="flex flex-col items-center gap-2">
          {vaultLockConfig?.enabled && (
            <button
              type="button"
              onClick={() => setVaultLocked(true)}
              aria-label="Lock Vault"
              className="w-11 h-11 rounded-xl bg-[#11151B] border border-[#232A35] text-[#94A3B8] hover:text-[#E2A43B] hover:border-[#E2A43B]/50 flex items-center justify-center transition"
              title="Lock Vault Now"
            >
              <Lock className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCreateGroup(true)}
            aria-label="New Encrypted Group"
            className="w-11 h-11 rounded-xl bg-[#11151B] border border-[#232A35] text-[#94A3B8] hover:text-[#F1F5F9] hover:border-[#E2A43B]/50 flex items-center justify-center transition"
            title="New Encrypted Group"
          >
            <Users className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowAddContact(true)}
            aria-label="Add Contact"
            className="w-11 h-11 rounded-xl bg-[#11151B] border border-[#232A35] text-[#E2A43B] hover:border-[#E2A43B]/60 flex items-center justify-center transition"
            title="Add Contact"
          >
            <UserPlus className="w-5 h-5" />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex min-w-0 relative">
        {/* Left Navigation Column (Chats / Starred / Contacts / Settings on mobile) */}
        <section
          className={`${
            activeThreadId && navTab === 'chats' ? 'hidden lg:flex' : 'flex'
          } w-full lg:w-[360px] shrink-0 flex-col bg-[#090B0E] border-r border-[#232A35]`}
        >
          {navTab === 'settings' ? (
            <div className="flex-1 flex flex-col min-h-0 lg:hidden">
              <SettingsView
                identity={identity}
                localDevice={localDevice}
                contacts={contacts}
                relayCaps={relayCaps}
                settings={settings}
                vaultLockConfig={vaultLockConfig}
                onUpdateSettings={handleUpdateSettings}
                onUpdateVaultLock={handleUpdateVaultLock}
                onLockNow={() => setVaultLocked(true)}
                onUpdateAvatar={handleUpdateAvatar}
                onRefreshRelay={() => refreshRelayCaps()}
                onArchiveImported={handleArchiveImported}
                onCheckAppUpdate={checkForUpdate}
                updateCheckStatus={updateCheckStatus}
                onWipeVault={handleWipeVault}
              />
            </div>
          ) : null}

          {navTab !== 'settings' || true ? (
            <div
              className={`flex-1 flex flex-col min-h-0 ${
                navTab === 'settings' ? 'hidden lg:flex' : 'flex'
              }`}
            >
              {/* Top Bar */}
              <header className="px-4 pt-4 pb-3 border-b border-[#232A35]/80 space-y-3 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="relative lg:hidden">
                      <Avatar name={identity.displayName} avatarDataUrl={identity.avatarDataUrl} size="sm" />
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#090B0E] ${connectionDot}`}
                      />
                    </div>
                    <h1 className="text-lg font-bold tracking-tight truncate">
                      {navTab === 'chats'
                        ? 'Chats'
                        : navTab === 'starred'
                          ? 'Starred'
                          : 'Contacts'}
                    </h1>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {vaultLockConfig?.enabled && (
                      <button
                        type="button"
                        onClick={() => setVaultLocked(true)}
                        aria-label="Lock Vault"
                        className="lg:hidden min-h-[40px] min-w-[40px] rounded-xl bg-[#11151B] border border-[#232A35] text-[#94A3B8] hover:text-[#E2A43B] flex items-center justify-center"
                        title="Lock Vault"
                      >
                        <Lock className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowCreateGroup(true)}
                      aria-label="New Group"
                      className="min-h-[40px] min-w-[40px] rounded-xl bg-[#11151B] border border-[#232A35] text-[#F1F5F9] hover:border-[#E2A43B]/60 flex items-center justify-center transition"
                      title="New Encrypted Group"
                    >
                      <Users className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAddContact(true)}
                      aria-label="Add Contact"
                      className="min-h-[40px] min-w-[40px] rounded-xl bg-[#11151B] border border-[#232A35] text-[#E2A43B] hover:border-[#E2A43B]/60 flex items-center justify-center transition"
                      title="Add Contact or QR"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {(navTab === 'chats' || navTab === 'contacts') && (
                  <div className="space-y-2.5">
                    <div className="relative">
                      <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        placeholder={
                          navTab === 'chats'
                            ? 'Search chats, groups & messages…'
                            : 'Search contacts…'
                        }
                        className="w-full rounded-xl bg-[#11151B] border border-[#232A35] pl-9 pr-8 py-2 text-sm text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#E2A43B]"
                      />
                      {searchTerm && (
                        <button
                          type="button"
                          onClick={() => setSearchTerm('')}
                          aria-label="Clear search"
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#F1F5F9]"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {navTab === 'chats' && (
                      <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[#11151B] border border-[#232A35]">
                        {(
                          [
                            ['all', 'All'],
                            ['groups', 'Groups'],
                            ['unread', 'Unread'],
                            ['starred', 'Starred'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setChatFilter(key)}
                            className={`min-h-[32px] rounded-lg text-xs font-medium transition ${
                              chatFilter === key
                                ? 'bg-[#E2A43B] text-[#090B0E] font-semibold'
                                : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </header>

              {/* Scrollable List Area */}
              <div className="flex-1 overflow-y-auto pb-20 lg:pb-4">
                {/* CHATS TAB */}
                {navTab === 'chats' && chatFilter !== 'starred' && (
                  <div>
                    {/* Saved Vault (Note to Self) pinned at top when not filtering groups/unread and no non-matching search */}
                    {chatFilter === 'all' &&
                      (!searchTerm.trim() ||
                        'saved vault note to self'.includes(searchTerm.trim().toLowerCase())) && (
                        <button
                          type="button"
                          onClick={() => setActiveThreadId(SAVED_VAULT_PEER_ID)}
                          className={`w-full px-4 py-3.5 flex items-center gap-3 text-left border-b border-[#232A35]/60 transition ${
                            activeThreadId === SAVED_VAULT_PEER_ID
                              ? 'bg-[#171C24]'
                              : 'hover:bg-[#11151B]'
                          }`}
                        >
                          <div className="w-10 h-10 rounded-full bg-[#E2A43B]/15 border border-[#E2A43B]/40 flex items-center justify-center shrink-0">
                            <Bookmark className="w-4 h-4 text-[#E2A43B]" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-[#F1F5F9] truncate">
                                Saved Vault
                              </span>
                              <span className="text-[11px] text-[#64748B] tabular-nums shrink-0">
                                {formatShortTime(savedVaultMeta.lastAt)}
                              </span>
                            </div>
                            <p className="text-xs text-[#94A3B8] truncate mt-0.5">
                              {drafts[SAVED_VAULT_PEER_ID] ? (
                                <span className="text-[#E2A43B]">
                                  Draft: {drafts[SAVED_VAULT_PEER_ID]}
                                </span>
                              ) : (
                                savedVaultMeta.preview || 'Private encrypted notes & files to self'
                              )}
                            </p>
                          </div>
                        </button>
                      )}

                    {/* Global Local Full-Text Message Search Hits */}
                    {searchTerm.trim().length >= 2 && globalMessageHits.length > 0 && (
                      <div className="border-b border-[#232A35]">
                        <div className="px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] bg-[#11151B]/60">
                          Messages ({globalMessageHits.length})
                        </div>
                        <div className="divide-y divide-[#232A35]/40">
                          {globalMessageHits.map((hit) => (
                            <button
                              key={hit.id}
                              type="button"
                              onClick={() => openThreadAndJump(hit.peerUserId, hit.id)}
                              className="w-full px-4 py-2.5 text-left hover:bg-[#11151B] transition"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-[#E2A43B] truncate">
                                  {threadLabelById(hit.peerUserId)}
                                </span>
                                <span className="text-[10px] text-[#64748B] tabular-nums shrink-0">
                                  {formatShortTime(hit.timestamp)}
                                </span>
                              </div>
                              <p className="text-xs text-[#CBD5E1] truncate mt-0.5">
                                {hit.text || hit.poll?.question || hit.media?.fileName}
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Conversations (Contacts + Federated Groups) */}
                    {conversationItems.length === 0 ? (
                      <div className="p-8 text-center space-y-3">
                        <p className="text-sm text-[#94A3B8]">
                          {searchTerm
                            ? 'No matching conversations found.'
                            : chatFilter === 'groups'
                              ? 'No encrypted groups yet.'
                              : chatFilter === 'unread'
                                ? 'All caught up — zero unread messages.'
                                : 'Add a contact or create an encrypted group to start messaging.'}
                        </p>
                        {!searchTerm && chatFilter === 'groups' ? (
                          <button
                            type="button"
                            onClick={() => setShowCreateGroup(true)}
                            className="inline-flex items-center gap-2 rounded-xl bg-[#E2A43B] text-[#090B0E] font-semibold text-xs px-4 py-2.5"
                          >
                            <Users className="w-4 h-4" />
                            New Encrypted Group
                          </button>
                        ) : !searchTerm && chatFilter === 'all' ? (
                          <button
                            type="button"
                            onClick={() => setShowAddContact(true)}
                            className="inline-flex items-center gap-2 rounded-xl bg-[#E2A43B] text-[#090B0E] font-semibold text-xs px-4 py-2.5"
                          >
                            <UserPlus className="w-4 h-4" />
                            Add Contact or Share QR
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <div className="divide-y divide-[#232A35]/50">
                        {conversationItems.map((item) => {
                          const isSelected = activeThreadId === item.id;
                          const typing = typingByThread[item.id];
                          const draftText = drafts[item.id];

                          if (item.kind === 'group') {
                            const g = item.group;
                            return (
                              <button
                                key={g.groupId}
                                type="button"
                                onClick={() => setActiveThreadId(g.groupId)}
                                className={`w-full px-4 py-3.5 flex items-center gap-3 text-left transition ${
                                  isSelected ? 'bg-[#171C24]' : 'hover:bg-[#11151B]'
                                }`}
                              >
                                <div className="w-10 h-10 rounded-full bg-[#171C24] border border-[#232A35] flex items-center justify-center shrink-0">
                                  <Users className="w-4 h-4 text-[#E2A43B]" />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="text-sm font-semibold text-[#F1F5F9] truncate">
                                        {g.name}
                                      </span>
                                      {g.defaultBurnAfterSec ? (
                                        <Flame className="w-3.5 h-3.5 text-[#E85D5D] shrink-0" />
                                      ) : null}
                                    </div>
                                    <span className="text-[11px] text-[#64748B] tabular-nums shrink-0">
                                      {formatShortTime(g.lastMessageAt)}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between gap-2 mt-0.5">
                                    <p className="text-xs text-[#94A3B8] truncate">
                                      {typing ? (
                                        <span className="text-[#E2A43B]">{typing} typing…</span>
                                      ) : draftText ? (
                                        <span className="text-[#E2A43B]">Draft: {draftText}</span>
                                      ) : (
                                        g.lastMessagePreview ||
                                        `${g.members.length} members · Epoch ${g.epoch}`
                                      )}
                                    </p>
                                    {g.unreadCount > 0 && (
                                      <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#E2A43B] text-[#090B0E] text-[11px] font-bold flex items-center justify-center shrink-0">
                                        {g.unreadCount}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </button>
                            );
                          }

                          const c = item.contact;
                          return (
                            <button
                              key={c.userId}
                              type="button"
                              onClick={() => setActiveThreadId(c.userId)}
                              className={`w-full px-4 py-3.5 flex items-center gap-3 text-left transition ${
                                isSelected ? 'bg-[#171C24]' : 'hover:bg-[#11151B]'
                              }`}
                            >
                              <Avatar name={c.displayName} avatarDataUrl={c.avatarDataUrl} size="md" />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-sm font-semibold text-[#F1F5F9] truncate">
                                      {c.displayName}
                                    </span>
                                    {c.verified && (
                                      <ShieldCheck className="w-3.5 h-3.5 text-[#34C77B] shrink-0" />
                                    )}
                                    {c.defaultBurnAfterSec ? (
                                      <span
                                        title={`Burn ${formatBurnDurationLabel(c.defaultBurnAfterSec)}`}
                                        className="inline-flex shrink-0"
                                      >
                                        <Flame className="w-3.5 h-3.5 text-[#E85D5D]" />
                                      </span>
                                    ) : null}
                                  </div>
                                  <span className="text-[11px] text-[#64748B] tabular-nums shrink-0">
                                    {formatShortTime(c.lastMessageAt)}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2 mt-0.5">
                                  <p className="text-xs text-[#94A3B8] truncate">
                                    {typing ? (
                                      <span className="text-[#E2A43B]">Typing…</span>
                                    ) : draftText ? (
                                      <span className="text-[#E2A43B]">Draft: {draftText}</span>
                                    ) : (
                                      c.lastMessagePreview || c.fullHandle
                                    )}
                                  </p>
                                  {c.unreadCount > 0 && (
                                    <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#E2A43B] text-[#090B0E] text-[11px] font-bold flex items-center justify-center shrink-0">
                                      {c.unreadCount}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* STARRED MESSAGES (via Starred navTab OR Chats -> Starred filter) */}
                {(navTab === 'starred' || (navTab === 'chats' && chatFilter === 'starred')) && (
                  <div>
                    {starredMessages.length === 0 ? (
                      <div className="p-8 text-center space-y-2">
                        <Star className="w-7 h-7 text-[#64748B] mx-auto" />
                        <p className="text-sm text-[#94A3B8]">
                          No starred messages yet. Long-press or tap the menu on any message to star
                          it for quick reference.
                        </p>
                      </div>
                    ) : (
                      <div className="divide-y divide-[#232A35]/60">
                        {starredMessages.map((msg) => (
                          <button
                            key={msg.id}
                            type="button"
                            onClick={() => openThreadAndJump(msg.peerUserId, msg.id)}
                            className="w-full px-4 py-3.5 text-left hover:bg-[#11151B] transition space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-[#E2A43B] truncate flex items-center gap-1.5">
                                <Star className="w-3 h-3 fill-[#E2A43B] shrink-0" />
                                {threadLabelById(msg.peerUserId)}
                              </span>
                              <span className="text-[11px] text-[#64748B] tabular-nums shrink-0">
                                {formatShortTime(msg.timestamp)}
                              </span>
                            </div>
                            <p className="text-xs text-[#CBD5E1] line-clamp-2">
                              {msg.text ||
                                (msg.poll ? `Poll: ${msg.poll.question}` : msg.media?.fileName) ||
                                'Encrypted message'}
                            </p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* CONTACTS TAB */}
                {navTab === 'contacts' && (
                  <div>
                    {contacts.length === 0 ? (
                      <div className="p-8 text-center space-y-3">
                        <p className="text-sm text-[#94A3B8]">No contacts added yet.</p>
                        <button
                          type="button"
                          onClick={() => setShowAddContact(true)}
                          className="inline-flex items-center gap-2 rounded-xl bg-[#E2A43B] text-[#090B0E] font-semibold text-xs px-4 py-2.5"
                        >
                          <UserPlus className="w-4 h-4" />
                          Add Contact
                        </button>
                      </div>
                    ) : (
                      <div className="divide-y divide-[#232A35]/50">
                        {contacts
                          .filter((c) => {
                            const q = searchTerm.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              c.displayName.toLowerCase().includes(q) ||
                              c.fullHandle.toLowerCase().includes(q)
                            );
                          })
                          .map((c) => (
                            <div
                              key={c.userId}
                              className="px-4 py-3.5 flex items-center justify-between gap-3"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setNavTab('chats');
                                  setActiveThreadId(c.userId);
                                }}
                                className="flex items-center gap-3 min-w-0 flex-1 text-left"
                              >
                                <Avatar name={c.displayName} avatarDataUrl={c.avatarDataUrl} size="md" />
                                <div className="min-w-0">
                                  <p className="text-sm font-semibold text-[#F1F5F9] truncate flex items-center gap-1.5">
                                    {c.displayName}
                                    {c.verified && (
                                      <ShieldCheck className="w-3.5 h-3.5 text-[#34C77B] shrink-0" />
                                    )}
                                  </p>
                                  <p className="text-xs text-[#64748B] font-mono truncate">
                                    {c.fullHandle}
                                  </p>
                                </div>
                              </button>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setSafetyContact(c)}
                                  className="min-h-[40px] min-w-[40px] rounded-xl bg-[#11151B] border border-[#232A35] text-[#94A3B8] hover:text-[#34C77B] flex items-center justify-center"
                                  title="Safety Number"
                                >
                                  <ShieldCheck className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNavTab('chats');
                                    setActiveThreadId(c.userId);
                                  }}
                                  className="min-h-[40px] min-w-[40px] rounded-xl bg-[#11151B] border border-[#232A35] text-[#E2A43B] flex items-center justify-center"
                                  title="Message"
                                >
                                  <MessageSquare className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </section>

        {/* Right Workspace Pane (Active Chat Thread OR Desktop Settings OR Clean Empty State) */}
        <main
          className={`${
            activeThreadId && navTab === 'chats' ? 'flex' : 'hidden lg:flex'
          } flex-1 flex-col min-w-0 bg-[#090B0E]`}
        >
          {navTab === 'settings' ? (
            <SettingsView
              identity={identity}
              localDevice={localDevice}
              contacts={contacts}
              relayCaps={relayCaps}
              settings={settings}
              vaultLockConfig={vaultLockConfig}
              onUpdateSettings={handleUpdateSettings}
              onUpdateVaultLock={handleUpdateVaultLock}
              onLockNow={() => setVaultLocked(true)}
              onUpdateAvatar={handleUpdateAvatar}
              onRefreshRelay={() => refreshRelayCaps()}
              onArchiveImported={handleArchiveImported}
              onCheckAppUpdate={checkForUpdate}
              updateCheckStatus={updateCheckStatus}
              onWipeVault={handleWipeVault}
            />
          ) : activeTarget ? (
            <ChatThread
              target={activeTarget}
              currentUserId={identity.userId}
              messages={activeMessages}
              scheduledMessages={activeScheduled}
              draft={activeThreadId ? drafts[activeThreadId] || '' : ''}
              onDraftChange={handleDraftChange}
              typingLabel={activeTypingLabel}
              mediaProgress={mediaProgress}
              mediaErrors={mediaErrors}
              jumpToMessageId={jumpToMessageId}
              onClearJumpTarget={() => setJumpToMessageId(null)}
              onBack={() => setActiveThreadId(null)}
              onSendText={handleSendText}
              onScheduleMessage={handleScheduleMessage}
              onCancelScheduled={handleCancelScheduled}
              onSendFile={handleSendFile}
              onSendVoiceNote={handleSendVoiceNote}
              onSendPoll={handleSendPoll}
              onVotePoll={handleVotePoll}
              onClosePoll={handleClosePoll}
              onReact={handleReact}
              onEditMessage={handleEditMessage}
              onDeleteMessage={handleDeleteMessage}
              onTogglePin={handleTogglePin}
              onToggleStar={handleToggleStar}
              onForwardMessage={(msg) => setForwardingMessage(msg)}
              onSetBurnTimer={handleSetBurnTimer}
              onConsumeViewOnce={handleConsumeViewOnce}
              onToggleChecklist={handleToggleChecklist}
              onNotifyTyping={(isTyping) => {
                if (activeTarget.kind !== 'saved_vault') {
                  void syncEngineRef.current?.sendTyping(activeTarget, isTyping);
                }
              }}
              onRequestMedia={handleRequestMedia}
              onInspectHeaderInfo={() => {
                if (activeContact) {
                  setSafetyContact(activeContact);
                } else if (activeGroup) {
                  setInspectGroupId(activeGroup.groupId);
                }
              }}
            />
          ) : (
            <div className="flex-1 flex items-center justify-center p-8 text-center">
              <div className="max-w-sm space-y-4">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-[#11151B] border border-[#232A35] flex items-center justify-center">
                  <ShieldCheck className="w-6 h-6 text-[#E2A43B]" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-base font-semibold text-[#F1F5F9]">MeshVault</h2>
                  <p className="text-xs text-[#94A3B8] leading-relaxed">
                    Select a conversation, open your Saved Vault, or start an encrypted group chat.
                    All messages, voice notes, polls, and files stay end-to-end encrypted on your
                    devices.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveThreadId(SAVED_VAULT_PEER_ID)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#11151B] border border-[#232A35] text-[#F1F5F9] hover:border-[#E2A43B]/60 text-xs font-semibold px-3.5 py-2.5"
                  >
                    <Bookmark className="w-3.5 h-3.5 text-[#E2A43B]" />
                    Saved Vault
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateGroup(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#E2A43B] text-[#090B0E] text-xs font-semibold px-3.5 py-2.5"
                  >
                    <Users className="w-3.5 h-3.5" />
                    New Group
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation (3 clean tabs; hidden inside an active thread) */}
      {!(activeThreadId && navTab === 'chats') && (
        <nav className="lg:hidden fixed bottom-0 inset-x-0 h-16 bg-[#090B0E]/95 backdrop-blur border-t border-[#232A35] grid grid-cols-3 z-30 pb-safe">
          {(
            [
              ['chats', 'Chats', MessageSquare],
              ['contacts', 'Contacts', Users],
              ['settings', 'Settings', Settings],
            ] as const
          ).map(([tab, label, Icon]) => {
            const active = navTab === tab || (tab === 'chats' && navTab === 'starred');
            return (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setNavTab(tab);
                  if (tab !== 'chats') setActiveThreadId(null);
                }}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] ${
                  active ? 'text-[#E2A43B]' : 'text-[#94A3B8]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-medium">{label}</span>
                {tab === 'chats' && totalUnread > 0 && (
                  <span className="absolute top-2 right-1/3 min-w-[16px] h-4 px-1 rounded-full bg-[#E2A43B] text-[#090B0E] text-[10px] font-bold flex items-center justify-center">
                    {totalUnread}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}

      {/* PWA Update Available Banner */}
      {showUpdateBanner && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-md rounded-2xl bg-[#11151B] border border-[#E2A43B]/60 px-4 py-3 shadow-2xl flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#F1F5F9]">Update ready</p>
            <p className="text-[11px] text-[#94A3B8]">
              Reload to use the latest version of MeshVault.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={dismissUpdate}
              className="text-xs text-[#94A3B8] hover:text-[#F1F5F9] px-2 py-1.5"
            >
              Later
            </button>
            <button
              type="button"
              onClick={() => void applyUpdate()}
              disabled={updating}
              className="rounded-xl bg-[#E2A43B] text-[#090B0E] font-semibold text-xs px-3 py-1.5 disabled:opacity-60"
            >
              {updating ? 'Updating…' : 'Update'}
            </button>
          </div>
        </div>
      )}

      {/* Toast Error */}
      {toastError && (
        <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-md rounded-xl bg-[#171C24] border border-[#E85D5D]/50 px-4 py-2.5 text-xs text-[#F1F5F9] shadow-xl">
          {toastError}
        </div>
      )}

      {/* Add Contact Modal */}
      {showAddContact && (
        <AddContactSheet
          identity={identity}
          initialInvite={pendingInvite}
          onAddContact={handleAddContact}
          onClose={() => {
            setShowAddContact(false);
            setPendingInvite(null);
            clearInviteFromUrl();
          }}
        />
      )}

      {/* Create Encrypted Group Modal */}
      {showCreateGroup && (
        <GroupModal
          contacts={contacts}
          onCreateGroup={handleCreateGroup}
          onClose={() => setShowCreateGroup(false)}
        />
      )}

      {/* Group Info & Member Management Drawer */}
      {inspectGroup && (
        <GroupInfoDrawer
          group={inspectGroup}
          currentUserId={identity.userId}
          allContacts={contacts}
          onRenameGroup={async (name) => {
            if (!syncEngineRef.current) return;
            await syncEngineRef.current.updateFederatedGroup(inspectGroup, { name });
            await reloadGroups();
            await reloadActiveMessages(inspectGroup.groupId);
          }}
          onAddMember={async (contact) => {
            if (!syncEngineRef.current) return;
            await syncEngineRef.current.updateFederatedGroup(inspectGroup, {
              addContact: contact,
            });
            await reloadGroups();
            await reloadActiveMessages(inspectGroup.groupId);
          }}
          onRemoveMember={async (userId) => {
            if (!syncEngineRef.current) return;
            await syncEngineRef.current.updateFederatedGroup(inspectGroup, {
              removeUserId: userId,
            });
            await reloadGroups();
            await reloadActiveMessages(inspectGroup.groupId);
          }}
          onToggleMute={async () => {
            await saveGroup({ ...inspectGroup, muted: !inspectGroup.muted });
            await reloadGroups();
          }}
          onLeaveGroup={async () => {
            if (!syncEngineRef.current) return;
            await syncEngineRef.current.leaveFederatedGroup(inspectGroup);
            setInspectGroupId(null);
            if (activeThreadId === inspectGroup.groupId) {
              setActiveThreadId(null);
            }
            await reloadGroups();
          }}
          onInspectContactSafety={(c) => {
            setInspectGroupId(null);
            setSafetyContact(c);
          }}
          onClose={() => setInspectGroupId(null)}
        />
      )}

      {/* Safety Number Modal */}
      {safetyContact && (
        <SafetyNumberModal
          contact={safetyContact}
          onClose={() => setSafetyContact(null)}
          onToggleVerified={handleToggleVerified}
        />
      )}

      {/* Forward Message Picker */}
      {forwardingMessage && (
        <ForwardModal
          contacts={contacts}
          groups={groups}
          onSelectTarget={handleForwardToTarget}
          onClose={() => setForwardingMessage(null)}
        />
      )}
    </div>
  );
}

export default App;
