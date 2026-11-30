/**
 * A picture from the web that a text shows (`<img>`, `![]()`), drawn by `MarkdownBody` when the
 * runtime reads its bytes (`webImages`: the GitHub view, ADR 0118). NSH's `TextView` would load it
 * itself, which the app's network grant (this Mac's runtime only) refuses, and it left a box of the
 * picture's size empty. Here: a box of its size while it comes, then the picture; a picture that
 * cannot be read (another host, a private repository's, too large) is a line naming it, and a press
 * opens it in the browser. A press on any of them is `TextView`'s (`onImagePress`).
 */
import { Image, signal, Text, View } from "nsh";
import type { TextViewImage } from "nsh/base";
import { svgDisplayBlob } from "../m/overlays/artifacts.ts";
import { imagePixelSize, WebImageCache, webImageBox, type ShownWebImage } from "../m/web-image.ts";
import { base64, blobDataUrl } from "./data-url";
import { Icon } from "./Icon";

export type WebImages = {
  /** The picture's bytes, read by the runtime. */
  load: (url: string) => Promise<Blob>;
  /** What a picture that could not be read says, after its alt text if it has one. */
  failedLabel: string;
};

/** The box a picture takes while neither its size nor its bytes are known. */
const UNKNOWN_BOX = { width: 160, height: 90 };

const cache = new WebImageCache();

async function shown(blob: Blob): Promise<ShownWebImage> {
  if (blob.type === "image/svg+xml") return { url: await blobDataUrl(await svgDisplayBlob(blob)), natural: null };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { url: `data:${blob.type || "application/octet-stream"};base64,${base64(bytes)}`, natural: imagePixelSize(bytes) };
}

/** Alt text worth showing: GitHub's uploads all say "image". */
function altText(alt: string | undefined): string {
  const text = (alt ?? "").trim();
  return /^(image|img|screenshot|截图|图片)$/i.test(text) ? "" : text;
}

export function WebImage(props: { image: TextViewImage; images: WebImages }) {
  const src = props.image.src;
  /** `null` coming, the picture once read, `false` when it cannot be. */
  const state = signal<ShownWebImage | null | false>(null);
  if (/^https:\/\//i.test(src)) {
    void cache.get(src, () => props.images.load(src).then(shown)).then(
      (read) => state.set(read),
      () => state.set(false),
    );
  } else {
    state.set(false);
  }
  const box = () => {
    const read = state();
    return webImageBox({ width: props.image.width, height: props.image.height }, read ? read.natural : null);
  };
  const label = () => {
    const alt = altText(props.image.alt);
    return alt ? `${alt} · ${props.images.failedLabel}` : props.images.failedLabel;
  };

  return (
    <If
      when={state() !== false}
      else={
        <View
          testID="md-web-image-failed"
          class="flex-row items-center gap-[6px] self-start max-w-full px-[8px] py-[5px] my-[2px] rounded-(--radius-sm) border border-line bg-chip cursor-pointer hover:border-brand"
        >
          <Icon name="image" size={16} class="tint-ink-muted shrink-0" />
          <Text class="cursor-pointer min-w-0 shrink text-[12px] text-ink-secondary line-clamp-1">{label()}</Text>
          <Icon name="external" size={12} class="tint-ink-muted shrink-0" />
        </View>
      }
    >
      <If
        when={state()}
        else={
          <View
            testID="md-web-image-loading"
            class="max-w-full rounded-[8px] bg-line-subtle"
            style={
              box().width !== null && box().ratio !== null
                ? { width: box().width!, aspectRatio: box().ratio! }
                : { width: UNKNOWN_BOX.width, height: UNKNOWN_BOX.height }
            }
          />
        }
      >
        {(read: () => ShownWebImage | null | false) => (
          <View testID="md-web-image" class="max-w-full" style={{ width: box().width ?? "100%" }}>
            <Image
              src={(read() as ShownWebImage).url}
              accessibilityLabel={props.image.alt ?? ""}
              class="w-full rounded-[8px]"
              style={{ aspectRatio: box().ratio ?? 16 / 9, objectFit: "contain" }}
            />
          </View>
        )}
      </If>
    </If>
  );
}
