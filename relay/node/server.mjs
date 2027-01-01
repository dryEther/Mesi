import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/* -------------------------------------------------------------------------- */
/*  Zero-Dependency .env Loader                                               */
/* -------------------------------------------------------------------------- */

function loadDotEnv(envFilePath) {
  if (!fs.existsSync(envFilePath)) return;
  const raw = fs.readFileSync(envFilePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (!/^[A-Z0-9_]+$/i.test(key)) continue;
    let value = trimmed.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnv(path.join(__dirname, '.env'));

/* -------------------------------------------------------------------------- */
/*  Runtime Bridge: WebSocketPair + Upgrade Response for relay/worker.js      */
/* -------------------------------------------------------------------------- */

const WS_OPEN = 1;

class NodeWorkerWebSocketEndpoint {
  constructor() {
    this._attachment = null;
    this._realWs = null;
    this._queuedOutbound = [];
    this._pendingClose = null;
    this._closed = false;
    this._onDetach = null;
  }

  serializeAttachment(value) {
    this._attachment = value;
  }

  deserializeAttachment() {
    return this._attachment;
  }

  send(data) {
    if (this._closed) return;
    if (this._realWs) {
      if (this._realWs.readyState === WS_OPEN) {
        this._realWs.send(data);
      }
      return;
    }
    this._queuedOutbound.push(data);
  }

  close(code = 1000, reason = '') {
    if (this._closed) return;
    this._closed = true;
    if (this._realWs) {
      try {
        this._realWs.close(code, reason);
      } catch {
        // Ignore already-closed sockets
      }
    } else {
      this._pendingClose = { code, reason };
    }
    if (typeof this._onDetach === 'function') {
      this._onDetach();
    }
  }

  _bindRealWebSocket(realWs, onMessage, onClose) {
    this._realWs = realWs;

    // Flush frames sent synchronously during RelayHub /v1/ws handshake (welcome + pending envelopes)
    while (this._queuedOutbound.length > 0 && realWs.readyState === WS_OPEN) {
      realWs.send(this._queuedOutbound.shift());
    }

    if (this._pendingClose) {
      try {
        realWs.close(this._pendingClose.code, this._pendingClose.reason);
      } catch {
        // Ignore
      }
      return;
    }

    realWs.on('message', (raw) => {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      Promise.resolve(onMessage(text)).catch(() => {});
    });

    realWs.on('close', () => {
      this._closed = true;
      if (typeof this._onDetach === 'function') {
        this._onDetach();
      }
      Promise.resolve(onClose()).catch(() => {});
    });

    realWs.on('error', () => {
      this._closed = true;
      if (typeof this._onDetach === 'function') {
        this._onDetach();
      }
    });
  }
}

class NodeWebSocketPair {
  constructor() {
    const server = new NodeWorkerWebSocketEndpoint();
    const client = {
      __isNodeWsUpgradeClient: true,
      serverEndpoint: server,
      hubInstance: null,
    };
    this[0] = client;
    this[1] = server;
  }
}

globalThis.WebSocketPair = NodeWebSocketPair;
globalThis.__mvCreateWsUpgradeResponse = (client) => ({
  status: 101,
  ok: true,
  webSocket: client,
  headers: new Headers(),
});

/* -------------------------------------------------------------------------- */
/*  SQLite-Backed Durable Object Shim (uses Node.js built-in node:sqlite)     */
/* -------------------------------------------------------------------------- */

function resolveWorkerPath() {
  const candidates = [
    process.env.WORKER_PATH ? path.resolve(process.env.WORKER_PATH) : null,
    path.resolve(__dirname, '../worker.js'),
    path.resolve(__dirname, './worker.js'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Could not locate MeshVault worker.js. Checked: ${candidates.join(', ')}`
  );
}

const workerModule = await import(`file://${resolveWorkerPath()}`);
const workerEntry = workerModule.default;
const RelayHubClass = workerModule.RelayHub;

function sanitizeShardFilename(shardName) {
  const safe = String(shardName || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!safe || safe.length > 64) {
    throw new Error('Invalid relay shard identifier');
  }
  return `${safe}.sqlite`;
}

function normalizeSqlParam(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

class SqliteShardStorage {
  constructor(dbFilePath) {
    this.db = new DatabaseSync(dbFilePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  }

  exec(sql, ...rawParams) {
    const trimmed = String(sql || '').trim();
    const params = rawParams.map(normalizeSqlParam);

    // Multi-statement DDL blocks (e.g. initSchema) run via db.exec when no params are bound
    if (params.length === 0 && /^(CREATE|PRAGMA|BEGIN|COMMIT|ROLLBACK)/i.test(trimmed)) {
      this.db.exec(trimmed);
      return {
        toArray: () => [],
        one: () => undefined,
        rowsWritten: 0,
      };
    }

    const stmt = this.db.prepare(trimmed);
    const returnsRows = /^(SELECT|WITH|PRAGMA)/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);

    if (returnsRows) {
      const rows = stmt.all(...params);
      return {
        toArray: () => rows,
        one: () => rows[0],
        rowsWritten: 0,
      };
    }

    const info = stmt.run(...params);
    return {
      toArray: () => [],
      one: () => undefined,
      rowsWritten: Number(info.changes || 0),
    };
  }

  close() {
    try {
      this.db.close();
    } catch {
      // Ignore on shutdown
    }
  }
}

class LocalRelayHubNamespace {
  constructor(dataDir, envFactory) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.envFactory = envFactory;
    this.instances = new Map();
  }

  idFromName(name) {
    return String(name);
  }

  get(id) {
    const shardName = String(id);
    if (!this.instances.has(shardName)) {
      const fileName = sanitizeShardFilename(shardName);
      const dbPath = path.resolve(this.dataDir, fileName);
      // Enforce strict directory confinement
      if (!dbPath.startsWith(this.dataDir + path.sep)) {
        throw new Error('Blocked database path outside DATA_DIR');
      }

      const sqlAdapter = new SqliteShardStorage(dbPath);
      const activeSockets = new Set();
      const socketsByTag = new Map();
      let alarmTimer = null;
      let hub = null;

      const ctx = {
        storage: {
          sql: sqlAdapter,
          setAlarm: async (timestampMs) => {
            if (alarmTimer) {
              clearTimeout(alarmTimer);
              alarmTimer = null;
            }
            const delay = Math.max(250, Math.min(2_147_000_000, Number(timestampMs) - Date.now()));
            alarmTimer = setTimeout(() => {
              alarmTimer = null;
              if (hub && typeof hub.alarm === 'function') {
                Promise.resolve(hub.alarm()).catch(() => {});
              }
            }, delay);
            if (typeof alarmTimer.unref === 'function') {
              alarmTimer.unref();
            }
          },
        },
        acceptWebSocket: (ws, tags = []) => {
          activeSockets.add(ws);
          for (const tag of tags) {
            if (!socketsByTag.has(tag)) socketsByTag.set(tag, new Set());
            socketsByTag.get(tag).add(ws);
          }
          ws._onDetach = () => {
            activeSockets.delete(ws);
            for (const tag of tags) {
              const bucket = socketsByTag.get(tag);
              if (bucket) {
                bucket.delete(ws);
                if (bucket.size === 0) socketsByTag.delete(tag);
              }
            }
          };
        },
        getWebSockets: (tag) => {
          if (tag !== undefined) {
            return Array.from(socketsByTag.get(tag) || []);
          }
          return Array.from(activeSockets);
        },
      };

      hub = new RelayHubClass(ctx, this.envFactory());
      this.instances.set(shardName, { hub, sqlAdapter, clearAlarm: () => alarmTimer && clearTimeout(alarmTimer), activeSockets });
    }

    const entry = this.instances.get(shardName);
    return {
      fetch: async (request) => {
        const res = await entry.hub.fetch(request);
        if (res && res.status === 101 && res.webSocket?.__isNodeWsUpgradeClient) {
          res.webSocket.hubInstance = entry.hub;
        }
        return res;
      },
    };
  }

  shutdown() {
    for (const entry of this.instances.values()) {
      entry.clearAlarm();
      for (const ws of entry.activeSockets) {
        try {
          ws.close(1001, 'server_shutdown');
        } catch {
          // Ignore
        }
      }
      entry.sqlAdapter.close();
    }
    this.instances.clear();
  }
}

/* -------------------------------------------------------------------------- */
/*  HTTP & WebSocket Server                                                   */
/* -------------------------------------------------------------------------- */

const MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024; // 2 MB strict cap per request
const MAX_WS_PAYLOAD_BYTES = 512 * 1024; // 512 KB per WebSocket frame

function buildWorkerEnv(namespace) {
  return {
    RELAY_HUB: namespace,
    RELAY_NAME: process.env.RELAY_NAME || 'MeshVault Self-Hosted Relay',
    RELAY_MODE: process.env.RELAY_MODE || 'open',
    RELAY_INVITE_CODE: process.env.RELAY_INVITE_CODE || '',
    RELAY_ADMIN_SECRET: process.env.RELAY_ADMIN_SECRET || '',
    MAILBOX_SHARDS: process.env.MAILBOX_SHARDS || '4',
    VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY || '',
    VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY || '',
    VAPID_SUBJECT: process.env.VAPID_SUBJECT || 'mailto:relay@meshvault.app',
    TURN_POLICY: process.env.TURN_POLICY || '',
    TURN_MONTHLY_CAP_GB: process.env.TURN_MONTHLY_CAP_GB ?? '0',
    CF_TURN_TOKEN_ID: process.env.CF_TURN_TOKEN_ID || '',
    CF_TURN_API_TOKEN: process.env.CF_TURN_API_TOKEN || '',
    CF_ACCOUNT_ID: process.env.CF_ACCOUNT_ID || '',
    CF_ANALYTICS_API_TOKEN: process.env.CF_ANALYTICS_API_TOKEN || '',
    COTURN_URLS: process.env.COTURN_URLS || '',
    COTURN_SECRET: process.env.COTURN_SECRET || '',
  };
}

function buildRequestUrl(req, trustProxy) {
  const forwardedProto = trustProxy
    ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
    : '';
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : 'http';
  const forwardedHost = trustProxy
    ? String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()
    : '';
  const host = forwardedHost || req.headers.host || 'localhost';
  return `${proto}://${host}${req.url || '/'}`;
}

function buildHeadersFromNodeReq(req, trustProxy) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  const remoteIp = req.socket?.remoteAddress || '0.0.0.0';
  if (!trustProxy) {
    // Prevent spoofed proxy headers when exposed directly without a trusted proxy
    headers.set('cf-connecting-ip', remoteIp);
    headers.set('x-forwarded-for', remoteIp);
  } else if (!headers.has('cf-connecting-ip') && !headers.has('x-forwarded-for')) {
    headers.set('x-forwarded-for', remoteIp);
  }
  return headers;
}

function readNodeRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(Object.assign(new Error('payload_too_large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function createNodeRelayServer(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(__dirname, 'data');
  const trustProxy =
    options.trustProxy ??
    String(process.env.TRUST_PROXY || 'true').toLowerCase() !== 'false';

  let workerEnv = null;
  const hubNamespace = new LocalRelayHubNamespace(dataDir, () => workerEnv);
  workerEnv = buildWorkerEnv(hubNamespace);
  if (options.envOverrides) {
    Object.assign(workerEnv, options.envOverrides);
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const requestUrl = buildRequestUrl(req, trustProxy);
      const headers = buildHeadersFromNodeReq(req, trustProxy);

      let body = undefined;
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        body = await readNodeRequestBody(req, MAX_HTTP_BODY_BYTES);
      }

      const webReq = new Request(requestUrl, {
        method,
        headers,
        body: body && body.length > 0 ? body : undefined,
      });

      const webRes = await workerEntry.fetch(webReq, workerEnv);

      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (!webRes.body || method === 'HEAD') {
        res.end();
        return;
      }

      const arrayBuf = await webRes.arrayBuffer();
      res.end(Buffer.from(arrayBuf));
    } catch (err) {
      const status = err?.statusCode === 413 ? 413 : 500;
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(JSON.stringify({ error: status === 413 ? 'payload_too_large' : 'internal_error' }));
    }
  });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const requestUrl = buildRequestUrl(req, trustProxy);
      const headers = buildHeadersFromNodeReq(req, trustProxy);
      const webReq = new Request(requestUrl, { method: 'GET', headers });
      const webRes = await workerEntry.fetch(webReq, workerEnv);

      if (webRes.status !== 101 || !webRes.webSocket?.__isNodeWsUpgradeClient) {
        const bodyText = typeof webRes.text === 'function' ? await webRes.text().catch(() => '') : '';
        const status = Number(webRes.status || 401);
        socket.write(
          `HTTP/1.1 ${status} Unauthorized\r\n` +
            'Content-Type: application/json\r\n' +
            `Content-Length: ${Buffer.byteLength(bodyText)}\r\n` +
            'Connection: close\r\n\r\n' +
            bodyText
        );
        socket.destroy();
        return;
      }

      const { serverEndpoint, hubInstance } = webRes.webSocket;
      wss.handleUpgrade(req, socket, head, (realWs) => {
        serverEndpoint._bindRealWebSocket(
          realWs,
          (msg) => hubInstance.webSocketMessage(serverEndpoint, msg),
          () => hubInstance.webSocketClose(serverEndpoint)
        );
      });
    } catch {
      socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
      socket.destroy();
    }
  });

  return {
    server,
    wss,
    hubNamespace,
    workerEnv,
    close: () =>
      new Promise((resolve) => {
        hubNamespace.shutdown();
        wss.close(() => {
          server.close(() => resolve());
        });
      }),
  };
}

