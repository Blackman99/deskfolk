/**
 * The open session lives in the URL as `?s=<id>`. The open artifact preview is `?p=<relpath>`.
 * Settings, the session drawer and the workspace overlay share `?o=`. Queries rather than paths
 * because a static build served as files has no SPA fallback: `/s/<id>` would 404 the moment
 * the window reloaded, while
 * `index.html?s=<id>&p=<relpath>&o=settings` is always the file on disk.
 */
import { isAbsoluteHostPath } from "./paths.ts";

export const SESSION_PARAM = "s";
export const PREVIEW_PARAM = "p";
export const OVERLAY_PARAM = "o";
export const OVERLAY_BOT_PARAM = "b";
export const WORKSPACE_FILE_PARAM = "w";
/** The job a trace overlay is showing (`?o=trace&k=<task_id>`). Absent means the session's most recent one. */
export const TRACE_PARAM = "k";
/**
 * The email thread open in the mail overlay (`?o=mail&k=<thread_id>`). Reuses `k` (already in the
 * production edge's query allowlist `s|o|b|a|k`) since `o=mail` and `o=trace` are mutually exclusive.
 */
export const MAIL_THREAD_PARAM = "k";
export const ATTACHMENT_PARAM = "a";

export const OVERLAY_SETTINGS = "settings";
export const OVERLAY_SESSION = "session";
export const OVERLAY_BOT = "bot";
export const OVERLAY_WORKSPACE = "workspace";
export const OVERLAY_TRACE = "trace";
export const OVERLAY_GIT = "git";
export const OVERLAY_ROUTINES = "routines";
export const OVERLAY_MAIL = "mail";
export const OVERLAY_SPEND = "spend";
export const OVERLAY_TERMINAL = "terminal";
/** The remote screen, a phone page. A link to it opens nothing in the Mac's own window. */
export const OVERLAY_SCREEN = "screen";
/** A phone's pages in place of the conversation list: usage and the archived conversations. */
export const OVERLAY_USAGE = "usage";
export const OVERLAY_ARCHIVED = "archived";
/** Roles (ADR 0083) as a page where there is no workbench to hold its tab. */
export const OVERLAY_ROLES = "roles";
/** Live pages list (ADR 0120) as a page where there is no workbench to hold its cascading menu. */
export const OVERLAY_LIVEPAGES = "livepages";

/** Pages that replace the conversation list on phones and non-workbench layouts. */
export type ListPageKind = "usage" | "archived" | "roles" | "livepages";

export type UrlOverlay =
  | { kind: "none" }
  | { kind: "settings" }
  | { kind: "session" }
  | { kind: "bot"; botId: string }
  | { kind: "workspace"; selected: string | null }
  | { kind: "trace"; taskId: string | null }
  | { kind: "git" }
  | { kind: "routines" }
  | { kind: "mail"; threadId?: string | null }
  | { kind: "spend" }
  | { kind: "terminal" }
  | { kind: "screen" }
  | { kind: "usage" }
  | { kind: "archived" }
  | { kind: "roles" }
  | { kind: "livepages" };

export type UrlView = {
  selectedId: string | null;
  previewRelpath: string | null;
  previewAttachmentId: string | null;
  overlay: UrlOverlay;
};

export function sessionFromUrl(url: URL): string | null {
  return url.searchParams.get(SESSION_PARAM);
}

export function previewFromUrl(url: URL): string | null {
  return sanitizeCitedPreviewPath(url.searchParams.get(PREVIEW_PARAM));
}

export function attachmentFromUrl(url: URL): string | null {
  return sanitizeBotId(url.searchParams.get(ATTACHMENT_PARAM));
}

/**
 * `?a=` for a file no attachment backs, on the phone's page: a path cited in a message, a project's
 * folder (their stand-in rows' ids start `virtual-` and hold the path). The address does not name
 * such a file, so a reload cannot open it again; the value only gives the file an entry of its own
 * under the press that opens it, which Back leaves with nothing written, as it leaves an
 * attachment's. A path there would also reach the relay's logs.
 */
export const ATTACHMENT_UNNAMED = "file";

/** What `?a=` says for the file `id` shows on the phone's page. */
export function attachmentParam(id: string | null | undefined): string | null {
  if (!id) return null;
  if (id.startsWith("virtual-")) return ATTACHMENT_UNNAMED;
  return sanitizeBotId(id) ?? ATTACHMENT_UNNAMED;
}

