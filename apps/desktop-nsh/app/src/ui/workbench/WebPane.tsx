/**
 * In-app browser pane (`WebPane`) for external links and web tabs on desktop.
 *
 * On macOS desktop shell (`nativeWeb`), hosts our dedicated `deskfolk.web` native `WKWebView`
 * component: pre-warmed WebKit XPC pool (0 ms cold-start), real `NSView.setHidden` suspension for
 * background tabs, KVO `estimatedProgress` / SPA URL / live `<title>`, `target="_blank"` &
 * Cmd+Click / middle-click new tabs, pinch & keyboard zoom, native Find in Page, downloads, Web
 * Inspector, and native JS/file dialogs. Falls back cleanly to NSH's `<WebView>` on Windows
 * (WebView2), Linux (WebKitGTK), and headless UI tests.
 */
import {
  cleanup,
  Clipboard,
  colorScheme,
  effect,
  keymap,
  openUrl,
  platform,
  safeArea,
  signal,
  Text,
  untracked,
  View,
  WebView,
  type InputRef,
  type NativeComponentRef,
  type WebViewNavigation,
  type WebViewRef,
} from "nsh";
import { Input } from "nsh/base";
import { nativeWeb } from "../../launch";
import { showToast } from "../../m/toast.svelte.ts";
import {
  formatWebZoom,
  resolveWebAddressInput,
  resolveWebOmniboxInput,
  webUrlLabel,
  webViewUserAgent,
} from "../../m/workbench/external-link-open.ts";
import { setWebTabMeta } from "../../m/workbench/web-tab-meta.svelte.ts";
import { NativeWeb, type NativeWebDownloadEvent, type NativeWebStateEvent } from "../../native";
import { copy } from "../../runtime";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { onGlassCard } from "../glass";
import { preconnectWebUrl } from "../open-web-link";
import { WebFindBar, type WebFindBarHandle } from "./WebFindBar";
import { LeafTabContext } from "./WorkbenchLeaf";

