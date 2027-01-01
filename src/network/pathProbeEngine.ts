import type { ContactRecord, DecryptedEnvelopeContent } from '../types/protocol';
import { randomBytes, toHex } from '../crypto/pqIdentity';
import { FREE_STUN_ICE_SERVERS } from './relayClient';
import type { FederatedSyncEngine } from './syncEngine';

export type DetectedCallPath = 'mesh' | 'lan' | 'stun' | 'turn';

export interface ProbeDiagnostics {
  iceState: string;
  connState: string;
  gatheringState: string;
  elapsedMs: number;
  iceAddErrors: number;
  sharedNetwork: 'mesh' | 'lan' | null;
  pairSummary: string;
  trace: string[];
}

export interface PeerCallReadiness {
  status: 'checking' | 'ready' | 'unavailable';
  bestPath: DetectedCallPath | null;
  rttMs?: number;
  winningPair?: string;
  peerSupportsTwoPhase?: boolean;
  localTurnEnabled: boolean;
  remoteTurnEnabled: boolean;
  peerResponded: boolean;
  needsMicPermissionHint?: boolean;
  sharedNetwork?: 'mesh' | 'lan' | null;
  localSummary?: string;
  remoteSummary?: string;
  probeDiag?: ProbeDiagnostics;
  reason?: string;
  checkedAt: number;
}

export type PathProbeSignal = Extract<
  DecryptedEnvelopeContent,
  { kind: 'path_probe_offer' | 'path_probe_answer' | 'path_probe_ice' }
>;

interface ActiveProbe {
  probeId: string;
  peer: ContactRecord;
  targetMailboxId?: string;
  role: 'initiator' | 'responder';
  startedAt: number;
  pc: RTCPeerConnection;
  sentKeys: Set<string>;
  lateTrickleCount: number;
  localLabels: Set<string>;
  remoteLabels: Set<string>;
  localMdnsOnly: boolean;
  remoteMdnsOnly: boolean;
  remoteTurnEnabled: boolean;
  peerCallProto: number;
  peerResponded: boolean;
  answerSent: boolean;
  settled: boolean;
  timer: number | null;
  queuedIce: RTCIceCandidateInit[];
  canTrickle: boolean;
  bufferedIce: RTCIceCandidateInit[];
  iceAddErrors: number;
  trace: string[];
}

const PROBE_CACHE_TTL_MS = 45_000;
const PROBE_GATHER_WAIT_MS = 2_200;
const PROBE_POST_PAIR_GRACE_MS = 500;
const PROBE_INITIAL_TIMEOUT_MS = 15_000;
const PROBE_POST_ANSWER_TIMEOUT_MS = 10_000;
const MAX_LATE_TRICKLE_CANDIDATES = 4;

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

function normalizeCandidateKey(cand?: string): string {
  const clean = (cand || '').replace(/^a=/, '').trim();
  if (!clean.startsWith('candidate:')) return clean;
  const parts = clean.split(/\s+/);
  return parts.length >= 8 ? parts.slice(0, 8).join(' ').toLowerCase() : clean.toLowerCase();
}

function summarizeCandidateLine(candStr?: string): {
  label: string | null;
  isHostIp: boolean;
  isMdns: boolean;
} {
  const clean = (candStr || '').replace(/^a=/, '').trim();
  if (!clean.startsWith('candidate:')) return { label: null, isHostIp: false, isMdns: false };
  const parts = clean.split(/\s+/);
  const addr = (parts[4] || '').toLowerCase();
  const typIdx = parts.indexOf('typ');
  const typ = typIdx !== -1 ? (parts[typIdx + 1] || '').toLowerCase() : '';

  if (typ === 'srflx' || typ === 'prflx') {
    return { label: 'STUN', isHostIp: false, isMdns: false };
  }
  if (typ === 'relay') {
    return { label: 'TURN', isHostIp: false, isMdns: false };
  }
  if (typ === 'host') {
    if (addr.endsWith('.local')) {
      return { label: '.local mDNS', isHostIp: false, isMdns: true };
    }
    if (isMeshIp(addr)) {
      const prefix = addr.includes(':')
        ? addr.split(':').slice(0, 3).join(':') + '::'
        : `${ipv4Slash24(addr)}.*`;
      return { label: `Mesh ${prefix}`, isHostIp: true, isMdns: false };
    }
    if (isPrivateIpv4(addr)) {
      return { label: `LAN ${ipv4Slash24(addr)}.*`, isHostIp: true, isMdns: false };
    }
    if (addr.includes(':')) {
      return { label: 'IPv6 host', isHostIp: true, isMdns: false };
    }
    return { label: 'Host IP', isHostIp: true, isMdns: false };
  }
  return { label: null, isHostIp: false, isMdns: false };
}

