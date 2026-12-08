/**
 * Pictures on a live page (ADR 0120, addendum 2): one picture (`image`) and a row of them shown one
 * at a time (`gallery`). The bytes come the way the artifact preview reads a picture: the page's API
 * reads the file beside the page (`getWorkspaceFileBlob`, the reduced `preview` copy when the API
 * has one), and the blob is shown from a `data:` URL, as `ArtifactBody` does. Leaving a picture
 * (or the page) aborts a read still going.
 */
import { cleanup, effect, Image, signal, Text, View, type ViewRef } from "nsh";
import { resolveLivePageRelativePath } from "@real-bot/protocol";
import type { MessengerApi } from "../../../m/messenger-api.ts";
import { svgDisplayBlob } from "../../../m/overlays/artifacts.ts";
import { blockValueOf, setBlockValue } from "../../../m/pages/livepage-state.svelte.ts";
import { runtime } from "../../../runtime";
import type { PressedPicture } from "../../chat/image-origin";
import { blobDataUrl } from "../../data-url";
import { Icon } from "../../Icon";
import type { LivePageBlockProps } from "./block-ctx";

type ImageNode = { type: "image"; path: string; alt?: string; caption?: string; fit?: "contain" | "cover" };
type GalleryNode = { type: "gallery"; images: { path: string; caption?: string }[] };

const WORDS = {
  zh: { broken: "图片读不出来", loading: "正在读取图片…", prev: "上一张", next: "下一张", noApi: "图片" },
  en: { broken: "Can't read this picture", loading: "Loading picture…", prev: "Previous picture", next: "Next picture", noApi: "Picture" },
};
const words = () => (runtime.snapshot.settings.locale === "en" ? WORDS.en : WORDS.zh);

/** The tallest a picture grows on the page, in points. */
const MAX_HEIGHT = 480;

type Picture = { url: string; natural: { width: number; height: number } | null };
type PictureState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; picture: Picture };

/**
 * The picture at `path` (reactive; null reads nothing), as a state. A newer path aborts the older
 * read; the owner's cleanup aborts the last one.
 */
function pictureOf(api: MessengerApi | null, path: () => string | null) {
  const state = signal<PictureState>({ kind: "loading" });
  let abort: AbortController | null = null;
  let gen = 0;
  effect(() => {
    const target = path();
    const mine = ++gen;
    abort?.abort();
    abort = null;
    state.set({ kind: "loading" });
    if (!api || !target) {
      if (!target) state.set({ kind: "error" });
      return;
    }
    const controller = new AbortController();
    abort = controller;
    void api
      .getWorkspaceFileBlob(target, undefined, { size: "preview", signal: controller.signal })
      .then(async (blob) => {
        const url = await blobDataUrl(blob.type === "image/svg+xml" ? await svgDisplayBlob(blob) : blob);
        if (mine === gen) state.set({ kind: "ready", picture: { url, natural: null } });
      })
      .catch(() => {
        if (mine === gen && !controller.signal.aborted) state.set({ kind: "error" });
      });
  });
  cleanup(() => {
    gen++;
    abort?.abort();
  });
  return state;
}

/** One picture in a box `width` wide: its natural ratio, capped; a placeholder for every other state. */
function PictureBox(props: {
  api: MessengerApi | null;
  path: string | null;
  shownPath: string;
  alt?: string;
  fit: "contain" | "cover";
  width: () => number;
  testID: string;
  onPress?: (from: PressedPicture) => void;
}) {
  const state = pictureOf(props.api, () => props.path);
  const natural = signal<{ width: number; height: number } | null>(null);
  let boxRef: ViewRef | null = null;
  effect(() => {
    void props.path;
    natural.set(null);
  });
  const height = () => {
    const w = Math.max(props.width(), 1);
    const n = natural();
    return Math.min(MAX_HEIGHT, n && n.width > 0 ? (w * n.height) / n.width : (w * 10) / 16);
  };
  // A note in the picture's place: its full box while it loads (nothing jumps), a slim bar when there is nothing to show.
  const note = (text: string, slim = false) => (
    <View class="items-center justify-center rounded-(--radius-card-sm) bg-muted px-3" style={{ width: props.width(), height: slim ? 72 : height() }}>
      <Text class="text-[12px] text-ink-muted text-center line-clamp-3">{text}</Text>
    </View>
  );
  return (
    <View testID={props.testID} class="items-center">
      {() => {
        if (!props.api || !props.path) return note(props.path ? `${words().noApi} · ${props.shownPath}` : `${words().broken} · ${props.shownPath}`, true);
        const s = state();
        if (s.kind === "loading") return note(words().loading);
        if (s.kind === "error") return note(`${words().broken} · ${props.shownPath}`, true);
        return (
          <View
            ref={(node: ViewRef) => (boxRef = node)}
            testID={`${props.testID}-open`}
            role="button"
            accessibilityLabel={props.alt ?? props.shownPath}
            class="overflow-hidden rounded-(--radius-card-sm) bg-muted cursor-zoom-in select-none"
            style={{ width: props.width(), height: height() }}
            onPress={() => props.onPress?.({ view: boxRef, shown: s.picture.url })}
          >
            <Image
              src={s.picture.url}
              accessibilityLabel={props.alt ?? ""}
              style={{ width: props.width(), height: height(), objectFit: props.fit }}
              onLoad={(e) => {
                if (e.size.width > 0 && e.size.height > 0) natural.set({ width: e.size.width, height: e.size.height });
              }}
            />
          </View>
        );
      }}
    </View>
  );
}

