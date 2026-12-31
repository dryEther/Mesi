import type { ContactRecord, DecryptedEnvelopeContent, LocalDeviceSecrets } from '../types/protocol';
import { randomBytes, toBase64, toHex } from '../crypto/pqIdentity';
import {
  fetchTurnCredentials,
  reportTurnUsageBytes,
  type TurnCredentialsResponse,
} from './relayClient';
import type { FederatedSyncEngine } from './syncEngine';
import type { DetectedCallPath } from './pathProbeEngine';

export type CallPhase = 'idle' | 'calling' | 'ringing' | 'connecting' | 'active';
export type CallTransportPath = 'mesh' | 'direct' | 'turn';

export interface IceCandidateCounts {
  hostIp: number;
  hostMdns: number;
  srflx: number;
  relay: number;
}

export interface CallDiagnostics {
  local: IceCandidateCounts;
  remote: IceCandidateCounts;
  iceState: string;
  connState: string;
  gatheringState: string;
  answerReceived: boolean;
  restarted: boolean;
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

interface PendingIncomingOffer {
  callId: string;
  peer: ContactRecord;
  mode: 'audio' | 'video';
  sdp: string;
  mediaKeyB64: string;
}

const ICE_BUNDLE_WAIT_MS = 1_100;
const TURN_FALLBACK_DELAY_MS = 2_200; // Give direct LAN & Mesh (Tailscale/ZeroTier/NetBird) 2.2s to win before sending TURN candidates
const ICE_RESTART_DELAY_MS = 6_500; // Auto-attempt one ICE restart if direct ICE stalls in connecting
const CONNECTING_WATCHDOG_MS = 16_000;
const TURN_VIDEO_MAX_BITRATE_BPS = 600_000; // 600 kbps Data Saver on TURN (~0.45 GB/hr total both ways)

function emptyCounts(): IceCandidateCounts {
  return { hostIp: 0, hostMdns: 0, srflx: 0, relay: 0 };
}

function isRelayCandidateStr(cand?: string): boolean {
  return Boolean(cand && /\btyp\s+relay\b/i.test(cand));
}

function normalizeCandidateKey(cand?: string): string {
  const clean = (cand || '').replace(/^a=/, '').trim();
  if (!clean.startsWith('candidate:')) return clean;
  const parts = clean.split(/\s+/);
  // Core RFC 5245 identity: foundation component protocol priority address port typ type
  return parts.length >= 8 ? parts.slice(0, 8).join(' ').toLowerCase() : clean.toLowerCase();
}

function classifyCandidateInto(counts: IceCandidateCounts, candStr?: string): void {
  if (!candStr) return;
  const clean = normalizeCandidateKey(candStr);
  if (!clean.startsWith('candidate:')) return;
  const parts = clean.split(/\s+/);
  // RFC 5245: candidate:<foundation> <component> <protocol> <priority> <ip/host> <port> typ <type> ...
  const address = (parts[4] || '').toLowerCase();
  const typIdx = parts.indexOf('typ');
  const typ = typIdx !== -1 ? (parts[typIdx + 1] || '').toLowerCase() : '';

  if (typ === 'relay') {
    counts.relay += 1;
  } else if (typ === 'srflx' || typ === 'prflx') {
    counts.srflx += 1;
  } else if (typ === 'host') {
    if (address.endsWith('.local')) {
      counts.hostMdns += 1;
    } else {
      counts.hostIp += 1;
    }
  }
}

function extractSdpCandidateLines(sdp: string): string[] {
  return sdp
    .split(/\r?\n/)
    .filter((line) => line.startsWith('a=candidate:'))
    .map((line) => normalizeCandidateKey(line));
}

/**
 * Strips TURN relay candidates from initial bundled SDP so direct LAN & overlay mesh
 * networks (Tailscale, ZeroTier, NetBird) always get first priority without touching TURN.
 * Also strips `a=end-of-candidates` when more candidates (trickled or held TURN) may follow,
 * preventing Safari/Chrome/Firefox from prematurely aborting ICE.
 */
function prepareInitialSdp(
  sdp: string,
  keepOpenForTrickle: boolean,
  stripRelays = true
): string {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);
  const filtered = lines.filter((line) => {
    if (stripRelays && line.startsWith('a=candidate:') && isRelayCandidateStr(line)) {
      return false;
    }
    if (keepOpenForTrickle && line.trim() === 'a=end-of-candidates') {
      return false;
    }
    return true;
  });
  return filtered.join(eol);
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

/**
 * Waits briefly for initial direct (host + srflx) ICE candidates so the first SDP
 * already contains viable LAN/Mesh/STUN candidates in a single round-trip.
 */
function waitForInitialDirectIce(
  pc: RTCPeerConnection,
  timeoutMs: number,
  preferredPath?: DetectedCallPath | null
): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let sawHost = false;
    let sawHostIp = false;
    let sawSrflx = false;
    let sawRelay = false;

