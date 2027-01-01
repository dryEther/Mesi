export type StickerPackKind = 'anime' | 'gif';

export interface BuiltInSticker {
  id: string;
  kind: StickerPackKind;
  label: string;
  keywords: string[];
  accent: string;
  bgFrom: string;
  bgTo: string;
}

export interface OnlineAnimatedSticker {
  id: string;
  codepoint: string;
  pack: 'reactions' | 'hearts' | 'celebrate' | 'cute';
  label: string;
  fallbackEmoji: string;
  keywords: string[];
}

export interface CustomStickerItem {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  createdAt: number;
}

export interface FavoriteExpressionItem {
  id: string;
  kind: 'noto' | 'gif' | 'builtin';
  token: string;
  previewUrl?: string;
  stickerId?: string;
  label: string;
  createdAt: number;
}

export interface EmojiItem {
  char: string;
  name: string;
  skinToneSupport?: boolean;
}

export interface EmojiCategory {
  id: string;
  label: string;
  icon: string;
  emojis: EmojiItem[];
}

export type ParsedExpression =
  | { kind: 'builtin'; sticker: BuiltInSticker }
  | { kind: 'noto'; codepoint: string; url: string; label: string }
  | { kind: 'gif'; url: string; label: string };

export const SKIN_TONES = [
  { id: 'default', label: 'Default', modifier: '', swatch: '#FBBF24' },
  { id: 'light', label: 'Light', modifier: '\u{1F3FB}', swatch: '#FDE2C8' },
  { id: 'medium-light', label: 'Medium-Light', modifier: '\u{1F3FC}', swatch: '#E8BC96' },
  { id: 'medium', label: 'Medium', modifier: '\u{1F3FD}', swatch: '#C68D5B' },
  { id: 'medium-dark', label: 'Medium-Dark', modifier: '\u{1F3FE}', swatch: '#8F5934' },
  { id: 'dark', label: 'Dark', modifier: '\u{1F3FF}', swatch: '#593725' },
] as const;

const BUILTIN_TOKEN_REGEX = /^\[mv-sticker:([a-z0-9_-]+)\]$/i;
const NOTO_TOKEN_REGEX = /^\[mv-noto:([0-9a-f_]{2,32})\|([^\]]{1,48})\]$/i;
const GIF_TOKEN_REGEX = /^\[mv-gif:(https:\/\/[^\s|\]]{10,320})\|([^\]]{1,60})\]$/i;
const SAFE_CODEPOINT_REGEX = /^[0-9a-f_]{2,32}$/i;

const ALLOWED_REMOTE_MEDIA_HOSTS = new Set([
  'cdn.otakugifs.xyz',
  'fonts.gstatic.com',
  'media.tenor.com',
  'media1.tenor.com',
  'media.giphy.com',
  'i.giphy.com',
]);

const RECENT_EMOJIS_KEY = 'mv_recent_emojis_v1';
const CUSTOM_STICKERS_KEY = 'mv_custom_stickers_v1';
const FAVORITE_EXPRESSIONS_KEY = 'mv_favorite_expressions_v1';

export function isAllowedOnlineMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_REMOTE_MEDIA_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function getNotoAnimatedUrl(codepoint: string): string | null {
  const clean = codepoint.trim().toLowerCase();
  if (!SAFE_CODEPOINT_REGEX.test(clean)) return null;
  return `https://fonts.gstatic.com/s/e/notoemoji/latest/${clean}/512.webp`;
}

export function encodeStickerToken(stickerId: string): string {
  return `[mv-sticker:${stickerId}]`;
}

export function encodeNotoStickerToken(codepoint: string, label: string): string {
  const safeLabel = label.replace(/[\]|]/g, '').trim().slice(0, 40) || 'Animated Sticker';
  return `[mv-noto:${codepoint.toLowerCase()}|${safeLabel}]`;
}

export function encodeOnlineGifToken(url: string, label: string): string | null {
  if (!isAllowedOnlineMediaUrl(url)) return null;
  const safeLabel = label.replace(/[\]|]/g, '').trim().slice(0, 48) || 'GIF';
  return `[mv-gif:${url}|${safeLabel}]`;
}

export function applySkinTone(emoji: EmojiItem, modifier: string): string {
  if (!modifier || !emoji.skinToneSupport) return emoji.char;
  return emoji.char.replace(/\uFE0F/g, '') + modifier;
}

