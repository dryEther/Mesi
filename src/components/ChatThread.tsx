import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  BarChart3,
  BellOff,
  Bookmark,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Flame,
  Hourglass,
  Loader2,
  Lock,
  Maximize2,
  Mic,
  MoreHorizontal,
  Music,
  Paperclip,
  Pin,
  Plus,
  RefreshCw,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Star,
  Timer,
  Users,
  X,
} from 'lucide-react';
import {
  SAVED_VAULT_PEER_ID,
  type MessageRecord,
  type MessageReplyRef,
  type ScheduledMessageRecord,
  type VoiceNoteMeta,
} from '../types/protocol';
import {
  formatBurnDurationLabel,
  type SendMessageOptions,
  type ThreadTarget,
} from '../network/syncEngine';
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
import { RichMessageText } from './RichMessageText';
import { VoiceNoteRecorder } from './VoiceNoteRecorder';
import { PollCard } from './PollCard';
import { PollCreatorModal } from './PollCreatorModal';
import { MessageActionSheet } from './MessageActionSheet';
import { MessageInfoModal } from './MessageInfoModal';

interface ChatThreadProps {
  target: ThreadTarget;
  currentUserId: string;
  messages: MessageRecord[];
  scheduledMessages: ScheduledMessageRecord[];
  draft: string;
  onDraftChange: (next: string) => void;
  typingLabel?: string | null;
  mediaProgress: Record<string, number>;
  mediaErrors: Record<string, string>;
  jumpToMessageId?: string | null;
  onClearJumpTarget?: () => void;
  onBack: () => void;
  onSendText: (text: string, opts?: SendMessageOptions) => Promise<void>;
  onScheduleMessage: (params: {
    text: string;
    sendAt: number;
    opts?: SendMessageOptions;
  }) => Promise<void>;
  onCancelScheduled: (id: string) => Promise<void>;
  onSendFile: (file: File, opts?: SendMessageOptions) => Promise<void>;
  onSendVoiceNote: (
    blob: Blob,
    mimeType: string,
    voiceMeta: VoiceNoteMeta,
    opts?: SendMessageOptions
  ) => Promise<void>;
  onSendPoll: (params: {
    question: string;
    options: string[];
    multiSelect: boolean;
    anonymous: boolean;
    silent?: boolean;
    burnAfterSec?: number;
  }) => Promise<void>;
  onVotePoll: (messageId: string, optionIds: string[]) => Promise<void>;
  onClosePoll: (messageId: string) => Promise<void>;
  onReact: (messageId: string, emoji: string) => Promise<void>;
  onEditMessage: (messageId: string, newText: string) => Promise<void>;
  onDeleteMessage: (messageId: string, forEveryone: boolean) => Promise<void>;
  onTogglePin: (messageId: string) => Promise<void>;
  onToggleStar: (messageId: string) => Promise<void>;
  onForwardMessage: (msg: MessageRecord) => void;
  onSetBurnTimer: (sec: number) => Promise<void>;
  onConsumeViewOnce: (messageId: string) => Promise<void>;
  onToggleChecklist: (messageId: string, itemIndex: number, checked: boolean) => Promise<void>;
  onNotifyTyping: (isTyping: boolean) => void;
  onRequestMedia: (msg: MessageRecord, force?: boolean) => Promise<void>;
  onInspectHeaderInfo: () => void;
}

