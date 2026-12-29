import type { LocalDeviceSecrets } from '../types/protocol';
import {
  registerPushSubscriptionOnRelay,
  unregisterPushSubscriptionOnRelay,
} from './relayClient';

export type PushSupportState =
  | 'supported'
  | 'unsupported'
  | 'ios-needs-install'
  | 'denied';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function getPushSupportState(isStandalone: boolean, isIOS: boolean): PushSupportState {
  if (typeof window === 'undefined') return 'unsupported';
  if (isIOS && !isStandalone) return 'ios-needs-install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  return 'supported';
}

export async function enableWebPushForDevice(params: {
  homeRelayUrl: string;
  device: LocalDeviceSecrets;
  vapidPublicKey: string | null;
}): Promise<{ enabled: boolean; reason?: string }> {
  const { homeRelayUrl, device, vapidPublicKey } = params;
  if (!vapidPublicKey) {
    return {
      enabled: false,
      reason: 'Your Home Relay does not have VAPID push keys configured yet.',
    };
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return {
      enabled: false,
      reason: 'Web Push is not supported in this browser context. Install MeshVault to your Home Screen first.',
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      enabled: false,
      reason: 'Notification permission was denied in browser settings.',
    };
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  }

  await registerPushSubscriptionOnRelay(homeRelayUrl, device, sub.toJSON());
  return { enabled: true };
}

export async function disableWebPushForDevice(
  homeRelayUrl: string,
  device: LocalDeviceSecrets
): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) await sub.unsubscribe();
    }
  } catch {
    // Ignore local unsubscribe failures
  }
  await unregisterPushSubscriptionOnRelay(homeRelayUrl, device).catch(() => {});
}
