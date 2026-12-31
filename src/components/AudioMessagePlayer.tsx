import React, { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, Pause, Play } from 'lucide-react';
import { formatAudioDuration, formatMediaBytes } from '../utils/mediaHelpers';

interface AudioMessagePlayerProps {
  src: string;
  fileName: string;
  size: number;
  onOpenWith: () => Promise<void>;
  onSave: () => Promise<void>;
}

const RATES = [1, 1.5, 2] as const;

export const AudioMessagePlayer: React.FC<AudioMessagePlayerProps> = ({
  src,
  fileName,
  size,
  onOpenWith,
  onSave,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rateIndex, setRateIndex] = useState(0);
  const [playbackError, setPlaybackError] = useState(false);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onLoaded = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
      setPlaybackError(false);
    };
    const onTime = () => setCurrentTime(audio.currentTime || 0);
    const onEnded = () => {
      setPlaying(false);
      setCurrentTime(0);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onError = () => {
      setPlaying(false);
      setPlaybackError(true);
    };

    audio.addEventListener('loadedmetadata', onLoaded);
    audio.addEventListener('durationchange', onLoaded);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('loadedmetadata', onLoaded);
      audio.removeEventListener('durationchange', onLoaded);
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('error', onError);
    };
  }, [src]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try {
        await audio.play();
      } catch {
        setPlaybackError(true);
      }
    } else {
      audio.pause();
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    const audio = audioRef.current;
    if (audio && Number.isFinite(next)) {
      audio.currentTime = next;
      setCurrentTime(next);
    }
  };

  const cycleRate = () => {
    const nextIdx = (rateIndex + 1) % RATES.length;
    setRateIndex(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = RATES[nextIdx];
    }
  };

  const maxDuration = duration > 0 ? duration : 100;

  return (
    <div className="w-full min-w-[235px] sm:min-w-[272px] rounded-xl bg-[#090B0E]/75 border border-[#232A35] p-3 space-y-2.5">
      <audio ref={audioRef} src={src} preload="metadata" />

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void togglePlay()}
          className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] flex items-center justify-center shrink-0 transition-transform active:scale-95 cursor-pointer"
          aria-label={playing ? `Pause ${fileName}` : `Play ${fileName}`}
        >
          {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
        </button>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#F3F5F8] truncate">{fileName}</span>
            <button
              type="button"
              onClick={cycleRate}
              className="px-1.5 py-0.5 rounded-md bg-[#171C24] border border-[#232A35] text-[11px] font-mono text-[#E2A43B] shrink-0 cursor-pointer"
              aria-label="Change playback speed"
            >
              {RATES[rateIndex]}x
            </button>
          </div>

          <input
            type="range"
            min={0}
            max={maxDuration}
            step={0.05}
            value={Math.min(currentTime, maxDuration)}
            onChange={handleSeek}
            aria-label={`Seek ${fileName}`}
            className="w-full h-1.5 accent-[#E2A43B] cursor-pointer"
          />

          <div className="flex items-center justify-between text-[11px] text-[#8C96A6] tabular-nums">
            <span>
              {playbackError
                ? 'Format unsupported in browser'
                : `${formatAudioDuration(currentTime)} / ${formatAudioDuration(duration)}`}
            </span>
            <span>{formatMediaBytes(size)}</span>
          </div>
        </div>
      </div>

      <div className="pt-2 border-t border-[#232A35]/80 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => void onOpenWith()}
          className="min-h-[36px] px-2.5 rounded-lg bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-[11px] font-medium text-[#F3F5F8] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          aria-label={`Open ${fileName} with device apps`}
        >
          <ExternalLink className="w-3.5 h-3.5 text-[#E2A43B]" />
          <span>Open With</span>
        </button>
        <button
          type="button"
          onClick={() => void onSave()}
          className="min-h-[36px] px-2.5 rounded-lg bg-[#171C24] hover:bg-[#1E2530] border border-[#232A35] text-[11px] font-medium text-[#C8D0DC] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          aria-label={`Save ${fileName}`}
        >
          <Download className="w-3.5 h-3.5" />
          <span>Save</span>
        </button>
      </div>
    </div>
  );
};