function detectSharedNetwork(
  localLabels: Set<string>,
  remoteLabels: Set<string>
): 'mesh' | 'lan' | null {
  const localArr = Array.from(localLabels);
  const remoteArr = Array.from(remoteLabels);
  const localHasMesh = localArr.some((l) => l.startsWith('Mesh '));
  const remoteHasMesh = remoteArr.some((l) => l.startsWith('Mesh '));
  if (localHasMesh && remoteHasMesh) return 'mesh';

  for (const label of localArr) {
    if (label.startsWith('LAN ') && remoteLabels.has(label)) {
      return 'lan';
    }
  }
  return null;
}

function extractCandidateLines(sdp: string): string[] {
  return sdp
    .split(/\r?\n/)
    .filter((line) => line.startsWith('a=candidate:'))
    .map((line) => line.replace(/^a=/, '').trim());
}

function stripEndOfCandidates(sdp: string): string {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  return sdp
    .split(/\r?\n/)
    .filter((line) => line.trim() !== 'a=end-of-candidates')
    .join(eol);
}

function formatEndpointLabel(type: string, ip: string): string {
  const cleanType = type.toLowerCase();
  const addr = ip.trim().toLowerCase();
  if (cleanType === 'relay') return 'TURN';
  if (cleanType === 'srflx' || cleanType === 'prflx') return 'STUN';
  if (addr.endsWith('.local')) return '.local';
  if (isMeshIp(addr)) {
    const prefix = addr.includes(':')
      ? addr.split(':').slice(0, 3).join(':') + '::'
      : `${ipv4Slash24(addr)}.*`;
    return `Mesh ${prefix}`;
  }
  if (isPrivateIpv4(addr)) {
    return `LAN ${ipv4Slash24(addr)}.*`;
  }
  if (addr.includes(':')) return 'IPv6 host';
  if (cleanType === 'host') return 'Host IP';
  return cleanType || 'unknown';
}

export async function collectCandidatePairSummary(pc: RTCPeerConnection): Promise<string> {
  try {
    const stats = await pc.getStats();
    const entries = new Map<string, Record<string, unknown>>();
    stats.forEach((v, k) => entries.set(k, v as Record<string, unknown>));

    const summaries: string[] = [];
    for (const report of entries.values()) {
      if (report.type !== 'candidate-pair') continue;
      const localCand = entries.get(String(report.localCandidateId || ''));
      const remoteCand = entries.get(String(report.remoteCandidateId || ''));
      const localLabel = formatEndpointLabel(
        String(localCand?.candidateType || ''),
        String(localCand?.address || localCand?.ip || '')
      );
      const remoteLabel = formatEndpointLabel(
        String(remoteCand?.candidateType || ''),
        String(remoteCand?.address || remoteCand?.ip || '')
      );
      const proto = String(localCand?.protocol || '').toLowerCase();
      const state = String(report.state || 'unknown');
      const tx = Number(report.requestsSent || 0);
      const rx = Number(report.responsesReceived || 0);
      const reqRx = Number(report.requestsReceived || 0);
      const nom = report.nominated ? '*' : '';
      summaries.push(
        `${localLabel}<->${remoteLabel}(${proto || 'udp'}):${state}${nom}[tx:${tx}/rx:${rx}/in:${reqRx}]`
      );
    }
    if (summaries.length === 0) return 'no-pairs';
    // Prioritize pairs that actually sent/received packets or succeeded/failed
    summaries.sort((a, b) => {
      const score = (s: string) =>
        s.includes(':succeeded')
          ? 0
          : s.includes(':in-progress')
            ? 1
            : s.includes(':failed')
              ? 2
              : 3;
      return score(a) - score(b);
    });
    return summaries.slice(0, 8).join('; ');
  } catch {
    return 'stats-unavailable';
  }
}

function waitForProbeIce(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let sawHost = false;
    let sawSrflx = false;
    let graceTimer: number | null = null;

    const done = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      pc.removeEventListener('icecandidate', onCand);
      window.clearTimeout(timer);
      if (graceTimer !== null) window.clearTimeout(graceTimer);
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
      if (/\btyp\s+host\b/i.test(c)) sawHost = true;
      if (/\btyp\s+srflx\b/i.test(c)) sawSrflx = true;
      if (sawHost && sawSrflx && graceTimer === null) {
        graceTimer = window.setTimeout(done, PROBE_POST_PAIR_GRACE_MS);
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCand);
    const timer = window.setTimeout(done, timeoutMs);
  });
}

