import React, { useEffect, useState } from 'react';
import { Check, Download, ExternalLink, X, ZoomIn, ZoomOut } from 'lucide-react';
import { formatMediaBytes, supportsNativeFileShare } from '../utils/mediaHelpers';

export interface ViewerImageItem {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  url: string;
}

interface ImageViewerModalProps {
  image: ViewerImageItem;
  onClose: () => void;
  onOpenWith: () => Promise<'shared' | 'downloaded' | 'cancelled'>;
  onSave: () => Promise<void>;
}

export const ImageViewerModal: React.FC<ImageViewerModalProps> = ({
  image,
  onClose,
  onOpenWith,
  onSave,
}) => {
  const [zoomed, setZoomed] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const canNativeShare = supportsNativeFileShare();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const showNotice = (msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => setFeedback(null), 2200);
  };

  const handleOpenWith = async () => {
    const result = await onOpenWith();
    if (result === 'shared') showNotice('Opened device options');
    else if (result === 'downloaded') showNotice('Saved to device');
  };

  const handleSave = async () => {
    await onSave();
    showNotice('Saved to device');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Image viewer: ${image.fileName}`}
      className="fixed inset-0 z-50 bg-[#090B0E]/96 backdrop-blur-md flex flex-col text-[#F3F5F8]"
    >
      {/* Top Bar */}
      <header className="shrink-0 h-14 px-3 sm:px-5 border-b border-[#232A35]/80 bg-[#090B0E]/90 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold truncate">{image.fileName}</div>
          <div className="text-xs text-[#8C96A6] tabular-nums">
            {formatMediaBytes(image.size)}
            {feedback ? ` · ${feedback}` : ''}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#C8D0DC] hover:text-[#F3F5F8] transition-colors cursor-pointer"
            aria-label={zoomed ? 'Reset zoom' : 'Zoom in'}
            title={zoomed ? 'Reset zoom' : 'Zoom in'}
          >
            {zoomed ? <ZoomOut className="w-5 h-5" /> : <ZoomIn className="w-5 h-5" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#C8D0DC] hover:text-[#F3F5F8] transition-colors cursor-pointer"
            aria-label="Close image viewer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Main Image Canvas */}
      <div
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        className="flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8"
      >
        <img
          src={image.url}
          alt={image.fileName}
          referrerPolicy="no-referrer"
          onClick={() => setZoomed((z) => !z)}
          className={`rounded-xl select-none transition-transform duration-200 ${
            zoomed
              ? 'max-w-none w-auto max-h-none scale-125 sm:scale-150 cursor-zoom-out'
              : 'max-h-full max-w-full object-contain cursor-zoom-in'
          }`}
        />
      </div>

      {/* Bottom Thumb-Zone Action Bar */}
      <footer className="shrink-0 px-4 py-3 pb-safe border-t border-[#232A35]/80 bg-[#11151B]/95">
        <div className="max-w-md mx-auto grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => void handleOpenWith()}
            className="min-h-[48px] px-4 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-sm font-semibold text-[#F3F5F8] flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <ExternalLink className="w-4 h-4 text-[#E2A43B]" />
            <span>{canNativeShare ? 'Open With' : 'Share / Open'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleSave()}
            className="min-h-[48px] px-4 rounded-xl bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            {feedback === 'Saved to device' ? (
              <Check className="w-4 h-4" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>{feedback === 'Saved to device' ? 'Saved' : 'Save Image'}</span>
          </button>
        </div>
      </footer>
    </div>
  );
};
