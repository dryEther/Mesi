import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveFileTransfer,
  AnyContactInvitePayload,
  CallState,
  DecryptedMessage,
  DeviceRecord,
  LocalDeviceSecrets,
  UserIdentitySecrets,
  UserRecord,
} from './types/protocol';
import {
  DEFAULT_RELAY_URL,
  HAS_CONFIGURED_DEFAULT_RELAY,
  PLACEHOLDER_RELAY_URL,
  getAllDevices,
  getAllMessages,
  getAllUsers,
  getSetting,
  hasInitializedVault,
  isPassphraseProtected,
  loadLocalVaultIdentity,
  setSetting,
  wipeLocalDatabase,
} from './storage/db';
import { MeshPeerManager } from './network/peerManager';
import { normalizeRelayUrl, type RelayConnectionState } from './network/signaling';
import { hasDevBypass, isStandalonePWA, usePWAInstall } from './hooks/usePWAInstall';
import { usePWAUpdate } from './hooks/usePWAUpdate';
import {
  capturePendingInviteFromUrl,
  clearPendingInviteStorage,
} from './utils/inviteLink';
import { LandingPage } from './components/LandingPage';
import { Onboarding } from './components/Onboarding';
import { ChatSidebar } from './components/ChatSidebar';
import { ChatWindow } from './components/ChatWindow';
import { CallOverlay } from './components/CallOverlay';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';

