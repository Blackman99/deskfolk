/**
 * What a tab means.
 *
 * The layout engine treats a tab as an opaque `kind` plus string parameters so it can be split,
 * moved and persisted without knowing anything about conversations. This module is where those
 * strings turn back into something the app understands, and it is the only place that knows both
 * sides.
 */
import { isGitPaneView, type Attachment, type GitPaneView, type TicketStatus } from "@real-bot/protocol";
import { normalizeWebUrl } from "./external-link-open.ts";
import type { TraceFocus } from "../overlays/task-trace.ts";
import { traceViewOf, type TraceViewKind } from "../overlays/trace-view.ts";
import { TICKET_STATUS_ORDER } from "../overlays/plan-board.ts";
import type { WorkbenchTab } from "./layout-types.ts";
import type { UrlOverlay } from "../session-url.ts";
import { sanitizeCitedPreviewPath } from "../session-url.ts";

/**
 * What a conversation pane has sliding over its transcript: the conversation's settings, or a
 * Bot's when `botId` names one. It belongs to the conversation's tab, so it moves, splits and
 * comes back after a restart along with it. (Model choices are read on the flow board's cards.)
 */
export type ChatSide = { kind: "settings"; botId: string | null };

export type PaneContent =
  /** `side` left out means "whatever it has open"; `null` means nothing beside the transcript. */
  | { kind: "chat"; sessionId: string; side?: ChatSide | null }
  /**
   * A conversation's preview. A project session's names its directory too (ADR 0095): the preview is
   * that project's, one for every session in it, and `sessionId` is only the one it was last opened from.
   */
  | { kind: "preview"; sessionId: string | null; relpath: string | null; attachmentId: string | null; messageId?: string | null; taskId?: string | null; forceTree?: boolean; siblings?: Attachment[] | null; projectDir?: string | null }
  | {
      kind: "trace";
      sessionId: string;
      taskId: string | null;
      /** A line of yours filed under no job, drawn as a flow of its own (ADR 0083). */
      line?: string | null;
      /**
       * What a tab saved before a job was one tab (ADR 0086) asked to open on: the board opened out,
       * or the spec held to its ticket. Left out, the job opens as it was left.
       */
      view?: TraceViewKind;
      /** The message a "show this job" asked to land on, and which request it was. */
      focus?: TraceFocus | null;
      focusNonce?: number | null;
      /** What this tab was asked to show — a ticket to pick, a column to let through — and which request. */
      ticket?: string | null;
      column?: TicketStatus | null;
      askNonce?: number | null;
    }
  /**
   * One shell. `cwd` is where it was opened, which is where a restart starts it again when the
   * process did not survive — the split it sits in is the layout's, and this is what fills it.
   */
  | { kind: "terminal"; terminalId: string | null; cwd?: string | null }
  | { kind: "workspace"; selected: string | null }
  | { kind: "routines" }
  /** One ledger. Like the calendar, asking for it again focuses the pane that already has it. */
  | { kind: "spend" }
  /** Every agent's usage (ADR 0080). One, like the ledger; never in the URL. */
  | { kind: "usage" }
  /** Roles (ADR 0082, a page of its own since ADR 0083): the app's own calls, their models and prompts. One. */
  | { kind: "roles" }
  /**
   * A conversation's task map (ADR 0096, ADR 0097): a project session's agent at work, or one plan
   * a Bot conversation took part in, wherever its Bots did it. One per conversation; `taskId` is the
   * plan, as the flow's tab names its job — null or absent, the conversation's own pick.
   */
  | { kind: "map"; sessionId: string; taskId?: string | null }
  /**
   * A project's Git & GitHub pane (ADR 0118): changes diff, commit graph, and GitHub issues/PRs,
   * with a persistent repo -> worktree hierarchy switcher. Shared per project directory (`project:<dir>`).
   */
  | {
      kind: "git";
      sessionId: string;
      projectDir: string;
      view?: GitPaneView;
      worktree?: string | null;
      repo?: string | null;
      /** One-shot nonce asking the pane to open its repo/worktree switcher popover. */
      pickerNonce?: number | null;
    }
  /** An external web page opened in the desktop in-app WebView. */
  | { kind: "web"; url: string; title?: string | null }
  /** Categorized file-drop browser opened as a side pane beside the file-drop chat. */
  | { kind: "filedrop"; sessionId: string }
  /** Agent-driven native dynamic live page (ADR 0120). Multiple live pages can stay open side-by-side. */
  | { kind: "livepage"; sessionId: string | null; path: string }
  /** Integrated mail client pane (ADR 0125): single instance, ids only (never subject/addresses). */
  | { kind: "mail"; accountId?: string | null; view?: string | null; threadId?: string | null }
  /** Mail compose draft pane (ADR 0125): multiple compose tabs allowed; stores draftId only. */
  | { kind: "mail-compose"; draftId: string };

