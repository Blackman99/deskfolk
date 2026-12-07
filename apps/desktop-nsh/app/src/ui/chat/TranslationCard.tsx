/**
 * What 「翻译」 in a line's right-click menu opens (ADR 0121): a floating card where the menu was,
 * saying it is translating, then the translation, the model it ran on and a button to copy it; or
 * why there is none, with Retry. On desktop the card can be resized from any edge or corner (the
 * size is remembered across opens), dragged by its header to move, or expanded to full screen
 * (Escape exits full screen first, then closes the card). On a narrow window it is a sheet across
 * the bottom. The translation selects, so part of it can be copied too. A press outside, Escape or
 * ✕ closes it, and closing drops the request. Bot conversations (`stage-overlays.tsx`) and project
 * sessions (`ProjectChat.tsx`) both open this one card. Mount it while it is open.
 *
 * Props: `words` (the selection, sent as it is); `sessionId` (the conversation, which the spend is
 * billed to); `x`, `y` (where the menu was, in the window); `sheet` (draw it as a sheet); `client`
 * (what translates; the runtime's client when left out, a story's fake otherwise); `onClose`.
 * Test ids: `translation-card`, `translation-header`, `translation-drag-bar`,
 * `translation-fullscreen`, `translation-grip-{n,s,e,w,nw,ne,sw,se}`, `translation-working`,
 * `translation-text`, `translation-model`, `translation-truncated`, `translation-failed`,
 * `translation-copy`, `translation-retry`, `translation-close`.
 */
import { Canvas, cleanup, Clipboard, effect, Overlay, PanResponder, platform, Scroll, signal, Text, token, View, type ViewStyle } from "nsh";
import { Translation, type TranslateClient } from "../../m/chat/translation.svelte.ts";
import { holdFullscreenPreview } from "../../m/overlays/fullscreen-preview.ts";
import type { Handle } from "../../m/workbench/float-frame.ts";
import type { FloatFrame } from "../../m/workbench/layout-types.ts";
import { viewportSize } from "../../platform/viewport";
import { WheelLayer } from "../../platform/wheel-layer";
import { copy, runtime } from "../../runtime";
import { BottomSheet } from "../BottomSheet";
import { Button } from "../Button";
import { copiedMark } from "../copied-mark";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { shadow } from "../styles";
import { chatColumnStyle } from "./chat-width";
import {
  TRANSLATION_GRIP_OUTSET,
  TRANSLATION_MIN,
  autoScrollMaxHeight,
  clampTranslationFrame,
  clampTranslationPosition,
  loadTranslationSize,
  moveTranslationCard,
  placeTranslationCard,
  resizeTranslationCard,
  saveTranslationSize,
} from "./translation-frame";

const HANDLES: Handle[] = ["n", "s", "e", "w", "nw", "ne", "sw", "se"];
const DRAG_THRESHOLD_PX = 4;

const GRIP_CURSOR: Record<Handle, ViewStyle["cursor"]> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  nw: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  se: "nwse-resize",
};

/**
 * Each grip sits inside the overlay's own padded frame (`TRANSLATION_GRIP_OUTSET` on every side),
 * straddling the visible card border so grabbing an edge stays inside the overlay and never fires
 * `onPressOutside`. Corners are 12x12 (8px inside the card), clear of the header buttons.
 */
const GRIP_GEOMETRY: Record<Handle, ViewStyle> = {
  n: { position: "absolute", left: 12, right: 12, top: 0, height: 8, zIndex: 36 },
  s: { position: "absolute", left: 12, right: 12, bottom: 0, height: 8, zIndex: 36 },
  w: { position: "absolute", top: 12, bottom: 12, left: 0, width: 8, zIndex: 36 },
  e: { position: "absolute", top: 12, bottom: 12, right: 0, width: 8, zIndex: 36 },
  nw: { position: "absolute", left: 0, top: 0, width: 12, height: 12, zIndex: 37 },
  ne: { position: "absolute", right: 0, top: 0, width: 12, height: 12, zIndex: 37 },
  sw: { position: "absolute", left: 0, bottom: 0, width: 12, height: 12, zIndex: 37 },
  se: { position: "absolute", right: 0, bottom: 0, width: 12, height: 12, zIndex: 37 },
};

