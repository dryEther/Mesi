import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCheck,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  Loader2,
  Lock,
  Maximize2,
  Music,
  Paperclip,
  Phone,
  RefreshCw,
  Send,
  ShieldCheck,
  Video,
  X,
} from 'lucide-react';
import type { ContactRecord, MessageRecord } from '../types/protocol';
import { formatPathLabel, type PeerCallReadiness } from '../network/pathProbeEngine';
import { loadLocalMediaBlob } from '../storage/db';
import {
  formatMediaBytes,
  isAudioMedia,
  isImageMedia,
  isVideoMedia,
  openOrShareLocalFile,
  resolveMediaMimeType,
  saveLocalFile,
} from '../utils/mediaHelpers';
import { Avatar } from './Avatar';
import { AudioMessagePlayer } from './AudioMessagePlayer';
import { ImageViewerModal, type ViewerImageItem } from './ImageViewerModal';

interface ChatThreadProps {
  contact: ContactRecord;
  messages: MessageRecord[];
  isTyping: boolean;
  mediaProgress: Record<string, number>;
  mediaErrors: Record<string, string>;
  onBack: () => void;
  onSendText: (text: string) => Promise<void>;
  onSendFile: (file: File) => Promise<void>;
  onRequestMedia: (msg: MessageRecord, force?: boolean) => Promise<void>;
  onStartCall: (mode: 'audio' | 'video') => void;
  onInspectSafety: () => void;
  callReadiness?: PeerCallReadiness;
  onRecheckCallPath: (unlockMic?: boolean) => void;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export const ChatThread: React.FC<ChatThreadProps> = ({
  contact,
  messages,
  isTyping,
  mediaProgress,
  mediaErrors,
  onBack,
  onSendText,
  onSendFile,
  onRequestMedia,
  onStartCall,
  onInspectSafety,
  callReadiness,
  onRecheckCallPath,
}) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [preparingFile, setPreparingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [localMediaUrls, setLocalMediaUrls] = useState<Record<string, string>>({});
  const [viewerImage, setViewerImage] = useState<ViewerImageItem | null>(null);
  const [showCallNotice, setShowCallNotice] = useState(false);
  const [requestedCallMode, setRequestedCallMode] = useState<'audio' | 'video'>('audio');
  const [copiedProbeDiag, setCopiedProbeDiag] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const createdUrlsRef = useRef<Record<string, string>>({});

  useEffect(() => {
    setViewerImage(null);
    setShowCallNotice(false);
    setCopiedProbeDiag(false);
  }, [contact.userId]);

  useEffect(() => {
    if (callReadiness?.status === 'ready') {
      setShowCallNotice(false);
    }
  }, [callReadiness?.status]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, contact.userId]);

