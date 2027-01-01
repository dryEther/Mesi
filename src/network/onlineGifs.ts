import { isAllowedOnlineMediaUrl } from '../data/stickers';

export interface OnlineGifItem {
  id: string;
  url: string;
  reaction: string;
  label: string;
}

export interface GifMoodCategory {
  id: string;
  label: string;
  reactions: string[];
}

const OTAKU_API_BASE = 'https://api.otakugifs.xyz/gif';

/**
 * Full 70 SFW anime reaction tags supported by api.otakugifs.xyz
 * mapped with friendly search synonyms so users can type everyday words
 * (e.g. "lol", "omg", "goodnight", "congrats", "hi", "thanks").
 */
const REACTION_SYNONYMS: Record<string, string[]> = {
  happy: ['happy', 'joy', 'glad', 'yay', 'good', 'great'],
  celebrate: ['celebrate', 'party', 'congrats', 'congratulations', 'birthday', 'hooray'],
  cheers: ['cheers', 'drink', 'toast', 'party'],
  clap: ['clap', 'applause', 'bravo', 'nice'],
  cool: ['cool', 'boss', 'awesome', 'swag', 'chill'],
  cry: ['cry', 'sad', 'tears', 'sob'],
  cuddle: ['cuddle', 'cozy', 'snuggle', 'cute'],
  dance: ['dance', 'vibe', 'music', 'groove', 'party'],
  facepalm: ['facepalm', 'bruh', 'fail', 'oops', 'smh'],
  happy_wave: [],
  hug: ['hug', 'comfort', 'care', 'love'],
  kiss: ['kiss', 'romance', 'love', 'mwah'],
  laugh: ['laugh', 'lol', 'lmao', 'haha', 'rofl', 'funny'],
  love: ['love', 'heart', 'crush', 'adore', 'cute'],
  blush: ['blush', 'shy', 'cute', 'embarrassed', 'flushed'],
  brofist: ['brofist', 'fistbump', 'bro', 'deal', 'team'],
  confused: ['confused', 'what', 'huh', 'question', 'lost'],
  mad: ['mad', 'angry', 'rage', 'annoyed'],
  nervous: ['nervous', 'anxious', 'sweat', 'uh oh'],
  no: ['no', 'nope', 'nah', 'stop', 'deny'],
  pat: ['pat', 'headpat', 'good job', 'comfort', 'cute'],
  peek: ['peek', 'hiding', 'watching', 'hi'],
  pout: ['pout', 'hmph', 'sulk', 'cute'],
  run: ['run', 'escape', 'bye', 'fast', 'late'],
  sad: ['sad', 'down', 'miss', 'lonely'],
  scared: ['scared', 'fear', 'spooky', 'omg'],
  shrug: ['shrug', 'idk', 'whatever', 'dunno'],
  shy: ['shy', 'timid', 'blush', 'uwu'],
  sigh: ['sigh', 'tired', 'phew', 'relief'],
  sip: ['sip', 'tea', 'coffee', 'drama', 'chill'],
  sleep: ['sleep', 'goodnight', 'gn', 'nap', 'zzz', 'bed'],
  slowclap: ['slowclap', 'sarcastic', 'bravo'],
  smile: ['smile', 'sweet', 'warm', 'nice'],
  smug: ['smug', 'heh', 'clever', 'smart'],
  sorry: ['sorry', 'apology', 'forgive', 'my bad'],
  stare: ['stare', 'sus', 'suspicious', 'watching'],
  stop: ['stop', 'wait', 'halt', 'hold on'],
  surprised: ['surprised', 'shock', 'nani', 'omg', 'whoa'],
  sweat: ['sweat', 'awkward', 'phew', 'nervous'],
  thumbsup: ['thumbsup', 'ok', 'yes', 'good', 'approved', 'nice', 'like'],
  tired: ['tired', 'exhausted', 'done', 'sleepy'],
  wave: ['wave', 'hi', 'hello', 'hey', 'bye', 'goodbye'],
  wink: ['wink', 'flirt', 'playful', 'gotcha'],
  woah: ['woah', 'wow', 'amazed', 'epic', 'mindblown'],
  yawn: ['yawn', 'sleepy', 'bored', 'morning'],
  yay: ['yay', 'woohoo', 'hype', 'excited', 'win', 'gg'],
  yes: ['yes', 'yep', 'agree', 'sure', 'definitely'],
  airkiss: ['airkiss', 'kiss', 'love'],
  bleh: ['bleh', 'tongue', 'silly', 'tease'],
  evillaugh: ['evil', 'hehe', 'villain', 'scheme'],
  headbang: ['headbang', 'rock', 'music', 'metal'],
  huh: ['huh', 'what', 'confused'],
  nom: ['nom', 'eat', 'hungry', 'food', 'snack'],
  nyah: ['nyah', 'cat', 'neko', 'cute'],
  poke: ['poke', 'hey', 'attention'],
  punch: ['punch', 'fight', 'power', 'boom'],
  roll: ['roll', 'bored', 'dramatic'],
  shout: ['shout', 'yell', 'loud', 'hype'],
  sing: ['sing', 'karaoke', 'music'],
  tickle: ['tickle', 'laugh', 'play'],
};