/** Subtle diagonal tick in the bottom-right corner hinting that the floating card can be resized. */
function ResizeCornerMark() {
  return (
    <Canvas
      accessible={false}
      style={{ position: "absolute", right: 3, bottom: 3, width: 10, height: 10, pointerEvents: "none" }}
      draw={(cx) => {
        cx.strokeStyle = token("ink-muted");
        cx.globalAlpha = 0.45;
        cx.lineWidth = 1.25;
        cx.lineCap = "round";
        cx.beginPath();
        cx.moveTo(9, 3);
        cx.lineTo(3, 9);
        cx.moveTo(9, 7);
        cx.lineTo(7, 9);
        cx.stroke();
      }}
    />
  );
}

export function TranslationCard(props: { words: string; sessionId: string; x: number; y: number; sheet?: boolean; client?: TranslateClient | null; onClose: () => void }) {
  const t = () => copy().translate;
  const client = () => (props.client !== undefined ? props.client : runtime.client);
  const translation = new Translation({ words: props.words, sessionId: props.sessionId, client, copy: () => copy() });
  translation.start();
  cleanup(() => translation.close());
  const copied = copiedMark();

  const saved = loadTranslationSize();
  const fullscreen = signal(false);
  const cardWidth = signal(saved.width);
  const rememberedHeight = signal<number | null>(saved.height);
  const explicitHeight = signal<number | null>(null);
  const pinnedPos = signal<{ x: number; y: number } | null>(null);
  const measuredHeight = signal(0);
  const live = signal<{ frame: FloatFrame; explicitHeight: boolean } | null>(null);
  const moving = signal(false);

  const interacting = () => live() !== null;
  const toggleFullscreen = () => fullscreen.set(!fullscreen());

  effect(() => {
    if (!fullscreen()) return;
    return holdFullscreenPreview(() => fullscreen.set(false));
  });

  const placed = (): FloatFrame => {
    const vp = viewportSize();
    const width = cardWidth();
    const explicit = explicitHeight();
    const pos = pinnedPos();
    if (explicit !== null) {
      const base: FloatFrame = pos
        ? { x: pos.x, y: pos.y, width, height: explicit }
        : placeTranslationCard({ anchorX: props.x, anchorY: props.y, width, height: explicit, viewport: vp });
      return clampTranslationFrame(base, vp);
    }
    const height = measuredHeight() || TRANSLATION_MIN.height;
    return pos
      ? clampTranslationPosition(pos, { width, height }, vp)
      : placeTranslationCard({ anchorX: props.x, anchorY: props.y, width, height, viewport: vp });
  };

  const shown = (): FloatFrame => live()?.frame ?? placed();
  const hasExplicitHeight = (): boolean => (live() ? live()!.explicitHeight : explicitHeight() !== null);

  function copyTranslation(): void {
    const text = translation.result?.text;
    if (!text) return;
    void Clipboard.writeText(text).catch(() => {});
    copied.mark(true);
  }

  // Header drag moves the floating card without hijacking clicks or double-clicks.
  let moveOrigin: FloatFrame | null = null;
  let moveHadExplicit = false;
  const movePan = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_e, g) => !fullscreen() && Math.hypot(g.dx, g.dy) >= DRAG_THRESHOLD_PX,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      moveOrigin = placed();
      moveHadExplicit = explicitHeight() !== null;
      moving.set(true);
      live.set({ frame: moveOrigin, explicitHeight: moveHadExplicit });
    },
    onPanResponderMove: (_e, g) => {
      if (!moveOrigin) return;
      const next = moveTranslationCard(moveOrigin, g.dx, g.dy, viewportSize());
      live.set({ frame: next, explicitHeight: moveHadExplicit });
    },
    onPanResponderRelease: (_e, g) => {
      if (moveOrigin) {
        const next = moveTranslationCard(moveOrigin, g.dx, g.dy, viewportSize());
        pinnedPos.set({ x: next.x, y: next.y });
      }
      moveOrigin = null;
      moving.set(false);
      live.set(null);
    },
    onPanResponderTerminate: () => {
      moveOrigin = null;
      moving.set(false);
      live.set(null);
    },
  });

  const grip = (handle: Handle) => {
    let origin: FloatFrame | null = null;
    let hadExplicit = false;
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        origin = placed();
        hadExplicit = explicitHeight() !== null;
        live.set({ frame: origin, explicitHeight: hadExplicit });
      },
      onPanResponderMove: (_e, g) => {
        if (!origin) return;
        live.set(resizeTranslationCard(origin, handle, g.dx, g.dy, viewportSize(), hadExplicit));
      },
      onPanResponderRelease: (_e, g) => {
        if (origin) {
          const next = resizeTranslationCard(origin, handle, g.dx, g.dy, viewportSize(), hadExplicit);
          pinnedPos.set({ x: next.frame.x, y: next.frame.y });
          cardWidth.set(next.frame.width);
          if (next.explicitHeight) {
            explicitHeight.set(next.frame.height);
            rememberedHeight.set(next.frame.height);
          }
          saveTranslationSize({
            width: next.frame.width,
            height: next.explicitHeight ? next.frame.height : rememberedHeight(),
          });
        }
        origin = null;
        live.set(null);
      },
      onPanResponderTerminate: () => {
        origin = null;
        live.set(null);
      },
    });
    return (
      <View
        testID={`translation-grip-${handle}`}
        accessibilityLabel={t().resize}
        focusable={false}
        style={{ ...GRIP_GEOMETRY[handle], cursor: GRIP_CURSOR[handle] }}
        {...pan.panHandlers}
      />
    );
  };

  const header = (isFull: boolean) => (
    <View
      testID="translation-header"
      class={`flex-row items-center gap-[4px] shrink-0 ${isFull ? "min-h-[52px] border-b border-line bg-pane" : ""}`}
      style={
        isFull
          ? { paddingLeft: platform.os === "macos" && platform.desktop ? 84 : 20, paddingRight: 16 }
          : undefined
      }
    >
      <View
        testID="translation-drag-bar"
        class="flex-1 min-w-0 flex-row items-center gap-[6px] select-none py-[2px]"
        style={{ cursor: isFull ? "default" : moving() ? "grabbing" : "grab" }}
        onPress={(e) => {
          if (e.clickCount === 2) toggleFullscreen();
        }}
        {...(isFull ? {} : movePan.panHandlers)}
      >
        <Icon name="languages" size={16} class="tint-ink-muted shrink-0" />
        <Text
          role="header"
          class={`flex-1 min-w-0 font-semibold line-clamp-1 ${isFull ? "text-[14px] text-ink" : "text-[12px] text-ink-secondary"}`}
        >
          {t().action}
        </Text>
      </View>
      <IconButton
        testID="translation-fullscreen"
        icon={isFull ? "minimize" : "maximize"}
        size={isFull ? "sm" : "xs"}
        label={isFull ? t().exitFullscreen : t().fullscreen}
        pressed={isFull}
        onPress={toggleFullscreen}
      />
      <IconButton
        testID="translation-close"
        icon="x"
        size={isFull ? "sm" : "xs"}
        label={t().close}
        onPress={() => props.onClose()}
      />
    </View>
  );

  const body = (mode: "sheet" | "floating" | "fullscreen") => {
    const sheet = mode === "sheet";
    const full = mode === "fullscreen";
    const fillHeight = () => full || (mode === "floating" && hasExplicitHeight());
    const scrollMax = () => (sheet ? 420 : autoScrollMaxHeight(rememberedHeight(), viewportSize().height));
    const columnStyle = () => (full ? { ...chatColumnStyle(800), width: "100%" as const, alignSelf: "center" as const } : undefined);

    return (
      <View class={`flex-col min-w-0 ${full ? "flex-1 min-h-0" : fillHeight() ? "flex-1 min-h-0 gap-[10px]" : "gap-[10px]"}`}>
        <If when={translation.phase === "working"}>
          <View class={full ? "px-6 py-6" : undefined}>
            <View testID="translation-working" class="flex-row items-center gap-2 py-[6px]" style={columnStyle()}>
              <Icon name="spinner" size={16} class="animate-spin tint-ink-muted" />
              <Text class="text-[13px] text-ink-muted">{t().working}</Text>
            </View>
          </View>
        </If>
        <If when={translation.phase === "done" ? translation.result : null}>
          {(result: () => NonNullable<Translation["result"]>) => (
            <>
              <Scroll
                class={fillHeight() ? "flex-1 min-h-0" : undefined}
                style={fillHeight() ? undefined : { maxHeight: scrollMax() }}
              >
                <View class={full ? "px-6 py-5" : undefined}>
                  <View
                    testID="translation-text"
                    selectable
                    class={`text-ink ${full ? "text-[15px] leading-[1.65]" : sheet ? "text-[15px] leading-[1.6]" : "text-[14px] leading-[1.55]"}`}
                    style={columnStyle()}
                  >
                    <Text>{result().text}</Text>
                  </View>
                </View>
              </Scroll>
              <View class={full ? "border-t border-line-subtle px-6 py-3 shrink-0" : "flex-col gap-[8px] shrink-0"}>
                <View class="flex-col gap-[8px]" style={columnStyle()}>
                  <If when={result().truncated}>
                    <Text testID="translation-truncated" class="text-[12px] leading-[1.45] text-warn-text">{t().truncated}</Text>
                  </If>
                  <View class="flex-row items-center gap-2 pt-[2px]">
                    <Text testID="translation-model" class="flex-1 min-w-0 text-[11px] text-ink-muted line-clamp-1">{result().model ? t().on(result().model!) : ""}</Text>
                    <Button testID="translation-copy" size="sm" variant="secondary" icon={copied.shown() ? "check" : "copy"} label={t().copy} onPress={copyTranslation}>
                      {copied.shown() ? t().copied : t().copy}
                    </Button>
                  </View>
                </View>
              </View>
            </>
          )}
        </If>
        <If when={translation.phase === "failed"}>
          <View class={full ? "px-6 py-6" : undefined}>
            <View class="flex-col gap-[10px]" style={columnStyle()}>
              <Text role="alert" testID="translation-failed" class="text-[13px] leading-[1.5] text-danger-text">{translation.failure ?? t().failed}</Text>
              <View class="flex-row justify-end">
                <Button testID="translation-retry" size="sm" variant="secondary" icon="refresh" label={t().retry} onPress={() => translation.start()}>
                  {t().retry}
                </Button>
              </View>
            </View>
          </View>
        </If>
      </View>
    );
  };

  return (
    <If
      when={props.sheet}
      else={
        <If
          when={fullscreen()}
          else={
            <Overlay
              style={{ left: shown().x - TRANSLATION_GRIP_OUTSET, top: shown().y - TRANSLATION_GRIP_OUTSET }}
              onPressOutside={() => {
                if (!interacting()) props.onClose();
              }}
              onCancel={() => props.onClose()}
            >
              <View
                style={{
                  padding: TRANSLATION_GRIP_OUTSET,
                  width: shown().width + TRANSLATION_GRIP_OUTSET * 2,
                  height: hasExplicitHeight() ? shown().height + TRANSLATION_GRIP_OUTSET * 2 : undefined,
                }}
              >
                <View
                  role="dialog"
                  testID="translation-card"
                  accessibilityLabel={t().action}
                  onLayout={(e) => {
                    if (!interacting()) measuredHeight.set(e.bounds.size.height);
                  }}
                  class="flex-col gap-[8px] px-[14px] pt-[10px] pb-[12px] bg-pane border border-line rounded-(--radius-md)"
                  style={{
                    width: shown().width,
                    height: hasExplicitHeight() ? shown().height : undefined,
                    boxShadow: shadow("menu"),
                  }}
                >
                  {header(false)}
                  {body("floating")}
                  <ResizeCornerMark />
                </View>
                {HANDLES.map(grip)}
              </View>
            </Overlay>
          }
        >
          <Overlay
            style={{ left: 0, top: 0, width: viewportSize().width, height: viewportSize().height }}
            onCancel={() => fullscreen.set(false)}
          >
            <WheelLayer>
              <View
                role="dialog"
                testID="translation-card"
                accessibilityLabel={t().action}
                class="flex-1 min-h-0 flex-col bg-pane"
              >
                {header(true)}
                {body("fullscreen")}
              </View>
            </WheelLayer>
          </Overlay>
        </If>
      }
    >
      <BottomSheet testID="translation-card" title={t().action} closeLabel={t().close} onClose={props.onClose}>
        <View class="px-4 pb-4">{body("sheet")}</View>
      </BottomSheet>
    </If>
  );
}
