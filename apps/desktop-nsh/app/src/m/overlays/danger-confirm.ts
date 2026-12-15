import type { Bot, BotRunner, ProjectAgent, Provider, SessionSummary } from "@real-bot/protocol";
import type { Copy } from "../copy.ts";
import { projectAgentOf, projectDirLabel } from "../sidebar/project-groups.ts";

/** Async dialog work may update its caller only while this exact confirmation is current. */
export type DangerAction = (isCurrent: () => boolean) => Promise<void>;

export type DangerKind = "bot" | "group" | "project" | "history" | "skill" | "memory" | "provider";

/** Drawer/settings confirms go when that surface closes. A sidebar menu confirm does not. */
export type DangerSource = "drawer" | "menu" | "settings";

export type DangerConfirmState = {
  kind: DangerKind;
  /** Group / history confirms name the session they act on, so they survive a selection change. */
  sessionId?: string;
  botId?: string;
  providerId?: string;
  source?: DangerSource;
  /** What is about to be deleted when no top-level snapshot id resolves it (skill, memory). */
  target?: string;
};

export type DangerTarget = {
  /** What is about to be deleted or cleared (name, title, subject, or summary). */
  target?: string;
  /** Optional second line under `target` (e.g. a project's folder, an endpoint's URL). */
  targetDetail?: string;
  /** Optional agent whose logo identifies the target (e.g. a project session's agent or a local-agent Bot's runner). */
  targetAgent?: BotRunner | ProjectAgent;
};

export type DangerCopy = {
  title: string;
  body: string;
  confirm: string;
  cancel: string;
  /** What is about to be deleted or cleared, shown prominently above the body. */
  target?: string;
  /** Optional secondary context under `target`. */
  targetDetail?: string;
  /** Optional agent whose logo identifies `target`. */
  targetAgent?: BotRunner | ProjectAgent;
  /**
   * A box to tick before confirming, off by default. Clearing a history or deleting a group keeps
   * what you said there (ADR 0040); this is where you ask for it to be erased as well.
   */
  option?: string;
  /** The confirm button's words while it runs; a group's delete can take seconds. */
  busy?: string;
};

/**
 * A group or history confirm used to key off the open session, so a right-click on another row
 * either hid the dialog or showed it for the wrong chat. Bind those kinds to the named session.
 */
export function visibleDangerKind(
  confirm: DangerConfirmState | null,
  ctx: {
    selectedId: string | null;
    sessions: ReadonlyMap<string, { kind: string }>;
    botIds: ReadonlySet<string>;
    providerIds?: ReadonlySet<string>;
  },
): DangerKind | null {
  if (!confirm) return null;
  if (confirm.kind === "group") {
    const id = confirm.sessionId ?? ctx.selectedId;
    if (!id) return null;
    const session = ctx.sessions.get(id);
    if (!session || session.kind !== "group") return null;
    return "group";
  }
  if (confirm.kind === "project") {
    const id = confirm.sessionId ?? ctx.selectedId;
    if (!id || ctx.sessions.get(id)?.kind !== "project") return null;
    return "project";
  }
  if (confirm.kind === "history") {
    const id = confirm.sessionId ?? ctx.selectedId;
    if (!id || !ctx.sessions.has(id)) return null;
    return "history";
  }
  if (confirm.kind === "bot") {
    if (confirm.botId && !ctx.botIds.has(confirm.botId)) return null;
    return "bot";
  }
  if (confirm.kind === "provider") {
    if (confirm.providerId && ctx.providerIds && !ctx.providerIds.has(confirm.providerId)) {
      return null;
    }
    return "provider";
  }
  return confirm.kind;
}

function cleanTarget(target?: string, targetDetail?: string, targetAgent?: BotRunner | ProjectAgent): DangerTarget | undefined {
  const cleanName = target?.trim() || undefined;
  const cleanDetail = targetDetail?.trim() || undefined;
  if (!cleanName && !cleanDetail && !targetAgent) return undefined;
  return {
    ...(cleanName ? { target: cleanName } : {}),
    ...(cleanDetail ? { targetDetail: cleanDetail } : {}),
    ...(targetAgent ? { targetAgent } : {}),
  };
}

function projectSessionDetail(
  session: SessionSummary,
  projectAgentName?: (agent: ProjectAgent) => string,
): string | undefined {
  if (session.kind !== "project") return undefined;
  const agent = projectAgentName?.(projectAgentOf(session));
  const dir = session.project_dir ? projectDirLabel(session.project_dir) : undefined;
  const detail = [agent, dir].filter(Boolean).join(" · ");
  return detail || undefined;
}