export function overlayFromUrl(url: URL, remote = false): UrlOverlay {
  const raw = url.searchParams.get(OVERLAY_PARAM);
  if (raw === OVERLAY_SETTINGS) return { kind: "settings" };
  // Older links opened a notification page. There is no such page; the chat list carries the state.
  if (raw === "notifications") return { kind: "none" };
  if (raw === OVERLAY_SESSION) return { kind: "session" };
  if (raw === OVERLAY_BOT) {
    const botId = sanitizeBotId(url.searchParams.get(OVERLAY_BOT_PARAM));
    return botId ? { kind: "bot", botId } : { kind: "none" };
  }
  if (raw === OVERLAY_WORKSPACE) {
    return { kind: "workspace", selected: remote ? null : sanitizePreviewPath(url.searchParams.get(WORKSPACE_FILE_PARAM)) };
  }
  if (raw === OVERLAY_TRACE) return { kind: "trace", taskId: sanitizeBotId(url.searchParams.get(TRACE_PARAM)) };
  if (raw === OVERLAY_GIT) return { kind: "git" };
  if (raw === OVERLAY_ROUTINES) return { kind: "routines" };
  if (raw === OVERLAY_MAIL) {
    const threadId = sanitizeBotId(url.searchParams.get(MAIL_THREAD_PARAM));
    return threadId ? { kind: "mail", threadId } : { kind: "mail" };
  }
  if (raw === OVERLAY_SPEND) return { kind: "spend" };
  if (raw === OVERLAY_TERMINAL) return { kind: "terminal" };
  if (raw === OVERLAY_SCREEN) return remote ? { kind: "screen" } : { kind: "none" };
  if (raw === OVERLAY_USAGE) return { kind: "usage" };
  if (raw === OVERLAY_ARCHIVED) return { kind: "archived" };
  if (raw === OVERLAY_ROLES) return { kind: "roles" };
  if (raw === OVERLAY_LIVEPAGES) return { kind: "livepages" };
  return { kind: "none" };
}

export function viewFromUrl(url: URL, remote = false): UrlView {
  return {
    selectedId: sessionFromUrl(url),
    previewRelpath: remote ? null : previewFromUrl(url),
    previewAttachmentId: remote ? sanitizeBotId(url.searchParams.get(ATTACHMENT_PARAM)) : null,
    overlay: overlayFromUrl(url, remote),
  };
}

export function overlayFromFlags(flags: {
  settingsOpen: boolean;
  sessionSettingsOpen: boolean;
  profileBotId: string | null;
  workspaceOpen: boolean;
  workspaceSelected: string | null;
  traceOpen?: boolean;
  traceTaskId?: string | null;
  gitOpen?: boolean;
  /** Optional so older flag objects keep compiling. Absent means the calendar is closed. */
  routinesOpen?: boolean;
  /** Optional for the same reason. Absent means the mail page is closed. */
  mailOpen?: boolean;
  /** Optional for the same reason. Non-empty opens that email thread inside `?o=mail&k=<id>`. */
  mailThreadId?: string | null;
  /** Optional for the same reason. Absent means the spend ledger is closed. */
  spendOpen?: boolean;
  /** Optional for the same reason. Absent means the phone's terminal page is closed. */
  terminalOpen?: boolean;
  /** Optional for the same reason. Absent means the remote screen page is closed. */
  screenOpen?: boolean;
  /** Optional for the same reason. Absent means no phone page is over the conversation list. */
  listPage?: ListPageKind | null;
}): UrlOverlay {
  if (flags.settingsOpen) return { kind: "settings" };
  if (flags.sessionSettingsOpen) {
    const botId = sanitizeBotId(flags.profileBotId);
    return botId ? { kind: "bot", botId } : { kind: "session" };
  }
  if (flags.spendOpen) return { kind: "spend" };
  if (flags.terminalOpen) return { kind: "terminal" };
  if (flags.screenOpen) return { kind: "screen" };
  if (flags.listPage) return { kind: flags.listPage };
  if (flags.routinesOpen) return { kind: "routines" };
  if (flags.mailOpen) {
    const threadId = sanitizeBotId(flags.mailThreadId);
    return threadId ? { kind: "mail", threadId } : { kind: "mail" };
  }
  if (flags.workspaceOpen) {
    return { kind: "workspace", selected: sanitizePreviewPath(flags.workspaceSelected) };
  }
  if (flags.traceOpen) return { kind: "trace", taskId: sanitizeBotId(flags.traceTaskId) };
  if (flags.gitOpen) return { kind: "git" };
  return { kind: "none" };
}

