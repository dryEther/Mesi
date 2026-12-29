import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Download,
  File as FileIcon,
  Laptop,
  Lock,
  Paperclip,
  Pause,
  Phone,
  Play,
  RefreshCw,
  Send,
  Shield,
  Smartphone,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import type {
  ActiveFileTransfer,
  DecryptedMessage,
  DeviceRecord,
  LocalDeviceSecrets,
  UserIdentitySecrets,
  UserRecord,
} from '../types/protocol';
import { loadDecryptedFile } from '../storage/db';
import { triggerBlobDownload } from '../network/fileTransfer';
import type { RelayConnectionState } from '../network/signaling';
import type { PeerTransportMode } from '../network/peerManager';

interface ChatWindowProps {
  identity: UserIdentitySecrets;
  localDevice: LocalDeviceSecrets;
  contact: UserRecord | null;
  contactDevices: DeviceRecord[];
  connectedDeviceIds: string[];
  messages: DecryptedMessage[];
  activeTransfers: ActiveFileTransfer[];
  strictPqCalls: boolean;
  relayState: RelayConnectionState;
  getSessionFingerprint: (deviceId: string) => string | null;
  getTransportMode: (deviceId: string) => PeerTransportMode;
  onBack: () => void;
  onSendMessage: (text: string) => Promise<void>;
  onSendFiles: (files: FileList | File[]) => Promise<void>;
  onStartCall: (mediaType: 'audio' | 'video') => Promise<void>;
  onToggleStrictPqCalls: (enabled: boolean) => void;
  onRetryConnection: () => Promise<void>;
  onDeleteContact: (userId: string) => Promise<void>;
  onPauseTransfer: (fileId: string) => void;
  onResumeTransfer: (fileId: string) => void;
  onCancelTransfer: (fileId: string) => void;
  onOpenSettings: (tab?: 'contact' | 'device' | 'network' | 'vault') => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Inline encrypted file attachment preview & save-to-disk downloader */
const FileAttachmentBubble: React.FC<{
  fileId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  fileHash?: string;
}> = ({ fileId, fileName, mimeType, fileSize, fileHash }) => {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const isImage = mimeType.startsWith('image/');
  const isVideo = mimeType.startsWith('video/');

  useEffect(() => {
    if (!isImage && !isVideo) return;
    let url: string | null = null;
    let active = true;
    void loadDecryptedFile(fileId).then((res) => {
      if (active && res) {
        url = URL.createObjectURL(res.blob);
        setPreviewUrl(url);
      }
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [fileId, isImage, isVideo]);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const res = await loadDecryptedFile(fileId);
      if (res) {
        triggerBlobDownload(res.blob, res.fileName);
      }
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {isImage && previewUrl && (
        <img
          src={previewUrl}
          alt={fileName}
          className="max-h-64 w-full rounded-lg object-cover border border-white/10"
        />
      )}
      {isVideo && previewUrl && (
        <video
          src={previewUrl}
          controls
          className="max-h-64 w-full rounded-lg border border-white/10 bg-black"
        />
      )}

      <div className="flex items-center justify-between gap-3 rounded-lg bg-black/25 px-3 py-2.5 border border-white/10">
        <div className="flex items-center gap-2.5 min-w-0">
          <FileIcon className="h-4 w-4 shrink-0 text-[#E2A43B]" />
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#F2F4F7] truncate">{fileName}</p>
            <p className="font-mono text-[11px] tabular-nums text-[#94A0B2]">
              {formatBytes(fileSize)}
              {fileHash ? ` · SHA-256 ${fileHash.slice(0, 8)}` : ''}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleDownload()}
          disabled={downloading}
          title="Save decrypted file to disk"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#1C2330] text-[#F2F4F7] hover:bg-[#273142] transition-colors"
        >
          <Download className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

export const ChatWindow: React.FC<ChatWindowProps> = ({
  identity,
  localDevice,
  contact,
  contactDevices,
  connectedDeviceIds,
  messages,
  activeTransfers,
  strictPqCalls,
  relayState,
  getSessionFingerprint,
  getTransportMode,
  onBack,
  onSendMessage,
  onSendFiles,
  onStartCall,
  onToggleStrictPqCalls,
  onRetryConnection,
  onDeleteContact,
  onPauseTransfer,
  onResumeTransfer,
  onCancelTransfer,
  onOpenSettings,
}) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [inspectedDevice, setInspectedDevice] = useState<DeviceRecord | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const connectedSet = useMemo(() => new Set(connectedDeviceIds), [connectedDeviceIds]);
  const isSelfChat = contact?.userId === identity.userId;

  const onlineDevices = useMemo(
    () =>
      contactDevices.filter(
        (d) =>
          (isSelfChat && d.deviceId === localDevice.deviceId) ||
          connectedSet.has(d.deviceId)
      ),
    [contactDevices, connectedSet, isSelfChat, localDevice.deviceId]
  );

  const deviceLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    m.set(localDevice.deviceId, localDevice.label);
    for (const d of contactDevices) {
      m.set(d.deviceId, d.label);
    }
    return m;
  }, [contactDevices, localDevice]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeTransfers.length]);

