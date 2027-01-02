import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  BarChart3,
  BellOff,
  Bookmark,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Film,
  Flame,
  Hourglass,
  ListChecks,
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
  Smile,
  Star,
  Timer,
  Users,
  X,
} from 'lucide-react';
import {
  SAVED_VAULT_PEER_ID,
  type ChatWallpaperId,
  type MessageRecord,
  type MessageReplyRef,
  type MessageTextSize,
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
  isGifMedia,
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
import { ExpressionPicker } from './ExpressionPicker';
import { StickerGraphic } from './StickerGraphic';
import { CameraCaptureModal } from './CameraCaptureModal';
import { getChatWallpaperStyle, getMessageTextSizeClass } from '../data/wallpapers';
import {
  formatStickerAwarePreview,
  parseExpressionToken,
} from '../data/stickers';
import {
  hapticPin,
  hapticReaction,
  hapticSelection,
  hapticSwipeReply,
} from '../utils/haptics';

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
  onSendFile: (file: File, opts?: SendMessageOptions, caption?: string) => Promise<void>;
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
  chatWallpaper?: ChatWallpaperId;
  customWallpaperDataUrl?: string;
  textSize?: MessageTextSize;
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
  chatWallpaper = 'default',
  customWallpaperDataUrl,
  textSize = 'medium',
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
  const [showCameraModal, setShowCameraModal] = useState(false);
  const wallpaperStyle = useMemo(
    () => getChatWallpaperStyle(chatWallpaper, customWallpaperDataUrl),
    [chatWallpaper, customWallpaperDataUrl]
  );
  const messageTextSizeClass = getMessageTextSizeClass(textSize);

  // Interactive messaging states
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [replyTo, setReplyTo] = useState<MessageReplyRef | null>(null);
  const [editingMsg, setEditingMsg] = useState<MessageRecord | null>(null);
  const [actionSheetMsg, setActionSheetMsg] = useState<MessageRecord | null>(null);
  const [infoModalMsg, setInfoModalMsg] = useState<MessageRecord | null>(null);
  const [showPollCreator, setShowPollCreator] = useState(false);
  const [showToolsBar, setShowToolsBar] = useState(false);
  const [showExpressionPicker, setShowExpressionPicker] = useState(false);
  const [showBurnPicker, setShowBurnPicker] = useState(false);

  // Composer modifiers
  const [silentMode, setSilentMode] = useState(false);
  const [viewOnceMode, setViewOnceMode] = useState(false);
  const [timingMode, setTimingMode] = useState<'none' | 'capsule' | 'schedule'>('none');
  const [timingMinutes, setTimingMinutes] = useState<number>(1);

  // Hold-to-reveal active message ID
  const [holdingViewOnceId, setHoldingViewOnceId] = useState<string | null>(null);

  // Mobile swipe-to-reply visual state
  const [swipeState, setSwipeState] = useState<{ id: string; offset: number } | null>(null);
  const swipeTouchRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    locked: 'horizontal' | 'vertical' | null;
    offset: number;
    hapticFired: boolean;
  } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);

  // Spring pop counters for reactions & pins
  const [reactionPopSeqs, setReactionPopSeqs] = useState<Record<string, number>>({});
  const [pinPopSeqs, setPinPopSeqs] = useState<Record<string, number>>({});
  const [recentPinnedId, setRecentPinnedId] = useState<string | null>(null);
  const recentPinnedTimerRef = useRef<number | null>(null);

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
    setSwipeState(null);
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
    setShowExpressionPicker(false);
  };

  const handleSendExpressionToken = async (token: string) => {
    if (sending || !token.trim()) return;
    const opts = buildCurrentSendOpts();
    setSending(true);
    try {
      await onSendText(token, opts);
      resetComposerModifiers();
    } finally {
      setSending(false);
    }
  };

  const handleSendCustomStickerFile = async (file: File) => {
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
      setUploadError(err instanceof Error ? err.message : 'Could not send sticker or GIF.');
      throw err;
    } finally {
      setPreparingFile(false);
    }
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
      ? 'Private notes on this device'
      : target.kind === 'group'
        ? `${target.group.members.length} members${
            defaultBurnSec > 0 ? ` · Disappearing ${formatBurnDurationLabel(defaultBurnSec)}` : ''
          }`
        : `@${target.contact.handle}${
            defaultBurnSec > 0 ? ` · Disappearing ${formatBurnDurationLabel(defaultBurnSec)}` : ''
          }`;

  const startReplyToMessage = (msg: MessageRecord) => {
    setEditingMsg(null);
    setReplyTo({
      messageId: msg.id,
      senderName:
        msg.direction === 'outgoing'
          ? 'You'
          : msg.senderDisplayName || headerTitle,
      preview:
        formatStickerAwarePreview(msg.text) ||
        msg.media?.fileName ||
        msg.poll?.question ||
        'Message',
      kind: msg.kind,
    });
    inputRef.current?.focus();
  };

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const triggerReact = (messageId: string, emoji: string) => {
    hapticReaction();
    const key = `${messageId}:${emoji}`;
    setReactionPopSeqs((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }));
    void onReact(messageId, emoji);
  };

  const triggerTogglePin = (msg: MessageRecord) => {
    const pinning = !msg.pinned;
    hapticPin(pinning);
    if (pinning) {
      setPinPopSeqs((prev) => ({ ...prev, [msg.id]: (prev[msg.id] || 0) + 1 }));
      setRecentPinnedId(msg.id);
      if (recentPinnedTimerRef.current !== null) {
        window.clearTimeout(recentPinnedTimerRef.current);
      }
      recentPinnedTimerRef.current = window.setTimeout(() => {
        setRecentPinnedId((cur) => (cur === msg.id ? null : cur));
      }, 450);
    }
    void onTogglePin(msg.id);
  };

  const handleBubbleTouchStart = (msg: MessageRecord, e: React.TouchEvent) => {
    if (msg.deleted || e.touches.length !== 1) return;
    const touch = e.touches[0];
    swipeTouchRef.current = {
      id: msg.id,
      startX: touch.clientX,
      startY: touch.clientY,
      locked: null,
      offset: 0,
      hapticFired: false,
    };
    clearLongPressTimer();
    longPressTimerRef.current = window.setTimeout(() => {
      if (swipeTouchRef.current && swipeTouchRef.current.offset < 10) {
        setActionSheetMsg(msg);
      }
    }, 480);
  };

  const handleBubbleTouchMove = (msg: MessageRecord, e: React.TouchEvent) => {
    const tracker = swipeTouchRef.current;
    if (!tracker || tracker.id !== msg.id || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - tracker.startX;
    const dy = e.touches[0].clientY - tracker.startY;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
      clearLongPressTimer();
    }
    if (!tracker.locked) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3 && dx > 0) {
        tracker.locked = 'horizontal';
      } else if (Math.abs(dy) > 10) {
        tracker.locked = 'vertical';
      }
    }
    if (tracker.locked === 'horizontal') {
      const clamped = Math.max(0, Math.min(72, dx));
      if (clamped >= 52 && !tracker.hapticFired) {
        tracker.hapticFired = true;
        hapticSwipeReply();
      }
      tracker.offset = clamped;
      setSwipeState({ id: msg.id, offset: clamped });
    }
  };

  const handleBubbleTouchEnd = (msg: MessageRecord) => {
    clearLongPressTimer();
    const tracker = swipeTouchRef.current;
    swipeTouchRef.current = null;
    if (tracker && tracker.id === msg.id && tracker.offset >= 52 && !msg.deleted) {
      startReplyToMessage(msg);
    }
    setSwipeState(null);
  };

  const activePinned =
    pinnedMessages.length > 0
      ? pinnedMessages[pinnedCycleIdx % pinnedMessages.length]
      : null;

  return (
    <div className="flex flex-col h-full bg-[var(--mv-bg)] text-[var(--mv-text)] relative">
      {/* Compact Header */}
      <header className="min-h-[56px] pt-safe shrink-0 px-2.5 sm:px-5 border-b border-[var(--mv-border)] bg-[var(--mv-surface)]/95 backdrop-blur-md flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="lg:hidden min-h-[44px] min-w-[44px] -ml-1 rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center text-[var(--mv-text-secondary)] cursor-pointer"
            aria-label="Back to chats"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={onInspectHeaderInfo}
            disabled={target.kind === 'saved_vault'}
            className={`flex items-center gap-2.5 sm:gap-3 min-w-0 text-left py-1 rounded-xl px-1.5 transition-colors ${
              target.kind === 'saved_vault'
                ? 'cursor-default'
                : 'hover:bg-[var(--mv-surface-2)]/70 cursor-pointer'
            }`}
          >
            {target.kind === 'saved_vault' ? (
              <div className="w-9 h-9 rounded-full bg-[var(--mv-accent-soft)] border border-[var(--mv-accent)]/40 flex items-center justify-center shrink-0">
                <Bookmark className="w-4 h-4 text-[var(--mv-accent)]" />
              </div>
            ) : target.kind === 'group' ? (
              <div className="w-9 h-9 rounded-full bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center shrink-0">
                <Users className="w-4 h-4 text-[var(--mv-accent)]" />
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
                <span className="text-sm font-semibold text-[var(--mv-text)] truncate">
                  {headerTitle}
                </span>
                {target.kind === 'contact' && target.contact.verified && (
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--mv-success)] shrink-0" />
                )}
              </div>
              <div
                className={`text-[11px] truncate ${
                  typingLabel ? 'text-[var(--mv-accent)] font-medium' : 'text-[var(--mv-text-muted)]'
                }`}
              >
                {headerSubtitle}
              </div>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setShowSearch((v) => !v);
              setInChatQuery('');
              setSearchMatchIdx(0);
            }}
            className={`min-h-[44px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center transition-colors cursor-pointer ${
              showSearch
                ? 'text-[var(--mv-accent)] bg-[var(--mv-surface-2)]'
                : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
            }`}
            aria-label="Search in chat"
            title="Search in chat"
          >
            <Search className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => setShowBurnPicker((v) => !v)}
            className={`min-h-[44px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center transition-colors cursor-pointer ${
              defaultBurnSec > 0 || showBurnPicker
                ? 'text-[var(--mv-accent)]'
                : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
            }`}
            aria-label="Disappearing messages timer"
            title={`Disappearing messages: ${formatBurnDurationLabel(defaultBurnSec)}`}
          >
            <Flame className="w-5 h-5" />
          </button>

          {target.kind !== 'saved_vault' && (
            <button
              type="button"
              onClick={onInspectHeaderInfo}
              className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] transition-colors cursor-pointer"
              aria-label={target.kind === 'group' ? 'Group info' : 'Verify security code'}
              title={target.kind === 'group' ? 'Group info & members' : 'Verify Security Code'}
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

      {/* Disappearing Messages Quick Bar */}
      {showBurnPicker && (
        <div className="px-4 py-2.5 bg-[var(--mv-surface)] border-b border-[var(--mv-border)] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 text-[var(--mv-text-secondary)]">
            <Flame className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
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
                className={`min-h-[34px] px-2.5 rounded-lg font-mono text-[11px] transition-colors cursor-pointer ${
                  defaultBurnSec === opt.sec
                    ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)] font-semibold'
                    : 'bg-[var(--mv-surface-2)] text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* In-Chat Search Bar */}
      {showSearch && (
        <div className="px-4 py-2 bg-[var(--mv-surface)] border-b border-[var(--mv-border)] flex items-center gap-2">
          <Search className="w-4 h-4 text-[var(--mv-text-muted)] shrink-0" />
          <input
            type="search"
            autoFocus
            value={inChatQuery}
            onChange={(e) => {
              setInChatQuery(e.target.value);
              setSearchMatchIdx(0);
            }}
            placeholder="Find in this conversation..."
            className="flex-1 bg-transparent outline-none text-sm sm:text-xs text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
          />
          {inChatQuery.trim() && (
            <span className="text-[11px] font-mono tabular-nums text-[var(--mv-text-muted)] shrink-0">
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
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-secondary)] flex items-center justify-center cursor-pointer"
                aria-label="Previous match"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setSearchMatchIdx((i) => (i + 1) % searchMatches.length)}
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-secondary)] flex items-center justify-center cursor-pointer"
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
            className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)] flex items-center justify-center cursor-pointer"
            aria-label="Close search"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Pinned Messages Bar */}
      {activePinned && (
        <button
          key={activePinned.id}
          type="button"
          onClick={() => {
            hapticSelection();
            jumpToMessage(activePinned.id);
            if (pinnedMessages.length > 1) {
              setPinnedCycleIdx((i) => (i + 1) % pinnedMessages.length);
            }
          }}
          className="px-4 py-2 bg-[var(--mv-surface)]/95 hover:bg-[var(--mv-surface-2)] border-b border-[var(--mv-border)] flex items-center justify-between gap-3 text-left transition-colors cursor-pointer mv-pin-spring-in"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Pin className="w-3.5 h-3.5 text-[var(--mv-accent)] shrink-0 mv-pin-icon-pop" />
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[var(--mv-accent)]">
                Pinned
                {pinnedMessages.length > 1
                  ? ` · ${(pinnedCycleIdx % pinnedMessages.length) + 1}/${pinnedMessages.length}`
                  : ''}
              </div>
              <div className="text-xs text-[var(--mv-text-secondary)] truncate">
                {formatStickerAwarePreview(activePinned.text) ||
                  activePinned.media?.fileName ||
                  'Pinned message'}
              </div>
            </div>
          </div>
          <span className="text-[11px] text-[var(--mv-text-muted)] shrink-0">Jump</span>
        </button>
      )}

      {/* Security Code Changed Alert */}
      {target.kind === 'contact' && target.contact.keyChangedWarning && (
        <button
          type="button"
          onClick={onInspectHeaderInfo}
          className="px-4 py-2.5 bg-[var(--mv-danger-soft)] border-b border-[var(--mv-danger)]/30 text-xs text-[var(--mv-danger)] flex items-center gap-2 text-left cursor-pointer"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{target.contact.displayName}&apos;s security code changed. Tap to check.</span>
        </button>
      )}

      {/* Scheduled Outbox Pending Strip */}
      {scheduledMessages.length > 0 && (
        <div className="px-4 py-2 bg-[var(--mv-surface-2)] border-b border-[var(--mv-border)] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0 text-[var(--mv-text-secondary)]">
            <Clock className="w-3.5 h-3.5 text-[var(--mv-accent)] shrink-0" />
            <span className="truncate">
              {scheduledMessages.length} scheduled:{' '}
              <span className="text-[var(--mv-text)]">&ldquo;{scheduledMessages[0].text}&rdquo;</span> at{' '}
              <span className="font-mono tabular-nums">
                {formatTime(scheduledMessages[0].sendAt)}
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => void onCancelScheduled(scheduledMessages[0].id)}
            className="text-[11px] text-[var(--mv-danger)] hover:underline shrink-0 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Scrollable Message Stream */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        style={wallpaperStyle}
        className="flex-1 overflow-y-auto px-3 sm:px-6 py-4 space-y-2.5"
      >
        <div className="max-w-xs mx-auto my-2 py-2 px-3 rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-center">
          <div className="flex items-center justify-center gap-1.5 text-[11px] text-[var(--mv-text-muted)]">
            <Lock className="w-3 h-3 text-[var(--mv-accent)] shrink-0" />
            <span>
              {target.kind === 'saved_vault'
                ? 'Private notes saved securely on this device.'
                : target.kind === 'group'
                  ? 'Group messages are end-to-end encrypted.'
                  : 'Messages and voice notes are end-to-end encrypted.'}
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
                  <div className="py-2 text-center text-[11px] font-medium text-[var(--mv-text-muted)]">
                    {formatDateDivider(msg.timestamp)}
                  </div>
                )}
                <div className="py-1 text-center">
                  <span className="inline-block px-3 py-1 rounded-lg bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[11px] text-[var(--mv-text-muted)]">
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
          const isGif = Boolean(media && isGifMedia(media.mimeType, media.fileName));
          const parsedExpression =
            msg.kind === 'text' && !msg.deleted && !msg.viewOnce
              ? parseExpressionToken(msg.text)
              : null;
          const isFramelessExpression = Boolean(
            parsedExpression && parsedExpression.kind !== 'gif'
          );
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
          const activeSwipeOffset = swipeState?.id === msg.id ? swipeState.offset : 0;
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
                <div className="py-2 text-center text-[11px] font-medium text-[var(--mv-text-muted)]">
                  {formatDateDivider(msg.timestamp)}
                </div>
              )}

              <div
                ref={(el) => {
                  messageNodeRefs.current[msg.id] = el;
                }}
                className={`group relative flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
              >
                {activeSwipeOffset > 12 && (
                  <div
                    className="absolute left-1 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center text-[var(--mv-accent)] pointer-events-none"
                    style={{ opacity: Math.min(1, activeSwipeOffset / 52) }}
                  >
                    <Reply className="w-4 h-4" />
                  </div>
                )}

                <div
                  className={`flex items-end gap-1.5 max-w-[90%] sm:max-w-[74%] transition-transform ${
                    isMe ? 'flex-row-reverse' : 'flex-row'
                  }`}
                  style={
                    activeSwipeOffset > 0
                      ? { transform: `translateX(${activeSwipeOffset}px)` }
                      : undefined
                  }
                >
                  <div
                    onTouchStart={(e) => handleBubbleTouchStart(msg, e)}
                    onTouchMove={(e) => handleBubbleTouchMove(msg, e)}
                    onTouchEnd={() => handleBubbleTouchEnd(msg)}
                    onTouchCancel={() => handleBubbleTouchEnd(msg)}
                    onDoubleClick={() => {
                      if (!msg.deleted) {
                        triggerReact(msg.id, '❤️');
                      }
                    }}
                    className={`rounded-[var(--mv-bubble-radius)] space-y-1.5 transition-all ${
                      isFramelessExpression && !isTimeLocked && !isViewOnceActive
                        ? 'px-1.5 py-1 bg-transparent border border-transparent text-[var(--mv-text)]'
                        : parsedExpression?.kind === 'gif' && !isTimeLocked && !isViewOnceActive
                          ? 'p-1.5 bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[var(--mv-text)]'
                          : isMe
                            ? 'px-3.5 py-2.5 bg-[var(--mv-bubble-me)] border border-[var(--mv-bubble-me-border)] text-[var(--mv-text)] rounded-br-[var(--mv-bubble-tail-radius)]'
                            : 'px-3.5 py-2.5 bg-[var(--mv-bubble-peer)] border border-[var(--mv-bubble-peer-border)] text-[var(--mv-text)] rounded-bl-[var(--mv-bubble-tail-radius)]'
                    } ${
                      isFlashed
                        ? 'ring-2 ring-[var(--mv-accent)]'
                        : recentPinnedId === msg.id
                          ? 'ring-2 ring-[var(--mv-accent)]/60'
                          : ''
                    }`}
                  >
                    {/* Group Sender Name */}
                    {target.kind === 'group' && !isMe && msg.senderDisplayName && (
                      <div className="text-[11px] font-semibold text-[var(--mv-accent)]">
                        {msg.senderDisplayName}
                      </div>
                    )}

                    {/* Forwarded label */}
                    {msg.forwarded && !msg.deleted && (
                      <div className="text-[11px] text-[var(--mv-text-muted)] italic">Forwarded</div>
                    )}

                    {/* Quoted Reply Preview */}
                    {msg.replyTo && !msg.deleted && (
                      <button
                        type="button"
                        onClick={() => jumpToMessage(msg.replyTo!.messageId)}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--mv-bg)]/80 border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/45 text-left transition-colors cursor-pointer"
                      >
                        <div className="text-[11px] font-semibold text-[var(--mv-accent)] truncate">
                          {msg.replyTo.senderName}
                        </div>
                        <div className="text-xs text-[var(--mv-text-muted)] truncate">
                          {msg.replyTo.preview}
                        </div>
                      </button>
                    )}

                    {/* Deleted Tombstone */}
                    {msg.deleted ? (
                      <div className="text-sm italic text-[var(--mv-text-muted)]">
                        This message was deleted.
                      </div>
                    ) : msg.viewOnce && msg.viewOnceConsumed ? (
                      /* View-Once Consumed */
                      <div className="flex items-center gap-2 text-xs italic text-[var(--mv-text-muted)] py-0.5">
                        <Eye className="w-3.5 h-3.5" />
                        <span>View-once message opened &amp; removed</span>
                      </div>
                    ) : isTimeLocked ? (
                      /* Time-Locked Message */
                      <div className="min-w-[210px] p-3 rounded-xl bg-[var(--mv-bg)]/85 border border-[var(--mv-accent)]/35 space-y-1.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mv-accent)]">
                          <Hourglass className="w-3.5 h-3.5" />
                          <span>Time-Locked Message</span>
                        </div>
                        <div className="text-xs text-[var(--mv-text-secondary)]">
                          Opens in{' '}
                          <span className="font-mono tabular-nums text-[var(--mv-text)]">
                            {formatCountdown((msg.unlockAt || 0) - nowTick)}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--mv-text-muted)]">
                          Locked until {formatTime(msg.unlockAt || 0)}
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
                        className="min-w-[210px] p-3 rounded-xl bg-[var(--mv-bg)]/85 border border-[var(--mv-accent)]/45 hover:border-[var(--mv-accent)] flex items-center gap-3 text-left select-none cursor-pointer"
                      >
                        <div className="w-9 h-9 rounded-full bg-[var(--mv-accent-soft)] flex items-center justify-center shrink-0">
                          <Eye className="w-4 h-4 text-[var(--mv-accent)]" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[var(--mv-text)]">
                            View-Once {msg.kind === 'media' ? 'Media' : 'Message'}
                          </div>
                          <div className="text-[11px] text-[var(--mv-text-muted)]">
                            {(msg.kind === 'media' || msg.kind === 'voice') && !isReadyLocally
                              ? 'Tap to download, then press & hold to view'
                              : 'Press & hold to view · disappears when released'}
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
                          <div className="text-[11px] text-[var(--mv-accent)] flex items-center gap-1 mb-1">
                            <Eye className="w-3 h-3" />
                            <span>View-once message sent</span>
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
                                  className="group/img relative block rounded-[max(6px,calc(var(--mv-bubble-radius)-4px))] overflow-hidden border border-[var(--mv-border)] focus:outline-none focus:ring-2 focus:ring-[var(--mv-accent)] cursor-pointer"
                                  aria-label={`View image ${media.fileName}`}
                                >
                                    <img
                                    src={localUrl}
                                    alt={media.fileName}
                                    referrerPolicy="no-referrer"
                                    className={
                                      isGif
                                        ? 'max-h-64 w-auto max-w-full object-contain bg-black/5'
                                        : 'max-h-72 w-auto max-w-full object-cover'
                                    }
                                  />
                                  {isGif && (
                                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-sm text-[10px] font-mono font-bold tracking-wider text-white">
                                      GIF
                                    </span>
                                  )}
                                  {!msg.viewOnce && (
                                    <span className="absolute bottom-2 right-2 w-8 h-8 rounded-lg bg-black/65 backdrop-blur-sm border border-white/15 flex items-center justify-center text-white opacity-85 group-hover/img:opacity-100">
                                      <Maximize2 className="w-4 h-4" />
                                    </span>
                                  )}
                                </button>
                                {!msg.viewOnce && !isGif && (
                                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--mv-text-muted)]">
                                    <span className="truncate">{media.fileName}</span>
                                    <span className="shrink-0 tabular-nums">
                                      {formatMediaBytes(media.size)}
                                    </span>
                                  </div>
                                )}
                              </div>
                            ) : isImage && media.thumbDataUrl ? (
                              <div className="relative rounded-xl overflow-hidden border border-[var(--mv-border)]">
                                <img
                                  src={media.thumbDataUrl}
                                  alt={media.fileName}
                                  referrerPolicy="no-referrer"
                                  className="w-60 h-44 object-cover blur-[2px] opacity-80"
                                />
                                <button
                                  type="button"
                                  onClick={() => void onRequestMedia(msg, true)}
                                  className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center gap-1.5 px-3 text-center text-xs font-semibold text-white cursor-pointer"
                                >
                                  {media.transferState === 'requested' ? (
                                    <Loader2 className="w-5 h-5 text-[var(--mv-accent)] animate-spin" />
                                  ) : media.transferState === 'failed' ? (
                                    <RefreshCw className="w-5 h-5 text-[var(--mv-accent)]" />
                                  ) : (
                                    <Download className="w-5 h-5 text-[var(--mv-accent)]" />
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
                                  className="max-h-64 w-full rounded-xl bg-black border border-[var(--mv-border)]"
                                />
                                <div className="flex items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="text-xs font-medium text-[var(--mv-text)] truncate">
                                      {media.fileName}
                                    </div>
                                    <div className="text-[11px] text-[var(--mv-text-muted)] tabular-nums">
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
                                      className="min-h-[36px] px-2.5 rounded-lg bg-[var(--mv-bg)]/85 hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[11px] font-medium text-[var(--mv-text)] inline-flex items-center gap-1.5 cursor-pointer"
                                    >
                                      <ExternalLink className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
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
                                      className="min-h-[36px] px-2.5 rounded-lg bg-[var(--mv-bg)]/85 hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[11px] font-medium text-[var(--mv-text-secondary)] inline-flex items-center gap-1.5 cursor-pointer"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                      <span>Save</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : isReadyLocally ? (
                              <div className="w-full min-w-[220px] rounded-xl bg-[var(--mv-bg)]/80 border border-[var(--mv-border)] p-3 space-y-2.5">
                                <div className="flex items-center gap-3">
                                  <div className="w-10 h-10 rounded-xl bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center shrink-0">
                                    <FileText className="w-5 h-5 text-[var(--mv-accent)]" />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="text-xs font-medium text-[var(--mv-text)] truncate">
                                      {media.fileName}
                                    </div>
                                    <div className="text-[11px] text-[var(--mv-text-muted)] tabular-nums">
                                      {statusLabel}
                                    </div>
                                  </div>
                                </div>
                                <div className="pt-2 border-t border-[var(--mv-border)] flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleOpenWithFile(
                                        media.fileId,
                                        media.fileName,
                                        media.mimeType
                                      )
                                    }
                                    className="flex-1 min-h-[40px] px-3 rounded-lg bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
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
                                    className="min-h-[40px] px-3.5 rounded-lg bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-xs font-medium text-[var(--mv-text)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                  >
                                    <Download className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
                                    <span>Save</span>
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void onRequestMedia(msg, true)}
                                className="w-full min-w-[220px] min-h-[56px] px-3 py-2.5 rounded-xl bg-[var(--mv-bg)]/80 border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/50 flex items-center gap-3 text-left transition-colors cursor-pointer"
                              >
                                <div className="w-10 h-10 rounded-xl bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex items-center justify-center shrink-0">
                                  {isAudio ? (
                                    <Music className="w-5 h-5 text-[var(--mv-accent)]" />
                                  ) : isVideo ? (
                                    <Film className="w-5 h-5 text-[var(--mv-accent)]" />
                                  ) : (
                                    <FileText className="w-5 h-5 text-[var(--mv-accent)]" />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-medium text-[var(--mv-text)] truncate">
                                    {media.voiceMeta ? 'Voice note' : media.fileName}
                                  </div>
                                  <div className="text-[11px] text-[var(--mv-text-muted)] tabular-nums">
                                    {statusLabel}
                                  </div>
                                </div>
                                {media.transferState === 'requested' ? (
                                  <Loader2 className="w-4 h-4 text-[var(--mv-accent)] animate-spin shrink-0" />
                                ) : media.transferState === 'failed' ? (
                                  <RefreshCw className="w-4 h-4 text-[var(--mv-accent)] shrink-0" />
                                ) : (
                                  <Download className="w-4 h-4 text-[var(--mv-text-muted)] shrink-0" />
                                )}
                              </button>
                            )}

                            {media.transferState === 'transferring' && typeof pct === 'number' && (
                              <div className="w-full h-1.5 rounded-full bg-[var(--mv-bg)] overflow-hidden">
                                <div
                                  className="h-full bg-[var(--mv-accent)] transition-all duration-150"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            )}

                            {!isReadyLocally && mediaError && (
                              <div className="px-2.5 py-2 rounded-lg bg-[var(--mv-accent-soft)] border border-[var(--mv-accent)]/30 text-[11px] text-[var(--mv-text)] flex items-start gap-1.5 leading-snug">
                                <AlertCircle className="w-3.5 h-3.5 text-[var(--mv-accent)] shrink-0 mt-0.5" />
                                <span>{mediaError}</span>
                              </div>
                            )}
                          </div>
                        )}

                        {parsedExpression?.kind === 'builtin' ? (
                          <div className="mv-reaction-pop">
                            <StickerGraphic sticker={parsedExpression.sticker} size="lg" />
                          </div>
                        ) : parsedExpression?.kind === 'noto' ? (
                          <div className="mv-reaction-pop inline-flex items-center justify-center">
                            <img
                              src={parsedExpression.url}
                              alt={parsedExpression.label}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-32 h-32 sm:w-36 sm:h-36 object-contain drop-shadow-sm select-none"
                            />
                          </div>
                        ) : parsedExpression?.kind === 'gif' ? (
                          <div className="relative rounded-xl overflow-hidden bg-black/10 mv-reaction-pop">
                            <img
                              src={parsedExpression.url}
                              alt={parsedExpression.label}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="max-h-56 w-auto max-w-[260px] object-contain block"
                            />
                            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-sm text-[10px] font-mono font-bold tracking-wider text-white">
                              GIF
                            </span>
                          </div>
                        ) : (
                          (msg.kind === 'text' ||
                            (msg.kind === 'media' && msg.text && msg.text !== media?.fileName)) && (
                            <RichMessageText
                              text={msg.text}
                              checklistState={msg.checklistState}
                              textSizeClass={messageTextSizeClass}
                              onToggleChecklist={(itemIdx, checked) =>
                                void onToggleChecklist(msg.id, itemIdx, checked)
                              }
                              highlightQuery={showSearch ? inChatQuery : undefined}
                            />
                          )
                        )}
                      </div>
                    )}

                    {/* Clean Unboxed Metadata Footer */}
                    <div className="flex items-center justify-end gap-1.5 text-[11px] text-[var(--mv-text-muted)] tabular-nums flex-wrap">
                      {msg.pinned && (
                        <Pin
                          key={pinPopSeqs[msg.id] || 0}
                          className="w-3 h-3 text-[var(--mv-accent)] mv-pin-icon-pop"
                        />
                      )}
                      {msg.starred && (
                        <Star className="w-3 h-3 text-[var(--mv-accent)] fill-[var(--mv-accent)]" />
                      )}
                      {msg.silent && <BellOff className="w-3 h-3 text-[var(--mv-text-muted)]" />}
                      {burnRemainingMs !== null && burnRemainingMs > 0 && (
                        <span className="font-mono text-[var(--mv-accent)] inline-flex items-center gap-0.5">
                          <Flame className="w-3 h-3" />
                          {formatCountdown(burnRemainingMs)}
                        </span>
                      )}
                      {!burnRemainingMs &&
                        msg.burnAfterSec &&
                        msg.burnAfterSec > 0 &&
                        !msg.deleted && (
                          <span className="font-mono text-[var(--mv-text-muted)] inline-flex items-center gap-0.5">
                            <Flame className="w-3 h-3" />
                            {formatBurnDurationLabel(msg.burnAfterSec)}
                          </span>
                        )}
                      {msg.editedAt && !msg.deleted && <span>edited</span>}
                      <span>{formatTime(msg.timestamp)}</span>
                      {isMe && target.kind !== 'saved_vault' && (
                        <span className="inline-flex items-center">
                          {msg.status === 'queued' && (
                            <Clock className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
                          )}
                          {msg.status === 'stored' && (
                            <Check className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
                          )}
                          {msg.status === 'delivered' && (
                            <CheckCheck className="w-3.5 h-3.5 text-[var(--mv-text-muted)]" />
                          )}
                          {msg.status === 'read' && (
                            <CheckCheck className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                          )}
                          {msg.status === 'failed' && (
                            <AlertTriangle className="w-3.5 h-3.5 text-[var(--mv-danger)]" />
                          )}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Subtle Message Actions Trigger */}
                  <button
                    type="button"
                    onClick={() => setActionSheetMsg(msg)}
                    className="min-h-[36px] min-w-[36px] rounded-lg opacity-60 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] flex items-center justify-center shrink-0 transition-opacity cursor-pointer"
                    aria-label="Message actions"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                </div>

                {/* Inline Emoji Reactions */}
                {reactionEntries.length > 0 && !msg.deleted && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-1 px-1">
                    {reactionEntries.map(([emoji, users]) => {
                      const reactedByMe = users.includes(currentUserId);
                      const popSeq = reactionPopSeqs[`${msg.id}:${emoji}`] || 0;
                      return (
                        <button
                          key={`${emoji}-${popSeq}`}
                          type="button"
                          onClick={() => triggerReact(msg.id, emoji)}
                          className={`px-2 py-0.5 rounded-lg text-xs inline-flex items-center gap-1 border transition-transform active:scale-90 cursor-pointer mv-reaction-pop ${
                            reactedByMe
                              ? 'bg-[var(--mv-bubble-me)] border-[var(--mv-bubble-me-border)] text-[var(--mv-text)]'
                              : 'bg-[var(--mv-surface)] border-[var(--mv-border)] text-[var(--mv-text-secondary)] hover:border-[var(--mv-accent)]/50'
                          }`}
                        >
                          <span>{emoji}</span>
                          {users.length > 1 && (
                            <span className="font-mono text-[10px] tabular-nums text-[var(--mv-text-muted)]">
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
            <div className="px-3.5 py-2 rounded-2xl rounded-bl-md bg-[var(--mv-bubble-peer)] border border-[var(--mv-bubble-peer-border)] text-xs text-[var(--mv-text-muted)] inline-flex items-center gap-2">
              <span className="inline-flex gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--mv-accent)] animate-bounce [animation-delay:0ms]" />
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--mv-accent)] animate-bounce [animation-delay:150ms]" />
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--mv-accent)] animate-bounce [animation-delay:300ms]" />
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
          className="absolute right-4 sm:right-5 bottom-24 z-20 w-11 h-11 rounded-full bg-[var(--mv-surface)] border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/60 text-[var(--mv-accent)] shadow-lg flex items-center justify-center cursor-pointer"
          aria-label="Jump to latest message"
        >
          <ArrowDown className="w-4 h-4" />
        </button>
      )}

      {uploadError && (
        <div className="px-4 py-2 bg-[var(--mv-danger-soft)] border-t border-[var(--mv-danger)]/30 text-xs text-[var(--mv-danger)] flex items-center justify-between">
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
        <div className="px-4 py-2 bg-[var(--mv-surface)] border-t border-[var(--mv-border)] flex items-center gap-2 overflow-x-auto">
          <span className="text-[11px] text-[var(--mv-text-muted)] shrink-0">Mention:</span>
          {mentionSuggestions.map((m) => (
            <button
              key={m.userId}
              type="button"
              onClick={() => insertMention(m.handle)}
              className="min-h-[36px] px-2.5 rounded-lg bg-[var(--mv-surface-2)] hover:bg-[var(--mv-accent-soft)] border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/50 text-xs text-[var(--mv-text)] shrink-0 cursor-pointer"
            >
              <span className="font-medium">{m.displayName}</span>{' '}
              <span className="font-mono text-[11px] text-[var(--mv-accent)]">@{m.handle}</span>
            </button>
          ))}
        </div>
      )}

      {/* Reply or Edit Context Banner */}
      {(replyTo || editingMsg) && (
        <div className="px-4 py-2 bg-[var(--mv-surface)] border-t border-[var(--mv-border)] flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Reply className="w-4 h-4 text-[var(--mv-accent)] shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold text-[var(--mv-accent)]">
                {editingMsg ? 'Editing message' : `Replying to ${replyTo?.senderName}`}
              </div>
              <div className="text-[var(--mv-text-muted)] truncate">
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
            className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)] flex items-center justify-center cursor-pointer"
            aria-label="Cancel reply or edit"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Expandable Composer Tools Tray (Icons-only options) */}
      {showToolsBar && (
        <div className="px-3 sm:px-5 py-2.5 bg-[var(--mv-surface)] border-t border-[var(--mv-border)] space-y-2 text-xs mv-menu-row-in">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                hapticSelection();
                fileInputRef.current?.click();
              }}
              disabled={preparingFile}
              aria-label="Attach file, photo, or GIF"
              title="File / Photo / GIF"
              className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[var(--mv-accent)] inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                setShowToolsBar(false);
                setShowExpressionPicker(false);
                setShowCameraModal(true);
              }}
              disabled={preparingFile}
              aria-label="Take photo with camera"
              title="Take Photo"
              className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[var(--mv-accent)] inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
            >
              <Camera className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                setShowToolsBar(false);
                setShowExpressionPicker(true);
              }}
              aria-label="Stickers, anime, GIFs, and emoji"
              title="Stickers, Anime, GIFs & Emoji"
              className={`w-11 h-11 rounded-xl border inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer ${
                showExpressionPicker
                  ? 'bg-[var(--mv-accent-soft)] border-[var(--mv-accent)]/60 text-[var(--mv-accent)]'
                  : 'bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border-[var(--mv-border)] text-[var(--mv-accent)]'
              }`}
            >
              <Smile className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                setShowToolsBar(false);
                setShowPollCreator(true);
              }}
              aria-label="Create poll"
              title="Poll"
              className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[var(--mv-accent)] inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
            >
              <BarChart3 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                setSilentMode((v) => !v);
              }}
              aria-label={silentMode ? 'Disable silent send' : 'Send silently'}
              title="Send Silently"
              className={`w-11 h-11 rounded-xl border inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer ${
                silentMode
                  ? 'bg-[var(--mv-accent-soft)] border-[var(--mv-accent)]/60 text-[var(--mv-accent)]'
                  : 'bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border-[var(--mv-border)] text-[var(--mv-text-secondary)]'
              }`}
            >
              <BellOff className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                setViewOnceMode((v) => !v);
              }}
              aria-label={viewOnceMode ? 'Disable view-once' : 'Send as view-once'}
              title="View Once"
              className={`w-11 h-11 rounded-xl border inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer ${
                viewOnceMode
                  ? 'bg-[var(--mv-accent-soft)] border-[var(--mv-accent)]/60 text-[var(--mv-accent)]'
                  : 'bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border-[var(--mv-border)] text-[var(--mv-text-secondary)]'
              }`}
            >
              <Eye className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                setTimingMode((m) =>
                  m === 'none' ? 'capsule' : m === 'capsule' ? 'schedule' : 'none'
                );
              }}
              aria-label={
                timingMode === 'none'
                  ? 'Message timer'
                  : timingMode === 'capsule'
                    ? 'Time-locked message'
                    : 'Schedule send'
              }
              title={
                timingMode === 'none'
                  ? 'Timer'
                  : timingMode === 'capsule'
                    ? 'Time-Locked'
                    : 'Schedule Send'
              }
              className={`w-11 h-11 rounded-xl border inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer ${
                timingMode !== 'none'
                  ? 'bg-[var(--mv-accent-soft)] border-[var(--mv-accent)]/60 text-[var(--mv-accent)]'
                  : 'bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border-[var(--mv-border)] text-[var(--mv-text-secondary)]'
              }`}
            >
              <Timer className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onDraftChange(`${draft}${draft && !draft.endsWith('\n') ? '\n' : ''}- [ ] `);
                inputRef.current?.focus();
              }}
              aria-label="Insert checklist item"
              title="Checklist"
              className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)] inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
            >
              <ListChecks className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onDraftChange(`${draft}||spoiler||`);
                inputRef.current?.focus();
              }}
              aria-label="Insert spoiler text"
              title="Spoiler"
              className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)] inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
            >
              <EyeOff className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                onDraftChange(`${draft}${draft ? '\n' : ''}\`\`\`ts\n\n\`\`\``);
                inputRef.current?.focus();
              }}
              aria-label="Insert code block"
              title="Code Block"
              className="w-11 h-11 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)] inline-flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
            >
              <Code2 className="w-4 h-4" />
            </button>
          </div>

          {timingMode !== 'none' && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[var(--mv-text-muted)]">
              <span>
                {timingMode === 'capsule'
                  ? 'Recipient can open this message after:'
                  : 'Hold on this device and send in:'}
              </span>
              {[1, 5, 30, 60].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => setTimingMinutes(mins)}
                  className={`min-h-[32px] px-2.5 rounded-lg font-mono cursor-pointer ${
                    timingMinutes === mins
                      ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)] font-semibold'
                      : 'bg-[var(--mv-bg)] border border-[var(--mv-border)] text-[var(--mv-text-secondary)]'
                  }`}
                >
                  {mins < 60 ? `+${mins}m` : '+1h'}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Stickers, Anime, GIFs & Emoji Drawer */}
      {showExpressionPicker && (
        <ExpressionPicker
          onSelectEmoji={(emoji) => {
            onDraftChange(`${draft}${emoji}`);
            inputRef.current?.focus();
          }}
          onSendExpressionToken={(token) => void handleSendExpressionToken(token)}
          onSendCustomFile={handleSendCustomStickerFile}
          onClose={() => setShowExpressionPicker(false)}
        />
      )}

      {/* Active Modifiers Notice */}
      {!showToolsBar && (silentMode || viewOnceMode || timingMode !== 'none') && (
        <div className="px-4 py-1.5 bg-[var(--mv-surface)] border-t border-[var(--mv-border)] flex items-center justify-between text-[11px] text-[var(--mv-accent)]">
          <span>
            {[
              silentMode ? 'Sending silently' : null,
              viewOnceMode ? 'View-once message' : null,
              timingMode === 'capsule'
                ? `Time-locked (+${timingMinutes}m)`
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
            className="text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] cursor-pointer"
          >
            Clear
          </button>
        </div>
      )}

      {/* Composer Bar */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 px-2.5 sm:px-5 py-2.5 pb-safe border-t border-[var(--mv-border)] bg-[var(--mv-surface)] flex items-end gap-1.5 sm:gap-2"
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
              onClick={() => {
                hapticSelection();
                setShowExpressionPicker(false);
                setShowToolsBar((v) => !v);
              }}
              className={`min-h-[48px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center transition-colors cursor-pointer ${
                showToolsBar
                  ? 'text-[var(--mv-accent)] bg-[var(--mv-surface-2)]'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
              }`}
              aria-label="Message tools and attachments"
              title="Message tools"
            >
              <Plus className={`w-5 h-5 transition-transform ${showToolsBar ? 'rotate-45' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => {
                hapticSelection();
                setShowToolsBar(false);
                setShowExpressionPicker((v) => !v);
              }}
              className={`min-h-[48px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center transition-colors cursor-pointer ${
                showExpressionPicker
                  ? 'text-[var(--mv-accent)] bg-[var(--mv-surface-2)]'
                  : 'text-[var(--mv-text-muted)] hover:text-[var(--mv-text)]'
              }`}
              aria-label="Stickers, anime, GIFs, and emoji"
              title="Stickers, Anime, GIFs & Emoji"
            >
              <Smile className="w-5 h-5" />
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
                  ? 'Preparing file...'
                  : editingMsg
                    ? 'Edit message...'
                    : viewOnceMode
                      ? 'Write a view-once message...'
                      : 'Write a message...'
              }
              className="flex-1 min-h-[48px] max-h-32 py-3 px-4 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-[16px] sm:text-[15px] text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)] resize-none leading-snug"
            />

            {draft.trim() || editingMsg ? (
              <button
                type="submit"
                disabled={!draft.trim() || sending}
                className="min-h-[48px] min-w-[48px] rounded-2xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] disabled:opacity-40 text-[var(--mv-accent-text)] flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                aria-label={editingMsg ? 'Save edit' : 'Send message'}
              >
                <Send className="w-5 h-5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setRecordingVoice(true)}
                className="min-h-[48px] min-w-[48px] rounded-2xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-accent-soft)] border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/50 text-[var(--mv-accent)] flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                aria-label="Record voice note"
                title="Record voice note"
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
          onReact={(emoji) => triggerReact(actionSheetMsg.id, emoji)}
          onReply={() => startReplyToMessage(actionSheetMsg)}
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
          onTogglePin={() => triggerTogglePin(actionSheetMsg)}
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

      {showCameraModal && (
        <CameraCaptureModal
          recipientName={
            target.kind === 'saved_vault'
              ? 'Saved Vault'
              : target.kind === 'group'
                ? target.group.name
                : target.contact.displayName
          }
          onSendPhoto={async (file, captionText, cameraOpts) => {
            setPreparingFile(true);
            setUploadError(null);
            try {
              const baseOpts = buildCurrentSendOpts();
              await onSendFile(
                file,
                {
                  ...baseOpts,
                  viewOnce: cameraOpts.viewOnce || baseOpts.viewOnce || undefined,
                },
                captionText || undefined
              );
              resetComposerModifiers();
            } catch (err) {
              setUploadError(err instanceof Error ? err.message : 'Failed to send photo');
            } finally {
              setPreparingFile(false);
            }
          }}
          onClose={() => setShowCameraModal(false)}
        />
      )}
    </div>
  );
};