async function getMicrophonePermissionState(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
  try {
    if (!('permissions' in navigator)) return 'unknown';
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    if (status.state === 'granted' || status.state === 'prompt' || status.state === 'denied') {
      return status.state;
    }
  } catch {
    // Safari may throw on permissions.query('microphone')
  }
  return 'unknown';
}

export function formatPathLabel(path: DetectedCallPath | null): string {
  if (path === 'mesh') return 'Direct Mesh';
  if (path === 'lan') return 'Direct Wi-Fi / LAN';
  if (path === 'stun') return 'Direct P2P';
  if (path === 'turn') return 'TURN Relay';
  return 'Unavailable';
}

/**
 * Lightweight, zero-TURN-cost peer reachability detector.
 * Uses full-ICE bundled SDP (typically 2 envelopes total) to verify whether a direct
 * Wi-Fi/LAN, Mesh (Tailscale/ZeroTier/NetBird), STUN P2P, or Relay TURN path works
 * without flooding the signaling queue.
 */
export class PeerPathProbeEngine {
  private syncEngine: FederatedSyncEngine;
  private localTurnEnabled: boolean;
  private onReadinessChange: (peerUserId: string, readiness: PeerCallReadiness) => void;

  private readinessByPeer = new Map<string, PeerCallReadiness>();
  private activeByProbeId = new Map<string, ActiveProbe>();
  private activeInitiatorByPeer = new Map<string, string>();
  private earlyIceByProbeId = new Map<string, RTCIceCandidateInit[]>();
  private signalQueue: Promise<void> = Promise.resolve();

  constructor(params: {
    syncEngine: FederatedSyncEngine;
    localTurnEnabled: boolean;
    onReadinessChange: (peerUserId: string, readiness: PeerCallReadiness) => void;
  }) {
    this.syncEngine = params.syncEngine;
    this.localTurnEnabled = params.localTurnEnabled;
    this.onReadinessChange = params.onReadinessChange;
  }

  public setLocalTurnEnabled(enabled: boolean): void {
    const changed = this.localTurnEnabled !== enabled;
    this.localTurnEnabled = enabled;
    if (!changed) return;

    for (const [peerUserId, prev] of this.readinessByPeer.entries()) {
      if (enabled && prev.status === 'unavailable') {
        this.emitReadiness(peerUserId, {
          ...prev,
          status: 'ready',
          bestPath: 'turn',
          localTurnEnabled: true,
          reason: undefined,
          checkedAt: Date.now(),
        });
      } else if (!enabled && prev.bestPath === 'turn' && !prev.remoteTurnEnabled) {
        this.emitReadiness(peerUserId, {
          ...prev,
          status: 'unavailable',
          bestPath: null,
          localTurnEnabled: false,
          reason: 'No direct Wi-Fi/mesh path detected and TURN is off on this relay.',
          checkedAt: Date.now(),
        });
      }
    }
  }

  public getReadiness(peerUserId: string): PeerCallReadiness | undefined {
    return this.readinessByPeer.get(peerUserId);
  }

  public cancelPeerProbe(peerUserId: string): void {
    for (const probe of Array.from(this.activeByProbeId.values())) {
      if (probe.peer.userId === peerUserId) {
        this.cleanupProbe(probe.probeId);
      }
    }
    this.activeInitiatorByPeer.delete(peerUserId);
  }

  public stopAll(): void {
    for (const probe of Array.from(this.activeByProbeId.values())) {
      this.cleanupProbe(probe.probeId);
    }
    this.activeByProbeId.clear();
    this.activeInitiatorByPeer.clear();
    this.earlyIceByProbeId.clear();
  }

  private emitReadiness(peerUserId: string, next: PeerCallReadiness): void {
    this.readinessByPeer.set(peerUserId, next);
    this.onReadinessChange(peerUserId, next);
  }

  private logProbe(probe: ActiveProbe, event: string): void {
    const sec = ((Date.now() - probe.startedAt) / 1000).toFixed(1);
    probe.trace.push(`${sec}s ${event}`);
    if (probe.trace.length > 16) {
      probe.trace = probe.trace.slice(-16);
    }
  }

  private resetProbeTimer(probe: ActiveProbe, ms: number): void {
    if (probe.timer !== null) {
      window.clearTimeout(probe.timer);
      probe.timer = null;
    }
    if (probe.settled) return;
    probe.timer = window.setTimeout(() => {
      this.logProbe(probe, 'timeout');
      void this.settleDirectFailure(probe);
    }, ms);
  }

