import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Pause, Play, Send, Square, Trash2 } from 'lucide-react';
import type { VoiceNoteMeta } from '../types/protocol';
import { formatAudioDuration } from '../utils/mediaHelpers';
import { VoiceWaveformCanvas } from './VoiceWaveformCanvas';

interface VoiceNoteRecorderProps {
  onSendVoiceNote: (blob: Blob, mimeType: string, voiceMeta: VoiceNoteMeta) => Promise<void>;
  onCancel: () => void;
}

const PREVIEW_RATES = [1, 1.5, 2] as const;

function pickSupportedAudioMime(): string {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

function downsamplePeaks(samples: number[], targetBars = 36): number[] {
  if (samples.length === 0) {
    return Array.from({ length: targetBars }, () => 22);
  }
  const out: number[] = [];
  const step = samples.length / targetBars;
  for (let i = 0; i < targetBars; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end && j < samples.length; j++) {
      sum += samples[j];
      count += 1;
    }
    const avg = count > 0 ? sum / count : 15;
    out.push(Math.max(12, Math.min(100, Math.round(avg))));
  }
  return out;
}

async function decodeBlobWaveform(
  blob: Blob,
  targetBars = 56
): Promise<{ peaks: number[]; durationSec: number } | null> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  let ctx: AudioContext | null = null;
  try {
    const arrayBuffer = await blob.arrayBuffer();
    ctx = new AudioCtx();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channelData = audioBuffer.getChannelData(0);
    if (!channelData || channelData.length === 0) return null;

    const blockSize = Math.max(1, Math.floor(channelData.length / targetBars));
    const rawRms: number[] = [];
    let maxRms = 0.01;

    for (let i = 0; i < targetBars; i++) {
      const start = i * blockSize;
      const end = Math.min(channelData.length, start + blockSize);
      let sumSq = 0;
      const count = Math.max(1, end - start);
      // Sample stride keeps decoding instant even for multi-minute notes
      const stride = Math.max(1, Math.floor(count / 256));
      let sampled = 0;
      for (let j = start; j < end; j += stride) {
        const s = channelData[j];
        sumSq += s * s;
        sampled += 1;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, sampled));
      if (rms > maxRms) maxRms = rms;
      rawRms.push(rms);
    }

    const peaks = rawRms.map((v) =>
      Math.max(12, Math.min(100, Math.round((v / maxRms) * 96)))
    );
    return {
      peaks,
      durationSec: Number.isFinite(audioBuffer.duration) ? audioBuffer.duration : 0,
    };
  } catch {
    return null;
  } finally {
    if (ctx) {
      void ctx.close().catch(() => {});
    }
  }
}

