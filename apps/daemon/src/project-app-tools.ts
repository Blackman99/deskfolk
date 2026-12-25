/**
 * Shared helpers for Deskfolk's own MCP/app tools mounted inside project sessions
 * (`consult`, `describe_page`, `show_page`, and authorized `mail_*` tools).
 *
 * Every project runner (Claude Code, Codex, Antigravity, Grok, OpenCode, ZCode, and Endpoint)
 * recognizes app-owned tools via `isDeskfolkAppTool` so authorization and approval decisions
 * stay centralized in the daemon rather than duplicated across 6 runner files.
 */
import type { AgentRunApproval } from "@real-bot/protocol";
import { DESCRIBE_PAGE_TOOL, SHOW_PAGE_TOOL } from "./live-page-tool";

export const DESKFOLK_APP_MCP_SERVER = "deskfolk" as const;

export const MAIL_TOOL_NAME_LIST = [
  "mail_overview",
  "mail_search",
  "mail_read",
  "mail_draft",
  "mail_organize",
  "mail_save_attachment",
  "mail_send",
  "mail_manage",
] as const;

export type MailToolName = (typeof MAIL_TOOL_NAME_LIST)[number];

export const MAIL_TOOL_NAME_SET: ReadonlySet<string> = new Set(MAIL_TOOL_NAME_LIST);

const CORE_APP_TOOLS: ReadonlySet<string> = new Set([
  "consult",
  DESCRIBE_PAGE_TOOL,
  SHOW_PAGE_TOOL,
  ...MAIL_TOOL_NAME_LIST,
]);

/** Strip vendor MCP prefixes (`mcp__deskfolk__`, `mcp_deskfolk_`, `deskfolk__`, `deskfolk_`, `deskfolk.`) to bare tool name. */
export function bareDeskfolkToolName(rawName: string, server: string = DESKFOLK_APP_MCP_SERVER): string {
  const escaped = server.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return rawName.replace(new RegExp(`^(?:mcp__|mcp_)?${escaped}(?:__|_|\\.)`), "");
}

/** True when `rawName` refers to one of Deskfolk's own app-mounted MCP tools. */
export function isDeskfolkAppTool(rawName: string, server: string = DESKFOLK_APP_MCP_SERVER): boolean {
  const bare = bareDeskfolkToolName(rawName, server);
  if (!CORE_APP_TOOLS.has(bare)) return false;
  // Require server prefix when the name has any prefix, or exact bare name for direct endpoint dispatch.
  return rawName === bare || rawName !== bareDeskfolkToolName(rawName, "__none__");
}

export function isMailToolName(rawName: string, server: string = DESKFOLK_APP_MCP_SERVER): boolean {
  return MAIL_TOOL_NAME_SET.has(bareDeskfolkToolName(rawName, server));
}

/**
 * Optional runner-provided callbacks passed into `consult.mount(sessionId, runId, hooks)` so
 * daemon-side app tools (like `mail_send` / `mail_manage`) can trigger the project run's native
 * approval card and query/update session-level taint & plan mode.
 */
export type ProjectAppToolHooks = {
  /** Opens a project-run approval card and waits for the user's allow/deny (or timeout). */
  waitApproval?: (approval: AgentRunApproval, timeoutMs?: number) => Promise<"allow" | "deny" | "timeout">;
  /** Current plan-mode flag of the live project run, if known. */
  isPlanMode?: () => boolean;
};