export function overlaysEqual(a: UrlOverlay, b: UrlOverlay): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "bot" && b.kind === "bot") return a.botId === b.botId;
  if (a.kind === "workspace" && b.kind === "workspace") return a.selected === b.selected;
  if (a.kind === "trace" && b.kind === "trace") return a.taskId === b.taskId;
  if (a.kind === "mail" && b.kind === "mail") return (a.threadId ?? null) === (b.threadId ?? null);
  return true;
}

/** Workspace-relative POSIX path, or null when the value is empty or would escape the workspace. */
export function sanitizePreviewPath(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const path = raw.trim();
  if (!path || path.startsWith("/") || path.includes("://")) return null;
  let depth = 0;
  const parts: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (depth === 0) return null;
      parts.pop();
      depth--;
      continue;
    }
    parts.push(seg);
    depth++;
  }
  return parts.length === 0 ? null : parts.join("/");
}

/**
 * The file a preview shows: a workspace path as {@link sanitizePreviewPath} keeps it, or one a
 * message wrote as where it is on the Mac (`/Users/me/x`, `~/x`, `C:\x`), kept as written — the
 * workspace bounds where Bots work, not what you can open. Neither may climb with `..`.
 */
export function sanitizeCitedPreviewPath(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const path = raw.trim();
  if (!isAbsoluteHostPath(path) && !/^~[\\/]/.test(path)) return sanitizePreviewPath(path);
  if (path.includes("://") || /[\x00-\x1f\x7f]/.test(path) || path.split(/[\\/]/).includes("..")) return null;
  // A folder may be cited with a trailing slash; `/` and `C:\` keep theirs.
  return path.replace(/(?<=[^\\/:])[\\/]+$/, "");
}

export function sanitizeBotId(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const id = raw.trim();
  if (!id || id.includes("/") || id.includes("://")) return null;
  return id;
}

/**
 * Where the URL should go for this view, or `null` when it is already right. Returning null
 * is what keeps the mirrored effects from navigating each other in circles.
 */
export function sessionUrl(current: URL, view: UrlView, remote = false): string | null {
  const next = new URL(current);
  if (view.selectedId) next.searchParams.set(SESSION_PARAM, view.selectedId);
  else next.searchParams.delete(SESSION_PARAM);

  // The calendar, the ledger, the phone's terminal and the remote screen each replace the main column. A
  // preview beside one, or over it on a phone, would cover that page, so it does not carry a file.
  const roster = view.overlay.kind === "routines" || view.overlay.kind === "mail" || view.overlay.kind === "spend" || view.overlay.kind === "terminal" || view.overlay.kind === "screen" || view.overlay.kind === "usage" || view.overlay.kind === "archived" || view.overlay.kind === "roles" || view.overlay.kind === "livepages";
  if (remote) {
    next.searchParams.delete(PREVIEW_PARAM);
    next.searchParams.delete(WORKSPACE_FILE_PARAM);
    next.searchParams.delete(ATTACHMENT_PARAM);
  } else if (roster) {
    next.searchParams.delete(PREVIEW_PARAM);
    next.searchParams.delete(ATTACHMENT_PARAM);
  } else {
    next.searchParams.delete(ATTACHMENT_PARAM);
    const preview = sanitizeCitedPreviewPath(view.previewRelpath);
    if (preview) next.searchParams.set(PREVIEW_PARAM, preview);
    else next.searchParams.delete(PREVIEW_PARAM);
  }

  writeOverlay(next, remote ? stripRemoteOverlay(view.overlay) : view.overlay);
  if (remote) {
    const attachment = attachmentParam(view.previewAttachmentId);
    if (attachment) next.searchParams.set(ATTACHMENT_PARAM, attachment);
  }

  // Compare decoded params, not `search` strings: `/` in a preview path is legal unencoded in
  // the href, but `URLSearchParams` always writes it as `%2F`. String equality would bounce
  // forever between the two spellings.
  if (sameSearch(current, next)) return null;
  return `${next.pathname}${next.search}`;
}

function stripRemoteOverlay(overlay: UrlOverlay): UrlOverlay {
  if (overlay.kind === "workspace") return { kind: "workspace", selected: null };
  return overlay;
}

