import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  BellOff,
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Flame,
  FolderSync,
  Lock,
  MessageSquare,
  Pin,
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
  DEFAULT_FOLDER_BACKUP,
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
  loadVaultLockMeta,
  lockVaultInMemory,
  purgeExpiredMessages,
  saveAppSettings,
  saveContact,
  saveDraft,
  saveGroup,
  saveIdentity,
  saveScheduledMessage,
  saveVaultLockConfig,
  searchAllMessagesLocal,
  VaultLockedError,
  wipeEntireVault,
  type LocalAppSettings,
} from './storage/db';
import {
  downloadEncryptedBackupFile,
  getBackupFolderStatus,
  isBackupOverdue,
  isFolderPickerSupported,
  requestSavedFolderPermission,
  writeEncryptedBackupToFolder,
} from './storage/folderBackup';
import { deriveRootMaterialFromPhrase } from './crypto/seedPhrase';
import { randomBytes, toHex } from './crypto/pqIdentity';
import {
  deleteAccountOnRelay,
  fetchRelayCapabilities,
  updateRelayPrivacySettings,
} from './network/relayClient';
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
import { useTheme } from './hooks/useTheme';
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
import { LinkDeviceModal } from './components/LinkDeviceModal';
import { HelpGuideModal, type HelpQuickAction } from './components/HelpGuideModal';
import { Avatar } from './components/Avatar';
import { SiloLogo } from './components/SiloLogo';
import { SwipeableChatRow } from './components/SwipeableChatRow';
import {
  applyAppearanceToDom,
  DEFAULT_ACCENT_COLOR,
  DEFAULT_BUBBLE_RADIUS,
  readCachedAppearancePrefs,
} from './data/appearance';
import { formatStickerAwarePreview } from './data/stickers';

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
    preference: themePreference,
    isDark,
    setPreference: setThemePreference,
  } = useTheme();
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
  const [showArchivedChats, setShowArchivedChats] = useState(false);
  const [globalMessageHits, setGlobalMessageHits] = useState<MessageRecord[]>([]);

  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [activeMessages, setActiveMessages] = useState<MessageRecord[]>([]);
  const [jumpToMessageId, setJumpToMessageId] = useState<string | null>(null);
  const [typingByThread, setTypingByThread] = useState<Record<string, string>>({});

  const [showAddContact, setShowAddContact] = useState(false);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [showLinkDevice, setShowLinkDevice] = useState(false);
  const [showHelpGuide, setShowHelpGuide] = useState(false);
  const [settingsFocusSection, setSettingsFocusSection] = useState<'vault-pin' | 'backups' | null>(
    null
  );
  const [pendingInvite, setPendingInvite] = useState<InvitePayloadV2 | null>(() =>
    getInviteFromCurrentUrl()
  );
  const [safetyContact, setSafetyContact] = useState<ContactRecord | null>(null);
  const [inspectGroupId, setInspectGroupId] = useState<string | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<MessageRecord | null>(null);

  const [backupBanner, setBackupBanner] = useState<{
    kind: 'needs-permission' | 'overdue-download';
    folderName?: string;
  } | null>(null);
  const [backupBannerDismissed, setBackupBannerDismissed] = useState(false);

  const [mediaProgress, setMediaProgress] = useState<Record<string, number>>({});
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({});
  const [toastError, setToastError] = useState<string | null>(null);
  const [accountDeletedNotice, setAccountDeletedNotice] = useState<string | null>(null);

  const syncEngineRef = useRef<FederatedSyncEngine | null>(null);
  const mediaEngineRef = useRef<SenderHostedMediaEngine | null>(null);
  const activeThreadRef = useRef<string | null>(null);
  const messagesLoadSeqRef = useRef(0);
  const autoDownloadRef = useRef<boolean>(DEFAULT_APP_SETTINGS.autoDownloadMedia);
  const lastActivityRef = useRef<number>(Date.now());
  const contactsRef = useRef<ContactRecord[]>([]);
  const groupsRef = useRef<GroupRecord[]>([]);
  const settingsRef = useRef<LocalAppSettings>(DEFAULT_APP_SETTINGS);
  const identityRef = useRef<UserIdentitySecrets | null>(null);
  const backupDirtyRef = useRef<boolean>(false);
  const lastKeyChangeBackupRef = useRef<number>(0);

  useEffect(() => {
    contactsRef.current = contacts;
  }, [contacts]);

  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Keep custom accent colors and bubble corner radii synchronized with Light/Dark theme
  useEffect(() => {
    if (booting || vaultLocked || !identity) {
      applyAppearanceToDom(readCachedAppearancePrefs(), isDark);
      return;
    }
    applyAppearanceToDom(
      {
        accentColor: settings.accentColor || DEFAULT_ACCENT_COLOR,
        customAccentHex: settings.customAccentHex,
        bubbleRadius: settings.bubbleRadius ?? DEFAULT_BUBBLE_RADIUS,
      },
      isDark
    );
  }, [
    booting,
    identity,
    isDark,
    settings.accentColor,
    settings.bubbleRadius,
    settings.customAccentHex,
    vaultLocked,
  ]);

  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);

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
      ? 'This message was deleted'
      : last.kind === 'poll' && last.poll
        ? `Poll: ${last.poll.question}`
        : last.kind === 'voice'
          ? 'Voice note'
          : last.kind === 'media'
            ? last.media?.fileName || 'Attachment'
            : formatStickerAwarePreview(last.text) || '';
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

  // Hydrate all decrypted local data once vault is unlocked (or open without PIN)
  const hydrateUnlockedVault = useCallback(async () => {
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

    const mergedSettings: LocalAppSettings = {
      ...DEFAULT_APP_SETTINGS,
      ...savedSettings,
      folderBackup: {
        ...DEFAULT_FOLDER_BACKUP,
        ...(savedSettings.folderBackup || {}),
      },
    };

    setIdentity(resolvedId);
    setLocalDevice(savedDev);
    setSettings(mergedSettings);
    setVaultLockConfig(savedLock);
    setContacts(savedContacts);
    setGroups(savedGroups);
    setDrafts(savedDrafts);
    setScheduledOutbox(savedScheduled);
    setStarredMessages(savedStarred);
    await reloadSavedVaultMeta();
  }, [reloadSavedVaultMeta]);

  // Cold boot: inspect unencrypted lockMeta BEFORE attempting to decrypt local storage
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const lockMeta = await loadVaultLockMeta();
        if (!active) return;

        if (lockMeta?.enabled && lockMeta.wrappedDek) {
          // Local storage is cryptographically locked with Vault PIN against device theft.
          // Do not touch encrypted tables until user enters their PIN to unwrap the DEK in RAM.
          setVaultLockConfig(lockMeta);
          setVaultLocked(true);
          return;
        }

        await hydrateUnlockedVault();
        if (!active) return;

        // Legacy compatibility: if an older non-wrapped lock existed, still present lock screen
        if (lockMeta?.enabled) {
          setVaultLocked(true);
        }
      } catch (err) {
        if (err instanceof VaultLockedError) {
          const lockMeta = await loadVaultLockMeta();
          if (active && lockMeta) {
            setVaultLockConfig(lockMeta);
            setVaultLocked(true);
          }
        }
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [hydrateUnlockedVault]);

  // Evict decrypted keys & state from memory immediately on lock
  const lockVaultImmediately = useCallback(() => {
    mediaEngineRef.current?.stopAll();
    syncEngineRef.current?.stop();
    lockVaultInMemory();
    setIdentity(null);
    setLocalDevice(null);
    setContacts([]);
    setGroups([]);
    setActiveMessages([]);
    setStarredMessages([]);
    setDrafts({});
    setVaultLocked(true);
  }, []);

  const refreshRelayCaps = useCallback(
    async (url?: string) => {
      const target = url || identity?.homeRelayUrl;
      if (!target) return;
      const caps = await fetchRelayCapabilities(target);
      setRelayCaps(caps);
    },
    [identity?.homeRelayUrl]
  );

  // Auto-lock listener when Vault PIN protection is enabled
  useEffect(() => {
    if (!identity || !vaultLockConfig?.enabled || vaultLocked) return;

    const bump = () => {
      lastActivityRef.current = Date.now();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && vaultLockConfig.autoLockMs === 0) {
        lockVaultImmediately();
      } else if (document.visibilityState === 'visible') {
        if (
          vaultLockConfig.autoLockMs > 0 &&
          Date.now() - lastActivityRef.current >= vaultLockConfig.autoLockMs
        ) {
          lockVaultImmediately();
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
        lockVaultImmediately();
      }
    }, 5_000);

    return () => {
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(idleTimer);
    };
  }, [identity, lockVaultImmediately, vaultLockConfig, vaultLocked]);

  // Automatic Folder Backup Scheduler (schedule + key changes)
  const runAutoBackupCheck = useCallback(async () => {
    const id = identityRef.current;
    const curSettings = settingsRef.current;
    if (!id || vaultLocked) return;
    const fb = curSettings.folderBackup;
    if (!fb?.enabled) {
      setBackupBanner(null);
      return;
    }

    const overdue = isBackupOverdue(fb);
    const dirtyDue =
      backupDirtyRef.current && Date.now() - lastKeyChangeBackupRef.current >= 5 * 60 * 1000;

    if (!isFolderPickerSupported()) {
      if (overdue && !backupBannerDismissed) {
        setBackupBanner({ kind: 'overdue-download' });
      }
      return;
    }

    const status = await getBackupFolderStatus();
    if (status.status === 'needs-permission') {
      if (!backupBannerDismissed) {
        setBackupBanner({ kind: 'needs-permission', folderName: status.folderName || fb.folderName });
      }
      return;
    }

    setBackupBanner(null);
    if (status.status !== 'granted') return;
    if (fb.encryptionMode !== 'account-key') return;
    if (!overdue && !dirtyDue) return;

    try {
      const written = await writeEncryptedBackupToFolder({
        identity: id,
        config: fb,
        requestPermissionIfNeeded: false,
      });
      backupDirtyRef.current = false;
      lastKeyChangeBackupRef.current = written.writtenAt;
      const updated: LocalAppSettings = {
        ...curSettings,
        folderBackup: {
          ...fb,
          lastAutoBackupAt: written.writtenAt,
          lastAutoBackupFile: written.fileName,
        },
      };
      setSettings(updated);
      await saveAppSettings(updated);
    } catch {
      // Quietly retry on next check
    }
  }, [backupBannerDismissed, vaultLocked]);

  useEffect(() => {
    if (!identity || vaultLocked) return;
    void runAutoBackupCheck();
    const timer = window.setInterval(() => {
      void runAutoBackupCheck();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [identity, runAutoBackupCheck, vaultLocked]);

  // Start FederatedSyncEngine + SenderHostedMediaEngine once unlocked
  useEffect(() => {
    if (!identity || !localDevice || vaultLocked) return;

    void refreshRelayCaps(identity.homeRelayUrl);

    const syncEngine = new FederatedSyncEngine(identity, localDevice, {
      onConnectionChange: (phase) => setConnectionPhase(phase),
      onContactsChanged: () => {
        backupDirtyRef.current = true;
        void reloadContacts();
      },
      onGroupsChanged: () => {
        backupDirtyRef.current = true;
        void reloadGroups();
      },
      onMessageReceived: (msg, senderContact, meta) => {
        backupDirtyRef.current = true;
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
      onAccountDeletedRemotely: (reason) => {
        setAccountDeletedNotice(
          reason === 'device_revoked'
            ? `This device was revoked from @${identity.handle} on another linked device, so its local vault has been erased.`
            : `Your account @${identity.handle} was permanently deleted from another device, so all linked devices (including this one) have been erased.`
        );
        void handleWipeVault({ releaseUsernameOnRelay: false });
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
  }, [identity?.userId, localDevice?.deviceId, vaultLocked]);

  useEffect(() => {
    syncEngineRef.current?.setReadReceiptsEnabled(settings.readReceipts);
  }, [settings.readReceipts]);

  // Disappearing Burn Timer Sweeper (every 2 seconds)
  useEffect(() => {
    if (!identity || vaultLocked) return;
    const sweep = async () => {
      try {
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
      } catch {
        // Ignore if vault locked mid-tick
      }
    };
    void sweep();
    const timer = window.setInterval(() => {
      void sweep();
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [
    identity,
    reloadActiveMessages,
    reloadContacts,
    reloadGroups,
    reloadSavedVaultMeta,
    reloadStarred,
    vaultLocked,
  ]);

  // Scheduled Messages Dispatcher (every 3 seconds)
  useEffect(() => {
    if (!identity || vaultLocked) return;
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
              continue;
            }
          }
          await deleteScheduledMessage(item.id);
        }
        await reloadScheduled();
        if (activeThreadRef.current) {
          await reloadActiveMessages(activeThreadRef.current);
        }
      } catch {
        // Ignore if locked mid-tick
      } finally {
        running = false;
      }
    };

    const timer = window.setInterval(() => {
      void dispatchDue();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [identity, reloadActiveMessages, reloadScheduled, vaultLocked]);

  // Instant Local Full-Text Search across decrypted messages
  useEffect(() => {
    const q = searchTerm.trim();
    if (!identity || vaultLocked || q.length < 2) {
      setGlobalMessageHits([]);
      return;
    }
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void searchAllMessagesLocal(q)
        .then((hits) => {
          if (!cancelled) setGlobalMessageHits(hits.slice(0, 20));
        })
        .catch(() => {});
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [identity, searchTerm, vaultLocked]);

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
    if (!activeThreadId || !identity || vaultLocked) {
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
  }, [
    activeThreadId,
    identity,
    reloadActiveMessages,
    reloadContacts,
    reloadGroups,
    settings.readReceipts,
    vaultLocked,
  ]);

  const showError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setToastError(msg);
    window.setTimeout(() => {
      setToastError((prev) => (prev === msg ? null : prev));
    }, 5000);
  }, []);

  const getActiveOutboxStore = useCallback(() => {
    if (
      !identity ||
      !localDevice ||
      !settings.useEncryptedMediaOutbox ||
      !relayCaps?.mediaOutboxEnabled
    ) {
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
    backupDirtyRef.current = true;
    await reloadContacts();
    setShowAddContact(false);
    setPendingInvite(null);
    clearInviteFromUrl();
    setNavTab('chats');
    setActiveThreadId(contact.userId);
    void runAutoBackupCheck();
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
    backupDirtyRef.current = true;
    await reloadGroups();
    setShowCreateGroup(false);
    setNavTab('chats');
    setActiveThreadId(grp.groupId);
    void runAutoBackupCheck();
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
      backupDirtyRef.current = true;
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

  const handleSendFile = async (file: File, opts?: SendMessageOptions, caption?: string) => {
    if (!activeTarget || !syncEngineRef.current || !mediaEngineRef.current) return;
    try {
      const outboxStore = getActiveOutboxStore();
      const prepared = await mediaEngineRef.current.prepareOutgoingFile(file, {
        outboxStore,
        outboxTtlHours: relayCaps?.mediaOutboxTtlHours,
      });
      await syncEngineRef.current.sendMediaOfferMessage(activeTarget, prepared, caption, opts);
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
      showError('Could not locate the sender to download this file.');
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
      if (
        (forwardingMessage.kind === 'media' || forwardingMessage.kind === 'voice') &&
        forwardingMessage.media
      ) {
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

  const handleWipeVault = async (opts?: { releaseUsernameOnRelay?: boolean }) => {
    if (opts?.releaseUsernameOnRelay && identity) {
      const result = await deleteAccountOnRelay(identity);
      if (!result.released) {
        if (result.unsupportedByRelay) {
          throw new Error(
            `This relay server has not been updated yet to release @${identity.handle}. Redeploy the latest relay worker, or erase this device only below.`
          );
        }
        throw new Error(`Could not release @${identity.handle} on the relay.`);
      }
    }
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
    setBackupBanner(null);
    setNavTab('chats');
  };

  const handleHelpQuickAction = (action: HelpQuickAction) => {
    if (action === 'link-device') {
      setShowLinkDevice(true);
      return;
    }
    setNavTab('settings');
    setActiveThreadId(null);
    setSettingsFocusSection(action);
  };

  const handleBannerAction = async () => {
    if (!backupBanner || !identity) return;
    try {
      if (backupBanner.kind === 'needs-permission') {
        const ok = await requestSavedFolderPermission();
        if (ok) {
          const written = await writeEncryptedBackupToFolder({
            identity,
            config: settings.folderBackup,
            requestPermissionIfNeeded: false,
          });
          await handleUpdateSettings({
            ...settings,
            folderBackup: {
              ...settings.folderBackup,
              lastAutoBackupAt: written.writtenAt,
              lastAutoBackupFile: written.fileName,
            },
          });
          setBackupBanner(null);
        }
      } else {
        const res = await downloadEncryptedBackupFile({
          identity,
          encryptionMode: 'account-key',
        });
        await handleUpdateSettings({
          ...settings,
          folderBackup: {
            ...settings.folderBackup,
            lastAutoBackupAt: res.writtenAt,
            lastAutoBackupFile: res.fileName,
          },
        });
        setBackupBanner(null);
      }
    } catch (err) {
      showError(err);
    }
  };

  const openThreadAndJump = (threadId: string, messageId?: string) => {
    setNavTab('chats');
    setActiveThreadId(threadId);
    if (messageId) {
      setJumpToMessageId(messageId);
    }
  };

  const handleTogglePinThread = useCallback(
    async (kind: 'contact' | 'group', id: string) => {
      try {
        if (kind === 'contact') {
          const target = contactsRef.current.find((c) => c.userId === id);
          if (!target) return;
          const nextPinned = !target.pinned;
          await saveContact({
            ...target,
            pinned: nextPinned,
            pinnedAt: nextPinned ? Date.now() : undefined,
            archived: nextPinned ? false : target.archived,
          });
          await reloadContacts();
        } else {
          const target = groupsRef.current.find((g) => g.groupId === id);
          if (!target) return;
          const nextPinned = !target.pinned;
          await saveGroup({
            ...target,
            pinned: nextPinned,
            pinnedAt: nextPinned ? Date.now() : undefined,
            archived: nextPinned ? false : target.archived,
          });
          await reloadGroups();
        }
        backupDirtyRef.current = true;
      } catch (err) {
        showError(err);
      }
    },
    [reloadContacts, reloadGroups, showError]
  );

  const handleToggleMuteThread = useCallback(
    async (kind: 'contact' | 'group', id: string) => {
      try {
        if (kind === 'contact') {
          const target = contactsRef.current.find((c) => c.userId === id);
          if (!target) return;
          await saveContact({ ...target, muted: !target.muted });
          await reloadContacts();
        } else {
          const target = groupsRef.current.find((g) => g.groupId === id);
          if (!target) return;
          await saveGroup({ ...target, muted: !target.muted });
          await reloadGroups();
        }
        backupDirtyRef.current = true;
      } catch (err) {
        showError(err);
      }
    },
    [reloadContacts, reloadGroups, showError]
  );

  const handleToggleArchiveThread = useCallback(
    async (kind: 'contact' | 'group', id: string) => {
      try {
        if (kind === 'contact') {
          const target = contactsRef.current.find((c) => c.userId === id);
          if (!target) return;
          const nextArchived = !target.archived;
          await saveContact({
            ...target,
            archived: nextArchived,
            pinned: nextArchived ? false : target.pinned,
            pinnedAt: nextArchived ? undefined : target.pinnedAt,
          });
          await reloadContacts();
        } else {
          const target = groupsRef.current.find((g) => g.groupId === id);
          if (!target) return;
          const nextArchived = !target.archived;
          await saveGroup({
            ...target,
            archived: nextArchived,
            pinned: nextArchived ? false : target.pinned,
            pinnedAt: nextArchived ? undefined : target.pinnedAt,
          });
          await reloadGroups();
        }
        backupDirtyRef.current = true;
      } catch (err) {
        showError(err);
      }
    },
    [reloadContacts, reloadGroups, showError]
  );

  type ThreadListItem =
    | {
        kind: 'contact';
        id: string;
        contact: ContactRecord;
        sortAt: number;
        unread: number;
        pinned: boolean;
        pinnedAt: number;
        muted: boolean;
        archived: boolean;
      }
    | {
        kind: 'group';
        id: string;
        group: GroupRecord;
        sortAt: number;
        unread: number;
        pinned: boolean;
        pinnedAt: number;
        muted: boolean;
        archived: boolean;
      };

  const { conversationItems, archivedItems } = useMemo<{
    conversationItems: ThreadListItem[];
    archivedItems: ThreadListItem[];
  }>(() => {
    const q = searchTerm.trim().toLowerCase();
    const active: ThreadListItem[] = [];
    const archived: ThreadListItem[] = [];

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
      const item: ThreadListItem = {
        kind: 'contact',
        id: c.userId,
        contact: c,
        sortAt: c.lastMessageAt || c.createdAt,
        unread: c.unreadCount,
        pinned: Boolean(c.pinned),
        pinnedAt: c.pinnedAt || 0,
        muted: Boolean(c.muted),
        archived: Boolean(c.archived),
      };
      if (item.archived && !q) {
        archived.push(item);
      } else {
        active.push(item);
      }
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
      const item: ThreadListItem = {
        kind: 'group',
        id: g.groupId,
        group: g,
        sortAt: g.lastMessageAt || g.createdAt,
        unread: g.unreadCount,
        pinned: Boolean(g.pinned),
        pinnedAt: g.pinnedAt || 0,
        muted: Boolean(g.muted),
        archived: Boolean(g.archived),
      };
      if (item.archived && !q) {
        archived.push(item);
      } else {
        active.push(item);
      }
    }

    active.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned && a.pinnedAt !== b.pinnedAt) {
        return b.pinnedAt - a.pinnedAt;
      }
      return b.sortAt - a.sortAt;
    });
    archived.sort((a, b) => b.sortAt - a.sortAt);

    return { conversationItems: active, archivedItems: archived };
  }, [chatFilter, contacts, groups, searchTerm]);

  const totalUnread = useMemo(
    () =>
      contacts.reduce((sum, c) => sum + (!c.archived && !c.muted ? c.unreadCount : 0), 0) +
      groups.reduce((sum, g) => sum + (!g.archived && !g.muted ? g.unreadCount : 0), 0),
    [contacts, groups]
  );

  const archivedUnread = useMemo(
    () => archivedItems.reduce((sum, item) => sum + item.unread, 0),
    [archivedItems]
  );

  const threadLabelById = useCallback(
    (threadId: string) => {
      if (threadId === SAVED_VAULT_PEER_ID) return 'Saved Vault';
      const g = groups.find((gr) => gr.groupId === threadId);
      if (g) return g.name;
      const c = contacts.find((ct) => ct.userId === threadId);
      if (c) return c.displayName;
      return 'Conversation';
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
      <div className="h-[100dvh] bg-[var(--mv-bg)] text-[var(--mv-text)] flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] flex items-center justify-center animate-pulse">
            <SiloLogo className="w-7 h-7 text-[var(--mv-text)]" />
          </div>
          <p className="text-xs text-[var(--mv-text-muted)]">Opening Silo…</p>
        </div>
      </div>
    );
  }

  // 3. Vault PIN Lock Screen (unwraps local DEK in RAM on valid PIN, or silently wipes on Emergency Wipe PIN)
  if (vaultLockConfig?.enabled && vaultLocked) {
    return (
      <VaultLockScreen
        lockConfig={vaultLockConfig}
        displayName={identity?.displayName || vaultLockConfig.displayNameHint}
        onUnlock={async () => {
          lastActivityRef.current = Date.now();
          await hydrateUnlockedVault();
          setVaultLocked(false);
        }}
        onDuressWipe={() => handleWipeVault({ releaseUsernameOnRelay: false })}
      />
    );
  }

  // 4. First-Run Onboarding & Multi-Device Sign-In
  if (!identity || !localDevice) {
    return (
      <>
        <Onboarding
          onComplete={(id, dev, caps) => {
            setAccountDeletedNotice(null);
            void handleOnboardingComplete(id, dev, caps);
          }}
          onOpenHelp={() => setShowHelpGuide(true)}
          notice={accountDeletedNotice}
          onDismissNotice={() => setAccountDeletedNotice(null)}
        />
        {showHelpGuide && <HelpGuideModal onClose={() => setShowHelpGuide(false)} />}
      </>
    );
  }

  const connectionDot =
    connectionPhase === 'connected'
      ? 'bg-[var(--mv-success)]'
      : connectionPhase === 'connecting' || connectionPhase === 'reconnecting'
        ? 'bg-[var(--mv-accent)] animate-pulse'
        : 'bg-[var(--mv-text-subtle)]';

  const activeTypingLabel = activeThreadId ? typingByThread[activeThreadId] || null : null;

  return (
    <div className="h-[100dvh] w-full bg-[var(--mv-bg)] text-[var(--mv-text)] flex overflow-hidden">
      {/* Desktop Slim Icon Rail */}
      <aside className="hidden lg:flex w-[72px] shrink-0 flex-col items-center justify-between py-5 bg-[var(--mv-surface)] border-r border-[var(--mv-border)]">
        <div className="flex flex-col items-center gap-5">
          <div
            className="relative w-10 h-10 rounded-xl bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center"
            title={formatFullHandle(identity.handle, identity.homeRelayUrl)}
          >
            <Avatar name={identity.displayName} avatarDataUrl={identity.avatarDataUrl} size="sm" />
            <span
              className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[var(--mv-surface)] ${connectionDot}`}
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
              className={`relative w-11 h-11 rounded-xl flex items-center justify-center transition cursor-pointer ${
                navTab === 'chats' && activeThreadId !== SAVED_VAULT_PEER_ID
                  ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)]'
              }`}
              title="Chats"
            >
              <MessageSquare className="w-5 h-5" />
              {totalUnread > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--mv-accent)] text-[var(--mv-accent-text)] text-[10px] font-bold flex items-center justify-center">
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
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition cursor-pointer ${
                activeThreadId === SAVED_VAULT_PEER_ID && navTab === 'chats'
                  ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)]'
              }`}
              title="Saved Vault (Note to Self)"
            >
              <Bookmark className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setNavTab('starred')}
              aria-label="Starred"
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition cursor-pointer ${
                navTab === 'starred'
                  ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)]'
              }`}
              title="Starred Messages"
            >
              <Star className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setNavTab('contacts')}
              aria-label="Contacts"
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition cursor-pointer ${
                navTab === 'contacts'
                  ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)]'
              }`}
              title="Contacts"
            >
              <Users className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setNavTab('settings')}
              aria-label="Settings"
              className={`w-11 h-11 rounded-xl flex items-center justify-center transition cursor-pointer ${
                navTab === 'settings'
                  ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)]'
              }`}
              title="Settings"
            >
              <Settings className="w-5 h-5" />
            </button>
          </nav>
        </div>

        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => setShowHelpGuide(true)}
            aria-label="Help Guide"
            className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-[var(--mv-text-muted)] hover:text-[var(--mv-accent)] flex items-center justify-center transition cursor-pointer"
            title="User Guide & Help"
          >
            <BookOpen className="w-4 h-4" />
          </button>
          {vaultLockConfig?.enabled && (
            <button
              type="button"
              onClick={lockVaultImmediately}
              aria-label="Lock Vault"
              className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-[var(--mv-text-muted)] hover:text-[var(--mv-accent)] flex items-center justify-center transition cursor-pointer"
              title="Lock Vault Now"
            >
              <Lock className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCreateGroup(true)}
            aria-label="New Private Group"
            className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] flex items-center justify-center transition cursor-pointer"
            title="New Private Group"
          >
            <Users className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowAddContact(true)}
            aria-label="Add Contact"
            className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-[var(--mv-accent)] flex items-center justify-center transition cursor-pointer"
            title="Add Contact"
          >
            <UserPlus className="w-5 h-5" />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex min-w-0 relative">
        {/* Left Navigation Column */}
        <section
          className={`${
            activeThreadId && navTab === 'chats' ? 'hidden lg:flex' : 'flex'
          } w-full lg:w-[360px] shrink-0 flex-col bg-[var(--mv-bg)] border-r border-[var(--mv-border)]`}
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
                themePreference={themePreference}
                focusSection={settingsFocusSection}
                onClearFocusSection={() => setSettingsFocusSection(null)}
                onChangeTheme={setThemePreference}
                onUpdateSettings={handleUpdateSettings}
                onUpdateVaultLock={handleUpdateVaultLock}
                onLockNow={lockVaultImmediately}
                onOpenLinkDevice={() => setShowLinkDevice(true)}
                onOpenHelp={() => setShowHelpGuide(true)}
                onUpdateAvatar={handleUpdateAvatar}
                onRefreshRelay={() => refreshRelayCaps()}
                onArchiveImported={handleArchiveImported}
                onCheckAppUpdate={checkForUpdate}
                updateCheckStatus={updateCheckStatus}
                onWipeVault={handleWipeVault}
              />
            </div>
          ) : null}

          <div
            className={`flex-1 flex flex-col min-h-0 ${
              navTab === 'settings' ? 'hidden lg:flex' : 'flex'
            }`}
          >
            {/* Compact Mobile-First Header */}
            <header className="px-4 pt-safe pt-3 pb-3 bg-[var(--mv-surface)]/90 backdrop-blur border-b border-[var(--mv-border)] space-y-2.5 shrink-0">
              <div className="flex items-center justify-between gap-2 min-h-[40px]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="relative lg:hidden">
                    <Avatar
                      name={identity.displayName}
                      avatarDataUrl={identity.avatarDataUrl}
                      size="sm"
                    />
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[var(--mv-surface)] ${connectionDot}`}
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
                      onClick={lockVaultImmediately}
                      aria-label="Lock Vault"
                      className="lg:hidden min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)] hover:text-[var(--mv-accent)] flex items-center justify-center cursor-pointer"
                      title="Lock Vault"
                    >
                      <Lock className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowCreateGroup(true)}
                    aria-label="New Private Group"
                    className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-surface-2)] text-[var(--mv-text)] flex items-center justify-center transition cursor-pointer"
                    title="New Private Group"
                  >
                    <Users className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddContact(true)}
                    aria-label="Add Contact"
                    className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] flex items-center justify-center transition active:scale-95 cursor-pointer"
                    title="Add Contact or Share QR"
                  >
                    <Plus className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {(navTab === 'chats' || navTab === 'contacts') && (
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="w-4 h-4 text-[var(--mv-text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder={
                        navTab === 'chats'
                          ? 'Search chats, groups & messages…'
                          : 'Search contacts…'
                      }
                      className="w-full min-h-[42px] rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] pl-9 pr-9 py-2 text-sm text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)] focus:outline-none focus:border-[var(--mv-accent)]"
                    />
                    {searchTerm && (
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        aria-label="Clear search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  {navTab === 'chats' && (
                    <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[var(--mv-surface-2)]">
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
                          className={`min-h-[34px] rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                            chatFilter === key
                              ? 'bg-[var(--mv-surface)] text-[var(--mv-text)] shadow-sm'
                              : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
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

            {/* Calm Backup Folder Resume / Overdue Strip */}
            {backupBanner && !backupBannerDismissed && navTab === 'chats' && (
              <div className="px-4 py-2.5 bg-[var(--mv-accent-soft)] border-b border-[var(--mv-border)] flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <FolderSync className="w-4 h-4 text-[var(--mv-accent)] shrink-0" />
                  <span className="truncate text-[var(--mv-text)] font-medium">
                    {backupBanner.kind === 'needs-permission'
                      ? `Resume auto-backups to "${backupBanner.folderName || 'folder'}"`
                      : 'Encrypted backup is due'}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleBannerAction()}
                    className="min-h-[34px] px-2.5 rounded-lg bg-[var(--mv-accent)] text-[var(--mv-accent-text)] font-semibold text-[11px] cursor-pointer whitespace-nowrap"
                  >
                    {backupBanner.kind === 'needs-permission' ? 'Allow' : 'Save Now'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBackupBannerDismissed(true)}
                    aria-label="Dismiss reminder"
                    className="p-1.5 text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Scrollable List Area */}
            <div className="flex-1 overflow-y-auto pb-20 lg:pb-4">
              {/* CHATS TAB */}
              {navTab === 'chats' && chatFilter !== 'starred' && (
                <div>
                  {/* Saved Vault (Note to Self) */}
                  {chatFilter === 'all' &&
                    (!searchTerm.trim() ||
                      'saved vault note to self'.includes(searchTerm.trim().toLowerCase())) && (
                      <button
                        type="button"
                        onClick={() => setActiveThreadId(SAVED_VAULT_PEER_ID)}
                        className={`w-full px-4 py-3.5 min-h-[64px] flex items-center gap-3 text-left border-b border-[var(--mv-border)]/70 transition cursor-pointer ${
                          activeThreadId === SAVED_VAULT_PEER_ID
                            ? 'bg-[var(--mv-surface-2)]'
                            : 'hover:bg-[var(--mv-surface)]'
                        }`}
                      >
                        <div className="w-11 h-11 rounded-full bg-[var(--mv-accent-soft)] border border-[var(--mv-accent)]/30 flex items-center justify-center shrink-0">
                          <Bookmark className="w-4 h-4 text-[var(--mv-accent)]" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-[var(--mv-text)] truncate">
                              Saved Vault
                            </span>
                            <span className="text-[11px] text-[var(--mv-text-subtle)] font-mono tabular-nums shrink-0">
                              {formatShortTime(savedVaultMeta.lastAt)}
                            </span>
                          </div>
                          <p className="text-xs text-[var(--mv-text-muted)] truncate mt-0.5">
                            {drafts[SAVED_VAULT_PEER_ID] ? (
                              <span className="text-[var(--mv-accent)]">
                                Draft: {drafts[SAVED_VAULT_PEER_ID]}
                              </span>
                            ) : (
                              savedVaultMeta.preview || 'Private notes, checklists & files to self'
                            )}
                          </p>
                        </div>
                      </button>
                    )}

                  {/* Global Local Full-Text Message Search Hits */}
                  {searchTerm.trim().length >= 2 && globalMessageHits.length > 0 && (
                    <div className="border-b border-[var(--mv-border)]">
                      <div className="px-4 py-2 text-xs font-semibold text-[var(--mv-text-muted)] bg-[var(--mv-surface-2)]/70">
                        Messages ({globalMessageHits.length})
                      </div>
                      <div className="divide-y divide-[var(--mv-border)]/60">
                        {globalMessageHits.map((hit) => (
                          <button
                            key={hit.id}
                            type="button"
                            onClick={() => openThreadAndJump(hit.peerUserId, hit.id)}
                            className="w-full px-4 py-3 text-left hover:bg-[var(--mv-surface)] transition cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-[var(--mv-accent)] truncate">
                                {threadLabelById(hit.peerUserId)}
                              </span>
                              <span className="text-[11px] text-[var(--mv-text-subtle)] font-mono tabular-nums shrink-0">
                                {formatShortTime(hit.timestamp)}
                              </span>
                            </div>
                            <p className="text-xs text-[var(--mv-text-secondary)] truncate mt-0.5">
                              {hit.text || hit.poll?.question || hit.media?.fileName}
                            </p>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Conversations (1:1 Contacts + Private Groups) */}
                  {conversationItems.length === 0 && archivedItems.length === 0 ? (
                    <div className="p-8 text-center space-y-3">
                      <p className="text-sm text-[var(--mv-text-muted)]">
                        {searchTerm
                          ? 'No matching conversations found.'
                          : chatFilter === 'groups'
                            ? 'No private groups yet.'
                            : chatFilter === 'unread'
                              ? 'All caught up — zero unread messages.'
                              : 'Add a friend or start a private group to begin chatting.'}
                      </p>
                      {!searchTerm && chatFilter === 'groups' ? (
                        <button
                          type="button"
                          onClick={() => setShowCreateGroup(true)}
                          className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] font-semibold text-xs px-4 py-2.5 cursor-pointer"
                        >
                          <Users className="w-4 h-4" />
                          <span>New Private Group</span>
                        </button>
                      ) : !searchTerm && chatFilter === 'all' ? (
                        <button
                          type="button"
                          onClick={() => setShowAddContact(true)}
                          className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] font-semibold text-xs px-4 py-2.5 cursor-pointer"
                        >
                          <UserPlus className="w-4 h-4" />
                          <span>Add Contact or Share QR</span>
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div>
                      {conversationItems.length > 0 && (
                        <div className="divide-y divide-[var(--mv-border)]/60">
                          {conversationItems.map((item) => {
                            const isSelected = activeThreadId === item.id;
                            const typing = typingByThread[item.id];
                            const draftText = drafts[item.id];

                            if (item.kind === 'group') {
                              const g = item.group;
                              return (
                                <SwipeableChatRow
                                  key={g.groupId}
                                  pinned={item.pinned}
                                  muted={item.muted}
                                  archived={item.archived}
                                  onTogglePin={() => void handleTogglePinThread('group', g.groupId)}
                                  onToggleMute={() => void handleToggleMuteThread('group', g.groupId)}
                                  onToggleArchive={() =>
                                    void handleToggleArchiveThread('group', g.groupId)
                                  }
                                >
                                  <button
                                    type="button"
                                    onClick={() => setActiveThreadId(g.groupId)}
                                    className={`w-full px-4 py-3.5 min-h-[68px] flex items-center gap-3 text-left transition cursor-pointer ${
                                      isSelected
                                        ? 'bg-[var(--mv-surface-2)]'
                                        : 'hover:bg-[var(--mv-surface)]'
                                    }`}
                                  >
                                    <div className="w-11 h-11 rounded-full bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center shrink-0">
                                      <Users className="w-4 h-4 text-[var(--mv-accent)]" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <span className="text-sm font-semibold text-[var(--mv-text)] truncate">
                                            {g.name}
                                          </span>
                                          {g.defaultBurnAfterSec ? (
                                            <Flame className="w-3.5 h-3.5 text-[var(--mv-danger)] shrink-0" />
                                          ) : null}
                                        </div>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                          {item.muted && (
                                            <BellOff
                                              className="w-3.5 h-3.5 text-[var(--mv-text-subtle)]"
                                              aria-label="Muted"
                                            />
                                          )}
                                          {item.pinned && (
                                            <Pin
                                              className="w-3.5 h-3.5 text-[var(--mv-accent)]"
                                              aria-label="Pinned"
                                            />
                                          )}
                                          <span className="text-[11px] text-[var(--mv-text-subtle)] font-mono tabular-nums">
                                            {formatShortTime(g.lastMessageAt)}
                                          </span>
                                        </div>
                                      </div>
                                      <div className="flex items-center justify-between gap-2 mt-0.5">
                                        <p className="text-xs text-[var(--mv-text-muted)] truncate">
                                          {typing ? (
                                            <span className="text-[var(--mv-accent)]">
                                              {typing} typing…
                                            </span>
                                          ) : draftText ? (
                                            <span className="text-[var(--mv-accent)]">
                                              Draft: {draftText}
                                            </span>
                                          ) : (
                                            g.lastMessagePreview || `${g.members.length} members`
                                          )}
                                        </p>
                                        {g.unreadCount > 0 && (
                                          <span
                                            className={`min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                                              item.muted
                                                ? 'bg-[var(--mv-surface-3)] text-[var(--mv-text-muted)]'
                                                : 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                                            }`}
                                          >
                                            {g.unreadCount}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </button>
                                </SwipeableChatRow>
                              );
                            }

                            const c = item.contact;
                            return (
                              <SwipeableChatRow
                                key={c.userId}
                                pinned={item.pinned}
                                muted={item.muted}
                                archived={item.archived}
                                onTogglePin={() => void handleTogglePinThread('contact', c.userId)}
                                onToggleMute={() => void handleToggleMuteThread('contact', c.userId)}
                                onToggleArchive={() =>
                                  void handleToggleArchiveThread('contact', c.userId)
                                }
                              >
                                <button
                                  type="button"
                                  onClick={() => setActiveThreadId(c.userId)}
                                  className={`w-full px-4 py-3.5 min-h-[68px] flex items-center gap-3 text-left transition cursor-pointer ${
                                    isSelected
                                      ? 'bg-[var(--mv-surface-2)]'
                                      : 'hover:bg-[var(--mv-surface)]'
                                  }`}
                                >
                                  <Avatar name={c.displayName} avatarDataUrl={c.avatarDataUrl} size="md" />
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="text-sm font-semibold text-[var(--mv-text)] truncate">
                                          {c.displayName}
                                        </span>
                                        {c.verified && (
                                          <ShieldCheck className="w-3.5 h-3.5 text-[var(--mv-success)] shrink-0" />
                                        )}
                                        {c.defaultBurnAfterSec ? (
                                          <span
                                            title={`Disappearing: ${formatBurnDurationLabel(c.defaultBurnAfterSec)}`}
                                            className="inline-flex shrink-0"
                                          >
                                            <Flame className="w-3.5 h-3.5 text-[var(--mv-danger)]" />
                                          </span>
                                        ) : null}
                                      </div>
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        {item.muted && (
                                          <BellOff
                                            className="w-3.5 h-3.5 text-[var(--mv-text-subtle)]"
                                            aria-label="Muted"
                                          />
                                        )}
                                        {item.pinned && (
                                          <Pin
                                            className="w-3.5 h-3.5 text-[var(--mv-accent)]"
                                            aria-label="Pinned"
                                          />
                                        )}
                                        <span className="text-[11px] text-[var(--mv-text-subtle)] font-mono tabular-nums">
                                          {formatShortTime(c.lastMessageAt)}
                                        </span>
                                      </div>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 mt-0.5">
                                      <p className="text-xs text-[var(--mv-text-muted)] truncate">
                                        {typing ? (
                                          <span className="text-[var(--mv-accent)]">Typing…</span>
                                        ) : draftText ? (
                                          <span className="text-[var(--mv-accent)]">
                                            Draft: {draftText}
                                          </span>
                                        ) : (
                                          c.lastMessagePreview || `@${c.handle}`
                                        )}
                                      </p>
                                      {c.unreadCount > 0 && (
                                        <span
                                          className={`min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                                            item.muted
                                              ? 'bg-[var(--mv-surface-3)] text-[var(--mv-text-muted)]'
                                              : 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                                          }`}
                                        >
                                          {c.unreadCount}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </button>
                              </SwipeableChatRow>
                            );
                          })}
                        </div>
                      )}

                      {/* Collapsible Archived Threads Section */}
                      {archivedItems.length > 0 && (
                        <div className="border-t border-[var(--mv-border)]">
                          <button
                            type="button"
                            onClick={() => setShowArchivedChats((v) => !v)}
                            className="w-full px-4 py-3 min-h-[48px] flex items-center justify-between gap-2 text-left hover:bg-[var(--mv-surface)] transition cursor-pointer"
                          >
                            <div className="flex items-center gap-2.5">
                              <Archive className="w-4 h-4 text-[var(--mv-text-muted)]" />
                              <span className="text-xs font-semibold text-[var(--mv-text-secondary)]">
                                Archived ({archivedItems.length})
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              {archivedUnread > 0 && (
                                <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[var(--mv-surface-3)] text-[var(--mv-text-muted)] text-[11px] font-bold flex items-center justify-center">
                                  {archivedUnread}
                                </span>
                              )}
                              {showArchivedChats ? (
                                <ChevronDown className="w-4 h-4 text-[var(--mv-text-subtle)]" />
                              ) : (
                                <ChevronRight className="w-4 h-4 text-[var(--mv-text-subtle)]" />
                              )}
                            </div>
                          </button>

                          {showArchivedChats && (
                            <div className="divide-y divide-[var(--mv-border)]/60 bg-[var(--mv-surface)]/40">
                              {archivedItems.map((item) => {
                                const isSelected = activeThreadId === item.id;
                                if (item.kind === 'group') {
                                  const g = item.group;
                                  return (
                                    <SwipeableChatRow
                                      key={g.groupId}
                                      pinned={item.pinned}
                                      muted={item.muted}
                                      archived
                                      onTogglePin={() =>
                                        void handleTogglePinThread('group', g.groupId)
                                      }
                                      onToggleMute={() =>
                                        void handleToggleMuteThread('group', g.groupId)
                                      }
                                      onToggleArchive={() =>
                                        void handleToggleArchiveThread('group', g.groupId)
                                      }
                                    >
                                      <button
                                        type="button"
                                        onClick={() => setActiveThreadId(g.groupId)}
                                        className={`w-full px-4 py-3 min-h-[64px] flex items-center gap-3 text-left transition cursor-pointer ${
                                          isSelected
                                            ? 'bg-[var(--mv-surface-2)]'
                                            : 'hover:bg-[var(--mv-surface)]'
                                        }`}
                                      >
                                        <div className="w-10 h-10 rounded-full bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center shrink-0">
                                          <Users className="w-4 h-4 text-[var(--mv-text-muted)]" />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="text-sm font-semibold text-[var(--mv-text)] truncate">
                                              {g.name}
                                            </span>
                                            <span className="text-[11px] text-[var(--mv-text-subtle)] font-mono tabular-nums shrink-0">
                                              {formatShortTime(g.lastMessageAt)}
                                            </span>
                                          </div>
                                          <p className="text-xs text-[var(--mv-text-muted)] truncate mt-0.5">
                                            {g.lastMessagePreview || `${g.members.length} members`}
                                          </p>
                                        </div>
                                      </button>
                                    </SwipeableChatRow>
                                  );
                                }

                                const c = item.contact;
                                return (
                                  <SwipeableChatRow
                                    key={c.userId}
                                    pinned={item.pinned}
                                    muted={item.muted}
                                    archived
                                    onTogglePin={() =>
                                      void handleTogglePinThread('contact', c.userId)
                                    }
                                    onToggleMute={() =>
                                      void handleToggleMuteThread('contact', c.userId)
                                    }
                                    onToggleArchive={() =>
                                      void handleToggleArchiveThread('contact', c.userId)
                                    }
                                  >
                                    <button
                                      type="button"
                                      onClick={() => setActiveThreadId(c.userId)}
                                      className={`w-full px-4 py-3 min-h-[64px] flex items-center gap-3 text-left transition cursor-pointer ${
                                        isSelected
                                          ? 'bg-[var(--mv-surface-2)]'
                                          : 'hover:bg-[var(--mv-surface)]'
                                      }`}
                                    >
                                      <Avatar
                                        name={c.displayName}
                                        avatarDataUrl={c.avatarDataUrl}
                                        size="sm"
                                      />
                                      <div className="flex-1 min-w-0">
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="text-sm font-semibold text-[var(--mv-text)] truncate">
                                            {c.displayName}
                                          </span>
                                          <span className="text-[11px] text-[var(--mv-text-subtle)] font-mono tabular-nums shrink-0">
                                            {formatShortTime(c.lastMessageAt)}
                                          </span>
                                        </div>
                                        <p className="text-xs text-[var(--mv-text-muted)] truncate mt-0.5">
                                          {c.lastMessagePreview || `@${c.handle}`}
                                        </p>
                                      </div>
                                    </button>
                                  </SwipeableChatRow>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* STARRED MESSAGES */}
              {(navTab === 'starred' || (navTab === 'chats' && chatFilter === 'starred')) && (
                <div>
                  {starredMessages.length === 0 ? (
                    <div className="p-8 text-center space-y-2">
                      <Star className="w-7 h-7 text-[var(--mv-text-subtle)] mx-auto" />
                      <p className="text-sm text-[var(--mv-text-muted)]">
                        No starred messages yet. Tap the menu on any message to star it for quick access.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--mv-border)]/70">
                      {starredMessages.map((msg) => (
                        <button
                          key={msg.id}
                          type="button"
                          onClick={() => openThreadAndJump(msg.peerUserId, msg.id)}
                          className="w-full px-4 py-3.5 text-left hover:bg-[var(--mv-surface)] transition space-y-1 cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--mv-accent)] truncate flex items-center gap-1.5">
                              <Star className="w-3 h-3 fill-[var(--mv-accent)] shrink-0" />
                              {threadLabelById(msg.peerUserId)}
                            </span>
                            <span className="text-[11px] text-[var(--mv-text-subtle)] font-mono tabular-nums shrink-0">
                              {formatShortTime(msg.timestamp)}
                            </span>
                          </div>
                          <p className="text-xs text-[var(--mv-text-secondary)] line-clamp-2">
                            {msg.text ||
                              (msg.poll ? `Poll: ${msg.poll.question}` : msg.media?.fileName) ||
                              'Private message'}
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
                      <p className="text-sm text-[var(--mv-text-muted)]">No contacts added yet.</p>
                      <button
                        type="button"
                        onClick={() => setShowAddContact(true)}
                        className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] font-semibold text-xs px-4 py-2.5 cursor-pointer"
                      >
                        <UserPlus className="w-4 h-4" />
                        <span>Add Contact</span>
                      </button>
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--mv-border)]/60">
                      {contacts
                        .filter((c) => {
                          const q = searchTerm.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            c.displayName.toLowerCase().includes(q) ||
                            c.handle.toLowerCase().includes(q) ||
                            c.fullHandle.toLowerCase().includes(q)
                          );
                        })
                        .map((c) => (
                          <div
                            key={c.userId}
                            className="px-4 py-3.5 min-h-[68px] flex items-center justify-between gap-3"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setNavTab('chats');
                                setActiveThreadId(c.userId);
                              }}
                              className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <Avatar
                                name={c.displayName}
                                avatarDataUrl={c.avatarDataUrl}
                                size="md"
                              />
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-[var(--mv-text)] truncate flex items-center gap-1.5">
                                  {c.displayName}
                                  {c.verified && (
                                    <ShieldCheck className="w-3.5 h-3.5 text-[var(--mv-success)] shrink-0" />
                                  )}
                                </p>
                                <p className="text-xs text-[var(--mv-text-muted)] font-mono truncate">
                                  @{c.handle}
                                </p>
                              </div>
                            </button>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => setSafetyContact(c)}
                                aria-label="Security Code"
                                className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text-muted)] hover:text-[var(--mv-success)] flex items-center justify-center cursor-pointer"
                                title="Verify Security Code"
                              >
                                <ShieldCheck className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setNavTab('chats');
                                  setActiveThreadId(c.userId);
                                }}
                                aria-label="Message"
                                className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-accent)] flex items-center justify-center cursor-pointer"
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
        </section>

        {/* Right Workspace Pane */}
        <main
          className={`${
            activeThreadId && navTab === 'chats' ? 'flex' : 'hidden lg:flex'
          } flex-1 flex-col min-w-0 bg-[var(--mv-bg)]`}
        >
          {navTab === 'settings' ? (
            <SettingsView
              identity={identity}
              localDevice={localDevice}
              contacts={contacts}
              relayCaps={relayCaps}
              settings={settings}
              vaultLockConfig={vaultLockConfig}
              themePreference={themePreference}
              focusSection={settingsFocusSection}
              onClearFocusSection={() => setSettingsFocusSection(null)}
              onChangeTheme={setThemePreference}
              onUpdateSettings={handleUpdateSettings}
              onUpdateVaultLock={handleUpdateVaultLock}
              onLockNow={lockVaultImmediately}
              onOpenLinkDevice={() => setShowLinkDevice(true)}
              onOpenHelp={() => setShowHelpGuide(true)}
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
              chatWallpaper={settings.chatWallpaper}
              customWallpaperDataUrl={settings.customWallpaperDataUrl}
              textSize={settings.textSize}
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
                <div className="w-14 h-14 mx-auto rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-border)] flex items-center justify-center shadow-sm">
                  <SiloLogo className="w-8 h-8 text-[var(--mv-text)]" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-base font-bold text-[var(--mv-text)]">Silo</h2>
                  <p className="text-xs text-[var(--mv-text-muted)] leading-relaxed">
                    Pick a conversation, jot private notes in your Saved Vault, or start a private group chat. Everything stays encrypted on your device.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveThreadId(SAVED_VAULT_PEER_ID)}
                    className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)] hover:bg-[var(--mv-surface-2)] text-xs font-semibold px-3.5 cursor-pointer"
                  >
                    <Bookmark className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                    <span>Saved Vault</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateGroup(true)}
                    className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] text-xs font-semibold px-3.5 cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>New Group</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowHelpGuide(true)}
                    className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] text-xs font-medium px-3.5 cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>User Guide</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation (3 thumb-zone tabs; hidden inside an active chat) */}
      {!(activeThreadId && navTab === 'chats') && (
        <nav className="lg:hidden fixed bottom-0 inset-x-0 h-16 bg-[var(--mv-surface)]/95 backdrop-blur-md border-t border-[var(--mv-border)] grid grid-cols-3 z-30 pb-safe">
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
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] cursor-pointer ${
                  active ? 'text-[var(--mv-accent)]' : 'text-[var(--mv-text-muted)]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-medium">{label}</span>
                {tab === 'chats' && totalUnread > 0 && (
                  <span className="absolute top-2 right-1/3 min-w-[16px] h-4 px-1 rounded-full bg-[var(--mv-accent)] text-[var(--mv-accent-text)] text-[10px] font-bold flex items-center justify-center">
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
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-md rounded-2xl bg-[var(--mv-surface)] border border-[var(--mv-accent)]/60 px-4 py-3 shadow-xl flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--mv-text)]">Update ready</p>
            <p className="text-[11px] text-[var(--mv-text-muted)]">
              Reload to get the latest version of Silo.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={dismissUpdate}
              className="text-xs text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] px-2 py-1.5 cursor-pointer"
            >
              Later
            </button>
            <button
              type="button"
              onClick={() => void applyUpdate()}
              disabled={updating}
              className="rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] font-semibold text-xs px-3 py-1.5 disabled:opacity-60 cursor-pointer"
            >
              {updating ? 'Updating…' : 'Update'}
            </button>
          </div>
        </div>
      )}

      {/* Toast Error */}
      {toastError && (
        <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-md rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-danger)]/50 px-4 py-2.5 text-xs text-[var(--mv-text)] shadow-xl">
          {toastError}
        </div>
      )}

      {/* Modals & Drawers */}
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

      {showCreateGroup && (
        <GroupModal
          contacts={contacts}
          onCreateGroup={handleCreateGroup}
          onClose={() => setShowCreateGroup(false)}
        />
      )}

      {showLinkDevice && (
        <LinkDeviceModal
          identity={identity}
          contacts={contacts}
          onClose={() => setShowLinkDevice(false)}
        />
      )}

      {showHelpGuide && (
        <HelpGuideModal
          onClose={() => setShowHelpGuide(false)}
          onQuickAction={handleHelpQuickAction}
        />
      )}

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

      {safetyContact && (
        <SafetyNumberModal
          contact={safetyContact}
          onClose={() => setSafetyContact(null)}
          onToggleVerified={handleToggleVerified}
        />
      )}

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
