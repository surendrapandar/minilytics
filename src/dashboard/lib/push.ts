import { api } from './api';

export type PushEvent = 'payment' | 'renewal' | 'refund';

export interface PushDevice {
  id: string;
  endpoint: string;
  label: string | null;
  events: PushEvent[];
  mutedSites: string[];
  createdAt: number;
  lastOkAt: number | null;
}

/** Where this browser stands. iOS only offers push to an app added to the Home Screen. */
export type PushSupport = 'supported' | 'ios-needs-install' | 'unsupported';

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

export function pushSupport(): PushSupport {
  const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (ok) return 'supported';
  return isIOS() && !isStandalone() ? 'ios-needs-install' : 'unsupported';
}

/** A readable name for this device, e.g. "iPhone · Safari". */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || isIOS() ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${device} · ${isStandalone() ? 'app' : browser}`;
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** The service worker is only registered once someone turns notifications on. */
async function registration() {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) {
    existing.update().catch(() => {});
    return existing;
  }
  return navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

/** This browser's current push subscription, if notifications were turned on here. */
export async function currentEndpoint(): Promise<string | null> {
  if (pushSupport() !== 'supported') return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  return sub?.endpoint ?? null;
}

/** Ask for permission (must run from a click), subscribe this browser and register it with the server. */
export async function enablePush(): Promise<PushDevice> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(permission === 'denied' ? 'denied' : 'dismissed');
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const { publicKey } = await api<{ publicKey: string }>('/api/push/key');
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another key (instance keys reset) can't be reused.
  const current = sub?.options.applicationServerKey;
  if (sub && current && btoa(String.fromCharCode(...new Uint8Array(current))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== publicKey) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  return api<PushDevice>('/api/push/subscriptions', { method: 'POST', json: { ...sub.toJSON(), label: deviceLabel() } });
}

/** Turn notifications off for this browser (the server row goes too). */
export async function disablePush(device: PushDevice | undefined) {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  await sub?.unsubscribe();
  if (device) await api(`/api/push/subscriptions/${device.id}`, { method: 'DELETE' });
}
