import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatAudioDuration } from '../utils/mediaHelpers';

interface VoiceWaveformCanvasProps {
  /** 'live' renders scrolling real-time mic levels; 'scrub' renders full waveform with interactive playhead */
  mode: 'live' | 'scrub';
  /** Normalized amplitude peaks (0..100) */
  peaks: number[];
  /** Whether recording is currently active (used in 'live' mode for active edge color) */
  isRecording?: boolean;
  /** Playback progress ratio (0..1) in 'scrub' mode */
  progress?: number;
  /** Total audio duration in seconds in 'scrub' mode */
  durationSec?: number;
  /** Called continuously during pointer/touch/keyboard scrubbing with ratio 0..1 */
  onScrub?: (ratio: number) => void;
  /** Called when pointer/touch scrub starts */
  onScrubStart?: (ratio: number) => void;
  /** Called when pointer/touch scrub ends */
  onScrubEnd?: (ratio: number) => void;
  className?: string;
}

interface ThemePalette {
  accent: string;
  danger: string;
  unplayed: string;
  trackBg: string;
  text: string;
  surface: string;
  border: string;
}

function readThemePalette(): ThemePalette {
  if (typeof window === 'undefined') {
    return {
      accent: '#E2A43B',
      danger: '#E85D5D',
      unplayed: '#2B3340',
      trackBg: '#11151B',
      text: '#F3F5F8',
      surface: '#171C24',
      border: '#232A35',
    };
  }
  const style = getComputedStyle(document.documentElement);
  const get = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const isDark = document.documentElement.classList.contains('dark');
  return {
    accent: get('--mv-accent', isDark ? '#E2A43B' : '#B7791F'),
    danger: get('--mv-danger', isDark ? '#E85D5D' : '#C53030'),
    unplayed: isDark ? 'rgba(140, 150, 166, 0.34)' : 'rgba(92, 102, 118, 0.28)',
    trackBg: get('--mv-surface-2', isDark ? '#171C24' : '#EEF1F6'),
    text: get('--mv-text', isDark ? '#F3F5F8' : '#111418'),
    surface: get('--mv-surface', isDark ? '#11151B' : '#FFFFFF'),
    border: get('--mv-border', isDark ? '#232A35' : '#E2E6EE'),
  };
}

function drawRoundedBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fill();
}

