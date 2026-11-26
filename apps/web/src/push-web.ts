/**
 * Web Push in the browser: with the person's permission the browser gets an address from its push
 * service, the server keeps it, and a task's reminder then arrives also when no page is open (the
 * service worker, sw.js, shows it). Only works where the server has VAPID keys.
 */
import type { ApiClient } from "../../mobile/src/sync/api";
import { ApiError } from "../../mobile/src/sync/api";

export type PushState = "unsupported" | "unavailable" | "off" | "on" | "denied";

export const pushSupported = () =>
  typeof Notification !== "undefined" && "serviceWorker" in navigator && "PushManager" in window;

function keyBytes(base64Url: string): Uint8Array {
  const pad = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const raw = atob((base64Url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function current(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  try {
    return (await current()) ? "on" : "off";
  } catch {
    return "off";
  }
}

/** Subscribes this browser; "unavailable" when the server has no Web Push. */
export async function enablePush(api: ApiClient): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  let key: string;
  try {
    key = (await api.request<{ public_key: string }>("GET", "/v1/push")).public_key;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return "unavailable";
    throw e;
  }
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(key) as BufferSource,
    }));
  const json = sub.toJSON();
  await api.request("PUT", "/v1/push/subscription", {
    body: {
      endpoint: sub.endpoint,
      keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  });
  return "on";
}

export async function disablePush(api: ApiClient): Promise<PushState> {
  const sub = await current();
  if (sub) {
    await api
      .request("POST", "/v1/push/unsubscribe", { body: { endpoint: sub.endpoint } })
      .catch(() => undefined);
    await sub.unsubscribe();
  }
  return "off";
}
