import type { ChatWallpaperId, MessageTextSize } from '../types/protocol';

export interface WallpaperPreset {
  id: Exclude<ChatWallpaperId, 'custom'>;
  name: string;
  swatchStyle: React.CSSProperties;
}

export const WALLPAPER_PRESETS: WallpaperPreset[] = [
  {
    id: 'default',
    name: 'Default',
    swatchStyle: {
      background: 'var(--mv-bg)',
    },
  },
  {
    id: 'subtle-grid',
    name: 'Dot Grid',
    swatchStyle: {
      backgroundColor: 'var(--mv-bg)',
      backgroundImage:
        'radial-gradient(color-mix(in srgb, var(--mv-text) 14%, transparent) 1px, transparent 1px)',
      backgroundSize: '18px 18px',
    },
  },
  {
    id: 'soft-aurora',
    name: 'Aurora',
    swatchStyle: {
      backgroundImage:
        'radial-gradient(circle at 18% 15%, rgba(16, 185, 129, 0.16), transparent 45%), radial-gradient(circle at 85% 75%, rgba(56, 189, 248, 0.15), transparent 50%), linear-gradient(180deg, var(--mv-bg), var(--mv-surface-2))',
    },
  },
  {
    id: 'warm-linen',
    name: 'Warm Sand',
    swatchStyle: {
      backgroundImage:
        'radial-gradient(circle at 80% 10%, rgba(245, 158, 11, 0.14), transparent 42%), radial-gradient(circle at 15% 85%, rgba(217, 119, 6, 0.10), transparent 48%), linear-gradient(180deg, var(--mv-bg), var(--mv-surface-2))',
    },
  },
  {
    id: 'midnight-slate',
    name: 'Slate Dusk',
    swatchStyle: {
      backgroundImage:
        'radial-gradient(circle at 20% 20%, rgba(99, 102, 241, 0.16), transparent 46%), radial-gradient(circle at 80% 80%, rgba(14, 165, 233, 0.12), transparent 50%), linear-gradient(180deg, var(--mv-bg), var(--mv-surface-2))',
    },
  },
  {
    id: 'deep-pine',
    name: 'Pine Mist',
    swatchStyle: {
      backgroundImage:
        'radial-gradient(circle at 75% 20%, rgba(5, 150, 105, 0.18), transparent 45%), radial-gradient(circle at 20% 85%, rgba(20, 184, 166, 0.12), transparent 50%), linear-gradient(180deg, var(--mv-bg), var(--mv-surface-2))',
    },
  },
];

export function getChatWallpaperStyle(
  wallpaperId: ChatWallpaperId,
  customDataUrl?: string
): React.CSSProperties {
  if (wallpaperId === 'custom' && customDataUrl) {
    return {
      backgroundImage: `linear-gradient(color-mix(in srgb, var(--mv-bg) 52%, transparent), color-mix(in srgb, var(--mv-bg) 52%, transparent)), url(${customDataUrl})`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
      backgroundRepeat: 'no-repeat',
    };
  }
  const preset = WALLPAPER_PRESETS.find((p) => p.id === wallpaperId);
  return preset ? preset.swatchStyle : { background: 'var(--mv-bg)' };
}

export function getMessageTextSizeClass(size: MessageTextSize): string {
  if (size === 'small') return 'text-[13.5px] leading-[1.42]';
  if (size === 'large') return 'text-[17px] leading-[1.52]';
  return 'text-[15px] leading-[1.46]';
}

/**
 * Compresses a user-selected wallpaper image to <= 1200px JPEG so it stays fast
 * and compact inside encrypted IndexedDB storage.
 */
export async function compressWallpaperImage(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file for your chat wallpaper.');
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not load the selected image.'));
    el.src = dataUrl;
  });

  const maxDim = 1200;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable on this device.');
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', 0.78);
}
