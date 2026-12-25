/**
 * Zero-script, strict offline CSP HTML email viewer (ADR 0125).
 * Mirrors `LivePageHtmlView.tsx` isolation guarantees and tightens them further:
 * - `incognito` + `javaScriptEnabled={false}` + `allowNavigation={[]}` + zero host bridges.
 * - Byte-0 CSP without `script-src`, blocking all external subresources and tracking pixels.
 * - Remote images stay blocked until user explicitly clicks Load or Trust Sender.
 * - Non-macOS / mobile cleanly renders the sanitized plain-text representation.
 */
import { colorScheme, computed, platform, Scroll, signal, Text, View, WebView } from "nsh";
import type { MailMessageDetail } from "@real-bot/protocol";
import { buildIsolatedMailHtml } from "../../m/mail/mail-html.ts";
import { openExternalLink } from "../../m/open-link.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { onGlassCard, SEAM_BORDER, SUNKEN_GLASS } from "../glass";
import { Icon } from "../Icon";

export function MailHtmlFrame(props: {
  message: MailMessageDetail;
  onLoadRemoteImages: () => void;
  onTrustSender: (email: string) => void;
}) {
  const glassCard = onGlassCard();
  const m = () => copy().mail;
  const canUseWebView = () => platform.os === "macos" && runtime.client?.kind === "local";
  const blockedUrl = signal<string | null>(null);
  const loadingImages = signal(false);

  const isolatedDoc = computed(() => {
    const html = props.message.html_body;
    if (!html) return null;
    const scheme = colorScheme() === "dark" ? "dark" : "light";
    return {
      key: `${props.message.id}:${scheme}:${html.length}`,
      html: buildIsolatedMailHtml(html, scheme),
    };
  });

  const senderEmail = () => props.message.from[0]?.address ?? "";

  async function handleLoadImages(): Promise<void> {
    loadingImages.set(true);
    try {
      await props.onLoadRemoteImages();
    } finally {
      loadingImages.set(false);
    }
  }

  return (
    <View testID="mail-body-frame" class="flex-1 min-h-0 flex-col">
      <If when={props.message.has_remote_images && !props.message.remote_images_allowed}>
        <View testID="mail-remote-images-banner" class="flex-row items-center justify-between gap-2 px-3 py-2 bg-warn-bg border-b border-warn-line">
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
          <View testID="mail-blocked-link-bar" class={`flex-row items-center justify-between gap-2 px-3 py-1.5 ${glassCard() ? SUNKEN_GLASS : "bg-sidebar-bg"} border-b ${glassCard() ? SEAM_BORDER : "border-line"}`}>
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
                class="flex-1 min-h-[260px]"
              />
            )}
          </Each>
        )}
      </If>
    </View>
  );
}
