import type { ContactRecord, DecryptedEnvelopeContent, LocalDeviceSecrets } from '../types/protocol';
import { randomBytes, toBase64, toHex } from '../crypto/pqIdentity';
import {
  fetchTurnCredentials,
  FREE_STUN_ICE_SERVERS,
  reportTurnUsageBytes,
  type TurnCredentialsResponse,
} from './relayClient';
import type { FederatedSyncEngine } from './syncEngine';
import {
  collectCandidatePairSummary,
  type DetectedCallPath,
  type PeerCallReadiness,
} from './pathProbeEngine';

export type CallPhase = 'idle' | 'calling' | 'ringing' | 'connecting' | 'active';
export type CallTransportPath = 'mesh' | 'direct' | 'turn';

export type CallSignalMessage = Extract<
  DecryptedEnvelopeContent,
  {
    kind:
      | 'call_ring'
      | 'call_accept'
      | 'call_offer'
      | 'call_answer'
      | 'call_ice'
      | 'call_ice_batch'
      | 'call_end';
  }
>;

export interface IceCandidateCounts {
  hostIp: number;
  hostMdns: number;
  srflx: number;
  relay: number;
}

export const CALL_ENGINE_BUILD = 'v2.5-pairdiag';

export interface CallDiagnostics {
  build: string;
  protocolMode: '2-phase' | 'compat-v1';
  local: IceCandidateCounts;
  remote: IceCandidateCounts;
  localInterfaces: string;
  remoteInterfaces: string;
  phaseStep: string;
  signalingState: string;
  iceState: string;
  connState: string;
  gatheringState: string;
  answerReceived: boolean;
  restarted: boolean;
  iceAddErrors: number;
  probeSummary?: string;
  pairSummary?: string;
  trace: string[];
}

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
  diagnostics?: CallDiagnostics;
  error?: string;
}

interface PendingIncomingRing {
  callId: string;
  peer: ContactRecord;
  mode: 'audio' | 'video';
  mediaKeyB64: string;
  preferredPath: DetectedCallPath | null;
  callerMailboxId: string;
}

interface PendingLegacyOffer {
  callId: string;
  peer: ContactRecord;
  mode: 'audio' | 'video';
  sdp: string;
  mediaKeyB64: string;
  callerMailboxId: string;
}

const ICE_FULL_GATHER_WAIT_MS = 1_800; // Gather ALL LAN, Mesh (Tailscale/ZeroTier/NetBird), IPv6, and STUN candidates before sending SDP
const ICE_POST_PAIR_GRACE_MS = 350; // Allow secondary interfaces (e.g. Tailscale tun0 + IPv6) to finish after first host+srflx
const ICE_BATCH_FLUSH_MS = 250; // Coalesce late trickle candidates into a single encrypted envelope
const TURN_FALLBACK_DELAY_MS = 2_200; // Give direct LAN & Mesh first priority before releasing TURN relay candidates
const ICE_RESTART_DELAY_MS = 9_000; // Auto-attempt one ICE restart if direct ICE stalls in connecting
const CALLEE_FAIL_GRACE_MS = 5_000; // Give Caller's automatic ICE restart time to arrive before Callee shows an error
const CONNECTING_WATCHDOG_MS = 22_000;
const TURN_VIDEO_MAX_BITRATE_BPS = 600_000; // 600 kbps Data Saver on TURN (~0.45 GB/hr total both ways)

function emptyCounts(): IceCandidateCounts {
  return { hostIp: 0, hostMdns: 0, srflx: 0, relay: 0 };
}

