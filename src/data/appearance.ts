import type { AccentColorId } from '../types/protocol';

export interface AccentPaletteTokens {
  accent: string;
  accentHover: string;
  accentText: string;
  accentSoft: string;
  bubbleMe: string;
  bubbleMeBorder: string;
}

export interface AccentPreset {
  id: Exclude<AccentColorId, 'custom'>;
  name: string;
  swatchHex: string;
  light: AccentPaletteTokens;
  dark: AccentPaletteTokens;
}

export const DEFAULT_ACCENT_COLOR: AccentColorId = 'amber';
export const DEFAULT_CUSTOM_ACCENT_HEX = '#2563eb';
export const DEFAULT_BUBBLE_RADIUS = 16;
export const MIN_BUBBLE_RADIUS = 4;
export const MAX_BUBBLE_RADIUS = 26;

export interface BubbleRadiusPreset {
  id: string;
  label: string;
  px: number;
}

export const BUBBLE_RADIUS_PRESETS: BubbleRadiusPreset[] = [
  { id: 'sharp', label: 'Sharp', px: 6 },
  { id: 'soft', label: 'Soft', px: 12 },
  { id: 'classic', label: 'Classic', px: 16 },
  { id: 'round', label: 'Round', px: 24 },
];

export const ACCENT_PRESETS: AccentPreset[] = [
  {
    id: 'amber',
    name: 'Amber',
    swatchHex: '#d97706',
    light: {
      accent: '#b8730b',
      accentHover: '#9e6107',
      accentText: '#ffffff',
      accentSoft: 'rgba(184, 115, 11, 0.12)',
      bubbleMe: '#fdf3e1',
      bubbleMeBorder: 'rgba(184, 115, 11, 0.28)',
    },
    dark: {
      accent: '#e2a43b',
      accentHover: '#eda93e',
      accentText: '#090b0e',
      accentSoft: 'rgba(226, 164, 59, 0.15)',
      bubbleMe: '#221d14',
      bubbleMeBorder: 'rgba(226, 164, 59, 0.28)',
    },
  },
  {
    id: 'emerald',
    name: 'Emerald',
    swatchHex: '#10b981',
    light: {
      accent: '#059669',
      accentHover: '#047857',
      accentText: '#ffffff',
      accentSoft: 'rgba(5, 150, 105, 0.12)',
      bubbleMe: '#e6f7f0',
      bubbleMeBorder: 'rgba(5, 150, 105, 0.28)',
    },
    dark: {
      accent: '#34d399',
      accentHover: '#4ade80',
      accentText: '#061510',
      accentSoft: 'rgba(52, 211, 153, 0.15)',
      bubbleMe: '#12241d',
      bubbleMeBorder: 'rgba(52, 211, 153, 0.30)',
    },
  },
  {
    id: 'ocean',
    name: 'Ocean',
    swatchHex: '#0ea5e9',
    light: {
      accent: '#0284c7',
      accentHover: '#0369a1',
      accentText: '#ffffff',
      accentSoft: 'rgba(2, 132, 199, 0.12)',
      bubbleMe: '#e6f4fd',
      bubbleMeBorder: 'rgba(2, 132, 199, 0.28)',
    },
    dark: {
      accent: '#38bdf8',
      accentHover: '#5ccaf9',
      accentText: '#07131a',
      accentSoft: 'rgba(56, 189, 248, 0.15)',
      bubbleMe: '#11212c',
      bubbleMeBorder: 'rgba(56, 189, 248, 0.30)',
    },
  },
  {
    id: 'indigo',
    name: 'Indigo',
    swatchHex: '#6366f1',
    light: {
      accent: '#4f46e5',
      accentHover: '#4338ca',
      accentText: '#ffffff',
      accentSoft: 'rgba(79, 70, 229, 0.12)',
      bubbleMe: '#ececfe',
      bubbleMeBorder: 'rgba(79, 70, 229, 0.28)',
    },
    dark: {
      accent: '#818cf8',
      accentHover: '#969ffa',
      accentText: '#0b0d1f',
      accentSoft: 'rgba(129, 140, 248, 0.16)',
      bubbleMe: '#1a1c30',
      bubbleMeBorder: 'rgba(129, 140, 248, 0.32)',
    },
  },
  {
    id: 'violet',
    name: 'Violet',
    swatchHex: '#8b5cf6',
    light: {
      accent: '#7c3aed',
      accentHover: '#6d28d9',
      accentText: '#ffffff',
      accentSoft: 'rgba(124, 58, 237, 0.12)',
      bubbleMe: '#f2ebfe',
      bubbleMeBorder: 'rgba(124, 58, 237, 0.28)',
    },
    dark: {
      accent: '#a78bfa',
      accentHover: '#b8a1fb',
      accentText: '#110b20',
      accentSoft: 'rgba(167, 139, 250, 0.16)',
      bubbleMe: '#201930',
      bubbleMeBorder: 'rgba(167, 139, 250, 0.32)',
    },
  },
  {
    id: 'rose',
    name: 'Rose',
    swatchHex: '#f43f5e',
    light: {
      accent: '#e11d48',
      accentHover: '#be123c',
      accentText: '#ffffff',
      accentSoft: 'rgba(225, 29, 72, 0.11)',
      bubbleMe: '#fde9ee',
      bubbleMeBorder: 'rgba(225, 29, 72, 0.26)',
    },
    dark: {
      accent: '#fb7185',
      accentHover: '#fc8a9b',
      accentText: '#1d090e',
      accentSoft: 'rgba(251, 113, 133, 0.16)',
      bubbleMe: '#2b161b',
      bubbleMeBorder: 'rgba(251, 113, 133, 0.30)',
    },
  },
  {
    id: 'teal',
    name: 'Teal',
    swatchHex: '#14b8a6',
    light: {
      accent: '#0d9488',
      accentHover: '#0f766e',
      accentText: '#ffffff',
      accentSoft: 'rgba(13, 148, 136, 0.12)',
      bubbleMe: '#e6f7f5',
      bubbleMeBorder: 'rgba(13, 148, 136, 0.28)',
    },
    dark: {
      accent: '#2dd4bf',
      accentHover: '#4ee0ce',
      accentText: '#071715',
      accentSoft: 'rgba(45, 212, 191, 0.15)',
      bubbleMe: '#122524',
      bubbleMeBorder: 'rgba(45, 212, 191, 0.30)',
    },
  },
];

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6})$/;
const APPEARANCE_CACHE_KEY = 'mv_appearance_cache';