  private cleanupProbe(probeId: string): void {
    const probe = this.activeByProbeId.get(probeId);
    if (!probe) return;
    if (probe.timer !== null) {
      window.clearTimeout(probe.timer);
      probe.timer = null;
    }
    probe.settled = true;
    this.activeByProbeId.delete(probeId);
    if (this.activeInitiatorByPeer.get(probe.peer.userId) === probeId) {
      this.activeInitiatorByPeer.delete(probe.peer.userId);
    }
    this.earlyIceByProbeId.delete(probeId);
    try {
      probe.pc.close();
    } catch {
      // Ignore
    }
  }

  private async classifyWinningPair(
    pc: RTCPeerConnection
  ): Promise<{ path: DetectedCallPath; rttMs?: number; winningPair?: string }> {
    try {
      const stats = await pc.getStats();
      const entries = new Map<string, Record<string, unknown>>();
      stats.forEach((v, k) => entries.set(k, v as Record<string, unknown>));

      let activePair: Record<string, unknown> | null = null;
      for (const report of entries.values()) {
        if (
          report.type === 'candidate-pair' &&
          (report.nominated === true || report.state === 'succeeded')
        ) {
          activePair = report;
          if (report.nominated === true) break;
        }
      }
      if (!activePair) return { path: 'stun' };

      const localCand = entries.get(String(activePair.localCandidateId || ''));
      const remoteCand = entries.get(String(activePair.remoteCandidateId || ''));
      const localType = String(localCand?.candidateType || '');
      const remoteType = String(remoteCand?.candidateType || '');
      const localIp = String(localCand?.address || localCand?.ip || '');
      const remoteIp = String(remoteCand?.address || remoteCand?.ip || '');
      const rawRtt = Number(activePair.currentRoundTripTime);
      const rttMs =
        Number.isFinite(rawRtt) && rawRtt > 0 ? Math.max(1, Math.round(rawRtt * 1000)) : undefined;
      const winningPair = `${formatEndpointLabel(localType, localIp)} ↔ ${formatEndpointLabel(remoteType, remoteIp)}`;

      if (localType === 'relay' || remoteType === 'relay') {
        return { path: 'turn', rttMs, winningPair };
      }
      if (
        isMeshIp(localIp) ||
        isMeshIp(remoteIp) ||
        (localType === 'host' &&
          remoteType === 'host' &&
          isPrivateIpv4(localIp) &&
          isPrivateIpv4(remoteIp) &&
          ipv4Slash24(localIp) !== ipv4Slash24(remoteIp))
      ) {
        return { path: 'mesh', rttMs, winningPair };
      }
      if (localType === 'host' && remoteType === 'host') {
        return { path: 'lan', rttMs, winningPair };
      }
      return { path: 'stun', rttMs, winningPair };
    } catch {
      return { path: 'stun' };
    }
  }

  private async settleDirectSuccess(probe: ActiveProbe): Promise<void> {
    if (probe.settled) return;
    probe.settled = true;
    if (probe.timer !== null) {
      window.clearTimeout(probe.timer);
      probe.timer = null;
    }
    const { path, rttMs, winningPair } = await this.classifyWinningPair(probe.pc);
    const localSummary = Array.from(probe.localLabels).join(', ') || undefined;
    const remoteSummary = Array.from(probe.remoteLabels).join(', ') || undefined;
    const sharedNetwork = detectSharedNetwork(probe.localLabels, probe.remoteLabels);

    this.activeByProbeId.delete(probe.probeId);
    const otherInitiatorId = this.activeInitiatorByPeer.get(probe.peer.userId);
    if (otherInitiatorId === probe.probeId) {
      this.activeInitiatorByPeer.delete(probe.peer.userId);
    } else if (otherInitiatorId) {
      this.cleanupProbe(otherInitiatorId);
    }
    this.earlyIceByProbeId.delete(probe.probeId);

    // Keep the probe PeerConnection alive briefly so the remote peer also sees ICE/DTLS settle cleanly.
    const pcToClose = probe.pc;
    window.setTimeout(() => {
      try {
        pcToClose.close();
      } catch {
        // Ignore
      }
    }, 1_500);

    this.emitReadiness(probe.peer.userId, {
      status: 'ready',
      bestPath: path,
      rttMs,
      winningPair,
      peerSupportsTwoPhase: probe.peerCallProto >= 2,
      localTurnEnabled: this.localTurnEnabled,
      remoteTurnEnabled: probe.remoteTurnEnabled,
      peerResponded: true,
      sharedNetwork,
      localSummary,
      remoteSummary,
      checkedAt: Date.now(),
    });
  }

