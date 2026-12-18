/**
 * The shell's artifact preview (`ShellPreview.svelte`): a column beside the conversation on the
 * workbench, with the handle that drags its width, and a sheet over the whole window everywhere
 * else (`PreviewSheet`). What it shows and the actions on it are `ShellArtifact`'s.
 *
 * `ArtifactPreview` (a later job) mounts where the Svelte lazy-loads it: `children` is a render
 * function given every prop the Svelte passes it (`ArtifactPreviewProps`, with getters, so reading
 * one inside the preview follows the runtime) and `ref`, which the preview calls with its pane
 * handle; `onPane` hands that handle to the shell (the Svelte's `bind:previewPane`).
 *
 * The width handle is a PanResponder here: `artifact.startPreviewResize` listens to DOM pointer
 * events on `window`, so the same drag (width = width at the press − distance, clamped, saved on
 * release) is written against the responder.
 */
import { Overlay, PanResponder, safeArea, View, type JSX } from "nsh";
import { viewportSize } from "../../platform/viewport";
import { isLivePageHtmlFilename, type Annotation, type Attachment, type LivePageRecord, type SessionSummary } from "@real-bot/protocol";
import { projectDirOf } from "../../m/overlays/artifact-lookup.ts";
import { artifactKind } from "../../m/overlays/artifacts.ts";
import { clampPreviewWidth, savePreviewWidth } from "../../m/overlays/preview-width.ts";
import { knownLivePages, livePageName, livePageRecordsFor } from "../../m/pages/livepage-lists.ts";
import { revealOnEntry } from "../../platform/reveal-on-entry";
import type { ShellArtifact } from "../../m/overlays/shell-artifact.svelte.ts";
import { copy, runtime } from "../../runtime";
import type { LivePageHeadActions } from "../pages/LivePageHtmlView";
import { tip } from "../tip";

/** What the shell asks of an open preview before it leaves: both panes can ask first. */
export type ArtifactPane = {
  requestCloseFromParent: (afterClose?: () => void) => void;
  requestLeaveFromParent?: (after: () => void) => void;
  closeFind: () => boolean;
  blocksClose: () => boolean;
};

type Preview = NonNullable<ShellArtifact["artifactPreview"]>;

/** The props the Svelte gives `ArtifactPreview` (no `runtime` and `t`: components read those themselves). */
export type ArtifactPreviewProps = {
  attachment: Attachment | null;
  relpath: string;
  siblings: Attachment[];
  api: typeof runtime.client;
  workspacePath: string | null | undefined;
  forceTree: boolean;
  noTree: boolean;
  taskId: string | null;
  projectDir: string | null;
  target: Preview["target"];
  /** A sheet over the conversation (not the workbench's column). */
  sheet: boolean;
  livePageHead: LivePageHeadActions | null;
  livePageTitle: string | null;
  annotations: Annotation[];
  annotationFocusId: string | null;
  annotationFileKey: string | null;
  bots: ReadonlyMap<string, { name: string }>;
  locale: "zh" | "en";
  sessions: SessionSummary[];
  viewedSessionId: string | null;
  onLoadAnnotations: (path: string) => void;
  onCreateAnnotation: (input: Parameters<typeof runtime.createAnnotation>[0]) => ReturnType<typeof runtime.createAnnotation>;
  onPatchAnnotation: (id: string, patch: Parameters<typeof runtime.patchAnnotation>[1]) => ReturnType<typeof runtime.patchAnnotation>;
  onDeleteAnnotation: (id: string) => ReturnType<typeof runtime.deleteAnnotation>;
  onSendAnnotations: (sessionId: string, summary: string, ids: string[]) => ReturnType<typeof runtime.sendAnnotations>;
  onOpenTerminal: (dir: string) => void;
  onClose: () => void;
  onSelect: (attachment: Attachment) => void;
  onSelectWorkspacePath: (path: string) => void;
  /** The preview calls this with its pane handle once it is up. */
  ref: (pane: ArtifactPane | null) => void;
};