export function LivePageImage(props: LivePageBlockProps<ImageNode>) {
  const resolved = () => resolveLivePageRelativePath(props.ctx.pagePath, props.node.path);
  return (
    <View testID={`livepage-image-${props.pathKey}`} class="gap-1">
      <PictureBox
        api={props.ctx.api}
        path={resolved()}
        shownPath={props.node.path}
        alt={props.node.alt}
        fit={props.node.fit ?? "contain"}
        width={props.width}
        testID={`livepage-image-box-${props.pathKey}`}
        onPress={(from) => {
          const path = resolved();
          if (path) props.ctx.openImage(path, from);
        }}
      />
      <If when={!!props.node.caption}>
        <Text class="text-[12px] text-ink-muted">{props.node.caption ?? ""}</Text>
      </If>
    </View>
  );
}

export function LivePageGallery(props: LivePageBlockProps<GalleryNode>) {
  const key = `gallery:${props.pathKey}`;
  const total = () => props.node.images.length;
  const index = signal(blockValueOf(props.ctx.pageKey(), key, 0));
  const current = () => Math.min(Math.max(index(), 0), Math.max(total() - 1, 0));
  const go = (next: number) => {
    const n = total();
    if (n === 0) return;
    const wrapped = (next + n) % n;
    index.set(wrapped);
    setBlockValue(props.ctx.pageKey(), key, wrapped);
  };
  const item = () => props.node.images[current()];
  const resolved = () => {
    const it = item();
    return it ? resolveLivePageRelativePath(props.ctx.pagePath, it.path) : null;
  };
  const arrow = (dir: -1 | 1) => (
    <View
      testID={`livepage-gallery-${dir < 0 ? "prev" : "next"}-${props.pathKey}`}
      role="button"
      accessibilityLabel={dir < 0 ? words().prev : words().next}
      class="items-center justify-center cursor-pointer"
      style={{ width: 44, height: 44 }}
      onPress={() => go(current() + dir)}
    >
      <Icon name={dir < 0 ? "chevron-left" : "chevron-right"} size={20} class="tint-ink-muted" />
    </View>
  );
  return (
    <View testID={`livepage-gallery-${props.pathKey}`} class="gap-1">
      {() => {
        const it = item();
        if (!it) return null;
        // Keyed on the index: a new picture is a new box (and a new read).
        void current();
        return (
          <PictureBox
            api={props.ctx.api}
            path={resolved()}
            shownPath={it.path}
            fit="contain"
            width={props.width}
            testID={`livepage-gallery-picture-${props.pathKey}`}
            onPress={(from) => {
              const path = resolved();
              if (path) props.ctx.openImage(path, from);
            }}
          />
        );
      }}
      <If when={total() > 1}>
        <View class="flex-row items-center justify-between">
          {arrow(-1)}
          <View class="items-center gap-1 flex-1">
            <View class="flex-row gap-[6px]">
              {() =>
                props.node.images.map((_, i) => (
                  <View class={`rounded-full ${i === current() ? "bg-ink" : "bg-line"}`} style={{ width: 6, height: 6 }} />
                ))
              }
            </View>
            <Text class="text-[12px] text-ink-muted">{`${current() + 1} / ${total()}`}</Text>
          </View>
          {arrow(1)}
        </View>
      </If>
      {() => {
        const caption = item()?.caption;
        return caption ? <Text class="text-[12px] text-ink-muted">{caption}</Text> : null;
      }}
    </View>
  );
}
