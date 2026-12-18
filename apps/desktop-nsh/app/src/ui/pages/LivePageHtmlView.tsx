/**
 * Dedicated isolated host for opt-in `.html` live pages (ADR 0120, Stage 5).
 *
 * Security invariants:
 * - Gated at render time on `props.enabled` (`settings.live_page_html_enabled === true`).
 * - Renders `<WebView>` ONLY on local macOS desktop; phone, remote web, Windows, and Linux show a
 *   clean degradation notice without mounting `<WebView>`.
 * - Enforces `LIVE_PAGE_LIMITS.maxHtmlBytes` on every load/reload.
 * - Uses `buildIsolatedLivePageHtml` (strict offline CSP at byte 0) + `incognito` + `allowNavigation={[]}`.
 * - Zero host bridge (`onMessage`, `injectedJavaScript*`, `baseUrl`, `onDownload` are all omitted).
 * - App-drawn header always shows the filename and session source; never reads or displays `<title>`.
 */
import { cleanup, colorScheme, computed, effect, platform, signal, Text, untracked, View, WebView } from "nsh";
import { LIVE_PAGE_LIMITS } from "@real-bot/protocol";
import { formatFileSize } from "../../m/chat/attachments.ts";
import type { MessengerApi } from "../../m/messenger-api.ts";
import { buildIsolatedLivePageHtml } from "../../m/pages/livepage-html.ts";
import { baseName } from "../../m/paths.ts";
import { copy } from "../../runtime";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { tip } from "../tip";
import { LivePagePaneHead } from "./LivePagePaneHead";

export type LivePageHeadActions = {
  sessionName: string;
  canEnd: boolean;
  onOpenSession: () => void;
  onEnd: () => void;
};

const POLL_MS = 3000;