  private async settleDirectFailure(probe: ActiveProbe): Promise<void> {
    if (probe.settled) return;
    probe.settled = true;

    const elapsedMs = Date.now() - probe.startedAt;
    const localSummary = Array.from(probe.localLabels).join(', ') || 'none';
    const remoteSummary = Array.from(probe.remoteLabels).join(', ') || 'none';
    const sharedNetwork = detectSharedNetwork(probe.localLabels, probe.remoteLabels);

    // Capture exact browser candidate-pair telemetry BEFORE closing pc!
    const pairSummary = await collectCandidatePairSummary(probe.pc);
    const probeDiag: ProbeDiagnostics = {
      iceState: probe.pc.iceConnectionState,
      connState: probe.pc.connectionState,
      gatheringState: probe.pc.iceGatheringState,
      elapsedMs,
      iceAddErrors: probe.iceAddErrors,
      sharedNetwork,
      pairSummary,
      trace: [...probe.trace],
    };

    const {
      peer,
      role,
      startedAt,
      remoteTurnEnabled,
      peerCallProto,
      peerResponded,
      localMdnsOnly,
      remoteMdnsOnly,
    } = probe;
    this.cleanupProbe(probe.probeId);

    // Never let a background responder probe timeout clobber initiator readiness.
    if (role === 'responder') return;

    // Never let an older initiator probe overwrite a newer verified ready path.
    const existing = this.readinessByPeer.get(peer.userId);
    if (existing?.status === 'ready' && existing.checkedAt >= startedAt) {
      return;
    }

    const turnAvailable = this.localTurnEnabled || remoteTurnEnabled;
    if (turnAvailable) {
      this.emitReadiness(peer.userId, {
        status: 'ready',
        bestPath: 'turn',
        peerSupportsTwoPhase: peerResponded ? peerCallProto >= 2 : undefined,
        localTurnEnabled: this.localTurnEnabled,
        remoteTurnEnabled,
        peerResponded,
        sharedNetwork,
        localSummary,
        remoteSummary,
        probeDiag,
        checkedAt: Date.now(),
      });
      return;
    }

    const micPerm = await getMicrophonePermissionState();
    const needsMicPermissionHint = localMdnsOnly && micPerm !== 'granted';

    let reason: string;
    if (!peerResponded) {
      reason = 'Contact is offline or unreachable right now, and TURN is off on this relay.';
    } else if (sharedNetwork === 'mesh') {
      reason =
        'Both devices are on a mesh VPN (Tailscale/ZeroTier), but direct WebRTC UDP packets did not connect (often OS firewall, VPN split-tunnel, or Tailscale ACL). You can still try calling anyway or copy the diagnostic report.';
    } else if (sharedNetwork === 'lan') {
      reason =
        'Both devices are on the same Wi-Fi / LAN subnet, but direct WebRTC UDP packets did not connect (often router AP/client isolation or OS Local Network permission). You can still try calling anyway or copy the diagnostic report.';
    } else if (needsMicPermissionHint) {
      reason =
        'Browser hid your local Wi-Fi/mesh IP (.local mDNS) until mic permission is granted, and TURN is off on this relay.';
    } else if (localMdnsOnly || remoteMdnsOnly) {
      reason =
        'One device masked its local Wi-Fi/mesh IP (.local mDNS) and this router blocked loopback, while TURN is off on this relay.';
    } else {
      reason =
        'No direct Wi-Fi, LAN, or mesh connection succeeded between devices, and TURN is off on this relay.';
    }

    this.emitReadiness(peer.userId, {
      status: 'unavailable',
      bestPath: null,
      peerSupportsTwoPhase: peerResponded ? peerCallProto >= 2 : undefined,
      localTurnEnabled: this.localTurnEnabled,
      remoteTurnEnabled,
      peerResponded,
      needsMicPermissionHint,
      sharedNetwork,
      localSummary,
      remoteSummary,
      probeDiag,
      reason,
      checkedAt: Date.now(),
    });
  }

  private recordCandidateMeta(
    probe: ActiveProbe,
    side: 'local' | 'remote',
    candStr?: string
  ): void {
    const info = summarizeCandidateLine(candStr);
    if (!info.label) return;
    if (side === 'local') {
      probe.localLabels.add(info.label);
      if (info.isHostIp) probe.localMdnsOnly = false;
      else if (
        info.isMdns &&
        !Array.from(probe.localLabels).some(
          (l) => l.startsWith('LAN ') || l.startsWith('Mesh ') || l === 'Host IP' || l === 'IPv6 host'
        )
      ) {
        probe.localMdnsOnly = true;
      }
    } else {
      probe.remoteLabels.add(info.label);
      if (info.isHostIp) probe.remoteMdnsOnly = false;
      else if (
        info.isMdns &&
        !Array.from(probe.remoteLabels).some(
          (l) => l.startsWith('LAN ') || l.startsWith('Mesh ') || l === 'Host IP' || l === 'IPv6 host'
        )
      ) {
        probe.remoteMdnsOnly = true;
      }
    }
  }

