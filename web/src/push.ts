import { api, MOCK } from "./api";
import { tr } from "./i18n";
import { shouldShowInstallGuide } from "./install/should-show";
import { getMe } from "./me-store";
import { updatePrefsCache } from "./queries";

/** Web Push client: permission → service-worker subscription → server. Server side: /api/push/* (shared/types.ts). */

export type PushStatus =
  | "unsupported" // no Push API on this device/browser
  | "needs-install" // iOS Safari: push only works from the installed Home-Screen app
  | "denied" // the person said no in the system dialog; only the system settings can undo that
  | "off"
  | "on";

const MOCK_KEY = "yaren.mockPush";

/** Running as the installed PWA (iOS `navigator.standalone` or the display-mode media query). */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  return typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
}

export function pushSupported(): boolean {
  if (MOCK) return true;
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function mockOn(): boolean {
  try {
    return localStorage.getItem(MOCK_KEY) === "1";
  } catch {
    return false;
  }
}
function setMockOn(on: boolean): void {
  try {
    localStorage.setItem(MOCK_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
}

async function writeNotificationPref(notifications: boolean): Promise<void> {
  const prefs = await api.updatePrefs({ notifications });
  const me = getMe();
  if (me) updatePrefsCache(me.id, prefs);
}

/** Registration of our service worker, or null when none becomes ready (dev server, first load). */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing?.active) return existing;
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((r) => window.setTimeout(() => r(null), 4000)),
  ]);
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Where this device stands right now. */
export async function pushStatus(): Promise<PushStatus> {
  if (MOCK) return mockOn() ? "on" : "off";
  if (!pushSupported()) return shouldShowInstallGuide() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission !== "granted") return "off";
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  return sub ? "on" : "off";
}

/** Ask for permission (must run inside a tap), subscribe, tell the server, remember the choice. */
export async function enablePush(): Promise<PushStatus> {
  if (MOCK) {
    await api.pushSubscribe({ endpoint: `mock://push/${crypto.randomUUID()}`, keys: { p256dh: "mock", auth: "mock" } });
    setMockOn(true);
    await writeNotificationPref(true);
    return "on";
  }
  if (!pushSupported()) throw new Error(tr({ de: "Dieses Gerät kann keine Mitteilungen empfangen.", en: "This device can't receive notifications.", tr: "Bu cihaz bildirim alamıyor." }));
  const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (permission !== "granted") return "denied";
  const reg = await registration();
  if (!reg) throw new Error(tr({ de: "Die App ist noch nicht bereit. Lade sie neu und versuch es nochmal.", en: "The app isn't ready yet. Reload it and try again.", tr: "Uygulama henüz hazır değil. Yenile ve tekrar dene." }));
  const publicKey = await api.pushKey();
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  await api.pushSubscribe(sub.toJSON());
  await writeNotificationPref(true);
  return "on";
}

/** Unsubscribe this device and tell the server. */
export async function disablePush(): Promise<void> {
  if (MOCK) {
    setMockOn(false);
    await api.pushUnsubscribe("mock://push");
    await writeNotificationPref(false);
    return;
  }
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    const endpoint = sub.endpoint;
    await sub.unsubscribe();
    await api.pushUnsubscribe(endpoint);
  }
  await writeNotificationPref(false);
}

/** Silent repair on app start: permission is granted and the person wants notifications, but this device
 *  lost its subscription (browser cleanup, new service worker) → subscribe again without a prompt. */
export async function syncPush(wanted: boolean): Promise<void> {
  if (MOCK || !wanted || !pushSupported() || Notification.permission !== "granted") return;
  try {
    const reg = await registration();
    if (!reg) return;
    const existing = await reg.pushManager.getSubscription();
    const sub =
      existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(await api.pushKey()) }));
    await api.pushSubscribe(sub.toJSON());
  } catch {
    /* best effort; Settings shows the real state */
  }
}