    const done = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      pc.removeEventListener('icecandidate', onCand);
      window.clearTimeout(timer);
      resolve();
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
      if (/\btyp\s+host\b/i.test(c)) {
        sawHost = true;
        const parts = c.trim().split(/\s+/);
        const addr = (parts[4] || '').toLowerCase();
        if (addr && !addr.endsWith('.local')) sawHostIp = true;
      }
      if (/\btyp\s+srflx\b/i.test(c)) sawSrflx = true;
      if (/\btyp\s+relay\b/i.test(c)) sawRelay = true;

      if (preferredPath === 'turn' && sawRelay) {
        window.setTimeout(done, 100);
        return;
      }
      if ((preferredPath === 'lan' || preferredPath === 'mesh') && sawHostIp) {
        window.setTimeout(done, 120);
        return;
      }
      // Once we have both a local host candidate and a public STUN candidate, proceed quickly
      if (sawHost && sawSrflx) {
        window.setTimeout(done, 120);
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCand);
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

  // Serialized inbound signal processing so call_answer & call_ice never race setRemoteDescription
  private signalQueue: Promise<void> = Promise.resolve();

  // Separate direct/mesh candidates from TURN relay candidates & deduplicate against bundled SDP
  private bufferedDirectIce: RTCIceCandidateInit[] = [];
  private delayedRelayIce: RTCIceCandidateInit[] = [];
  private sentCandidateKeys = new Set<string>();
  private canTrickleDirectIce = false;
  private canTrickleRelayIce = false;
  private turnFallbackTimer: number | null = null;
  private iceRestartTimer: number | null = null;
  private iceRestartAttempted = false;

  // Live diagnostics for actionable troubleshooting when a network blocks P2P
  private localCounts: IceCandidateCounts = emptyCounts();
  private remoteCounts: IceCandidateCounts = emptyCounts();
  private answerReceived = false;

  private ringTimer: number | null = null;
  private connectTimer: number | null = null;
  private turnCapApplied = false;
  private turnBytesReported = false;
  private activePreferredPath: DetectedCallPath | null = null;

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