  useEffect(() => {
    setInspectedDevice(null);
    setConfirmDelete(false);
  }, [contact?.userId]);

  if (!contact) {
    return (
      <section className="hidden md:flex flex-1 flex-col items-center justify-center bg-[#090B0E] px-8 text-center">
        <div className="max-w-md space-y-4">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-[#1E2530] bg-[#11151B]">
            <Shield className="h-7 w-7 text-[#E2A43B]" />
          </div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#F2F4F7]">
            Zero-Knowledge Mesh Ready
          </h2>
          <p className="text-sm leading-relaxed text-[#94A0B2]">
            Select a paired contact or your multi-device sync channel from the sidebar to send
            post-quantum encrypted messages, transfer files of any size, or start a direct call.
          </p>
          <div className="pt-2 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => onOpenSettings('contact')}
              className="rounded-xl bg-[#E2A43B] px-5 py-2.5 text-sm font-semibold text-[#090B0E] hover:bg-[#ECA83E] transition-colors min-h-[44px]"
            >
              Pair a Contact
            </button>
            <button
              type="button"
              onClick={() => onOpenSettings('device')}
              className="rounded-xl border border-[#232A35] bg-[#11151B] px-5 py-2.5 text-sm font-medium text-[#F2F4F7] hover:bg-[#181E27] transition-colors min-h-[44px]"
            >
              Link My Device
            </button>
          </div>
        </div>
      </section>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      setDraft('');
      await onSendMessage(trimmed);
    } finally {
      setSending(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void onSendFiles(e.dataTransfer.files);
    }
  };

  const chatTransfers = activeTransfers.filter(
    (t) => t.chatUserId === contact.userId && t.status !== 'completed' && t.status !== 'cancelled'
  );

  return (
    <section
      className="relative flex h-full flex-1 flex-col bg-[#090B0E] min-w-0"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={handleDrop}
    >
      {/* Drag-and-Drop Overlay */}
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[#090B0E]/85 backdrop-blur-sm border-2 border-dashed border-[#E2A43B] m-3 rounded-2xl">
          <div className="text-center">
            <Paperclip className="mx-auto h-8 w-8 text-[#E2A43B]" />
            <p className="mt-2 font-display text-lg font-semibold text-[#F2F4F7]">
              Drop files to send encrypted (64 KB chunks)
            </p>
            <p className="mt-1 text-xs text-[#94A0B2]">
              End-to-end AES-256-GCM verified with per-chunk SHA-256
            </p>
          </div>
        </div>
      )}

      {/* Active Chat Header */}
      <header className="relative z-20 border-b border-[#1D232D] bg-[#0C0F14]/95 px-4 py-3 backdrop-blur-md pt-safe">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to contacts"
              className="flex md:hidden h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#CBD5E1] hover:bg-[#161B23]"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="font-display text-base font-bold text-[#F2F4F7] truncate">
                  {isSelfChat ? 'My Devices' : contact.displayName}
                </h2>
                <span
                  className={`text-xs whitespace-nowrap ${
                    onlineDevices.length > 0 ? 'text-emerald-400' : 'text-[#94A0B2]'
                  }`}
                >
                  {onlineDevices.length > 0
                    ? `Online · ${onlineDevices.length} ${
                        onlineDevices.length === 1 ? 'device' : 'devices'
                      }`
                    : 'Offline'}
                </span>
                {!isSelfChat && onlineDevices.length === 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={reconnecting}
                      onClick={() => {
                        setReconnecting(true);
                        void onRetryConnection().finally(() => {
                          window.setTimeout(() => setReconnecting(false), 1200);
                        });
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#E2A43B] hover:text-[#F0B85A] disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw className={`h-3 w-3 ${reconnecting ? 'animate-spin' : ''}`} />
                      <span>{reconnecting ? 'Checking...' : 'Retry'}</span>
                    </button>
                    {relayState !== 'connected' && (
                      <button
                        type="button"
                        onClick={() => onOpenSettings('network')}
                        className="text-xs font-medium text-amber-300 underline hover:text-amber-200 whitespace-nowrap"
                      >
                        Connect Relay
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Clickable Interactive Device Selector Controls */}
              {contactDevices.length > 0 && (
                <div className="mt-1.5 flex items-center gap-1.5 overflow-x-auto">
                  {contactDevices.map((dev) => {
                    const isOnline =
                      (isSelfChat && dev.deviceId === localDevice.deviceId) ||
                      connectedSet.has(dev.deviceId);
                    const isSelected = inspectedDevice?.deviceId === dev.deviceId;
                    return (
                      <button
                        key={dev.deviceId}
                        type="button"
                        onClick={() =>
                          setInspectedDevice(isSelected ? null : dev)
                        }
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                          isSelected
                            ? 'border-[#E2A43B] bg-[#E2A43B]/15 text-[#F2D08A]'
                            : isOnline
                            ? 'border-[#253040] bg-[#141922] text-[#CBD5E1] hover:border-[#3A485E]'
                            : 'border-[#1C222C] bg-[#0E1218] text-[#6B778C] hover:text-[#94A0B2]'
                        }`}
                      >
                        {dev.os === 'iOS' || dev.os === 'Android' ? (
                          <Smartphone className="h-3 w-3 shrink-0" />
                        ) : (
                          <Laptop className="h-3 w-3 shrink-0" />
                        )}
                        <span>{dev.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Call & Strict PQ Mode Actions */}
          {!isSelfChat && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onToggleStrictPqCalls(!strictPqCalls)}
                title={
                  strictPqCalls
                    ? 'Strict PQ Call Mode Active (WebRTC Encoded Transform Worker)'
                    : 'Default Hardware DTLS-SRTP Call Mode — click to enable Strict PQ Frame Encryption'
                }
                className={`hidden sm:inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
                  strictPqCalls
                    ? 'border-[#E2A43B]/60 bg-[#E2A43B]/15 text-[#F2D08A]'
                    : 'border-[#232A35] bg-[#11151B] text-[#94A0B2] hover:text-[#F2F4F7]'
                }`}
              >
                <Lock className="h-3.5 w-3.5" />
                <span>{strictPqCalls ? 'Strict PQ Calls' : 'Standard SRTP'}</span>
              </button>

              <button
                type="button"
                onClick={() => void onStartCall('audio')}
                disabled={onlineDevices.length === 0}
                title={
                  onlineDevices.length > 0
                    ? `Voice call ${contact.displayName} (rings all online devices)`
                    : 'No online devices to call'
                }
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#232A35] bg-[#11151B] text-[#F2F4F7] hover:bg-[#19202B] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              >
                <Phone className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => void onStartCall('video')}
                disabled={onlineDevices.length === 0}
                title={
                  onlineDevices.length > 0
                    ? `Video call ${contact.displayName} (rings all online devices)`
                    : 'No online devices to call'
                }
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#E2A43B] text-[#090B0E] hover:bg-[#ECA83E] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              >
                <Video className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setConfirmDelete((v) => !v)}
                title={`Delete contact ${contact.displayName}`}
                aria-label="Delete contact"
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#232A35] bg-[#11151B] text-[#94A0B2] hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition-colors"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        {/* Inline Two-Step Delete Contact Confirmation */}
        {confirmDelete && !isSelfChat && (
          <div className="mt-3 flex flex-col gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs sm:flex-row sm:items-center sm:justify-between">
            <p className="text-rose-200 leading-relaxed">
              Delete <span className="font-semibold text-white">{contact.displayName}</span> and
              all local chat history on this device?
            </p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
                className="rounded-lg border border-[#2A3342] bg-[#11151B] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#1A212C] min-h-[36px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  setDeleting(true);
                  void onDeleteContact(contact.userId).finally(() => {
                    setDeleting(false);
                    setConfirmDelete(false);
                  });
                }}
                className="rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 transition-colors min-h-[36px] whitespace-nowrap"
              >
                {deleting ? 'Deleting...' : 'Delete Contact'}
              </button>
            </div>
          </div>
        )}

        {/* Clickable Device Cryptographic Inspector Drawer */}
        {inspectedDevice && (
          <div className="mt-3 flex flex-col gap-2 rounded-xl border border-[#232A35] bg-[#11151B] p-3.5 text-xs sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <p className="font-semibold text-[#F2F4F7]">
                {inspectedDevice.label} ({inspectedDevice.os})
              </p>
              <p className="font-mono text-[11px] text-[#94A0B2]">
                Device ID: {inspectedDevice.deviceId}
                {getSessionFingerprint(inspectedDevice.deviceId)
                  ? ` · Session FP: ${getSessionFingerprint(inspectedDevice.deviceId)}`
                  : ' · Waiting for direct peer session'}
              </p>
              <p className="text-[11px] text-[#6B778C]">
                {(() => {
                  const mode = getTransportMode(inspectedDevice.deviceId);
                  if (mode === 'direct-mesh') {
                    return 'Connected via Direct Mesh / LAN (ML-KEM-768 + X25519 verified)';
                  }
                  if (mode === 'webrtc-p2p') {
                    return 'Connected via Direct WebRTC P2P (ML-KEM-768 + X25519 verified)';
                  }
                  if (mode === 'pq-relay') {
                    return 'Connected via PQ Encrypted Blind Relay · NAT Traversal (ML-KEM-768 + X25519 verified)';
                  }
                  return `Last seen ${new Date(inspectedDevice.lastSeen).toLocaleString()}`;
                })()}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setInspectedDevice(null)}
              aria-label="Close device details"
              className="self-end sm:self-center flex h-8 w-8 items-center justify-center rounded-lg text-[#94A0B2] hover:bg-[#1B222E] hover:text-[#F2F4F7]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </header>

      {/* Message Feed */}
      <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 space-y-3">
        {/* Out-of-Band Cryptographic Verification Banner */}
        <div className="mx-auto mb-4 max-w-lg rounded-xl border border-[#1D232D] bg-[#0D1016] px-4 py-3 text-center">
          <p className="text-xs text-[#94A0B2]">
            {isSelfChat
              ? 'Messages and files sent here sync end-to-end across all of your linked devices using your cross-signed post-quantum keys.'
              : `End-to-end encrypted with ML-KEM-768 + X25519 · Safety Number: ${contact.safetyNumber}`}
          </p>
        </div>

        {messages.map((msg) => {
          const isMine = msg.senderUserId === identity.userId;
          const fromLabel =
            deviceLabelMap.get(msg.senderDeviceId) ??
            (msg.senderDeviceId === localDevice.deviceId ? localDevice.label : '');

          return (
            <div
              key={msg.msgId}
              className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[85%] sm:max-w-[70%] rounded-2xl px-4 py-2.5 ${
                  isMine
                    ? 'bg-[#1D2532] text-[#F2F4F7] border border-[#2C3749]'
                    : 'bg-[#11151B] text-[#F2F4F7] border border-[#1E2530]'
                }`}
              >
                {msg.content.kind === 'file' && msg.content.fileId ? (
                  <FileAttachmentBubble
                    fileId={msg.content.fileId}
                    fileName={msg.content.fileName || 'Attachment'}
                    mimeType={msg.content.mimeType || 'application/octet-stream'}
                    fileSize={msg.content.fileSize || 0}
                    fileHash={msg.content.fileHash}
                  />
                ) : (
                  <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                    {msg.content.text}
                  </p>
                )}

                <div className="mt-1.5 flex items-center justify-end gap-2 text-[11px] text-[#7D8A9E]">
                  {fromLabel && (
                    <span className="truncate max-w-[120px]">{fromLabel}</span>
                  )}
                  <span className="font-mono tabular-nums">{formatTime(msg.timestamp)}</span>
                  {isMine && (
                    <span
                      title={
                        msg.status === 'read' && msg.content.readByDevice
                          ? `Read on ${msg.content.readByDevice}`
                          : msg.status === 'delivered'
                          ? 'Delivered'
                          : msg.status === 'sent'
                          ? 'Queued — delivers automatically when online'
                          : msg.status
                      }
                      className="inline-flex items-center"
                    >
                      {msg.status === 'read' ? (
                        <CheckCheck className="h-3.5 w-3.5 text-sky-400" />
                      ) : msg.status === 'delivered' ? (
                        <CheckCheck className="h-3.5 w-3.5 text-[#7D8A9E]" />
                      ) : (
                        <Check className="h-3.5 w-3.5 text-[#7D8A9E]" />
                      )}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Active 64 KB Chunked File Transfer Progress Bars */}
        {chatTransfers.map((tr) => {
          const pct = tr.size > 0 ? Math.min(100, Math.round((tr.transferredBytes / tr.size) * 100)) : 0;
          return (
            <div
              key={tr.fileId}
              className="mx-auto max-w-md rounded-xl border border-[#232A35] bg-[#11151B] p-3.5"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#F2F4F7] truncate">
                    {tr.direction === 'upload' ? 'Sending' : 'Receiving'} {tr.fileName}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#94A0B2]">
                    {pct}% · {tr.chunksCompleted}/{tr.totalChunks} chunks ·{' '}
                    {formatBytes(tr.speedBytesPerSec)}/s
                  </p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {tr.status === 'paused' ? (
                    <button
                      type="button"
                      onClick={() => onResumeTransfer(tr.fileId)}
                      title="Resume transfer"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#1A212C] text-[#E2A43B] hover:bg-[#232C3A]"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onPauseTransfer(tr.fileId)}
                      title="Pause transfer"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#1A212C] text-[#CBD5E1] hover:bg-[#232C3A]"
                    >
                      <Pause className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onCancelTransfer(tr.fileId)}
                    title="Cancel transfer"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#1A212C] text-rose-400 hover:bg-[#232C3A]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#1C2330]">
                <div
                  className="h-full bg-[#E2A43B] transition-all duration-150"
                  style={{ width: `${pct}%` }}
                />
              </div>

              {tr.error && <p className="mt-2 text-xs text-rose-400">{tr.error}</p>}
            </div>
          );
        })}

        <div ref={feedEndRef} />
      </div>

      {/* Message Composer */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-[#1D232D] bg-[#0C0F14] px-4 py-3 pb-safe"
      >
        {!isSelfChat && onlineDevices.length === 0 && (
          <p className="mb-2 text-[11px] text-[#94A0B2]">
            {contact.displayName} is currently offline. Messages you send stay encrypted on your
            device and deliver automatically as soon as they open MeshVault.
          </p>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void onSendFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <div className="flex items-end gap-2.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Attach any file (64 KB chunked encrypted P2P transfer)"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#232A35] bg-[#11151B] text-[#CBD5E1] hover:bg-[#19202B] hover:text-[#F2F4F7] transition-colors"
          >
            <Paperclip className="h-4 w-4" />
          </button>

          <textarea
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit(e);
              }
            }}
            placeholder={
              isSelfChat
                ? 'Send an encrypted note or file to your other linked devices...'
                : `Message ${contact.displayName}...`
            }
            className="max-h-32 min-h-[44px] flex-1 resize-none rounded-xl border border-[#232A35] bg-[#11151B] px-4 py-2.5 text-sm text-[#F2F4F7] placeholder:text-[#5B6778] focus:border-[#E2A43B] focus:outline-none"
          />

          <button
            type="submit"
            disabled={!draft.trim() || sending}
            aria-label="Send message"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E2A43B] text-[#090B0E] hover:bg-[#ECA83E] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>
    </section>
  );
};