  private sendProbeIce(probe: ActiveProbe, candidate: RTCIceCandidateInit): void {
    if (probe.settled || !candidate.candidate) return;
    if (probe.lateTrickleCount >= MAX_LATE_TRICKLE_CANDIDATES) return;
    const key = normalizeCandidateKey(candidate.candidate);
    if (key) {
      if (probe.sentKeys.has(key)) return;
      probe.sentKeys.add(key);
    }
    probe.lateTrickleCount += 1;
    void this.syncEngine
      .sendPathProbeSignal(
        probe.peer,
        {
          kind: 'path_probe_ice',
          probeId: probe.probeId,
          candidate,
          timestamp: Date.now(),
        },
        { targetMailboxId: probe.targetMailboxId }
      )
      .catch(() => {});
  }

  public async probePeer(peer: ContactRecord, opts?: { force?: boolean }): Promise<void> {
    if (!navigator.onLine) {
      this.emitReadiness(peer.userId, {
        status: 'unavailable',
        bestPath: null,
        localTurnEnabled: this.localTurnEnabled,
        remoteTurnEnabled: false,
        peerResponded: false,
        reason: 'You are currently offline.',
        checkedAt: Date.now(),
      });
      return;
    }

    const existing = this.readinessByPeer.get(peer.userId);
    if (
      !opts?.force &&
      existing &&
      existing.status !== 'checking' &&
      Date.now() - existing.checkedAt < PROBE_CACHE_TTL_MS
    ) {
      return;
    }

    const inFlightId = this.activeInitiatorByPeer.get(peer.userId);
    if (inFlightId && !opts?.force) {
      return;
    }
    if (inFlightId) {
      this.cleanupProbe(inFlightId);
    }

    const probeId = `prb_${Date.now()}_${toHex(randomBytes(5))}`;
    this.emitReadiness(peer.userId, {
      status: 'checking',
      bestPath: existing?.bestPath ?? (this.localTurnEnabled ? 'turn' : null),
      localTurnEnabled: this.localTurnEnabled,
      remoteTurnEnabled: existing?.remoteTurnEnabled ?? false,
      peerResponded: false,
      checkedAt: Date.now(),
    });

    const pc = new RTCPeerConnection({
      iceServers: FREE_STUN_ICE_SERVERS,
      iceTransportPolicy: 'all',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
      iceCandidatePoolSize: 0,
    });

    const probe: ActiveProbe = {
      probeId,
      peer,
      role: 'initiator',
      startedAt: Date.now(),
      pc,
      sentKeys: new Set<string>(),
      lateTrickleCount: 0,
      localLabels: new Set<string>(),
      remoteLabels: new Set<string>(),
      localMdnsOnly: false,
      remoteMdnsOnly: false,
      remoteTurnEnabled: false,
      peerCallProto: 1,
      peerResponded: false,
      answerSent: true,
      settled: false,
      timer: null,
      queuedIce: [],
      canTrickle: false,
      bufferedIce: [],
      iceAddErrors: 0,
      trace: [],
    };
    this.activeByProbeId.set(probeId, probe);
    this.activeInitiatorByPeer.set(peer.userId, probeId);
    this.logProbe(probe, 'init');

    const dc = pc.createDataChannel('mv-path-probe', { ordered: false });
    dc.onopen = () => {
      this.logProbe(probe, 'dc_open');
      try {
        dc.send('mv-ok');
      } catch {
        // Ignore
      }
      void this.settleDirectSuccess(probe);
    };
    dc.onmessage = () => {
      this.logProbe(probe, 'dc_msg');
      void this.settleDirectSuccess(probe);
    };

    pc.onicecandidate = (e) => {
      // Skip null or empty-string end-of-candidates events
      if (!e.candidate || !e.candidate.candidate || probe.settled) return;
      const cand = e.candidate.toJSON();
      this.recordCandidateMeta(probe, 'local', cand.candidate);
      if (!probe.canTrickle) {
        probe.bufferedIce.push(cand);
        return;
      }
      this.sendProbeIce(probe, cand);
    };

    const onIceTransition = () => {
      if (probe.settled) return;
      const ice = pc.iceConnectionState;
      const conn = pc.connectionState;
      this.logProbe(probe, `ice:${ice}/conn:${conn}`);
      if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
        void this.settleDirectSuccess(probe);
      } else if (conn === 'failed' || ice === 'failed') {
        void this.settleDirectFailure(probe);
      }
    };
    pc.oniceconnectionstatechange = onIceTransition;
    pc.onconnectionstatechange = onIceTransition;

