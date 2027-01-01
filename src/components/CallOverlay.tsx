import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Lock,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RotateCcw,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';
import type { ActiveCallState, IceCandidateCounts } from '../network/callEngine';
import { Avatar } from './Avatar';

interface CallOverlayProps {
  call: ActiveCallState;
  onAccept: () => void;
  onDecline: () => void;
  onHangup: () => void;
  onRetry: () => void;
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

function formatCandidateSummary(counts: IceCandidateCounts): string {
  const parts: string[] = [];
  if (counts.hostIp > 0) parts.push(`${counts.hostIp} LAN IP`);
  if (counts.hostMdns > 0) parts.push(`${counts.hostMdns} .local mDNS`);
  if (counts.srflx > 0) parts.push(`${counts.srflx} STUN`);
  if (counts.relay > 0) parts.push(`${counts.relay} TURN`);
  return parts.length > 0 ? parts.join(', ') : 'none';
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  call,
  onAccept,
  onDecline,
  onHangup,
  onRetry,
  onToggleMute,
  onToggleCamera,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);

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
      remoteAudioRef.current.muted = false;
      void remoteAudioRef.current
        .play()
        .then(() => setAudioBlocked(false))
        .catch(() => setAudioBlocked(true));
    }
  }, [call.remoteStream, call.mode]);

  useEffect(() => {
    if (!call.error) setShowDetails(false);
  }, [call.error]);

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

  const handleResumeAudio = () => {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = false;
      void remoteAudioRef.current
        .play()
        .then(() => setAudioBlocked(false))
        .catch(() => {});
    }
    if (remoteVideoRef.current) {
      void remoteVideoRef.current.play().catch(() => {});
    }
  };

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

        {audioBlocked && call.phase === 'active' && (
          <button
            type="button"
            onClick={handleResumeAudio}
            className="mt-2 min-h-[40px] px-4 rounded-xl bg-[#E2A43B] text-[#090B0E] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Volume2 className="w-4 h-4" />
            <span>Tap to enable call audio</span>
          </button>
        )}

        {call.error && (
          <div className="w-full max-w-sm mt-2 px-3.5 py-3 rounded-xl bg-[#E85D5D]/15 border border-[#E85D5D]/40 text-xs text-[#F8A5A5] leading-relaxed text-left space-y-2.5">
            <p>{call.error}</p>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <button
                type="button"
                onClick={onRetry}
                className="min-h-[36px] px-3 rounded-lg bg-[#F3F5F8]/10 hover:bg-[#F3F5F8]/20 text-[#F3F5F8] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>

              {call.diagnostics && (
                <button
                  type="button"
                  onClick={() => setShowDetails((v) => !v)}
                  className="min-h-[36px] px-2 text-[11px] text-[#F8A5A5]/90 hover:text-[#F3F5F8] inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Details</span>
                  {showDetails ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
            </div>

            {showDetails && call.diagnostics && (
              <div className="pt-2 border-t border-[#E85D5D]/25 text-[11px] font-mono text-[#F3F5F8]/80 space-y-1">
                <div>
                  Build: {call.diagnostics.build} · Mode: {call.diagnostics.protocolMode} · Dir:{' '}
                  {call.direction}
                </div>
                <div>
                  Local:{' '}
                  {call.diagnostics.localInterfaces !== 'none'
                    ? call.diagnostics.localInterfaces
                    : formatCandidateSummary(call.diagnostics.local)}
                </div>
                <div>
                  Remote:{' '}
                  {call.diagnostics.remoteInterfaces !== 'none'
                    ? call.diagnostics.remoteInterfaces
                    : formatCandidateSummary(call.diagnostics.remote)}
                </div>
                <div>
                  Step: {call.diagnostics.phaseStep} · ICE: {call.diagnostics.iceState} · Conn:{' '}
                  {call.diagnostics.connState} · TURN:{' '}
                  {call.turnActive ? 'enabled' : call.turnBlockedReason || 'off'}
                </div>
                {call.diagnostics.probeSummary && (
                  <div>Probe: {call.diagnostics.probeSummary}</div>
                )}
                {call.diagnostics.pairSummary && (
                  <div className="pt-0.5 text-[10px] text-[#C8D0DC]/85 break-all">
                    Pairs: {call.diagnostics.pairSummary}
                  </div>
                )}
                {call.diagnostics.iceAddErrors > 0 && (
                  <div>ICE errors: {call.diagnostics.iceAddErrors}</div>
                )}
                {call.diagnostics.trace.length > 0 && (
                  <div className="pt-1 text-[10px] text-[#C8D0DC]/80 break-words">
                    Trace: {call.diagnostics.trace.join(' → ')}
                  </div>
                )}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={async () => {
                      const d = call.diagnostics!;
                      const report = [
                        `MeshVault Call Report (${d.build} / ${d.protocolMode} / ${call.direction} / ${call.mode})`,
                        `Error: ${call.error || 'unknown'}`,
                        `Local: ${d.localInterfaces} (${formatCandidateSummary(d.local)})`,
                        `Remote: ${d.remoteInterfaces} (${formatCandidateSummary(d.remote)})`,
                        `State: step=${d.phaseStep} sig=${d.signalingState} ice=${d.iceState} conn=${d.connState} gather=${d.gatheringState} ans=${d.answerReceived} restart=${d.restarted} iceErr=${d.iceAddErrors}`,
                        `TURN: ${call.turnActive ? 'enabled' : call.turnBlockedReason || 'off'} · CrossRelay: ${call.isCrossRelay}`,
                        d.probeSummary ? `Probe: ${d.probeSummary}` : null,
                        d.pairSummary ? `Pairs: ${d.pairSummary}` : null,
                        d.trace.length > 0 ? `Trace: ${d.trace.join(' -> ')}` : null,
                      ]
                        .filter(Boolean)
                        .join('\n');
                      await navigator.clipboard.writeText(report).catch(() => {});
                      setCopiedReport(true);
                      window.setTimeout(() => setCopiedReport(false), 2000);
                    }}
                    className="min-h-[30px] px-2.5 rounded-md bg-[#F3F5F8]/10 hover:bg-[#F3F5F8]/20 text-[#F3F5F8] text-[10px] font-sans font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedReport ? (
                      <Check className="w-3 h-3 text-[#34C77B]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedReport ? 'Copied report' : 'Copy diagnostic report'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {(!call.remoteStream || call.mode === 'audio') && (
        <div className="relative z-10 flex items-center justify-center my-auto">
          <Avatar
            name={call.peer.displayName}
            avatarDataUrl={call.peer.avatarDataUrl}
            size="2xl"
          />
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
              onClick={() => {
                if (remoteAudioRef.current) {
                  remoteAudioRef.current.muted = false;
                  void remoteAudioRef.current.play().catch(() => {});
                }
                onAccept();
              }}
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
