import React, { useEffect, useRef, useState } from 'react';
import { Camera, Eye, Image as ImageIcon, RotateCcw, Send, SwitchCamera, X } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';

interface CameraCaptureModalProps {
  recipientName: string;
  onSendPhoto: (file: File, caption: string, options: { viewOnce?: boolean }) => Promise<void>;
  onClose: () => void;
}

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  recipientName,
  onSendPhoto,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileFallbackRef = useRef<HTMLInputElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  const [capturedFile, setCapturedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [viewOnce, setViewOnce] = useState(false);
  const [sending, setSending] = useState(false);

  const stopStream = () => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (capturedFile) {
      stopStream();
      return;
    }

    let cancelled = false;
    setCameraReady(false);
    setCameraError(null);

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Live camera is unavailable in this browser. Pick a photo from your device below.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
          setCameraReady(true);
        }
      } catch {
        if (!cancelled) {
          setCameraError(
            'Camera permission was denied or no camera was found. You can still pick a photo below.'
          );
        }
      }
    };

    void startCamera();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [facingMode, capturedFile]);

  useEffect(() => {
    return () => {
      stopStream();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleCapture = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    triggerHaptic('medium');

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (facingMode === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.88)
    );
    if (!blob) return;

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = new File([blob], `photo-${stamp}.jpg`, { type: 'image/jpeg' });
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(blob));
    setCapturedFile(file);
  };

  const handleFilePick = (file: File | undefined) => {
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setCapturedFile(file);
  };

  const handleRetake = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setCapturedFile(null);
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!capturedFile || sending) return;
    setSending(true);
    try {
      triggerHaptic('light');
      await onSendPhoto(capturedFile, caption.trim(), { viewOnce });
      onClose();
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black text-white flex flex-col pt-safe pb-safe">
      {/* Top Bar */}
      <div className="flex items-center justify-between px-4 py-3 bg-gradient-to-b from-black/75 to-transparent z-10">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close camera"
          className="min-h-[44px] min-w-[44px] rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="text-sm font-semibold truncate px-3">
          {capturedFile ? `Send to ${recipientName}` : 'Take Photo'}
        </div>

        {!capturedFile ? (
          <button
            type="button"
            onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
            aria-label="Flip camera"
            className="min-h-[44px] min-w-[44px] rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition cursor-pointer"
          >
            <SwitchCamera className="w-5 h-5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={handleRetake}
            aria-label="Retake photo"
            className="min-h-[44px] px-3 rounded-full bg-white/15 hover:bg-white/25 flex items-center gap-1.5 text-xs font-semibold transition cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Retake</span>
          </button>
        )}
      </div>

      {/* Main Viewport */}
      <div className="flex-1 relative flex items-center justify-center overflow-hidden bg-black">
        {capturedFile && previewUrl ? (
          <img
            src={previewUrl}
            alt="Captured photo preview"
            className="max-w-full max-h-full object-contain select-none"
          />
        ) : cameraError ? (
          <div className="max-w-xs text-center space-y-4 px-5">
            <div className="w-14 h-14 rounded-2xl bg-white/10 flex items-center justify-center mx-auto">
              <Camera className="w-7 h-7 text-white/80" />
            </div>
            <p className="text-sm text-white/85 leading-relaxed">{cameraError}</p>
            <button
              type="button"
              onClick={() => fileFallbackRef.current?.click()}
              className="min-h-[46px] px-5 rounded-xl bg-[var(--mv-accent)] text-[var(--mv-accent-text)] text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <ImageIcon className="w-4 h-4" />
              <span>Choose Photo</span>
            </button>
          </div>
        ) : (
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
          />
        )}
      </div>

      {/* Hidden Gallery / Native Camera Fallback Input */}
      <input
        ref={fileFallbackRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          handleFilePick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Bottom Controls */}
      {!capturedFile ? (
        <div className="px-6 py-5 bg-gradient-to-t from-black/85 via-black/50 to-transparent flex items-center justify-between">
          <button
            type="button"
            onClick={() => fileFallbackRef.current?.click()}
            aria-label="Choose from gallery"
            className="min-h-[48px] min-w-[48px] rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition cursor-pointer"
          >
            <ImageIcon className="w-5 h-5" />
          </button>

          <button
            type="button"
            disabled={!cameraReady}
            onClick={() => void handleCapture()}
            aria-label="Capture photo"
            className="w-[72px] h-[72px] rounded-full border-4 border-white flex items-center justify-center active:scale-95 transition disabled:opacity-40 cursor-pointer"
          >
            <span className="w-[56px] h-[56px] rounded-full bg-white" />
          </button>

          <div className="w-[48px]" />
        </div>
      ) : (
        <form
          onSubmit={(e) => void handleSend(e)}
          className="px-4 py-3.5 bg-black/90 border-t border-white/10 flex items-center gap-2"
        >
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setViewOnce((v) => !v);
            }}
            aria-label="Toggle view once"
            title={viewOnce ? 'View-once enabled' : 'Enable view-once'}
            className={`min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center border transition cursor-pointer ${
              viewOnce
                ? 'bg-[var(--mv-accent)] border-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                : 'bg-white/10 border-white/15 text-white/80 hover:bg-white/20'
            }`}
          >
            <Eye className="w-4 h-4" />
          </button>

          <input
            type="text"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Add a caption…"
            maxLength={500}
            className="flex-1 min-h-[44px] px-4 rounded-full bg-white/12 border border-white/15 focus:border-[var(--mv-accent)] outline-none text-sm text-white placeholder:text-white/55"
          />

          <button
            type="submit"
            disabled={sending}
            aria-label="Send photo"
            className="min-h-[44px] min-w-[44px] px-4 rounded-full bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] disabled:opacity-60 text-[var(--mv-accent-text)] font-semibold text-sm flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">{sending ? 'Sending…' : 'Send'}</span>
          </button>
        </form>
      )}
    </div>
  );
};
