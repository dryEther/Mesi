import type { ContactRecord, DecryptedEnvelopeContent, LocalDeviceSecrets } from '../types/protocol';
import { randomBytes, toBase64, toHex } from '../crypto/pqIdentity';
import {
  fetchTurnCredentials,
  reportTurnUsageBytes,
  type TurnCredentialsResponse,
} from './relayClient';
import type { FederatedSyncEngine } from './syncEngine';

export type CallPhase = 'idle' | 'calling' | 'ringing' | 'connecting' | 'active';
export type CallTransportPath = 'mesh' | 'direct' | 'turn';

export interface ActiveCallState {
  callId: string;
  peer: ContactRecord;
  mode: 'audio' | 'video';
  direction: 'outgoing' | 'incoming';
  phase: CallPhase;
  startedAt?: number;
  turnActive: boolean;
  turnBlockedReason?: TurnCredentialsResponse['turnBlockedReason'];
  transportPath: CallTransportPath | null;
  statusDetail?: string;
  isCrossRelay: boolean;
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
const TURN_FALLBACK_DELAY_MS = 2_200; // Give direct LAN & Mesh (Tailscale/ZeroTier/NetBird) 2.2s to win before sending TURN candidates
const CONNECTING_WATCHDOG_MS = 16_000;
const TURN_VIDEO_MAX_BITRATE_BPS = 600_000; // 600 kbps Data Saver on TURN (~0.45 GB/hr total both ways)

function isRelayCandidateStr(cand?: string): boolean {
  return Boolean(cand && /\btyp\s+relay\b/i.test(cand));
}

/**
 * Strips TURN relay candidates from initial bundled SDP so direct LAN & overlay mesh
 * networks (Tailscale, ZeroTier, NetBird) always get first priority without touching TURN.
 */
function stripRelayCandidatesFromSdp(sdp: string): string {
  return sdp
    .split('\r\n')
    .filter((line) => !(line.startsWith('a=candidate:') && isRelayCandidateStr(line)))
    .join('\r\n');
}

/**
 * Detects overlay mesh IPs:
 *  - Tailscale & NetBird CGNAT range: 100.64.0.0/10 (100.64.x.x - 100.127.x.x)
 *  - Tailscale IPv6: fd7a:115c:a1e0::/48
 *  - ULA IPv6 mesh subnets: fc00::/7 (fc.. / fd..)
 */
function isMeshIp(ip?: string): boolean {
  if (!ip) return false;
  const clean = ip.trim().toLowerCase();
  if (clean.startsWith('fd7a:115c:a1e0:') || clean.startsWith('fc') || clean.startsWith('fd')) {
    return clean.includes(':');
  }
  const parts = clean.split('.');
  if (parts.length === 4) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isPrivateIpv4(ip?: string): boolean {
  if (!ip) return false;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function ipv4Slash24(ip?: string): string {
  if (!ip) return '';
  const parts = ip.trim().split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}` : '';
}

function waitForInitialDirectIce(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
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

  // Separate direct/mesh candidates from TURN relay candidates so mesh/direct wins first
  private bufferedDirectIce: RTCIceCandidateInit[] = [];
  private delayedRelayIce: RTCIceCandidateInit[] = [];
  private canTrickleDirectIce = false;
  private canTrickleRelayIce = false;
  private turnFallbackTimer: number | null = null;

  private ringTimer: number | null = null;
  private connectTimer: number | null = null;
  private turnCapApplied = false;
  private turnBytesReported = false;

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

  private isCrossRelayPeer(peer: ContactRecord): boolean {
    const mine = this.homeRelayUrl.replace(/\/+$/, '').toLowerCase();
    const theirs = (peer.homeRelayUrl || '').replace(/\/+$/, '').toLowerCase();
    return Boolean(theirs && mine && theirs !== mine);
  }

  private sendIceCandidate(peer: ContactRecord, callId: string, candidate: RTCIceCandidateInit): void {
    void this.syncEngine
      .sendCallSignal(peer, {
        kind: 'call_ice',
        callId,
        candidate,
        timestamp: Date.now(),
      })
      .catch(() => {});
  }

  private flushDirectIceAndScheduleTurn(peer: ContactRecord, callId: string): void {
    this.canTrickleDirectIce = true;
    const directBatch = this.bufferedDirectIce.splice(0);
    for (const candidate of directBatch) {
      this.sendIceCandidate(peer, callId, candidate);
    }

    // Hold TURN relay candidates briefly so LAN & Mesh (Tailscale/ZeroTier/NetBird) connect first with 0 TURN bytes
    this.clearTurnFallbackTimer();
    this.turnFallbackTimer = window.setTimeout(() => {
      if (!this.state || this.state.callId !== callId) return;
      if (this.state.phase === 'active') {
        this.delayedRelayIce = [];
        return;
      }
      this.canTrickleRelayIce = true;
      const relayBatch = this.delayedRelayIce.splice(0);
      if (relayBatch.length > 0 && this.state.phase === 'connecting') {
        this.emit({
          ...this.state,
          statusDetail: 'Direct path blocked — trying TURN relay...',
        });
      }
      for (const candidate of relayBatch) {
        this.sendIceCandidate(peer, callId, candidate);
      }
    }, TURN_FALLBACK_DELAY_MS);
  }

  private buildFailureHint(state: ActiveCallState): string {
    if (state.turnBlockedReason === 'monthly_cap_reached') {
      return 'This relay reached its monthly free TURN limit. Connect both devices to the same Wi-Fi or mesh network (Tailscale, ZeroTier, NetBird) for direct calls.';
    }
    if (state.turnBlockedReason === 'disabled_by_host' || !state.turnActive) {
      return state.isCrossRelay
        ? 'Direct call was blocked by a firewall and TURN is not enabled on your relay. Join a shared mesh network (Tailscale/ZeroTier/NetBird) or use a relay with TURN enabled.'
        : 'Direct call was blocked by a network firewall (TURN is disabled on this relay). Connect on the same Wi-Fi/mesh network, or enable TURN on a private relay.';
    }
    return 'Could not establish a media path. Check your internet connection and try again.';
  }

  private async inspectActiveTransport(pc: RTCPeerConnection, callId: string): Promise<void> {
    try {
      const stats = await pc.getStats();
      type StatsEntry = Record<string, unknown>;
      const entries = new Map<string, StatsEntry>();
      stats.forEach((value, key) => {
        entries.set(key, value as StatsEntry);
      });

      let activePair: StatsEntry | null = null;
      for (const report of entries.values()) {
        if (
          report.type === 'candidate-pair' &&
          (report.nominated === true || report.state === 'succeeded') &&
          Number(report.bytesSent || 0) + Number(report.bytesReceived || 0) >= 0
        ) {
          activePair = report;
          if (report.nominated === true) break;
        }
      }
      if (!activePair) return;

      const localCand = entries.get(String(activePair.localCandidateId || ''));
      const remoteCand = entries.get(String(activePair.remoteCandidateId || ''));
      const localType = String(localCand?.candidateType || '');
      const remoteType = String(remoteCand?.candidateType || '');
      const localIp = String(localCand?.address || localCand?.ip || '');
      const remoteIp = String(remoteCand?.address || remoteCand?.ip || '');

      let path: CallTransportPath = 'direct';
      if (localType === 'relay' || remoteType === 'relay') {
        path = 'turn';
      } else if (
        isMeshIp(localIp) ||
        isMeshIp(remoteIp) ||
        (localType === 'host' &&
          remoteType === 'host' &&
          isPrivateIpv4(localIp) &&
          isPrivateIpv4(remoteIp) &&
          ipv4Slash24(localIp) !== ipv4Slash24(remoteIp))
      ) {
        path = 'mesh';
      }

      if (!this.state || this.state.callId !== callId) return;

      const statusDetail =
        path === 'mesh'
          ? 'Direct Mesh (0 relay data)'
          : path === 'direct'
            ? 'Direct P2P (0 relay data)'
            : this.state.mode === 'video'
              ? 'TURN Relay · Data Saver'
              : 'TURN Relay';

      this.emit({
        ...this.state,
        transportPath: path,
        statusDetail,
      });

      // Automatically conserve TURN bandwidth on relayed video calls (~0.45 GB/hr instead of 1.3 GB/hr)
      if (path === 'turn' && !this.turnCapApplied && this.state.mode === 'video') {
        this.turnCapApplied = true;
        for (const sender of pc.getSenders()) {
          if (sender.track?.kind === 'video') {
            try {
              const params = sender.getParameters();
              if (!params.encodings || params.encodings.length === 0) {
                params.encodings = [{}];
              }
              params.encodings[0].maxBitrate = TURN_VIDEO_MAX_BITRATE_BPS;
              params.encodings[0].maxFramerate = 24;
              await sender.setParameters(params);
            } catch {
              // Ignore on browsers that restrict setParameters
            }
          }
        }
      }
    } catch {
      // Ignore stats errors
    }
  }

  private async captureAndReportTurnUsage(pc: RTCPeerConnection | null): Promise<void> {
    if (!pc || this.turnBytesReported) return;
    this.turnBytesReported = true;
    try {
      const stats = await pc.getStats();
      const entries = new Map<string, Record<string, unknown>>();
      stats.forEach((value, key) => entries.set(key, value as Record<string, unknown>));

      let relayedBytes = 0;
      for (const report of entries.values()) {
        if (report.type !== 'candidate-pair') continue;
        const localCand = entries.get(String(report.localCandidateId || ''));
        const remoteCand = entries.get(String(report.remoteCandidateId || ''));
        if (localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay') {
          relayedBytes += Number(report.bytesSent || 0) + Number(report.bytesReceived || 0);
        }
      }
      if (relayedBytes > 0) {
        void reportTurnUsageBytes(this.homeRelayUrl, this.localDevice, relayedBytes);
      }
    } catch {
      // Ignore teardown stats errors
    }
  }

  private markConnected(callId: string): void {
    if (!this.state || this.state.callId !== callId) return;
    this.clearRingTimer();
    this.clearConnectTimer();
    this.clearTurnFallbackTimer();
    this.delayedRelayIce = [];

    if (this.state.phase !== 'active' || this.state.error) {
      this.emit({
        ...this.state,
        phase: 'active',
        startedAt: this.state.startedAt ?? Date.now(),
        error: undefined,
      });
    }
    if (this.pc) {
      const pcRef = this.pc;
      void this.inspectActiveTransport(pcRef, callId);
      // Re-check once after 1.5s in case ICE upgraded from relay to direct/mesh
      window.setTimeout(() => {
        if (this.pc === pcRef && this.state?.callId === callId) {
          void this.inspectActiveTransport(pcRef, callId);
        }
      }, 1500);
    }
  }

  private startConnectWatchdog(callId: string): void {
    this.clearConnectTimer();
    this.connectTimer = window.setTimeout(() => {
      if (!this.state || this.state.callId !== callId || this.state.phase !== 'connecting') return;
      this.emit({
        ...this.state,
        error: this.buildFailureHint(this.state),
      });
    }, CONNECTING_WATCHDOG_MS);
  }

  private async createPeerConnection(
    peer: ContactRecord,
    callId: string
  ): Promise<{
    pc: RTCPeerConnection;
    turnActive: boolean;
    turnBlockedReason?: TurnCredentialsResponse['turnBlockedReason'];
  }> {
    const turn = await fetchTurnCredentials(this.homeRelayUrl, this.localDevice);

    const pc = new RTCPeerConnection({
      iceServers: turn.iceServers,
      iceTransportPolicy: 'all',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });

    this.remoteStream = new MediaStream();
    this.bufferedDirectIce = [];
    this.delayedRelayIce = [];
    this.canTrickleDirectIce = false;
    this.canTrickleRelayIce = false;
    this.turnCapApplied = false;
    this.turnBytesReported = false;

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const candidate = event.candidate.toJSON();
      const isRelay = isRelayCandidateStr(candidate.candidate);

      if (isRelay) {
        if (this.state?.phase === 'active') return;
        if (!this.canTrickleRelayIce) {
          this.delayedRelayIce.push(candidate);
          return;
        }
        this.sendIceCandidate(peer, callId, candidate);
        return;
      }

      // Direct LAN, STUN, or Mesh (Tailscale/ZeroTier/NetBird) candidate
      if (!this.canTrickleDirectIce) {
        this.bufferedDirectIce.push(candidate);
        return;
      }
      this.sendIceCandidate(peer, callId, candidate);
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
        // If we haven't flushed TURN candidates yet, flush immediately before failing!
        if (!this.canTrickleRelayIce && this.delayedRelayIce.length > 0) {
          this.clearTurnFallbackTimer();
          this.canTrickleRelayIce = true;
          const batch = this.delayedRelayIce.splice(0);
          for (const c of batch) this.sendIceCandidate(peer, callId, c);
          this.emit({
            ...this.state,
            statusDetail: 'Direct path blocked — trying TURN relay...',
          });
          return;
        }
        this.emit({ ...this.state, error: this.buildFailureHint(this.state) });
        return;
      }

      if (conn === 'closed') {
        this.finishCall('completed');
      }
    };

    pc.onconnectionstatechange = handleStateTransition;
    pc.oniceconnectionstatechange = handleStateTransition;

    this.pc = pc;
    return {
      pc,
      turnActive: turn.turnConfigured,
      turnBlockedReason: turn.turnBlockedReason,
    };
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
      transportPath: null,
      statusDetail: 'Checking direct & mesh network...',
      isCrossRelay: this.isCrossRelayPeer(peer),
      strictPqActive: false,
      muted: false,
      cameraOff: mode === 'audio',
      localStream,
      remoteStream: null,
    });

    try {
      const { pc, turnActive, turnBlockedReason } = await this.createPeerConnection(peer, callId);
      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }

      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: mode === 'video',
      });
      await pc.setLocalDescription(offer);

      await waitForInitialDirectIce(pc, ICE_BUNDLE_WAIT_MS);
      const rawOfferSdp = pc.localDescription?.sdp || offer.sdp || '';
      // Keep direct/mesh/STUN candidates in initial SDP; delay TURN relay candidates by 2.2s
      const bundledOfferSdp = stripRelayCandidatesFromSdp(rawOfferSdp);

      const currentState = this.state as ActiveCallState | null;
      if (!currentState || currentState.callId !== callId) {
        return;
      }
      this.emit({
        ...currentState,
        turnActive,
        turnBlockedReason,
        strictPqActive: false,
      });

      await this.syncEngine.sendCallSignal(peer, {
        kind: 'call_offer',
        callId,
        mode,
        sdp: bundledOfferSdp,
        mediaKeyB64,
        timestamp: Date.now(),
      });

      this.flushDirectIceAndScheduleTurn(peer, callId);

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
        transportPath: null,
        isCrossRelay: this.isCrossRelayPeer(sender),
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
      this.emit({
        ...this.state,
        phase: 'connecting',
        statusDetail: 'Trying direct & mesh network...',
        error: undefined,
      });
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

    this.emit({
      ...this.state,
      phase: 'connecting',
      statusDetail: 'Trying direct & mesh network...',
      localStream,
      error: undefined,
    });
    this.startConnectWatchdog(offer.callId);

    try {
      const { pc, turnActive, turnBlockedReason } = await this.createPeerConnection(
        offer.peer,
        offer.callId
      );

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

      await waitForInitialDirectIce(pc, ICE_BUNDLE_WAIT_MS);
      const rawAnswerSdp = pc.localDescription?.sdp || answer.sdp || '';
      const bundledAnswerSdp = stripRelayCandidatesFromSdp(rawAnswerSdp);

      if (!this.state || this.state.callId !== offer.callId) return;
      this.emit({
        ...this.state,
        turnActive,
        turnBlockedReason,
        strictPqActive: false,
      });

      await this.syncEngine.sendCallSignal(offer.peer, {
        kind: 'call_answer',
        callId: offer.callId,
        sdp: bundledAnswerSdp,
        timestamp: Date.now(),
      });

      this.flushDirectIceAndScheduleTurn(offer.peer, offer.callId);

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

  private clearTurnFallbackTimer(): void {
    if (this.turnFallbackTimer !== null) {
      window.clearTimeout(this.turnFallbackTimer);
      this.turnFallbackTimer = null;
    }
  }

  private cleanupMedia(): void {
    this.clearRingTimer();
    this.clearConnectTimer();
    this.clearTurnFallbackTimer();
    const pcToClose = this.pc;
    this.pc = null;

    if (pcToClose) {
      // Capture relayed TURN byte usage before closing PC
      void this.captureAndReportTurnUsage(pcToClose).finally(() => {
        try {
          pcToClose.close();
        } catch {
          // Ignore
        }
      });
    }

    if (this.state?.localStream) {
      for (const t of this.state.localStream.getTracks()) t.stop();
    }
    if (this.remoteStream) {
      for (const t of this.remoteStream.getTracks()) t.stop();
      this.remoteStream = null;
    }
    this.pendingOffer = null;
    this.queuedRemoteIce = [];
    this.bufferedDirectIce = [];
    this.delayedRelayIce = [];
    this.canTrickleDirectIce = false;
    this.canTrickleRelayIce = false;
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
