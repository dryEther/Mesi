/**
 * MeshVault Blind Stateless Signaling Relay (Cloudflare Worker + Durable Object)
 *
 * Zero-Knowledge Design:
 * - Never inspects, logs, or stores message contents or user identities.
 * - Routes opaque AES-256-GCM envelopes strictly by rotating blind SHA-256 topic hashes.
 * - Deploy free on Cloudflare Workers: `wrangler deploy relay/worker.js`
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(
        JSON.stringify({ service: 'meshvault-blind-relay', status: 'ready' }),
        { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } }
      );
    }

    const shard = url.searchParams.get('shard') || 'global';
    const id = env.RELAY_HUB.idFromName(shard);
    return env.RELAY_HUB.get(id).fetch(request);
  },
};

export class RelayHub {
  constructor() {
    /** @type {Map<WebSocket, Set<string>>} */
    this.subscriptions = new Map();
    /** @type {Map<string, Set<WebSocket>>} */
    this.topics = new Map();
  }

  async fetch() {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    this.subscriptions.set(server, new Set());

    server.addEventListener('message', (event) => {
      try {
        const frame = JSON.parse(typeof event.data === 'string' ? event.data : '');
        if (frame.op === 'sub' && typeof frame.topic === 'string' && frame.topic.length === 64) {
          this.subscriptions.get(server)?.add(frame.topic);
          if (!this.topics.has(frame.topic)) this.topics.set(frame.topic, new Set());
          this.topics.get(frame.topic).add(server);
        } else if (frame.op === 'unsub' && typeof frame.topic === 'string') {
          this.subscriptions.get(server)?.delete(frame.topic);
          this.topics.get(frame.topic)?.delete(server);
        } else if (frame.op === 'pub' && typeof frame.topic === 'string' && frame.nonce && frame.ciphertext) {
          const peers = this.topics.get(frame.topic);
          if (!peers) return;
          const out = JSON.stringify({
            topic: frame.topic,
            nonce: frame.nonce,
            ciphertext: frame.ciphertext,
          });
          for (const ws of peers) {
            if (ws !== server && ws.readyState === 1) {
              try {
                ws.send(out);
              } catch {
                // Socket closed mid-broadcast; ignore
              }
            }
          }
        } else if (frame.op === 'ping') {
          server.send(JSON.stringify({ op: 'pong', ts: Date.now() }));
        }
      } catch {
        // Drop malformed frames silently
      }
    });

    const cleanup = () => {
      const subs = this.subscriptions.get(server);
      if (subs) {
        for (const topic of subs) {
          const set = this.topics.get(topic);
          if (set) {
            set.delete(server);
            if (set.size === 0) this.topics.delete(topic);
          }
        }
      }
      this.subscriptions.delete(server);
    };

    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);
    return new Response(null, { status: 101, webSocket: client });
  }
}
