/**
 * What a live page block's renderer is handed (ADR 0120, addendum 2). The page view
 * (`LivePageView.tsx`) builds one per page; each block in `blocks/` reads only through it, so the
 * blocks stay small and testable on their own.
 */
import type { LivePageAction, LivePageRow } from "@real-bot/protocol";
import type { MessengerApi } from "../../../m/messenger-api.ts";
import type { ResolvedDatasetState } from "../../../m/pages/livepage-datasets.svelte.ts";
import type { PressedPicture } from "../../chat/image-origin";

export type LivePageBlockCtx = {
  /** The page's state key (its tab id, or its path): where `livepage-state` keeps this page's view state. */
  pageKey: () => string;
  /** The page file's path, for resolving the relative paths blocks name (`resolveLivePageRelativePath`). */
  pagePath: string;
  /** Reads files beside the page (pictures, media); null in stories and tests. */
  api: MessengerApi | null;
  /** A dataset's rows by name, or undefined while it loads or when it is unknown. */
  dataset: (name: string) => ResolvedDatasetState | undefined;
  /**
   * Run one of the page's closed actions (open a file or link, copy, quote into the composer) on
   * these rows. `vars` fills `{name}` in templates beyond the row's own fields — a form passes its
   * values as `form.<id>`.
   */
  runAction: (action: LivePageAction, rows: LivePageRow[], vars?: Record<string, string>) => void;
  /** The button text for an action: its label, or the default for its kind. */
  actionLabel: (action: LivePageAction) => string;
  /** Open a file named relative to the page (already resolved and checked). */
  openFile: (relpath: string) => void;
  /** Enlarge an image named relative to the page in the lightbox (already resolved and checked). */
  openImage: (relpath: string, from?: PressedPicture) => void;
};

/** Every block renderer's props: the block, its own width and the page's context. */
export type LivePageBlockProps<N> = {
  node: N;
  /** This block's own width in points (`livepage-layout.ts`), reactive. */
  width: () => number;
  ctx: LivePageBlockCtx;
  /** Positional key for test ids (`root.1.0`), stable while the page is not rewritten. */
  pathKey: string;
};