export function WebPane(props: {
  tabId?: string;
  url: string;
  title?: string | null;
  /** `"page"` on a narrow desktop window (shows a Back button to return to the conversation). */
  host?: "pane" | "page";
  onClose?: () => void;
  onNavigate?: (next: { url: string; title: string | null }) => void;
  onOpenNewTab?: (url: string, opts?: { background?: boolean }) => void;
}) {
  const glassCard = onGlassCard();
  const tabCtx = LeafTabContext();
  const t = () => copy().pane;
  const useNative = nativeWeb && platform.os === "macos";

  let web: WebViewRef | null = null;
  let nativeRef: NativeComponentRef | null = null;
  let addressInput: InputRef | null = null;
  let findHandle: WebFindBarHandle | null = null;
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  let progressFadeTimer: ReturnType<typeof setTimeout> | null = null;
  let preconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let lastReportedUrl = props.url;
  let lastReportedTitle: string | null = props.title ?? null;

  /** The URL explicitly requested to load. */
  const loadedSrc = signal(props.url);
  /** The current URL shown in the address bar and used by Copy / Open in browser. */
  const currentUrl = signal(props.url);
  const addressDraft = signal(props.url);
  const addressFocused = signal(false);
  const loading = signal(Boolean(props.url));
  const progress = signal(props.url ? 0.15 : 0);
  const showProgress = signal(Boolean(props.url));
  const canGoBack = signal(false);
  const canGoForward = signal(false);
  const secure = signal(props.url.startsWith("https://"));
  const zoom = signal(1.0);
  const hoverUrl = signal("");
  const errorMessage = signal<string | null>(null);
  const webviewAvailable = signal<boolean | null>(useNative ? true : null);
  const copied = signal(false);

  // Find-in-page state
  const findOpen = signal(false);
  const findQuery = signal("");
  const findActive = signal(0);
  const findTotal = signal(0);

  const isActive = () => (tabCtx ? tabCtx.active() : true);
  const isFocused = () => (tabCtx ? tabCtx.focused() : true);
  const isDark = () => colorScheme() === "dark";

  cleanup(() => {
    if (copyTimer) clearTimeout(copyTimer);
    if (progressFadeTimer) clearTimeout(progressFadeTimer);
    if (preconnectTimer) clearTimeout(preconnectTimer);
  });

  if (!useNative) {
    void WebView.available()
      .then((ok) => webviewAvailable.set(ok))
      .catch(() => webviewAvailable.set(true));
  }

  // Sync loading indicator into transient tab metadata.
  effect(() => {
    if (props.tabId) setWebTabMeta(props.tabId, { loading: loading() });
  });

  // If the tab is retargeted externally to a different URL, load that URL (once via `src` prop).
  effect(() => {
    const incoming = props.url;
    if (incoming && incoming !== lastReportedUrl) {
      lastReportedUrl = incoming;
      lastReportedTitle = props.title ?? null;
      untracked(() => {
        loadedSrc.set(incoming);
        currentUrl.set(incoming);
        if (!addressFocused()) addressDraft.set(incoming);
        startProgress();
        errorMessage.set(null);
      });
    }
  });

  function startProgress(): void {
    if (progressFadeTimer) {
      clearTimeout(progressFadeTimer);
      progressFadeTimer = null;
    }
    loading.set(true);
    progress.set(0.12);
    showProgress.set(true);
  }

  function finishProgress(): void {
    loading.set(false);
    progress.set(1);
    if (progressFadeTimer) clearTimeout(progressFadeTimer);
    progressFadeTimer = setTimeout(() => {
      showProgress.set(false);
      progress.set(0);
      progressFadeTimer = null;
    }, 240);
  }

  function reportNav(nextUrl: string, nextTitle: string | null, persistTitle: boolean): void {
    const urlChanged = nextUrl !== currentUrl();
    currentUrl.set(nextUrl);
    if (urlChanged && !addressFocused()) addressDraft.set(nextUrl);
    if (props.tabId && nextTitle) setWebTabMeta(props.tabId, { title: nextTitle });
    const needPersistUrl = nextUrl !== lastReportedUrl;
    const needPersistTitle = persistTitle && nextTitle !== lastReportedTitle;
    if (needPersistUrl || needPersistTitle) {
      lastReportedUrl = nextUrl;
      if (persistTitle || needPersistUrl) lastReportedTitle = nextTitle;
      props.onNavigate?.({ url: nextUrl, title: lastReportedTitle });
    }
  }

  function applyNativeState(e: NativeWebStateEvent): void {
    canGoBack.set(e.canGoBack);
    canGoForward.set(e.canGoForward);
    secure.set(e.secure);
    if (e.loading) {
      if (progressFadeTimer) {
        clearTimeout(progressFadeTimer);
        progressFadeTimer = null;
      }
      loading.set(true);
      showProgress.set(true);
      progress.set(Math.max(0.12, Math.min(0.95, e.progress)));
    } else if (loading() || showProgress()) {
      finishProgress();
    }
    const nextUrl = e.url?.trim();
    const nextTitle = e.title?.trim() || null;
    if (nextUrl && /^https?:\/\//i.test(nextUrl)) {
      errorMessage.set(null);
      // Persist title to workbench layout once loading finishes (live tab title updates immediately
      // via `webTabMeta` without triggering mid-load layout/localStorage writes).
      reportNav(nextUrl, nextTitle, !e.loading);
    } else if (nextTitle) {
      if (props.tabId) setWebTabMeta(props.tabId, { title: nextTitle });
      if (!e.loading && nextTitle !== lastReportedTitle) {
        lastReportedTitle = nextTitle;
        props.onNavigate?.({ url: currentUrl(), title: lastReportedTitle });
      }
    }
  }

  function applyFallbackNavigation(e: WebViewNavigation): void {
    if (e.loading) startProgress();
    else finishProgress();
    canGoBack.set(e.canGoBack);
    canGoForward.set(e.canGoForward);
    const nextUrl = e.url?.trim();
    const nextTitle = e.title?.trim() || null;
    if (nextUrl && /^https?:\/\//i.test(nextUrl)) {
      secure.set(nextUrl.startsWith("https://"));
      reportNav(nextUrl, nextTitle, !e.loading);
    } else if (nextTitle) {
      if (props.tabId) setWebTabMeta(props.tabId, { title: nextTitle });
      if (!e.loading && nextTitle !== lastReportedTitle) {
        lastReportedTitle = nextTitle;
        props.onNavigate?.({ url: currentUrl(), title: lastReportedTitle });
      }
    }
  }

  function handleDownload(e: NativeWebDownloadEvent): void {
    if (e.state === "started") {
      showToast(t().webDownloadStarted(e.filename));
    } else if (e.state === "finished") {
      showToast(t().webDownloadFinished(e.filename));
    } else if (e.state === "failed") {
      showToast(t().webDownloadFailed(e.filename));
    }
  }

  function focusWeb(): void {
    if (useNative) nativeRef?.command("focus");
  }

  function focusAddress(): void {
    addressInput?.focus();
    const len = addressDraft().length;
    if (len > 0) addressInput?.setSelection(0, len);
  }

  function submitAddress(): void {
    const target = resolveWebOmniboxInput(addressDraft());
    if (!target) {
      addressDraft.set(currentUrl());
      return;
    }
    errorMessage.set(null);
    hoverUrl.set("");
    lastReportedUrl = target;
    lastReportedTitle = null;
    currentUrl.set(target);
    addressDraft.set(target);
    secure.set(target.startsWith("https://"));
    if (props.tabId) setWebTabMeta(props.tabId, { favicon: null, title: null });
    startProgress();
    if (useNative) {
      // Never fire both `loadedSrc.set(target)` and `command("load")` for a new URL — doing both
      // cancels the first request mid-TLS and restarts navigation from scratch.
      if (target === loadedSrc()) {
        nativeRef?.command("load", { url: target });
      } else {
        loadedSrc.set(target);
      }
      addressInput?.blur();
      focusWeb();
    } else {
      if (target === loadedSrc() && web) web.reload();
      else loadedSrc.set(target);
    }
    props.onNavigate?.({ url: target, title: null });
  }

  function goBack(): void {
    if (!canGoBack()) return;
    if (useNative) nativeRef?.command("goBack");
    else web?.goBack();
  }

  function goForward(): void {
    if (!canGoForward()) return;
    if (useNative) nativeRef?.command("goForward");
    else web?.goForward();
  }

  function reloadPage(hard = false): void {
    if (!loadedSrc()) return;
    errorMessage.set(null);
    startProgress();
    if (useNative) nativeRef?.command("reload", { hard });
    else web?.reload();
  }

  function stopPage(): void {
    if (useNative) nativeRef?.command("stopLoading");
    else web?.stopLoading();
    finishProgress();
  }

  function openFind(): void {
    if (!useNative || !loadedSrc()) return;
    if (findOpen()) {
      findHandle?.focus();
      return;
    }
    findOpen.set(true);
  }

  function closeFind(): void {
    findOpen.set(false);
    findQuery.set("");
    findActive.set(0);
    findTotal.set(0);
    nativeRef?.command("clearFind");
    focusWeb();
  }

  function runFind(query: string, backwards: boolean): void {
    findQuery.set(query);
    if (!query) {
      findActive.set(0);
      findTotal.set(0);
      nativeRef?.command("clearFind");
      return;
    }
    nativeRef?.command("find", { query, backwards, caseSensitive: false });
  }

  function openInBrowser(): void {
    const url = currentUrl();
    if (url) void openUrl(url).catch(() => undefined);
  }

  function copyLink(): void {
    const url = currentUrl();
    if (!url) return;
    void Clipboard.writeText(url).catch(() => undefined);
    copied.set(true);
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.set(false);
      copyTimer = null;
    }, 1800);
  }

  // Chrome-grade keyboard shortcuts, active only when this web tab is visible and its pane focused.
  effect(() => {
    if (!isActive() || !isFocused()) return;
    const unbinds: Array<() => void> = [];
    const bind = (chord: string, fn: () => void) => {
      try {
        unbinds.push(keymap.bind(chord, fn, { when: "always" }));
      } catch {
        // Platform does not allow binding this chord.
      }
    };
    bind("mod+l", focusAddress);
    bind("mod+r", () => reloadPage(false));
    bind("mod+shift+r", () => reloadPage(true));
    bind("mod+[", goBack);
    bind("mod+]", goForward);
    if (useNative) {
      bind("mod+f", openFind);
      bind("mod+=", () => nativeRef?.command("zoomIn"));
      bind("mod+shift+=", () => nativeRef?.command("zoomIn"));
      bind("mod+-", () => nativeRef?.command("zoomOut"));
      bind("mod+0", () => nativeRef?.command("zoomReset"));
      bind("mod+alt+i", () => nativeRef?.command("inspect"));
    }
    cleanup(() => {
      for (const off of unbinds) off();
    });
  });

  // Bind Find next/prev only while the Find bar is open.
  effect(() => {
    if (!isActive() || !isFocused() || !findOpen()) return;
    const unbinds: Array<() => void> = [];
    const bind = (chord: string, fn: () => void) => {
      try {
        unbinds.push(keymap.bind(chord, fn, { when: "always" }));
      } catch {}
    };
    bind("mod+g", () => {
      if (findQuery()) runFind(findQuery(), false);
    });
    bind("mod+shift+g", () => {
      if (findQuery()) runFind(findQuery(), true);
    });
    cleanup(() => {
      for (const off of unbinds) off();
    });
  });

  // Bind Escape ONLY when we have our own UI to dismiss or a load to stop, so Escape inside web
  // pages (modals, fullscreen video, editors) passes straight through untouched.
  effect(() => {
    if (!isActive() || !isFocused()) return;
    const handleAddr = addressFocused();
    const handleFind = findOpen();
    const handleStop = loading();
    if (!handleAddr && !handleFind && !handleStop) return;
    let off: (() => void) | null = null;
    try {
      off = keymap.bind(
        "escape",
        () => {
          if (addressFocused()) {
            addressDraft.set(currentUrl());
            addressInput?.blur();
            focusWeb();
          } else if (findOpen()) {
            closeFind();
          } else if (loading()) {
            stopPage();
          }
        },
        { when: "always" },
      );
    } catch {}
    cleanup(() => off?.());
  });

  const isPage = () => props.host === "page";
  const isHttpInsecure = () => {
    const u = currentUrl();
    return Boolean(u && /^http:\/\//i.test(u) && !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(u));
  };
  const zoomChanged = () => Math.abs(zoom() - 1.0) > 0.01;

  return (
    <View testID="web-pane" class={`flex-1 min-h-0 min-w-0 flex-col ${glassCard() ? "" : "bg-pane"}`}>
      <View
        testID="web-pane-toolbar"
        class={`relative flex-row items-center gap-[4px] px-2 py-[5px] border-b border-line shrink-0 ${glassCard() ? "" : "bg-pane"}`}
        style={isPage() ? { paddingTop: 5 + safeArea().top } : undefined}
      >
        <If when={isPage() && props.onClose}>
          <IconButton testID="web-pane-close" icon="chevron-left" size="sm" label={copy().common.back} onPress={() => props.onClose?.()} />
        </If>
        <IconButton
          testID="web-pane-back"
          icon="arrow-left"
          size="sm"
          label={t().webBack}
          disabled={!canGoBack()}
          onPress={goBack}
        />
        <IconButton
          testID="web-pane-forward"
          icon="arrow-right"
          size="sm"
          label={t().webForward}
          disabled={!canGoForward()}
          onPress={goForward}
        />
        <IconButton
          testID="web-pane-reload"
          icon={loading() ? "x" : "refresh"}
          size="sm"
          label={loading() ? t().webStop : t().webReload}
          disabled={!loadedSrc()}
          onPress={() => {
            if (loading()) stopPage();
            else reloadPage(false);
          }}
        />
        <View class="flex-1 min-w-0 mx-[4px] flex-row items-center h-[28px] px-[8px] gap-[6px] rounded-(--radius-control-sm) bg-chip border border-chip-line">
          <View accessible={false} class="shrink-0 opacity-65">
            <Icon
              name={currentUrl() ? (isHttpInsecure() ? "alert-triangle" : secure() ? "lock" : "globe") : "search"}
              size={12}
              class={isHttpInsecure() ? "tint-danger" : "tint-ink-muted"}
            />
          </View>
          <View class="flex-1 min-w-0">
            <Input
              ref={(node) => {
                addressInput = node;
              }}
              testID="web-pane-address"
              value={addressDraft()}
              onChange={(e) => {
                const v = e.value;
                addressDraft.set(v);
                if (useNative) {
                  if (preconnectTimer) clearTimeout(preconnectTimer);
                  preconnectTimer = setTimeout(() => {
                    preconnectTimer = null;
                    const candidate = resolveWebAddressInput(v);
                    if (candidate) preconnectWebUrl(candidate);
                  }, 150);
                }
              }}
              onFocus={() => addressFocused.set(true)}
              onBlur={() => addressFocused.set(false)}
              onSubmit={submitAddress}
              submitBehavior="submit"
              autoFocus={!props.url}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={t().webAddressPlaceholder}
              accessibilityLabel={t().webAddressLabel}
              class="h-[26px] text-[12px] text-ink"
            />
          </View>
          <If when={useNative && zoomChanged()}>
            <View
              testID="web-pane-zoom"
              role="button"
              accessibilityLabel={t().webZoomReset}
              onPress={() => nativeRef?.command("zoomReset")}
              class="shrink-0 cursor-pointer px-[6px] py-[2px] rounded-[4px] bg-pane border border-line hover:bg-chip"
            >
              <Text class="text-[11px] font-mono text-ink-muted">{formatWebZoom(zoom())}</Text>
            </View>
          </If>
        </View>
        <IconButton
          testID="web-pane-copy"
          icon={copied() ? "check" : "copy"}
          size="sm"
          label={copied() ? t().webUrlCopied : t().webCopyUrl}
          disabled={!currentUrl()}
          onPress={copyLink}
        />
        <IconButton
          testID="web-pane-open-browser"
          icon="external"
          size="sm"
          label={t().webOpenBrowser}
          disabled={!currentUrl()}
          onPress={openInBrowser}
        />

        {/* Smooth Chrome/Safari-style progress bar flush along the bottom edge (zero layout shift). */}
        <If when={showProgress() && Boolean(loadedSrc()) && webviewAvailable() !== false && !errorMessage()}>
          <View
            testID="web-pane-loading"
            accessible={false}
            class="absolute left-0 right-0 bottom-0 h-[2px] overflow-hidden"
            style={{ pointerEvents: "none" }}
          >
            <View
              class="h-full bg-brand"
              style={{
                width: `${Math.round(Math.max(0.08, Math.min(1, progress())) * 100)}%`,
                opacity: loading() ? 0.9 : 0,
              }}
            />
          </View>
        </If>
      </View>

      <If
        when={webviewAvailable() !== false}
        else={
          <View testID="web-pane-unavailable" class="flex-1 min-h-0 items-center justify-center p-6 gap-3">
            <View class="w-[40px] h-[40px] rounded-full bg-chip items-center justify-center">
              <Icon name="globe" size={20} class="tint-ink-muted" />
            </View>
            <Text class="text-[13px] text-ink-muted text-center max-w-[340px]">{t().webUnavailable}</Text>
            <If when={currentUrl()}>
              {(u) => (
                <>
                  <Text class="text-[12px] font-mono text-ink-muted line-clamp-1 max-w-[360px]">{webUrlLabel(u())}</Text>
                  <Button size="sm" variant="primary" icon="external" testID="web-pane-fallback-browser" onPress={openInBrowser}>
                    {t().webOpenBrowser}
                  </Button>
                </>
              )}
            </If>
          </View>
        }
      >
        <If
          when={loadedSrc()}
          else={
            <View testID="web-pane-empty" class="flex-1 min-h-0 items-center justify-center p-6 gap-3">
              <View class="w-[44px] h-[44px] rounded-full bg-chip items-center justify-center">
                <Icon name="globe" size={20} class="tint-ink-muted" />
              </View>
              <Text class="text-[14px] font-semibold text-ink">{t().newWeb}</Text>
              <Text class="text-[12px] text-ink-muted text-center max-w-[320px]">{t().webEmptyHint}</Text>
            </View>
          }
        >
          {(src) => (
            <View class="relative flex-1 min-h-0 min-w-0">
              <If
                when={useNative}
                else={
                  <WebView
                    testID="web-pane-webview"
                    src={src()}
                    userAgent={webViewUserAgent(platform.os)}
                    accessibilityLabel={props.title || webUrlLabel(currentUrl())}
                    desktop={{ allowsBackForwardNavigationGestures: true }}
                    onLoadStart={(e) => {
                      errorMessage.set(null);
                      applyFallbackNavigation(e);
                    }}
                    onLoad={(e) => {
                      errorMessage.set(null);
                      applyFallbackNavigation(e);
                    }}
                    onNavigationStateChange={(e) => applyFallbackNavigation(e)}
                    onError={(e) => {
                      finishProgress();
                      if (e.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
                        webviewAvailable.set(false);
                        return;
                      }
                      // Ignore cancelled navigation errors (redirects, rapid clicks, Stop).
                      if (e.message && /\bcancelled\b/i.test(e.message)) return;
                      errorMessage.set(e.message || t().webLoadError);
                    }}
                    ref={(node) => {
                      web = node;
                    }}
                    class="flex-1 w-full h-full"
                  />
                }
              >
                <NativeWeb
                  testID="web-pane-webview"
                  src={src()}
                  active={isActive()}
                  dark={isDark()}
                  userAgent={webViewUserAgent(platform.os)}
                  accessibilityLabel={props.title || webUrlLabel(currentUrl())}
                  onState={applyNativeState}
                  onFavicon={(e) => {
                    if (props.tabId && e.url) setWebTabMeta(props.tabId, { favicon: e.url });
                  }}
                  onHover={(e) => hoverUrl.set(e.url || "")}
                  onNewTab={(e) => {
                    if (!e.url) return;
                    if (props.onOpenNewTab) {
                      props.onOpenNewTab(e.url, { background: e.background });
                    } else {
                      // Narrow page host has no tab bar: navigate in place.
                      errorMessage.set(null);
                      lastReportedUrl = e.url;
                      lastReportedTitle = null;
                      currentUrl.set(e.url);
                      addressDraft.set(e.url);
                      startProgress();
                      nativeRef?.command("load", { url: e.url });
                    }
                  }}
                  onZoom={(e) => zoom.set(e.level || 1.0)}
                  onFindResult={(e) => {
                    findActive.set(e.activeMatch);
                    findTotal.set(e.totalMatches);
                  }}
                  onDownload={handleDownload}
                  onError={(e) => {
                    finishProgress();
                    errorMessage.set(e.message || t().webLoadError);
                  }}
                  ref={(node) => {
                    nativeRef = node;
                  }}
                  class="flex-1 w-full h-full"
                />
              </If>

              {/* Floating Chrome-style Find-in-Page bar. */}
              <If when={findOpen()}>
                <WebFindBar
                  query={findQuery()}
                  activeMatch={findActive()}
                  totalMatches={findTotal()}
                  onQueryChange={(q) => runFind(q, false)}
                  onFindNext={() => {
                    if (findQuery()) runFind(findQuery(), false);
                  }}
                  onFindPrev={() => {
                    if (findQuery()) runFind(findQuery(), true);
                  }}
                  onClose={closeFind}
                  onHandle={(h) => {
                    findHandle = h;
                  }}
                />
              </If>

              {/* Chrome-style bottom-left hovered link preview bubble. */}
              <If when={hoverUrl() && !errorMessage()}>
                {(url) => (
                  <View
                    testID="web-pane-hover"
                    accessible={false}
                    class="absolute left-0 bottom-0 max-w-[75%] px-[8px] py-[3px] rounded-tr-[6px] bg-pane border-t border-r border-line"
                    style={{ zIndex: 20, pointerEvents: "none" }}
                  >
                    <Text class="text-[11px] text-ink-muted line-clamp-1">{url()}</Text>
                  </View>
                )}
              </If>

              <If when={errorMessage()}>
                {(msg) => (
                  <View testID="web-pane-error" class="absolute inset-0 bg-pane items-center justify-center p-6 gap-3" style={{ zIndex: 30 }}>
                    <View class="w-[40px] h-[40px] rounded-full bg-chip items-center justify-center">
                      <Icon name="alert-circle" size={20} class="tint-ink-muted" />
                    </View>
                    <Text class="text-[14px] font-semibold text-ink">{t().webLoadError}</Text>
                    <Text class="text-[12px] text-ink-muted text-center max-w-[360px]">{msg()}</Text>
                    <View class="flex-row items-center gap-2 mt-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="refresh"
                        testID="web-pane-retry"
                        onPress={() => reloadPage(false)}
                      >
                        {t().webReload}
                      </Button>
                      <Button size="sm" variant="primary" icon="external" testID="web-pane-error-browser" onPress={openInBrowser}>
                        {t().webOpenBrowser}
                      </Button>
                    </View>
                  </View>
                )}
              </If>
            </View>
          )}
        </If>
      </If>
    </View>
  );
}
