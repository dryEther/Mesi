import React, { useEffect, useRef, useState } from 'react';
import {
  Lock,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
} from 'lucide-react';
import type { ActiveCallState } from '../network/callEngine';

interface CallOverlayProps {
  call: ActiveCallState;
  onAccept: () => void;
  onDecline: () => void;
  onHangup: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60)
    .toString()
    .padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  call,
  onAccept,
  onDecline,
  onHangup,
  onToggleMute,
  onToggleCamera,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (localVideoRef.current && call.localStream) {
      localVideoRef.current.srcObject = call.localStream;
      void localVideoRef.current.play().catch(() => {});
    }
  }, [call.localStream, call.cameraOff]);

  useEffect(() => {
    if (remoteVideoRef.current && call.remoteStream) {
      remoteVideoRef.current.srcObject = call.remoteStream;
      void remoteVideoRef.current.play().catch(() => {});
    }
    if (remoteAudioRef.current && call.remoteStream) {
      remoteAudioRef.current.srcObject = call.remoteStream;
      void remoteAudioRef.current.play().catch(() => {});
    }
  }, [call.remoteStream, call.mode]);

  useEffect(() => {
    if (call.phase !== 'active' || !call.startedAt) {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - call.startedAt!) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [call.phase, call.startedAt]);

  return (
    <div className="fixed inset-0 z-50 bg-[#090B0E] text-[#F3F5F8] flex flex-col justify-between">
      <audio ref={remoteAudioRef} autoPlay playsInline />

      {call.mode === 'video' && call.remoteStream && (
        <video
          ref={remoteVideoRef}
          autoPlay
          muted
          playsInline
          className="absolute inset-0 w-full h-full object-cover"
        />
      )}

      <div className="relative z-10 pt-safe px-6 pt-8 pb-6 bg-gradient-to-b from-[#090B0E]/90 to-transparent flex flex-col items-center text-center space-y-2">
        <div className="flex items-center gap-1.5 text-xs text-[#8C96A6]">
          <Lock
            className={`w-3.5 h-3.5 ${
              call.transportPath === 'turn' ? 'text-[#E2A43B]' : 'text-[#34C77B]'
            }`}
          />
          <span>
            {call.phase === 'active' && call.statusDetail
              ? `${call.statusDetail} · End-to-end encrypted`
              : 'End-to-end encrypted'}
          </span>
        </div>

        <h2 className="text-2xl font-bold tracking-tight">{call.peer.displayName}</h2>
        <div className="text-sm font-medium text-[#E2A43B] pt-0.5 tabular-nums">
          {call.phase === 'calling' && 'Calling...'}
          {call.phase === 'ringing' &&
            `Incoming ${call.mode === 'video' ? 'Video' : 'Voice'} Call`}
          {call.phase === 'connecting' && (call.statusDetail || 'Connecting...')}
          {call.phase === 'active' && formatDuration(elapsed)}
        </div>
        {call.error && (
          <div className="max-w-sm mt-2 px-3.5 py-2.5 rounded-xl bg-[#E85D5D]/15 border border-[#E85D5D]/40 text-xs text-[#F8A5A5] leading-relaxed">
            {call.error}
          </div>
        )}
      </div>

      {(!call.remoteStream || call.mode === 'audio') && (
        <div className="relative z-10 flex items-center justify-center my-auto">
          <div className="w-28 h-28 rounded-full bg-[#171C24] border border-[#232A35] flex items-center justify-center text-4xl font-bold text-[#E2A43B]">
            {call.peer.displayName.slice(0, 1).toUpperCase()}
          </div>
        </div>
      )}

      {call.mode === 'video' && call.localStream && !call.cameraOff && (
        <video
          ref={localVideoRef}
          autoPlay
          muted
          playsInline
          className="fixed right-4 bottom-32 z-20 w-28 h-40 rounded-2xl object-cover border border-[#232A35] bg-[#11151B]"
        />
      )}

      <div className="relative z-10 pb-safe px-6 pb-8 pt-6 bg-gradient-to-t from-[#090B0E]/95 to-transparent">
        {call.phase === 'ringing' ? (
          <div className="max-w-xs mx-auto flex items-center justify-around">
            <button
              type="button"
              onClick={onDecline}
              className="w-16 h-16 rounded-full bg-[#E85D5D] hover:bg-[#DC4F4F] text-white flex items-center justify-center shadow-lg transition-transform active:scale-95 cursor-pointer"
              aria-label="Decline call"
            >
              <PhoneOff className="w-7 h-7" />
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="w-16 h-16 rounded-full bg-[#34C77B] hover:bg-[#2EB870] text-[#090B0E] flex items-center justify-center shadow-lg transition-transform active:scale-95 cursor-pointer"
              aria-label="Accept call"
            >
              <Phone className="w-7 h-7" />
            </button>
          </div>
        ) : (
          <div className="max-w-sm mx-auto flex items-center justify-around">
            <button
              type="button"
              onClick={onToggleMute}
              className={`w-14 h-14 rounded-full border flex items-center justify-center transition-colors cursor-pointer ${
                call.muted
                  ? 'bg-[#F3F5F8] text-[#090B0E] border-[#F3F5F8]'
                  : 'bg-[#171C24] text-[#F3F5F8] border-[#232A35] hover:bg-[#1E2530]'
              }`}
              aria-label={call.muted ? 'Unmute microphone' : 'Mute microphone'}
            >
              {call.muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
            </button>

            {call.mode === 'video' && (
              <button
                type="button"
                onClick={onToggleCamera}
                className={`w-14 h-14 rounded-full border flex items-center justify-center transition-colors cursor-pointer ${
                  call.cameraOff
                    ? 'bg-[#F3F5F8] text-[#090B0E] border-[#F3F5F8]'
                    : 'bg-[#171C24] text-[#F3F5F8] border-[#232A35] hover:bg-[#1E2530]'
                }`}
                aria-label={call.cameraOff ? 'Turn camera on' : 'Turn camera off'}
              >
                {call.cameraOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />}
              </button>
            )}

            <button
              type="button"
              onClick={onHangup}
              className="w-16 h-16 rounded-full bg-[#E85D5D] hover:bg-[#DC4F4F] text-white flex items-center justify-center shadow-lg transition-transform active:scale-95 cursor-pointer"
              aria-label="End call"
            >
              <PhoneOff className="w-7 h-7" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
