const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'svg', 'heic', 'heif']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'ogg', 'oga', 'opus', 'wav', 'webm', 'aac', 'flac', 'mp4a', 'amr']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'm4v', 'mkv', 'ogv', 'avi', '3gp']);

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/wav',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/mp4',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function getFileExtension(fileName?: string): string {
  if (!fileName) return '';
  const idx = fileName.lastIndexOf('.');
  if (idx < 0 || idx === fileName.length - 1) return '';
  return fileName.slice(idx + 1).toLowerCase();
}

export function resolveMediaMimeType(mimeType?: string, fileName?: string): string {
  const clean = (mimeType || '').trim().toLowerCase();
  if (clean && clean !== 'application/octet-stream') return clean;
  const ext = getFileExtension(fileName);
  return EXT_TO_MIME[ext] || clean || 'application/octet-stream';
}

export function isImageMedia(mimeType?: string, fileName?: string): boolean {
  const resolved = resolveMediaMimeType(mimeType, fileName);
  if (resolved.startsWith('image/')) return true;
  return IMAGE_EXTS.has(getFileExtension(fileName));
}

export function isGifMedia(mimeType?: string, fileName?: string): boolean {
  const resolved = resolveMediaMimeType(mimeType, fileName);
  if (resolved === 'image/gif') return true;
  return getFileExtension(fileName) === 'gif';
}

export function isAudioMedia(mimeType?: string, fileName?: string): boolean {
  const resolved = resolveMediaMimeType(mimeType, fileName);
  if (resolved.startsWith('audio/')) return true;
  const ext = getFileExtension(fileName);
  if (ext === 'webm' && resolved.startsWith('video/')) return false;
  return AUDIO_EXTS.has(ext);
}

export function isVideoMedia(mimeType?: string, fileName?: string): boolean {
  const resolved = resolveMediaMimeType(mimeType, fileName);
  if (resolved.startsWith('video/')) return true;
  return VIDEO_EXTS.has(getFileExtension(fileName));
}

export function getMediaPreviewLabel(mimeType?: string, fileName?: string): string {
  const name = fileName || 'Attachment';
  if (isGifMedia(mimeType, name)) return `GIF · ${name}`;
  if (isImageMedia(mimeType, name)) return `Photo · ${name}`;
  if (isAudioMedia(mimeType, name)) return `Audio · ${name}`;
  if (isVideoMedia(mimeType, name)) return `Video · ${name}`;
  return `File · ${name}`;
}

export function formatMediaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatAudioDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function saveLocalFile(params: {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array<ArrayBuffer>;
}): void {
  const mime = resolveMediaMimeType(params.mimeType, params.fileName);
  const blob = new Blob([params.bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = params.fileName || 'download';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Opens the native OS Share / "Open With..." sheet when supported (iOS, Android, modern desktop)
 * so the user can open PDFs, audio, images, or documents in any installed app on their device.
 * Gracefully falls back to saving the file locally when Web Share with files is unavailable.
 */
export async function openOrShareLocalFile(params: {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array<ArrayBuffer>;
}): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const mime = resolveMediaMimeType(params.mimeType, params.fileName);
  const file = new File([params.bytes], params.fileName || 'attachment', { type: mime });

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const canShareFiles =
      typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] });
    if (canShareFiles) {
      try {
        await navigator.share({
          files: [file],
          title: params.fileName,
        });
        return 'shared';
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return 'cancelled';
        }
        // Fall through to local download if share target rejected the MIME type
      }
    }
  }

  saveLocalFile(params);
  return 'downloaded';
}

export function supportsNativeFileShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

async function loadImageElement(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image.'));
      el.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/**
 * Center-crops and compresses a user profile photo client-side into a lightweight
 * 160x160 JPEG data URL (< 18 KB) so it travels securely inside PQ-encrypted envelopes
 * with zero plaintext upload to the relay server.
 */
export async function cropAndCompressAvatar(file: File): Promise<string> {
  if (!isImageMedia(file.type, file.name)) {
    throw new Error('Please choose an image file (JPG, PNG, or WebP).');
  }
  const { source, width, height, cleanup } = await loadImageElement(file);
  try {
    const targetSize = 160;
    const cropSize = Math.min(width, height);
    const sx = Math.max(0, Math.floor((width - cropSize) / 2));
    const sy = Math.max(0, Math.floor((height - cropSize) / 2));

    const canvas = document.createElement('canvas');
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not process profile photo.');
    }
    ctx.fillStyle = '#11151B';
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(source, sx, sy, cropSize, cropSize, 0, 0, targetSize, targetSize);

    let dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    if (dataUrl.length > 22_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.65);
    }
    if (dataUrl.length > 28_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.5);
    }
    return dataUrl;
  } finally {
    cleanup();
  }
}
