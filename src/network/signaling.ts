import type { BlindEnvelope, SignalingPayload } from '../types/protocol';
import { aesGcmDecryptJson, aesGcmEncryptJson } from '../crypto/pqIdentity';
import { deriveBlindTopicAndKey } from '../crypto/pqHandshake';

export type RelayConnectionState = 'disconnected' | 'connecting' | 'connected' | 'local-only';

interface TopicSubscription {
  secretB64: string;
  currentTopic: string;
  previousTopic: string;
  nextTopic: string;
  currentKey: CryptoKey;
  previousKey: CryptoKey;
  nextKey: CryptoKey;
}

export type SignalingMessageHandler = (
  payload: SignalingPayload,
  secretB64: string
) => void;

const LOCAL_BUS_NAME = 'meshvault-blind-bus-v1';

/** Normalize user-entered relay URLs (e.g. convert https:// -> wss:// and trim trailing slash) */
export function normalizeRelayUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https:\/\//i.test(trimmed)) {
    return `wss://${trimmed.slice('https://'.length)}`;
  }
  if (/^http:\/\//i.test(trimmed)) {
    return `ws://${trimmed.slice('http://'.length)}`;
  }
  if (!/^wss?:\/\//i.test(trimmed) && /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) {
    return `wss://${trimmed}`;
  }
  return trimmed;
}

/**
 * Blind Rotating-Hash Signaling Client
 *
 * - Encrypts all SDP / ICE / Presence payloads with AES-256-GCM using a key derived from
 *   the shared rendezvous/network secret and the current UTC hour window.
 * - Subscribes to both current and previous UTC hour topics for seamless boundary rollover.
 * - Simultaneously bridges encrypted blind envelopes over BroadcastChannel so same-origin
 *   multi-tab/PWA testing works zero-config alongside the stateless WebSocket relay.
 */
export class BlindSignalingClient {
  private relayUrl: string;
  private ws: WebSocket | null = null;
  private localBus: BroadcastChannel | null = null;
  private state: RelayConnectionState = 'disconnected';
  private subscriptions = new Map<string, TopicSubscription>(); // keyed by secretB64
  private topicIndex = new Map<string, { secretB64: string; key: CryptoKey }>();
  private messageHandlers = new Set<SignalingMessageHandler>();
  private stateHandlers = new Set<(state: RelayConnectionState) => void>();
  private reconnectTimer: number | null = null;
  private disconnectGraceTimer: number | null = null;
  private rotationTimer: number | null = null;
  private pingTimer: number | null = null;
  private pongTimer: number | null = null;
  private reconnectAttempt = 0;
  private destroyed = false;
  private seenEnvelopeHashes = new Set<string>();

  constructor(relayUrl: string) {
    this.relayUrl = normalizeRelayUrl(relayUrl);
    this.setupLocalBus();
    this.startRotationLoop();
  }