  private buildDiagnostics(): CallDiagnostics {
    return {
      local: { ...this.localCounts },
      remote: { ...this.remoteCounts },
      iceState: this.pc?.iceConnectionState ?? 'none',
      connState: this.pc?.connectionState ?? 'none',
      gatheringState: this.pc?.iceGatheringState ?? 'none',
      answerReceived: this.answerReceived,
      restarted: this.iceRestartAttempted,
    };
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

  private sendIceCandidate(peer: ContactRecord, callId: string, candidate: RTCIceCandidateInit): void {
    const key = normalizeCandidateKey(candidate.candidate);
    if (key) {
      if (this.sentCandidateKeys.has(key)) return;
      this.sentCandidateKeys.add(key);
    }
    void this.syncEngine
      .sendCallSignal(peer, {
        kind: 'call_ice',
        callId,
        candidate,
        timestamp: Date.now(),
      })
      .catch(() => {});
  }

  private recordBundledSdpCandidates(sdp: string): void {
    for (const line of extractSdpCandidateLines(sdp)) {
      this.sentCandidateKeys.add(line);
    }
  }

  private recordRemoteSdpCandidates(sdp: string): void {
    for (const line of extractSdpCandidateLines(sdp)) {
      classifyCandidateInto(this.remoteCounts, line);
    }
  }

  private connectingLabelForPath(path: DetectedCallPath | null): string {
    if (path === 'mesh') return 'Connecting over Mesh...';
    if (path === 'lan') return 'Connecting over Wi-Fi/LAN...';
    if (path === 'stun') return 'Connecting Direct P2P...';
    if (path === 'turn') return 'Connecting via TURN relay...';
    return 'Trying direct & mesh network...';
  }

  private flushDirectIceAndScheduleTurn(peer: ContactRecord, callId: string): void {
    this.canTrickleDirectIce = true;
    const directBatch = this.bufferedDirectIce.splice(0);
    for (const candidate of directBatch) {
      this.sendIceCandidate(peer, callId, candidate);
    }

    // If path probe already determined TURN is needed, flush relay candidates immediately with 0s delay
    if (this.activePreferredPath === 'turn') {
      this.canTrickleRelayIce = true;
      const relayBatch = this.delayedRelayIce.splice(0);
      for (const candidate of relayBatch) {
        this.sendIceCandidate(peer, callId, candidate);
      }
      return;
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
    const diag = this.buildDiagnostics();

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
        return 'Direct Wi-Fi/LAN packets were blocked between these devices (often caused by Wi-Fi AP/client isolation or firewall) and TURN is disabled on this relay. Enable TURN on your relay or join a mesh network (Tailscale/ZeroTier/NetBird).';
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
    this.clearIceRestartTimer();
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
    this.clearIceRestartTimer();

    // Caller automatically tries one ICE restart at 6.5s if ICE hasn't connected yet
    if (this.state?.direction === 'outgoing' && !this.iceRestartAttempted) {
      this.iceRestartTimer = window.setTimeout(() => {
        if (
          this.state &&
          this.state.callId === callId &&
          this.state.phase === 'connecting' &&
          !this.iceRestartAttempted
        ) {
          void this.retryIceConnection();
        }
      }, ICE_RESTART_DELAY_MS);
    }

    this.connectTimer = window.setTimeout(() => {
      if (!this.state || this.state.callId !== callId || this.state.phase !== 'connecting') return;
      this.emit({
        ...this.state,
        error: this.buildFailureHint(this.state),
      });
    }, CONNECTING_WATCHDOG_MS);
  }

  public async retryIceConnection(): Promise<void> {
    if (!this.pc || !this.state || this.state.phase === 'active') return;
    if (this.pc.signalingState !== 'stable') return;

    const { callId, peer, mode } = this.state;
    this.iceRestartAttempted = true;
    this.sentCandidateKeys.clear();
    this.bufferedDirectIce = [];
    this.delayedRelayIce = [];
    this.canTrickleDirectIce = false;
    this.canTrickleRelayIce = true; // Allow all candidates immediately on retry

    this.emit({
      ...this.state,
      phase: 'connecting',
      statusDetail: 'Retrying network path...',
      error: undefined,
    });

    try {
      const offer = await this.pc.createOffer({
        iceRestart: true,
        offerToReceiveAudio: true,
        offerToReceiveVideo: mode === 'video',
      });
      await this.pc.setLocalDescription(offer);
      await waitForInitialDirectIce(this.pc, ICE_BUNDLE_WAIT_MS, this.activePreferredPath);
      const rawSdp = this.pc.localDescription?.sdp || offer.sdp || '';
      const preparedSdp = prepareInitialSdp(rawSdp, this.pc.iceGatheringState !== 'complete', false);
      this.recordBundledSdpCandidates(preparedSdp);

      await this.syncEngine.sendCallSignal(peer, {
        kind: 'call_offer',
        callId,
        mode,
        sdp: preparedSdp,
        mediaKeyB64: toBase64(randomBytes(32)),
        timestamp: Date.now(),
      });

      this.canTrickleDirectIce = true;
      for (const c of this.bufferedDirectIce.splice(0)) {
        this.sendIceCandidate(peer, callId, c);
      }
      for (const c of this.delayedRelayIce.splice(0)) {
        this.sendIceCandidate(peer, callId, c);
      }
      this.startConnectWatchdog(callId);
    } catch {
      if (this.state && this.state.callId === callId) {
        this.emit({ ...this.state, error: this.buildFailureHint(this.state) });
      }
    }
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
      iceCandidatePoolSize: 2,
    });

    this.remoteStream = new MediaStream();
    this.bufferedDirectIce = [];
    this.delayedRelayIce = [];
    this.sentCandidateKeys.clear();
    this.localCounts = emptyCounts();
    this.remoteCounts = emptyCounts();
    this.canTrickleDirectIce = false;
    this.canTrickleRelayIce = false;
    this.turnCapApplied = false;
    this.turnBytesReported = false;
    this.iceRestartAttempted = false;

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const candidate = event.candidate.toJSON();
      classifyCandidateInto(this.localCounts, candidate.candidate);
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
        // Try one automatic ICE restart on caller before declaring failure
        if (this.state.direction === 'outgoing' && !this.iceRestartAttempted && pc.signalingState === 'stable') {
          void this.retryIceConnection();
          return;
        }
        this.emit({ ...this.state, error: this.buildFailureHint(this.state) });
        return;
      }

