import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

export type UpdateCheckStatus = 'idle' | 'up-to-date' | 'update-available' | 'error';

const AUTO_CHECK_INTERVAL_MS = 15 * 60 * 1000; // Check every 15 minutes

/**
 * Manages PWA Service Worker update detection and zero-data-loss one-click updates.
 *
 * - Automatically checks for new deployments on launch, every 15 minutes,
 *   when returning to the app (visibilitychange), and when regaining network.
 * - Never touches IndexedDB (`MeshVaultDB`), so all identity keys, contacts,
 *   devices, messages, and files remain completely intact across updates.
 */
export function usePWAUpdate() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [checkStatus, setCheckStatus] = useState<UpdateCheckStatus>('idle');

  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const updateFnRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    let intervalId: number | null = null;
    let refreshing = false;

    const handleControllerChange = () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
    }

    const updateSW = registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        registrationRef.current = registration;

        // If a waiting worker already exists when the app opens, flag immediately
        if (registration.waiting) {
          setUpdateAvailable(true);
          setCheckStatus('update-available');
        }

        // Periodic background check for newly deployed versions
        intervalId = window.setInterval(() => {
          if (navigator.onLine) {
            void registration.update().catch(() => {});
          }
        }, AUTO_CHECK_INTERVAL_MS);
      },
      onNeedRefresh() {
        setUpdateAvailable(true);
        setDismissed(false);
        setCheckStatus('update-available');
        setLastCheckedAt(Date.now());
      },
      onRegisterError() {
        // Ignore in restricted preview iframes without SW support
      },
    });

    updateFnRef.current = updateSW;

    const triggerPassiveCheck = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void registrationRef.current?.update().catch(() => {});
      }
    };

    document.addEventListener('visibilitychange', triggerPassiveCheck);
    window.addEventListener('online', triggerPassiveCheck);

    return () => {
      if (intervalId !== null) window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', triggerPassiveCheck);
      window.removeEventListener('online', triggerPassiveCheck);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      }
    };
  }, []);

  const checkForUpdate = useCallback(async () => {
    setChecking(true);
    try {
      const reg =
        registrationRef.current ??
        ('serviceWorker' in navigator
          ? (await navigator.serviceWorker.getRegistration()) ?? null
          : null);

      if (!reg) {
        setCheckStatus('up-to-date');
        setLastCheckedAt(Date.now());
        return;
      }

      registrationRef.current = reg;
      await reg.update();

      // Give a newly discovered installing worker a brief moment to settle
      if (reg.installing) {
        await new Promise<void>((resolve) => {
          const sw = reg.installing;
          if (!sw) return resolve();
          const onState = () => {
            if (sw.state === 'installed' || sw.state === 'redundant') {
              sw.removeEventListener('statechange', onState);
              resolve();
            }
          };
          sw.addEventListener('statechange', onState);
          window.setTimeout(resolve, 4000);
        });
      }

      setLastCheckedAt(Date.now());
      if (reg.waiting) {
        setUpdateAvailable(true);
        setDismissed(false);
        setCheckStatus('update-available');
      } else {
        setCheckStatus('up-to-date');
      }
    } catch {
      setCheckStatus('error');
    } finally {
      setChecking(false);
    }
  }, []);

  const applyUpdate = useCallback(async () => {
    if (updating) return;
    setUpdating(true);
    try {
      if (updateFnRef.current) {
        await updateFnRef.current(true);
      } else if (registrationRef.current?.waiting) {
        registrationRef.current.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      // Safety fallback reload if controllerchange doesn't fire within 1.5s
      window.setTimeout(() => {
        window.location.reload();
      }, 1500);
    } catch {
      window.location.reload();
    }
  }, [updating]);

  const dismissPrompt = useCallback(() => {
    setDismissed(true);
  }, []);

  return {
    updateAvailable,
    showBanner: updateAvailable && !dismissed,
    checking,
    updating,
    lastCheckedAt,
    checkStatus,
    checkForUpdate,
    applyUpdate,
    dismissPrompt,
  };
}
