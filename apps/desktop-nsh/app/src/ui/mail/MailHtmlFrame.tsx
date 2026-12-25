/**
 * Zero-script, strict offline CSP HTML email viewer (ADR 0125).
 * Mirrors `LivePageHtmlView.tsx` isolation guarantees and tightens them further:
 * - `incognito` + `javaScriptEnabled={false}` + `allowNavigation={[]}` + zero host bridges.
 * - Byte-0 CSP without `script-src`, blocking all external subresources and tracking pixels.
 * - Adapts light-authored emails to Deskfolk's active dark theme palette, with an optional
 *   per-message light-view override.
 * - Remote images stay blocked until user explicitly clicks Load or Trust Sender; when allowed
 *   by preference or trusted sender, any still-placeholdered images auto-load via the daemon proxy.
 * - Renders inside `<WebView javaScriptEnabled={false}>` on both local macOS desktop (`WKWebView`)
 *   and mobile/tablet web (opaque-origin sandboxed `<iframe srcdoc>` without `allow-scripts` or
 *   `allow-same-origin`), with an optional plain-text toggle (`forcePlain`).
 */
import { colorScheme, computed, effect, platform, Scroll, signal, Text, token, untracked, View, WebView } from "nsh";
import type { MailMessageDetail } from "@real-bot/protocol";
import { buildIsolatedMailHtml, type MailThemePalette } from "../../m/mail/mail-html.ts";
import { openExternalLink } from "../../m/open-link.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { onGlassCard, SEAM_BORDER, SUNKEN_GLASS } from "../glass";
import { Icon } from "../Icon";

function safeToken(name: Parameters<typeof token>[0], fallback: string): string {
  try {
    const val = String(token(name) ?? "").trim();
    return val.length > 0 ? val : fallback;
  } catch {
    return fallback;
  }
}

export function MailHtmlFrame(props: {
  message: MailMessageDetail;
  /** In dark mode, render this message in original light appearance when true. */
  forceLight?: boolean;
  /** When true, show the sanitized plain-text representation instead of HTML. */
  forcePlain?: boolean;
  onLoadRemoteImages: () => void | Promise<void>;
  onTrustSender: (email: string) => void;
}) {
  const glassCard = onGlassCard();
  const m = () => copy().mail;
  const canUseWebView = () =>
    !props.forcePlain &&
    ((platform.os === "macos" && runtime.client?.kind === "local") || platform.os === "web");
  const blockedUrl = signal<string | null>(null);
  const loadingImages = signal(false);
  const autoLoadedIds = new Set<string>();

  const hasBlockedPlaceholders = () =>
    Boolean(props.message.html_body && /data-df-blocked-src\s*=/i.test(props.message.html_body));

  const showRemoteImagesBanner = () =>
    (props.message.has_remote_images || hasBlockedPlaceholders()) && !props.message.remote_images_allowed;

  // When remote images are already allowed (by user preference or trusted sender) but the cached
  // HTML still has `data-df-blocked-src` placeholders, fetch them once through the daemon proxy.
  effect(() => {
    const msgId = props.message.id;
    const allowed = props.message.remote_images_allowed;
    const blocked = hasBlockedPlaceholders();
    if (!allowed || !blocked || autoLoadedIds.has(msgId)) return;
    autoLoadedIds.add(msgId);
    untracked(() => void handleLoadImages());
  });

  const isolatedDoc = computed(() => {
    const html = props.message.html_body;
    if (!html) return null;
    const appDark = colorScheme() === "dark";
    const effectiveScheme: "light" | "dark" = appDark && !props.forceLight ? "dark" : "light";
    const palette: Partial<MailThemePalette> =
      effectiveScheme === "dark"
        ? {
            bg: safeToken("pane", "#181a1f"),
            surface: safeToken("sidebar-bg", "#22252b"),
            text: safeToken("ink", "#e6e8ec"),
            muted: safeToken("ink-muted", "#9aa0a6"),
            border: safeToken("line", "#323741"),
            link: "#7cb7ff",
          }
        : {
            bg: "#ffffff",
            surface: "#f6f8fa",
            text: "#1f2328",
            muted: "#57606a",
            border: "#d0d7de",
            link: "#0969da",
          };
    return {
      key: `${props.message.id}:${effectiveScheme}:${palette.bg}:${html.length}`,
      html: buildIsolatedMailHtml(html, effectiveScheme, palette),
    };
  });

  const senderEmail = () => props.message.from[0]?.address ?? "";

  async function handleLoadImages(): Promise<void> {
    if (loadingImages()) return;
    loadingImages.set(true);
    try {
      await props.onLoadRemoteImages();
    } finally {
      loadingImages.set(false);
    }
  }

  return (
    <View testID="mail-body-frame" class="flex-1 min-h-0 flex-col">
      <If when={showRemoteImagesBanner()}>
        <View testID="mail-remote-images-banner" class="shrink-0 flex-row items-center justify-between gap-2 px-3 py-2 bg-warn-bg border-b border-warn-line">
          <View class="flex-row items-center gap-2 min-w-0 shrink">
            <Icon name="shield" size={16} class="tint-warn-text shrink-0" />
            <Text class="text-[12px] text-warn-text min-w-0 shrink">{m().remoteImagesBlocked}</Text>
          </View>
          <View class="flex-row items-center gap-2 shrink-0">
            <Button
              testID="mail-load-remote-images"
              size="sm"
              variant="secondary"
              disabled={loadingImages()}
              onPress={() => void handleLoadImages()}
            >
              {m().loadRemoteImages}
            </Button>
            <If when={senderEmail()}>
              <Button
                testID="mail-trust-sender-images"
                size="sm"
                variant="ghost"
                onPress={() => props.onTrustSender(senderEmail())}
              >
                {m().trustSenderImages}
              </Button>
            </If>
          </View>
        </View>
      </If>

      <If when={blockedUrl()}>
        {(url) => (
          <View testID="mail-blocked-link-bar" class={`shrink-0 flex-row items-center justify-between gap-2 px-3 py-1.5 ${glassCard() ? SUNKEN_GLASS : "bg-sidebar-bg"} border-b ${glassCard() ? SEAM_BORDER : "border-line"}`}>
            <Text class="text-[12px] text-ink-secondary min-w-0 shrink line-clamp-1">{url()}</Text>
            <View class="flex-row items-center gap-2 shrink-0">
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  const target = url();
                  blockedUrl.set(null);
                  void openExternalLink(target);
                }}
              >
                Open
              </Button>
              <Button size="sm" variant="ghost" onPress={() => blockedUrl.set(null)}>
                {m().cancel}
              </Button>
            </View>
          </View>
        )}
      </If>

      <If
        when={canUseWebView() ? isolatedDoc() : null}
        else={
          <Scroll class="flex-1 min-h-0 px-4 py-3">
            <Text testID="mail-plain-body" class="select-text text-[14px] leading-[22px] text-ink">
              {props.message.text_body || ""}
            </Text>
          </Scroll>
        }
      >
        {(doc) => (
          <Each of={[doc()]} key={(item) => item.key}>
            {(item) => (
              <WebView
                testID="mail-html-webview"
                accessibilityLabel={props.message.subject || m().title}
                incognito
                javaScriptEnabled={false}
                allowNavigation={[]}
                html={item().html}
                onError={(e) => {
                  const navUrl = (e as unknown as { url?: string })?.url;
                  if (typeof navUrl === "string" && /^https?:\/\//i.test(navUrl)) {
                    blockedUrl.set(navUrl);
                  }
                }}
                class="flex-1 min-h-0 w-full"
              />
            )}
          </Each>
        )}
      </If>
    </View>
  );
}