export const VoiceWaveformCanvas: React.FC<VoiceWaveformCanvasProps> = ({
  mode,
  peaks,
  isRecording = false,
  progress = 0,
  durationSec = 0,
  onScrub,
  onScrubStart,
  onScrubEnd,
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<ThemePalette>(readThemePalette());

  const [size, setSize] = useState<{ width: number; height: number }>({ width: 240, height: 44 });
  const [dragging, setDragging] = useState(false);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [themeTick, setThemeTick] = useState(0);

  const clampedProgress = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));

  // Observe container size for crisp HiDPI canvas sizing
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(80, Math.floor(rect.width));
      const h = Math.max(28, Math.floor(rect.height));
      setSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };

    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  // Re-read semantic theme colors whenever Light/Dark mode toggles
  useEffect(() => {
    const syncPalette = () => {
      paletteRef.current = readThemePalette();
      setThemeTick((t) => t + 1);
    };
    syncPalette();
    const mo = new MutationObserver(syncPalette);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  }, []);

  // Render HiDPI waveform bars, scrub highlight, hover guide, and tactile playhead
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const { width, height } = size;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const palette = paletteRef.current;
    const padX = mode === 'scrub' ? 8 : 2;
    const usableW = Math.max(20, width - padX * 2);
    const midY = height / 2;
    const maxBarH = mode === 'scrub' ? height - 12 : height - 6;

    // Subtle center baseline in scrub mode
    if (mode === 'scrub') {
      ctx.fillStyle = palette.unplayed;
      ctx.globalAlpha = 0.45;
      ctx.fillRect(padX, midY - 0.5, usableW, 1);
      ctx.globalAlpha = 1;
    }

    const barCount = Math.max(12, peaks.length);
    const step = usableW / barCount;
    const barW = Math.max(2, Math.min(4.5, step * 0.58));
    const playheadX = padX + clampedProgress * usableW;

    for (let i = 0; i < barCount; i++) {
      const rawVal = peaks[i] ?? 16;
      const norm = Math.max(0.1, Math.min(1, rawVal / 100));
      const barH = Math.max(4, norm * maxBarH);
      const x = padX + i * step + (step - barW) / 2;
      const y = midY - barH / 2;

      if (mode === 'live') {
        const isLeadingEdge = i >= barCount - 3;
        ctx.fillStyle = isRecording && isLeadingEdge ? palette.danger : palette.accent;
        ctx.globalAlpha = isRecording ? 0.5 + (i / barCount) * 0.5 : 0.72;
        drawRoundedBar(ctx, x, y, barW, barH, barW / 2);
      } else {
        const barCenter = x + barW / 2;
        const isPlayed = barCenter <= playheadX;
        const isHovered =
          hoverRatio !== null &&
          !dragging &&
          barCenter <= padX + hoverRatio * usableW &&
          !isPlayed;

        if (isPlayed) {
          ctx.fillStyle = palette.accent;
          ctx.globalAlpha = 1;
        } else if (isHovered) {
          ctx.fillStyle = palette.accent;
          ctx.globalAlpha = 0.4;
        } else {
          ctx.fillStyle = palette.unplayed;
          ctx.globalAlpha = 1;
        }
        drawRoundedBar(ctx, x, y, barW, barH, barW / 2);
      }
    }

    ctx.globalAlpha = 1;

    if (mode === 'scrub') {
      // Hover guide line on pointer hover
      if (hoverRatio !== null && !dragging) {
        const hx = padX + hoverRatio * usableW;
        ctx.save();
        ctx.strokeStyle = palette.text;
        ctx.globalAlpha = 0.25;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, 4);
        ctx.lineTo(hx, height - 4);
        ctx.stroke();
        ctx.restore();
      }

      // Active playhead vertical needle
      ctx.fillStyle = palette.accent;
      drawRoundedBar(ctx, playheadX - 1.25, 3, 2.5, height - 6, 1.25);

      // Tactile circular scrubber thumb on the playhead
      const thumbRadius = dragging ? 6.5 : 5;
      ctx.beginPath();
      ctx.arc(playheadX, midY, thumbRadius + 2, 0, Math.PI * 2);
      ctx.fillStyle = palette.surface;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(playheadX, midY, thumbRadius, 0, Math.PI * 2);
      ctx.fillStyle = palette.accent;
      ctx.fill();
    }

    ctx.restore();
  }, [mode, peaks, isRecording, clampedProgress, size, dragging, hoverRatio, themeTick]);

  const computeRatioFromClientX = useCallback(
    (clientX: number): number => {
      const el = containerRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const padX = mode === 'scrub' ? 8 : 2;
      const usableW = Math.max(1, rect.width - padX * 2);
      return Math.max(0, Math.min(1, (clientX - rect.left - padX) / usableW));
    },
    [mode]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== 'scrub') return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const ratio = computeRatioFromClientX(e.clientX);
    setDragging(true);
    setHoverRatio(null);
    onScrubStart?.(ratio);
    onScrub?.(ratio);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== 'scrub') return;
    const ratio = computeRatioFromClientX(e.clientX);
    if (dragging) {
      e.preventDefault();
      onScrub?.(ratio);
    } else if (e.pointerType === 'mouse') {
      setHoverRatio(ratio);
    }
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const ratio = computeRatioFromClientX(e.clientX);
    setDragging(false);
    onScrubEnd?.(ratio);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (mode !== 'scrub' || !onScrub) return;
    const step =
      durationSec > 0 ? Math.max(0.05, Math.min(0.25, 0.5 / durationSec)) : 0.05;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(1, clampedProgress + step);
      onScrubStart?.(next);
      onScrub(next);
      onScrubEnd?.(next);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.max(0, clampedProgress - step);
      onScrubStart?.(next);
      onScrub(next);
      onScrubEnd?.(next);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onScrubStart?.(0);
      onScrub(0);
      onScrubEnd?.(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onScrubStart?.(1);
      onScrub(1);
      onScrubEnd?.(1);
    }
  };

  const activeTooltipRatio = dragging ? clampedProgress : hoverRatio;
  const activeTooltipSec =
    activeTooltipRatio !== null && durationSec > 0 ? activeTooltipRatio * durationSec : null;

  return (
    <div
      ref={containerRef}
      role={mode === 'scrub' ? 'slider' : undefined}
      tabIndex={mode === 'scrub' ? 0 : undefined}
      aria-label={
        mode === 'scrub'
          ? 'Scrub recorded voice note waveform'
          : 'Live voice recording waveform'
      }
      aria-valuemin={mode === 'scrub' ? 0 : undefined}
      aria-valuemax={mode === 'scrub' ? Math.round(durationSec * 10) / 10 : undefined}
      aria-valuenow={
        mode === 'scrub' ? Math.round(clampedProgress * durationSec * 10) / 10 : undefined
      }
      aria-valuetext={
        mode === 'scrub'
          ? `${formatAudioDuration(clampedProgress * durationSec)} of ${formatAudioDuration(durationSec)}`
          : undefined
      }
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onPointerLeave={() => {
        if (!dragging) setHoverRatio(null);
      }}
      onKeyDown={handleKeyDown}
      className={`relative select-none ${
        mode === 'scrub'
          ? 'touch-none cursor-ew-resize focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mv-accent)] rounded-xl'
          : ''
      } ${className}`}
    >
      <canvas
        ref={canvasRef}
        className="block w-full h-full"
        aria-hidden="true"
      />

      {/* Floating scrub/hover timestamp indicator */}
      {mode === 'scrub' && activeTooltipRatio !== null && activeTooltipSec !== null && (
        <div
          className="pointer-events-none absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-md bg-[var(--mv-surface)] border border-[var(--mv-border)] shadow-sm text-[11px] font-mono tabular-nums text-[var(--mv-text)] whitespace-nowrap z-10"
          style={{
            left: `${Math.max(10, Math.min(90, activeTooltipRatio * 100))}%`,
          }}
        >
          {formatAudioDuration(activeTooltipSec)}
        </div>
      )}
    </div>
  );
};