export type PaneKind = PaneContent["kind"];
export type ChatContent = Extract<PaneContent, { kind: "chat" }>;

/** Every kind this build can draw. A layout naming anything else is healed away rather than shown. */
export const PANE_KINDS: readonly PaneKind[] = [
  "chat",
  "preview",
  "trace",
  "terminal",
  "workspace",
  "routines",
  "spend",
  "usage",
  "roles",
  "map",
  "git",
  "web",
  "filedrop",
  "livepage",
  "mail",
  "mail-compose",
];

export const PANE_KIND_SET: ReadonlySet<string> = new Set(PANE_KINDS);

/** The parameters a tab carries. Only strings, because a layout has to survive `JSON.stringify`. */
export function contentToParams(content: PaneContent): Record<string, string> {
  switch (content.kind) {
    case "chat": {
      const params: Record<string, string> = { sessionId: content.sessionId };
      if (content.side) params.side = content.side.kind;
      if (content.side?.botId) params.botId = content.side.botId;
      return params;
    }
    case "preview": {
      const params: Record<string, string> = {};
      if (content.sessionId) params.sessionId = content.sessionId;
      if (content.relpath) params.relpath = content.relpath;
      if (content.attachmentId) params.attachmentId = content.attachmentId;
      if (content.messageId) params.messageId = content.messageId;
      if (content.taskId) params.taskId = content.taskId;
      if (content.forceTree) params.forceTree = "true";
      if (content.siblings?.length) params.siblings = JSON.stringify(content.siblings);
      if (content.projectDir) params.projectDir = content.projectDir;
      return params;
    }
    case "trace": {
      const params: Record<string, string> = { sessionId: content.sessionId };
      if (content.taskId) params.taskId = content.taskId;
      if (content.line) params.line = content.line;
      // The trace is what a tab without a view has always been, so it is not written.
      if (content.view && content.view !== "trace") params.view = content.view;
      if (content.focus) {
        params.focusMessageId = content.focus.messageId;
        if (content.focus.turnId) params.focusTurnId = content.focus.turnId;
      }
      if (content.focusNonce) params.focusNonce = String(content.focusNonce);
      if (content.ticket) params.askTicket = content.ticket;
      if (content.column) params.askColumn = content.column;
      if (content.askNonce) params.askNonce = String(content.askNonce);
      return params;
    }
    case "terminal": {
      const params: Record<string, string> = {};
      if (content.terminalId) params.terminalId = content.terminalId;
      if (content.cwd) params.cwd = content.cwd;
      return params;
    }
    case "workspace":
      return content.selected ? { selected: content.selected } : {};
    case "routines":
    case "spend":
    case "usage":
    case "roles":
      return {};
    case "map":
      return content.taskId ? { sessionId: content.sessionId, taskId: content.taskId } : { sessionId: content.sessionId };
    case "git": {
      const params: Record<string, string> = { sessionId: content.sessionId, projectDir: content.projectDir };
      if (content.view && content.view !== "changes") params.view = content.view;
      if (content.worktree) params.worktree = content.worktree;
      if (content.repo) params.repo = content.repo;
      if (content.pickerNonce) params.pickerNonce = String(content.pickerNonce);
      return params;
    }
    case "web": {
      const params: Record<string, string> = {};
      const url = content.url ? (normalizeWebUrl(content.url) ?? content.url) : "";
      if (url) params.url = url;
      if (content.title) params.title = content.title;
      return params;
    }
    case "filedrop":
      return { sessionId: content.sessionId };
    case "livepage": {
      const path = sanitizeCitedPreviewPath(content.path) ?? content.path;
      const params: Record<string, string> = { path };
      if (content.sessionId) params.sessionId = content.sessionId;
      return params;
    }
    case "mail": {
      const params: Record<string, string> = {};
      if (content.accountId) params.accountId = content.accountId;
      if (content.view) params.view = content.view;
      if (content.threadId) params.threadId = content.threadId;
      return params;
    }
    case "mail-compose":
      return { draftId: content.draftId };
  }
}