// Offline Built-in Anime Chibi & Motion Cards (work 100% offline too)
export const BUILT_IN_STICKERS: BuiltInSticker[] = [
  {
    id: 'anime-sparkle',
    kind: 'anime',
    label: 'Sparkle Hype',
    keywords: ['anime', 'sparkle', 'hype', 'excited', 'kawaii', 'star', 'happy'],
    accent: '#F59E0B',
    bgFrom: '#FEF3C7',
    bgTo: '#FDE68A',
  },
  {
    id: 'anime-blush',
    kind: 'anime',
    label: 'Shy Blush',
    keywords: ['anime', 'blush', 'shy', 'cute', 'kawaii', 'love', 'uwu'],
    accent: '#F43F5E',
    bgFrom: '#FFE4E6',
    bgTo: '#FECDD3',
  },
  {
    id: 'anime-shock',
    kind: 'anime',
    label: 'Nani?!',
    keywords: ['anime', 'shock', 'surprised', 'nani', 'bolt', 'what', 'omg'],
    accent: '#6366F1',
    bgFrom: '#E0E7FF',
    bgTo: '#C7D2FE',
  },
  {
    id: 'anime-neko',
    kind: 'anime',
    label: 'Neko Wave',
    keywords: ['anime', 'cat', 'neko', 'hello', 'hi', 'wave', 'cute'],
    accent: '#EC4899',
    bgFrom: '#FCE7F3',
    bgTo: '#FBCFE8',
  },
  {
    id: 'anime-sleepy',
    kind: 'anime',
    label: 'Sleepy Zzz',
    keywords: ['anime', 'sleep', 'tired', 'zzz', 'night', 'nap'],
    accent: '#3B82F6',
    bgFrom: '#DBEAFE',
    bgTo: '#BFDBFE',
  },
  {
    id: 'anime-fire',
    kind: 'anime',
    label: 'Power Up!',
    keywords: ['anime', 'fire', 'power', 'aura', 'lets go', 'lit', 'energy'],
    accent: '#EA580C',
    bgFrom: '#FFEDD5',
    bgTo: '#FED7AA',
  },
  {
    id: 'anime-sakura',
    kind: 'anime',
    label: 'Sakura Drift',
    keywords: ['anime', 'sakura', 'cherry', 'flower', 'chill', 'calm', 'spring'],
    accent: '#DB2777',
    bgFrom: '#FDF2F8',
    bgTo: '#FCE7F3',
  },
  {
    id: 'anime-peace',
    kind: 'anime',
    label: 'Chibi GG',
    keywords: ['anime', 'peace', 'victory', 'gg', 'win', 'yay', 'chibi'],
    accent: '#10B981',
    bgFrom: '#D1FAE5',
    bgTo: '#A7F3D0',
  },
  {
    id: 'gif-confetti',
    kind: 'gif',
    label: 'Party Time',
    keywords: ['gif', 'party', 'confetti', 'celebrate', 'congrats', 'yay'],
    accent: '#F59E0B',
    bgFrom: '#1E1B4B',
    bgTo: '#312E81',
  },
  {
    id: 'gif-heartburst',
    kind: 'gif',
    label: 'Love Burst',
    keywords: ['gif', 'heart', 'love', 'romance', 'kiss', 'cute'],
    accent: '#FB7185',
    bgFrom: '#4C0519',
    bgTo: '#881337',
  },
  {
    id: 'gif-loading',
    kind: 'gif',
    label: 'Brain Loading',
    keywords: ['gif', 'loading', 'thinking', 'wait', 'hmm', 'buffering'],
    accent: '#38BDF8',
    bgFrom: '#0F172A',
    bgTo: '#1E293B',
  },
  {
    id: 'gif-vibing',
    kind: 'gif',
    label: 'Music Vibe',
    keywords: ['gif', 'music', 'vibe', 'dance', 'beats', 'jam', 'party'],
    accent: '#A855F7',
    bgFrom: '#2E1065',
    bgTo: '#4C1D95',
  },
  {
    id: 'gif-mindblown',
    kind: 'gif',
    label: 'Mind Blown',
    keywords: ['gif', 'mind', 'blown', 'woah', 'epic', 'crazy', 'boom'],
    accent: '#F97316',
    bgFrom: '#431407',
    bgTo: '#7C2D12',
  },
  {
    id: 'gif-coffee',
    kind: 'gif',
    label: 'Coffee Boost',
    keywords: ['gif', 'coffee', 'morning', 'tea', 'break', 'chill'],
    accent: '#D97706',
    bgFrom: '#292524',
    bgTo: '#44403C',
  },
  {
    id: 'gif-rocket',
    kind: 'gif',
    label: 'Ship It!',
    keywords: ['gif', 'rocket', 'launch', 'ship', 'fast', 'moon', 'go'],
    accent: '#22D3EE',
    bgFrom: '#083344',
    bgTo: '#164E63',
  },
  {
    id: 'gif-thumbs',
    kind: 'gif',
    label: 'Approved!',
    keywords: ['gif', 'thumbs', 'ok', 'yes', 'nice', 'approved', 'cool'],
    accent: '#34D399',
    bgFrom: '#064E3B',
    bgTo: '#065F46',
  },
];

/**
 * Verified online Animated Stickers served from Google Noto Animated Emoji CDN
 * (all 64 codepoints verified 200 OK as 512px looping animated WebP).
 */
