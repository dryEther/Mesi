/// <reference lib="webworker" />

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

const manifestEntries = self.__WB_MANIFEST || [];
const manifestSig = manifestEntries
  .map((entry) => (typeof entry === 'string' ? entry : `${entry.url}:${entry.revision || ''}`))
  .join('|');
let hash = 2166136261;
for (let i = 0; i < manifestSig.length; i++) {
  hash ^= manifestSig.charCodeAt(i);
  hash = Math.imul(hash, 16777619);
}
const CACHE_NAME = `meshvault-v3-${(hash >>> 0).toString(36)}`;

const precacheUrls: string[] = manifestEntries.map((entry) =>
  typeof entry === 'string' ? entry : entry.url
);

self.addEventListener('install', (event) => {
  void self.skipWaiting();
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(precacheUrls);
      } catch {
        // Non-fatal if any individual asset fails during install
      }
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key.startsWith('meshvault-'))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

// Network-first for HTML navigations so PWAs always pick up new builds immediately when online;
// cache-first for hashed immutable static assets; network-only for relay APIs.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never cache federated relay API calls or WebSocket upgrades
  if (url.origin !== self.location.origin || url.pathname.startsWith('/v1/')) {
    return;
  }

  const isNavigation =
    req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html');

  if (isNavigation) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const fresh = await fetch(req, { cache: 'no-cache' });
          if (fresh.ok) {
            void cache.put(req, fresh.clone());
          }
          return fresh;
        } catch {
          const cached =
            (await cache.match(req, { ignoreSearch: true })) ||
            (await cache.match('./index.html'));
          if (cached) return cached;
          throw new Error('Offline and app shell not cached');
        }
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      try {
        const response = await fetch(req);
        if (response.ok && response.type === 'basic') {
          void cache.put(req, response.clone());
        }
        return response;
      } catch {
        const fallback = await cache.match('./index.html');
        if (fallback) return fallback;
        throw new Error('Offline and asset not cached');
      }
    })()
  );
});

/**
 * Zero-Knowledge Web Push Handler (Locked Phone Wakeup)
 * Receives only `{ t: 'msg' | 'call', ts }` — zero plaintext, zero sender names.
 */
self.addEventListener('push', (event) => {
  let wakeType: 'msg' | 'call' = 'msg';
  try {
    const raw = event.data?.text();
    if (raw) {
      const parsed = JSON.parse(raw) as { t?: string };
      if (parsed.t === 'call') wakeType = 'call';
    }
  } catch {
    // Fallback to generic message wake
  }

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      let hasFocusedClient = false;
      for (const client of windowClients) {
        if (client.focused && client.visibilityState === 'visible') {
          hasFocusedClient = true;
        }
        client.postMessage({ type: 'MV_PUSH_WAKE', kind: wakeType });
      }

      // Always show lock-screen notification for incoming calls, or when app is not focused
      if (wakeType === 'call') {
        const options: NotificationOptions & {
          renotify?: boolean;
          vibrate?: number[];
          actions?: Array<{ action: string; title: string }>;
        } = {
          body: 'Tap to answer end-to-end encrypted call',
          icon: './icons/pwa-192x192.png',
          badge: './icons/pwa-192x192.png',
          tag: 'mv-incoming-call',
          requireInteraction: true,
          renotify: true,
          vibrate: [300, 150, 300, 150, 400],
          data: { type: 'call', url: './?wake=call' },
          actions: [
            { action: 'answer', title: 'Open & Answer' },
            { action: 'dismiss', title: 'Dismiss' },
          ],
        };
        await self.registration.showNotification('Incoming Encrypted Call', options);
      } else if (!hasFocusedClient) {
        const options: NotificationOptions & {
          renotify?: boolean;
          vibrate?: number[];
        } = {
          body: 'New post-quantum encrypted message waiting in your vault',
          icon: './icons/pwa-192x192.png',
          badge: './icons/pwa-192x192.png',
          tag: 'mv-new-message',
          renotify: true,
          vibrate: [120, 60, 120],
          data: { type: 'msg', url: './?wake=msg' },
        };
        await self.registration.showNotification('MeshVault', options);
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;

  const data = (event.notification.data || {}) as { type?: string; url?: string };
  const targetUrl = new URL(data.url || './', self.registration.scope).href;

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        if ('focus' in client) {
          await client.focus();
          client.postMessage({
            type: 'MV_NOTIFICATION_CLICK',
            kind: data.type === 'call' ? 'call' : 'msg',
          });
          return;
        }
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});