function isRelayCandidateStr(cand?: string): boolean {
  return Boolean(cand && /\btyp\s+relay\b/i.test(cand));
}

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
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function ipv4Slash24(ip?: string): string {
  if (!ip) return '';
  const parts = ip.trim().split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}` : '';
}

function normalizeCandidateCore(cand?: string): string {
  const clean = (cand || '').replace(/^a=/, '').trim();
  if (!clean.startsWith('candidate:')) return clean;
  const parts = clean.split(/\s+/);
  return parts.length >= 8 ? parts.slice(0, 8).join(' ').toLowerCase() : clean.toLowerCase();
}

function candidateDedupKey(cand: RTCIceCandidateInit): string {
  const mid = cand.sdpMid ?? (typeof cand.sdpMLineIndex === 'number' ? String(cand.sdpMLineIndex) : '');
  return `${mid}|${normalizeCandidateCore(cand.candidate)}`;
}

function recordCandidateStats(
  counts: IceCandidateCounts,
  labels: Set<string>,
  candStr?: string
): void {
  if (!candStr) return;
  const clean = normalizeCandidateCore(candStr);
  if (!clean.startsWith('candidate:')) return;
  const parts = clean.split(/\s+/);
  const address = (parts[4] || '').toLowerCase();
  const typIdx = parts.indexOf('typ');
  const typ = typIdx !== -1 ? (parts[typIdx + 1] || '').toLowerCase() : '';

  if (typ === 'relay') {
    counts.relay += 1;
    labels.add('TURN');
  } else if (typ === 'srflx' || typ === 'prflx') {
    counts.srflx += 1;
    labels.add('STUN');
  } else if (typ === 'host') {
    if (address.endsWith('.local')) {
      counts.hostMdns += 1;
      labels.add('.local mDNS');
    } else {
      counts.hostIp += 1;
      if (isMeshIp(address)) {
        const prefix = address.includes(':')
          ? address.split(':').slice(0, 3).join(':') + '::'
          : `${ipv4Slash24(address)}.*`;
        labels.add(`Mesh ${prefix}`);
      } else if (isPrivateIpv4(address)) {
        labels.add(`LAN ${ipv4Slash24(address)}.*`);
      } else if (address.includes(':')) {
        labels.add('IPv6 host');
      } else {
        labels.add('Host IP');
      }
    }
  }
}

function extractSdpCandidatesWithMid(sdp: string): Array<{ sdpMid: string; line: string }> {
  const results: Array<{ sdpMid: string; line: string }> = [];
  let currentMid = '';
  for (const raw of sdp.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('a=mid:')) {
      currentMid = line.slice('a=mid:'.length).trim();
    } else if (line.startsWith('a=candidate:')) {
      results.push({ sdpMid: currentMid, line: line.replace(/^a=/, '') });
    }
  }
  return results;
}

/**
 * Unconditionally strips `a=end-of-candidates` so browsers never prematurely abort ICE
 * if late trickle or TURN candidates arrive. Strips `typ relay` unless TURN is preferred.
 */
function prepareInitialSdp(sdp: string, stripRelays: boolean): string {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);
  const filtered = lines.filter((line) => {
    const trimmed = line.trim();
    if (trimmed === 'a=end-of-candidates') {
      return false;
    }
    if (stripRelays && trimmed.startsWith('a=candidate:') && isRelayCandidateStr(trimmed)) {
      return false;
    }
    return true;
  });
  return filtered.join(eol);
}

/**
 * Waits for complete (or rich multi-interface) ICE gathering before sending SDP.
 * Unlike early 120ms cutoffs, this ensures Wi-Fi LAN, Tailscale/ZeroTier Mesh, IPv6,
 * and STUN srflx candidates are ALL already embedded inside the single Offer/Answer SDP.
 */
function waitForFullIce(
  pc: RTCPeerConnection,
  timeoutMs: number,
  preferredPath?: DetectedCallPath | null
): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let sawHost = false;
    let sawSrflx = false;
    let sawRelay = false;
    let graceTimer: number | null = null;

    const done = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      pc.removeEventListener('icecandidate', onCand);
      window.clearTimeout(maxTimer);
      if (graceTimer !== null) window.clearTimeout(graceTimer);
      resolve();
    };
    const scheduleGrace = (ms: number) => {
      if (graceTimer !== null) return;
      graceTimer = window.setTimeout(done, ms);
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const onCand = (ev: RTCPeerConnectionIceEvent) => {
      const c = ev.candidate?.candidate || '';
      if (!c) {
        done();
        return;
      }
      if (/\btyp\s+host\b/i.test(c)) sawHost = true;
      if (/\btyp\s+srflx\b/i.test(c)) sawSrflx = true;
      if (/\btyp\s+relay\b/i.test(c)) sawRelay = true;

      if (preferredPath === 'turn' && sawRelay) {
        scheduleGrace(200);
      } else if (sawHost && sawSrflx) {
        scheduleGrace(ICE_POST_PAIR_GRACE_MS);
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCand);
    const maxTimer = window.setTimeout(done, timeoutMs);
  });
}

export class FederatedCallEngine {
  private homeRelayUrl: string;
  private localDevice: LocalDeviceSecrets;
  private syncEngine: FederatedSyncEngine;
  private localTurnEnabled: boolean;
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
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;

  private pendingRing: PendingIncomingRing | null = null;
  private pendingLegacyOffer: PendingLegacyOffer | null = null;
  private activeMediaKeyB64 = '';
  private targetMailboxId: string | undefined = undefined;

  private queuedRemoteIce: RTCIceCandidateInit[] = [];
  private earlyRemoteIceByCallId = new Map<string, RTCIceCandidateInit[]>();

  // Serialized inbound signal processing so call_accept, call_offer, call_answer, call_ice_batch never race
  private signalQueue: Promise<void> = Promise.resolve();

  // Separate direct/mesh candidates from TURN relay candidates & coalesce late trickle into batched envelopes
  private bufferedDirectIce: RTCIceCandidateInit[] = [];
  private delayedRelayIce: RTCIceCandidateInit[] = [];
  private pendingBatchOut: RTCIceCandidateInit[] = [];
  private batchFlushTimer: number | null = null;
  private sentCandidateKeys = new Set<string>();
  private canTrickleDirectIce = false;
  private canTrickleRelayIce = false;

  private turnFallbackTimer: number | null = null;
  private iceRestartTimer: number | null = null;
  private calleeFailGraceTimer: number | null = null;
  private iceRestartAttempted = false;
  private ringTimer: number | null = null;
  private connectTimer: number | null = null;
  private turnCapApplied = false;
  private turnBytesReported = false;

  private activePreferredPath: DetectedCallPath | null = null;
  private activeProbeSummary: string | undefined = undefined;
  private peerUsesLegacyCompat = false;

  // Live diagnostics & event trace
  private callStartedAt = 0;
  private traceLog: string[] = [];
  private phaseStep = 'idle';
  private localCounts: IceCandidateCounts = emptyCounts();
  private remoteCounts: IceCandidateCounts = emptyCounts();
  private countedLocalKeys = new Set<string>();
  private countedRemoteKeys = new Set<string>();
  private localLabels = new Set<string>();
  private remoteLabels = new Set<string>();
  private answerReceived = false;
  private iceAddErrors = 0;
  private lastPairSummary: string | undefined = undefined;

  constructor(params: {
    homeRelayUrl: string;
    localDevice: LocalDeviceSecrets;
    syncEngine: FederatedSyncEngine;
    strictPqEnabled: boolean;
    localTurnEnabled?: boolean;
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
    this.localTurnEnabled = Boolean(params.localTurnEnabled);
    this.onStateChange = params.onStateChange;
    this.onCallFinished = params.onCallFinished;
  }

  public setStrictPqEnabled(_enabled: boolean): void {
    // WebRTC media uses mandatory DTLS-SRTP authenticated by PQ-encrypted SDP fingerprints.
  }

  public setLocalTurnEnabled(enabled: boolean): void {
    this.localTurnEnabled = enabled;
  }

  private logTrace(event: string): void {
    const base = this.callStartedAt || Date.now();
    const sec = ((Date.now() - base) / 1000).toFixed(1);
    this.traceLog.push(`${sec}s ${event}`);
    if (this.traceLog.length > 24) {
      this.traceLog = this.traceLog.slice(-24);
    }
  }

  private buildDiagnostics(): CallDiagnostics {
    return {
      build: CALL_ENGINE_BUILD,
      protocolMode: this.peerUsesLegacyCompat ? 'compat-v1' : '2-phase',
      local: { ...this.localCounts },
      remote: { ...this.remoteCounts },
      localInterfaces: Array.from(this.localLabels).join(', ') || 'none',
      remoteInterfaces: Array.from(this.remoteLabels).join(', ') || 'none',
      phaseStep: this.phaseStep,
      signalingState: this.pc?.signalingState ?? 'none',
      iceState: this.pc?.iceConnectionState ?? 'none',
      connState: this.pc?.connectionState ?? 'none',
      gatheringState: this.pc?.iceGatheringState ?? 'none',
      answerReceived: this.answerReceived,
      restarted: this.iceRestartAttempted,
      iceAddErrors: this.iceAddErrors,
      probeSummary: this.activeProbeSummary,
      pairSummary: this.lastPairSummary,
      trace: [...this.traceLog],
    };
  }

  private emitFailureWithStats(callId: string, step: string): void {
    const pcRef = this.pc;
    if (!this.state || this.state.callId !== callId) return;
    this.phaseStep = step;
    if (!pcRef) {
      this.emit({ ...this.state, error: this.buildFailureHint(this.state) });
      return;
    }
    void collectCandidatePairSummary(pcRef).then((summary) => {
      if (!this.state || this.state.callId !== callId || this.state.phase === 'active') return;
      this.lastPairSummary = summary;
      this.emit({ ...this.state, error: this.buildFailureHint(this.state) });
    });
  }

  private emit(next: ActiveCallState | null): void {
    if (next) {
      this.state = {
        ...next,
        diagnostics: this.buildDiagnostics(),
      };
      this.onStateChange({ ...this.state });
    } else {
      this.state = null;
      this.onStateChange(null);
    }
  }

  private isCrossRelayPeer(peer: ContactRecord): boolean {
    const mine = this.homeRelayUrl.replace(/\/+$/, '').toLowerCase();
    const theirs = (peer.homeRelayUrl || '').replace(/\/+$/, '').toLowerCase();
    return Boolean(theirs && mine && theirs !== mine);
  }

  private connectingLabelForPath(path: DetectedCallPath | null): string {
    if (path === 'mesh') return 'Connecting over Mesh...';
    if (path === 'lan') return 'Connecting over Wi-Fi/LAN...';
    if (path === 'stun') return 'Connecting Direct P2P...';
    if (path === 'turn') return 'Connecting via TURN relay...';
    return 'Connecting direct path...';
  }

  private formatProbeSummary(readiness?: PeerCallReadiness | null): string | undefined {
    if (!readiness || readiness.status !== 'ready' || !readiness.bestPath) return undefined;
    if (readiness.winningPair) {
      return `${readiness.bestPath.toUpperCase()} (${readiness.winningPair})`;
    }
    return readiness.bestPath.toUpperCase();
  }

  private queueIceForBatchSend(
    peer: ContactRecord,
    callId: string,
    candidate: RTCIceCandidateInit
  ): void {
    const key = candidateDedupKey(candidate);
    if (key) {
      if (this.sentCandidateKeys.has(key)) return;
      this.sentCandidateKeys.add(key);
    }
    this.pendingBatchOut.push(candidate);
    if (this.batchFlushTimer === null) {
      this.batchFlushTimer = window.setTimeout(() => {
        this.batchFlushTimer = null;
        this.flushPendingBatchNow(peer, callId);
      }, ICE_BATCH_FLUSH_MS);
    }
  }

  private flushPendingBatchNow(peer: ContactRecord, callId: string): void {
    if (this.batchFlushTimer !== null) {
      window.clearTimeout(this.batchFlushTimer);
      this.batchFlushTimer = null;
    }
    if (!this.state || this.state.callId !== callId) {
      this.pendingBatchOut = [];
      return;
    }
    const batch = this.pendingBatchOut.splice(0);
    if (batch.length === 0) return;

    const targetMailboxId = this.targetMailboxId;
    if (this.peerUsesLegacyCompat) {
      // Legacy peers only understand individual call_ice messages
      for (const candidate of batch) {
        void this.syncEngine
          .sendCallSignal(
            peer,
            {
              kind: 'call_ice',
              callId,
              candidate,
              timestamp: Date.now(),
            },
            { targetMailboxId }
          )
          .catch(() => {});
      }
      return;
    }

    void this.syncEngine
      .sendCallSignal(
        peer,
        {
          kind: 'call_ice_batch',
          callId,
          candidates: batch,
          timestamp: Date.now(),
        },
        { targetMailboxId }
      )
      .catch(() => {});
  }

  private recordLocalCandidateOnce(sdpMid: string, line?: string): void {
    if (!line) return;
    const key = `${sdpMid}|${normalizeCandidateCore(line)}`;
    if (this.countedLocalKeys.has(key)) return;
    this.countedLocalKeys.add(key);
    recordCandidateStats(this.localCounts, this.localLabels, line);
  }

  private recordRemoteCandidateOnce(sdpMid: string, line?: string): void {
    if (!line) return;
    const key = `${sdpMid}|${normalizeCandidateCore(line)}`;
    if (this.countedRemoteKeys.has(key)) return;
    this.countedRemoteKeys.add(key);
    recordCandidateStats(this.remoteCounts, this.remoteLabels, line);
  }

  private recordBundledSdpCandidates(sdp: string): void {
    for (const item of extractSdpCandidatesWithMid(sdp)) {
      const key = `${item.sdpMid}|${normalizeCandidateCore(item.line)}`;
      this.sentCandidateKeys.add(key);
      this.recordLocalCandidateOnce(item.sdpMid, item.line);
    }
  }

  private recordRemoteSdpCandidates(sdp: string): void {
    for (const item of extractSdpCandidatesWithMid(sdp)) {
      this.recordRemoteCandidateOnce(item.sdpMid, item.line);
    }
  }

  private flushDirectIceAndScheduleTurn(peer: ContactRecord, callId: string): void {
    this.canTrickleDirectIce = true;
    const directBatch = this.bufferedDirectIce.splice(0);
    for (const candidate of directBatch) {
      this.queueIceForBatchSend(peer, callId, candidate);
    }
    this.flushPendingBatchNow(peer, callId);

    if (this.activePreferredPath === 'turn') {
      this.canTrickleRelayIce = true;
      const relayBatch = this.delayedRelayIce.splice(0);
      for (const candidate of relayBatch) {
        this.queueIceForBatchSend(peer, callId, candidate);
      }
      this.flushPendingBatchNow(peer, callId);
      return;
    }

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
        this.queueIceForBatchSend(peer, callId, candidate);
      }
      this.flushPendingBatchNow(peer, callId);
    }, TURN_FALLBACK_DELAY_MS);
  }

  private buildFailureHint(state: ActiveCallState): string {
    const diag = this.buildDiagnostics();

    if (state.direction === 'incoming' && !this.pc) {
      return 'Could not complete call handshake with the caller. Tap Retry or try calling back.';
    }

    if (state.direction === 'outgoing' && !diag.answerReceived) {
      return 'Call answer did not arrive from the other device. Ask them to check their connection and try again.';
    }

    if (state.turnBlockedReason === 'monthly_cap_reached') {
      return 'This relay reached its monthly free TURN limit. Connect both devices to the same Wi-Fi (standalone app) or a mesh network (Tailscale, ZeroTier, NetBird) for direct calls.';
    }

    if (state.turnBlockedReason === 'disabled_by_host' || !state.turnActive) {
      const mdnsMasked =
        (diag.local.hostIp === 0 && diag.local.hostMdns > 0) ||
        (diag.remote.hostIp === 0 && diag.remote.hostMdns > 0);
      if (mdnsMasked) {
        return 'Your browser hid the local Wi-Fi IP (.local mDNS) and this router blocked direct loopback, while TURN is disabled on this relay. Open MeshVault directly in its own browser tab/PWA on both devices (not an embedded preview), use a mesh VPN (Tailscale/ZeroTier), or enable TURN on your relay.';
      }
      if (diag.local.hostIp > 0 && diag.remote.hostIp > 0) {
        return 'Direct Wi-Fi/LAN packets were blocked between these devices (often caused by Wi-Fi AP/client isolation or firewall) and TURN is disabled on this relay. Tap Details to inspect detected interfaces, or enable TURN on your relay.';
      }
      if (diag.local.hostIp + diag.local.hostMdns + diag.local.srflx === 0) {
        return 'This browser/network could not gather any WebRTC network candidates (UDP/STUN may be blocked) and TURN is disabled on this relay.';
      }
      return state.isCrossRelay
        ? 'Direct call was blocked by NAT/firewall and TURN is not enabled on your relay. Join a shared mesh network (Tailscale/ZeroTier/NetBird) or use a relay with TURN enabled.'
        : 'Direct call was blocked by NAT/firewall (TURN is disabled on this relay). Connect on a Wi-Fi without AP isolation, join a mesh network, or enable TURN on your relay.';
    }

    return 'Could not establish a media path. Check your internet connection and tap Retry.';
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
              // Ignore browser restrictions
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
    this.clearIceRestartTimer();
    this.clearCalleeFailGraceTimer();
    this.delayedRelayIce = [];
    this.phaseStep = 'active';
    this.logTrace('active');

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
      window.setTimeout(() => {
        if (this.pc === pcRef && this.state?.callId === callId) {
          void this.inspectActiveTransport(pcRef, callId);
        }
      }, 1500);
    }
  }

  private startConnectWatchdog(callId: string): void {
    this.clearConnectTimer();
    this.clearIceRestartTimer();

    // Caller automatically tries one ICE restart if ICE stalls in connecting
    if (this.state?.direction === 'outgoing' && !this.iceRestartAttempted) {
      this.iceRestartTimer = window.setTimeout(() => {
        if (
          this.state &&
          this.state.callId === callId &&
          this.state.phase === 'connecting' &&
          this.pc &&
          !this.iceRestartAttempted
        ) {
          void this.retryIceConnection();
        }
      }, ICE_RESTART_DELAY_MS);
    }

    this.connectTimer = window.setTimeout(() => {
      if (!this.state || this.state.callId !== callId || this.state.phase !== 'connecting') return;
      this.emitFailureWithStats(callId, 'timeout');
    }, CONNECTING_WATCHDOG_MS);
  }

  public async retryIceConnection(): Promise<void> {
    if (!this.state || this.state.phase === 'active') return;
    if (!this.pc) {
      // If Callee timed out waiting for offer, re-send call_accept
      if (this.state.direction === 'incoming') {
        const { callId, peer } = this.state;
        this.phaseStep = 'accept_retried';
        this.emit({
          ...this.state,
          statusDetail: 'Retrying handshake...',
          error: undefined,
        });
        await this.syncEngine
          .sendCallSignal(
            peer,
            { kind: 'call_accept', callId, timestamp: Date.now() },
            { targetMailboxId: this.targetMailboxId }
          )
          .catch(() => {});
        this.startConnectWatchdog(callId);
      }
      return;
    }

    if (this.pc.signalingState !== 'stable') return;

    const { callId, peer, mode } = this.state;
    this.iceRestartAttempted = true;
    this.phaseStep = 'ice_restart';
    this.sentCandidateKeys.clear();
    this.bufferedDirectIce = [];
    this.delayedRelayIce = [];
    this.pendingBatchOut = [];
    this.canTrickleDirectIce = false;
    this.canTrickleRelayIce = true;

    this.emit({
      ...this.state,
      phase: 'connecting',
      statusDetail: 'Retrying network path...',
      error: undefined,
    });

    try {
      const offer = await this.pc.createOffer({ iceRestart: true });
      await this.pc.setLocalDescription(offer);
      await waitForFullIce(this.pc, ICE_FULL_GATHER_WAIT_MS, this.activePreferredPath);
      const rawSdp = this.pc.localDescription?.sdp || offer.sdp || '';
      const preparedSdp = prepareInitialSdp(rawSdp, false);
      this.recordBundledSdpCandidates(preparedSdp);

      await this.syncEngine.sendCallSignal(
        peer,
        {
          kind: 'call_offer',
          callId,
          mode,
          sdp: preparedSdp,
          mediaKeyB64: this.activeMediaKeyB64 || toBase64(randomBytes(32)),
          isIceRestart: true,
          timestamp: Date.now(),
        },
        { targetMailboxId: this.targetMailboxId }
      );

      this.canTrickleDirectIce = true;
      for (const c of this.bufferedDirectIce.splice(0)) {
        this.queueIceForBatchSend(peer, callId, c);
      }
      for (const c of this.delayedRelayIce.splice(0)) {
        this.queueIceForBatchSend(peer, callId, c);
      }
      this.flushPendingBatchNow(peer, callId);
      this.startConnectWatchdog(callId);
    } catch {
      if (this.state && this.state.callId === callId) {
        this.emit({ ...this.state, error: this.buildFailureHint(this.state) });
      }
    }
  }

  private async resolveIceServers(): Promise<{
    iceServers: RTCIceServer[];
    turnActive: boolean;
    turnBlockedReason?: TurnCredentialsResponse['turnBlockedReason'];
  }> {
    // Fast path: when relay TURN is off and preferred path is direct, skip extra HTTP round-trip
    // and use the exact same fast STUN config that PeerPathProbeEngine already verified!
    if (!this.localTurnEnabled && this.activePreferredPath !== 'turn') {
      return {
        iceServers: FREE_STUN_ICE_SERVERS,
        turnActive: false,
        turnBlockedReason: 'disabled_by_host',
      };
    }
    const turn = await fetchTurnCredentials(this.homeRelayUrl, this.localDevice);
    return {
      iceServers: turn.iceServers.length > 0 ? turn.iceServers : FREE_STUN_ICE_SERVERS,
      turnActive: turn.turnConfigured,
      turnBlockedReason: turn.turnBlockedReason,
    };
  }

  private async createPeerConnection(
    peer: ContactRecord,
    callId: string
  ): Promise<{
    pc: RTCPeerConnection;
    turnActive: boolean;
    turnBlockedReason?: TurnCredentialsResponse['turnBlockedReason'];
  }> {
    const { iceServers, turnActive, turnBlockedReason } = await this.resolveIceServers();

    const pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: 'all',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
      iceCandidatePoolSize: 0,
    });

    this.remoteStream = new MediaStream();
    this.bufferedDirectIce = [];
    this.delayedRelayIce = [];
    this.pendingBatchOut = [];
    this.sentCandidateKeys.clear();
    this.countedLocalKeys.clear();
    this.countedRemoteKeys.clear();
    this.localCounts = emptyCounts();
    this.remoteCounts = emptyCounts();
    this.localLabels.clear();
    this.remoteLabels.clear();
    this.iceAddErrors = 0;
    this.canTrickleDirectIce = false;
    this.canTrickleRelayIce = this.activePreferredPath === 'turn';
    this.turnCapApplied = false;
    this.turnBytesReported = false;
    this.iceRestartAttempted = false;

    pc.onicecandidate = (event) => {
      if (!event.candidate || !event.candidate.candidate) return;
      const candidate = event.candidate.toJSON();
      const mid = candidate.sdpMid ?? (typeof candidate.sdpMLineIndex === 'number' ? String(candidate.sdpMLineIndex) : '');
      this.recordLocalCandidateOnce(mid, candidate.candidate);
      const isRelay = isRelayCandidateStr(candidate.candidate);

      if (isRelay) {
        if (this.state?.phase === 'active') return;
        if (!this.canTrickleRelayIce) {
          this.delayedRelayIce.push(candidate);
          return;
        }
        this.queueIceForBatchSend(peer, callId, candidate);
        return;
      }

      if (!this.canTrickleDirectIce) {
        this.bufferedDirectIce.push(candidate);
        return;
      }
      this.queueIceForBatchSend(peer, callId, candidate);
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
      this.logTrace(`ice:${ice}/conn:${conn}`);

      if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
        this.markConnected(callId);
        return;
      }

      if (conn === 'failed' || ice === 'failed') {
        if (!this.canTrickleRelayIce && this.delayedRelayIce.length > 0) {
          this.clearTurnFallbackTimer();
          this.canTrickleRelayIce = true;
          const batch = this.delayedRelayIce.splice(0);
          for (const c of batch) this.queueIceForBatchSend(peer, callId, c);
          this.flushPendingBatchNow(peer, callId);
          this.emit({
            ...this.state,
            statusDetail: 'Direct path blocked — trying TURN relay...',
          });
          return;
        }
        if (
          this.state.direction === 'outgoing' &&
          !this.iceRestartAttempted &&
          pc.signalingState === 'stable'
        ) {
          void this.retryIceConnection();
          return;
        }
        // On Callee, wait briefly for Caller's automatic ICE restart before flashing failure
        if (this.state.direction === 'incoming' && !this.iceRestartAttempted) {
          this.clearCalleeFailGraceTimer();
          this.emit({
            ...this.state,
            statusDetail: 'Retrying network path...',
          });
          this.calleeFailGraceTimer = window.setTimeout(() => {
            if (
              this.state &&
              this.state.callId === callId &&
              this.state.phase === 'connecting' &&
              (pc.iceConnectionState === 'failed' || pc.connectionState === 'failed')
            ) {
              this.emitFailureWithStats(callId, 'ice_failed');
            }
          }, CALLEE_FAIL_GRACE_MS);
          return;
        }
        this.emitFailureWithStats(callId, 'ice_failed');
        return;
      }

      if (conn === 'closed') {
        this.finishCall('completed');
        return;
      }

      if (this.state.phase === 'connecting') {
        this.emit({ ...this.state });
      }
    };

    pc.onconnectionstatechange = handleStateTransition;
    pc.oniceconnectionstatechange = handleStateTransition;
    pc.onicegatheringstatechange = () => {
      if (this.state && this.state.callId === callId && this.state.phase === 'connecting') {
        this.emit({ ...this.state });
      }
    };

    this.pc = pc;
    return { pc, turnActive, turnBlockedReason };
  }

  private async addRemoteCandidates(pc: RTCPeerConnection, list: RTCIceCandidateInit[]): Promise<void> {
    for (const cand of list) {
      if (!cand?.candidate) continue;
      const mid = cand.sdpMid ?? (typeof cand.sdpMLineIndex === 'number' ? String(cand.sdpMLineIndex) : '');
      this.recordRemoteCandidateOnce(mid, cand.candidate);
      try {
        await pc.addIceCandidate(cand);
      } catch {
        this.iceAddErrors += 1;
      }
    }
  }

  /**
   * Phase 1 (Caller): Acquire mic/camera and send a lightweight `call_ring` signal.
   * WebRTC PeerConnection & ICE gathering begin ONLY once Callee accepts (Phase 2),
   * eliminating stale ringing sockets, ringing ICE floods, and permission-delay timeouts!
   */
  public async startCall(
    peer: ContactRecord,
    mode: 'audio' | 'video',
    readiness?: PeerCallReadiness | null
  ): Promise<void> {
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

    this.localStream = localStream;
    this.activeMediaKeyB64 = mediaKeyB64;
    this.targetMailboxId = undefined;
    this.queuedRemoteIce = [];
    this.answerReceived = false;
    this.callStartedAt = Date.now();
    this.traceLog = [];
    this.activePreferredPath =
      readiness?.bestPath ?? (this.localTurnEnabled ? 'turn' : null);
    this.activeProbeSummary = this.formatProbeSummary(readiness);
    // Use 2-phase call_ring when the peer advertised callProto=2 in path probe;
    // otherwise use legacy-compatible full-ICE call_offer so older/cached clients still ring & connect!
    const useTwoPhase = readiness?.peerSupportsTwoPhase === true;
    this.peerUsesLegacyCompat = !useTwoPhase;
    this.phaseStep = useTwoPhase ? 'ring_sent' : 'compat_offer_creating';
    this.logTrace(`start(${useTwoPhase ? '2-phase' : 'compat-v1'},path=${this.activePreferredPath || 'none'})`);

    this.emit({
      callId,
      peer,
      mode,
      direction: 'outgoing',
      phase: 'calling',
      turnActive: false,
      transportPath: null,
      statusDetail: 'Ringing...',
      isCrossRelay: this.isCrossRelayPeer(peer),
      strictPqActive: false,
      muted: false,
      cameraOff: mode === 'audio',
      localStream,
      remoteStream: null,
    });

    try {
      if (useTwoPhase) {
        await this.syncEngine.sendCallSignal(peer, {
          kind: 'call_ring',
          callId,
          mode,
          mediaKeyB64,
          preferredPath: this.activePreferredPath,
          timestamp: Date.now(),
        });
        this.logTrace('ring_sent');
      } else {
        // Legacy-compatible path: send full-ICE call_offer directly so older clients ring immediately
        const { pc, turnActive, turnBlockedReason } = await this.createPeerConnection(peer, callId);
        for (const track of localStream.getTracks()) {
          pc.addTrack(track, localStream);
        }
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForFullIce(pc, ICE_FULL_GATHER_WAIT_MS, this.activePreferredPath);
        const currentState = this.state as ActiveCallState | null;
        if (!currentState || currentState.callId !== callId || this.pc !== pc) return;

        const rawOfferSdp = pc.localDescription?.sdp || offer.sdp || '';
        const stripRelays = this.activePreferredPath !== 'turn';
        const bundledOfferSdp = prepareInitialSdp(rawOfferSdp, stripRelays);
        this.recordBundledSdpCandidates(bundledOfferSdp);
        this.phaseStep = 'offer_sent';
        this.logTrace(`compat_offer_sent(${Array.from(this.localLabels).join('+') || 'none'})`);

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
      }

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

  /**
   * Phase 2 (Caller): Triggered the instant Callee's `call_accept` arrives.
   * Both sides are awake with mic/camera ready — creates fresh PeerConnection, gathers FULL ICE
   * across all interfaces (LAN, Mesh, IPv6, STUN), and sends ONE complete Offer SDP!
   */
  private async initiateWebRtcOfferAfterAccept(
    peer: ContactRecord,
    callId: string,
    mode: 'audio' | 'video',
    targetMailboxId: string
  ): Promise<void> {
    if (!this.state || this.state.callId !== callId || !this.localStream) return;
    this.clearRingTimer();
    this.targetMailboxId = targetMailboxId;
    this.phaseStep = 'creating_offer';
    this.logTrace('accept_rx');

    this.emit({
      ...this.state,
      phase: 'connecting',
      statusDetail: this.connectingLabelForPath(this.activePreferredPath),
      error: undefined,
    });
    this.startConnectWatchdog(callId);

    try {
      const { pc, turnActive, turnBlockedReason } = await this.createPeerConnection(peer, callId);

      // Standard Unified Plan: add local media tracks cleanly (minimal RFC-compliant media SDP)
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      await waitForFullIce(pc, ICE_FULL_GATHER_WAIT_MS, this.activePreferredPath);
      if (!this.state || this.state.callId !== callId || this.pc !== pc) return;

      const rawOfferSdp = pc.localDescription?.sdp || offer.sdp || '';
      const stripRelays = this.activePreferredPath !== 'turn';
      const bundledOfferSdp = prepareInitialSdp(rawOfferSdp, stripRelays);
      this.recordBundledSdpCandidates(bundledOfferSdp);
      this.phaseStep = 'offer_sent';
      this.logTrace(`offer_sent(${Array.from(this.localLabels).join('+') || 'none'})`);

      this.emit({
        ...this.state,
        turnActive,
        turnBlockedReason,
        strictPqActive: false,
      });

      await this.syncEngine.sendCallSignal(
        peer,
        {
          kind: 'call_offer',
          callId,
          mode,
          sdp: bundledOfferSdp,
          mediaKeyB64: this.activeMediaKeyB64,
          timestamp: Date.now(),
        },
        { targetMailboxId: this.targetMailboxId }
      );

      this.flushDirectIceAndScheduleTurn(peer, callId);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Could not negotiate call.';
      this.logTrace(`offer_err:${reason}`);
      if (this.state && this.state.callId === callId) {
        this.emit({ ...this.state, error: reason });
      }
    }
  }

  /**
   * Phase 2 (Callee): Triggered when Caller's full-ICE `call_offer` arrives right after Callee tapped Accept.
   */
  private async handleTwoPhaseOfferOnCallee(
    sender: ContactRecord,
    callId: string,
    offerSdp: string,
    callerMailboxId: string
  ): Promise<void> {
    if (!this.state || this.state.callId !== callId || !this.localStream) return;
    this.targetMailboxId = callerMailboxId;
    this.phaseStep = 'creating_answer';
    this.logTrace('offer_rx');

    try {
      const { pc, turnActive, turnBlockedReason } = await this.createPeerConnection(sender, callId);

      this.recordRemoteSdpCandidates(offerSdp);
      this.logTrace(`offer_cands(${Array.from(this.remoteLabels).join('+') || 'none'})`);
      await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });

      // Standard Unified Plan: pc.addTrack after setRemoteDescription attaches cleanly to matching
      // recvonly transceivers with proper msid stream binding across Chrome, Safari, iOS, and Firefox.
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }

      const early = this.earlyRemoteIceByCallId.get(callId) ?? [];
      this.earlyRemoteIceByCallId.delete(callId);
      const allQueued = [...this.queuedRemoteIce.splice(0), ...early];
      await this.addRemoteCandidates(pc, allQueued);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      await waitForFullIce(pc, ICE_FULL_GATHER_WAIT_MS, this.activePreferredPath);
      if (!this.state || this.state.callId !== callId || this.pc !== pc) return;

      const rawAnswerSdp = pc.localDescription?.sdp || answer.sdp || '';
      const stripRelays = this.activePreferredPath !== 'turn';
      const bundledAnswerSdp = prepareInitialSdp(rawAnswerSdp, stripRelays);
      this.recordBundledSdpCandidates(bundledAnswerSdp);
      this.phaseStep = 'answer_sent';
      this.answerReceived = true;
      this.logTrace(`answer_sent(${Array.from(this.localLabels).join('+') || 'none'})`);

      this.emit({
        ...this.state,
        turnActive,
        turnBlockedReason,
        statusDetail: this.connectingLabelForPath(this.activePreferredPath),
        strictPqActive: false,
      });

      await this.syncEngine.sendCallSignal(
        sender,
        {
          kind: 'call_answer',
          callId,
          sdp: bundledAnswerSdp,
          timestamp: Date.now(),
        },
        { targetMailboxId: this.targetMailboxId }
      );

      this.flushDirectIceAndScheduleTurn(sender, callId);

      if (
        pc.connectionState === 'connected' ||
        pc.iceConnectionState === 'connected' ||
        pc.iceConnectionState === 'completed'
      ) {
        this.markConnected(callId);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Could not answer call.';
      this.logTrace(`answer_err:${reason}`);
      if (this.state && this.state.callId === callId) {
        this.emit({ ...this.state, error: reason });
      }
    }
  }

  public handleIncomingSignal(
    sender: ContactRecord,
    signal: CallSignalMessage,
    senderMailboxId: string
  ): Promise<void> {
    this.signalQueue = this.signalQueue
      .then(() => this.processIncomingSignal(sender, signal, senderMailboxId))
      .catch((err) => {
        if (this.state && this.state.callId === signal.callId && this.state.phase !== 'active') {
          const reason = err instanceof Error ? err.message : 'Call signaling error.';
          this.emit({ ...this.state, error: reason });
        }
      });
    return this.signalQueue;
  }

  private async processIncomingSignal(
    sender: ContactRecord,
    signal: CallSignalMessage,
    senderMailboxId: string
  ): Promise<void> {
    // 1. Two-phase incoming ring
    if (signal.kind === 'call_ring') {
      if (this.state) {
        void this.syncEngine
          .sendCallSignal(
            sender,
            {
              kind: 'call_end',
              callId: signal.callId,
              reason: 'busy',
              timestamp: Date.now(),
            },
            { targetMailboxId: senderMailboxId }
          )
          .catch(() => {});
        return;
      }

      this.pendingRing = {
        callId: signal.callId,
        peer: sender,
        mode: signal.mode,
        mediaKeyB64: signal.mediaKeyB64,
        preferredPath: signal.preferredPath ?? null,
        callerMailboxId: senderMailboxId,
      };
      this.pendingLegacyOffer = null;
      this.queuedRemoteIce = [];
      this.answerReceived = false;
      this.phaseStep = 'ringing';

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

    // 2. Callee accepted our ring -> immediately start fresh WebRTC full-ICE Offer!
    if (signal.kind === 'call_accept') {
      if (
        !this.state ||
        this.state.callId !== signal.callId ||
        this.state.direction !== 'outgoing'
      ) {
        return;
      }
      if (this.pc) {
        // Already negotiated (e.g. duplicate accept) -> trigger ICE restart if still connecting
        if (this.state.phase === 'connecting' && this.pc.signalingState === 'stable') {
          void this.retryIceConnection();
        }
        return;
      }
      await this.initiateWebRtcOfferAfterAccept(
        sender,
        signal.callId,
        this.state.mode,
        senderMailboxId
      );
      return;
    }

    // 3. Incoming WebRTC Offer (Two-phase post-accept, mid-call ICE restart, OR legacy direct offer)
    if (signal.kind === 'call_offer') {
      // 3a. Standard 2-phase: Callee already accepted and is waiting for Caller's Offer
      if (
        this.state &&
        this.state.callId === signal.callId &&
        this.state.direction === 'incoming' &&
        !this.pc &&
        this.localStream
      ) {
        await this.handleTwoPhaseOfferOnCallee(
          sender,
          signal.callId,
          signal.sdp,
          senderMailboxId
        );
        return;
      }

      // 3b. Mid-call ICE restart renegotiation for the SAME callId
      if (this.state && this.state.callId === signal.callId && this.pc) {
        this.clearCalleeFailGraceTimer();
        this.iceRestartAttempted = true;
        this.phaseStep = 'ice_restart_answer';
        // CRITICAL: Gate trickle candidates BEFORE setLocalDescription so no new-ufrag ICE leaks before call_answer!
        this.canTrickleDirectIce = false;
        this.canTrickleRelayIce = false;
        this.bufferedDirectIce = [];
        this.delayedRelayIce = [];
        this.pendingBatchOut = [];
        this.sentCandidateKeys.clear();

        try {
          this.recordRemoteSdpCandidates(signal.sdp);
          await this.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          await waitForFullIce(this.pc, ICE_FULL_GATHER_WAIT_MS, this.activePreferredPath);
          const rawAns = this.pc.localDescription?.sdp || answer.sdp || '';
          const preparedAns = prepareInitialSdp(rawAns, false);
          this.recordBundledSdpCandidates(preparedAns);

          await this.syncEngine.sendCallSignal(
            sender,
            {
              kind: 'call_answer',
              callId: signal.callId,
              sdp: preparedAns,
              timestamp: Date.now(),
            },
            { targetMailboxId: this.targetMailboxId ?? senderMailboxId }
          );

          this.canTrickleDirectIce = true;
          this.canTrickleRelayIce = true;
          for (const c of this.bufferedDirectIce.splice(0)) {
            this.queueIceForBatchSend(sender, signal.callId, c);
          }
          for (const c of this.delayedRelayIce.splice(0)) {
            this.queueIceForBatchSend(sender, signal.callId, c);
          }
          this.flushPendingBatchNow(sender, signal.callId);
        } catch {
          // Watchdog handles fallback
        }
        return;
      }

      // 3c. Busy with another call
      if (this.state) {
        void this.syncEngine
          .sendCallSignal(
            sender,
            {
              kind: 'call_end',
              callId: signal.callId,
              reason: 'busy',
              timestamp: Date.now(),
            },
            { targetMailboxId: senderMailboxId }
          )
          .catch(() => {});
        return;
      }

      // 3d. Legacy direct call_offer (backward compatibility with older clients)
      this.pendingLegacyOffer = {
        callId: signal.callId,
        peer: sender,
        mode: signal.mode,
        sdp: signal.sdp,
        mediaKeyB64: signal.mediaKeyB64,
        callerMailboxId: senderMailboxId,
      };
      this.pendingRing = null;
      const earlyIce = this.earlyRemoteIceByCallId.get(signal.callId) ?? [];
      this.earlyRemoteIceByCallId.delete(signal.callId);
      this.queuedRemoteIce = [...earlyIce];
      this.answerReceived = false;
      this.phaseStep = 'ringing';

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

    // 4. Incoming WebRTC Answer
    if (signal.kind === 'call_answer') {
      if (!this.pc || !this.state || this.state.callId !== signal.callId) return;
      this.clearRingTimer();
      this.answerReceived = true;
      this.phaseStep = 'answer_received';
      this.recordRemoteSdpCandidates(signal.sdp);
      this.logTrace(`answer_rx(${Array.from(this.remoteLabels).join('+') || 'none'})`);
      if (this.state.phase === 'calling') {
        this.startConnectWatchdog(signal.callId);
      }

      this.emit({
        ...this.state,
        phase: 'connecting',
        statusDetail: this.iceRestartAttempted
          ? 'Retrying network path...'
          : this.connectingLabelForPath(this.activePreferredPath),
        error: undefined,
      });

      await this.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      const early = this.earlyRemoteIceByCallId.get(signal.callId) ?? [];
      this.earlyRemoteIceByCallId.delete(signal.callId);
      const allQueued = [...this.queuedRemoteIce.splice(0), ...early];
      await this.addRemoteCandidates(this.pc, allQueued);

      if (
        this.pc.connectionState === 'connected' ||
        this.pc.iceConnectionState === 'connected' ||
        this.pc.iceConnectionState === 'completed'
      ) {
        this.markConnected(signal.callId);
      } else if (this.state && this.state.callId === signal.callId) {
        this.emit({ ...this.state });
      }
      return;
    }

    // 5. Incoming ICE (single legacy or coalesced batch)
    if (signal.kind === 'call_ice' || signal.kind === 'call_ice_batch') {
      const incomingList =
        signal.kind === 'call_ice_batch' ? signal.candidates : [signal.candidate];
      if (this.pc && this.pc.remoteDescription && this.state?.callId === signal.callId) {
        await this.addRemoteCandidates(this.pc, incomingList);
      } else if (
        this.state?.callId === signal.callId ||
        this.pendingRing?.callId === signal.callId ||
        this.pendingLegacyOffer?.callId === signal.callId
      ) {
        this.queuedRemoteIce.push(...incomingList);
      } else {
        const list = this.earlyRemoteIceByCallId.get(signal.callId) ?? [];
        list.push(...incomingList);
        this.earlyRemoteIceByCallId.set(signal.callId, list);
      }
      return;
    }

    // 6. Call Ended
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

  /**
   * Callee accepts incoming call: acquires mic/camera, then either sends `call_accept`
   * (2-phase fast path) or immediately answers a legacy offer.
   */
  public async acceptIncomingCall(readiness?: PeerCallReadiness | null): Promise<void> {
    if (!this.state || this.state.phase !== 'ringing') return;
    const ring = this.pendingRing;
    const legacy = this.pendingLegacyOffer;
    if (!ring && !legacy) return;

    this.pendingRing = null;
    this.pendingLegacyOffer = null;
    this.clearRingTimer();

    const mode = ring ? ring.mode : legacy!.mode;
    const callId = ring ? ring.callId : legacy!.callId;
    const peer = ring ? ring.peer : legacy!.peer;
    const callerMailboxId = ring ? ring.callerMailboxId : legacy!.callerMailboxId;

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
      await this.declineIncomingCall();
      throw new Error('Microphone or camera permission is required to answer.');
    }

    this.localStream = localStream;
    this.targetMailboxId = callerMailboxId;
    this.callStartedAt = Date.now();
    this.traceLog = [];
    this.peerUsesLegacyCompat = !ring;
    this.activePreferredPath =
      readiness?.bestPath ?? ring?.preferredPath ?? (this.localTurnEnabled ? 'turn' : null);
    this.activeProbeSummary = this.formatProbeSummary(readiness);
    this.phaseStep = ring ? 'accepted' : 'legacy_answering';
    this.logTrace(`accept(${ring ? '2-phase' : 'compat-v1'},path=${this.activePreferredPath || 'none'})`);

    this.emit({
      ...this.state,
      phase: 'connecting',
      statusDetail: this.connectingLabelForPath(this.activePreferredPath),
      localStream,
      error: undefined,
    });
    this.startConnectWatchdog(callId);

    if (ring) {
      try {
        await this.syncEngine.sendCallSignal(
          peer,
          {
            kind: 'call_accept',
            callId,
            timestamp: Date.now(),
          },
          { targetMailboxId: callerMailboxId }
        );
        this.logTrace('accept_sent');
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Could not accept call.';
        this.logTrace(`accept_err:${reason}`);
        if (this.state && this.state.callId === callId) {
          this.emit({ ...this.state, error: reason });
        }
      }
      return;
    }

    // Legacy 1-phase fallback if an older client sent call_offer without call_ring
    await this.handleTwoPhaseOfferOnCallee(peer, callId, legacy!.sdp, callerMailboxId);
  }

  public async declineIncomingCall(): Promise<void> {
    if (!this.state) return;
    const { peer, callId } = this.state;
    const targetMailboxId =
      this.targetMailboxId ?? this.pendingRing?.callerMailboxId ?? this.pendingLegacyOffer?.callerMailboxId;
    this.pendingRing = null;
    this.pendingLegacyOffer = null;
    void this.syncEngine
      .sendCallSignal(
        peer,
        {
          kind: 'call_end',
          callId,
          reason: 'declined',
          timestamp: Date.now(),
        },
        { targetMailboxId }
      )
      .catch(() => {});
    this.finishCall('declined');
  }

  public async hangup(reason: 'hangup' | 'missed' = 'hangup'): Promise<void> {
    if (!this.state) return;
    const { peer, callId, phase } = this.state;
    const targetMailboxId = this.targetMailboxId;
    void this.syncEngine
      .sendCallSignal(
        peer,
        {
          kind: 'call_end',
          callId,
          reason,
          timestamp: Date.now(),
        },
        { targetMailboxId }
      )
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

  private clearIceRestartTimer(): void {
    if (this.iceRestartTimer !== null) {
      window.clearTimeout(this.iceRestartTimer);
      this.iceRestartTimer = null;
    }
  }

  private clearCalleeFailGraceTimer(): void {
    if (this.calleeFailGraceTimer !== null) {
      window.clearTimeout(this.calleeFailGraceTimer);
      this.calleeFailGraceTimer = null;
    }
  }

  private clearBatchFlushTimer(): void {
    if (this.batchFlushTimer !== null) {
      window.clearTimeout(this.batchFlushTimer);
      this.batchFlushTimer = null;
    }
  }

  private cleanupMedia(): void {
    this.clearRingTimer();
    this.clearConnectTimer();
    this.clearTurnFallbackTimer();
    this.clearIceRestartTimer();
    this.clearCalleeFailGraceTimer();
    this.clearBatchFlushTimer();

    const pcToClose = this.pc;
    this.pc = null;

    if (pcToClose) {
      void this.captureAndReportTurnUsage(pcToClose).finally(() => {
        try {
          pcToClose.close();
        } catch {
          // Ignore
        }
      });
    }

    if (this.localStream) {
      for (const t of this.localStream.getTracks()) t.stop();
      this.localStream = null;
    }
    if (this.state?.localStream) {
      for (const t of this.state.localStream.getTracks()) t.stop();
    }
    if (this.remoteStream) {
      for (const t of this.remoteStream.getTracks()) t.stop();
      this.remoteStream = null;
    }

    this.pendingRing = null;
    this.pendingLegacyOffer = null;
    this.activeMediaKeyB64 = '';
    this.targetMailboxId = undefined;
    this.queuedRemoteIce = [];
    this.bufferedDirectIce = [];
    this.delayedRelayIce = [];
    this.pendingBatchOut = [];
    this.sentCandidateKeys.clear();
    this.countedLocalKeys.clear();
    this.countedRemoteKeys.clear();
    this.localCounts = emptyCounts();
    this.remoteCounts = emptyCounts();
    this.localLabels.clear();
    this.remoteLabels.clear();
    this.answerReceived = false;
    this.iceAddErrors = 0;
    this.lastPairSummary = undefined;
    this.iceRestartAttempted = false;
    this.canTrickleDirectIce = false;
    this.canTrickleRelayIce = false;
    this.activePreferredPath = null;
    this.activeProbeSummary = undefined;
    this.peerUsesLegacyCompat = false;
    this.callStartedAt = 0;
    this.traceLog = [];
    this.phaseStep = 'idle';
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