export const ONLINE_ANIMATED_STICKERS: OnlineAnimatedSticker[] = [
  // Pack 1: Animated Reactions (24)
  { id: 'noto-rofl', codepoint: '1f923', pack: 'reactions', label: 'ROFL', fallbackEmoji: '🤣', keywords: ['laugh', 'rofl', 'funny', 'lol'] },
  { id: 'noto-joy', codepoint: '1f602', pack: 'reactions', label: 'Tears of Joy', fallbackEmoji: '😂', keywords: ['laugh', 'lol', 'funny', 'cry'] },
  { id: 'noto-heart-eyes', codepoint: '1f60d', pack: 'reactions', label: 'Heart Eyes', fallbackEmoji: '😍', keywords: ['love', 'adore', 'heart', 'crush'] },
  { id: 'noto-hearts', codepoint: '1f970', pack: 'reactions', label: 'In Love', fallbackEmoji: '🥰', keywords: ['love', 'warm', 'cute', 'happy'] },
  { id: 'noto-kiss', codepoint: '1f618', pack: 'reactions', label: 'Blow Kiss', fallbackEmoji: '😘', keywords: ['kiss', 'love', 'flirt'] },
  { id: 'noto-cool', codepoint: '1f60e', pack: 'reactions', label: 'Cool Shades', fallbackEmoji: '😎', keywords: ['cool', 'boss', 'sunglasses'] },
  { id: 'noto-star-struck', codepoint: '1f929', pack: 'reactions', label: 'Star Struck', fallbackEmoji: '🤩', keywords: ['wow', 'star', 'amazed', 'hype'] },
  { id: 'noto-wink', codepoint: '1f609', pack: 'reactions', label: 'Wink', fallbackEmoji: '😉', keywords: ['wink', 'playful', 'flirt'] },
  { id: 'noto-hug', codepoint: '1f917', pack: 'reactions', label: 'Big Hug', fallbackEmoji: '🤗', keywords: ['hug', 'warm', 'care'] },
  { id: 'noto-giggle', codepoint: '1f92d', pack: 'reactions', label: 'Giggle', fallbackEmoji: '🤭', keywords: ['oops', 'giggle', 'shy'] },
  { id: 'noto-thinking', codepoint: '1f914', pack: 'reactions', label: 'Thinking', fallbackEmoji: '🤔', keywords: ['think', 'hmm', 'wonder'] },
  { id: 'noto-mindblown', codepoint: '1f92f', pack: 'reactions', label: 'Mind Blown', fallbackEmoji: '🤯', keywords: ['shock', 'mind', 'blown', 'woah'] },
  { id: 'noto-flushed', codepoint: '1f633', pack: 'reactions', label: 'Flushed', fallbackEmoji: '😳', keywords: ['shy', 'blush', 'oops', 'embarrassed'] },
  { id: 'noto-pleading', codepoint: '1f97a', pack: 'reactions', label: 'Please', fallbackEmoji: '🥺', keywords: ['please', 'cute', 'puppy'] },
  { id: 'noto-holding-tears', codepoint: '1f979', pack: 'reactions', label: 'Touched', fallbackEmoji: '🥹', keywords: ['touched', 'aww', 'cute', 'tears'] },
  { id: 'noto-sob', codepoint: '1f62d', pack: 'reactions', label: 'Crying', fallbackEmoji: '😭', keywords: ['cry', 'sad', 'sob'] },
  { id: 'noto-melting', codepoint: '1fae0', pack: 'reactions', label: 'Melting', fallbackEmoji: '🫠', keywords: ['melt', 'awkward', 'hot', 'shy'] },
  { id: 'noto-salute', codepoint: '1fae1', pack: 'reactions', label: 'Salute', fallbackEmoji: '🫡', keywords: ['salute', 'yes', 'sir', 'respect'] },
  { id: 'noto-scream', codepoint: '1f631', pack: 'reactions', label: 'Shocked', fallbackEmoji: '😱', keywords: ['scared', 'omg', 'shock'] },
  { id: 'noto-sleep', codepoint: '1f634', pack: 'reactions', label: 'Sleepy', fallbackEmoji: '😴', keywords: ['sleep', 'tired', 'zzz', 'night'] },
  { id: 'noto-eyeroll', codepoint: '1f644', pack: 'reactions', label: 'Eye Roll', fallbackEmoji: '🙄', keywords: ['whatever', 'eyeroll', 'bruh'] },
  { id: 'noto-rage', codepoint: '1f621', pack: 'reactions', label: 'Angry', fallbackEmoji: '😡', keywords: ['angry', 'mad', 'rage'] },
  { id: 'noto-devil', codepoint: '1f608', pack: 'reactions', label: 'Mischief', fallbackEmoji: '😈', keywords: ['devil', 'evil', 'hehe'] },
  { id: 'noto-zany', codepoint: '1f92a', pack: 'reactions', label: 'Goofy', fallbackEmoji: '🤪', keywords: ['crazy', 'goofy', 'silly'] },

  // Pack 2: Hearts, Hands & Sparks (16)
  { id: 'noto-red-heart', codepoint: '2764', pack: 'hearts', label: 'Red Heart', fallbackEmoji: '❤️', keywords: ['heart', 'love', 'red'] },
  { id: 'noto-sparkle-heart', codepoint: '1f496', pack: 'hearts', label: 'Sparkle Heart', fallbackEmoji: '💖', keywords: ['heart', 'pink', 'sparkle', 'love'] },
  { id: 'noto-heart-hands', codepoint: '1faf6', pack: 'hearts', label: 'Heart Hands', fallbackEmoji: '🫶', keywords: ['love', 'heart', 'hands', 'thanks'] },
  { id: 'noto-broken-heart', codepoint: '1f494', pack: 'hearts', label: 'Heartbreak', fallbackEmoji: '💔', keywords: ['sad', 'broken', 'heart'] },
  { id: 'noto-fire', codepoint: '1f525', pack: 'hearts', label: 'On Fire', fallbackEmoji: '🔥', keywords: ['fire', 'lit', 'hot', 'awesome'] },
  { id: 'noto-sparkles', codepoint: '2728', pack: 'hearts', label: 'Sparkles', fallbackEmoji: '✨', keywords: ['magic', 'sparkle', 'anime', 'shine'] },
  { id: 'noto-100', codepoint: '1f4af', pack: 'hearts', label: '100 Percent', fallbackEmoji: '💯', keywords: ['100', 'perfect', 'agree', 'facts'] },
  { id: 'noto-boom', codepoint: '1f4a5', pack: 'hearts', label: 'Boom!', fallbackEmoji: '💥', keywords: ['boom', 'bang', 'impact', 'anime'] },
  { id: 'noto-thumbsup', codepoint: '1f44d', pack: 'hearts', label: 'Thumbs Up', fallbackEmoji: '👍', keywords: ['yes', 'ok', 'good', 'like'] },
  { id: 'noto-clap', codepoint: '1f44f', pack: 'hearts', label: 'Applause', fallbackEmoji: '👏', keywords: ['clap', 'bravo', 'congrats'] },
  { id: 'noto-pray', codepoint: '1f64f', pack: 'hearts', label: 'Thank You', fallbackEmoji: '🙏', keywords: ['thanks', 'please', 'pray'] },
  { id: 'noto-wave', codepoint: '1f44b', pack: 'hearts', label: 'Wave Hi', fallbackEmoji: '👋', keywords: ['hello', 'hi', 'bye', 'wave'] },
  { id: 'noto-peace', codepoint: '270c', pack: 'hearts', label: 'Peace', fallbackEmoji: '✌️', keywords: ['peace', 'victory', 'cool'] },
  { id: 'noto-muscle', codepoint: '1f4aa', pack: 'hearts', label: 'Strong', fallbackEmoji: '💪', keywords: ['strong', 'gym', 'power', 'you got this'] },
  { id: 'noto-handshake', codepoint: '1f91d', pack: 'hearts', label: 'Deal!', fallbackEmoji: '🤝', keywords: ['deal', 'agree', 'friend'] },
  { id: 'noto-check', codepoint: '2705', pack: 'hearts', label: 'Done!', fallbackEmoji: '✅', keywords: ['yes', 'done', 'check', 'ok'] },

  // Pack 3: Party & Celebration (12)
  { id: 'noto-party-face', codepoint: '1f973', pack: 'celebrate', label: 'Party Face', fallbackEmoji: '🥳', keywords: ['party', 'birthday', 'yay'] },
  { id: 'noto-popper', codepoint: '1f389', pack: 'celebrate', label: 'Confetti', fallbackEmoji: '🎉', keywords: ['party', 'celebrate', 'congrats'] },
  { id: 'noto-confetti-ball', codepoint: '1f38a', pack: 'celebrate', label: 'Celebration', fallbackEmoji: '🎊', keywords: ['party', 'yay', 'celebrate'] },
  { id: 'noto-cake', codepoint: '1f382', pack: 'celebrate', label: 'Birthday Cake', fallbackEmoji: '🎂', keywords: ['birthday', 'cake', 'bday'] },
  { id: 'noto-gift', codepoint: '1f381', pack: 'celebrate', label: 'Surprise Gift', fallbackEmoji: '🎁', keywords: ['gift', 'present', 'birthday'] },
  { id: 'noto-balloon', codepoint: '1f388', pack: 'celebrate', label: 'Balloon', fallbackEmoji: '🎈', keywords: ['party', 'balloon', 'fun'] },
  { id: 'noto-fireworks', codepoint: '1f386', pack: 'celebrate', label: 'Fireworks', fallbackEmoji: '🎆', keywords: ['fireworks', 'new year', 'celebrate'] },
  { id: 'noto-trophy', codepoint: '1f3c6', pack: 'celebrate', label: 'Champion', fallbackEmoji: '🏆', keywords: ['win', 'trophy', 'gg', 'champion'] },
  { id: 'noto-rocket', codepoint: '1f680', pack: 'celebrate', label: 'Rocket Launch', fallbackEmoji: '🚀', keywords: ['rocket', 'ship', 'fast', 'moon'] },
  { id: 'noto-cheers', codepoint: '1f37b', pack: 'celebrate', label: 'Cheers!', fallbackEmoji: '🍻', keywords: ['cheers', 'drink', 'party'] },
  { id: 'noto-raised-hands', codepoint: '1f64c', pack: 'celebrate', label: 'Hooray!', fallbackEmoji: '🙌', keywords: ['yay', 'hooray', 'win'] },
  { id: 'noto-glowing-star', codepoint: '1f31f', pack: 'celebrate', label: 'Superstar', fallbackEmoji: '🌟', keywords: ['star', 'shine', 'awesome'] },

  // Pack 4: Cute Characters, Nature & Food (12)
  { id: 'noto-sakura', codepoint: '1f338', pack: 'cute', label: 'Sakura', fallbackEmoji: '🌸', keywords: ['anime', 'flower', 'cherry', 'spring'] },
  { id: 'noto-cat-love', codepoint: '1f63b', pack: 'cute', label: 'Neko Love', fallbackEmoji: '😻', keywords: ['cat', 'neko', 'love', 'anime'] },
  { id: 'noto-cat-happy', codepoint: '1f63a', pack: 'cute', label: 'Happy Neko', fallbackEmoji: '😺', keywords: ['cat', 'neko', 'smile'] },
  { id: 'noto-ghost', codepoint: '1f47b', pack: 'cute', label: 'Cute Ghost', fallbackEmoji: '👻', keywords: ['ghost', 'boo', 'cute'] },
  { id: 'noto-robot', codepoint: '1f916', pack: 'cute', label: 'Bot Buddy', fallbackEmoji: '🤖', keywords: ['robot', 'tech', 'bot'] },
  { id: 'noto-fox', codepoint: '1f98a', pack: 'cute', label: 'Kitsune Fox', fallbackEmoji: '🦊', keywords: ['fox', 'kitsune', 'anime', 'cute'] },
  { id: 'noto-unicorn', codepoint: '1f984', pack: 'cute', label: 'Unicorn', fallbackEmoji: '🦄', keywords: ['magic', 'unicorn', 'cute'] },
  { id: 'noto-dragon', codepoint: '1f409', pack: 'cute', label: 'Dragon', fallbackEmoji: '🐉', keywords: ['dragon', 'anime', 'power'] },
  { id: 'noto-butterfly', codepoint: '1f98b', pack: 'cute', label: 'Butterfly', fallbackEmoji: '🦋', keywords: ['butterfly', 'pretty', 'nature'] },
  { id: 'noto-ramen', codepoint: '1f35c', pack: 'cute', label: 'Hot Ramen', fallbackEmoji: '🍜', keywords: ['ramen', 'noodles', 'anime', 'food'] },
  { id: 'noto-coffee', codepoint: '2615', pack: 'cute', label: 'Hot Coffee', fallbackEmoji: '☕', keywords: ['coffee', 'morning', 'tea'] },
  { id: 'noto-pizza', codepoint: '1f355', pack: 'cute', label: 'Pizza Slice', fallbackEmoji: '🍕', keywords: ['pizza', 'food', 'hungry'] },
];

