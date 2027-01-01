import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Film,
  Heart,
  Loader2,
  PartyPopper,
  Plus,
  RefreshCw,
  Search,
  Smile,
  Sparkles,
  Star,
  Sticker,
  Trash2,
  X,
} from 'lucide-react';
import {
  BUILT_IN_STICKERS,
  EMOJI_CATEGORIES,
  ONLINE_ANIMATED_STICKERS,
  SKIN_TONES,
  applySkinTone,
  dataUrlToFile,
  encodeNotoStickerToken,
  encodeOnlineGifToken,
  encodeStickerToken,
  getNotoAnimatedUrl,
  loadCustomStickers,
  loadFavoriteExpressions,
  loadRecentEmojis,
  recordRecentEmoji,
  removeCustomSticker,
  saveCustomSticker,
  toggleFavoriteExpression,
  type BuiltInSticker,
  type CustomStickerItem,
  type FavoriteExpressionItem,
  type OnlineAnimatedSticker,
} from '../data/stickers';
import {
  GIF_MOOD_CATEGORIES,
  fetchOnlineGifs,
  type OnlineGifItem,
} from '../network/onlineGifs';
import { StickerGraphic } from './StickerGraphic';
import { hapticReaction, hapticSelection } from '../utils/haptics';

type ExpressionTab = 'emoji' | 'gif' | 'stickers';
type StickerPackTab = 'favorites' | 'reactions' | 'hearts' | 'celebrate' | 'cute' | 'anime' | 'custom';

interface ExpressionPickerProps {
  onSelectEmoji: (emoji: string) => void;
  onSendExpressionToken: (token: string) => void;
  onSendCustomFile: (file: File) => Promise<void>;
  onClose: () => void;
}

const MAX_SAVED_CUSTOM_BYTES = 1_200_000;

