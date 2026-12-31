import type { ContactRecord, DecryptedEnvelopeContent, LocalDeviceSecrets } from '../types/protocol';
import { randomBytes, toBase64, toHex } from '../crypto/pqIdentity';
import { fetchTurnCredentials } from './relayClient';
import type { FederatedSyncEngine } from './syncEngine';

export type CallPhase = 'idle' | 'calling' | 'ringing' | 'connecting' | 'active';

export interface ActiveCallState {
  callId: string;
  peer: ContactRecord;
  mode: 'audio' | 'video';
  direction: 'outgoing' | 'incoming';
  phase: CallPhase;
  startedAt?: number;
  turnActive: boolean;
  strictPqActive: boolean;
  muted: boolean;
  cameraOff: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  error?: string;
}

interface PendingIncomingOffer {
  callId: string;
  peer: ContactRecord;
  mode: 'audio' | 'video';
  sdp: string;
  mediaKeyB64: string;
}

const ICE_BUNDLE_WAIT_MS = 750;
const CONNECTING_WATCHDOG_MS = 16_000;

/**
 * Waits briefly (up to timeoutMs) for initial host + STUN/TURN ICE candidates
 * to be embedded directly in pc.localDescription.sdp while still allowing
 * trickle ICE candidates to stream afterward.
 */
function waitForInitialIceGathering(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      window.clearTimeout(timer);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    pc.addEventListener('icegatheringstatechange', onState);
    const timer = window.setTimeout(done, timeoutMs);
  });
}

export class FederatedCallEngine {
  private homeRelayUrl: string;
  private localDevice: LocalDeviceSecrets;
  private syncEngine: FederatedSyncEngine;
  private onStateChange: (state: ActiveCallState | null) => void;
  private onCallFinished: (summary: {
    peer: ContactRecord;
    direction: 'incoming' | 'outgoing';
    mode: 'audio' | 'video';
    outcome: 'completed' | 'missed' | 'declined';
    durationSec: number;
  }) => void;

  private state: ActiveCallState | null = null;
  private pc: RTCPeerConnection | null = null;
  private remoteStream: MediaStream | null = null;
  private pendingOffer: PendingIncomingOffer | null = null;
  private queuedRemoteIce: RTCIceCandidateInit[] = [];
  private earlyRemoteIceByCallId = new Map<string, RTCIceCandidateInit[]>();
  private bufferedLocalIce: RTCIceCandidateInit[] = [];
  private canTrickleLocalIce = false;
  private ringTimer: number | null = null;
  private connectTimer: number | null = null;

  constructor(params: {
    homeRelayUrl: string;
    localDevice: LocalDeviceSecrets;
    syncEngine: FederatedSyncEngine;
    strictPqEnabled: boolean;
    onStateChange: (state: ActiveCallState | null) => void;
    onCallFinished: (summary: {
      peer: ContactRecord;
      direction: 'incoming' | 'outgoing';
      mode: 'audio' | 'video';
      outcome: 'completed' | 'missed' | 'declined';
      durationSec: number;
    }) => void;
  }) {
    this.homeRelayUrl = params.homeRelayUrl;
    this.localDevice = params.localDevice;
    this.syncEngine = params.syncEngine;
    this.onStateChange = params.onStateChange;
    this.onCallFinished = params.onCallFinished;
  }

  public setStrictPqEnabled(_enabled: boolean): void {
    // WebRTC media uses mandatory DTLS-SRTP authenticated by PQ-encrypted SDP fingerprints.
  }

  private emit(next: ActiveCallState | null): void {
    this.state = next;
    this.onStateChange(next ? { ...next } : null);
  }

  private flushLocalIce(peer: ContactRecord, callId: string): void {
    this.canTrickleLocalIce = true;
    const batch = this.bufferedLocalIce.splice(0);
    for (const candidate of batch) {
      void this.syncEngine
        .sendCallSignal(peer, {
          kind: 'call_ice',
          callId,
          candidate,
          timestamp: Date.now(),
        })
        .catch(() => {});
    }
  }

  private markConnected(callId: string): void {
    if (!this.state || this.state.callId !== callId) return;
    this.clearRingTimer();
    this.clearConnectTimer();
    if (this.state.phase !== 'active' || this.state.error) {
      this.emit({
        ...this.state,
        phase: 'active',
        startedAt: this.state.startedAt ?? Date.now(),
        error: undefined,
      });
    }
  }

