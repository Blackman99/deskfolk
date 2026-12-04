/**
 * Opens an external `http://` or `https://` link from conversation output:
 * - On desktop when Settings › Behavior › External links is `"webview"` (the default), immediately
 *   starts loading the URL in a pre-warmed `WKWebView` (macOS native shell) in parallel with
 *   opening the workbench tab (`runtime.openWeb`).
 * - Otherwise (when set to `"browser"`, or on the phone/hosted web build), hands it to the system
 *   default browser via NSH's `openUrl`.
 *
 * Also exposes `preconnectWebUrl` so link hover and omnibox typing warm DNS + TCP + TLS + HTTP/2·3
 * inside WebKit's Networking process before the user clicks.
 */
import { host, openUrl, platform } from "nsh";
import { nativeWeb } from "../launch";
import { normalizeWebUrl } from "../m/workbench/external-link-open.ts";
import { externalLinkOpen } from "../m/workbench/external-link-open-store.svelte.ts";
import { runtime } from "../runtime";

const preconnectedOrigins = new Map<string, number>();
const PRECONNECT_TTL_MS = 25_000;

function canUseNativeWebHost(): boolean {
  return nativeWeb && platform.os === "macos" && !runtime.hosted && host.available();
}

/** Warms DNS + TCP + TLS for `rawUrl`'s origin inside macOS WebKit's Networking process. */
export function preconnectWebUrl(rawUrl: string): void {
  if (!canUseNativeWebHost() || externalLinkOpen.mode !== "webview") return;
  const url = normalizeWebUrl(rawUrl);
  if (!url) return;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return;
  }
  const now = Date.now();
  const prev = preconnectedOrigins.get(origin);
  if (prev !== undefined && now - prev < PRECONNECT_TTL_MS) return;
  if (preconnectedOrigins.size > 128) {
    for (const [k, ts] of preconnectedOrigins) {
      if (now - ts >= PRECONNECT_TTL_MS) preconnectedOrigins.delete(k);
    }
  }
  preconnectedOrigins.set(origin, now);
  void host.call("shell.web.preconnect", { url: origin }).catch(() => undefined);
}

/** Starts loading `url` in a pre-warmed spare `WKWebView` before the workbench tab finishes mounting. */
export function startPreloadWebUrl(url: string): void {
  if (!canUseNativeWebHost()) return;
  void host.call("shell.web.startLoad", { url }).catch(() => undefined);
}

export function openWebLinkInBrowser(rawUrl: string): void {
  const url = normalizeWebUrl(rawUrl);
  if (!url) return;
  void openUrl(url).catch(() => undefined);
}

export function openWebLink(rawUrl: string): void {
  const url = normalizeWebUrl(rawUrl);
  if (!url) return;
  if (platform.desktop && !runtime.hosted && externalLinkOpen.mode === "webview") {
    startPreloadWebUrl(url);
    runtime.openWeb(url);
    return;
  }
  void openUrl(url).catch(() => undefined);
}
