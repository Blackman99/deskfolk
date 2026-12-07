import type { ToolCtx, ToolResult } from "../collab-tools";
import { executeShowPage } from "../live-page-tool";
import { describeLivePageFormat } from "@real-bot/protocol/live-page-guide";
import { toolFail as fail } from "../tool-result";

export function showPageTool(ctx: ToolCtx, args: Record<string, unknown>): ToolResult {
  const workspacePath = ctx.store.settingsCached().workspace_path;
  if (!workspacePath) return fail("unavailable", "workspace path is not configured");
  const outcome = executeShowPage({
    store: ctx.store,
    sessionId: ctx.sessionId,
    rootDir: workspacePath,
    workDir: ctx.workDir ?? null,
    storeRelative: true,
    turnId: ctx.turnId,
    runId: null,
    rawPath: args.path,
    rawTitle: args.title,
  });
  if (!outcome.ok) {
    return {
      ok: false,
      error: { code: outcome.code, message: outcome.message },
      ...(outcome.problems ? { data: { problems: outcome.problems, ...(outcome.examples ? { examples: outcome.examples } : {}) } } : {}),
      emitted: [],
    };
  }
  return {
    ok: true,
    data: {
      id: outcome.record.id,
      path: outcome.record.path,
      title: outcome.record.title,
      stats: outcome.stats,
      warnings: outcome.warnings,
    },
    emitted: [],
  };
}

/** How to write a live page (ADR 0120, addendum 2): the guide, whole or one topic. Reads nothing of the user's. */
export function describePageTool(ctx: ToolCtx, args: Record<string, unknown>): ToolResult {
  const topic = typeof args.topic === "string" && args.topic.trim() ? args.topic.trim() : undefined;
  const lang = ctx.store.settingsCached().locale === "en" ? "en" : "zh";
  return { ok: true, data: { guide: describeLivePageFormat({ topic, lang }) }, emitted: [] };
}