/* -------------------------------------------------------------------------- */
/*  Direct CLI Execution                                                      */
/* -------------------------------------------------------------------------- */

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '0.0.0.0';
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));

  const instance = createNodeRelayServer({ dataDir });

  instance.server.listen(port, host, () => {
    const mode = instance.workerEnv.RELAY_INVITE_CODE
      ? 'invite-only (invite code required)'
      : instance.workerEnv.RELAY_MODE || 'open';

    console.log('');
    console.log('===============================================================');
    console.log(`  MeshVault Relay is running!`);
    console.log('===============================================================');
    console.log(`  Name:       ${instance.workerEnv.RELAY_NAME}`);
    console.log(`  Mode:       ${mode}`);
    console.log(`  Local URL:  http://127.0.0.1:${port}/v1/info`);
    if (process.env.PUBLIC_URL) {
      console.log(`  Public URL: ${process.env.PUBLIC_URL}`);
    }
    console.log(`  Data Dir:   ${dataDir}`);
    console.log('---------------------------------------------------------------');
    console.log('  Remember: MeshVault requires HTTPS (e.g., Tailscale, Caddy,');
    console.log('  Render, Fly.io, or Cloudflare Tunnel) when accessed from phones.');
    console.log('===============================================================');
    console.log('');
  });

  const gracefulExit = async () => {
    console.log('\nShutting down MeshVault Relay cleanly...');
    await instance.close();
    process.exit(0);
  };

  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);
}