/** What a tab stands for, or null when this build does not know the kind. */
export function contentOfTab(tab: WorkbenchTab): PaneContent | null {
  const p = tab.params;
  switch (tab.kind) {
    case "chat":
      return p.sessionId ? { kind: "chat", sessionId: p.sessionId, side: chatSideOf(p) } : null;
    case "preview":
      return {
        kind: "preview",
        sessionId: p.sessionId ?? null,
        relpath: p.relpath ?? null,
        attachmentId: p.attachmentId ?? null,
        messageId: p.messageId ?? null,
        taskId: p.taskId ?? null,
        forceTree: p.forceTree === "true",
        siblings: parsePreviewSiblings(p.siblings),
        ...(p.projectDir ? { projectDir: p.projectDir } : {}),
      };
    case "trace":
      return p.sessionId ? traceContent(p.sessionId, p) : null;
    case "terminal":
      return { kind: "terminal", terminalId: p.terminalId ?? null, cwd: p.cwd ?? null };
    case "workspace":
      return { kind: "workspace", selected: p.selected ?? null };
    case "routines":
      return { kind: "routines" };
    case "spend":
      return { kind: "spend" };
    case "usage":
      return { kind: "usage" };
    case "roles":
      return { kind: "roles" };
    case "map":
      return p.sessionId ? { kind: "map", sessionId: p.sessionId, ...(p.taskId ? { taskId: p.taskId } : {}) } : null;
    case "git":
      return p.sessionId && p.projectDir
        ? {
            kind: "git",
            sessionId: p.sessionId,
            projectDir: p.projectDir,
            ...(isGitPaneView(p.view) ? { view: p.view } : {}),
            ...(p.worktree ? { worktree: p.worktree } : {}),
            ...(p.repo ? { repo: p.repo } : {}),
            ...(nonceOf(p.pickerNonce) ? { pickerNonce: nonceOf(p.pickerNonce) } : {}),
          }
        : null;
    case "web": {
      if (!p.url) return { kind: "web", url: "", ...(p.title ? { title: p.title } : {}) };
      const url = normalizeWebUrl(p.url);
      return url ? { kind: "web", url, ...(p.title ? { title: p.title } : {}) } : null;
    }
    case "filedrop":
      return p.sessionId ? { kind: "filedrop", sessionId: p.sessionId } : null;
    case "livepage": {
      const path = sanitizeCitedPreviewPath(p.path);
      return path ? { kind: "livepage", sessionId: p.sessionId ?? null, path } : null;
    }
    case "mail":
      return {
        kind: "mail",
        ...(p.accountId ? { accountId: p.accountId } : {}),
        ...(p.view ? { view: p.view } : {}),
        ...(p.threadId ? { threadId: p.threadId } : {}),
      };
    case "mail-compose":
      return p.draftId ? { kind: "mail-compose", draftId: p.draftId } : null;
    default:
      return null;
  }
}

export function tabFor(content: PaneContent, id: string): WorkbenchTab {
  return { id, kind: content.kind, params: contentToParams(content) };
}

/** The conversation this pane belongs to, so closing one can release its history. */
export function contentSessionId(content: PaneContent): string | null {
  switch (content.kind) {
    case "chat":
    case "trace":
    case "map":
    case "git":
    case "filedrop":
      return content.sessionId;
    case "preview":
    case "livepage":
      return content.sessionId;
    default:
      return null;
  }
}

