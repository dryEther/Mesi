import React, { useEffect, useRef, useState } from 'react';
import { Mic, Pause, Play, Send, Square, Trash2 } from 'lucide-react';
import type { VoiceNoteMeta } from '../types/protocol';
import { formatAudioDuration } from '../utils/mediaHelpers';

interface VoiceNoteRecorderProps {
  onSendVoiceNote: (blob: Blob, mimeType: string, voiceMeta: VoiceNoteMeta) => Promise<void>;
  onCancel: () => void;
}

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

export const VoiceNoteRecorder: React.FC<VoiceNoteRecorderProps> = ({
  onSendVoiceNote,
  onCancel,
}) => {
  const [phase, setPhase] = useState<'recording' | 'paused' | 'preview' | 'error'>('recording');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [liveBars, setLiveBars] = useState<number[]>(() => Array(28).fill(14));
  const [sending, setSending] = useState(false);

  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedMime, setRecordedMime] = useState('audio/webm');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const rawPeaksRef = useRef<number[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(Date.now());
  const accumulatedMsRef = useRef<number>(0);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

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
          cleanupCapture();
        };

        // Live AnalyserNode waveform sampler
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          src.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);

          let lastSampleAt = 0;
          const sample = (now: number) => {
            if (!active) return;
            if (recorderRef.current?.state === 'recording' && now - lastSampleAt >= 70) {
              lastSampleAt = now;
              analyser.getByteTimeDomainData(data);
              let maxDev = 0;
              for (let i = 0; i < data.length; i++) {
                const dev = Math.abs(data[i] - 128);
                if (dev > maxDev) maxDev = dev;
              }
              const level = Math.max(12, Math.min(100, Math.round((maxDev / 64) * 100)));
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
        }, 120);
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

  const handleSend = async () => {
    if (sending) return;
    setSending(true);
    try {
      let blob = recordedBlob;
      let duration = Math.max(500, elapsedMs);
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
      const peaks = downsamplePeaks(rawPeaksRef.current, 36);
      await onSendVoiceNote(blob, recordedMime, {
        durationMs: duration,
        waveformPeaks: peaks,
      });
    } finally {
      setSending(false);
    }
  };

  const togglePreviewPlay = async () => {
    const el = previewAudioRef.current;
    if (!el) return;
    if (el.paused) {
      await el.play().catch(() => {});
      setPreviewPlaying(true);
    } else {
      el.pause();
      setPreviewPlaying(false);
    }
  };

  if (phase === 'error') {
    return (
      <div className="flex-1 min-h-[48px] px-3 py-2 rounded-2xl bg-[#171C24] border border-[#E85D5D]/40 flex items-center justify-between gap-3">
        <span className="text-xs text-[#F8A5A5]">{errorMsg}</span>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[36px] px-3 rounded-lg bg-[#090B0E] text-xs font-medium text-[#F3F5F8] cursor-pointer"
        >
          Close
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-[48px] px-3 py-1.5 rounded-2xl bg-[#090B0E] border border-[#E2A43B]/45 flex items-center gap-2.5">
      {previewUrl && (
        <audio
          ref={previewAudioRef}
          src={previewUrl}
          onEnded={() => setPreviewPlaying(false)}
          onPause={() => setPreviewPlaying(false)}
        />
      )}

      <button
        type="button"
        onClick={onCancel}
        disabled={sending}
        className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#171C24] text-[#8C96A6] hover:text-[#E85D5D] flex items-center justify-center shrink-0 cursor-pointer"
        aria-label="Discard voice note"
      >
        <Trash2 className="w-4 h-4" />
      </button>

      {phase === 'preview' ? (
        <button
          type="button"
          onClick={() => void togglePreviewPlay()}
          className="min-h-[40px] min-w-[40px] rounded-xl bg-[#171C24] text-[#E2A43B] flex items-center justify-center shrink-0 cursor-pointer"
          aria-label={previewPlaying ? 'Pause preview' : 'Play preview'}
        >
          {previewPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>
      ) : (
        <button
          type="button"
          onClick={handleTogglePause}
          className="min-h-[40px] min-w-[40px] rounded-xl bg-[#171C24] text-[#E2A43B] flex items-center justify-center shrink-0 cursor-pointer"
          aria-label={phase === 'paused' ? 'Resume recording' : 'Pause recording'}
        >
          {phase === 'paused' ? <Mic className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
        </button>
      )}

      <div className="flex-1 min-w-0 flex items-center gap-2">
        <span
          className={`text-xs font-mono tabular-nums shrink-0 ${
            phase === 'recording' ? 'text-[#E85D5D]' : 'text-[#E2A43B]'
          }`}
        >
          {formatAudioDuration(elapsedMs / 1000)}
        </span>

        <div className="flex-1 h-7 flex items-center gap-[2px] overflow-hidden">
          {liveBars.map((level, idx) => (
            <span
              key={idx}
              className="flex-1 rounded-full bg-[#E2A43B]/80 transition-all duration-75"
              style={{ height: `${Math.max(16, level)}%` }}
            />
          ))}
        </div>
      </div>

      {phase !== 'preview' && (
        <button
          type="button"
          onClick={handleStopToPreview}
          className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#171C24] text-[#C8D0DC] flex items-center justify-center shrink-0 cursor-pointer"
          aria-label="Stop and preview voice note"
        >
          <Square className="w-3.5 h-3.5 fill-current" />
        </button>
      )}

      <button
        type="button"
        onClick={() => void handleSend()}
        disabled={sending}
        className="min-h-[42px] min-w-[42px] rounded-xl bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] flex items-center justify-center shrink-0 transition-transform active:scale-95 cursor-pointer disabled:opacity-50"
        aria-label="Send voice note"
      >
        <Send className="w-4 h-4" />
      </button>
    </div>
  );
};
