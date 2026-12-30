import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCheck,
  Clock,
  Download,
  FileText,
  Lock,
  Paperclip,
  Phone,
  Send,
  ShieldCheck,
  Video,
} from 'lucide-react';
import type { ContactRecord, MessageRecord } from '../types/protocol';
import { loadLocalMediaBlob } from '../storage/db';

interface ChatThreadProps {
  contact: ContactRecord;
  messages: MessageRecord[];
  isTyping: boolean;
  mediaProgress: Record<string, number>;
  onBack: () => void;
  onSendText: (text: string) => Promise<void>;
  onSendFile: (file: File) => Promise<void>;
  onRequestMedia: (msg: MessageRecord) => Promise<void>;
  onStartCall: (mode: 'audio' | 'video') => void;
  onInspectSafety: () => void;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ChatThread: React.FC<ChatThreadProps> = ({
  contact,
  messages,
  isTyping,
  mediaProgress,
  onBack,
  onSendText,
  onSendFile,
  onRequestMedia,
  onStartCall,
  onInspectSafety,
}) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [preparingFile, setPreparingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [localMediaUrls, setLocalMediaUrls] = useState<Record<string, string>>({});

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, contact.userId]);

  // Load any locally-stored encrypted image previews (sender's own sent images or already-downloaded received images)
  useEffect(() => {
    let active = true;
    const needed = messages.filter(
      (m) =>
        m.kind === 'media' &&
        m.media &&
        (m.direction === 'outgoing' || m.media.transferState === 'downloaded') &&
        !localMediaUrls[m.media.fileId]
    );
    if (needed.length === 0) return;

    void (async () => {
      const additions: Record<string, string> = {};
      for (const m of needed) {
        if (!m.media) continue;
        const blob = await loadLocalMediaBlob(m.media.fileId);
        if (blob) {
          additions[m.media.fileId] = URL.createObjectURL(
            new Blob([blob.bytes], { type: blob.mimeType })
          );
        }
      }
      if (active && Object.keys(additions).length > 0) {
        setLocalMediaUrls((prev) => ({ ...prev, ...additions }));
      }
    })();

    return () => {
      active = false;
    };
  }, [messages, localMediaUrls]);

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

  const handleMediaAction = async (msg: MessageRecord) => {
    if (!msg.media) return;
    const localUrl = localMediaUrls[msg.media.fileId];
    if (localUrl) {
      const a = document.createElement('a');
      a.href = localUrl;
      a.download = msg.media.fileName;
      a.click();
      return;
    }
    if (msg.direction === 'incoming') {
      await onRequestMedia(msg);
    }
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
            <div className="w-9 h-9 rounded-full bg-[#171C24] border border-[#232A35] flex items-center justify-center text-sm font-semibold text-[#E2A43B] shrink-0">
              {contact.displayName.slice(0, 1).toUpperCase()}
            </div>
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
          <button
            type="button"
            onClick={() => onStartCall('audio')}
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#C8D0DC] hover:text-[#E2A43B] transition-colors cursor-pointer"
            aria-label="Voice call"
          >
            <Phone className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => onStartCall('video')}
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#C8D0DC] hover:text-[#E2A43B] transition-colors cursor-pointer"
            aria-label="Video call"
          >
            <Video className="w-5 h-5" />
          </button>
        </div>
      </header>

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
          const isImage = Boolean(media?.mimeType.startsWith('image/'));

          return (
            <div key={msg.id} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[82%] sm:max-w-[68%] rounded-2xl px-3.5 py-2.5 space-y-1.5 ${
                  isMe
                    ? 'bg-[#221D14] border border-[#E2A43B]/30 text-[#F3F5F8] rounded-br-md'
                    : 'bg-[#171C24] border border-[#232A35] text-[#F3F5F8] rounded-bl-md'
                }`}
              >
                {msg.kind === 'media' && media && (
                  <div className="space-y-2">
                    {isImage && localUrl ? (
                      <img
                        src={localUrl}
                        alt={media.fileName}
                        className="max-h-64 rounded-xl object-cover border border-[#232A35]"
                      />
                    ) : isImage && media.thumbDataUrl ? (
                      <div className="relative rounded-xl overflow-hidden border border-[#232A35]">
                        <img
                          src={media.thumbDataUrl}
                          alt={media.fileName}
                          className="w-56 h-40 object-cover blur-[2px] opacity-80"
                        />
                        <button
                          type="button"
                          onClick={() => void handleMediaAction(msg)}
                          className="absolute inset-0 bg-black/45 flex flex-col items-center justify-center gap-1.5 text-xs font-semibold text-[#F3F5F8] cursor-pointer"
                        >
                          <Download className="w-5 h-5 text-[#E2A43B]" />
                          <span>
                            {media.transferState === 'transferring'
                              ? `Downloading ${pct ?? 0}%`
                              : media.transferState === 'requested'
                                ? 'Waiting for sender...'
                                : `Download (${formatBytes(media.size)})`}
                          </span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleMediaAction(msg)}
                        className="w-full min-h-[52px] px-3 py-2 rounded-xl bg-[#090B0E]/70 border border-[#232A35] hover:border-[#E2A43B]/50 flex items-center gap-3 text-left transition-colors cursor-pointer"
                      >
                        <FileText className="w-5 h-5 text-[#E2A43B] shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium truncate">{media.fileName}</div>
                          <div className="text-[11px] text-[#8C96A6]">
                            {isMe
                              ? media.transferState === 'downloaded'
                                ? `${formatBytes(media.size)} · Received`
                                : `${formatBytes(media.size)} · Ready on your device`
                              : media.transferState === 'downloaded'
                                ? `${formatBytes(media.size)} · Tap to save`
                                : media.transferState === 'transferring'
                                  ? `Receiving directly (${pct ?? 0}%)...`
                                  : media.transferState === 'requested'
                                    ? 'Waiting for sender to come online...'
                                    : `${formatBytes(media.size)} · Tap to download`}
                          </div>
                        </div>
                        <Download className="w-4 h-4 text-[#8C96A6] shrink-0" />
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
    </div>
  );
};