export const VoiceNoteRecorder: React.FC<VoiceNoteRecorderProps> = ({
  onSendVoiceNote,
  onCancel,
}) => {
  const [phase, setPhase] = useState<'recording' | 'paused' | 'preview' | 'error'>('recording');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [liveBars, setLiveBars] = useState<number[]>(() => Array(34).fill(14));
  const [sending, setSending] = useState(false);

  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedMime, setRecordedMime] = useState('audio/webm');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewPeaks, setPreviewPeaks] = useState<number[]>(() => Array(56).fill(18));
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewCurrentSec, setPreviewCurrentSec] = useState(0);
  const [previewDurationSec, setPreviewDurationSec] = useState(0);
  const [rateIndex, setRateIndex] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const rawPeaksRef = useRef<number[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const playRafRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(Date.now());
  const accumulatedMsRef = useRef<number>(0);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const wasPlayingBeforeScrubRef = useRef<boolean>(false);
  const lastAudioSeekAtRef = useRef<number>(0);

  const cleanupCapture = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        if (!active) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        streamRef.current = stream;

        const mime = pickSupportedAudioMime();
        const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        const resolvedMime = rec.mimeType || mime || 'audio/webm';
        setRecordedMime(resolvedMime);
        recorderRef.current = rec;
        chunksRef.current = [];
        rawPeaksRef.current = [];

        rec.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
        };

        rec.onstop = () => {
          const finalBlob = new Blob(chunksRef.current, { type: resolvedMime });
          setRecordedBlob(finalBlob);
          const url = URL.createObjectURL(finalBlob);
          setPreviewUrl(url);
          const fallbackDuration = Math.max(0.5, accumulatedMsRef.current / 1000);
          setPreviewDurationSec(fallbackDuration);
          setPreviewCurrentSec(0);
          setPreviewPeaks(downsamplePeaks(rawPeaksRef.current, 56));
          cleanupCapture();

          // Decode exact PCM waveform & duration in background for ultra-accurate scrubbing
          void decodeBlobWaveform(finalBlob, 56).then((decoded) => {
            if (!active || !decoded) return;
            setPreviewPeaks(decoded.peaks);
            if (decoded.durationSec > 0) {
              setPreviewDurationSec(decoded.durationSec);
            }
          });
        };

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);

          let lastSampleAt = 0;
          const sample = (now: number) => {
            if (!active) return;
            if (recorderRef.current?.state === 'recording' && now - lastSampleAt >= 55) {
              lastSampleAt = now;
              analyser.getByteTimeDomainData(data);
              let sumSq = 0;
              let maxDev = 0;
              for (let i = 0; i < data.length; i++) {
                const dev = Math.abs(data[i] - 128);
                sumSq += dev * dev;
                if (dev > maxDev) maxDev = dev;
              }
              const rms = Math.sqrt(sumSq / data.length);
              const combined = Math.max(maxDev / 64, (rms / 32) * 1.15);
              const level = Math.max(12, Math.min(100, Math.round(combined * 100)));
              rawPeaksRef.current.push(level);
              setLiveBars((prev) => [...prev.slice(1), level]);
            }
            rafRef.current = requestAnimationFrame(sample);
          };
          rafRef.current = requestAnimationFrame(sample);
        }

        startedAtRef.current = Date.now();
        accumulatedMsRef.current = 0;
        rec.start(150);

        timerRef.current = window.setInterval(() => {
          if (recorderRef.current?.state === 'recording') {
            setElapsedMs(accumulatedMsRef.current + (Date.now() - startedAtRef.current));
          }
        }, 100);
      } catch (err) {
        if (!active) return;
        setPhase('error');
        setErrorMsg(
          err instanceof Error
            ? 'Microphone permission is required to record voice notes.'
            : 'Could not access microphone.'
        );
      }
    })();

    return () => {
      active = false;
      if (playRafRef.current !== null) {
        cancelAnimationFrame(playRafRef.current);
        playRafRef.current = null;
      }
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      cleanupCapture();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const effectiveDurationSec =
    previewDurationSec > 0 ? previewDurationSec : Math.max(0.5, elapsedMs / 1000);

  // Smooth 60fps canvas playhead sync while preview audio plays
  useEffect(() => {
    if (!previewPlaying || isScrubbing) {
      if (playRafRef.current !== null) {
        cancelAnimationFrame(playRafRef.current);
        playRafRef.current = null;
      }
      return;
    }

    const tick = () => {
      const el = previewAudioRef.current;
      if (el && !el.paused) {
        const cur = Number.isFinite(el.currentTime) ? el.currentTime : 0;
        setPreviewCurrentSec(Math.min(effectiveDurationSec, Math.max(0, cur)));
        playRafRef.current = requestAnimationFrame(tick);
      }
    };
    playRafRef.current = requestAnimationFrame(tick);
    return () => {
      if (playRafRef.current !== null) {
        cancelAnimationFrame(playRafRef.current);
        playRafRef.current = null;
      }
    };
  }, [previewPlaying, isScrubbing, effectiveDurationSec]);

  const handleTogglePause = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      accumulatedMsRef.current += Date.now() - startedAtRef.current;
      rec.pause();
      setPhase('paused');
    } else if (rec.state === 'paused') {
      startedAtRef.current = Date.now();
      rec.resume();
      setPhase('recording');
    }
  };

  const handleStopToPreview = () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      if (rec.state === 'recording') {
        accumulatedMsRef.current += Date.now() - startedAtRef.current;
      }
      setElapsedMs(accumulatedMsRef.current);
      setPhase('preview');
      rec.stop();
    }
  };

  const applyAudioSeek = useCallback(
    (ratio: number, force = false) => {
      const clamped = Math.max(0, Math.min(1, ratio));
      const targetSec = clamped * effectiveDurationSec;
      setPreviewCurrentSec(targetSec);

      const el = previewAudioRef.current;
      if (!el) return;
      const now = performance.now();
      if (force || now - lastAudioSeekAtRef.current >= 45) {
        lastAudioSeekAtRef.current = now;
        try {
          el.currentTime = Math.min(targetSec, Math.max(0, effectiveDurationSec - 0.02));
        } catch {
          // Ignore if audio metadata is still initializing
        }
      }
    },
    [effectiveDurationSec]
  );

  const handleScrubStart = useCallback(
    (ratio: number) => {
      const el = previewAudioRef.current;
      wasPlayingBeforeScrubRef.current = Boolean(el && !el.paused);
      setIsScrubbing(true);
      applyAudioSeek(ratio, true);
    },
    [applyAudioSeek]
  );

  const handleScrubMove = useCallback(
    (ratio: number) => {
      applyAudioSeek(ratio, false);
    },
    [applyAudioSeek]
  );

  const handleScrubEnd = useCallback(
    (ratio: number) => {
      applyAudioSeek(ratio, true);
      setIsScrubbing(false);
      const el = previewAudioRef.current;
      if (el && wasPlayingBeforeScrubRef.current && el.paused && ratio < 0.995) {
        void el.play().catch(() => {});
      }
    },
    [applyAudioSeek]
  );

  const togglePreviewPlay = async () => {
    const el = previewAudioRef.current;
    if (!el) return;
    if (el.paused) {
      if (previewCurrentSec >= effectiveDurationSec - 0.08) {
        el.currentTime = 0;
        setPreviewCurrentSec(0);
      } else if (Math.abs(el.currentTime - previewCurrentSec) > 0.15) {
        try {
          el.currentTime = previewCurrentSec;
        } catch {
          // Ignore
        }
      }
      el.playbackRate = PREVIEW_RATES[rateIndex];
      await el.play().catch(() => {});
      setPreviewPlaying(true);
    } else {
      el.pause();
      setPreviewPlaying(false);
    }
  };

  const cyclePreviewRate = () => {
    const nextIdx = (rateIndex + 1) % PREVIEW_RATES.length;
    setRateIndex(nextIdx);
    if (previewAudioRef.current) {
      previewAudioRef.current.playbackRate = PREVIEW_RATES[nextIdx];
    }
  };

  const handleSend = async () => {
    if (sending) return;
    setSending(true);
    try {
      if (previewAudioRef.current && !previewAudioRef.current.paused) {
        previewAudioRef.current.pause();
      }
      let blob = recordedBlob;
      let duration = Math.max(500, Math.round(effectiveDurationSec * 1000));
      if (!blob && recorderRef.current && recorderRef.current.state !== 'inactive') {
        const rec = recorderRef.current;
        if (rec.state === 'recording') {
          accumulatedMsRef.current += Date.now() - startedAtRef.current;
        }
        duration = Math.max(500, accumulatedMsRef.current);
        blob = await new Promise<Blob>((resolve) => {
          rec.onstop = () => {
            cleanupCapture();
            resolve(new Blob(chunksRef.current, { type: recordedMime }));
          };
          rec.stop();
        });
      }
      if (!blob) return;
      const sourcePeaks =
        phase === 'preview' && previewPeaks.length > 0 ? previewPeaks : rawPeaksRef.current;
      const peaks = downsamplePeaks(sourcePeaks, 36);
      await onSendVoiceNote(blob, recordedMime, {
        durationMs: duration,
        waveformPeaks: peaks,
      });
    } finally {
      setSending(false);
    }
  };

  if (phase === 'error') {
    return (
      <div className="flex-1 min-h-[48px] px-3 py-2 rounded-2xl bg-[var(--mv-danger-soft)] border border-[var(--mv-danger)]/40 flex items-center justify-between gap-3">
        <span className="text-xs text-[var(--mv-danger)]">{errorMsg}</span>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[36px] px-3 rounded-lg bg-[var(--mv-surface)] text-xs font-medium text-[var(--mv-text)] cursor-pointer"
        >
          Close
        </button>
      </div>
    );
  }

  // Interactive Review & Real-Time Canvas Scrubbing Mode
  if (phase === 'preview') {
    const progressRatio =
      effectiveDurationSec > 0 ? Math.min(1, previewCurrentSec / effectiveDurationSec) : 0;

    return (
      <div className="flex-1 px-3 py-2.5 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-accent)]/50 space-y-2">
        {previewUrl && (
          <audio
            ref={previewAudioRef}
            src={previewUrl}
            preload="metadata"
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setPreviewDurationSec(d);
            }}
            onDurationChange={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setPreviewDurationSec(d);
            }}
            onPlay={() => setPreviewPlaying(true)}
            onPause={() => setPreviewPlaying(false)}
            onEnded={() => {
              setPreviewPlaying(false);
              setPreviewCurrentSec(effectiveDurationSec);
            }}
          />
        )}

        {/* Full-Width HiDPI Interactive Scrubbing Canvas */}
        <VoiceWaveformCanvas
          mode="scrub"
          peaks={previewPeaks}
          progress={progressRatio}
          durationSec={effectiveDurationSec}
          onScrubStart={handleScrubStart}
          onScrub={handleScrubMove}
          onScrubEnd={handleScrubEnd}
          className="w-full h-11 rounded-xl bg-[var(--mv-surface)]/80 border border-[var(--mv-border)]"
        />

        {/* Compact Tactile Controls Row */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onCancel}
              disabled={sending}
              className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)] hover:text-[var(--mv-danger)] flex items-center justify-center shrink-0 cursor-pointer"
              aria-label="Discard voice note"
              title="Discard voice note"
            >
              <Trash2 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void togglePreviewPlay()}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-[var(--mv-accent)] flex items-center justify-center shrink-0 cursor-pointer"
              aria-label={previewPlaying ? 'Pause preview' : 'Play preview'}
              title={previewPlaying ? 'Pause preview' : 'Play preview'}
            >
              {previewPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>

            <div className="min-w-0 pl-1">
              <div className="text-xs font-mono tabular-nums text-[var(--mv-text)] whitespace-nowrap">
                {formatAudioDuration(previewCurrentSec)} / {formatAudioDuration(effectiveDurationSec)}
              </div>
              <div className="text-[11px] text-[var(--mv-text-muted)] truncate">
                {isScrubbing ? 'Scrubbing preview...' : 'Drag waveform to scrub'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={cyclePreviewRate}
              className="min-h-[44px] px-2.5 rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] border border-[var(--mv-border)] text-xs font-mono tabular-nums text-[var(--mv-accent)] cursor-pointer"
              aria-label="Change preview playback speed"
              title="Change playback speed"
            >
              {PREVIEW_RATES[rateIndex]}×
            </button>

            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={sending}
              className="min-h-[44px] min-w-[44px] px-3.5 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-transform active:scale-95 cursor-pointer disabled:opacity-50"
              aria-label="Send voice note"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Live Recording / Paused Phase with Real-Time Scrolling Canvas
  return (
    <div className="flex-1 min-h-[52px] px-2 sm:px-3 py-1.5 rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-accent)]/45 flex items-center gap-1.5 sm:gap-2">
      <button
        type="button"
        onClick={onCancel}
        disabled={sending}
        className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-muted)] hover:text-[var(--mv-danger)] flex items-center justify-center shrink-0 cursor-pointer"
        aria-label="Discard voice note"
        title="Discard"
      >
        <Trash2 className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={handleTogglePause}
        className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-surface-2)] hover:bg-[var(--mv-surface-hover)] text-[var(--mv-accent)] flex items-center justify-center shrink-0 cursor-pointer"
        aria-label={phase === 'paused' ? 'Resume recording' : 'Pause recording'}
        title={phase === 'paused' ? 'Resume recording' : 'Pause recording'}
      >
        {phase === 'paused' ? <Mic className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
      </button>

      <div className="flex-1 min-w-0 flex items-center gap-2">
        <span
          className={`text-xs font-mono tabular-nums shrink-0 ${
            phase === 'recording' ? 'text-[var(--mv-danger)]' : 'text-[var(--mv-accent)]'
          }`}
        >
          {formatAudioDuration(elapsedMs / 1000)}
        </span>

        <VoiceWaveformCanvas
          mode="live"
          peaks={liveBars}
          isRecording={phase === 'recording'}
          className="flex-1 h-9 min-w-[64px]"
        />
      </div>

      <button
        type="button"
        onClick={handleStopToPreview}
        className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] text-[var(--mv-text-secondary)] hover:text-[var(--mv-text)] flex items-center justify-center shrink-0 cursor-pointer"
        aria-label="Stop and preview voice note"
        title="Stop & scrub before sending"
      >
        <Square className="w-3.5 h-3.5 fill-current" />
      </button>

      <button
        type="button"
        onClick={() => void handleSend()}
        disabled={sending}
        className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] flex items-center justify-center shrink-0 transition-transform active:scale-95 cursor-pointer disabled:opacity-50"
        aria-label="Send voice note"
        title="Send now"
      >
        <Send className="w-4 h-4" />
      </button>
    </div>
  );
};
