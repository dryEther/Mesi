import type { ContactRecord, DecryptedEnvelopeContent, LocalDeviceSecrets } from '../types/protocol';
import { fromBase64, randomBytes, toBase64, toHex } from '../crypto/pqIdentity';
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

export class FederatedCallEngine {
  private homeRelayUrl: string;
  private localDevice: LocalDeviceSecrets;
  private syncEngine: FederatedSyncEngine;
  private strictPqEnabled: boolean;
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
  private mediaWorker: Worker | null = null;
  private pendingOffer: PendingIncomingOffer | null = null;
  private queuedIce: RTCIceCandidateInit[] = [];
  private ringTimer: number | null = null;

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
    this.strictPqEnabled = params.strictPqEnabled;
    this.onStateChange = params.onStateChange;
    this.onCallFinished = params.onCallFinished;
  }

  public setStrictPqEnabled(enabled: boolean): void {
    this.strictPqEnabled = enabled;
  }

  private emit(next: ActiveCallState | null): void {
    this.state = next;
    this.onStateChange(next ? { ...next } : null);
  }

  private initMediaWorker(mediaKeyB64: string): boolean {
    if (!this.strictPqEnabled) return false;
    try {
      const worker = new Worker(new URL('../crypto/mediaWorker.ts', import.meta.url), {
        type: 'module',
      });
      const rawKey = fromBase64(mediaKeyB64);
      worker.postMessage({ type: 'setKey', rawKey: rawKey.buffer }, [rawKey.buffer]);
      this.mediaWorker = worker;
      return true;
    } catch {
      this.mediaWorker = null;
      return false;
    }
  }

  private attachStrictPqTransform(
    senderOrReceiver: RTCRtpSender | RTCRtpReceiver,
    operation: 'encrypt' | 'decrypt'
  ): boolean {
    if (!this.mediaWorker) return false;
    const anyTarget = senderOrReceiver as RTCRtpSender & {
      transform?: unknown;
      createEncodedStreams?: () => { readable: ReadableStream; writable: WritableStream };
    };
    try {
      const RTCRtpScriptTransformCtor = (
        window as unknown as {
          RTCRtpScriptTransform?: new (
            worker: Worker,
            options: { operation: string }
          ) => RTCRtpScriptTransform;
        }
      ).RTCRtpScriptTransform;

      if (RTCRtpScriptTransformCtor && 'transform' in anyTarget) {
        (anyTarget as { transform: RTCRtpScriptTransform | null }).transform =
          new RTCRtpScriptTransformCtor(this.mediaWorker, { operation });
        return true;
      }
      if (typeof anyTarget.createEncodedStreams === 'function') {
        const { readable, writable } = anyTarget.createEncodedStreams();
        this.mediaWorker.postMessage(
          { type: 'attachStreams', operation, readable, writable },
          [readable as unknown as Transferable, writable as unknown as Transferable]
        );
        return true;
      }
    } catch {
      // Browser lacks encoded transforms; DTLS-SRTP remains active
    }
    return false;
  }

  private async createPeerConnection(
    peer: ContactRecord,
    callId: string,
    mediaKeyB64: string
  ): Promise<{ pc: RTCPeerConnection; turnActive: boolean; strictPqActive: boolean }> {
    const turn = await fetchTurnCredentials(this.homeRelayUrl, this.localDevice);
    const strictPqActive = this.initMediaWorker(mediaKeyB64);

    const pc = new RTCPeerConnection({
      iceServers: turn.iceServers,
      iceTransportPolicy: 'all',
      ...(strictPqActive ? ({ encodedInsertableStreams: true } as RTCConfiguration) : {}),
    });

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        void this.syncEngine
          .sendCallSignal(peer, {
            kind: 'call_ice',
            callId,
            candidate: event.candidate.toJSON(),
            timestamp: Date.now(),
          })
          .catch(() => {});
      }
    };

    pc.ontrack = (event) => {
      if (strictPqActive) {
        this.attachStrictPqTransform(event.receiver, 'decrypt');
      }
      const stream = event.streams[0] || new MediaStream([event.track]);
      if (this.state && this.state.callId === callId) {
        this.emit({ ...this.state, remoteStream: stream });
      }
    };

    pc.onconnectionstatechange = () => {
      if (!this.state || this.state.callId !== callId) return;
      if (pc.connectionState === 'connected') {
        this.clearRingTimer();
        this.emit({
          ...this.state,
          phase: 'active',
          startedAt: this.state.startedAt ?? Date.now(),
        });
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.finishCall('completed');
      }
    };

    this.pc = pc;
    return { pc, turnActive: turn.turnConfigured, strictPqActive };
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
        audio: true,
        video: mode === 'video' ? { facingMode: 'user' } : false,
      });
    } catch {
      throw new Error('Microphone or camera permission is required to place a call.');
    }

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
      const { pc, turnActive, strictPqActive } = await this.createPeerConnection(
        peer,
        callId,
        mediaKeyB64
      );
      let pqAttached = false;
      for (const track of localStream.getTracks()) {
        const sender = pc.addTrack(track, localStream);
        if (strictPqActive) {
          pqAttached = this.attachStrictPqTransform(sender, 'encrypt') || pqAttached;
        }
      }

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const currentState = this.state as ActiveCallState | null;
      if (currentState && currentState.callId === callId) {
        this.emit({
          ...currentState,
          turnActive,
          strictPqActive: pqAttached,
        });
      }

      // Sends with priority: 'call' so recipient's Home Relay fires high-priority Web Push wakeup
      await this.syncEngine.sendCallSignal(peer, {
        kind: 'call_offer',
        callId,
        mode,
        sdp: offer.sdp || '',
        mediaKeyB64,
        timestamp: Date.now(),
      });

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
      this.queuedIce = [];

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
      this.emit({ ...this.state, phase: 'connecting' });
      await this.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      for (const cand of this.queuedIce) {
        await this.pc.addIceCandidate(cand).catch(() => {});
      }
      this.queuedIce = [];
      return;
    }

    if (signal.kind === 'call_ice') {
      if (this.pc && this.pc.remoteDescription && this.state?.callId === signal.callId) {
        await this.pc.addIceCandidate(signal.candidate).catch(() => {});
      } else if (
        this.state?.callId === signal.callId ||
        this.pendingOffer?.callId === signal.callId
      ) {
        this.queuedIce.push(signal.candidate);
      }
      return;
    }

    if (signal.kind === 'call_end') {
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
        audio: true,
        video: offer.mode === 'video' ? { facingMode: 'user' } : false,
      });
    } catch {
      await this.declineIncomingCall();
      throw new Error('Microphone or camera permission is required to answer.');
    }

    this.emit({ ...this.state, phase: 'connecting', localStream });

    const { pc, turnActive, strictPqActive } = await this.createPeerConnection(
      offer.peer,
      offer.callId,
      offer.mediaKeyB64
    );

    let pqAttached = false;
    for (const track of localStream.getTracks()) {
      const sender = pc.addTrack(track, localStream);
      if (strictPqActive) {
        pqAttached = this.attachStrictPqTransform(sender, 'encrypt') || pqAttached;
      }
    }

    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    for (const cand of this.queuedIce) {
      await pc.addIceCandidate(cand).catch(() => {});
    }
    this.queuedIce = [];

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    if (this.state && this.state.callId === offer.callId) {
      this.emit({
        ...this.state,
        turnActive,
        strictPqActive: pqAttached,
      });
    }

    await this.syncEngine.sendCallSignal(offer.peer, {
      kind: 'call_answer',
      callId: offer.callId,
      sdp: answer.sdp || '',
      timestamp: Date.now(),
    });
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

  private cleanupMedia(): void {
    this.clearRingTimer();
    if (this.state?.localStream) {
      for (const t of this.state.localStream.getTracks()) t.stop();
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }
    if (this.mediaWorker) {
      this.mediaWorker.postMessage({ type: 'clearKey' });
      this.mediaWorker.terminate();
      this.mediaWorker = null;
    }
    this.pendingOffer = null;
    this.queuedIce = [];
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