export default function App() {
  const { isInstalled, isOnline } = usePWAInstall();
  const pwaUpdate = usePWAUpdate();
  const [devUnlocked, setDevUnlocked] = useState<boolean>(() => hasDevBypass());

  const [booting, setBooting] = useState(true);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [identity, setIdentity] = useState<UserIdentitySecrets | null>(null);
  const [localDevice, setLocalDevice] = useState<LocalDeviceSecrets | null>(null);

  const [users, setUsers] = useState<UserRecord[]>([]);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [messages, setMessages] = useState<DecryptedMessage[]>([]);
  const [connectedDeviceIds, setConnectedDeviceIds] = useState<string[]>([]);
  const [relayState, setRelayState] = useState<RelayConnectionState>('disconnected');
  const [relayUrl, setRelayUrl] = useState<string>(DEFAULT_RELAY_URL);
  const [strictPqCalls, setStrictPqCalls] = useState<boolean>(false);
  const [autoApplyUpdates, setAutoApplyUpdates] = useState<boolean>(false);

  const [activeChatUserId, setActiveChatUserId] = useState<string | null>(null);
  const [activeTransfers, setActiveTransfers] = useState<ActiveFileTransfer[]>([]);
  const [callState, setCallState] = useState<CallState>({ phase: 'idle' });
  const [localMediaStream, setLocalMediaStream] = useState<MediaStream | null>(null);
  const [remoteMediaStream, setRemoteMediaStream] = useState<MediaStream | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('contact');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [pendingInvite, setPendingInvite] = useState<AnyContactInvitePayload | null>(() =>
    capturePendingInviteFromUrl()
  );
  const [acceptingInvite, setAcceptingInvite] = useState(false);
  const [peerManagerReady, setPeerManagerReady] = useState(false);

  const peerManagerRef = useRef<MeshPeerManager | null>(null);
  const activeChatRef = useRef<string | null>(null);
  const sentReadReceiptsRef = useRef<Set<string>>(new Set());
  activeChatRef.current = activeChatUserId;

  const isClientUnlocked = isInstalled || isStandalonePWA() || devUnlocked;

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 4000);
  }, []);

  const refreshLocalStore = useCallback(async () => {
    const [allUsers, allDevices, allMessages] = await Promise.all([
      getAllUsers(),
      getAllDevices(),
      getAllMessages(),
    ]);
    setUsers(allUsers);
    setDevices(allDevices);
    setMessages(allMessages);
    if (peerManagerRef.current) {
      setConnectedDeviceIds(peerManagerRef.current.getConnectedDeviceIds());
    }
  }, []);

  // Boot local encrypted IndexedDB vault when unlocked
  useEffect(() => {
    if (!isClientUnlocked) {
      setBooting(false);
      return;
    }

    let cancelled = false;
    setBooting(true);

    void (async () => {
      try {
        const initialized = await hasInitializedVault();
        if (!initialized) {
          if (!cancelled) {
            setNeedsPassphrase(false);
            setBooting(false);
          }
          return;
        }

        const passphraseRequired = await isPassphraseProtected();
        if (passphraseRequired) {
          if (!cancelled) {
            setNeedsPassphrase(true);
            setBooting(false);
          }
          return;
        }

        const loaded = await loadLocalVaultIdentity();
        if (!cancelled && loaded) {
          setIdentity(loaded.identity);
          setLocalDevice(loaded.localDevice);
        }
      } catch (err) {
        if (err instanceof Error && err.message === 'PASSPHRASE_REQUIRED') {
          if (!cancelled) setNeedsPassphrase(true);
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isClientUnlocked]);

  // Boot MeshPeerManager once identity & localDevice are decrypted
  useEffect(() => {
    if (!identity || !localDevice) return;

    let cancelled = false;

    void (async () => {
      const [savedRelay, savedStrictPq, savedAutoUpdate] = await Promise.all([
        getSetting<string>('signalingUrl', DEFAULT_RELAY_URL),
        getSetting<boolean>('strictPqCalls', false),
        getSetting<boolean>('autoApplyUpdates', false),
      ]);
      if (cancelled) return;

      let effectiveRelay = savedRelay;
      if (
        HAS_CONFIGURED_DEFAULT_RELAY &&
        (!savedRelay || savedRelay === PLACEHOLDER_RELAY_URL)
      ) {
        effectiveRelay = DEFAULT_RELAY_URL;
        await setSetting('signalingUrl', DEFAULT_RELAY_URL);
      }

      const normalizedRelay = normalizeRelayUrl(effectiveRelay);
      setRelayUrl(normalizedRelay);
      setStrictPqCalls(savedStrictPq);
      setAutoApplyUpdates(savedAutoUpdate);
      await refreshLocalStore();

      const manager = new MeshPeerManager(identity, localDevice, normalizedRelay, {
        onRelayState: (state) => setRelayState(state),
        onRosterUpdated: () => {
          void refreshLocalStore();
        },
        onMessage: (msg) => {
          setMessages((prev) => {
            const exists = prev.some((m) => m.msgId === msg.msgId);
            if (exists) {
              return prev.map((m) => (m.msgId === msg.msgId ? msg : m));
            }
            return [...prev, msg];
          });

          // If user is currently viewing this chat, immediately sync read receipt to own devices & sender
          if (
            activeChatRef.current === msg.chatUserId &&
            msg.senderUserId !== identity.userId
          ) {
            void manager.sendReadReceipts(msg.chatUserId, [msg.msgId]);
          }
        },
        onReceipt: (msgId, status, byDevice) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.msgId === msgId
                ? {
                    ...m,
                    status,
                    content: { ...m.content, readByDevice: byDevice, readAt: Date.now() },
                  }
                : m
            )
          );
        },
        onFileTransferProgress: (transfer) => {
          setActiveTransfers((prev) => {
            const idx = prev.findIndex((t) => t.fileId === transfer.fileId);
            if (idx === -1) return [...prev, transfer];
            const copy = [...prev];
            copy[idx] = transfer;
            return copy;
          });
        },
        onCallStateChange: (nextCallState) => {
          setCallState(nextCallState);
        },
        onMediaStreamsChange: (localS, remoteS) => {
          setLocalMediaStream(localS);
          setRemoteMediaStream(remoteS);
        },
        onDeviceLinked: (label) => {
          showToast(`Linked new device "${label}" and synced your contact roster.`);
        },
      });

      peerManagerRef.current = manager;
      await manager.start();
      if (!cancelled) {
        setPeerManagerReady(true);
        setConnectedDeviceIds(manager.getConnectedDeviceIds());
      }
    })();

    return () => {
      cancelled = true;
      setPeerManagerReady(false);
      peerManagerRef.current?.destroy();
      peerManagerRef.current = null;
    };
  }, [identity, localDevice, refreshLocalStore, showToast]);

  // Dismiss any pending invite link that belongs to our own identity
  useEffect(() => {
    if (!pendingInvite || !identity) return;
    const inviteUserId = pendingInvite.v === 2 ? pendingInvite.u : pendingInvite.userId;
    if (inviteUserId === identity.userId) {
      clearPendingInviteStorage();
      setPendingInvite(null);
    }
  }, [pendingInvite, identity]);

  // Sync read receipts across own devices & contacts whenever user opens a chat
  useEffect(() => {
    if (!activeChatUserId || !identity || !peerManagerRef.current) return;
    const unreadIds = messages
      .filter(
        (m) =>
          m.chatUserId === activeChatUserId &&
          m.senderUserId !== identity.userId &&
          m.status !== 'read' &&
          !sentReadReceiptsRef.current.has(m.msgId)
      )
      .map((m) => m.msgId);

    if (unreadIds.length > 0) {
      for (const id of unreadIds) sentReadReceiptsRef.current.add(id);
      void peerManagerRef.current.sendReadReceipts(activeChatUserId, unreadIds).then(() => {
        setMessages((prev) =>
          prev.map((m) =>
            unreadIds.includes(m.msgId) ? { ...m, status: 'read' } : m
          )
        );
      });
    }
  }, [activeChatUserId, identity, messages]);

  const handleDevBypass = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('dev', '1');
    window.history.replaceState({}, '', url.toString());
    setDevUnlocked(true);
  };

  const activeContact = useMemo(
    () => users.find((u) => u.userId === activeChatUserId) ?? null,
    [users, activeChatUserId]
  );

  const activeContactDevices = useMemo(
    () =>
      activeChatUserId
        ? devices.filter((d) => d.userId === activeChatUserId)
        : [],
    [devices, activeChatUserId]
  );

  const ownDevices = useMemo(
    () => (identity ? devices.filter((d) => d.userId === identity.userId) : []),
    [devices, identity]
  );

  const activeMessages = useMemo(
    () =>
      activeChatUserId
        ? messages.filter((m) => m.chatUserId === activeChatUserId)
        : [],
    [messages, activeChatUserId]
  );

  // If Auto-Update When Idle is enabled, apply waiting update safely once no call or file transfer is active
  const hasActiveFileTransfer = useMemo(
    () => activeTransfers.some((t) => t.status === 'transferring'),
    [activeTransfers]
  );

  useEffect(() => {
    if (
      autoApplyUpdates &&
      pwaUpdate.updateAvailable &&
      !pwaUpdate.updating &&
      callState.phase === 'idle' &&
      !hasActiveFileTransfer
    ) {
      void pwaUpdate.applyUpdate();
    }
  }, [autoApplyUpdates, pwaUpdate, callState.phase, hasActiveFileTransfer]);

  const updateBanner = pwaUpdate.showBanner ? (
    <div className="fixed bottom-4 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-2xl border border-[#2C3749] bg-[#11151B]/95 p-4 shadow-2xl backdrop-blur-md">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#F2F4F7]">New MeshVault update ready</p>
          <p className="mt-0.5 text-xs text-[#94A0B2]">
            One-click reload — your encrypted contacts, keys, and chats stay intact.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={pwaUpdate.dismissPrompt}
            className="rounded-lg px-3 py-2 text-xs font-medium text-[#94A0B2] hover:text-[#F2F4F7] min-h-[38px]"
          >
            Later
          </button>
          <button
            type="button"
            onClick={() => void pwaUpdate.applyUpdate()}
            disabled={pwaUpdate.updating}
            className="rounded-lg bg-[#E2A43B] px-3.5 py-2 text-xs font-semibold text-[#090B0E] hover:bg-[#ECA83E] disabled:opacity-50 transition-colors min-h-[38px] whitespace-nowrap"
          >
            {pwaUpdate.updating ? 'Updating...' : 'Update Now'}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  // 1. Strict PWA Install Gate
  if (!isClientUnlocked) {
    return (
      <>
        <LandingPage onDevBypass={handleDevBypass} />
        {updateBanner}
      </>
    );
  }

  // 2. Loading IndexedDB State
  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090B0E] text-sm text-[#94A0B2]">
        Unlocking encrypted local vault...
      </div>
    );
  }

  // 3. First Launch Onboarding or Passphrase Unlock
  if (!identity || !localDevice) {
    return (
      <Onboarding
        requiresPassphraseUnlock={needsPassphrase}
        onComplete={(id, dev) => {
          setNeedsPassphrase(false);
          setIdentity(id);
          setLocalDevice(dev);
        }}
      />
    );
  }

  // 4. Standalone Post-Quantum Chat Client
  return (
    <div className="flex h-dvh w-screen overflow-hidden bg-[#090B0E] text-[#F2F4F7]">
      {/* Sidebar: visible full-width on mobile when no chat active; fixed column on md+ */}
      <div
        className={`${
          activeChatUserId ? 'hidden md:flex' : 'flex w-full md:w-auto'
        } h-full shrink-0`}
      >
        <ChatSidebar
          identity={identity}
          localDevice={localDevice}
          users={users}
          devices={devices}
          messages={messages}
          connectedDeviceIds={connectedDeviceIds}
          activeChatUserId={activeChatUserId}
          relayState={relayState}
          onSelectChat={(uid) => setActiveChatUserId(uid)}
          onOpenSettings={(tab = 'contact') => {
            setSettingsTab(tab);
            setSettingsOpen(true);
          }}
        />
      </div>

      {/* Main Chat Window */}
      <div
        className={`${
          activeChatUserId ? 'flex' : 'hidden md:flex'
        } h-full flex-1 min-w-0`}
      >
        <ChatWindow
          identity={identity}
          localDevice={localDevice}
          contact={activeContact}
          contactDevices={activeContactDevices}
          connectedDeviceIds={connectedDeviceIds}
          messages={activeMessages}
          activeTransfers={activeTransfers}
          strictPqCalls={strictPqCalls}
          relayState={relayState}
          getSessionFingerprint={(devId) =>
            peerManagerRef.current?.getSessionFingerprintForDevice(devId) ?? null
          }
          getTransportMode={(devId) =>
            peerManagerRef.current?.getTransportModeForDevice(devId) ?? 'offline'
          }
          onBack={() => setActiveChatUserId(null)}
          onSendMessage={async (text) => {
            if (!activeChatUserId || !peerManagerRef.current) return;
            await peerManagerRef.current.sendTextMessage(activeChatUserId, text);
          }}
          onSendFiles={async (files) => {
            if (!activeChatUserId || !peerManagerRef.current) return;
            const arr = Array.from(files);
            for (const f of arr) {
              try {
                await peerManagerRef.current.sendFileMessage(activeChatUserId, f);
              } catch (err) {
                showToast(
                  err instanceof Error ? err.message : `Could not send ${f.name}.`
                );
              }
            }
          }}
          onStartCall={async (mediaType) => {
            if (!activeContact || !peerManagerRef.current) return;
            try {
              await peerManagerRef.current.startCall(
                activeContact.userId,
                activeContact.displayName,
                mediaType,
                strictPqCalls
              );
            } catch (err) {
              showToast(
                err instanceof Error
                  ? `Call failed: ${err.message}`
                  : 'Camera or microphone permission denied.'
              );
            }
          }}
          onToggleStrictPqCalls={(enabled) => {
            setStrictPqCalls(enabled);
            void setSetting('strictPqCalls', enabled);
          }}
          onRetryConnection={async () => {
            await peerManagerRef.current?.forceReconnect();
            showToast('Pinged relay and retried peer handshake.');
          }}
          onDeleteContact={async (userId) => {
            await peerManagerRef.current?.removeContact(userId);
            setActiveChatUserId(null);
            await refreshLocalStore();
            showToast('Contact and local conversation deleted.');
          }}
          onPauseTransfer={(fileId) =>
            peerManagerRef.current?.fileEngine.pauseTransfer(fileId)
          }
          onResumeTransfer={(fileId) =>
            peerManagerRef.current?.fileEngine.resumeTransfer(fileId)
          }
          onCancelTransfer={(fileId) =>
            peerManagerRef.current?.fileEngine.cancelTransfer(fileId)
          }
          onOpenSettings={(tab = 'contact') => {
            setSettingsTab(tab);
            setSettingsOpen(true);
          }}
        />
      </div>

      {/* Incoming / Active Call Fullscreen Overlay */}
      <CallOverlay
        callState={callState}
        localStream={localMediaStream}
        remoteStream={remoteMediaStream}
        onAccept={async () => {
          try {
            await peerManagerRef.current?.acceptIncomingCall();
          } catch (err) {
            showToast(
              err instanceof Error ? `Unable to answer call: ${err.message}` : 'Media permission denied.'
            );
          }
        }}
        onReject={async () => {
          await peerManagerRef.current?.rejectIncomingCall();
        }}
        onEnd={async () => {
          await peerManagerRef.current?.endCall();
        }}
        onToggleMute={(muted) => peerManagerRef.current?.toggleMute(muted)}
        onToggleCamera={(off) => peerManagerRef.current?.toggleCamera(off)}
        onToggleScreenShare={async (enable) =>
          (await peerManagerRef.current?.toggleScreenShare(enable)) ?? false
        }
        onDismissClaimed={() => setCallState({ phase: 'idle' })}
      />

      {/* Settings & Pairing Modal */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        identity={identity}
        localDevice={localDevice}
        ownDevices={ownDevices}
        connectedDeviceIds={connectedDeviceIds}
        relayUrl={relayUrl}
        relayState={relayState}
        strictPqCalls={strictPqCalls}
        autoApplyUpdates={autoApplyUpdates}
        updateAvailable={pwaUpdate.updateAvailable}
        checkingUpdate={pwaUpdate.checking}
        applyingUpdate={pwaUpdate.updating}
        updateCheckStatus={pwaUpdate.checkStatus}
        onClose={() => setSettingsOpen(false)}
        onGenerateContactInvite={async () => {
          if (!peerManagerRef.current) return '';
          const payload = await peerManagerRef.current.createContactInviteQR();
          return JSON.stringify(payload);
        }}
        onImportContactInvite={async (invite: AnyContactInvitePayload) => {
          if (!peerManagerRef.current) throw new Error('Peer engine not ready.');
          const added = await peerManagerRef.current.addContactFromInvite(invite);
          setRelayUrl(peerManagerRef.current.signaling.getRelayUrl());
          await refreshLocalStore();
          setActiveChatUserId(added.userId);
          return added.displayName;
        }}
        onGenerateDeviceLinkQR={async () => {
          if (!peerManagerRef.current) return '';
          const payload = await peerManagerRef.current.createDeviceLinkQR();
          return JSON.stringify(payload);
        }}
        onUpdateRelayUrl={async (nextUrl) => {
          const normalized = normalizeRelayUrl(nextUrl);
          setRelayUrl(normalized);
          await setSetting('signalingUrl', normalized);
          peerManagerRef.current?.signaling.setRelayUrl(normalized);
        }}
        onToggleStrictPqCalls={async (enabled) => {
          setStrictPqCalls(enabled);
          await setSetting('strictPqCalls', enabled);
        }}
        onToggleAutoApplyUpdates={async (enabled) => {
          setAutoApplyUpdates(enabled);
          await setSetting('autoApplyUpdates', enabled);
        }}
        onCheckForUpdate={pwaUpdate.checkForUpdate}
        onApplyUpdate={pwaUpdate.applyUpdate}
        onWipeDatabase={async () => {
          peerManagerRef.current?.destroy();
          peerManagerRef.current = null;
          await wipeLocalDatabase();
          setSettingsOpen(false);
          setIdentity(null);
          setLocalDevice(null);
          setUsers([]);
          setDevices([]);
          setMessages([]);
          setActiveChatUserId(null);
        }}
      />

      {/* 1-Tap Invite Link Confirmation Prompt */}
      {pendingInvite && peerManagerReady && (
        <div className="fixed bottom-4 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-2xl border border-[#E2A43B]/45 bg-[#11151B]/95 p-4 shadow-2xl backdrop-blur-md">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#F2F4F7] truncate">
                Add {pendingInvite.v === 2 ? pendingInvite.n : pendingInvite.displayName}?
              </p>
              <p className="mt-0.5 text-xs text-[#94A0B2]">
                Tap once to pair privately and start messaging.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={acceptingInvite}
                onClick={() => {
                  clearPendingInviteStorage();
                  setPendingInvite(null);
                }}
                className="rounded-lg px-3 py-2 text-xs font-medium text-[#94A0B2] hover:text-[#F2F4F7] min-h-[38px]"
              >
                Ignore
              </button>
              <button
                type="button"
                disabled={acceptingInvite}
                onClick={() => {
                  if (!peerManagerRef.current) return;
                  setAcceptingInvite(true);
                  void peerManagerRef.current
                    .addContactFromInvite(pendingInvite)
                    .then(async (added) => {
                      if (peerManagerRef.current) {
                        setRelayUrl(peerManagerRef.current.signaling.getRelayUrl());
                      }
                      clearPendingInviteStorage();
                      setPendingInvite(null);
                      await refreshLocalStore();
                      setActiveChatUserId(added.userId);
                      showToast(`Paired with ${added.displayName}.`);
                    })
                    .catch((err) => {
                      showToast(
                        err instanceof Error ? err.message : 'Could not add contact from invite link.'
                      );
                    })
                    .finally(() => setAcceptingInvite(false));
                }}
                className="rounded-lg bg-[#E2A43B] px-3.5 py-2 text-xs font-semibold text-[#090B0E] hover:bg-[#ECA83E] disabled:opacity-50 transition-colors min-h-[38px] whitespace-nowrap"
              >
                {acceptingInvite ? 'Adding...' : 'Add Contact'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Zero-Data-Loss One-Click Update Banner */}
      {!pendingInvite && updateBanner}

      {/* Non-intrusive Offline Indicator */}
      {!isOnline && (
        <div className="fixed bottom-4 left-4 z-50 rounded-xl border border-amber-500/40 bg-[#18140C] px-3.5 py-2 text-xs font-medium text-amber-200 shadow-lg">
          Offline — messages will send automatically once back online
        </div>
      )}

      {/* Action Toast */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm rounded-xl border border-[#2A3342] bg-[#161B23] px-4 py-3 text-xs font-medium text-[#F2F4F7] shadow-2xl">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