/**
 * Resolves what the confirmation dialog is about to delete or clear, so the user always sees the
 * exact Bot, conversation, skill, memory, or endpoint before confirming.
 */
export function dangerTarget(
  confirm: DangerConfirmState | null,
  ctx: {
    selectedId: string | null;
    sessions: ReadonlyMap<string, SessionSummary>;
    bots: ReadonlyMap<string, Pick<Bot, "name" | "runner">>;
    providers?: ReadonlyMap<string, Pick<Provider, "name" | "base_url">>;
    titleOf: (session: SessionSummary) => string;
    projectAgentName?: (agent: ProjectAgent) => string;
  },
): DangerTarget | undefined {
  if (!confirm) return undefined;
  switch (confirm.kind) {
    case "bot": {
      const bot = confirm.botId ? ctx.bots.get(confirm.botId) : undefined;
      return cleanTarget(bot?.name ?? confirm.target, undefined, bot?.runner ?? undefined);
    }
    case "group":
    case "project":
    case "history": {
      const id = confirm.sessionId ?? ctx.selectedId;
      const session = id ? ctx.sessions.get(id) : undefined;
      if (!session) return cleanTarget(confirm.target);
      const agent = session.kind === "project" ? projectAgentOf(session) : undefined;
      return cleanTarget(ctx.titleOf(session), projectSessionDetail(session, ctx.projectAgentName), agent);
    }
    case "provider": {
      const provider = confirm.providerId ? ctx.providers?.get(confirm.providerId) : undefined;
      const name = provider?.name?.trim() || undefined;
      const url = provider?.base_url?.trim() || undefined;
      return cleanTarget(name ?? url ?? confirm.target, name && url ? url : undefined);
    }
    case "skill":
    case "memory":
      return cleanTarget(confirm.target);
  }
}

export function dangerCopy(kind: DangerKind, t: Copy, target?: DangerTarget): DangerCopy {
  const extra = cleanTarget(target?.target, target?.targetDetail, target?.targetAgent);
  switch (kind) {
    case "bot":
      return {
        title: t.sidebar.deleteTitle,
        body: t.sidebar.deleteBody,
        confirm: t.sidebar.confirmDelete,
        cancel: t.sidebar.cancel,
        busy: t.common.deleting,
        ...extra,
      };
    case "group":
      return {
        title: t.detail.deleteGroup,
        body: t.detail.deleteGroupBody,
        confirm: t.detail.confirmDeleteGroup,
        cancel: t.detail.cancel,
        busy: t.common.deleting,
        option: t.detail.eraseQuotes,
        ...extra,
      };
    case "project":
      return {
        title: t.project.deleteTitle,
        body: t.project.deleteBody,
        confirm: t.project.confirmDelete,
        cancel: t.detail.cancel,
        busy: t.common.deleting,
        ...extra,
      };
    case "history":
      return {
        title: t.detail.clearHistory,
        body: t.detail.clearHistoryBody,
        confirm: t.detail.confirmClearHistory,
        cancel: t.detail.cancel,
        busy: t.common.clearing,
        option: t.detail.eraseQuotes,
        ...extra,
      };
    case "skill":
      return {
        title: t.sidebar.skillDelete,
        body: t.sidebar.skillDeleteBody,
        confirm: t.sidebar.skillConfirmDelete,
        cancel: t.sidebar.skillCancel,
        busy: t.common.deleting,
        ...extra,
      };
    case "memory":
      return {
        title: t.sidebar.memoryDelete,
        body: t.sidebar.memoryDeleteBody,
        confirm: t.sidebar.memoryConfirmDelete,
        cancel: t.sidebar.memoryCancel,
        busy: t.common.deleting,
        ...extra,
      };
    case "provider":
      return {
        title: t.settings.providerDeleteTitle,
        body: t.settings.providerDeleteBody,
        confirm: t.settings.providerConfirmDelete,
        cancel: t.settings.providerCancel,
        busy: t.common.deleting,
        ...extra,
      };
  }
}

/** Closing the session drawer used to wipe a confirm that the sidebar menu had just opened. */
export function shouldDropConfirm(
  event: "session-settings-closed" | "session-changed" | "no-session" | "settings-closed",
  confirm: Pick<DangerConfirmState, "kind" | "source"> | null,
): boolean {
  if (!confirm) return false;
  if (confirm.source === "menu") return false;
  if (event === "settings-closed") return confirm.kind === "provider";
  if (event === "session-settings-closed") {
    return confirm.kind === "bot" || confirm.kind === "group" || confirm.kind === "project" || confirm.kind === "history";
  }
  return confirm.kind === "group" || confirm.kind === "project" || confirm.kind === "history";
}