  private startConnectWatchdog(callId: string): void {
    this.clearConnectTimer();
    this.connectTimer = window.setTimeout(() => {
      if (!this.state || this.state.callId !== callId || this.state.phase !== 'connecting') return;
      const hint = this.state.turnActive
        ? 'Could not establish a media path. Check your internet connection and try again.'
        : 'Direct peer-to-peer was blocked by your network firewall. Configure Cloudflare TURN on your relay for calls across mobile/different networks.';
      this.emit({
        ...this.state,
        error: hint,
      });
    }, CONNECTING_WATCHDOG_MS);
  }

  private async createPeerConnection(
    peer: ContactRecord,
    callId: string
  ): Promise<{ pc: RTCPeerConnection; turnActive: boolean }> {
    const turn = await fetchTurnCredentials(this.homeRelayUrl, this.localDevice);

    const pc = new RTCPeerConnection({
      iceServers: turn.iceServers,
      iceTransportPolicy: 'all',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });

    this.remoteStream = new MediaStream();
    this.bufferedLocalIce = [];
    this.canTrickleLocalIce = false;

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const candidate = event.candidate.toJSON();
      if (!this.canTrickleLocalIce) {
        this.bufferedLocalIce.push(candidate);
        return;
      }
      void this.syncEngine
        .sendCallSignal(peer, {
          kind: 'call_ice',
          callId,
          candidate,
          timestamp: Date.now(),
        })
        .catch(() => {});
    };

    pc.ontrack = (event) => {
      const targetStream = this.remoteStream ?? new MediaStream();
      this.remoteStream = targetStream;

      if (event.streams && event.streams[0]) {
        for (const t of event.streams[0].getTracks()) {
          if (!targetStream.getTracks().some((existing) => existing.id === t.id)) {
            targetStream.addTrack(t);
          }
        }
      }
      if (!targetStream.getTracks().some((existing) => existing.id === event.track.id)) {
        targetStream.addTrack(event.track);
      }

      if (this.state && this.state.callId === callId) {
        // Emit a new MediaStream wrapper with all accumulated tracks so React effects re-bind cleanly
        this.emit({
          ...this.state,
          remoteStream: new MediaStream(targetStream.getTracks()),
        });
      }
    };

    const handleStateTransition = () => {
      if (!this.state || this.state.callId !== callId) return;
      const conn = pc.connectionState;
      const ice = pc.iceConnectionState;

      if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
        this.markConnected(callId);
        return;
      }

      if (conn === 'failed' || ice === 'failed') {
        const hint = this.state.turnActive
          ? 'Media connection failed. Please try calling again.'
          : 'Network firewall blocked direct calling. Configure Cloudflare TURN on your relay for calls across cellular/NAT networks.';
        this.emit({ ...this.state, error: hint });
        return;
      }