const STICKER_MAP = new Map(BUILT_IN_STICKERS.map((s) => [s.id, s]));

export function parseStickerToken(text?: string | null): BuiltInSticker | null {
  if (!text) return null;
  const match = text.trim().match(BUILTIN_TOKEN_REGEX);
  if (!match) return null;
  return STICKER_MAP.get(match[1].toLowerCase()) || null;
}

export function parseExpressionToken(text?: string | null): ParsedExpression | null {
  if (!text) return null;
  const trimmed = text.trim();

  const builtIn = parseStickerToken(trimmed);
  if (builtIn) {
    return { kind: 'builtin', sticker: builtIn };
  }

  const notoMatch = trimmed.match(NOTO_TOKEN_REGEX);
  if (notoMatch) {
    const url = getNotoAnimatedUrl(notoMatch[1]);
    if (url) {
      return {
        kind: 'noto',
        codepoint: notoMatch[1].toLowerCase(),
        url,
        label: notoMatch[2].trim(),
      };
    }
  }

  const gifMatch = trimmed.match(GIF_TOKEN_REGEX);
  if (gifMatch && isAllowedOnlineMediaUrl(gifMatch[1])) {
    return {
      kind: 'gif',
      url: gifMatch[1],
      label: gifMatch[2].trim(),
    };
  }

  return null;
}