function writeOverlay(url: URL, overlay: UrlOverlay): void {
  url.searchParams.delete(OVERLAY_PARAM);
  url.searchParams.delete(OVERLAY_BOT_PARAM);
  url.searchParams.delete(WORKSPACE_FILE_PARAM);
  url.searchParams.delete(TRACE_PARAM);
  url.searchParams.delete(MAIL_THREAD_PARAM);
  if (overlay.kind === "settings") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_SETTINGS);
    return;
  }
  if (overlay.kind === "session") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_SESSION);
    return;
  }
  if (overlay.kind === "bot") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_BOT);
    url.searchParams.set(OVERLAY_BOT_PARAM, overlay.botId);
    return;
  }
  if (overlay.kind === "workspace") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_WORKSPACE);
    if (overlay.selected) url.searchParams.set(WORKSPACE_FILE_PARAM, overlay.selected);
    return;
  }
  if (overlay.kind === "trace") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_TRACE);
    if (overlay.taskId) url.searchParams.set(TRACE_PARAM, overlay.taskId);
    return;
  }
  if (overlay.kind === "git") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_GIT);
    return;
  }
  if (overlay.kind === "routines") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_ROUTINES);
  }
  if (overlay.kind === "mail") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_MAIL);
    if (overlay.threadId) url.searchParams.set(MAIL_THREAD_PARAM, overlay.threadId);
    return;
  }
  if (overlay.kind === "spend") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_SPEND);
  }
  if (overlay.kind === "terminal") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_TERMINAL);
  }
  if (overlay.kind === "screen") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_SCREEN);
  }
  if (overlay.kind === "usage") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_USAGE);
  }
  if (overlay.kind === "archived") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_ARCHIVED);
  }
  if (overlay.kind === "roles") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_ROLES);
  }
  if (overlay.kind === "livepages") {
    url.searchParams.set(OVERLAY_PARAM, OVERLAY_LIVEPAGES);
  }
}

function sameSearch(a: URL, b: URL): boolean {
  if (a.pathname !== b.pathname) return false;
  const left = [...a.searchParams.entries()].sort(compareEntry);
  const right = [...b.searchParams.entries()].sort(compareEntry);
  if (left.length !== right.length) return false;
  return left.every(([key, value], i) => key === right[i][0] && value === right[i][1]);
}

function compareEntry(a: readonly [string, string], b: readonly [string, string]): number {
  return a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0]);
}

export type UrlSelection =
  | { action: "none" }
  | { action: "clear" }
  /** The id is not in the snapshot yet; leave it until the session list arrives. */
  | { action: "wait"; id: string }
  | { action: "select"; id: string };

/** What a URL change should do to the runtime, given what it already has. */
export function selectionFromUrl(
  wanted: string | null,
  selectedId: string | null,
  knownSessionIds: readonly string[],
): UrlSelection {
  if (wanted === selectedId) return { action: "none" };
  if (!wanted) return { action: "clear" };
  if (!knownSessionIds.includes(wanted)) return { action: "wait", id: wanted };
  return { action: "select", id: wanted };
}

export type OverlayApply =
  | { action: "none" }
  | { action: "wait" }
  | { action: "set"; overlay: UrlOverlay };

export type OverlayContext = {
  selectedId: string | null;
  knownSessionIds: readonly string[];
  knownBotIds: readonly string[];
  hasWorkspacePath: boolean;
  snapshotReady: boolean;
};

export function overlayApply(
  wanted: UrlOverlay,
  current: UrlOverlay,
  ctx: OverlayContext,
): OverlayApply {
  const resolved = resolveOverlay(wanted, ctx);
  if (resolved === "wait") return { action: "wait" };
  if (overlaysEqual(resolved, current)) return { action: "none" };
  return { action: "set", overlay: resolved };
}

function resolveOverlay(wanted: UrlOverlay, ctx: OverlayContext): UrlOverlay | "wait" {
  if (wanted.kind === "none" || wanted.kind === "settings" || wanted.kind === "routines" || wanted.kind === "mail" || wanted.kind === "spend" || wanted.kind === "terminal" || wanted.kind === "screen" || wanted.kind === "usage" || wanted.kind === "archived" || wanted.kind === "roles" || wanted.kind === "livepages") return wanted;
  if (wanted.kind === "workspace") {
    if (!ctx.snapshotReady) return "wait";
    if (!ctx.hasWorkspacePath) return { kind: "none" };
    return wanted;
  }
  if (!ctx.selectedId) return { kind: "none" };
  if (!ctx.knownSessionIds.includes(ctx.selectedId)) {
    return ctx.snapshotReady ? { kind: "none" } : "wait";
  }
  if (wanted.kind === "session" || wanted.kind === "trace" || wanted.kind === "git") return wanted;
  if (!ctx.snapshotReady) return "wait";
  if (!ctx.knownBotIds.includes(wanted.botId)) return { kind: "none" };
  return wanted;
}
