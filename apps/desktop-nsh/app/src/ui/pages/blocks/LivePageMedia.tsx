/**
 * A video or an audio file on a live page (ADR 0120, addendum 2). The source is chosen as the artifact
 * preview does (`mediaSource`): where this app's runtime is on the same computer the player opens
 * the file by its path and no bytes are read; on the web and for a remote runtime the file is read
 * through the page's API and played from a `blob:` URL, revoked when the block goes.
 */
import { cleanup, effect, platform, signal, Text, Video, View } from "nsh";
import { resolveLivePageRelativePath } from "@real-bot/protocol";
import { mediaFilePath } from "../../overlays/media-source";
import { runtime } from "../../../runtime";
import type { LivePageBlockProps } from "./block-ctx";

type MediaNode = { type: "media"; kind: "video" | "audio"; path: string; caption?: string };

const WORDS = {
  zh: { broken: "媒体读不出来", loading: "正在读取…" },
  en: { broken: "Can't play this file", loading: "Loading…" },
};
const words = () => (runtime.snapshot.settings.locale === "en" ? WORDS.en : WORDS.zh);

export function LivePageMedia(props: LivePageBlockProps<MediaNode>) {
  const { api } = props.ctx;
  const web = platform.os === "web";
  const resolved = () => resolveLivePageRelativePath(props.ctx.pagePath, props.node.path);
  /** `null` while reading, the player's source once known, `false` when it cannot be played. */
  const src = signal<string | null | false>(null);
  const ratio = signal(16 / 9);

  if (api && resolved()) {
    const path = resolved() as string;
    const direct = mediaFilePath({ web, local: api.kind === "local", relpath: path, workspaceRoot: runtime.snapshot.settings.workspace_path });
    if (direct) {
      src.set(direct);
    } else {
      const abort = new AbortController();
      let url: string | null = null;
      let alive = true;
      void api
        .getWorkspaceFileBlob(path, undefined, { signal: abort.signal })
        .then((blob) => {
          if (!alive) return;
          url = URL.createObjectURL(blob);
          src.set(url);
        })
        .catch(() => {
          if (alive && !abort.signal.aborted) src.set(false);
        });
      cleanup(() => {
        alive = false;
        abort.abort();
        if (url) URL.revokeObjectURL(url);
      });
    }
  }

  const isVideo = props.node.kind === "video";
  const height = () => (isVideo ? Math.min(480, Math.max(props.width(), 1) / ratio()) : 56);
  const note = (text: string) => (
    <View class="items-center justify-center rounded-(--radius-card-sm) bg-muted px-3" style={{ width: props.width(), height: height() }}>
      <Text class="text-[12px] text-ink-muted text-center line-clamp-3">{text}</Text>
    </View>
  );
  return (
    <View testID={`livepage-media-${props.pathKey}`} class="gap-1">
      {() => {
        if (!api) return note(props.node.path);
        if (!resolved()) return note(`${words().broken} · ${props.node.path}`);
        const s = src();
        if (s === null) return note(words().loading);
        if (s === false) return note(`${words().broken} · ${props.node.path}`);
        return (
          <View class="overflow-hidden rounded-(--radius-card-sm) bg-muted" style={{ width: props.width(), height: height() }}>
            <Video
              src={s}
              controls
              paused
              style={{ width: props.width(), height: height() }}
              onLoad={(e) => {
                if (isVideo && e.size?.width > 0 && e.size?.height > 0) ratio.set(e.size.width / e.size.height);
              }}
              onError={() => src.set(false)}
            />
          </View>
        );
      }}
      <If when={!!props.node.caption}>
        <Text class="text-[12px] text-ink-muted">{props.node.caption ?? ""}</Text>
      </If>
    </View>
  );
}