export function formatStickerAwarePreview(text?: string | null): string {
  if (!text) return '';
  const parsed = parseExpressionToken(text);
  if (!parsed) return text;
  if (parsed.kind === 'builtin') {
    return parsed.sticker.kind === 'gif'
      ? `GIF · ${parsed.sticker.label}`
      : `Sticker · ${parsed.sticker.label}`;
  }
  if (parsed.kind === 'noto') {
    return `Sticker · ${parsed.label}`;
  }
  return `GIF · ${parsed.label}`;
}

/**
 * Checks whether a message contains ONLY 1 to 3 emojis (and optional whitespace)
 * so it can be displayed in crisp jumbo size in the chat stream.
 */
export function isJumboEmojiOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 28) return false;
  if (/[a-zA-Z0-9`*_~|[\]()<>@#/:;.,!?'"\\+-=]/.test(trimmed)) return false;
  try {
    const withoutSpaces = trimmed.replace(/\s+/g, '');
    const stripped = withoutSpaces.replace(
      /(\p{Extended_Pictographic}|\uFE0F|\u200D|\p{Emoji_Modifier}|[\u{1F1E6}-\u{1F1FF}])/gu,
      ''
    );
    if (stripped.length > 0) return false;
    const count = Array.from(
      withoutSpaces.matchAll(
        /(?:[\u{1F1E6}-\u{1F1FF}]{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*)/gu
      )
    ).length;
    return count >= 1 && count <= 3;
  } catch {
    return false;
  }
}

/**
 * WhatsApp-style full 8-category Emoji library (260+ curated everyday emojis)
 * with keyword search and skin-tone modifier support on hand/people gestures.
 */
export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: 'smileys',
    label: 'Smileys & People',
    icon: '😀',
    emojis: [
      { char: '😀', name: 'grinning smile happy' },
      { char: '😃', name: 'smiley big smile happy' },
      { char: '😄', name: 'smile laugh happy' },
      { char: '😁', name: 'beaming grin teeth' },
      { char: '😆', name: 'laughing xd haha' },
      { char: '😅', name: 'sweat smile whew relief' },
      { char: '🤣', name: 'rofl rolling laugh lol' },
      { char: '😂', name: 'joy laugh tears lol' },
      { char: '🙂', name: 'slightly smiling ok' },
      { char: '🙃', name: 'upside down silly' },
      { char: '🫠', name: 'melting awkward shy' },
      { char: '😉', name: 'wink playful' },
      { char: '😊', name: 'blush warm smile' },
      { char: '😇', name: 'innocent angel halo' },
      { char: '🥰', name: 'smiling hearts love adore' },
      { char: '😍', name: 'heart eyes love crush' },
      { char: '🤩', name: 'star struck excited wow' },
      { char: '😘', name: 'kiss blowing heart love' },
      { char: '😗', name: 'kissing' },
      { char: '😚', name: 'kissing closed eyes' },
      { char: '😋', name: 'yum delicious tongue' },
      { char: '😛', name: 'tongue playful' },
      { char: '😜', name: 'wink tongue crazy' },
      { char: '🤪', name: 'zany goofy silly' },
      { char: '😝', name: 'squinting tongue' },
      { char: '🤑', name: 'money mouth rich' },
      { char: '🤗', name: 'hugging warm hug' },
      { char: '🤭', name: 'hand over mouth giggle oops' },
      { char: '🫢', name: 'eyes open gasp omg' },
      { char: '🤫', name: 'shushing quiet secret' },
      { char: '🤔', name: 'thinking hmm wonder' },
      { char: '🫡', name: 'saluting yes respect' },
      { char: '🤐', name: 'zipper mouth secret' },
      { char: '🤨', name: 'raised eyebrow sus' },
      { char: '😐', name: 'neutral meh' },
      { char: '😑', name: 'expressionless deadpan' },
      { char: '😶', name: 'no mouth speechless' },
      { char: '😏', name: 'smirk smug' },
      { char: '😒', name: 'unamused side eye' },
      { char: '🙄', name: 'eye roll whatever' },
      { char: '😬', name: 'grimace awkward yikes' },
      { char: '😌', name: 'relieved peaceful calm' },
      { char: '😔', name: 'pensive sad' },
      { char: '😪', name: 'sleepy tired' },
      { char: '🤤', name: 'drooling hungry' },
      { char: '😴', name: 'sleeping zzz tired' },
      { char: '😷', name: 'mask sick' },
      { char: '🤒', name: 'thermometer fever sick' },
      { char: '🤕', name: 'bandage hurt' },
      { char: '🤢', name: 'nauseated gross' },
      { char: '🤮', name: 'vomiting sick' },
      { char: '🤧', name: 'sneezing tissue' },
      { char: '🥵', name: 'hot face sweating' },
      { char: '🥶', name: 'cold freezing' },
      { char: '🥴', name: 'woozy dizzy' },
      { char: '😵', name: 'dizzy knocked out' },
      { char: '🤯', name: 'mind blown exploding head' },
      { char: '🤠', name: 'cowboy hat' },
      { char: '🥳', name: 'party birthday celebrate' },
      { char: '😎', name: 'sunglasses cool' },
      { char: '🤓', name: 'nerd glasses smart' },
      { char: '🧐', name: 'monocle inspect' },
      { char: '😕', name: 'confused' },
      { char: '😟', name: 'worried' },
      { char: '😮', name: 'open mouth surprised' },
      { char: '😯', name: 'hushed stunned' },
      { char: '😲', name: 'astonished shocked' },
      { char: '😳', name: 'flushed blushing embarrassed' },
      { char: '🥺', name: 'pleading puppy eyes please' },
      { char: '🥹', name: 'holding back tears touched aww' },
      { char: '😦', name: 'frowning open mouth' },
      { char: '😨', name: 'fearful scared' },
      { char: '😰', name: 'anxious sweat' },
      { char: '😥', name: 'sad relieved' },
      { char: '😢', name: 'crying tear sad' },
      { char: '😭', name: 'loudly crying sobbing' },
      { char: '😱', name: 'screaming fear omg' },
      { char: '😖', name: 'confounded frustrated' },
      { char: '😣', name: 'persevering struggle' },
      { char: '😓', name: 'downcast sweat' },
      { char: '😩', name: 'weary tired' },
      { char: '😤', name: 'steam nose triumph anime' },
      { char: '😡', name: 'enraged angry mad' },
      { char: '😠', name: 'angry mad' },
      { char: '🤬', name: 'cursing swearing mad' },
      { char: '😈', name: 'smiling devil mischief' },
      { char: '💀', name: 'skull dead lol' },
      { char: '💩', name: 'poop funny' },
      { char: '🤡', name: 'clown' },
      { char: '👻', name: 'ghost spooky cute' },
      { char: '👽', name: 'alien ufo' },
      { char: '🤖', name: 'robot bot' },
      { char: '👋', name: 'wave hello hi bye', skinToneSupport: true },
      { char: '🤚', name: 'raised back hand', skinToneSupport: true },
      { char: '👌', name: 'ok hand nice', skinToneSupport: true },
      { char: '✌️', name: 'victory peace anime', skinToneSupport: true },
      { char: '🤞', name: 'crossed fingers luck', skinToneSupport: true },
      { char: '🤟', name: 'love you gesture', skinToneSupport: true },
      { char: '🤘', name: 'rock on metal', skinToneSupport: true },
      { char: '🤙', name: 'call me shaka', skinToneSupport: true },
      { char: '👍', name: 'thumbs up yes ok like', skinToneSupport: true },
      { char: '👎', name: 'thumbs down no dislike', skinToneSupport: true },
      { char: '✊', name: 'raised fist solidarity', skinToneSupport: true },
      { char: '👊', name: 'fist bump brofist', skinToneSupport: true },
      { char: '👏', name: 'clapping applause bravo', skinToneSupport: true },
      { char: '🙌', name: 'raising hands hooray yay', skinToneSupport: true },
      { char: '🫶', name: 'heart hands love', skinToneSupport: true },
      { char: '🤝', name: 'handshake deal' },
      { char: '🙏', name: 'folded hands please thanks pray', skinToneSupport: true },
      { char: '💪', name: 'flexed biceps strong power', skinToneSupport: true },
      { char: '💃', name: 'woman dancing party', skinToneSupport: true },
      { char: '🕺', name: 'man dancing party', skinToneSupport: true },
    ],
  },
  {
    id: 'animals',
    label: 'Animals & Nature',
    icon: '🐻',
    emojis: [
      { char: '🐶', name: 'dog puppy pet' },
      { char: '🐱', name: 'cat neko kitty' },
      { char: '🐭', name: 'mouse cute' },
      { char: '🐹', name: 'hamster cute' },
      { char: '🐰', name: 'rabbit bunny' },
      { char: '🦊', name: 'fox kitsune anime' },
      { char: '🐻', name: 'bear teddy' },
      { char: '🐼', name: 'panda cute' },
      { char: '🐨', name: 'koala' },
      { char: '🐯', name: 'tiger' },
      { char: '🦁', name: 'lion' },
      { char: '🐮', name: 'cow' },
      { char: '🐷', name: 'pig' },
      { char: '🐸', name: 'frog pepe' },
      { char: '🐵', name: 'monkey' },
      { char: '🙈', name: 'see no evil monkey shy' },
      { char: '🙉', name: 'hear no evil monkey' },
      { char: '🙊', name: 'speak no evil monkey oops' },
      { char: '🐔', name: 'chicken' },
      { char: '🐧', name: 'penguin' },
      { char: '🐦', name: 'bird' },
      { char: '🦆', name: 'duck' },
      { char: '🦅', name: 'eagle' },
      { char: '🦉', name: 'owl night' },
      { char: '🦋', name: 'butterfly aesthetic' },
      { char: '🐝', name: 'bee honey' },
      { char: '🐢', name: 'turtle slow' },
      { char: '🐙', name: 'octopus' },
      { char: '🐬', name: 'dolphin' },
      { char: '🐳', name: 'whale' },
      { char: '🦈', name: 'shark' },
      { char: '🦄', name: 'unicorn magic' },
      { char: '🐉', name: 'dragon anime power' },
      { char: '🌸', name: 'cherry blossom sakura anime' },
      { char: '🌹', name: 'rose flower romance' },
      { char: '🌺', name: 'hibiscus flower' },
      { char: '🌻', name: 'sunflower' },
      { char: '🌼', name: 'blossom daisy' },
      { char: '🌷', name: 'tulip' },
      { char: '🌱', name: 'seedling plant grow' },
      { char: '🍀', name: 'four leaf clover luck' },
      { char: '🍁', name: 'maple leaf autumn' },
      { char: '☀️', name: 'sun sunny bright' },
      { char: '🌙', name: 'crescent moon night' },
      { char: '⭐', name: 'star favorite' },
      { char: '🌟', name: 'glowing star shine' },
      { char: '🌈', name: 'rainbow' },
      { char: '⚡', name: 'lightning bolt shock' },
      { char: '❄️', name: 'snowflake winter cold' },
      { char: '🌊', name: 'ocean wave beach' },
    ],
  },
  {
    id: 'food',
    label: 'Food & Drink',
    icon: '🍔',
    emojis: [
      { char: '🍎', name: 'apple fruit' },
      { char: '🍊', name: 'orange tangerine' },
      { char: '🍋', name: 'lemon' },
      { char: '🍌', name: 'banana' },
      { char: '🍉', name: 'watermelon summer' },
      { char: '🍇', name: 'grapes' },
      { char: '🍓', name: 'strawberry' },
      { char: '🍒', name: 'cherries' },
      { char: '🍑', name: 'peach' },
      { char: '🥭', name: 'mango' },
      { char: '🥑', name: 'avocado' },
      { char: '🥐', name: 'croissant breakfast' },
      { char: '🍕', name: 'pizza food' },
      { char: '🍔', name: 'burger' },
      { char: '🍟', name: 'fries' },
      { char: '🌭', name: 'hot dog' },
      { char: '🥪', name: 'sandwich' },
      { char: '🌮', name: 'taco' },
      { char: '🌯', name: 'burrito' },
      { char: '🍜', name: 'ramen noodles anime' },
      { char: '🍣', name: 'sushi japan' },
      { char: '🍱', name: 'bento box lunch' },
      { char: '🍙', name: 'onigiri rice ball anime' },
      { char: '🥟', name: 'dumpling gyoza' },
      { char: '🍛', name: 'curry rice' },
      { char: '🍥', name: 'naruto fish cake anime' },
      { char: '🍡', name: 'dango sweet japan' },
      { char: '🍦', name: 'ice cream' },
      { char: '🍩', name: 'donut' },
      { char: '🍪', name: 'cookie' },
      { char: '🎂', name: 'birthday cake' },
      { char: '🍰', name: 'shortcake dessert' },
      { char: '🍫', name: 'chocolate' },
      { char: '🍿', name: 'popcorn movie drama' },
      { char: '☕', name: 'coffee morning' },
      { char: '🍵', name: 'matcha green tea' },
      { char: '🧋', name: 'boba bubble tea' },
      { char: '🍺', name: 'beer drink' },
      { char: '🍻', name: 'cheers clinking beers' },
      { char: '🥂', name: 'champagne cheers toast' },
      { char: '🍷', name: 'wine' },
      { char: '🍹', name: 'cocktail tropical' },
    ],
  },
  {
    id: 'activities',
    label: 'Activities & Fun',
    icon: '⚽',
    emojis: [
      { char: '⚽', name: 'soccer football' },
      { char: '🏀', name: 'basketball' },
      { char: '🏈', name: 'american football' },
      { char: '⚾', name: 'baseball' },
      { char: '🎾', name: 'tennis' },
      { char: '🏐', name: 'volleyball' },
      { char: '🏏', name: 'cricket' },
      { char: '🏓', name: 'ping pong table tennis' },
      { char: '🏸', name: 'badminton' },
      { char: '🥊', name: 'boxing glove' },
      { char: '🏆', name: 'trophy win champion' },
      { char: '🥇', name: 'gold medal first' },
      { char: '🎯', name: 'bullseye target direct hit' },
      { char: '🎮', name: 'video game controller gaming' },
      { char: '🕹️', name: 'joystick arcade' },
      { char: '🎲', name: 'dice game luck' },
      { char: '♟️', name: 'chess strategy' },
      { char: '🎨', name: 'art palette paint' },
      { char: '🎬', name: 'clapper board movie film' },
      { char: '🎤', name: 'microphone karaoke sing' },
      { char: '🎧', name: 'headphones music vibe' },
      { char: '🎸', name: 'guitar rock music' },
      { char: '🎹', name: 'piano music' },
      { char: '🥁', name: 'drum' },
      { char: '🎉', name: 'party popper confetti' },
      { char: '🎊', name: 'confetti ball celebrate' },
      { char: '🎈', name: 'balloon party' },
      { char: '🎁', name: 'wrapped gift present' },
      { char: '🎆', name: 'fireworks' },
      { char: '✨', name: 'sparkles magic' },
    ],
  },
  {
    id: 'travel',
    label: 'Travel & Places',
    icon: '✈️',
    emojis: [
      { char: '🚗', name: 'car drive' },
      { char: '🚕', name: 'taxi cab' },
      { char: '🚌', name: 'bus' },
      { char: '🚆', name: 'train' },
      { char: '✈️', name: 'airplane flight travel' },
      { char: '🚀', name: 'rocket launch space ship' },
      { char: '🛸', name: 'ufo flying saucer' },
      { char: '⛵', name: 'sailboat' },
      { char: '🚲', name: 'bicycle bike' },
      { char: '🏠', name: 'house home' },
      { char: '🏢', name: 'office building work' },
      { char: '⛩️', name: 'torii shrine japan anime' },
      { char: '🏮', name: 'red paper lantern japan' },
      { char: '🗼', name: 'tokyo tower japan' },
      { char: '🗽', name: 'statue liberty' },
      { char: '🏖️', name: 'beach vacation umbrella' },
      { char: '🏔️', name: 'snow mountain' },
      { char: '🏕️', name: 'camping tent' },
      { char: '🌆', name: 'cityscape dusk sunset' },
      { char: '🌃', name: 'night stars city' },
      { char: '🌍', name: 'earth globe world' },
      { char: '🗺️', name: 'world map' },
    ],
  },
  {
    id: 'objects',
    label: 'Objects',
    icon: '💡',
    emojis: [
      { char: '📱', name: 'mobile phone smartphone' },
      { char: '💻', name: 'laptop computer code' },
      { char: '⌨️', name: 'keyboard typing' },
      { char: '📸', name: 'camera flash photo' },
      { char: '📹', name: 'video camera' },
      { char: '📺', name: 'tv television' },
      { char: '💡', name: 'light bulb idea bright' },
      { char: '🔋', name: 'battery power' },
      { char: '📚', name: 'books study read' },
      { char: '📝', name: 'memo note write' },
      { char: '📅', name: 'calendar schedule date' },
      { char: '📌', name: 'pushpin pin' },
      { char: '📎', name: 'paperclip attach' },
      { char: '🔒', name: 'locked private secure' },
      { char: '🔓', name: 'unlocked' },
      { char: '🔑', name: 'key secret access' },
      { char: '🛡️', name: 'shield security protect' },
      { char: '💰', name: 'money bag cash' },
      { char: '💳', name: 'credit card pay' },
      { char: '💎', name: 'gem diamond' },
      { char: '⏰', name: 'alarm clock time' },
      { char: '⏳', name: 'hourglass timer wait' },
      { char: '🔔', name: 'bell alert notification' },
      { char: '🔇', name: 'muted silent' },
      { char: '📢', name: 'loudspeaker announce' },
      { char: '✉️', name: 'envelope mail message' },
    ],
  },
  {
    id: 'symbols',
    label: 'Hearts & Symbols',
    icon: '❤️',
    emojis: [
      { char: '❤️', name: 'red heart love' },
      { char: '🩷', name: 'pink heart cute' },
      { char: '🧡', name: 'orange heart' },
      { char: '💛', name: 'yellow heart' },
      { char: '💚', name: 'green heart' },
      { char: '💙', name: 'blue heart' },
      { char: '🩵', name: 'light blue heart' },
      { char: '💜', name: 'purple heart' },
      { char: '🖤', name: 'black heart' },
      { char: '🤍', name: 'white heart' },
      { char: '💖', name: 'sparkling heart' },
      { char: '💘', name: 'heart arrow cupid' },
      { char: '💝', name: 'heart ribbon gift' },
      { char: '💔', name: 'broken heart sad' },
      { char: '❤️‍🔥', name: 'heart on fire passion' },
      { char: '🔥', name: 'fire lit hot' },
      { char: '💯', name: '100 hundred perfect' },
      { char: '💢', name: 'anger symbol anime' },
      { char: '💥', name: 'collision boom anime' },
      { char: '💫', name: 'dizzy star sparkle' },
      { char: '💦', name: 'sweat droplets anime' },
      { char: '💨', name: 'dashing away fast' },
      { char: '💤', name: 'zzz sleep' },
      { char: '💬', name: 'speech balloon chat' },
      { char: '💭', name: 'thought balloon' },
      { char: '✅', name: 'check mark done yes' },
      { char: '❌', name: 'cross mark no' },
      { char: '⚠️', name: 'warning alert' },
      { char: '❓', name: 'question mark what' },
      { char: '❗', name: 'exclamation mark' },
      { char: '🎵', name: 'musical note' },
      { char: '🎶', name: 'musical notes' },
    ],
  },
  {
    id: 'flags',
    label: 'Flags',
    icon: '🏳️',
    emojis: [
      { char: '🇺🇸', name: 'usa united states flag' },
      { char: '🇬🇧', name: 'uk united kingdom britain flag' },
      { char: '🇮🇳', name: 'india flag' },
      { char: '🇯🇵', name: 'japan anime flag' },
      { char: '🇰🇷', name: 'south korea flag' },
      { char: '🇨🇦', name: 'canada flag' },
      { char: '🇦🇺', name: 'australia flag' },
      { char: '🇩🇪', name: 'germany flag' },
      { char: '🇫🇷', name: 'france flag' },
      { char: '🇪🇸', name: 'spain flag' },
      { char: '🇮🇹', name: 'italy flag' },
      { char: '🇧🇷', name: 'brazil flag' },
      { char: '🇲🇽', name: 'mexico flag' },
      { char: '🇸🇬', name: 'singapore flag' },
      { char: '🇦🇪', name: 'uae dubai flag' },
      { char: '🇨🇭', name: 'switzerland flag' },
      { char: '🇳🇱', name: 'netherlands flag' },
      { char: '🇸🇪', name: 'sweden flag' },
      { char: '🏁', name: 'checkered race flag' },
      { char: '🚩', name: 'red flag' },
      { char: '🏳️‍🌈', name: 'rainbow pride flag' },
      { char: '🏴‍☠️', name: 'pirate flag' },
    ],
  },
];

export function loadRecentEmojis(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_KEY);
    if (!raw) return ['❤️', '😂', '🔥', '✨', '👍', '🌸', '🥳', '🙏'];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string').slice(0, 16);
    }
  } catch {
    // Ignore storage failures
  }
  return ['❤️', '😂', '🔥', '✨', '👍', '🌸', '🥳', '🙏'];
}

export function recordRecentEmoji(emoji: string): string[] {
  const existing = loadRecentEmojis().filter((e) => e !== emoji);
  const next = [emoji, ...existing].slice(0, 16);
  try {
    localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota failures
  }
  return next;
}

export function loadFavoriteExpressions(): FavoriteExpressionItem[] {
  try {
    const raw = localStorage.getItem(FAVORITE_EXPRESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is FavoriteExpressionItem =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.token === 'string' &&
        typeof item.label === 'string'
    );
  } catch {
    return [];
  }
}

export function toggleFavoriteExpression(
  item: Omit<FavoriteExpressionItem, 'createdAt'>
): FavoriteExpressionItem[] {
  const existing = loadFavoriteExpressions();
  const exists = existing.some((f) => f.token === item.token);
  const next = exists
    ? existing.filter((f) => f.token !== item.token)
    : [{ ...item, createdAt: Date.now() }, ...existing].slice(0, 36);
  try {
    localStorage.setItem(FAVORITE_EXPRESSIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors
  }
  return next;
}

export function loadCustomStickers(): CustomStickerItem[] {
  try {
    const raw = localStorage.getItem(CUSTOM_STICKERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomStickerItem =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.dataUrl === 'string' &&
        typeof item.mimeType === 'string'
    );
  } catch {
    return [];
  }
}

export function saveCustomSticker(item: CustomStickerItem): CustomStickerItem[] {
  const existing = loadCustomStickers().filter((s) => s.id !== item.id);
  const next = [item, ...existing].slice(0, 16);
  try {
    localStorage.setItem(CUSTOM_STICKERS_KEY, JSON.stringify(next));
  } catch {
    try {
      localStorage.setItem(CUSTOM_STICKERS_KEY, JSON.stringify(next.slice(0, 4)));
    } catch {
      // Ignore
    }
  }
  return next;
}

export function removeCustomSticker(id: string): CustomStickerItem[] {
  const next = loadCustomStickers().filter((s) => s.id !== id);
  try {
    localStorage.setItem(CUSTOM_STICKERS_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export async function dataUrlToFile(item: CustomStickerItem): Promise<File> {
  const res = await fetch(item.dataUrl);
  const blob = await res.blob();
  return new File([blob], item.name, { type: item.mimeType || blob.type || 'image/gif' });
}
