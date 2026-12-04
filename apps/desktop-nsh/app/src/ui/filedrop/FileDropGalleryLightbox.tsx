/**
 * Enlarged gallery viewer for file-drop images: wraps `MessageImageLightbox` with previous / next
 * navigation across the loaded image items (keyboard arrows + on-screen buttons).
 */
import { cleanup, keymap, Overlay, Text, View } from "nsh";
import type { Attachment, FileDropItem } from "@real-bot/protocol";
import type { MessengerApi } from "../../m/messenger-api.ts";
import { copy } from "../../runtime";
import { Icon } from "../Icon";
import { MessageImageLightbox, type ImageOrigin } from "../chat/MessageImageLightbox";

export type ImageItem = Extract<FileDropItem, { kind: "image" }>;

export function FileDropGalleryLightbox(props: {
  items: readonly ImageItem[];
  index: number;
  origin?: ImageOrigin | null;
  api: MessengerApi | null;
  thumbs: Readonly<Record<string, string>>;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
  onOpenPreview?: (att: Attachment, messageId: string) => void;
}) {
  const t = () => copy();
  const current = () => props.items[props.index] ?? null;
  const hasPrev = () => props.index > 0;
  const hasNext = () => props.index + 1 < props.items.length;
  const goPrev = () => {
    if (hasPrev()) props.onIndexChange(props.index - 1);
  };
  const goNext = () => {
    if (hasNext()) props.onIndexChange(props.index + 1);
  };

  cleanup(keymap.bind("ArrowLeft", goPrev, { when: "notEditing" }));
  cleanup(keymap.bind("ArrowRight", goNext, { when: "notEditing" }));

  return (
    <If when={current()}>
      {(item) => (
        <>
          <MessageImageLightbox
            attachment={item().attachment}
            relpath={item().attachment.workspace_relpath}
            origin={props.origin ?? null}
            api={props.api}
            placeholder={props.thumbs[item().attachment.id] ?? null}
            onClose={props.onClose}
          />
          <If when={props.items.length > 1}>
            <Overlay testID="filedrop-lightbox-controls" style={{ pointerEvents: "box-none", zIndex: 120 }}>
              <View class="absolute inset-0 justify-center" style={{ pointerEvents: "box-none" }}>
                <View class="flex-row items-center justify-between px-4" style={{ pointerEvents: "box-none" }}>
                  <View
                    role="button"
                    testID="filedrop-lightbox-prev"
                    accessibilityLabel={t().filedrop.prevImage}
                    disabled={!hasPrev()}
                    onPress={goPrev}
                    class="cursor-pointer select-none w-[40px] h-[40px] rounded-full items-center justify-center bg-pane/90 border border-line disabled:opacity-[0.3] hover:bg-pane active:scale-[0.95]"
                  >
                    <Icon name="chevron-left" size={20} class="tint-ink" />
                  </View>
                  <View
                    role="button"
                    testID="filedrop-lightbox-next"
                    accessibilityLabel={t().filedrop.nextImage}
                    disabled={!hasNext()}
                    onPress={goNext}
                    class="cursor-pointer select-none w-[40px] h-[40px] rounded-full items-center justify-center bg-pane/90 border border-line disabled:opacity-[0.3] hover:bg-pane active:scale-[0.95]"
                  >
                    <Icon name="chevron-right" size={20} class="tint-ink" />
                  </View>
                </View>
                <View
                  class="absolute bottom-5 self-center px-3 py-1 rounded-full bg-pane/90 border border-line"
                  style={{ pointerEvents: "none" }}
                >
                  <Text class="text-[12px] font-medium text-ink">
                    {t().filedrop.imageCounter(props.index + 1, props.items.length)}
                  </Text>
                </View>
              </View>
            </Overlay>
          </If>
        </>
      )}
    </If>
  );
}