export const ExpressionPicker: React.FC<ExpressionPickerProps> = ({
  onSelectEmoji,
  onSendExpressionToken,
  onSendCustomFile,
  onClose,
}) => {
  const [tab, setTab] = useState<ExpressionTab>('emoji');
  const [query, setQuery] = useState('');

  // Emoji tab states
  const [activeEmojiCat, setActiveEmojiCat] = useState<string>('recent');
  const [skinToneIdx, setSkinToneIdx] = useState(0);
  const [showSkinPicker, setShowSkinPicker] = useState(false);
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => loadRecentEmojis());

  // Online GIF tab states
  const [activeGifMood, setActiveGifMood] = useState<string>('trending');
  const [onlineGifs, setOnlineGifs] = useState<OnlineGifItem[]>([]);
  const [loadingGifs, setLoadingGifs] = useState(false);
  const [gifLoadError, setGifLoadError] = useState(false);

  // Stickers tab states
  const [activeStickerPack, setActiveStickerPack] = useState<StickerPackTab>('reactions');
  const [favorites, setFavorites] = useState<FavoriteExpressionItem[]>(() =>
    loadFavoriteExpressions()
  );
  const [customItems, setCustomItems] = useState<CustomStickerItem[]>(() => loadCustomStickers());
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const customInputRef = useRef<HTMLInputElement | null>(null);

  const normalizedQuery = query.trim().toLowerCase();
  const activeSkinModifier = SKIN_TONES[skinToneIdx]?.modifier || '';

  const favoriteTokenSet = useMemo(() => new Set(favorites.map((f) => f.token)), [favorites]);

  // Fetch online anime/reaction GIFs whenever GIF tab is open or mood/search changes
  useEffect(() => {
    if (tab !== 'gif') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoadingGifs(true);
      setGifLoadError(false);
      try {
        const items = await fetchOnlineGifs({
          moodId: activeGifMood,
          query: normalizedQuery,
          count: 8,
        });
        if (!cancelled) {
          setOnlineGifs(items);
          setGifLoadError(items.length === 0);
        }
      } catch {
        if (!cancelled) setGifLoadError(true);
      } finally {
        if (!cancelled) setLoadingGifs(false);
      }
    }, normalizedQuery ? 260 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, activeGifMood, normalizedQuery]);

  const handleLoadMoreGifs = async () => {
    if (loadingGifs) return;
    setLoadingGifs(true);
    try {
      const items = await fetchOnlineGifs({
        moodId: activeGifMood,
        query: normalizedQuery,
        count: 6,
        forceMore: true,
      });
      setOnlineGifs(items);
    } finally {
      setLoadingGifs(false);
    }
  };

  // Filtered Emojis
  const displayedEmojis = useMemo(() => {
    if (normalizedQuery) {
      return EMOJI_CATEGORIES.flatMap((c) => c.emojis).filter((e) =>
        e.name.toLowerCase().includes(normalizedQuery)
      );
    }
    if (activeEmojiCat === 'recent') {
      return recentEmojis.map((char) => ({ char, name: 'recent' }));
    }
    const cat = EMOJI_CATEGORIES.find((c) => c.id === activeEmojiCat) || EMOJI_CATEGORIES[0];
    return cat.emojis;
  }, [activeEmojiCat, normalizedQuery, recentEmojis]);

  // Filtered Stickers (Online Animated Noto + Offline Built-in Anime)
  const displayedNotoStickers = useMemo(() => {
    if (normalizedQuery) {
      return ONLINE_ANIMATED_STICKERS.filter(
        (s) =>
          s.label.toLowerCase().includes(normalizedQuery) ||
          s.keywords.some((k) => k.includes(normalizedQuery))
      );
    }
    if (
      activeStickerPack === 'reactions' ||
      activeStickerPack === 'hearts' ||
      activeStickerPack === 'celebrate' ||
      activeStickerPack === 'cute'
    ) {
      return ONLINE_ANIMATED_STICKERS.filter((s) => s.pack === activeStickerPack);
    }
    return [];
  }, [activeStickerPack, normalizedQuery]);

  const displayedBuiltInAnime = useMemo(() => {
    const animeOnly = BUILT_IN_STICKERS.filter((s) => s.kind === 'anime');
    if (normalizedQuery) {
      return animeOnly.filter(
        (s) =>
          s.label.toLowerCase().includes(normalizedQuery) ||
          s.keywords.some((k) => k.includes(normalizedQuery))
      );
    }
    return activeStickerPack === 'anime' ? animeOnly : [];
  }, [activeStickerPack, normalizedQuery]);

  const offlineFallbackGifCards = useMemo(() => {
    const cards = BUILT_IN_STICKERS.filter((s) => s.kind === 'gif');
    if (!normalizedQuery) return cards;
    return cards.filter(
      (s) =>
        s.label.toLowerCase().includes(normalizedQuery) ||
        s.keywords.some((k) => k.includes(normalizedQuery))
    );
  }, [normalizedQuery]);

  const handleEmojiPick = (char: string) => {
    hapticSelection();
    setRecentEmojis(recordRecentEmoji(char));
    onSelectEmoji(char);
  };

  const sendTokenAndClose = (token: string) => {
    hapticReaction();
    onSendExpressionToken(token);
    onClose();
  };

  const handleSendOnlineGif = (gif: OnlineGifItem) => {
    const token = encodeOnlineGifToken(gif.url, gif.label);
    if (!token) return;
    sendTokenAndClose(token);
  };

  const handleSendNotoSticker = (sticker: OnlineAnimatedSticker) => {
    sendTokenAndClose(encodeNotoStickerToken(sticker.codepoint, sticker.label));
  };

  const handleSendBuiltIn = (sticker: BuiltInSticker) => {
    sendTokenAndClose(encodeStickerToken(sticker.id));
  };

  const handleToggleFavorite = (
    e: React.MouseEvent,
    item: Omit<FavoriteExpressionItem, 'createdAt'>
  ) => {
    e.stopPropagation();
    hapticSelection();
    setFavorites(toggleFavoriteExpression(item));
  };

  const handleCustomUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please pick a GIF, WebP, or PNG sticker image.');
      return;
    }
    setError(null);
    setUploading(true);
    try {
      if (file.size <= MAX_SAVED_CUSTOM_BYTES) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read image'));
          reader.readAsDataURL(file);
        });
        if (dataUrl) {
          const next = saveCustomSticker({
            id: `cst_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            mimeType: file.type || 'image/gif',
            dataUrl,
            createdAt: Date.now(),
          });
          setCustomItems(next);
        }
      }
      hapticReaction();
      await onSendCustomFile(file);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send sticker or GIF.');
    } finally {
      setUploading(false);
    }
  };

  const handleSendSavedCustom = async (item: CustomStickerItem) => {
    if (uploading) return;
    setUploading(true);
    setError(null);
    try {
      hapticReaction();
      const file = await dataUrlToFile(item);
      await onSendCustomFile(file);
      onClose();
    } catch {
      setError('Could not send saved item.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="bg-[var(--mv-surface)] border-t border-[var(--mv-border)] mv-menu-row-in">
      <input
        ref={customInputRef}
        type="file"
        accept="image/gif,image/webp,image/png"
        onChange={handleCustomUpload}
        className="hidden"
      />

      {/* WhatsApp-Style Top Header: Search + Mode Switcher */}
      <div className="px-3 sm:px-4 pt-2.5 pb-2 space-y-2 border-b border-[var(--mv-border)]">
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0 flex items-center gap-2 px-3 min-h-[38px] rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus-within:border-[var(--mv-accent)]">
            <Search className="w-3.5 h-3.5 text-[var(--mv-text-muted)] shrink-0" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                tab === 'emoji'
                  ? 'Search 260+ emojis...'
                  : tab === 'gif'
                    ? 'Search online anime & reaction GIFs (e.g. hug, lol, dance)...'
                    : 'Search animated stickers...'
              }
              className="w-full bg-transparent outline-none text-xs text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {tab === 'emoji' && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowSkinPicker((v) => !v)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/50 flex items-center justify-center cursor-pointer"
                title="Skin tone"
                aria-label="Choose emoji skin tone"
              >
                <span
                  className="w-4 h-4 rounded-full border border-black/15"
                  style={{ backgroundColor: SKIN_TONES[skinToneIdx].swatch }}
                />
              </button>
              {showSkinPicker && (
                <div className="absolute right-0 top-11 z-20 p-1.5 rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] shadow-xl flex items-center gap-1">
                  {SKIN_TONES.map((tone, idx) => (
                    <button
                      key={tone.id}
                      type="button"
                      onClick={() => {
                        hapticSelection();
                        setSkinToneIdx(idx);
                        setShowSkinPicker(false);
                      }}
                      title={tone.label}
                      aria-label={tone.label}
                      className={`w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer ${
                        skinToneIdx === idx ? 'ring-2 ring-[var(--mv-accent)]' : ''
                      }`}
                    >
                      <span
                        className="w-5 h-5 rounded-full border border-black/15"
                        style={{ backgroundColor: tone.swatch }}
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab !== 'emoji' && (
            <button
              type="button"
              disabled={uploading}
              onClick={() => customInputRef.current?.click()}
              title="Upload custom GIF or sticker from device"
              aria-label="Upload custom GIF or sticker"
              className="min-h-[38px] px-2.5 rounded-xl bg-[var(--mv-bg)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-xs font-medium text-[var(--mv-accent)] inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{uploading ? 'Sending…' : 'Upload'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] min-w-[38px] rounded-xl hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] flex items-center justify-center shrink-0 cursor-pointer"
            aria-label="Close sticker and emoji picker"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* WhatsApp Top Segmented Switcher: Emoji | GIF | Stickers */}
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)]">
          <button
            type="button"
            onClick={() => {
              hapticSelection();
              setTab('emoji');
              setQuery('');
            }}
            className={`min-h-[34px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              tab === 'emoji'
                ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                : 'text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)]'
            }`}
            aria-label="Emoji"
          >
            <Smile className="w-3.5 h-3.5" />
            <span>Emoji</span>
          </button>
          <button
            type="button"
            onClick={() => {
              hapticSelection();
              setTab('gif');
              setQuery('');
            }}
            className={`min-h-[34px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              tab === 'gif'
                ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                : 'text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)]'
            }`}
            aria-label="Animated GIFs"
          >
            <Film className="w-3.5 h-3.5" />
            <span>GIF</span>
          </button>
          <button
            type="button"
            onClick={() => {
              hapticSelection();
              setTab('stickers');
              setQuery('');
            }}
            className={`min-h-[34px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              tab === 'stickers'
                ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                : 'text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)]'
            }`}
            aria-label="Animated Stickers"
          >
            <Sticker className="w-3.5 h-3.5" />
            <span>Stickers</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-1.5 bg-[var(--mv-danger-soft)] text-[11px] text-[var(--mv-danger)]">
          {error}
        </div>
      )}

      {/* TAB 1: WHATSAPP EMOJI LIBRARY */}
      {tab === 'emoji' && (
        <>
          <div className="h-56 sm:h-64 overflow-y-auto px-3 sm:px-4 py-2.5">
            {!normalizedQuery && (
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--mv-text-muted)] mb-1.5">
                {activeEmojiCat === 'recent'
                  ? 'Recently Used'
                  : EMOJI_CATEGORIES.find((c) => c.id === activeEmojiCat)?.label || 'Emoji'}
              </div>
            )}
            <div className="grid grid-cols-8 sm:grid-cols-9 gap-1">
              {displayedEmojis.map((item, idx) => {
                const char = applySkinTone(item, activeSkinModifier);
                return (
                  <button
                    key={`${char}_${idx}`}
                    type="button"
                    onClick={() => handleEmojiPick(char)}
                    title={item.name}
                    aria-label={`Insert ${char}`}
                    className="min-h-[40px] rounded-xl hover:bg-[var(--mv-surface-2)] active:scale-90 transition-transform text-2xl flex items-center justify-center cursor-pointer"
                  >
                    {char}
                  </button>
                );
              })}
              {displayedEmojis.length === 0 && (
                <div className="col-span-full py-10 text-center text-xs text-[var(--mv-text-muted)]">
                  No matching emojis found.
                </div>
              )}
            </div>
          </div>

          {/* WhatsApp-Style Bottom Category Strip */}
          {!normalizedQuery && (
            <div className="px-2 py-1.5 border-t border-[var(--mv-border)] bg-[var(--mv-bg)]/60 flex items-center justify-between gap-0.5 overflow-x-auto">
              <button
                type="button"
                onClick={() => {
                  hapticSelection();
                  setActiveEmojiCat('recent');
                }}
                title="Recent"
                aria-label="Recent emojis"
                className={`min-h-[34px] min-w-[36px] flex-1 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  activeEmojiCat === 'recent'
                    ? 'bg-[var(--mv-accent-soft)] text-[var(--mv-accent)]'
                    : 'text-[var(--mv-text-muted)] hover:bg-[var(--mv-surface-2)]'
                }`}
              >
                <Clock className="w-4 h-4" />
              </button>
              {EMOJI_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    hapticSelection();
                    setActiveEmojiCat(cat.id);
                  }}
                  title={cat.label}
                  aria-label={cat.label}
                  className={`min-h-[34px] min-w-[36px] flex-1 rounded-lg text-base flex items-center justify-center transition-colors cursor-pointer ${
                    activeEmojiCat === cat.id
                      ? 'bg-[var(--mv-accent-soft)] border border-[var(--mv-accent)]/40'
                      : 'hover:bg-[var(--mv-surface-2)] opacity-80 hover:opacity-100'
                  }`}
                >
                  {cat.icon}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {/* TAB 2: LIVE ONLINE ANIME & REACTION GIFS */}
      {tab === 'gif' && (
        <>
          {/* Quick Mood Chips */}
          {!normalizedQuery && (
            <div className="px-3 sm:px-4 py-2 border-b border-[var(--mv-border)] flex items-center gap-1.5 overflow-x-auto">
              {GIF_MOOD_CATEGORIES.map((mood) => (
                <button
                  key={mood.id}
                  type="button"
                  onClick={() => {
                    hapticSelection();
                    setActiveGifMood(mood.id);
                  }}
                  className={`min-h-[30px] px-3 rounded-lg text-xs font-medium shrink-0 transition-colors cursor-pointer ${
                    activeGifMood === mood.id
                      ? 'bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                      : 'bg-[var(--mv-bg)] border border-[var(--mv-border)] text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)]'
                  }`}
                >
                  {mood.label}
                </button>
              ))}
            </div>
          )}

          <div className="h-56 sm:h-64 overflow-y-auto px-3 sm:px-4 py-2.5 space-y-3">
            {loadingGifs && onlineGifs.length === 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-28 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] animate-pulse"
                  />
                ))}
              </div>
            ) : onlineGifs.length > 0 ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {onlineGifs.map((gif) => {
                    const token = encodeOnlineGifToken(gif.url, gif.label) || '';
                    const isFav = favoriteTokenSet.has(token);
                    return (
                      <div
                        key={gif.id}
                        className="relative group rounded-2xl overflow-hidden bg-[var(--mv-bg)] border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/60"
                      >
                        <button
                          type="button"
                          onClick={() => handleSendOnlineGif(gif)}
                          className="w-full h-28 block cursor-pointer transition-transform active:scale-95"
                          aria-label={`Send ${gif.label} GIF`}
                        >
                          <img
                            src={gif.url}
                            alt={gif.label}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-sm text-[10px] font-medium text-white">
                            {gif.label}
                          </span>
                        </button>
                        {token && (
                          <button
                            type="button"
                            onClick={(e) =>
                              handleToggleFavorite(e, {
                                id: gif.id,
                                kind: 'gif',
                                token,
                                previewUrl: gif.url,
                                label: gif.label,
                              })
                            }
                            aria-label={isFav ? 'Remove from favorites' : 'Save GIF to favorites'}
                            className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/60 text-white flex items-center justify-center opacity-85 sm:opacity-0 sm:group-hover:opacity-100 cursor-pointer"
                          >
                            <Star
                              className={`w-3.5 h-3.5 ${
                                isFav ? 'fill-amber-400 text-amber-400' : 'text-white'
                              }`}
                            />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="flex items-center justify-center pt-1">
                  <button
                    type="button"
                    disabled={loadingGifs}
                    onClick={() => void handleLoadMoreGifs()}
                    className="min-h-[36px] px-4 rounded-xl bg-[var(--mv-bg)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] text-xs font-medium text-[var(--mv-text-secondary)] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {loadingGifs ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--mv-accent)]" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
                    )}
                    <span>{loadingGifs ? 'Loading more GIFs…' : 'Load More GIFs'}</span>
                  </button>
                </div>
              </>
            ) : (
              /* Graceful offline fallback motion cards */
              <div className="space-y-2">
                {gifLoadError && (
                  <div className="text-[11px] text-[var(--mv-text-muted)] text-center">
                    Online GIFs unavailable right now — showing built-in animated cards.
                  </div>
                )}
                <div className="grid grid-cols-4 gap-2">
                  {offlineFallbackGifCards.map((sticker) => (
                    <button
                      key={sticker.id}
                      type="button"
                      onClick={() => handleSendBuiltIn(sticker)}
                      aria-label={`Send ${sticker.label}`}
                      className="p-1.5 rounded-2xl bg-[var(--mv-bg)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] flex flex-col items-center gap-1 active:scale-95 transition-transform cursor-pointer"
                    >
                      <StickerGraphic sticker={sticker} size="sm" />
                      <span className="text-[10px] text-[var(--mv-text-muted)] truncate w-full text-center">
                        {sticker.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 3: WHATSAPP-STYLE ANIMATED STICKER PACKS */}
      {tab === 'stickers' && (
        <>
          <div className="h-56 sm:h-64 overflow-y-auto px-3 sm:px-4 py-2.5 space-y-3">
            {/* Favorites Pack */}
            {!normalizedQuery && activeStickerPack === 'favorites' && (
              <>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--mv-text-muted)]">
                  Starred Stickers &amp; GIFs
                </div>
                {favorites.length === 0 ? (
                  <div className="py-10 text-center space-y-1">
                    <p className="text-xs font-medium text-[var(--mv-text)]">No favorites yet</p>
                    <p className="text-[11px] text-[var(--mv-text-muted)]">
                      Tap the star icon on any sticker or GIF to keep it right here.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-4 gap-2">
                    {favorites.map((fav) => (
                      <div
                        key={fav.token}
                        className="relative group rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] p-1.5"
                      >
                        <button
                          type="button"
                          onClick={() => sendTokenAndClose(fav.token)}
                          aria-label={`Send ${fav.label}`}
                          className="w-full aspect-square flex items-center justify-center transition-transform active:scale-90 cursor-pointer"
                        >
                          {fav.previewUrl ? (
                            <img
                              src={fav.previewUrl}
                              alt={fav.label}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-contain rounded-xl"
                            />
                          ) : (
                            <span className="text-xs text-[var(--mv-text)]">{fav.label}</span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleToggleFavorite(e, fav)}
                          aria-label={`Unstar ${fav.label}`}
                          className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-amber-400 flex items-center justify-center cursor-pointer"
                        >
                          <Star className="w-3 h-3 fill-amber-400" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {/* Online Animated Noto Sticker Packs (Reactions / Hearts / Celebrate / Cute) + Search */}
            {displayedNotoStickers.length > 0 && (
              <div className="grid grid-cols-4 sm:grid-cols-5 gap-2">
                {displayedNotoStickers.map((sticker) => {
                  const url = getNotoAnimatedUrl(sticker.codepoint);
                  const token = encodeNotoStickerToken(sticker.codepoint, sticker.label);
                  const isFav = favoriteTokenSet.has(token);
                  return (
                    <div
                      key={sticker.id}
                      className="relative group rounded-2xl bg-[var(--mv-bg)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/50 p-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => handleSendNotoSticker(sticker)}
                        title={sticker.label}
                        aria-label={`Send ${sticker.label} sticker`}
                        className="w-full flex flex-col items-center gap-1 transition-transform active:scale-90 cursor-pointer"
                      >
                        {url ? (
                          <img
                            src={url}
                            alt={sticker.label}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-14 h-14 object-contain"
                          />
                        ) : (
                          <span className="text-3xl">{sticker.fallbackEmoji}</span>
                        )}
                        <span className="text-[10px] text-[var(--mv-text-muted)] truncate w-full text-center">
                          {sticker.label}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) =>
                          handleToggleFavorite(e, {
                            id: sticker.id,
                            kind: 'noto',
                            token,
                            previewUrl: url || undefined,
                            label: sticker.label,
                          })
                        }
                        aria-label={isFav ? 'Remove from favorites' : 'Save sticker to favorites'}
                        className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/55 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer"
                      >
                        <Star
                          className={`w-3 h-3 ${
                            isFav ? 'fill-amber-400 text-amber-400' : 'text-white'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Offline Built-in Anime Chibi Pack */}
            {displayedBuiltInAnime.length > 0 && (
              <div className="grid grid-cols-4 gap-2">
                {displayedBuiltInAnime.map((sticker) => (
                  <button
                    key={sticker.id}
                    type="button"
                    onClick={() => handleSendBuiltIn(sticker)}
                    title={sticker.label}
                    aria-label={`Send ${sticker.label}`}
                    className="p-1.5 rounded-2xl bg-[var(--mv-bg)] hover:bg-[var(--mv-surface-2)] border border-[var(--mv-border)] hover:border-[var(--mv-accent)]/50 flex flex-col items-center gap-1 transition-transform active:scale-95 cursor-pointer"
                  >
                    <StickerGraphic sticker={sticker} size="sm" />
                    <span className="text-[10px] text-[var(--mv-text-muted)] truncate w-full text-center">
                      {sticker.label}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Custom Uploaded Stickers & GIFs */}
            {!normalizedQuery && activeStickerPack === 'custom' && (
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => customInputRef.current?.click()}
                  className="w-full min-h-[42px] rounded-xl bg-[var(--mv-bg)] hover:bg-[var(--mv-surface-2)] border border-dashed border-[var(--mv-border)] text-xs font-medium text-[var(--mv-accent)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{uploading ? 'Sending…' : 'Import Sticker or GIF from Device'}</span>
                </button>
                {customItems.length > 0 ? (
                  <div className="grid grid-cols-4 gap-2">
                    {customItems.map((item) => (
                      <div
                        key={item.id}
                        className="relative group rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] overflow-hidden"
                      >
                        <button
                          type="button"
                          disabled={uploading}
                          onClick={() => void handleSendSavedCustom(item)}
                          className="w-full aspect-square p-1 flex items-center justify-center hover:bg-[var(--mv-surface-2)] transition-transform active:scale-95 cursor-pointer"
                          aria-label={`Send custom sticker ${item.name}`}
                        >
                          <img
                            src={item.dataUrl}
                            alt={item.name}
                            className="w-full h-full object-contain rounded-xl"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => setCustomItems(removeCustomSticker(item.id))}
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/65 text-white flex items-center justify-center opacity-85 sm:opacity-0 sm:group-hover:opacity-100 cursor-pointer"
                          aria-label={`Remove ${item.name}`}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-center text-xs text-[var(--mv-text-muted)] py-6">
                    Uploaded PNG, WebP, or GIF stickers are saved right here for one-tap reuse.
                  </p>
                )}
              </div>
            )}

            {normalizedQuery &&
              displayedNotoStickers.length === 0 &&
              displayedBuiltInAnime.length === 0 && (
                <div className="py-10 text-center text-xs text-[var(--mv-text-muted)]">
                  No matching stickers found.
                </div>
              )}
          </div>

          {/* WhatsApp-Style Bottom Sticker Pack Shelf */}
          {!normalizedQuery && (
            <div className="px-2 py-1.5 border-t border-[var(--mv-border)] bg-[var(--mv-bg)]/60 flex items-center justify-between gap-1 overflow-x-auto">
              {(
                [
                  { id: 'favorites', label: 'Favorites', icon: <Star className="w-4 h-4" /> },
                  { id: 'reactions', label: 'Animated Reactions', icon: <Smile className="w-4 h-4" /> },
                  { id: 'hearts', label: 'Hearts & Hands', icon: <Heart className="w-4 h-4" /> },
                  { id: 'celebrate', label: 'Party', icon: <PartyPopper className="w-4 h-4" /> },
                  { id: 'cute', label: 'Cute & Food', icon: <span className="text-base">🌸</span> },
                  { id: 'anime', label: 'Anime Chibi', icon: <Sparkles className="w-4 h-4" /> },
                  { id: 'custom', label: 'My Stickers', icon: <Plus className="w-4 h-4" /> },
                ] as const
              ).map((pack) => (
                <button
                  key={pack.id}
                  type="button"
                  onClick={() => {
                    hapticSelection();
                    setActiveStickerPack(pack.id);
                  }}
                  title={pack.label}
                  aria-label={pack.label}
                  className={`min-h-[34px] min-w-[40px] flex-1 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                    activeStickerPack === pack.id
                      ? 'bg-[var(--mv-accent-soft)] text-[var(--mv-accent)] border border-[var(--mv-accent)]/40'
                      : 'text-[var(--mv-text-muted)] hover:bg-[var(--mv-surface-2)] hover:text-[var(--mv-text)]'
                  }`}
                >
                  {pack.icon}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};
