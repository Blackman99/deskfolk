/**
 * What 「翻译」 in a line's right-click menu opens (ADR 0121): a card where the menu was, saying it
 * is translating, then the translation, the model it ran on and a button to copy it; or why there is
 * none, with Retry. On a narrow window it is a sheet across the bottom. The translation selects, so
 * part of it can be copied too. A press outside, Escape or ✕ closes it, and closing drops the
 * request. Bot conversations (`stage-overlays.tsx`) and project sessions (`ProjectChat.tsx`) both
 * open this one card. Mount it while it is open.
 *
 * Props: `words` (the selection, sent as it is); `sessionId` (the conversation, which the spend is
 * billed to); `x`, `y` (where the menu was, in the window); `sheet` (draw it as a sheet); `client`
 * (what translates; the runtime's client when left out, a story's fake otherwise); `onClose`.
 * Test ids: `translation-card`, `translation-working`, `translation-text`, `translation-model`,
 * `translation-truncated`, `translation-failed`, `translation-copy`, `translation-retry`,
 * `translation-close`.
 */
import { cleanup, Clipboard, Overlay, Scroll, Text, View } from "nsh";
import { Translation, type TranslateClient } from "../../m/chat/translation.svelte.ts";
import { copy, runtime } from "../../runtime";
import { BottomSheet } from "../BottomSheet";
import { Button } from "../Button";
import { copiedMark } from "../copied-mark";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { shadow } from "../styles";

export function TranslationCard(props: { words: string; sessionId: string; x: number; y: number; sheet?: boolean; client?: TranslateClient | null; onClose: () => void }) {
  const t = () => copy().translate;
  const client = () => (props.client !== undefined ? props.client : runtime.client);
  const translation = new Translation({ words: props.words, sessionId: props.sessionId, client, copy: () => copy() });
  translation.start();
  cleanup(() => translation.close());
  const copied = copiedMark();

  function copyTranslation(): void {
    const text = translation.result?.text;
    if (!text) return;
    void Clipboard.writeText(text).catch(() => {});
    copied.mark(true);
  }

  const body = (sheet: boolean) => (
    <View class="flex-col gap-[10px] min-w-0">
      <If when={translation.phase === "working"}>
        <View testID="translation-working" class="flex-row items-center gap-2 py-[6px]">
          <Icon name="spinner" size={16} class="animate-spin tint-ink-muted" />
          <Text class="text-[13px] text-ink-muted">{t().working}</Text>
        </View>
      </If>
      <If when={translation.phase === "done" ? translation.result : null}>
        {(result: () => NonNullable<Translation["result"]>) => (
          <>
            <Scroll class={sheet ? "max-h-[420px]" : "max-h-[320px]"}>
              <View testID="translation-text" selectable class={`text-ink ${sheet ? "text-[15px] leading-[1.6]" : "text-[14px] leading-[1.55]"}`}>
                <Text>{result().text}</Text>
              </View>
            </Scroll>
            <If when={result().truncated}>
              <Text testID="translation-truncated" class="text-[12px] leading-[1.45] text-warn-text">{t().truncated}</Text>
            </If>
            <View class="flex-row items-center gap-2 pt-[2px]">
              <Text testID="translation-model" class="flex-1 min-w-0 text-[11px] text-ink-muted line-clamp-1">{result().model ? t().on(result().model!) : ""}</Text>
              <Button testID="translation-copy" size="sm" variant="secondary" icon={copied.shown() ? "check" : "copy"} label={t().copy} onPress={copyTranslation}>
                {copied.shown() ? t().copied : t().copy}
              </Button>
            </View>
          </>
        )}
      </If>
      <If when={translation.phase === "failed"}>
        <View class="flex-col gap-[10px]">
          <Text role="alert" testID="translation-failed" class="text-[13px] leading-[1.5] text-danger-text">{translation.failure ?? t().failed}</Text>
          <View class="flex-row justify-end">
            <Button testID="translation-retry" size="sm" variant="secondary" icon="refresh" label={t().retry} onPress={() => translation.start()}>
              {t().retry}
            </Button>
          </View>
        </View>
      </If>
    </View>
  );

  return (
    <If
      when={props.sheet}
      else={
        <Overlay anchor={{ x: props.x, y: props.y }} placement="bottom" align="start" margin={8} onPressOutside={() => props.onClose()} onCancel={() => props.onClose()}>
          <View
            role="dialog"
            testID="translation-card"
            accessibilityLabel={t().action}
            class="w-[360px] flex-col gap-[8px] px-[14px] pt-[10px] pb-[12px] bg-pane border border-line rounded-(--radius-md)"
            style={{ boxShadow: shadow("menu") }}
          >
            <View class="flex-row items-center gap-[6px]">
              <Icon name="languages" size={16} class="tint-ink-muted" />
              <Text role="header" class="flex-1 text-[12px] font-semibold text-ink-secondary">{t().action}</Text>
              <IconButton testID="translation-close" icon="x" size="xs" label={t().close} onPress={() => props.onClose()} />
            </View>
            {body(false)}
          </View>
        </Overlay>
      }
    >
      <BottomSheet testID="translation-card" title={t().action} closeLabel={t().close} onClose={props.onClose}>
        <View class="px-4 pb-4">{body(true)}</View>
      </BottomSheet>
    </If>
  );
}