    this.resetProbeTimer(probe, PROBE_INITIAL_TIMEOUT_MS);

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForProbeIce(pc, PROBE_GATHER_WAIT_MS);
      if (probe.settled) return;

      const rawSdp = pc.localDescription?.sdp || offer.sdp || '';
      const sdp = stripEndOfCandidates(rawSdp);
      for (const line of extractCandidateLines(sdp)) {
        probe.sentKeys.add(normalizeCandidateKey(line));
        this.recordCandidateMeta(probe, 'local', line);
      }
      this.logProbe(probe, `offer_tx(${Array.from(probe.localLabels).join('+') || 'none'})`);

      await this.syncEngine.sendPathProbeSignal(peer, {
        kind: 'path_probe_offer',
        probeId,
        sdp,
        turnEnabled: this.localTurnEnabled,
        callProto: 2,
        timestamp: Date.now(),
      });

      probe.canTrickle = true;
      for (const c of probe.bufferedIce.splice(0)) {
        this.sendProbeIce(probe, c);
      }
    } catch (err) {
      this.logProbe(probe, `offer_err:${err instanceof Error ? err.message : 'err'}`);
      void this.settleDirectFailure(probe);
    }
  }

  public handleSignal(
    sender: ContactRecord,
    signal: PathProbeSignal,
    senderMailboxId?: string
  ): Promise<void> {
    this.signalQueue = this.signalQueue
      .then(() => this.processSignal(sender, signal, senderMailboxId))
      .catch(() => {});
    return this.signalQueue;
  }

  private async processSignal(
    sender: ContactRecord,
    signal: PathProbeSignal,
    senderMailboxId?: string
  ): Promise<void> {
    if (signal.kind === 'path_probe_offer') {
      const pc = new RTCPeerConnection({
        iceServers: FREE_STUN_ICE_SERVERS,
        iceTransportPolicy: 'all',
        bundlePolicy: 'max-bundle',
        rtcpMuxPolicy: 'require',
        iceCandidatePoolSize: 0,
      });

      const probe: ActiveProbe = {
        probeId: signal.probeId,
        peer: sender,
        targetMailboxId: senderMailboxId,
        role: 'responder',
        startedAt: Date.now(),
        pc,
        sentKeys: new Set<string>(),
        lateTrickleCount: 0,
        localLabels: new Set<string>(),
        remoteLabels: new Set<string>(),
        localMdnsOnly: false,
        remoteMdnsOnly: false,
        remoteTurnEnabled: Boolean(signal.turnEnabled),
        peerCallProto: Number(signal.callProto || 1),
        peerResponded: true,
        answerSent: false,
        settled: false,
        timer: null,
        queuedIce: this.earlyIceByProbeId.get(signal.probeId) ?? [],
        canTrickle: false,
        bufferedIce: [],
        iceAddErrors: 0,
        trace: [],
      };
      this.earlyIceByProbeId.delete(signal.probeId);
      this.activeByProbeId.set(signal.probeId, probe);
      this.logProbe(probe, 'resp_offer_rx');

      pc.ondatachannel = (ev) => {
        ev.channel.onopen = () => {
          this.logProbe(probe, 'dc_open');
          try {
            ev.channel.send('mv-ok');
          } catch {
            // Ignore
          }
          if (probe.answerSent) {
            void this.settleDirectSuccess(probe);
          }
        };
        ev.channel.onmessage = () => {
          this.logProbe(probe, 'dc_msg');
          if (probe.answerSent) {
            void this.settleDirectSuccess(probe);
          }
        };
      };

      pc.onicecandidate = (e) => {
        if (!e.candidate || !e.candidate.candidate || probe.settled) return;
        const cand = e.candidate.toJSON();
        this.recordCandidateMeta(probe, 'local', cand.candidate);
        if (!probe.canTrickle) {
          probe.bufferedIce.push(cand);
          return;
        }
        this.sendProbeIce(probe, cand);
      };

      const onIceTransition = () => {
        if (probe.settled) return;
        const ice = pc.iceConnectionState;
        const conn = pc.connectionState;
        this.logProbe(probe, `ice:${ice}/conn:${conn}`);
        if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
          if (probe.answerSent) {
            void this.settleDirectSuccess(probe);
          }
        } else if (conn === 'failed' || ice === 'failed') {
          void this.settleDirectFailure(probe);
        }
      };
      pc.oniceconnectionstatechange = onIceTransition;
      pc.onconnectionstatechange = onIceTransition;

      this.resetProbeTimer(probe, PROBE_INITIAL_TIMEOUT_MS);

      try {
        for (const line of extractCandidateLines(signal.sdp)) {
          this.recordCandidateMeta(probe, 'remote', line);
        }
        await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
        for (const cand of probe.queuedIce.splice(0)) {
          if (!cand?.candidate) continue;
          this.recordCandidateMeta(probe, 'remote', cand.candidate);
          await pc.addIceCandidate(cand).catch(() => {
            probe.iceAddErrors += 1;
          });
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await waitForProbeIce(pc, PROBE_GATHER_WAIT_MS);
        if (probe.settled) return;

        const rawAns = pc.localDescription?.sdp || answer.sdp || '';
        const ansSdp = stripEndOfCandidates(rawAns);
        for (const line of extractCandidateLines(ansSdp)) {
          probe.sentKeys.add(normalizeCandidateKey(line));
          this.recordCandidateMeta(probe, 'local', line);
        }

        await this.syncEngine.sendPathProbeSignal(
          sender,
          {
            kind: 'path_probe_answer',
            probeId: signal.probeId,
            sdp: ansSdp,
            turnEnabled: this.localTurnEnabled,
            callProto: 2,
            timestamp: Date.now(),
          },
          { targetMailboxId: senderMailboxId }
        );

        probe.answerSent = true;
        probe.canTrickle = true;
        for (const c of probe.bufferedIce.splice(0)) {
          this.sendProbeIce(probe, c);
        }
        if (
          pc.connectionState === 'connected' ||
          pc.iceConnectionState === 'connected' ||
          pc.iceConnectionState === 'completed'
        ) {
          void this.settleDirectSuccess(probe);
        }
      } catch {
        this.cleanupProbe(signal.probeId);
      }
      return;
    }

    if (signal.kind === 'path_probe_answer') {
      const probe = this.activeByProbeId.get(signal.probeId);
      if (!probe || probe.settled) return;
      probe.peerResponded = true;
      if (senderMailboxId) probe.targetMailboxId = senderMailboxId;
      probe.remoteTurnEnabled = Boolean(signal.turnEnabled);
      probe.peerCallProto = Number(signal.callProto || 1);
      for (const line of extractCandidateLines(signal.sdp)) {
        this.recordCandidateMeta(probe, 'remote', line);
      }
      this.logProbe(probe, `ans_rx(${Array.from(probe.remoteLabels).join('+') || 'none'})`);
      // Give ICE a full dedicated 10s window AFTER the answer actually arrives!
      this.resetProbeTimer(probe, PROBE_POST_ANSWER_TIMEOUT_MS);
      try {
        await probe.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
        const early = this.earlyIceByProbeId.get(signal.probeId) ?? [];
        this.earlyIceByProbeId.delete(signal.probeId);
        for (const cand of [...probe.queuedIce.splice(0), ...early]) {
          if (!cand?.candidate) continue;
          this.recordCandidateMeta(probe, 'remote', cand.candidate);
          await probe.pc.addIceCandidate(cand).catch(() => {
            probe.iceAddErrors += 1;
          });
        }
        if (
          probe.pc.connectionState === 'connected' ||
          probe.pc.iceConnectionState === 'connected' ||
          probe.pc.iceConnectionState === 'completed'
        ) {
          void this.settleDirectSuccess(probe);
        }
      } catch (err) {
        this.logProbe(probe, `ans_err:${err instanceof Error ? err.message : 'err'}`);
        void this.settleDirectFailure(probe);
      }
      return;
    }

    if (signal.kind === 'path_probe_ice') {
      if (!signal.candidate?.candidate) return;
      const probe = this.activeByProbeId.get(signal.probeId);
      if (!probe) {
        const list = this.earlyIceByProbeId.get(signal.probeId) ?? [];
        list.push(signal.candidate);
        this.earlyIceByProbeId.set(signal.probeId, list);
        return;
      }
      if (probe.settled) return;
      this.recordCandidateMeta(probe, 'remote', signal.candidate.candidate);
      if (probe.pc.remoteDescription) {
        await probe.pc.addIceCandidate(signal.candidate).catch(() => {
          probe.iceAddErrors += 1;
        });
      } else {
        probe.queuedIce.push(signal.candidate);
      }
    }
  }
}
