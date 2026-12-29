import React, { useEffect, useId, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Html5Qrcode } from 'html5-qrcode';
import { Camera, CameraOff, Check, ClipboardPaste, Copy, Share2 } from 'lucide-react';

interface QrDisplayCardProps {
  payload: string;
  caption: string;
  shareUrl?: string;
  shareTitle?: string;
}

export const QrDisplayCard: React.FC<QrDisplayCardProps> = ({
  payload,
  caption,
  shareUrl,
  shareTitle = 'Join me on MeshVault',
}) => {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [showRawBundle, setShowRawBundle] = useState(false);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(payload, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 300,
      color: {
        dark: '#090B0E',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [payload]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard denial
    }
  };

  const handleShareLink = async () => {
    if (!shareUrl) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: shareTitle,
          text: 'Tap this private MeshVault invite link to pair with me:',
          url: shareUrl,
        });
        return;
      } catch (err) {
        // If user cancelled the share sheet, do nothing; otherwise fall back to copy
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2200);
    } catch {
      // ignore clipboard denial
    }
  };

  return (
    <div className="flex flex-col items-center gap-4">
      {dataUrl ? (
        <div className="rounded-2xl bg-white p-3.5 border border-[#232A35] shadow-lg">
          <img
            src={dataUrl}
            alt={caption}
            className="h-64 w-64 object-contain"
          />
        </div>
      ) : (
        <div className="flex h-64 w-64 items-center justify-center rounded-2xl border border-[#232A35] bg-[#0D1016] text-xs text-[#94A0B2]">
          Generating QR code...
        </div>
      )}

      <p className="text-center text-xs text-[#94A0B2] max-w-sm leading-relaxed">{caption}</p>

      <div className="flex flex-wrap items-center justify-center gap-2.5">
        {shareUrl && (
          <button
            type="button"
            onClick={() => void handleShareLink()}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#E2A43B] px-4 py-2.5 text-xs font-semibold text-[#090B0E] hover:bg-[#ECA83E] transition-colors min-h-[42px] whitespace-nowrap shrink-0"
          >
            {linkCopied ? <Check className="h-4 w-4" /> : <Share2 className="h-4 w-4" />}
            <span>{linkCopied ? 'Invite Link Copied' : 'Share Invite Link'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#2A3342] bg-[#161B23] px-4 py-2.5 text-xs font-medium text-[#F2F4F7] hover:bg-[#1E2530] transition-colors min-h-[42px] whitespace-nowrap shrink-0"
        >
          {copied ? <Check className="h-4 w-4 text-[#E2A43B]" /> : <Copy className="h-4 w-4 text-[#94A0B2]" />}
          <span>{copied ? 'Code Copied' : 'Copy Code'}</span>
        </button>

        <button
          type="button"
          onClick={() => setShowRawBundle((v) => !v)}
          className="inline-flex items-center justify-center rounded-lg px-3 py-2.5 text-xs font-medium text-[#94A0B2] hover:text-[#F2F4F7] transition-colors min-h-[42px] whitespace-nowrap shrink-0"
        >
          {showRawBundle ? 'Hide Text' : 'Show Text'}
        </button>
      </div>

      {showRawBundle && (
        <div className="w-full rounded-xl border border-[#232A35] bg-[#0D1016] p-3 text-left">
          <p className="text-[11px] text-[#94A0B2]">
            For contacts who cannot scan a QR code ({payload.length} bytes):
          </p>
          <pre className="mt-1.5 max-h-24 overflow-auto rounded-lg bg-[#090B0E] p-2.5 font-mono text-[11px] text-[#CBD5E1] break-all whitespace-pre-wrap select-all">
            {payload}
          </pre>
        </div>
      )}
    </div>
  );
};

interface QrScannerPanelProps {
  onResult: (decodedText: string) => void;
  placeholder?: string;
}

export const QrScannerPanel: React.FC<QrScannerPanelProps> = ({
  onResult,
  placeholder = 'Paste a signed MeshVault QR invite or device link payload...',
}) => {
  const reactId = useId().replace(/:/g, '');
  const containerId = `mv-qr-reader-${reactId}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const decodedGuardRef = useRef(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState('');

  const stopCamera = async () => {
    const scanner = scannerRef.current;
    scannerRef.current = null;
    if (scanner) {
      try {
        if (scanner.isScanning) {
          await scanner.stop();
        }
        scanner.clear();
      } catch {
        // ignore teardown errors
      }
    }
    setCameraActive(false);
  };

  useEffect(() => {
    return () => {
      void stopCamera();
    };
  }, []);

  const startCamera = async () => {
    setCameraError(null);
    decodedGuardRef.current = false;
    try {
      const scanner = new Html5Qrcode(containerId);
      scannerRef.current = scanner;
      setCameraActive(true);
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        (decodedText) => {
          if (decodedGuardRef.current) return;
          decodedGuardRef.current = true;
          void stopCamera();
          onResult(decodedText.trim());
        },
        () => {
          // Ignore per-frame decode misses
        }
      );
    } catch (err) {
      setCameraActive(false);
      setCameraError(
        err instanceof Error
          ? `Camera unavailable: ${err.message}. You can paste the signed bundle below.`
          : 'Camera permission denied or unavailable. Paste the signed bundle below.'
      );
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setManualInput(text.trim());
      }
    } catch {
      // Clipboard read not permitted; user can manually paste
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (manualInput.trim()) {
      onResult(manualInput.trim());
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#232A35] bg-[#0D1016] p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium text-[#F2F4F7]">Camera QR Scanner</span>
          <button
            type="button"
            onClick={cameraActive ? () => void stopCamera() : () => void startCamera()}
            className="inline-flex items-center gap-2 rounded-lg border border-[#2A3342] bg-[#161B23] px-3.5 py-2 text-xs font-medium text-[#F2F4F7] hover:bg-[#1E2530] transition-colors min-h-[40px] whitespace-nowrap shrink-0"
          >
            {cameraActive ? (
              <>
                <CameraOff className="h-4 w-4 text-[#E2A43B]" />
                <span>Stop Camera</span>
              </>
            ) : (
              <>
                <Camera className="h-4 w-4 text-[#E2A43B]" />
                <span>Open Camera</span>
              </>
            )}
          </button>
        </div>

        <div
          id={containerId}
          className={`mt-3 overflow-hidden rounded-lg bg-[#090B0E] ${
            cameraActive ? 'min-h-[240px] border border-[#232A35]' : 'h-0'
          }`}
        />

        {cameraError && (
          <p className="mt-3 text-xs text-amber-300/90 leading-relaxed">{cameraError}</p>
        )}
      </div>

      <form onSubmit={handleManualSubmit} className="space-y-2.5">
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-[#94A0B2]">
            Or paste an invite link or code
          </label>
          <button
            type="button"
            onClick={handlePasteClipboard}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#E2A43B] hover:text-[#F0B85A] transition-colors whitespace-nowrap shrink-0"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            <span>Paste</span>
          </button>
        </div>
        <textarea
          value={manualInput}
          onChange={(e) => setManualInput(e.target.value)}
          rows={3}
          placeholder={placeholder}
          className="w-full rounded-xl border border-[#232A35] bg-[#0D1016] px-3.5 py-2.5 font-mono text-xs text-[#F2F4F7] placeholder:text-[#5B6778] focus:border-[#E2A43B] focus:outline-none"
        />
        <button
          type="submit"
          disabled={!manualInput.trim()}
          className="w-full rounded-xl bg-[#E2A43B] px-4 py-2.5 text-sm font-semibold text-[#090B0E] hover:bg-[#ECA83E] disabled:opacity-40 disabled:cursor-not-allowed transition-colors min-h-[44px]"
        >
          Add Contact
        </button>
      </form>
    </div>
  );
};