      if (conn === 'closed') {
        this.finishCall('completed');
      }
    };

    pc.onconnectionstatechange = handleStateTransition;
    pc.oniceconnectionstatechange = handleStateTransition;

    this.pc = pc;
    return { pc, turnActive: turn.turnConfigured };
  }

  public async startCall(peer: ContactRecord, mode: 'audio' | 'video'): Promise<void> {
    if (this.state) {
      throw new Error('Another call is already active.');
    }

    const callId = `call_${Date.now()}_${toHex(randomBytes(6))}`;
    const mediaKeyB64 = toBase64(randomBytes(32));

    let localStream: MediaStream;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: mode === 'video' ? { facingMode: 'user' } : false,
      });
    } catch {
      throw new Error('Microphone or camera permission is required to place a call.');
    }

    this.queuedRemoteIce = [];
    this.emit({
      callId,
      peer,
      mode,
      direction: 'outgoing',
      phase: 'calling',
      turnActive: false,
      strictPqActive: false,
      muted: false,
      cameraOff: mode === 'audio',
      localStream,
      remoteStream: null,
    });

    try {
      const { pc, turnActive } = await this.createPeerConnection(peer, callId);
      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }

      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: mode === 'video',
      });
      await pc.setLocalDescription(offer);

      // Briefly gather host + STUN/TURN candidates into localDescription.sdp before sending offer
      await waitForInitialIceGathering(pc, ICE_BUNDLE_WAIT_MS);
      const bundledOfferSdp = pc.localDescription?.sdp || offer.sdp || '';

      const currentState = this.state as ActiveCallState | null;
      if (!currentState || currentState.callId !== callId) {
        return;
      }
      this.emit({
        ...currentState,
        turnActive,
        strictPqActive: false,
      });

      // Sends with priority: 'call' so recipient's Home Relay fires high-priority Web Push wakeup
      await this.syncEngine.sendCallSignal(peer, {
        kind: 'call_offer',
        callId,
        mode,
        sdp: bundledOfferSdp,
        mediaKeyB64,
        timestamp: Date.now(),
      });

      // Only flush trickle ICE candidates AFTER call_offer has been dispatched
      this.flushLocalIce(peer, callId);

      this.clearRingTimer();
      this.ringTimer = window.setTimeout(() => {
        if (this.state && this.state.callId === callId && this.state.phase === 'calling') {
          void this.hangup('missed');
        }
      }, 45_000);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Call setup failed.';
      this.cleanupMedia();
      this.emit(null);
      throw new Error(reason);
    }
  }

  public async handleIncomingSignal(
    sender: ContactRecord,
    signal: Extract<
      DecryptedEnvelopeContent,
      { kind: 'call_offer' | 'call_answer' | 'call_ice' | 'call_end' }
    >
  ): Promise<void> {
    if (signal.kind === 'call_offer') {
      if (this.state) {
        void this.syncEngine
          .sendCallSignal(sender, {
            kind: 'call_end',
            callId: signal.callId,
            reason: 'busy',
            timestamp: Date.now(),
          })
          .catch(() => {});
        return;
      }

      this.pendingOffer = {
        callId: signal.callId,
        peer: sender,
        mode: signal.mode,
        sdp: signal.sdp,
        mediaKeyB64: signal.mediaKeyB64,
      };
      // Preserve any early ICE candidates that arrived ahead of call_offer
      const earlyIce = this.earlyRemoteIceByCallId.get(signal.callId) ?? [];
      this.earlyRemoteIceByCallId.delete(signal.callId);
      this.queuedRemoteIce = [...earlyIce];

      this.emit({
        callId: signal.callId,
        peer: sender,
        mode: signal.mode,
        direction: 'incoming',
        phase: 'ringing',
        turnActive: false,
        strictPqActive: false,
        muted: false,
        cameraOff: signal.mode === 'audio',
        localStream: null,
        remoteStream: null,
      });

      this.clearRingTimer();
      this.ringTimer = window.setTimeout(() => {
        if (this.state && this.state.callId === signal.callId && this.state.phase === 'ringing') {
          this.finishCall('missed');
        }
      }, 45_000);
      return;
    }

    if (signal.kind === 'call_answer') {
      if (!this.pc || !this.state || this.state.callId !== signal.callId) return;
      this.clearRingTimer();
      this.emit({ ...this.state, phase: 'connecting', error: undefined });
      this.startConnectWatchdog(signal.callId);

      await this.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      const early = this.earlyRemoteIceByCallId.get(signal.callId) ?? [];
      this.earlyRemoteIceByCallId.delete(signal.callId);
      const allQueued = [...this.queuedRemoteIce, ...early];
      this.queuedRemoteIce = [];
      for (const cand of allQueued) {
        await this.pc.addIceCandidate(cand).catch(() => {});
      }

      if (
        this.pc.connectionState === 'connected' ||
        this.pc.iceConnectionState === 'connected' ||
        this.pc.iceConnectionState === 'completed'
      ) {
        this.markConnected(signal.callId);
      }
      return;
    }

    if (signal.kind === 'call_ice') {
      if (this.pc && this.pc.remoteDescription && this.state?.callId === signal.callId) {
        await this.pc.addIceCandidate(signal.candidate).catch(() => {});
      } else if (
        this.state?.callId === signal.callId ||
        this.pendingOffer?.callId === signal.callId
      ) {
        this.queuedRemoteIce.push(signal.candidate);
      } else {
        // Buffer candidates arriving before call_offer so they are never dropped
        const list = this.earlyRemoteIceByCallId.get(signal.callId) ?? [];
        list.push(signal.candidate);
        this.earlyRemoteIceByCallId.set(signal.callId, list);
      }
      return;
    }

    if (signal.kind === 'call_end') {
      this.earlyRemoteIceByCallId.delete(signal.callId);
      if (this.state && this.state.callId === signal.callId) {
        const outcome =
          signal.reason === 'declined'
            ? 'declined'
            : this.state.phase === 'active'
              ? 'completed'
              : 'missed';
        this.finishCall(outcome);
      }
    }
  }

  public async acceptIncomingCall(): Promise<void> {
    if (!this.pendingOffer || !this.state || this.state.phase !== 'ringing') return;
    const offer = this.pendingOffer;
    this.pendingOffer = null;
    this.clearRingTimer();

    let localStream: MediaStream;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: offer.mode === 'video' ? { facingMode: 'user' } : false,
      });
    } catch {
      await this.declineIncomingCall();
      throw new Error('Microphone or camera permission is required to answer.');
    }

    this.emit({ ...this.state, phase: 'connecting', localStream, error: undefined });
    this.startConnectWatchdog(offer.callId);

    try {
      const { pc, turnActive } = await this.createPeerConnection(offer.peer, offer.callId);

      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }

      await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      const early = this.earlyRemoteIceByCallId.get(offer.callId) ?? [];
      this.earlyRemoteIceByCallId.delete(offer.callId);
      const allQueued = [...this.queuedRemoteIce, ...early];
      this.queuedRemoteIce = [];
      for (const cand of allQueued) {
        await pc.addIceCandidate(cand).catch(() => {});
      }

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      // Briefly gather host + STUN/TURN candidates into answer SDP before dispatching
      await waitForInitialIceGathering(pc, ICE_BUNDLE_WAIT_MS);
      const bundledAnswerSdp = pc.localDescription?.sdp || answer.sdp || '';

      if (!this.state || this.state.callId !== offer.callId) return;
      this.emit({
        ...this.state,
        turnActive,
        strictPqActive: false,
      });

      await this.syncEngine.sendCallSignal(offer.peer, {
        kind: 'call_answer',
        callId: offer.callId,
        sdp: bundledAnswerSdp,
        timestamp: Date.now(),
      });

      // Flush any additional trickle ICE candidates AFTER call_answer
      this.flushLocalIce(offer.peer, offer.callId);

      if (
        pc.connectionState === 'connected' ||
        pc.iceConnectionState === 'connected' ||
        pc.iceConnectionState === 'completed'
      ) {
        this.markConnected(offer.callId);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Could not connect call.';
      if (this.state && this.state.callId === offer.callId) {
        this.emit({ ...this.state, error: reason });
      }
    }
  }

  public async declineIncomingCall(): Promise<void> {
    if (!this.state) return;
    const { peer, callId } = this.state;
    this.pendingOffer = null;
    void this.syncEngine
      .sendCallSignal(peer, {
        kind: 'call_end',
        callId,
        reason: 'declined',
        timestamp: Date.now(),
      })
      .catch(() => {});
    this.finishCall('declined');
  }

  public async hangup(reason: 'hangup' | 'missed' = 'hangup'): Promise<void> {
    if (!this.state) return;
    const { peer, callId, phase } = this.state;
    void this.syncEngine
      .sendCallSignal(peer, {
        kind: 'call_end',
        callId,
        reason,
        timestamp: Date.now(),
      })
      .catch(() => {});
    this.finishCall(phase === 'active' ? 'completed' : 'missed');
  }

  public toggleMute(): void {
    if (!this.state?.localStream) return;
    const nextMuted = !this.state.muted;
    for (const t of this.state.localStream.getAudioTracks()) {
      t.enabled = !nextMuted;
    }
    this.emit({ ...this.state, muted: nextMuted });
  }

  public toggleCamera(): void {
    if (!this.state?.localStream) return;
    const nextOff = !this.state.cameraOff;
    for (const t of this.state.localStream.getVideoTracks()) {
      t.enabled = !nextOff;
    }
    this.emit({ ...this.state, cameraOff: nextOff });
  }

  private clearRingTimer(): void {
    if (this.ringTimer !== null) {
      window.clearTimeout(this.ringTimer);
      this.ringTimer = null;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private cleanupMedia(): void {
    this.clearRingTimer();
    this.clearConnectTimer();
    if (this.state?.localStream) {
      for (const t of this.state.localStream.getTracks()) t.stop();
    }
    if (this.remoteStream) {
      for (const t of this.remoteStream.getTracks()) t.stop();
      this.remoteStream = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }
    this.pendingOffer = null;
    this.queuedRemoteIce = [];
    this.bufferedLocalIce = [];
    this.canTrickleLocalIce = false;
  }

  private finishCall(outcome: 'completed' | 'missed' | 'declined'): void {
    const prev = this.state;
    this.cleanupMedia();
    this.emit(null);
    if (prev) {
      const durationSec = prev.startedAt
        ? Math.max(0, Math.round((Date.now() - prev.startedAt) / 1000))
        : 0;
      this.onCallFinished({
        peer: prev.peer,
        direction: prev.direction,
        mode: prev.mode,
        outcome,
        durationSec,
      });
    }
  }
}