export const ALL_ANIME_REACTIONS = Object.keys(REACTION_SYNONYMS).filter(
  (k) => REACTION_SYNONYMS[k].length > 0
);

export const GIF_MOOD_CATEGORIES: GifMoodCategory[] = [
  {
    id: 'trending',
    label: 'Trending',
    reactions: ['happy', 'yay', 'laugh', 'love', 'dance', 'thumbsup', 'blush', 'woah'],
  },
  {
    id: 'happy',
    label: 'Happy',
    reactions: ['happy', 'smile', 'yay', 'celebrate', 'cheers', 'clap'],
  },
  {
    id: 'love',
    label: 'Love',
    reactions: ['love', 'hug', 'blush', 'cuddle', 'kiss', 'pat'],
  },
  {
    id: 'laugh',
    label: 'LOL',
    reactions: ['laugh', 'smug', 'evillaugh', 'bleh', 'tickle', 'wink'],
  },
  {
    id: 'react',
    label: 'React',
    reactions: ['surprised', 'woah', 'facepalm', 'confused', 'shrug', 'stare'],
  },
  {
    id: 'vibe',
    label: 'Vibe',
    reactions: ['dance', 'cool', 'sip', 'sing', 'headbang', 'brofist'],
  },
  {
    id: 'hello',
    label: 'Hi & Bye',
    reactions: ['wave', 'peek', 'thumbsup', 'yes', 'no', 'sorry'],
  },
  {
    id: 'mood',
    label: 'Mood',
    reactions: ['sleep', 'tired', 'sigh', 'pout', 'cry', 'mad'],
  },
];

function formatReactionLabel(reaction: string): string {
  const map: Record<string, string> = {
    thumbsup: 'Thumbs Up',
    brofist: 'Bro Fist',
    facepalm: 'Facepalm',
    slowclap: 'Slow Clap',
    evillaugh: 'Evil Laugh',
    airkiss: 'Air Kiss',
    headbang: 'Headbang',
  };
  if (map[reaction]) return map[reaction];
  return reaction.charAt(0).toUpperCase() + reaction.slice(1);
}

// Lightweight in-memory session cache so switching tabs feels instant
const reactionCache = new Map<string, OnlineGifItem[]>();

async function fetchSingleReactionGif(reaction: string): Promise<OnlineGifItem | null> {
  if (!ALL_ANIME_REACTIONS.includes(reaction)) return null;
  try {
    const res = await fetch(`${OTAKU_API_BASE}?reaction=${encodeURIComponent(reaction)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { url?: unknown };
    if (typeof data?.url !== 'string' || !isAllowedOnlineMediaUrl(data.url)) {
      return null;
    }
    return {
      id: `${reaction}_${data.url.slice(-14)}`,
      url: data.url,
      reaction,
      label: formatReactionLabel(reaction),
    };
  } catch {
    return null;
  }
}

/**
 * Fetches a diverse batch of real online anime reaction GIFs for a mood category
 * or search query, deduplicating URLs and caching results per session.
 */
export async function fetchOnlineGifs(params: {
  moodId: string;
  query?: string;
  count?: number;
  forceMore?: boolean;
}): Promise<OnlineGifItem[]> {
  const cleanQuery = (params.query || '').trim().toLowerCase();
  const count = params.count ?? 8;

  let targetReactions: string[] = [];
  if (cleanQuery) {
    targetReactions = ALL_ANIME_REACTIONS.filter((r) => {
      if (r.includes(cleanQuery)) return true;
      return (REACTION_SYNONYMS[r] || []).some((syn) => syn.includes(cleanQuery));
    });
    if (targetReactions.length === 0) {
      // Fallback to versatile reactions if user typed an uncommon word
      targetReactions = ['surprised', 'laugh', 'happy', 'confused'];
    }
  } else {
    const mood = GIF_MOOD_CATEGORIES.find((m) => m.id === params.moodId) || GIF_MOOD_CATEGORIES[0];
    targetReactions = mood.reactions;
  }

  const cacheKey = cleanQuery ? `q:${cleanQuery}` : `m:${params.moodId}`;
  const existing = reactionCache.get(cacheKey) || [];
  if (!params.forceMore && existing.length >= count) {
    return existing;
  }

  const requests: Promise<OnlineGifItem | null>[] = [];
  for (let i = 0; i < count; i++) {
    const reaction = targetReactions[i % targetReactions.length];
    requests.push(fetchSingleReactionGif(reaction));
  }

  const results = await Promise.all(requests);
  const seen = new Set(existing.map((item) => item.url));
  const merged = [...existing];
  for (const item of results) {
    if (item && !seen.has(item.url)) {
      seen.add(item.url);
      merged.push(item);
    }
  }
  reactionCache.set(cacheKey, merged);
  return merged;
}