export function LivePageHtmlView(props: {
  path: string;
  sessionId: string | null;
  sessionName?: string | null;
  api: MessengerApi | null;
  enabled: boolean;
  /** True when mounted as a full-screen phone/narrow sheet (draws a Back button in the header). */
  sheet?: boolean;
  /** Source session & End bar for an agent-presented page when hosted in a phone/narrow sheet. */
  livePageHead?: LivePageHeadActions | null;
  onClose?: () => void;
}) {
  const lp = () => copy().livepage;
  const filename = () => baseName(props.path) || props.path;
  const canRenderHere = () => platform.os === "macos" && props.api?.kind === "local";

  const rawHtml = signal<string | null>(null);
  const loading = signal(false);
  const errorKind = signal<null | "missing" | "too_large" | "failed">(null);
  const actualBytes = signal(0);
  const buildId = signal(0);
  let lastEtag: string | null = null;
  let loadSeq = 0;

  async function loadOnce(initial: boolean): Promise<void> {
    const api = props.api;
    if (!api || !props.enabled || !canRenderHere()) return;
    const seq = ++loadSeq;
    if (initial) {
      loading.set(true);
      errorKind.set(null);
    }
    try {
      const blob = await api.getWorkspaceFileBlob(props.path);
      if (seq !== loadSeq) return;
      actualBytes.set(blob.size);
      if (blob.size > LIVE_PAGE_LIMITS.maxHtmlBytes) {
        rawHtml.set(null);
        errorKind.set("too_large");
        loading.set(false);
        return;
      }
      const text = await blob.text();
      if (seq !== loadSeq) return;
      rawHtml.set(text);
      errorKind.set(null);
      buildId.set(untracked(buildId) + 1);
      loading.set(false);
      try {
        const st = await api.fileStat({ path: props.path });
        if (seq === loadSeq) lastEtag = st.etag;
      } catch {
        // Optional stat for polling
      }
    } catch {
      if (seq !== loadSeq) return;
      loading.set(false);
      if (initial) {
        rawHtml.set(null);
        errorKind.set("missing");
      }
    }
  }

  effect(() => {
    const path = props.path;
    const active = props.enabled && canRenderHere() && Boolean(props.api);
    void path;
    if (!active) {
      untracked(() => {
        rawHtml.set(null);
        loading.set(false);
        errorKind.set(null);
        lastEtag = null;
      });
      return;
    }
    void loadOnce(true);
    const timer = setInterval(() => {
      const api = props.api;
      if (!api || !props.enabled || !canRenderHere()) return;
      void api
        .fileStat({ path })
        .then((st) => {
          if (lastEtag !== null && st.etag === lastEtag) return;
          lastEtag = st.etag;
          void loadOnce(false);
        })
        .catch(() => undefined);
    }, POLL_MS);
    cleanup(() => {
      clearInterval(timer);
    });
  });

  const isolated = computed(() => {
    const src = rawHtml();
    if (src === null) return null;
    const scheme = colorScheme() === "dark" ? "dark" : "light";
    return {
      key: `${buildId()}:${scheme}`,
      html: buildIsolatedLivePageHtml(src, scheme),
    };
  });

  const notice = (testID: string, title: string, desc: string) => (
    <View testID={testID} class="flex-1 items-center justify-center p-6">
      <View class="max-w-[420px] items-center gap-2 p-5 rounded-(--radius-lg) border border-line bg-muted/60">
        <Icon name="shield" size={24} class="tint-ink-muted" />
        <Text class="text-[14px] font-semibold text-ink text-center">{title}</Text>
        <Text class="text-[13px] text-ink-muted text-center leading-[1.5]">{desc}</Text>
        <Text class="text-[11px] font-mono text-ink-muted text-center mt-1">{props.path}</Text>
      </View>
    </View>
  );

  return (
    <View testID="livepage-html-root" class="flex-1 min-h-0 min-w-0 bg-pane">
      {/* App-owned header: always displays filename & session source, never trusting page <title>. */}
      <View
        testID="livepage-html-header"
        class={`flex-row items-center gap-2 border-b border-line bg-pane shrink-0 ${props.sheet ? "min-h-[56px] px-2" : "min-h-[40px] px-3"}`}
      >
        <If when={props.sheet && props.onClose}>
          <View
            role="button"
            testID="livepage-html-back"
            accessibilityLabel={copy().common.back}
            tooltip={tip(copy().common.back)}
            onPress={() => props.onClose?.()}
            class="cursor-pointer select-none w-[40px] h-[40px] items-center justify-center rounded-(--radius-md) hover:bg-line-subtle"
          >
            <Icon name="chevron-left" size={20} class="tint-ink-secondary" />
          </View>
        </If>
        <Icon name="layout" size={16} class="tint-brand shrink-0" />
        <Text testID="livepage-html-filename" class="text-[13px] font-semibold text-ink line-clamp-1 shrink">
          {filename()}
        </Text>
        <If when={props.sessionName}>
          <Text testID="livepage-html-source" class="text-[12px] text-ink-muted line-clamp-1 shrink">
            {`· ${props.sessionName}`}
          </Text>
        </If>
        <View
          testID="livepage-html-badge"
          class="px-[6px] py-[2px] rounded-full border border-line bg-muted shrink-0"
        >
          <Text class="text-[11px] font-medium text-ink-secondary">{lp().htmlOfflineBadge}</Text>
        </View>
        <View class="flex-1" />
        <If when={props.enabled && canRenderHere()}>
          <Button
            size="sm"
            variant="ghost"
            testID="livepage-html-reload"
            onPress={() => void loadOnce(true)}
          >
            {lp().htmlReload}
          </Button>
        </If>
      </View>
      <If when={props.sheet ? props.livePageHead : null}>
        {(head) => (
          <LivePagePaneHead
            sessionName={head().sessionName}
            canEnd={head().canEnd}
            onOpenSession={head().onOpenSession}
            onEnd={head().onEnd}
          />
        )}
      </If>

      <If
        when={props.enabled}
        else={notice("livepage-html-disabled", lp().htmlDisabledTitle, lp().htmlDisabledDesc)}
      >
        <If
          when={canRenderHere()}
          else={notice("livepage-html-degraded", lp().htmlDegradedTitle, lp().htmlDegradedDesc)}
        >
          <If
            when={errorKind() === "too_large"}
            else={
              <If
                when={errorKind() === "missing" || errorKind() === "failed"}
                else={
                  <If
                    when={isolated()}
                    else={
                      <View class="flex-1 items-center justify-center p-6">
                        <Text class="text-[13px] text-ink-muted">
                          {loading() ? lp().loadingData : lp().emptyDataset}
                        </Text>
                      </View>
                    }
                  >
                    {(doc) => (
                      <Each of={[doc()]} key={(item) => item.key}>
                        {(item) => (
                          <WebView
                            testID="livepage-html-webview"
                            accessibilityLabel={filename()}
                            incognito
                            allowNavigation={[]}
                            html={item().html}
                            class="flex-1 min-h-0"
                          />
                        )}
                      </Each>
                    )}
                  </If>
                }
              >
                {notice("livepage-html-missing", lp().htmlMissingTitle, lp().htmlMissingDesc)}
              </If>
            }
          >
            {notice(
              "livepage-html-too-large",
              lp().htmlTooLargeTitle,
              lp().htmlTooLargeDesc(formatFileSize(actualBytes()), formatFileSize(LIVE_PAGE_LIMITS.maxHtmlBytes)),
            )}
          </If>
        </If>
      </If>
    </View>
  );
}