export function contentsEqual(a: PaneContent, b: PaneContent): boolean {
  if (a.kind !== b.kind) return false;
  const pa = contentToParams(a);
  const pb = contentToParams(b);
  const keys = new Set([...Object.keys(pa), ...Object.keys(pb)]);
  for (const key of keys) if (pa[key] !== pb[key]) return false;
  return true;
}

/**
 * What the URL should say for the pane the keyboard is in.
 *
 * On the workbench the URL is a deep-link inlet and a mirror of the active pane, not the state of
 * record — that is the layout, in this machine's storage. So only the things that were already
 * URL-addressable come back out here, and the rest of the arrangement stays out of it.
 */
export function overlayFromContent(content: PaneContent | null): UrlOverlay {
  if (!content) return { kind: "none" };
  switch (content.kind) {
    case "chat":
      // The settings over a conversation are what the drawer is on a narrow window.
      if (!content.side) return { kind: "none" };
      return content.side.botId ? { kind: "bot", botId: content.side.botId } : { kind: "session" };
    case "trace":
      return { kind: "trace", taskId: content.taskId };
    case "workspace":
      return { kind: "workspace", selected: content.selected };
    case "routines":
      return { kind: "routines" };
    case "mail":
      return content.threadId ? { kind: "mail", threadId: content.threadId } : { kind: "mail" };
    case "spend":
      return { kind: "spend" };
    default:
      // A desktop terminal tab is one shell and stays in the layout. The phone's page is the
      // only terminal the URL carries, and a tab is not that page. A preview is the
      // conversation's own, and was never an overlay of its own.
      return { kind: "none" };
  }
}

/** The pane a deep link asks for, or null when the link names nothing a pane can show. */
export function contentFromOverlay(overlay: UrlOverlay, sessionId: string | null): PaneContent | null {
  switch (overlay.kind) {
    case "session":
      return sessionId ? { kind: "chat", sessionId, side: { kind: "settings", botId: null } } : null;
    case "bot":
      return sessionId ? { kind: "chat", sessionId, side: { kind: "settings", botId: overlay.botId } } : null;
    case "trace":
      return sessionId
        ? { kind: "trace", sessionId, taskId: overlay.taskId, focus: null, focusNonce: null }
        : null;
    case "workspace":
      return { kind: "workspace", selected: overlay.selected };
    case "routines":
      return { kind: "routines" };
    case "mail":
      return overlay.threadId ? { kind: "mail", threadId: overlay.threadId } : { kind: "mail" };
    case "spend":
      return { kind: "spend" };
    default:
      // The phone's terminal page is not a desktop tab. A link to it opens that page.
      return null;
  }
}

/** A view of a job's flow, including the message it was asked to land on and what another view asked of it. */
function traceContent(sessionId: string, p: Record<string, string>): PaneContent {
  const column = TICKET_STATUS_ORDER.find((status) => status === p.askColumn) ?? null;
  return {
    kind: "trace",
    sessionId,
    taskId: p.taskId ?? null,
    ...(p.line ? { line: p.line } : {}),
    view: traceViewOf(p.view),
    focus: p.focusMessageId ? { messageId: p.focusMessageId, turnId: p.focusTurnId ?? null } : null,
    focusNonce: nonceOf(p.focusNonce),
    ticket: p.askTicket ?? null,
    column,
    askNonce: nonceOf(p.askNonce),
  };
}

function nonceOf(raw: string | undefined): number | null {
  const nonce = Number(raw);
  return Number.isInteger(nonce) && nonce > 0 ? nonce : null;
}

/** Only settings slide over a conversation; any other value a layout carries is nothing open. */
function chatSideOf(p: Record<string, string>): ChatSide | null {
  return p.side === "settings" ? { kind: "settings", botId: p.botId ?? null } : null;
}

function parsePreviewSiblings(value: string | undefined): Attachment[] | null {
  if (!value) return null;
  try {
    const rows: unknown = JSON.parse(value);
    if (!Array.isArray(rows)) return null;
    return rows.filter((row): row is Attachment => row &&
      typeof row.id === "string" && typeof row.message_id === "string" &&
      typeof row.workspace_relpath === "string" && typeof row.original_filename === "string" &&
      typeof row.created_at === "string");
  } catch {
    return null;
  }
}