      if (conn === 'closed') {
        this.finishCall('completed');
        return;
      }

      // Refresh diagnostics state when ICE transitions (e.g. new -> checking)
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
    return {
      pc,
      turnActive: turn.turnConfigured,
      turnBlockedReason: turn.turnBlockedReason,
    };
  }

  public async startCall(
    peer: ContactRecord,
    mode: 'audio' | 'video',
    preferredPath?: DetectedCallPath | null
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

    this.queuedRemoteIce = [];
    this.answerReceived = false;
    this.activePreferredPath = preferredPath ?? null;
    this.emit({
      callId,
      peer,
      mode,
      direction: 'outgoing',
      phase: 'calling',
      turnActive: false,
      transportPath: null,
      statusDetail: this.connectingLabelForPath(this.activePreferredPath),
      isCrossRelay: this.isCrossRelayPeer(peer),
      strictPqActive: false,
      muted: false,
      cameraOff: mode === 'audio',
      localStream,
      remoteStream: null,
    });

    try {
      const { pc, turnActive, turnBlockedReason } = await this.createPeerConnection(peer, callId);
      if (this.activePreferredPath === 'turn') {
        this.canTrickleRelayIce = true;
      }
      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }

      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: mode === 'video',
      });
      await pc.setLocalDescription(offer);

      await waitForInitialDirectIce(pc, ICE_BUNDLE_WAIT_MS, this.activePreferredPath);
      const rawOfferSdp = pc.localDescription?.sdp || offer.sdp || '';
      const stripRelays = this.activePreferredPath !== 'turn';
      const keepOpen = turnActive || pc.iceGatheringState !== 'complete' || this.delayedRelayIce.length > 0;
      const bundledOfferSdp = prepareInitialSdp(rawOfferSdp, keepOpen, stripRelays);
      this.recordBundledSdpCandidates(bundledOfferSdp);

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

  public handleIncomingSignal(
    sender: ContactRecord,
    signal: Extract<
      DecryptedEnvelopeContent,
      { kind: 'call_offer' | 'call_answer' | 'call_ice' | 'call_end' }
    >
  ): Promise<void> {
    this.signalQueue = this.signalQueue
      .then(() => this.processIncomingSignal(sender, signal))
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
    signal: Extract<
      DecryptedEnvelopeContent,
      { kind: 'call_offer' | 'call_answer' | 'call_ice' | 'call_end' }
    >
  ): Promise<void> {
    if (signal.kind === 'call_offer') {
      // Handle mid-call ICE restart renegotiation for the SAME callId!
      if (this.state && this.state.callId === signal.callId && this.pc) {
        try {
          this.recordRemoteSdpCandidates(signal.sdp);
          await this.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          await waitForInitialDirectIce(this.pc, ICE_BUNDLE_WAIT_MS, this.activePreferredPath);
          const rawAns = this.pc.localDescription?.sdp || answer.sdp || '';
          const preparedAns = prepareInitialSdp(rawAns, this.pc.iceGatheringState !== 'complete', false);
          this.sentCandidateKeys.clear();
          this.recordBundledSdpCandidates(preparedAns);
          this.canTrickleDirectIce = true;
          this.canTrickleRelayIce = true;

          await this.syncEngine.sendCallSignal(sender, {
            kind: 'call_answer',
            callId: signal.callId,
            sdp: preparedAns,
            timestamp: Date.now(),
          });
          for (const c of this.bufferedDirectIce.splice(0)) {
            this.sendIceCandidate(sender, signal.callId, c);
          }
          for (const c of this.delayedRelayIce.splice(0)) {
            this.sendIceCandidate(sender, signal.callId, c);
          }
        } catch {
          // Ignore failed renegotiation; watchdog handles fallback hint
        }
        return;
      }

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
      this.answerReceived = false;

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
      this.answerReceived = true;
      this.recordRemoteSdpCandidates(signal.sdp);

      this.emit({
        ...this.state,
        phase: 'connecting',
        statusDetail: this.iceRestartAttempted
          ? 'Retrying network path...'
          : this.connectingLabelForPath(this.activePreferredPath),
        error: undefined,
      });
      this.startConnectWatchdog(signal.callId);

      await this.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      const early = this.earlyRemoteIceByCallId.get(signal.callId) ?? [];
      this.earlyRemoteIceByCallId.delete(signal.callId);
      const allQueued = [...this.queuedRemoteIce, ...early];
      this.queuedRemoteIce = [];
      for (const cand of allQueued) {
        classifyCandidateInto(this.remoteCounts, cand.candidate);
        await this.pc.addIceCandidate(cand).catch(() => {});
      }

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

    if (signal.kind === 'call_ice') {
      if (this.pc && this.pc.remoteDescription && this.state?.callId === signal.callId) {
        classifyCandidateInto(this.remoteCounts, signal.candidate.candidate);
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

  public async acceptIncomingCall(preferredPath?: DetectedCallPath | null): Promise<void> {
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

    this.answerReceived = true;
    this.activePreferredPath = preferredPath ?? null;
    this.emit({
      ...this.state,
      phase: 'connecting',
      statusDetail: this.connectingLabelForPath(this.activePreferredPath),
      localStream,
      error: undefined,
    });
    this.startConnectWatchdog(offer.callId);

    try {
      const { pc, turnActive, turnBlockedReason } = await this.createPeerConnection(
        offer.peer,
        offer.callId
      );
      if (this.activePreferredPath === 'turn') {
        this.canTrickleRelayIce = true;
      }

      // Unified Plan: apply remote offer FIRST so local tracks bind cleanly to offered m-line transceivers
      this.recordRemoteSdpCandidates(offer.sdp);
      await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });

      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }

      const early = this.earlyRemoteIceByCallId.get(offer.callId) ?? [];
      this.earlyRemoteIceByCallId.delete(offer.callId);
      const allQueued = [...this.queuedRemoteIce, ...early];
      this.queuedRemoteIce = [];
      for (const cand of allQueued) {
        classifyCandidateInto(this.remoteCounts, cand.candidate);
        await pc.addIceCandidate(cand).catch(() => {});
      }

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      await waitForInitialDirectIce(pc, ICE_BUNDLE_WAIT_MS, this.activePreferredPath);
      const rawAnswerSdp = pc.localDescription?.sdp || answer.sdp || '';
      const stripRelays = this.activePreferredPath !== 'turn';
      const keepOpen = turnActive || pc.iceGatheringState !== 'complete' || this.delayedRelayIce.length > 0;
      const bundledAnswerSdp = prepareInitialSdp(rawAnswerSdp, keepOpen, stripRelays);
      this.recordBundledSdpCandidates(bundledAnswerSdp);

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

  private clearIceRestartTimer(): void {
    if (this.iceRestartTimer !== null) {
      window.clearTimeout(this.iceRestartTimer);
      this.iceRestartTimer = null;
    }
  }

  private cleanupMedia(): void {
    this.clearRingTimer();
    this.clearConnectTimer();
    this.clearTurnFallbackTimer();
    this.clearIceRestartTimer();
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
    this.sentCandidateKeys.clear();
    this.localCounts = emptyCounts();
    this.remoteCounts = emptyCounts();
    this.answerReceived = false;
    this.iceRestartAttempted = false;
    this.canTrickleDirectIce = false;
    this.canTrickleRelayIce = false;
    this.activePreferredPath = null;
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