const BURN_OPTIONS = [
  { label: 'Off', sec: 0 },
  { label: '30s', sec: 30 },
  { label: '5m', sec: 300 },
  { label: '1h', sec: 3600 },
  { label: '24h', sec: 86400 },
  { label: '7d', sec: 604800 },
];

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDateDivider(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((today - targetDay) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${secs.toString().padStart(2, '0')}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return `${hrs}h ${remMins}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

export const ChatThread: React.FC<ChatThreadProps> = ({
  target,
  currentUserId,
  messages,
  scheduledMessages,
  draft,
  onDraftChange,
  typingLabel,
  mediaProgress,
  mediaErrors,
  jumpToMessageId,
  onClearJumpTarget,
  onBack,
  onSendText,
  onScheduleMessage,
  onCancelScheduled,
  onSendFile,
  onSendVoiceNote,
  onSendPoll,
  onVotePoll,
  onClosePoll,
  onReact,
  onEditMessage,
  onDeleteMessage,
  onTogglePin,
  onToggleStar,
  onForwardMessage,
  onSetBurnTimer,
  onConsumeViewOnce,
  onToggleChecklist,
  onNotifyTyping,
  onRequestMedia,
  onInspectHeaderInfo,
}) => {
  const threadId =
    target.kind === 'saved_vault'
      ? SAVED_VAULT_PEER_ID
      : target.kind === 'group'
        ? target.group.groupId
        : target.contact.userId;

  const defaultBurnSec =
    target.kind === 'contact'
      ? target.contact.defaultBurnAfterSec || 0
      : target.kind === 'group'
        ? target.group.defaultBurnAfterSec || 0
        : 0;

  const [sending, setSending] = useState(false);
  const [preparingFile, setPreparingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [localMediaUrls, setLocalMediaUrls] = useState<Record<string, string>>({});
  const [viewerImage, setViewerImage] = useState<ViewerImageItem | null>(null);

  // Wave 1–4 interactive states
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [replyTo, setReplyTo] = useState<MessageReplyRef | null>(null);
  const [editingMsg, setEditingMsg] = useState<MessageRecord | null>(null);
  const [actionSheetMsg, setActionSheetMsg] = useState<MessageRecord | null>(null);
  const [infoModalMsg, setInfoModalMsg] = useState<MessageRecord | null>(null);
  const [showPollCreator, setShowPollCreator] = useState(false);
  const [showToolsBar, setShowToolsBar] = useState(false);
  const [showBurnPicker, setShowBurnPicker] = useState(false);

  // Composer privacy modifiers
  const [silentMode, setSilentMode] = useState(false);
  const [viewOnceMode, setViewOnceMode] = useState(false);
  const [timingMode, setTimingMode] = useState<'none' | 'capsule' | 'schedule'>('none');
  const [timingMinutes, setTimingMinutes] = useState<number>(1);

  // Hold-to-reveal active message ID
  const [holdingViewOnceId, setHoldingViewOnceId] = useState<string | null>(null);

  // In-chat search
  const [showSearch, setShowSearch] = useState(false);
  const [inChatQuery, setInChatQuery] = useState('');
  const [searchMatchIdx, setSearchMatchIdx] = useState(0);

  // Pinned bar cycling & scroll-to-message flash
  const [pinnedCycleIdx, setPinnedCycleIdx] = useState(0);
  const [flashedMsgId, setFlashedMsgId] = useState<string | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Clock tick for live burn countdowns and time-locked capsules
  const [nowTick, setNowTick] = useState(() => Date.now());

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const createdUrlsRef = useRef<Record<string, string>>({});
  const messageNodeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const typingTimeoutRef = useRef<number | null>(null);
  const lastTypingSentRef = useRef<number>(0);

  const hasTimersOrCapsules = useMemo(
    () =>
      messages.some(
        (m) => (m.expiresAt && m.expiresAt > nowTick) || (m.unlockAt && m.unlockAt > nowTick)
      ),
    [messages, nowTick]
  );

  useEffect(() => {
    if (!hasTimersOrCapsules) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasTimersOrCapsules]);

  // Destroy active View-Once secret whenever the pointer is released anywhere on screen
  useEffect(() => {
    if (!holdingViewOnceId) return;
    const activeId = holdingViewOnceId;
    const release = () => {
      setHoldingViewOnceId(null);
      void onConsumeViewOnce(activeId);
    };
    window.addEventListener('pointerup', release, { once: true });
    window.addEventListener('pointercancel', release, { once: true });
    window.addEventListener('blur', release, { once: true });
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', release);
    };
  }, [holdingViewOnceId, onConsumeViewOnce]);

  // Reset transient per-thread state when switching threads
  useEffect(() => {
    setViewerImage(null);
    setReplyTo(null);
    setEditingMsg(null);
    setActionSheetMsg(null);
    setInfoModalMsg(null);
    setShowPollCreator(false);
    setShowToolsBar(false);
    setShowBurnPicker(false);
    setShowSearch(false);
    setInChatQuery('');
    setRecordingVoice(false);
    setSilentMode(false);
    setViewOnceMode(false);
    setTimingMode('none');
    setPinnedCycleIdx(0);
    setHoldingViewOnceId(null);
  }, [threadId]);

  const pinnedMessages = useMemo(
    () => messages.filter((m) => m.pinned && !m.deleted),
    [messages]
  );

  const searchMatches = useMemo(() => {
    const q = inChatQuery.trim().toLowerCase();
    if (!q) return [];
    return messages
      .filter(
        (m) =>
          !m.deleted &&
          !(m.viewOnce && m.viewOnceConsumed) &&
          !(m.unlockAt && m.unlockAt > nowTick) &&
          (m.text.toLowerCase().includes(q) ||
            (m.media?.fileName.toLowerCase().includes(q) ?? false) ||
            (m.poll?.question.toLowerCase().includes(q) ?? false))
      )
      .map((m) => m.id);
  }, [messages, inChatQuery, nowTick]);

  const jumpToMessage = (messageId: string) => {
    const node = messageNodeRefs.current[messageId];
    if (node) {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setFlashedMsgId(messageId);
      window.setTimeout(() => setFlashedMsgId((prev) => (prev === messageId ? null : prev)), 1500);
    }
  };

  useEffect(() => {
    if (jumpToMessageId) {
      window.setTimeout(() => {
        jumpToMessage(jumpToMessageId);
        onClearJumpTarget?.();
      }, 120);
    }
  }, [jumpToMessageId, onClearJumpTarget]);

  useEffect(() => {
    if (searchMatches.length > 0) {
      const safeIdx = Math.min(searchMatchIdx, searchMatches.length - 1);
      jumpToMessage(searchMatches[safeIdx]);
    }
  }, [searchMatches.length, searchMatchIdx]);

  useEffect(() => {
    if (!showScrollBottom) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, threadId]);

  // Revoke object URLs on unmount
  useEffect(() => {
    const urlsMap = createdUrlsRef.current;
    return () => {
      for (const url of Object.values(urlsMap)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  // Load local encrypted media blobs
  useEffect(() => {
    let active = true;
    const needed = messages.filter(
      (m) =>
        (m.kind === 'media' || m.kind === 'voice') &&
        m.media &&
        !m.viewOnceConsumed &&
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
          const mime = resolveMediaMimeType(
            blob.mimeType || m.media.mimeType,
            blob.fileName || m.media.fileName
          );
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

  // Group @mentions autocomplete detection
  const mentionSuggestions = useMemo(() => {
    if (target.kind !== 'group') return [];
    const match = draft.match(/(?:^|\s)@([a-zA-Z0-9._-]*)$/);
    if (!match) return [];
    const q = match[1].toLowerCase();
    return target.group.members
      .filter(
        (m) =>
          m.userId !== currentUserId &&
          (m.handle.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q))
      )
      .slice(0, 5);
  }, [draft, target, currentUserId]);

  const insertMention = (handle: string) => {
    const replaced = draft.replace(/(^|\s)@[a-zA-Z0-9._-]*$/, `$1@${handle} `);
    onDraftChange(replaced);
    inputRef.current?.focus();
  };

  const handleInputChange = (value: string) => {
    onDraftChange(value);
    if (target.kind === 'saved_vault') return;
    const now = Date.now();
    if (value.trim() && now - lastTypingSentRef.current > 2500) {
      lastTypingSentRef.current = now;
      onNotifyTyping(true);
    }
    if (typingTimeoutRef.current !== null) window.clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = window.setTimeout(() => {
      onNotifyTyping(false);
    }, 3200);
  };

  const buildCurrentSendOpts = (): SendMessageOptions => {
    const opts: SendMessageOptions = {
      replyTo: replyTo || undefined,
      silent: silentMode || undefined,
      viewOnce: viewOnceMode || undefined,
      burnAfterSec: defaultBurnSec > 0 ? defaultBurnSec : undefined,
    };
    if (timingMode === 'capsule') {
      opts.unlockAt = Date.now() + timingMinutes * 60_000;
    }
    if (target.kind === 'group') {
      const mentioned = Array.from(draft.matchAll(/@([a-zA-Z0-9._-]{2,30})/g)).map((m) =>
        m[1].toLowerCase()
      );
      if (mentioned.length > 0) opts.mentions = mentioned;
    }
    return opts;
  };

  const resetComposerModifiers = () => {
    setReplyTo(null);
    setEditingMsg(null);
    setSilentMode(false);
    setViewOnceMode(false);
    setTimingMode('none');
    setShowToolsBar(false);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;

    if (editingMsg) {
      setSending(true);
      try {
        await onEditMessage(editingMsg.id, text);
        onDraftChange('');
        setEditingMsg(null);
      } finally {
        setSending(false);
      }
      return;
    }

    const opts = buildCurrentSendOpts();
    onDraftChange('');
    setSending(true);
    onNotifyTyping(false);
    try {
      if (timingMode === 'schedule' && target.kind !== 'saved_vault') {
        await onScheduleMessage({
          text,
          sendAt: Date.now() + timingMinutes * 60_000,
          opts,
        });
      } else {
        await onSendText(text, opts);
      }
      resetComposerModifiers();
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
      await onSendFile(file, buildCurrentSendOpts());
      resetComposerModifiers();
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

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distFromBottom > 260);
  };

  const headerTitle =
    target.kind === 'saved_vault'
      ? 'Saved Vault'
      : target.kind === 'group'
        ? target.group.name
        : target.contact.displayName;

  const headerSubtitle = typingLabel
    ? typingLabel
    : target.kind === 'saved_vault'
      ? 'Note to self · Encrypted locally'
      : target.kind === 'group'
        ? `${target.group.members.length} members · Epoch ${target.group.epoch}${
            defaultBurnSec > 0 ? ` · Burn ${formatBurnDurationLabel(defaultBurnSec)}` : ''
          }`
        : `@${target.contact.handle}${
            defaultBurnSec > 0 ? ` · Burn ${formatBurnDurationLabel(defaultBurnSec)}` : ''
          }`;

  const activePinned =
    pinnedMessages.length > 0
      ? pinnedMessages[pinnedCycleIdx % pinnedMessages.length]
      : null;

  return (
    <div className="flex flex-col h-full bg-[#090B0E] relative">
      {/* Compact 56px Header — Zero Calling Buttons */}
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
            onClick={onInspectHeaderInfo}
            disabled={target.kind === 'saved_vault'}
            className={`flex items-center gap-3 min-w-0 text-left py-1 rounded-xl px-1.5 transition-colors ${
              target.kind === 'saved_vault'
                ? 'cursor-default'
                : 'hover:bg-[#171C24]/70 cursor-pointer'
            }`}
          >
            {target.kind === 'saved_vault' ? (
              <div className="w-9 h-9 rounded-full bg-[#E2A43B]/15 border border-[#E2A43B]/40 flex items-center justify-center shrink-0">
                <Bookmark className="w-4 h-4 text-[#E2A43B]" />
              </div>
            ) : target.kind === 'group' ? (
              <div className="w-9 h-9 rounded-full bg-[#171C24] border border-[#232A35] flex items-center justify-center shrink-0">
                <Users className="w-4 h-4 text-[#E2A43B]" />
              </div>
            ) : (
              <Avatar
                name={target.contact.displayName}
                avatarDataUrl={target.contact.avatarDataUrl}
                size="sm"
              />
            )}

            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold text-[#F3F5F8] truncate">{headerTitle}</span>
                {target.kind === 'contact' && target.contact.verified && (
                  <ShieldCheck className="w-3.5 h-3.5 text-[#34C77B] shrink-0" />
                )}
              </div>
              <div
                className={`text-[11px] truncate ${
                  typingLabel ? 'text-[#E2A43B] font-medium' : 'text-[#8C96A6]'
                }`}
              >
                {headerSubtitle}
              </div>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setShowSearch((v) => !v);
              setInChatQuery('');
              setSearchMatchIdx(0);
            }}
            className={`min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center transition-colors cursor-pointer ${
              showSearch ? 'text-[#E2A43B] bg-[#171C24]' : 'text-[#8C96A6] hover:text-[#F3F5F8]'
            }`}
            aria-label="Search in chat"
            title="Search in chat"
          >
            <Search className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => setShowBurnPicker((v) => !v)}
            className={`min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center transition-colors cursor-pointer ${
              defaultBurnSec > 0 || showBurnPicker
                ? 'text-[#E2A43B]'
                : 'text-[#8C96A6] hover:text-[#F3F5F8]'
            }`}
            aria-label="Disappearing messages timer"
            title={`Disappearing timer: ${formatBurnDurationLabel(defaultBurnSec)}`}
          >
            <Flame className="w-5 h-5" />
          </button>

          {target.kind !== 'saved_vault' && (
            <button
              type="button"
              onClick={onInspectHeaderInfo}
              className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#8C96A6] hover:text-[#F3F5F8] transition-colors cursor-pointer"
              aria-label={target.kind === 'group' ? 'Group info' : 'Verify safety number'}
              title={target.kind === 'group' ? 'Group info & members' : 'Verify Safety Number'}
            >
              {target.kind === 'group' ? (
                <Users className="w-5 h-5" />
              ) : (
                <ShieldCheck className="w-5 h-5" />
              )}
            </button>
          )}
        </div>
      </header>

      {/* Optional Burn Timer Quick Bar */}
      {showBurnPicker && (
        <div className="px-4 py-2.5 bg-[#11151B] border-b border-[#232A35] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 text-[#C8D0DC]">
            <Flame className="w-3.5 h-3.5 text-[#E2A43B]" />
            <span>Disappear after reading:</span>
          </div>
          <div className="flex items-center gap-1">
            {BURN_OPTIONS.map((opt) => (
              <button
                key={opt.sec}
                type="button"
                onClick={async () => {
                  await onSetBurnTimer(opt.sec);
                  setShowBurnPicker(false);
                }}
                className={`min-h-[32px] px-2.5 rounded-lg font-mono text-[11px] transition-colors cursor-pointer ${
                  defaultBurnSec === opt.sec
                    ? 'bg-[#E2A43B] text-[#090B0E] font-semibold'
                    : 'bg-[#171C24] text-[#C8D0DC] hover:text-[#F3F5F8]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Optional In-Chat Search Bar */}
      {showSearch && (
        <div className="px-4 py-2 bg-[#11151B] border-b border-[#232A35] flex items-center gap-2">
          <Search className="w-4 h-4 text-[#8C96A6] shrink-0" />
          <input
            type="search"
            autoFocus
            value={inChatQuery}
            onChange={(e) => {
              setInChatQuery(e.target.value);
              setSearchMatchIdx(0);
            }}
            placeholder="Find in this conversation..."
            className="flex-1 bg-transparent outline-none text-xs text-[#F3F5F8] placeholder:text-[#5B6575]"
          />
          {inChatQuery.trim() && (
            <span className="text-[11px] font-mono tabular-nums text-[#8C96A6] shrink-0">
              {searchMatches.length === 0
                ? '0 matches'
                : `${(searchMatchIdx % searchMatches.length) + 1} of ${searchMatches.length}`}
            </span>
          )}
          {searchMatches.length > 1 && (
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() =>
                  setSearchMatchIdx(
                    (i) => (i - 1 + searchMatches.length) % searchMatches.length
                  )
                }
                className="p-1.5 rounded-lg hover:bg-[#171C24] text-[#C8D0DC] cursor-pointer"
                aria-label="Previous match"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setSearchMatchIdx((i) => (i + 1) % searchMatches.length)}
                className="p-1.5 rounded-lg hover:bg-[#171C24] text-[#C8D0DC] cursor-pointer"
                aria-label="Next match"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setShowSearch(false);
              setInChatQuery('');
            }}
            className="p-1.5 rounded-lg hover:bg-[#171C24] text-[#8C96A6] cursor-pointer"
            aria-label="Close search"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Pinned Messages Bar (up to 3 pinned items) */}
      {activePinned && (
        <button
          type="button"
          onClick={() => {
            jumpToMessage(activePinned.id);
            if (pinnedMessages.length > 1) {
              setPinnedCycleIdx((i) => (i + 1) % pinnedMessages.length);
            }
          }}
          className="px-4 py-2 bg-[#11151B]/90 hover:bg-[#171C24] border-b border-[#232A35] flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Pin className="w-3.5 h-3.5 text-[#E2A43B] shrink-0" />
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[#E2A43B]">
                Pinned{pinnedMessages.length > 1 ? ` · ${(pinnedCycleIdx % pinnedMessages.length) + 1}/${pinnedMessages.length}` : ''}
              </div>
              <div className="text-xs text-[#C8D0DC] truncate">
                {activePinned.text || activePinned.media?.fileName || 'Pinned message'}
              </div>
            </div>
          </div>
          <span className="text-[11px] text-[#8C96A6] shrink-0">Jump</span>
        </button>
      )}

      {/* Safety Number Changed Alert */}
      {target.kind === 'contact' && target.contact.keyChangedWarning && (
        <button
          type="button"
          onClick={onInspectHeaderInfo}
          className="px-4 py-2.5 bg-[#E85D5D]/10 border-b border-[#E85D5D]/30 text-xs text-[#F8A5A5] flex items-center gap-2 text-left cursor-pointer"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{target.contact.displayName}&apos;s security code changed. Tap to verify.</span>
        </button>
      )}

      {/* Scheduled Outbox Pending Strip */}
      {scheduledMessages.length > 0 && (
        <div className="px-4 py-2 bg-[#171C24]/90 border-b border-[#232A35] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0 text-[#C8D0DC]">
            <Clock className="w-3.5 h-3.5 text-[#E2A43B] shrink-0" />
            <span className="truncate">
              {scheduledMessages.length} scheduled:{' '}
              <span className="text-[#F3F5F8]">&ldquo;{scheduledMessages[0].text}&rdquo;</span> at{' '}
              <span className="font-mono tabular-nums">
                {formatTime(scheduledMessages[0].sendAt)}
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => void onCancelScheduled(scheduledMessages[0].id)}
            className="text-[11px] text-[#F8A5A5] hover:underline shrink-0 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Scrollable Message Stream */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-2.5"
      >
        <div className="max-w-xs mx-auto my-2 py-2 px-3 rounded-xl bg-[#11151B] border border-[#232A35] text-center">
          <div className="flex items-center justify-center gap-1.5 text-[11px] text-[#8C96A6]">
            <Lock className="w-3 h-3 text-[#E2A43B]" />
            <span>
              {target.kind === 'saved_vault'
                ? 'Private notes encrypted locally with your non-exportable vault key.'
                : target.kind === 'group'
                  ? 'Group messages are post-quantum encrypted across all relays.'
                  : 'Messages and voice notes are post-quantum end-to-end encrypted.'}
            </span>
          </div>
        </div>

        {messages.map((msg, idx) => {
          const prevMsg = idx > 0 ? messages[idx - 1] : null;
          const showDateDivider =
            !prevMsg ||
            new Date(prevMsg.timestamp).toDateString() !== new Date(msg.timestamp).toDateString();

          if (msg.kind === 'system') {
            return (
              <React.Fragment key={msg.id}>
                {showDateDivider && (
                  <div className="py-2 text-center text-[11px] font-medium text-[#8C96A6]">
                    {formatDateDivider(msg.timestamp)}
                  </div>
                )}
                <div className="py-1 text-center">
                  <span className="inline-block px-3 py-1 rounded-lg bg-[#11151B] border border-[#232A35] text-[11px] text-[#8C96A6]">
                    {msg.text}
                  </span>
                </div>
              </React.Fragment>
            );
          }

          const isMe = msg.direction === 'outgoing';
          const media = msg.media;
          const localUrl = media ? localMediaUrls[media.fileId] : undefined;
          const pct = mediaProgress[msg.id];
          const mediaError = mediaErrors[msg.id];
          const isImage = Boolean(media && isImageMedia(media.mimeType, media.fileName));
          const isAudio = Boolean(
            media && (msg.kind === 'voice' || isAudioMedia(media.mimeType, media.fileName))
          );
          const isVideo = Boolean(media && isVideoMedia(media.mimeType, media.fileName));
          const isReadyLocally = Boolean(
            media && (isMe || media.transferState === 'downloaded') && localUrl
          );
          const isTimeLocked = Boolean(msg.unlockAt && msg.unlockAt > nowTick);
          const isViewOnceActive = Boolean(msg.viewOnce && !msg.viewOnceConsumed && !isMe);
          const isHolding = holdingViewOnceId === msg.id;
          const burnRemainingMs = msg.expiresAt ? msg.expiresAt - nowTick : null;
          const isFlashed = flashedMsgId === msg.id;
          const reactionEntries = Object.entries(msg.reactions || {}).filter(
            ([, users]) => users.length > 0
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
            <React.Fragment key={msg.id}>
              {showDateDivider && (
                <div className="py-2 text-center text-[11px] font-medium text-[#8C96A6]">
                  {formatDateDivider(msg.timestamp)}
                </div>
              )}

              <div
                ref={(el) => {
                  messageNodeRefs.current[msg.id] = el;
                }}
                className={`group flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
              >
                <div className={`flex items-end gap-1.5 max-w-[90%] sm:max-w-[74%] ${isMe ? 'flex-row-reverse' : 'flex-row'}`}>
                  <div
                    onDoubleClick={() => setActionSheetMsg(msg)}
                    className={`rounded-2xl px-3.5 py-2.5 space-y-1.5 transition-all ${
                      isMe
                        ? 'bg-[#221D14] border border-[#E2A43B]/30 text-[#F3F5F8] rounded-br-md'
                        : 'bg-[#171C24] border border-[#232A35] text-[#F3F5F8] rounded-bl-md'
                    } ${isFlashed ? 'ring-2 ring-[#E2A43B]' : ''}`}
                  >
                    {/* Group Sender Name */}
                    {target.kind === 'group' && !isMe && msg.senderDisplayName && (
                      <div className="text-[11px] font-semibold text-[#E2A43B]">
                        {msg.senderDisplayName}
                      </div>
                    )}

                    {/* Forwarded label */}
                    {msg.forwarded && !msg.deleted && (
                      <div className="text-[11px] text-[#8C96A6] italic">Forwarded</div>
                    )}

                    {/* Quoted Reply Preview */}
                    {msg.replyTo && !msg.deleted && (
                      <button
                        type="button"
                        onClick={() => jumpToMessage(msg.replyTo!.messageId)}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[#090B0E]/75 border border-[#232A35] hover:border-[#E2A43B]/45 text-left transition-colors cursor-pointer"
                      >
                        <div className="text-[11px] font-semibold text-[#E2A43B] truncate">
                          {msg.replyTo.senderName}
                        </div>
                        <div className="text-xs text-[#8C96A6] truncate">{msg.replyTo.preview}</div>
                      </button>
                    )}

                    {/* Deleted Tombstone */}
                    {msg.deleted ? (
                      <div className="text-sm italic text-[#8C96A6]">
                        This message was cryptographically deleted.
                      </div>
                    ) : msg.viewOnce && msg.viewOnceConsumed ? (
                      /* View-Once Consumed */
                      <div className="flex items-center gap-2 text-xs italic text-[#8C96A6] py-0.5">
                        <Eye className="w-3.5 h-3.5" />
                        <span>View-once secret opened &amp; destroyed</span>
                      </div>
                    ) : isTimeLocked ? (
                      /* Time-Locked Dead-Drop Capsule */
                      <div className="min-w-[210px] p-3 rounded-xl bg-[#090B0E]/85 border border-[#E2A43B]/35 space-y-1.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#E2A43B]">
                          <Hourglass className="w-3.5 h-3.5" />
                          <span>Time-Locked Capsule</span>
                        </div>
                        <div className="text-xs text-[#C8D0DC]">
                          Unlocks in{' '}
                          <span className="font-mono tabular-nums text-[#F3F5F8]">
                            {formatCountdown((msg.unlockAt || 0) - nowTick)}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#8C96A6]">
                          Sealed until {formatTime(msg.unlockAt || 0)}
                        </div>
                      </div>
                    ) : isViewOnceActive && !isHolding ? (
                      /* View-Once Hold-to-Reveal Scrim */
                      <button
                        type="button"
                        onPointerDown={() => {
                          if ((msg.kind === 'media' || msg.kind === 'voice') && media && !isReadyLocally) {
                            void onRequestMedia(msg, true);
                            return;
                          }
                          setHoldingViewOnceId(msg.id);
                        }}
                        onPointerUp={() => {
                          if (holdingViewOnceId === msg.id) {
                            setHoldingViewOnceId(null);
                            void onConsumeViewOnce(msg.id);
                          }
                        }}
                        onPointerLeave={() => {
                          if (holdingViewOnceId === msg.id) {
                            setHoldingViewOnceId(null);
                            void onConsumeViewOnce(msg.id);
                          }
                        }}
                        onPointerCancel={() => {
                          if (holdingViewOnceId === msg.id) {
                            setHoldingViewOnceId(null);
                            void onConsumeViewOnce(msg.id);
                          }
                        }}
                        className="min-w-[210px] p-3 rounded-xl bg-[#090B0E]/85 border border-[#E2A43B]/45 hover:border-[#E2A43B] flex items-center gap-3 text-left select-none cursor-pointer"
                      >
                        <div className="w-9 h-9 rounded-full bg-[#E2A43B]/15 flex items-center justify-center shrink-0">
                          <Eye className="w-4 h-4 text-[#E2A43B]" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#F3F5F8]">
                            View-Once {msg.kind === 'media' ? 'Media' : 'Secret'}
                          </div>
                          <div className="text-[11px] text-[#8C96A6]">
                            {(msg.kind === 'media' || msg.kind === 'voice') && !isReadyLocally
                              ? 'Tap to download, then press & hold to reveal'
                              : 'Press & hold to reveal · destroys on release'}
                          </div>
                        </div>
                      </button>
                    ) : (
                      /* Normal or Currently-Held View-Once Content */
                      <div
                        onPointerUp={() => {
                          if (isViewOnceActive && isHolding) {
                            setHoldingViewOnceId(null);
                            void onConsumeViewOnce(msg.id);
                          }
                        }}
                        onPointerLeave={() => {
                          if (isViewOnceActive && isHolding) {
                            setHoldingViewOnceId(null);
                            void onConsumeViewOnce(msg.id);
                          }
                        }}
                        className={isHolding ? 'select-none' : undefined}
                      >
                        {msg.viewOnce && isMe && (
                          <div className="text-[11px] text-[#E2A43B] flex items-center gap-1 mb-1">
                            <Eye className="w-3 h-3" />
                            <span>View-once secret sent</span>
                          </div>
                        )}

                        {msg.kind === 'poll' && msg.poll && (
                          <PollCard
                            poll={msg.poll}
                            currentUserId={currentUserId}
                            onVote={(optIds) => void onVotePoll(msg.id, optIds)}
                            onClosePoll={() => void onClosePoll(msg.id)}
                          />
                        )}

                        {(msg.kind === 'media' || msg.kind === 'voice') && media && (
                          <div className="space-y-2">
                            {isImage && isReadyLocally && localUrl ? (
                              <div className="space-y-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    !msg.viewOnce &&
                                    setViewerImage({
                                      fileId: media.fileId,
                                      fileName: media.fileName,
                                      mimeType: media.mimeType,
                                      size: media.size,
                                      url: localUrl,
                                    })
                                  }
                                  className="group/img relative block rounded-xl overflow-hidden border border-[#232A35] focus:outline-none focus:ring-2 focus:ring-[#E2A43B] cursor-pointer"
                                  aria-label={`View image ${media.fileName}`}
                                >
                                  <img
                                    src={localUrl}
                                    alt={media.fileName}
                                    referrerPolicy="no-referrer"
                                    className="max-h-72 w-auto max-w-full object-cover"
                                  />
                                  {!msg.viewOnce && (
                                    <span className="absolute bottom-2 right-2 w-8 h-8 rounded-lg bg-[#090B0E]/75 backdrop-blur-sm border border-[#232A35] flex items-center justify-center text-[#F3F5F8] opacity-85 group-hover/img:opacity-100">
                                      <Maximize2 className="w-4 h-4" />
                                    </span>
                                  )}
                                </button>
                                {!msg.viewOnce && (
                                  <div className="flex items-center justify-between gap-2 text-[11px] text-[#8C96A6]">
                                    <span className="truncate">{media.fileName}</span>
                                    <span className="shrink-0 tabular-nums">
                                      {formatMediaBytes(media.size)}
                                    </span>
                                  </div>
                                )}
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
                              <AudioMessagePlayer
                                src={localUrl}
                                fileName={media.fileName}
                                size={media.size}
                                voiceMeta={media.voiceMeta}
                                compact={Boolean(media.voiceMeta)}
                                onOpenWith={
                                  msg.viewOnce
                                    ? undefined
                                    : async () => {
                                        await handleOpenWithFile(
                                          media.fileId,
                                          media.fileName,
                                          media.mimeType
                                        );
                                      }
                                }
                                onSave={
                                  msg.viewOnce
                                    ? undefined
                                    : async () => {
                                        await handleSaveFile(
                                          media.fileId,
                                          media.fileName,
                                          media.mimeType
                                        );
                                      }
                                }
                              />
                            ) : isVideo && isReadyLocally && localUrl ? (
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
                                        void handleSaveFile(
                                          media.fileId,
                                          media.fileName,
                                          media.mimeType
                                        )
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
                                      void handleOpenWithFile(
                                        media.fileId,
                                        media.fileName,
                                        media.mimeType
                                      )
                                    }
                                    className="flex-1 min-h-[40px] px-3 rounded-lg bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5" />
                                    <span>Open With</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleSaveFile(
                                        media.fileId,
                                        media.fileName,
                                        media.mimeType
                                      )
                                    }
                                    className="min-h-[40px] px-3.5 rounded-lg bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-xs font-medium text-[#F3F5F8] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                  >
                                    <Download className="w-3.5 h-3.5 text-[#8C96A6]" />
                                    <span>Save</span>
                                  </button>
                                </div>
                              </div>
                            ) : (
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
                                    {media.voiceMeta ? 'Voice note' : media.fileName}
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
                          (msg.kind === 'media' && msg.text && msg.text !== media?.fileName)) && (
                          <RichMessageText
                            text={msg.text}
                            checklistState={msg.checklistState}
                            onToggleChecklist={(itemIdx, checked) =>
                              void onToggleChecklist(msg.id, itemIdx, checked)
                            }
                            highlightQuery={showSearch ? inChatQuery : undefined}
                          />
                        )}
                      </div>
                    )}

                    {/* Clean Unboxed Metadata Footer */}
                    <div className="flex items-center justify-end gap-1.5 text-[11px] text-[#8C96A6] tabular-nums flex-wrap">
                      {msg.pinned && <Pin className="w-3 h-3 text-[#E2A43B]" />}
                      {msg.starred && (
                        <Star className="w-3 h-3 text-[#E2A43B] fill-[#E2A43B]" />
                      )}
                      {msg.silent && <BellOff className="w-3 h-3 text-[#8C96A6]" />}
                      {burnRemainingMs !== null && burnRemainingMs > 0 && (
                        <span className="font-mono text-[#E2A43B] inline-flex items-center gap-0.5">
                          <Flame className="w-3 h-3" />
                          {formatCountdown(burnRemainingMs)}
                        </span>
                      )}
                      {!burnRemainingMs && msg.burnAfterSec && msg.burnAfterSec > 0 && !msg.deleted && (
                        <span className="font-mono text-[#8C96A6] inline-flex items-center gap-0.5">
                          <Flame className="w-3 h-3" />
                          {formatBurnDurationLabel(msg.burnAfterSec)}
                        </span>
                      )}
                      {msg.editedAt && !msg.deleted && <span>edited</span>}
                      <span>{formatTime(msg.timestamp)}</span>
                      {isMe && target.kind !== 'saved_vault' && (
                        <span className="inline-flex items-center">
                          {msg.status === 'queued' && (
                            <Clock className="w-3.5 h-3.5 text-[#8C96A6]" />
                          )}
                          {msg.status === 'stored' && (
                            <Check className="w-3.5 h-3.5 text-[#8C96A6]" />
                          )}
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

                  {/* Subtle Message Actions Trigger */}
                  <button
                    type="button"
                    onClick={() => setActionSheetMsg(msg)}
                    className="min-h-[34px] min-w-[34px] rounded-lg opacity-60 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 hover:bg-[#171C24] text-[#8C96A6] hover:text-[#F3F5F8] flex items-center justify-center shrink-0 transition-opacity cursor-pointer"
                    aria-label="Message actions"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                </div>

                {/* Unboxed Inline Emoji Reactions */}
                {reactionEntries.length > 0 && !msg.deleted && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-1 px-1">
                    {reactionEntries.map(([emoji, users]) => {
                      const reactedByMe = users.includes(currentUserId);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => void onReact(msg.id, emoji)}
                          className={`px-2 py-0.5 rounded-lg text-xs inline-flex items-center gap-1 border transition-colors cursor-pointer ${
                            reactedByMe
                              ? 'bg-[#221D14] border-[#E2A43B]/50 text-[#F3F5F8]'
                              : 'bg-[#11151B] border-[#232A35] text-[#C8D0DC] hover:border-[#344052]'
                          }`}
                        >
                          <span>{emoji}</span>
                          {users.length > 1 && (
                            <span className="font-mono text-[10px] tabular-nums text-[#8C96A6]">
                              {users.length}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </React.Fragment>
          );
        })}

        {typingLabel && (
          <div className="flex justify-start">
            <div className="px-3.5 py-2 rounded-2xl rounded-bl-md bg-[#171C24] border border-[#232A35] text-xs text-[#8C96A6] inline-flex items-center gap-2">
              <span className="inline-flex gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-[#E2A43B] animate-bounce [animation-delay:0ms]" />
                <span className="w-1.5 h-1.5 rounded-full bg-[#E2A43B] animate-bounce [animation-delay:150ms]" />
                <span className="w-1.5 h-1.5 rounded-full bg-[#E2A43B] animate-bounce [animation-delay:300ms]" />
              </span>
              <span>{typingLabel}</span>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Scroll-to-bottom Jump Chevron */}
      {showScrollBottom && (
        <button
          type="button"
          onClick={() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' })}
          className="absolute right-5 bottom-24 z-20 w-10 h-10 rounded-full bg-[#171C24] border border-[#232A35] hover:border-[#E2A43B]/60 text-[#E2A43B] shadow-lg flex items-center justify-center cursor-pointer"
          aria-label="Jump to latest message"
        >
          <ArrowDown className="w-4 h-4" />
        </button>
      )}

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

      {/* Group @mention Autocomplete Bar */}
      {mentionSuggestions.length > 0 && (
        <div className="px-4 py-2 bg-[#11151B] border-t border-[#232A35] flex items-center gap-2 overflow-x-auto">
          <span className="text-[11px] text-[#8C96A6] shrink-0">Mention:</span>
          {mentionSuggestions.map((m) => (
            <button
              key={m.userId}
              type="button"
              onClick={() => insertMention(m.handle)}
              className="min-h-[34px] px-2.5 rounded-lg bg-[#171C24] hover:bg-[#221D14] border border-[#232A35] hover:border-[#E2A43B]/50 text-xs text-[#F3F5F8] shrink-0 cursor-pointer"
            >
              <span className="font-medium">{m.displayName}</span>{' '}
              <span className="font-mono text-[11px] text-[#E2A43B]">@{m.handle}</span>
            </button>
          ))}
        </div>
      )}

      {/* Reply or Edit Context Banner */}
      {(replyTo || editingMsg) && (
        <div className="px-4 py-2 bg-[#11151B] border-t border-[#232A35] flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Reply className="w-4 h-4 text-[#E2A43B] shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold text-[#E2A43B]">
                {editingMsg ? 'Editing message' : `Replying to ${replyTo?.senderName}`}
              </div>
              <div className="text-[#8C96A6] truncate">
                {editingMsg ? editingMsg.text : replyTo?.preview}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setReplyTo(null);
              if (editingMsg) {
                setEditingMsg(null);
                onDraftChange('');
              }
            }}
            className="p-1.5 rounded-lg hover:bg-[#171C24] text-[#8C96A6] cursor-pointer"
            aria-label="Cancel reply or edit"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Expandable Composer Tools Tray (Poll, Whisper, View-Once, Time-Lock, Formatting) */}
      {showToolsBar && (
        <div className="px-3 sm:px-5 py-2.5 bg-[#11151B] border-t border-[#232A35] space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={preparingFile}
              className="min-h-[36px] px-3 rounded-xl bg-[#171C24] border border-[#232A35] text-[#F3F5F8] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Paperclip className="w-3.5 h-3.5 text-[#E2A43B]" />
              <span>File / Photo</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShowToolsBar(false);
                setShowPollCreator(true);
              }}
              className="min-h-[36px] px-3 rounded-xl bg-[#171C24] border border-[#232A35] text-[#F3F5F8] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <BarChart3 className="w-3.5 h-3.5 text-[#E2A43B]" />
              <span>Encrypted Poll</span>
            </button>

            <button
              type="button"
              onClick={() => setSilentMode((v) => !v)}
              className={`min-h-[36px] px-3 rounded-xl border inline-flex items-center gap-1.5 cursor-pointer ${
                silentMode
                  ? 'bg-[#221D14] border-[#E2A43B]/60 text-[#E2A43B]'
                  : 'bg-[#171C24] border-[#232A35] text-[#C8D0DC]'
              }`}
            >
              <BellOff className="w-3.5 h-3.5" />
              <span>Whisper</span>
            </button>

            <button
              type="button"
              onClick={() => setViewOnceMode((v) => !v)}
              className={`min-h-[36px] px-3 rounded-xl border inline-flex items-center gap-1.5 cursor-pointer ${
                viewOnceMode
                  ? 'bg-[#221D14] border-[#E2A43B]/60 text-[#E2A43B]'
                  : 'bg-[#171C24] border-[#232A35] text-[#C8D0DC]'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>View Once</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setTimingMode((m) =>
                  m === 'none' ? 'capsule' : m === 'capsule' ? 'schedule' : 'none'
                )
              }
              className={`min-h-[36px] px-3 rounded-xl border inline-flex items-center gap-1.5 cursor-pointer ${
                timingMode !== 'none'
                  ? 'bg-[#221D14] border-[#E2A43B]/60 text-[#E2A43B]'
                  : 'bg-[#171C24] border-[#232A35] text-[#C8D0DC]'
              }`}
            >
              <Timer className="w-3.5 h-3.5" />
              <span>
                {timingMode === 'none'
                  ? 'Time-Lock'
                  : timingMode === 'capsule'
                    ? 'Dead-Drop Capsule'
                    : 'Scheduled Send'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                onDraftChange(`${draft}${draft && !draft.endsWith('\n') ? '\n' : ''}- [ ] `);
                inputRef.current?.focus();
              }}
              className="min-h-[36px] px-2.5 rounded-xl bg-[#171C24] border border-[#232A35] text-[#C8D0DC] hover:text-[#F3F5F8] cursor-pointer"
            >
              Checklist
            </button>

            <button
              type="button"
              onClick={() => {
                onDraftChange(`${draft}||secret||`);
                inputRef.current?.focus();
              }}
              className="min-h-[36px] px-2.5 rounded-xl bg-[#171C24] border border-[#232A35] text-[#C8D0DC] hover:text-[#F3F5F8] cursor-pointer"
            >
              ||Spoiler||
            </button>

            <button
              type="button"
              onClick={() => {
                onDraftChange(`${draft}${draft ? '\n' : ''}\`\`\`ts\n\n\`\`\``);
                inputRef.current?.focus();
              }}
              className="min-h-[36px] px-2.5 rounded-xl bg-[#171C24] border border-[#232A35] text-[#C8D0DC] hover:text-[#F3F5F8] font-mono cursor-pointer"
            >
              Code
            </button>
          </div>

          {timingMode !== 'none' && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[#8C96A6]">
              <span>
                {timingMode === 'capsule'
                  ? 'Recipient sees sealed countdown until:'
                  : 'Hold locally and auto-send in:'}
              </span>
              {[1, 5, 30, 60].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => setTimingMinutes(mins)}
                  className={`px-2 py-1 rounded-lg font-mono cursor-pointer ${
                    timingMinutes === mins
                      ? 'bg-[#E2A43B] text-[#090B0E] font-semibold'
                      : 'bg-[#090B0E] border border-[#232A35] text-[#C8D0DC]'
                  }`}
                >
                  {mins < 60 ? `+${mins}m` : '+1h'}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Active Modifiers Notice (when tray is collapsed) */}
      {!showToolsBar && (silentMode || viewOnceMode || timingMode !== 'none') && (
        <div className="px-4 py-1.5 bg-[#11151B] border-t border-[#232A35] flex items-center justify-between text-[11px] text-[#E2A43B]">
          <span>
            {[
              silentMode ? 'Silent Whisper' : null,
              viewOnceMode ? 'View-Once Secret' : null,
              timingMode === 'capsule'
                ? `Dead-Drop Capsule (+${timingMinutes}m)`
                : timingMode === 'schedule'
                  ? `Scheduled (+${timingMinutes}m)`
                  : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <button
            type="button"
            onClick={() => {
              setSilentMode(false);
              setViewOnceMode(false);
              setTimingMode('none');
            }}
            className="text-[#8C96A6] hover:text-[#F3F5F8] cursor-pointer"
          >
            Clear
          </button>
        </div>
      )}

      {/* Composer Bar */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 px-3 sm:px-5 py-2.5 pb-safe border-t border-[#232A35] bg-[#11151B] flex items-end gap-2"
      >
        <input ref={fileInputRef} type="file" onChange={handleFileChange} className="hidden" />

        {recordingVoice ? (
          <VoiceNoteRecorder
            onCancel={() => setRecordingVoice(false)}
            onSendVoiceNote={async (blob, mime, meta) => {
              await onSendVoiceNote(blob, mime, meta, buildCurrentSendOpts());
              setRecordingVoice(false);
              resetComposerModifiers();
            }}
          />
        ) : (
          <>
            <button
              type="button"
              onClick={() => setShowToolsBar((v) => !v)}
              className={`min-h-[48px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center transition-colors cursor-pointer ${
                showToolsBar ? 'text-[#E2A43B] bg-[#171C24]' : 'text-[#8C96A6] hover:text-[#F3F5F8]'
              }`}
              aria-label="Message tools and attachments"
              title="Attach file, Poll, Whisper, View-Once, Time-Lock"
            >
              <Plus className={`w-5 h-5 transition-transform ${showToolsBar ? 'rotate-45' : ''}`} />
            </button>

            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => handleInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder={
                preparingFile
                  ? 'Encrypting file...'
                  : editingMsg
                    ? 'Edit message...'
                    : viewOnceMode
                      ? 'Write a view-once secret...'
                      : 'Message (supports **markdown**, ||spoilers||, - [ ] checklists)'
              }
              className="flex-1 min-h-[48px] max-h-32 py-3 px-4 rounded-2xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-[15px] text-[#F3F5F8] placeholder:text-[#5B6575] resize-none leading-snug"
            />

            {draft.trim() || editingMsg ? (
              <button
                type="submit"
                disabled={!draft.trim() || sending}
                className="min-h-[48px] min-w-[48px] rounded-2xl bg-[#E2A43B] hover:bg-[#EDA93E] disabled:opacity-40 text-[#090B0E] flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                aria-label={editingMsg ? 'Save edit' : 'Send message'}
              >
                <Send className="w-5 h-5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setRecordingVoice(true)}
                className="min-h-[48px] min-w-[48px] rounded-2xl bg-[#171C24] hover:bg-[#221D14] border border-[#232A35] hover:border-[#E2A43B]/50 text-[#E2A43B] flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                aria-label="Record voice note"
                title="Record zero-knowledge voice note"
              >
                <Mic className="w-5 h-5" />
              </button>
            )}
          </>
        )}
      </form>

      {/* Modals */}
      {actionSheetMsg && (
        <MessageActionSheet
          message={actionSheetMsg}
          isMe={actionSheetMsg.direction === 'outgoing'}
          isSavedVault={target.kind === 'saved_vault'}
          onReact={(emoji) => void onReact(actionSheetMsg.id, emoji)}
          onReply={() => {
            setEditingMsg(null);
            setReplyTo({
              messageId: actionSheetMsg.id,
              senderName:
                actionSheetMsg.direction === 'outgoing'
                  ? 'You'
                  : actionSheetMsg.senderDisplayName || headerTitle,
              preview:
                actionSheetMsg.text ||
                actionSheetMsg.media?.fileName ||
                actionSheetMsg.poll?.question ||
                'Message',
              kind: actionSheetMsg.kind,
            });
            inputRef.current?.focus();
          }}
          onCopy={() => {
            if (actionSheetMsg.text) {
              void navigator.clipboard.writeText(actionSheetMsg.text).catch(() => {});
            }
          }}
          onEdit={() => {
            setReplyTo(null);
            setEditingMsg(actionSheetMsg);
            onDraftChange(actionSheetMsg.text);
            inputRef.current?.focus();
          }}
          onTogglePin={() => void onTogglePin(actionSheetMsg.id)}
          onToggleStar={() => void onToggleStar(actionSheetMsg.id)}
          onForward={() => onForwardMessage(actionSheetMsg)}
          onInspectInfo={() => setInfoModalMsg(actionSheetMsg)}
          onDeleteForMe={() => void onDeleteMessage(actionSheetMsg.id, false)}
          onDeleteForEveryone={() => void onDeleteMessage(actionSheetMsg.id, true)}
          onClose={() => setActionSheetMsg(null)}
        />
      )}

      {infoModalMsg && (
        <MessageInfoModal message={infoModalMsg} onClose={() => setInfoModalMsg(null)} />
      )}

      {showPollCreator && (
        <PollCreatorModal
          onCreatePoll={(p) =>
            onSendPoll({
              ...p,
              silent: silentMode || undefined,
              burnAfterSec: defaultBurnSec > 0 ? defaultBurnSec : undefined,
            })
          }
          onClose={() => setShowPollCreator(false)}
        />
      )}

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