  // Revoke all object URLs cleanly on unmount
  useEffect(() => {
    const urlsMap = createdUrlsRef.current;
    return () => {
      for (const url of Object.values(urlsMap)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  // Load locally-stored encrypted media blobs (outgoing files or downloaded incoming files)
  useEffect(() => {
    let active = true;
    const needed = messages.filter(
      (m) =>
        m.kind === 'media' &&
        m.media &&
        (m.direction === 'outgoing' || m.media.transferState === 'downloaded') &&
        !createdUrlsRef.current[m.media.fileId]
    );
    if (needed.length === 0) return;

    void (async () => {
      const additions: Record<string, string> = {};
      for (const m of needed) {
        if (!m.media || createdUrlsRef.current[m.media.fileId]) continue;
        const blob = await loadLocalMediaBlob(m.media.fileId);
        if (blob) {
          const mime = resolveMediaMimeType(blob.mimeType || m.media.mimeType, blob.fileName || m.media.fileName);
          const url = URL.createObjectURL(new Blob([blob.bytes], { type: mime }));
          createdUrlsRef.current[m.media.fileId] = url;
          additions[m.media.fileId] = url;
        }
      }
      if (active && Object.keys(additions).length > 0) {
        setLocalMediaUrls((prev) => ({ ...prev, ...additions }));
      }
    })();

    return () => {
      active = false;
    };
  }, [messages]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setDraft('');
    setSending(true);
    try {
      await onSendText(text);
    } finally {
      setSending(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      setUploadError('Files up to 50 MB are supported.');
      return;
    }
    setUploadError(null);
    setPreparingFile(true);
    try {
      await onSendFile(file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not prepare file.');
    } finally {
      setPreparingFile(false);
    }
  };

  const handleOpenWithFile = async (
    fileId: string,
    fallbackName: string,
    fallbackMime: string
  ): Promise<'shared' | 'downloaded' | 'cancelled'> => {
    const blob = await loadLocalMediaBlob(fileId);
    if (!blob) return 'cancelled';
    return openOrShareLocalFile({
      fileName: blob.fileName || fallbackName,
      mimeType: blob.mimeType || fallbackMime,
      bytes: blob.bytes,
    });
  };

  const handleSaveFile = async (
    fileId: string,
    fallbackName: string,
    fallbackMime: string
  ): Promise<void> => {
    const blob = await loadLocalMediaBlob(fileId);
    if (!blob) return;
    saveLocalFile({
      fileName: blob.fileName || fallbackName,
      mimeType: blob.mimeType || fallbackMime,
      bytes: blob.bytes,
    });
  };

  return (
    <div className="flex flex-col h-full bg-[#090B0E]">
      <header className="h-14 shrink-0 px-3 sm:px-5 border-b border-[#232A35] bg-[#11151B]/95 backdrop-blur-md flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="lg:hidden min-h-[44px] min-w-[44px] -ml-1 rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#C8D0DC] cursor-pointer"
            aria-label="Back to chats"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={onInspectSafety}
            className="flex items-center gap-3 min-w-0 text-left py-1 rounded-xl hover:bg-[#171C24]/70 px-1.5 transition-colors cursor-pointer"
          >
            <Avatar name={contact.displayName} avatarDataUrl={contact.avatarDataUrl} size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold text-[#F3F5F8] truncate">
                  {contact.displayName}
                </span>
                {contact.verified && (
                  <ShieldCheck className="w-3.5 h-3.5 text-[#34C77B] shrink-0" />
                )}
              </div>
              <div className="text-[11px] text-[#8C96A6] truncate">
                {isTyping ? 'typing...' : `@${contact.handle}`}
              </div>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {(() => {
            const callReady = callReadiness?.status === 'ready';
            const callChecking = !callReadiness || callReadiness.status === 'checking';
            const pathLabel = callReady ? formatPathLabel(callReadiness.bestPath) : '';
            const voiceTitle = callReady
              ? `Voice call · ${pathLabel}`
              : callChecking
                ? 'Checking direct Wi-Fi, mesh, or TURN path...'
                : 'Calls unavailable on current network — tap for details';
            const videoTitle = callReady
              ? `Video call · ${pathLabel}`
              : callChecking
                ? 'Checking direct Wi-Fi, mesh, or TURN path...'
                : 'Calls unavailable on current network — tap for details';
            const btnClass = callReady
              ? 'min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#C8D0DC] hover:text-[#E2A43B] transition-colors cursor-pointer'
              : callChecking
                ? 'min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-[#8C96A6] opacity-45 cursor-wait'
                : 'min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24]/50 flex items-center justify-center text-[#5B6575] opacity-40 cursor-pointer';

            const handleCallButton = (mode: 'audio' | 'video') => {
              if (callReady) {
                onStartCall(mode);
                return;
              }
              setRequestedCallMode(mode);
              setShowCallNotice(true);
            };

            return (
              <>
                <button
                  type="button"
                  onClick={() => handleCallButton('audio')}
                  aria-disabled={!callReady}
                  title={voiceTitle}
                  data-call-state={callReadiness?.status ?? 'checking'}
                  data-call-path={callReadiness?.bestPath ?? ''}
                  className={btnClass}
                  aria-label="Voice call"
                >
                  <Phone className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleCallButton('video')}
                  aria-disabled={!callReady}
                  title={videoTitle}
                  data-call-state={callReadiness?.status ?? 'checking'}
                  data-call-path={callReadiness?.bestPath ?? ''}
                  className={btnClass}
                  aria-label="Video call"
                >
                  <Video className="w-5 h-5" />
                </button>
              </>
            );
          })()}
        </div>
      </header>

      {showCallNotice && callReadiness?.status !== 'ready' && (
        <div
          role="status"
          className="px-4 py-3 bg-[#171C24] border-b border-[#232A35] text-xs text-[#C8D0DC] space-y-2"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="font-semibold text-[#F3F5F8]">
                {!callReadiness || callReadiness.status === 'checking'
                  ? 'Checking connection path...'
                  : callReadiness.sharedNetwork === 'mesh'
                    ? 'Same Mesh VPN detected — direct UDP blocked during check'
                    : callReadiness.sharedNetwork === 'lan'
                      ? 'Same Wi-Fi / LAN detected — direct UDP blocked during check'
                      : 'Calls unavailable on current network'}
              </div>
              <p className="text-[#8C96A6] leading-relaxed">
                {!callReadiness || callReadiness.status === 'checking'
                  ? 'Testing direct Wi-Fi/LAN, mesh VPN (Tailscale/ZeroTier/NetBird), and relay TURN availability.'
                  : callReadiness.reason ||
                    'No direct Wi-Fi, LAN, or mesh connection succeeded between devices, and TURN is off on this relay.'}
              </p>
              {callReadiness?.status === 'unavailable' &&
                callReadiness.peerResponded &&
                (callReadiness.localSummary || callReadiness.remoteSummary) && (
                  <div className="text-[11px] font-mono text-[#8C96A6] pt-0.5 space-y-0.5 break-all">
                    <div>
                      Local: {callReadiness.localSummary || 'none'} · Remote:{' '}
                      {callReadiness.remoteSummary || 'none'}
                    </div>
                    {callReadiness.probeDiag && (
                      <div className="text-[10px] text-[#8C96A6]/85">
                        ICE: {callReadiness.probeDiag.iceState} · Conn:{' '}
                        {callReadiness.probeDiag.connState} ·{' '}
                        {(callReadiness.probeDiag.elapsedMs / 1000).toFixed(1)}s · Pairs:{' '}
                        {callReadiness.probeDiag.pairSummary}
                      </div>
                    )}
                  </div>
                )}
            </div>
            <button
              type="button"
              onClick={() => setShowCallNotice(false)}
              className="p-1 rounded-lg hover:bg-[#232A35] text-[#8C96A6] hover:text-[#F3F5F8] shrink-0 cursor-pointer"
              aria-label="Dismiss call availability notice"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {callReadiness?.status === 'unavailable' && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => onRecheckCallPath(false)}
                className="min-h-[34px] px-3 rounded-lg bg-[#090B0E] hover:bg-[#232A35] border border-[#232A35] text-xs font-medium text-[#F3F5F8] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#E2A43B]" />
                <span>Re-check</span>
              </button>
              {callReadiness.peerResponded && (
                <button
                  type="button"
                  onClick={() => {
                    setShowCallNotice(false);
                    onStartCall(requestedCallMode);
                  }}
                  className="min-h-[34px] px-3 rounded-lg bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {requestedCallMode === 'video' ? (
                    <Video className="w-3.5 h-3.5" />
                  ) : (
                    <Phone className="w-3.5 h-3.5" />
                  )}
                  <span>Try call anyway</span>
                </button>
              )}
              {callReadiness.needsMicPermissionHint && (
                <button
                  type="button"
                  onClick={() => onRecheckCallPath(true)}
                  className="min-h-[34px] px-3 rounded-lg bg-[#090B0E] hover:bg-[#232A35] border border-[#E2A43B]/40 text-xs font-semibold text-[#E2A43B] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Allow Mic &amp; Re-check</span>
                </button>
              )}
              {callReadiness.probeDiag && (
                <button
                  type="button"
                  onClick={async () => {
                    const d = callReadiness.probeDiag!;
                    const report = [
                      `MeshVault Path Probe Report (v2.5-pairdiag)`,
                      `SharedNet: ${d.sharedNetwork || 'none'} · PeerResponded: ${callReadiness.peerResponded} · 2Phase: ${callReadiness.peerSupportsTwoPhase ?? 'unknown'}`,
                      `Local: ${callReadiness.localSummary || 'none'}`,
                      `Remote: ${callReadiness.remoteSummary || 'none'}`,
                      `State: ice=${d.iceState} conn=${d.connState} gather=${d.gatheringState} elapsed=${d.elapsedMs}ms iceErr=${d.iceAddErrors}`,
                      `TURN: local=${callReadiness.localTurnEnabled} remote=${callReadiness.remoteTurnEnabled}`,
                      `Pairs: ${d.pairSummary}`,
                      d.trace.length > 0 ? `Trace: ${d.trace.join(' -> ')}` : null,
                    ]
                      .filter(Boolean)
                      .join('\n');
                    await navigator.clipboard.writeText(report).catch(() => {});
                    setCopiedProbeDiag(true);
                    window.setTimeout(() => setCopiedProbeDiag(false), 2000);
                  }}
                  className="min-h-[34px] px-3 rounded-lg bg-[#090B0E] hover:bg-[#232A35] border border-[#232A35] text-xs font-medium text-[#C8D0DC] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedProbeDiag ? (
                    <Check className="w-3.5 h-3.5 text-[#34C77B]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedProbeDiag ? 'Copied report' : 'Copy diagnostic report'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {contact.keyChangedWarning && (
        <button
          type="button"
          onClick={onInspectSafety}
          className="px-4 py-2.5 bg-[#E85D5D]/10 border-b border-[#E85D5D]/30 text-xs text-[#F8A5A5] flex items-center gap-2 text-left cursor-pointer"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{contact.displayName}&apos;s security code changed. Tap to verify.</span>
        </button>
      )}

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-2.5">
        <div className="max-w-xs mx-auto my-2 py-2 px-3 rounded-xl bg-[#11151B] border border-[#232A35] text-center">
          <div className="flex items-center justify-center gap-1.5 text-[11px] text-[#8C96A6]">
            <Lock className="w-3 h-3 text-[#E2A43B]" />
            <span>Messages and calls are end-to-end encrypted.</span>
          </div>
        </div>

        {messages.map((msg) => {
          const isMe = msg.direction === 'outgoing';
          const media = msg.media;
          const localUrl = media ? localMediaUrls[media.fileId] : undefined;
          const pct = mediaProgress[msg.id];
          const mediaError = mediaErrors[msg.id];
          const isImage = Boolean(media && isImageMedia(media.mimeType, media.fileName));
          const isAudio = Boolean(media && isAudioMedia(media.mimeType, media.fileName));
          const isVideo = Boolean(media && isVideoMedia(media.mimeType, media.fileName));
          const isReadyLocally = Boolean(
            media && (isMe || media.transferState === 'downloaded') && localUrl
          );

          const statusLabel = media
            ? isMe
              ? media.transferState === 'downloaded'
                ? `${formatMediaBytes(media.size)} · Received`
                : `${formatMediaBytes(media.size)} · Ready on your device`
              : media.transferState === 'downloaded'
                ? `${formatMediaBytes(media.size)} · Downloaded`
                : media.transferState === 'transferring'
                  ? `Receiving ${pct ?? 0}%...`
                  : media.transferState === 'requested'
                    ? 'Connecting to sender...'
                    : media.transferState === 'failed'
                      ? `${formatMediaBytes(media.size)} · Tap to retry`
                      : `${formatMediaBytes(media.size)} · Tap to download`
            : '';

          return (
            <div key={msg.id} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[86%] sm:max-w-[70%] rounded-2xl px-3.5 py-2.5 space-y-1.5 ${
                  isMe
                    ? 'bg-[#221D14] border border-[#E2A43B]/30 text-[#F3F5F8] rounded-br-md'
                    : 'bg-[#171C24] border border-[#232A35] text-[#F3F5F8] rounded-bl-md'
                }`}
              >
                {msg.kind === 'media' && media && (
                  <div className="space-y-2">
                    {/* 1. IMAGES: Inline preview + tap to open full-screen ImageViewerModal */}
                    {isImage && isReadyLocally && localUrl ? (
                      <div className="space-y-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setViewerImage({
                              fileId: media.fileId,
                              fileName: media.fileName,
                              mimeType: media.mimeType,
                              size: media.size,
                              url: localUrl,
                            })
                          }
                          className="group relative block rounded-xl overflow-hidden border border-[#232A35] focus:outline-none focus:ring-2 focus:ring-[#E2A43B] cursor-pointer"
                          aria-label={`View image ${media.fileName}`}
                        >
                          <img
                            src={localUrl}
                            alt={media.fileName}
                            referrerPolicy="no-referrer"
                            className="max-h-72 w-auto max-w-full object-cover transition-opacity group-hover:opacity-95"
                          />
                          <span className="absolute bottom-2 right-2 w-8 h-8 rounded-lg bg-[#090B0E]/75 backdrop-blur-sm border border-[#232A35] flex items-center justify-center text-[#F3F5F8] opacity-85 group-hover:opacity-100">
                            <Maximize2 className="w-4 h-4" />
                          </span>
                        </button>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-[#8C96A6]">
                          <span className="truncate">{media.fileName}</span>
                          <span className="shrink-0 tabular-nums">
                            {formatMediaBytes(media.size)}
                          </span>
                        </div>
                      </div>
                    ) : isImage && media.thumbDataUrl ? (
                      <div className="relative rounded-xl overflow-hidden border border-[#232A35]">
                        <img
                          src={media.thumbDataUrl}
                          alt={media.fileName}
                          referrerPolicy="no-referrer"
                          className="w-60 h-44 object-cover blur-[2px] opacity-80"
                        />
                        <button
                          type="button"
                          onClick={() => void onRequestMedia(msg, true)}
                          className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center gap-1.5 px-3 text-center text-xs font-semibold text-[#F3F5F8] cursor-pointer"
                        >
                          {media.transferState === 'requested' ? (
                            <Loader2 className="w-5 h-5 text-[#E2A43B] animate-spin" />
                          ) : media.transferState === 'failed' ? (
                            <RefreshCw className="w-5 h-5 text-[#E2A43B]" />
                          ) : (
                            <Download className="w-5 h-5 text-[#E2A43B]" />
                          )}
                          <span>
                            {media.transferState === 'transferring'
                              ? `Receiving ${pct ?? 0}%`
                              : media.transferState === 'requested'
                                ? 'Connecting to sender...'
                                : media.transferState === 'failed'
                                  ? 'Retry Download'
                                  : `Download (${formatMediaBytes(media.size)})`}
                          </span>
                        </button>
                      </div>
                    ) : isAudio && isReadyLocally && localUrl ? (
                      /* 2. AUDIO: Custom Inline Audio Player */
                      <AudioMessagePlayer
                        src={localUrl}
                        fileName={media.fileName}
                        size={media.size}
                        onOpenWith={async () => {
                          await handleOpenWithFile(media.fileId, media.fileName, media.mimeType);
                        }}
                        onSave={async () => {
                          await handleSaveFile(media.fileId, media.fileName, media.mimeType);
                        }}
                      />
                    ) : isVideo && isReadyLocally && localUrl ? (
                      /* 3. VIDEO: Inline Video Preview + Open With / Save */
                      <div className="space-y-2">
                        <video
                          src={localUrl}
                          controls
                          playsInline
                          preload="metadata"
                          className="max-h-64 w-full rounded-xl bg-black border border-[#232A35]"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[#F3F5F8] truncate">
                              {media.fileName}
                            </div>
                            <div className="text-[11px] text-[#8C96A6] tabular-nums">
                              {formatMediaBytes(media.size)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                void handleOpenWithFile(
                                  media.fileId,
                                  media.fileName,
                                  media.mimeType
                                )
                              }
                              className="min-h-[36px] px-2.5 rounded-lg bg-[#090B0E]/80 hover:bg-[#1E2530] border border-[#232A35] text-[11px] font-medium text-[#F3F5F8] inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <ExternalLink className="w-3.5 h-3.5 text-[#E2A43B]" />
                              <span>Open With</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleSaveFile(media.fileId, media.fileName, media.mimeType)
                              }
                              className="min-h-[36px] px-2.5 rounded-lg bg-[#090B0E]/80 hover:bg-[#1E2530] border border-[#232A35] text-[11px] font-medium text-[#C8D0DC] inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Save</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : isReadyLocally ? (
                      /* 4. DOCUMENTS & GENERAL FILES (Downloaded / Outgoing): Open With Device Apps + Save */
                      <div className="w-full min-w-[220px] rounded-xl bg-[#090B0E]/75 border border-[#232A35] p-3 space-y-2.5">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-[#171C24] border border-[#232A35] flex items-center justify-center shrink-0">
                            <FileText className="w-5 h-5 text-[#E2A43B]" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-[#F3F5F8] truncate">
                              {media.fileName}
                            </div>
                            <div className="text-[11px] text-[#8C96A6] tabular-nums">
                              {statusLabel}
                            </div>
                          </div>
                        </div>

                        <div className="pt-2 border-t border-[#232A35]/80 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleOpenWithFile(media.fileId, media.fileName, media.mimeType)
                            }
                            className="flex-1 min-h-[40px] px-3 rounded-lg bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Open With</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleSaveFile(media.fileId, media.fileName, media.mimeType)
                            }
                            className="min-h-[40px] px-3.5 rounded-lg bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-medium text-[#F3F5F8] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-[#8C96A6]" />
                            <span>Save</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      /* 5. PENDING / AUTO-DOWNLOADING MEDIA CARD (Audio, Video, Image w/o thumb, or Document) */
                      <button
                        type="button"
                        onClick={() => void onRequestMedia(msg, true)}
                        className="w-full min-w-[220px] min-h-[56px] px-3 py-2.5 rounded-xl bg-[#090B0E]/75 border border-[#232A35] hover:border-[#E2A43B]/50 flex items-center gap-3 text-left transition-colors cursor-pointer"
                      >
                        <div className="w-10 h-10 rounded-xl bg-[#171C24] border border-[#232A35] flex items-center justify-center shrink-0">
                          {isAudio ? (
                            <Music className="w-5 h-5 text-[#E2A43B]" />
                          ) : isVideo ? (
                            <Film className="w-5 h-5 text-[#E2A43B]" />
                          ) : (
                            <FileText className="w-5 h-5 text-[#E2A43B]" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-[#F3F5F8] truncate">
                            {media.fileName}
                          </div>
                          <div className="text-[11px] text-[#8C96A6] tabular-nums">
                            {statusLabel}
                          </div>
                        </div>
                        {media.transferState === 'requested' ? (
                          <Loader2 className="w-4 h-4 text-[#E2A43B] animate-spin shrink-0" />
                        ) : media.transferState === 'failed' ? (
                          <RefreshCw className="w-4 h-4 text-[#E2A43B] shrink-0" />
                        ) : (
                          <Download className="w-4 h-4 text-[#8C96A6] shrink-0" />
                        )}
                      </button>
                    )}

                    {media.transferState === 'transferring' && typeof pct === 'number' && (
                      <div className="w-full h-1.5 rounded-full bg-[#090B0E] overflow-hidden">
                        <div
                          className="h-full bg-[#E2A43B] transition-all duration-150"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}

                    {!isReadyLocally && mediaError && (
                      <div className="px-2.5 py-2 rounded-lg bg-[#E2A43B]/10 border border-[#E2A43B]/30 text-[11px] text-[#F3D08B] flex items-start gap-1.5 leading-snug">
                        <AlertCircle className="w-3.5 h-3.5 text-[#E2A43B] shrink-0 mt-0.5" />
                        <span>{mediaError}</span>
                      </div>
                    )}
                  </div>
                )}

                {(msg.kind === 'text' ||
                  (msg.kind === 'media' && msg.text !== media?.fileName)) && (
                  <div className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                    {msg.text}
                  </div>
                )}

                <div className="flex items-center justify-end gap-1.5 text-[11px] text-[#8C96A6] tabular-nums">
                  <span>{formatTime(msg.timestamp)}</span>
                  {isMe && (
                    <span className="inline-flex items-center">
                      {msg.status === 'queued' && <Clock className="w-3.5 h-3.5 text-[#8C96A6]" />}
                      {msg.status === 'stored' && <Check className="w-3.5 h-3.5 text-[#8C96A6]" />}
                      {msg.status === 'delivered' && (
                        <CheckCheck className="w-3.5 h-3.5 text-[#8C96A6]" />
                      )}
                      {msg.status === 'read' && (
                        <CheckCheck className="w-3.5 h-3.5 text-[#E2A43B]" />
                      )}
                      {msg.status === 'failed' && (
                        <AlertTriangle className="w-3.5 h-3.5 text-[#E85D5D]" />
                      )}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        <div ref={bottomRef} />
      </div>

      {uploadError && (
        <div className="px-4 py-2 bg-[#E85D5D]/10 border-t border-[#E85D5D]/30 text-xs text-[#F8A5A5] flex items-center justify-between">
          <span>{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="text-xs underline ml-3 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="shrink-0 px-3 sm:px-5 py-2.5 pb-safe border-t border-[#232A35] bg-[#11151B] flex items-end gap-2"
      >
        <input ref={fileInputRef} type="file" onChange={handleFileChange} className="hidden" />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={preparingFile}
          className="min-h-[48px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#8C96A6] hover:text-[#F3F5F8] transition-colors cursor-pointer disabled:opacity-50"
          aria-label="Send file"
        >
          <Paperclip className="w-5 h-5" />
        </button>

        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={preparingFile ? 'Encrypting file...' : 'Message'}
          className="flex-1 min-h-[48px] px-4 rounded-2xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-[15px] text-[#F3F5F8] placeholder:text-[#5B6575]"
        />

        <button
          type="submit"
          disabled={!draft.trim() || sending}
          className="min-h-[48px] min-w-[48px] rounded-2xl bg-[#E2A43B] hover:bg-[#EDA93E] disabled:opacity-40 text-[#090B0E] flex items-center justify-center transition-all active:scale-95 cursor-pointer"
          aria-label="Send message"
        >
          <Send className="w-5 h-5" />
        </button>
      </form>

      {viewerImage && (
        <ImageViewerModal
          image={viewerImage}
          onClose={() => setViewerImage(null)}
          onOpenWith={() =>
            handleOpenWithFile(viewerImage.fileId, viewerImage.fileName, viewerImage.mimeType)
          }
          onSave={() =>
            handleSaveFile(viewerImage.fileId, viewerImage.fileName, viewerImage.mimeType)
          }
        />
      )}
    </div>
  );
};