export function ShellPreview(props: {
  /** The workbench's column (true) or a sheet over the conversation. */
  wide: boolean;
  locale: "zh" | "en";
  botsById: ReadonlyMap<string, { name: string }>;
  artifact: ShellArtifact;
  /** Mounts `ArtifactPreview`. */
  children: (preview: ArtifactPreviewProps) => JSX.Element;
  /** The shell's `bind:previewPane`. */
  onPane?: (pane: ArtifactPane | null) => void;
  /** The shell's width, for clamping the column (default: the window's). */
  shellWidth?: () => number;
  /** Session title resolver for live page heads on phones and narrow sheets. */
  sessionName?: (sessionId: string) => string;
  /** Opens a live page's source conversation from its sheet header. */
  onOpenSession?: (sessionId: string) => void;
  /** Ends a live page (closes the sheet and moves its records to 已关闭). */
  onEndLivePage?: (records: readonly LivePageRecord[]) => void;
}) {
  const artifact = () => props.artifact;
  const snapshot = () => runtime.snapshot;
  let originWidth = 0;

  const resizePan = PanResponder.create({
    onStartShouldSetPanResponder: () => props.wide && artifact().artifactPreview !== null,
    onPanResponderGrant: () => {
      originWidth = artifact().previewWidth;
      artifact().previewDragging = true;
    },
    onPanResponderMove: (_e, g) => {
      artifact().previewPreferred = clampPreviewWidth(originWidth - g.dx, props.shellWidth?.() ?? viewportSize().width);
    },
    onPanResponderRelease: () => {
      artifact().previewDragging = false;
      savePreviewWidth(artifact().previewPreferred);
    },
    onPanResponderTerminate: () => {
      artifact().previewDragging = false;
      savePreviewWidth(artifact().previewPreferred);
    },
    onPanResponderTerminationRequest: () => false,
  });

  const previewSessionId = () => runtime.previewSessionId ?? runtime.selectedId;
  const open = (path: string) =>
    artifact().openArtifactPath(path, undefined, runtime.previewMessageId, runtime.forceArtifactTree, runtime.previewTaskId, runtime.previewSiblings, previewSessionId());

  const isLivePagePreview = (preview: Preview): boolean => {
    const kind = artifactKind(preview.attachment?.original_filename ?? preview.relpath);
    return kind === "livepage" || (runtime.previewLivePageHtml && isLivePageHtmlFilename(preview.relpath));
  };

  const livePageRecordsOf = (preview: Preview): LivePageRecord[] => {
    if (!isLivePagePreview(preview)) return [];
    const snap = snapshot();
    return livePageRecordsFor(knownLivePages(snap.livePageList, snap.livePages), previewSessionId(), preview.relpath);
  };

  /** Every prop of the preview, read from the runtime where it is used. */
  const previewProps = (preview: () => Preview): ArtifactPreviewProps => ({
    get attachment() {
      return preview().attachment;
    },
    get relpath() {
      return preview().relpath;
    },
    get siblings() {
      return preview().siblings;
    },
    get api() {
      return runtime.client;
    },
    get workspacePath() {
      return snapshot().settings.workspace_path;
    },
    get forceTree() {
      return preview().forceTree;
    },
    get noTree() {
      const p = preview();
      return !p.forceTree && isLivePagePreview(p);
    },
    get taskId() {
      return preview().taskId;
    },
    get projectDir() {
      return projectDirOf(snapshot().sessions, previewSessionId());
    },
    get target() {
      return preview().target;
    },
    get sheet() {
      return !props.wide;
    },
    get livePageHead(): LivePageHeadActions | null {
      const p = preview();
      const records = livePageRecordsOf(p);
      const first = records[0];
      if (!first) return null;
      const sid = first.session_id;
      const name = props.sessionName?.(sid) ?? snapshot().sessions.find((row) => row.id === sid)?.name ?? "";
      return {
        sessionName: name,
        canEnd: snapshot().livePageListOn && Boolean(props.onEndLivePage),
        onOpenSession: () => props.onOpenSession?.(sid),
        onEnd: () => props.onEndLivePage?.(records),
      };
    },
    get livePageTitle(): string | null {
      const p = preview();
      const first = livePageRecordsOf(p)[0];
      if (!first || isLivePageHtmlFilename(first.path)) return null;
      return livePageName(first, copy().livepage.title);
    },
    get annotations() {
      return snapshot().annotations;
    },
    get annotationFocusId() {
      return runtime.annotationFocusId;
    },
    get annotationFileKey() {
      return runtime.annotationFileKeys[preview().relpath] ?? null;
    },
    get bots() {
      return props.botsById;
    },
    get locale() {
      return props.locale;
    },
    get sessions() {
      return snapshot().sessions;
    },
    get viewedSessionId() {
      return previewSessionId();
    },
    onLoadAnnotations: (path) => void runtime.loadAnnotations({ relpath: path }),
    onCreateAnnotation: (input) => runtime.createAnnotation(input),
    onPatchAnnotation: (id, patch) => runtime.patchAnnotation(id, patch),
    onDeleteAnnotation: (id) => runtime.deleteAnnotation(id),
    onSendAnnotations: (sessionId, summary, ids) => runtime.sendAnnotations(sessionId, summary, ids),
    onOpenTerminal: (dir) => artifact().openTerminalFromPreview(dir),
    onClose: () => artifact().closeArtifactPreview(),
    onSelect: (att) => open(att.workspace_relpath),
    onSelectWorkspacePath: open,
    ref: (pane) => props.onPane?.(pane),
  });

  return (
    <If when={artifact().artifactPreview}>
      {(preview: () => Preview) => (
        <>
          <If when={props.wide}>
            <View class="w-px bg-line" style={{ cursor: "col-resize" }}>
              <View
                role="button"
                testID="preview-split"
                accessibilityLabel={copy().stream.artifactResize}
                tooltip={tip(copy().stream.artifactResize)}
                {...resizePan.panHandlers}
                class={`absolute top-0 bottom-0 ${artifact().previewDragging ? "bg-accent-border" : "hover:bg-accent-border"}`}
                style={{ left: -3, width: 7, cursor: "col-resize" }}
              />
            </View>
          </If>
          <If when={props.wide} else={<PreviewSheet>{props.children(previewProps(preview))}</PreviewSheet>}>
            {props.children(previewProps(preview))}
          </If>
        </>
      )}
    </If>
  );
}

/**
 * Where there is no workbench (a phone, the hosted page on a tablet, a narrow window) the preview
 * covers the whole window, over the conversation and the job page, as the Svelte shell laid it
 * (`.shell.is-layered.is-preview .artifact-pane`: fixed, inset 0, z-index 80). Laid in the shell's
 * row beside them instead, it was a column under the page that covers that row, so opening a
 * file showed nothing.
 */
function PreviewSheet(props: { children: JSX.Element }) {
  // On the phone's page, seen once its history entry is written (`revealOnEntry`).
  const shown = revealOnEntry();
  return (
    <Overlay testID="preview-sheet" style={{ left: 0, top: 0, right: 0, bottom: 0 }}>
      <View class="flex-1 min-h-0 bg-pane" style={{ paddingBottom: safeArea().bottom, opacity: shown() ? 1 : 0 }}>
        {props.children}
      </View>
    </Overlay>
  );
}
