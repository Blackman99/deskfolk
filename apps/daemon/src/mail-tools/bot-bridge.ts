/**
 * Thin Bot-side helper exposing authorized mail tools as `ChatTool[]` (ADR 0126).
 * Kept separate so `hop-loop.ts`, `agent-runner.ts`, and `external-runner.ts` each add only one line.
 */
import type { BotRunner, Locale } from "@real-bot/protocol";
import type { ChatTool } from "../prompts";
import { toChatTools } from "../prompts/tool-schema";
import type { Store } from "../store";
import { ALL_MAIL_TOOL_DEFS, availableMailToolsFor } from "./index";

export function botMailChatTools(
  store: Store,
  botId: string,
  runner: BotRunner | null | undefined,
  locale: Locale,
  sessionId = "",
): ChatTool[] {
  const names = availableMailToolsFor(store, {
    surface: "bot",
    actorId: botId,
    sessionId,
    agentKind: runner ?? null,
    permissionMode: store.permissionModeFor(botId),
    tainted: false,
    rootDir: store.workspacePath(),
  });
  if (names.length === 0) return [];
  const defs = names.map((n) => ALL_MAIL_TOOL_DEFS[n]);
  return toChatTools(defs, locale);
}
