import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Lock,
  Mic,
  MicOff,
  MonitorUp,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
} from 'lucide-react';
import type { CallState } from '../types/protocol';

interface CallOverlayProps {
  callState: CallState;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  onAccept: () => Promise<void>;
  onReject: () => Promise<void>;
  onEnd: () => Promise<void>;
  onToggleMute: (muted: boolean) => void;
  onToggleCamera: (cameraOff: boolean) => void;
  onToggleScreenShare: (enabled: boolean) => Promise<boolean>;
  onDismissClaimed: () => void;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  callState,
  localStream,
  remoteStream,
  onAccept,
  onReject,
  onEnd,
  onToggleMute,
  onToggleCamera,
  onToggleScreenShare,
  onDismissClaimed,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream, callState.phase]);

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream;
    }
  }, [remoteStream, callState.phase]);

  useEffect(() => {
    if (callState.phase !== 'active') {
      setElapsedSec(0);
      setMuted(false);
      setCameraOff(false);
      setScreenSharing(false);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - callState.connectedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [callState]);

  if (callState.phase === 'idle') return null;

  if (callState.phase === 'claimed_elsewhere') {
    return (
      <div className="fixed inset-x-4 top-5 z-50 mx-auto max-w-md rounded-2xl border border-[#232A35] bg-[#11151B]/95 p-4 shadow-2xl backdrop-blur-md">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-[#E2A43B]" />
            <div>
              <p className="text-sm font-semibold text-[#F2F4F7]">
                Call answered on {callState.claimedBy}
              </p>
              <p className="text-xs text-[#94A0B2]">
                Call with {callState.peerDisplayName} was claimed by your other device.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissClaimed}
            className="rounded-lg border border-[#232A35] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:bg-[#1B222E]"
          >
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  const isVideo = callState.mediaType === 'video';
  const initials = callState.peerDisplayName.slice(0, 2).toUpperCase();

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#090B0E]/95 backdrop-blur-xl">
      {/* Remote Video Surface (when active video call) */}
      {callState.phase === 'active' && isVideo && (
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}

      {/* Hidden audio element for voice-only active calls */}
      {callState.phase === 'active' && !isVideo && (
        <video ref={remoteVideoRef} autoPlay playsInline className="hidden" />
      )}

      {/* Top Scrim Header */}
      <div className="relative z-10 flex items-center justify-between bg-gradient-to-b from-black/80 via-black/40 to-transparent px-6 py-5 pt-safe">
        <div>
          <p className="font-display text-lg font-bold text-[#F2F4F7]">
            {callState.peerDisplayName}
          </p>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-[#CBD5E1]">
            <Lock className="h-3.5 w-3.5 text-[#E2A43B]" />
            <span>
              {callState.strictPq
                ? 'Strict PQ Frame AES-256-GCM'
                : 'Hardware DTLS-SRTP · PQ Signaled'}
            </span>
            {callState.phase === 'active' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatDuration(elapsedSec)}</span>
              </>
            )}
          </div>
        </div>

        {callState.phase === 'active' && (
          <span className="text-xs text-[#94A0B2]">{callState.peerDeviceLabel}</span>
        )}
      </div>

      {/* Center Stage (Avatar for audio / ringing phases) */}
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
        {(!isVideo || callState.phase !== 'active') && (
          <>
            <div className="flex h-24 w-24 items-center justify-center rounded-3xl border border-[#2A3342] bg-[#141922] font-display text-3xl font-bold text-[#F2F4F7]">
              {initials}
            </div>
            <h2 className="mt-5 font-display text-2xl font-bold text-[#F2F4F7]">
              {callState.peerDisplayName}
            </h2>
            <p className="mt-1.5 text-sm text-[#94A0B2]">
              {callState.phase === 'incoming'
                ? `Incoming ${isVideo ? 'video' : 'voice'} call from ${callState.fromDeviceLabel}...`
                : callState.phase === 'outgoing'
                ? `Ringing all online devices (${isVideo ? 'Video' : 'Voice'})...`
                : `Connected · ${formatDuration(elapsedSec)}`}
            </p>
          </>
        )}

        {/* Picture-in-Picture Local Camera Preview */}
        {isVideo && localStream && (
          <div className="absolute bottom-4 right-5 h-40 w-28 overflow-hidden rounded-2xl border border-[#2A3342] bg-black shadow-2xl sm:h-48 sm:w-36">
            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className="h-full w-full object-cover"
            />
          </div>
        )}
      </div>

      {/* Bottom Controls Bar */}
      <div className="relative z-10 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-6 py-7 pb-safe">
        {callState.phase === 'incoming' ? (
          <div className="flex items-center justify-center gap-8">
            <button
              type="button"
              onClick={() => void onReject()}
              className="flex h-16 w-16 items-center justify-center rounded-full bg-rose-600 text-white hover:bg-rose-500 transition-colors shadow-lg"
              aria-label="Reject call"
            >
              <PhoneOff className="h-6 w-6" />
            </button>
            <button
              type="button"
              onClick={() => void onAccept()}
              className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500 text-[#090B0E] hover:bg-emerald-400 transition-colors shadow-lg"
              aria-label="Accept call"
            >
              {isVideo ? <Video className="h-6 w-6" /> : <Phone className="h-6 w-6" />}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-4">
            <button
              type="button"
              onClick={() => {
                const next = !muted;
                setMuted(next);
                onToggleMute(next);
              }}
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              className={`flex h-13 w-13 items-center justify-center rounded-full border transition-colors ${
                muted
                  ? 'border-[#E2A43B] bg-[#E2A43B] text-[#090B0E]'
                  : 'border-[#2A3342] bg-[#161B23]/90 text-[#F2F4F7] hover:bg-[#222936]'
              }`}
            >
              {muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
            </button>

            {isVideo && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const next = !cameraOff;
                    setCameraOff(next);
                    onToggleCamera(next);
                  }}
                  aria-label={cameraOff ? 'Turn camera on' : 'Turn camera off'}
                  className={`flex h-13 w-13 items-center justify-center rounded-full border transition-colors ${
                    cameraOff
                      ? 'border-[#E2A43B] bg-[#E2A43B] text-[#090B0E]'
                      : 'border-[#2A3342] bg-[#161B23]/90 text-[#F2F4F7] hover:bg-[#222936]'
                  }`}
                >
                  {cameraOff ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}
                </button>

                <button
                  type="button"
                  onClick={async () => {
                    const active = await onToggleScreenShare(!screenSharing);
                    setScreenSharing(active);
                  }}
                  aria-label="Toggle screen share"
                  className={`flex h-13 w-13 items-center justify-center rounded-full border transition-colors ${
                    screenSharing
                      ? 'border-[#E2A43B] bg-[#E2A43B] text-[#090B0E]'
                      : 'border-[#2A3342] bg-[#161B23]/90 text-[#F2F4F7] hover:bg-[#222936]'
                  }`}
                >
                  <MonitorUp className="h-5 w-5" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void onEnd()}
              aria-label="End call"
              className="flex h-14 w-14 items-center justify-center rounded-full bg-rose-600 text-white hover:bg-rose-500 transition-colors shadow-lg"
            >
              <PhoneOff className="h-6 w-6" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