export function normalizeHexColor(input?: string): string {
  const trimmed = String(input || '').trim();
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase();
  return DEFAULT_CUSTOM_ACCENT_HEX;
}

export function clampBubbleRadius(radius?: number): number {
  const num = Number(radius);
  if (!Number.isFinite(num)) return DEFAULT_BUBBLE_RADIUS;
  return Math.max(MIN_BUBBLE_RADIUS, Math.min(MAX_BUBBLE_RADIUS, Math.round(num)));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex).slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toPart = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toPart(r)}${toPart(g)}${toPart(b)}`;
}

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  ratioB: number
): [number, number, number] {
  const t = Math.max(0, Math.min(1, ratioB));
  return [
    a[0] * (1 - t) + b[0] * t,
    a[1] * (1 - t) + b[1] * t,
    a[2] * (1 - t) + b[2] * t,
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/**
 * Derives accessible Light and Dark UI tokens from any arbitrary 6-digit hex color.
 */
export function deriveCustomAccentTokens(hex: string, isDark: boolean): AccentPaletteTokens {
  const base = hexToRgb(hex);
  const lum = relativeLuminance(base);

  // Ensure adequate visibility on light/dark surfaces while staying faithful to user's hue
  let adjusted = base;
  if (isDark && lum < 0.16) {
    adjusted = mixRgb(base, [255, 255, 255], 0.36);
  } else if (!isDark && lum > 0.62) {
    adjusted = mixRgb(base, [15, 23, 42], 0.32);
  }

  const hoverRgb = isDark
    ? mixRgb(adjusted, [255, 255, 255], 0.12)
    : mixRgb(adjusted, [0, 0, 0], 0.14);

  const accentHex = rgbToHex(...adjusted);
  const accentHoverHex = rgbToHex(...hoverRgb);
  const accentText = relativeLuminance(adjusted) > 0.42 ? '#090b0e' : '#ffffff';

  const [r, g, b] = adjusted.map((n) => Math.round(n));
  const bubbleRgb = isDark
    ? mixRgb([17, 21, 27], adjusted, 0.16)
    : mixRgb([255, 255, 255], adjusted, 0.12);

  return {
    accent: accentHex,
    accentHover: accentHoverHex,
    accentText,
    accentSoft: `rgba(${r}, ${g}, ${b}, ${isDark ? 0.16 : 0.12})`,
    bubbleMe: rgbToHex(...bubbleRgb),
    bubbleMeBorder: `rgba(${r}, ${g}, ${b}, ${isDark ? 0.32 : 0.28})`,
  };
}

export function resolveAccentTokens(
  accentColor: AccentColorId,
  customAccentHex: string | undefined,
  isDark: boolean
): AccentPaletteTokens {
  if (accentColor === 'custom') {
    return deriveCustomAccentTokens(normalizeHexColor(customAccentHex), isDark);
  }
  const preset = ACCENT_PRESETS.find((p) => p.id === accentColor) || ACCENT_PRESETS[0];
  return isDark ? preset.dark : preset.light;
}

export interface AppearanceVisualPrefs {
  accentColor: AccentColorId;
  customAccentHex?: string;
  bubbleRadius: number;
}

export function readCachedAppearancePrefs(): AppearanceVisualPrefs {
  try {
    const raw = localStorage.getItem(APPEARANCE_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppearanceVisualPrefs>;
      const validIds: AccentColorId[] = [
        'amber',
        'emerald',
        'ocean',
        'indigo',
        'violet',
        'rose',
        'teal',
        'custom',
      ];
      const accentColor = validIds.includes(parsed.accentColor as AccentColorId)
        ? (parsed.accentColor as AccentColorId)
        : DEFAULT_ACCENT_COLOR;
      return {
        accentColor,
        customAccentHex: normalizeHexColor(parsed.customAccentHex),
        bubbleRadius: clampBubbleRadius(parsed.bubbleRadius),
      };
    }
  } catch {
    // Ignore storage restriction
  }
  return {
    accentColor: DEFAULT_ACCENT_COLOR,
    customAccentHex: DEFAULT_CUSTOM_ACCENT_HEX,
    bubbleRadius: DEFAULT_BUBBLE_RADIUS,
  };
}

export function applyAppearanceToDom(prefs: AppearanceVisualPrefs, isDark: boolean): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const tokens = resolveAccentTokens(prefs.accentColor, prefs.customAccentHex, isDark);
  const radius = clampBubbleRadius(prefs.bubbleRadius);
  const tailRadius = Math.max(3, Math.round(radius * 0.36));

  root.style.setProperty('--mv-accent', tokens.accent);
  root.style.setProperty('--mv-accent-hover', tokens.accentHover);
  root.style.setProperty('--mv-accent-text', tokens.accentText);
  root.style.setProperty('--mv-accent-soft', tokens.accentSoft);
  root.style.setProperty('--mv-bubble-me', tokens.bubbleMe);
  root.style.setProperty('--mv-bubble-me-border', tokens.bubbleMeBorder);
  root.style.setProperty('--mv-bubble-radius', `${radius}px`);
  root.style.setProperty('--mv-bubble-tail-radius', `${tailRadius}px`);

  try {
    localStorage.setItem(
      APPEARANCE_CACHE_KEY,
      JSON.stringify({
        accentColor: prefs.accentColor,
        customAccentHex: normalizeHexColor(prefs.customAccentHex),
        bubbleRadius: radius,
      })
    );
  } catch {
    // Ignore storage errors
  }
}