  private setupLocalBus(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.localBus = new BroadcastChannel(LOCAL_BUS_NAME);
      this.localBus.onmessage = (event: MessageEvent) => {
        const envelope = event.data as BlindEnvelope | undefined;
        if (envelope && envelope.topic && envelope.nonce && envelope.ciphertext) {
          void this.handleIncomingEnvelope(envelope);
        }
      };
    } catch {
      this.localBus = null;
    }
  }

  public getState(): RelayConnectionState {
    return this.state;
  }

  public getRelayUrl(): string {
    return this.relayUrl;
  }

  public onMessage(handler: SignalingMessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  public onStateChange(handler: (state: RelayConnectionState) => void): () => void {
    this.stateHandlers.add(handler);
    handler(this.state);
    return () => this.stateHandlers.delete(handler);
  }

  private setState(next: RelayConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    for (const h of this.stateHandlers) h(next);
  }

  public connect(): void {
    this.destroyed = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const trimmed = this.relayUrl.trim();
    if (!trimmed || (!trimmed.startsWith('ws://') && !trimmed.startsWith('wss://'))) {
      this.setState('local-only');
      return;
    }

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.setState('connecting');
    try {
      const ws = new WebSocket(trimmed);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.clearDisconnectGrace();
        this.reconnectAttempt = 0;
        // Subscribe to all active blind topics FIRST before notifying listeners
        for (const topic of this.topicIndex.keys()) {
          this.sendRaw({ op: 'sub', topic });
        }
        this.setState('connected');
        this.startPingLoop();
      };

      ws.onmessage = (event) => {
        // Any incoming frame from the relay proves the TCP connection is alive
        this.clearPongTimeout();
        if (typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data);
          if (parsed.op === 'pong') {
            return;
          }
          if (parsed.topic && parsed.nonce && parsed.ciphertext) {
            void this.handleIncomingEnvelope(parsed as BlindEnvelope);
          }
        } catch {
          // Ignore malformed relay frames
        }
      };

      ws.onerror = () => {
        // Error transitions into onclose
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        this.stopPingLoop();
        if (!this.destroyed) {
          this.scheduleReconnect();
          // Brief 3.5s grace period before flipping UI to offline during quick mobile handoffs
          if (this.state === 'connected') {
            this.clearDisconnectGrace();
            this.disconnectGraceTimer = window.setTimeout(() => {
              this.disconnectGraceTimer = null;
              if (!this.destroyed && this.ws?.readyState !== WebSocket.OPEN) {
                this.setState(this.localBus ? 'local-only' : 'disconnected');
              }
            }, 3_500);
          } else {
            this.setState(this.localBus ? 'local-only' : 'disconnected');
          }
        }
      };
    } catch {
      this.setState(this.localBus ? 'local-only' : 'disconnected');
      this.scheduleReconnect();
    }
  }

  public ensureConnected(): void {
    if (this.destroyed) return;
    if (!this.ws || (this.ws.readyState !== WebSocket.OPEN && this.ws.readyState !== WebSocket.CONNECTING)) {
      this.reconnectAttempt = 0;
      this.connect();
    }
  }

  public setRelayUrl(nextUrl: string): void {
    const normalized = normalizeRelayUrl(nextUrl);
    if (normalized === this.relayUrl) {
      this.ensureConnected();
      return;
    }
    this.relayUrl = normalized;
    this.reconnectAttempt = 0;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connect();
  }

  private clearDisconnectGrace(): void {
    if (this.disconnectGraceTimer !== null) {
      window.clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed) return;
    if (this.reconnectTimer !== null) return;
    const delay = Math.min(15_000, Math.round(500 * Math.pow(1.6, this.reconnectAttempt)));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearPongTimeout(): void {
    if (this.pongTimer !== null) {
      window.clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  /** Actively verify the WebSocket is alive; force-reconnect within 15s if it's a zombie mobile socket */
  public pingNow(): void {
    if (this.destroyed) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.ensureConnected();
      return;
    }
    if (this.pongTimer !== null) return;
    const activeSocket = this.ws;
    this.sendRaw({ op: 'ping' });
    this.pongTimer = window.setTimeout(() => {
      this.pongTimer = null;
      if (this.destroyed || this.ws !== activeSocket) return;
      // Zombie socket detected (common after mobile wake or Wi-Fi <-> 5G handoff)
      this.ws = null;
      this.stopPingLoop();
      try {
        activeSocket.close();
      } catch {
        // ignore
      }
      this.reconnectAttempt = 0;
      this.connect();
    }, 15_000);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = window.setInterval(() => {
      this.pingNow();
    }, 25_000);
  }

  private stopPingLoop(): void {
    this.clearPongTimeout();
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private startRotationLoop(): void {
    // Refresh blind topic hashes every 5 minutes to stay synced across UTC hour boundaries
    this.rotationTimer = window.setInterval(() => {
      void this.rotateAllTopics();
    }, 5 * 60_000);
  }

  private async rotateAllTopics(): Promise<void> {
    const secrets = Array.from(this.subscriptions.keys());
    for (const secret of secrets) {
      await this.subscribeSecret(secret);
    }
  }

  public async subscribeSecret(secretB64: string): Promise<void> {
    const existing = this.subscriptions.get(secretB64);
    const [previous, current, next] = await Promise.all([
      deriveBlindTopicAndKey(secretB64, -1),
      deriveBlindTopicAndKey(secretB64, 0),
      deriveBlindTopicAndKey(secretB64, 1),
    ]);

    const activeTopics = new Set([previous.topic, current.topic, next.topic]);

    if (existing) {
      if (
        existing.currentTopic === current.topic &&
        existing.previousTopic === previous.topic &&
        existing.nextTopic === next.topic
      ) {
        // Re-assert subscriptions when socket is open (idempotent on relay)
        for (const t of activeTopics) {
          this.sendRaw({ op: 'sub', topic: t });
        }
        return;
      }
      // Clean up stale topics
      for (const oldTopic of [existing.previousTopic, existing.currentTopic, existing.nextTopic]) {
        if (oldTopic && !activeTopics.has(oldTopic)) {
          this.topicIndex.delete(oldTopic);
          this.sendRaw({ op: 'unsub', topic: oldTopic });
        }
      }
    }

    const sub: TopicSubscription = {
      secretB64,
      currentTopic: current.topic,
      previousTopic: previous.topic,
      nextTopic: next.topic,
      currentKey: current.envelopeKey,
      previousKey: previous.envelopeKey,
      nextKey: next.envelopeKey,
    };

    this.subscriptions.set(secretB64, sub);
    this.topicIndex.set(previous.topic, { secretB64, key: previous.envelopeKey });
    this.topicIndex.set(current.topic, { secretB64, key: current.envelopeKey });
    this.topicIndex.set(next.topic, { secretB64, key: next.envelopeKey });

    for (const t of activeTopics) {
      this.sendRaw({ op: 'sub', topic: t });
    }
  }

  public unsubscribeSecret(secretB64: string): void {
    const sub = this.subscriptions.get(secretB64);
    if (!sub) return;
    for (const t of [sub.previousTopic, sub.currentTopic, sub.nextTopic]) {
      this.topicIndex.delete(t);
      this.sendRaw({ op: 'unsub', topic: t });
    }
    this.subscriptions.delete(secretB64);
  }

  public async publish(secretB64: string, payload: SignalingPayload): Promise<void> {
    let sub = this.subscriptions.get(secretB64);
    if (!sub) {
      await this.subscribeSecret(secretB64);
      sub = this.subscriptions.get(secretB64);
    }
    if (!sub) return;

    const encrypted = await aesGcmEncryptJson(sub.currentKey, payload);
    const envelope: BlindEnvelope = {
      topic: sub.currentTopic,
      nonce: encrypted.nonce,
      ciphertext: encrypted.ciphertext,
    };

    this.markSeen(envelope);

    // Send over WebSocket blind relay if connected
    this.sendRaw({
      op: 'pub',
      topic: envelope.topic,
      nonce: envelope.nonce,
      ciphertext: envelope.ciphertext,
    });

    // Also emit over local BroadcastChannel for instant same-browser multi-device/tab testing
    try {
      this.localBus?.postMessage(envelope);
    } catch {
      // ignore
    }
  }

  private markSeen(env: BlindEnvelope): boolean {
    const key = `${env.topic.slice(0, 12)}:${env.nonce}`;
    if (this.seenEnvelopeHashes.has(key)) return true;
    this.seenEnvelopeHashes.add(key);
    if (this.seenEnvelopeHashes.size > 1000) {
      const first = this.seenEnvelopeHashes.values().next().value;
      if (first) this.seenEnvelopeHashes.delete(first);
    }
    return false;
  }

  private async handleIncomingEnvelope(envelope: BlindEnvelope): Promise<void> {
    if (this.markSeen(envelope)) return;
    const entry = this.topicIndex.get(envelope.topic);
    if (!entry) return;

    try {
      const payload = await aesGcmDecryptJson<SignalingPayload>(entry.key, {
        nonce: envelope.nonce,
        ciphertext: envelope.ciphertext,
      });
      for (const handler of this.messageHandlers) {
        handler(payload, entry.secretB64);
      }
    } catch {
      // Envelope failed AES-GCM authentication — silently drop
    }
  }

  private sendRaw(frame: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame));
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopPingLoop();
    this.clearDisconnectGrace();
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.rotationTimer !== null) window.clearInterval(this.rotationTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.localBus) {
      this.localBus.close();
      this.localBus = null;
    }
  }
}
