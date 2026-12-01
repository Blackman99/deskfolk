/**
 * Bot collaboration tools for workflow engines (`list_playbooks`, `describe_playbook`,
 * `propose_playbook_edit`). Reading is free; proposing an edit validates the full PlaybookDiff
 * upfront, enforces ADR 0105 decision 11 (Bots may not propose shell `command` steps), shows full
 * step/rule details on a `playbook-edit` setup approval card, and writes a reversible revision in
 * `playbook_revisions` only once approved.
 */
import {
  PlaybookDiffError,
  summarizePlaybookDiff,
  validatePlaybookDiff,
  type CustomStep,
  type Locale,
  type PlaybookDiff,
} from "@real-bot/protocol";
import { runCollabTool, type ToolCtx, type ToolResult } from "./collab-tools";
import { setupVerdict } from "./collab-tools/guards";
import { HttpError } from "./errors";
import { engineSystemDefault, promptProblemsError, promptSlot } from "./prompts/book";
import { validatePromptText } from "./prompts/validate";
import { toolFail as fail } from "./tool-result";

export const PLAYBOOK_EDIT_KIND = "playbook-edit";
const REASON_MAX = 500;

function uiLocale(ctx: ToolCtx): Locale {
  return ctx.store.settingsCached().locale === "en" ? "en" : "zh";
}

function requireReason(raw: unknown): string {
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (!reason) throw new HttpError(422, "reason_required", "reason is required");
  if ([...reason].length > REASON_MAX) throw new HttpError(422, "reason_required", `reason is at most ${REASON_MAX} characters`);
  return reason;
}

function mergePlaybookDiff(base: PlaybookDiff, patchRaw: Record<string, unknown>, replace: boolean): Record<string, unknown> {
  if (replace) return patchRaw;
  const merged: Record<string, unknown> = { ...base };
  if (patchRaw.steps && typeof patchRaw.steps === "object" && !Array.isArray(patchRaw.steps)) {
    merged.steps = { ...base.steps, ...(patchRaw.steps as Record<string, unknown>) };
  }
  if ("tools_off" in patchRaw) {
    if (patchRaw.tools_off === null) delete merged.tools_off;
    else merged.tools_off = patchRaw.tools_off;
  }
  if (patchRaw.system && typeof patchRaw.system === "object" && !Array.isArray(patchRaw.system)) {
    merged.system = { ...(base.system ?? {}), ...(patchRaw.system as Record<string, unknown>) };
  }
  if (patchRaw.system_append && typeof patchRaw.system_append === "object" && !Array.isArray(patchRaw.system_append)) {
    merged.system_append = { ...(base.system_append ?? {}), ...(patchRaw.system_append as Record<string, unknown>) };
  }
  if (Array.isArray(patchRaw.custom_steps)) {
    const existing: CustomStep[] = [...(base.custom_steps ?? [])];
    const nextList: unknown[] = [...existing];
    for (const incoming of patchRaw.custom_steps) {
      if (incoming && typeof incoming === "object" && typeof (incoming as { id?: unknown }).id === "string") {
        const idx = nextList.findIndex(
          (item) => item && typeof item === "object" && (item as { id?: unknown }).id === (incoming as { id: string }).id,
        );
        if (idx >= 0) nextList[idx] = incoming;
        else nextList.push(incoming);
      } else {
        nextList.push(incoming);
      }
    }
    merged.custom_steps = nextList;
  }
  return merged;
}

function hasAddedOrModifiedCommandStep(before: readonly CustomStep[] | undefined, after: readonly CustomStep[] | undefined): CustomStep | null {
  const prevById = new Map((before ?? []).map((step) => [step.id, JSON.stringify(step)]));
  for (const step of after ?? []) {
    if (step.run.kind !== "command") continue;
    const prev = prevById.get(step.id);
    if (prev !== JSON.stringify(step)) return step;
  }
  return null;
}

function describeStepForCard(step: CustomStep, en: boolean): string {
  const parts: string[] = [
    `${step.at}`,
    `run=${step.run.kind}`,
    `then=${step.then}`,
  ];
  if (step.match?.tools?.length) parts.push(`tools=[${step.match.tools.join(",")}]`);
  if (step.match?.paths?.length) parts.push(`paths=[${step.match.paths.join(",")}]`);
  if (step.match?.command_regex) parts.push(`regex=/${step.match.command_regex}/`);
  if (step.max_retries !== undefined) parts.push(`max_retries=${step.max_retries}`);
  if (step.run.kind === "model") {
    const snippet = step.run.prompt.length > 200
      ? `${step.run.prompt.slice(0, 199)}… (${en ? `${step.run.prompt.length} chars total` : `共 ${step.run.prompt.length} 字`})`
      : step.run.prompt;
    parts.push(`${en ? "prompt" : "规则"}="${snippet}"`);
  }
  return `${step.name} (${parts.join(", ")})`;
}

function cardDetailLines(before: PlaybookDiff, after: PlaybookDiff, en: boolean): string[] {
  const details: string[] = [];
  const prevSteps = new Map((before.custom_steps ?? []).map((s) => [s.id, s]));
  for (const step of after.custom_steps ?? []) {
    const prev = prevSteps.get(step.id);
    if (!prev || JSON.stringify(prev) !== JSON.stringify(step)) {
      details.push(`  ${prev ? "~" : "+"} ${describeStepForCard(step, en)}`);
    }
  }
  if (after.system_append && JSON.stringify(before.system_append ?? null) !== JSON.stringify(after.system_append)) {
    for (const [loc, text] of Object.entries(after.system_append)) {
      if (!text) continue;
      const snippet = text.length > 240
        ? `${text.slice(0, 239)}… (${en ? `${text.length} chars total` : `共 ${text.length} 字`})`
        : text;
      details.push(`  ${en ? "system_append" : "追加守则"}[${loc}]: ${snippet}`);
    }
  }
  return details;
}

export function listPlaybooksTool(ctx: ToolCtx): ToolResult {
  const list = ctx.store.listPlaybooks();
  const active = ctx.store.playbookFor({ sessionId: ctx.sessionId });
  return {
    ok: true,
    data: {
      default_id: list.default_id,
      active_in_session: active.id,
      items: list.items.map((item) => ({
        id: item.id,
        name: item.name,
        builtin: item.builtin,
        base_id: item.base_id,
        revision: item.revision,
        custom_steps_count: (item.custom_steps ?? []).length,
        updated_at: item.updated_at,
      })),
    },
    emitted: [],
  };
}

export function describePlaybookTool(ctx: ToolCtx, args: Record<string, unknown>): ToolResult {
  const askedId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : null;
  const active = ctx.store.playbookFor({ sessionId: ctx.sessionId });
  const targetId = askedId ?? active.id;
  const playbook = ctx.store.getPlaybook(targetId);
  const revisions = ctx.store.listPlaybookRevisions(targetId).slice(0, 8).map((rev) => ({
    id: rev.id,
    revision: rev.revision,
    op: rev.op,
    actor: rev.actor,
    reason: rev.reason,
    changes: rev.changes,
    undoable: rev.undoable,
    at: rev.created_at,
  }));
  const sessionRow = ctx.store.getSession(ctx.sessionId, { messageLimit: 1 });
  return {
    ok: true,
    data: {
      playbook,
      session_playbook_id: sessionRow.playbook_id ?? null,
      recent_revisions: revisions,
    },
    emitted: [],
  };
}

export function proposePlaybookEditTool(ctx: ToolCtx, args: Record<string, unknown>): ToolResult {
  const reason = requireReason(args.reason);
  if (!args.diff || typeof args.diff !== "object" || Array.isArray(args.diff)) {
    throw new HttpError(422, "invalid_args", "diff must be an object");
  }
  const createFrom = typeof args.create_from === "string" && args.create_from.trim() ? args.create_from.trim() : null;
  const active = ctx.store.playbookFor({ sessionId: ctx.sessionId });
  const targetId = createFrom
    ? createFrom
    : (typeof args.id === "string" && args.id.trim() ? args.id.trim() : active.id);
  const source = ctx.store.getPlaybook(targetId);
  const newName = typeof args.name === "string" && args.name.trim() ? args.name.trim() : null;
  if (createFrom && !newName) {
    throw new HttpError(422, "invalid_args", "name is required when create_from is specified");
  }
  const candidateRaw = mergePlaybookDiff(source.diff, args.diff as Record<string, unknown>, args.replace === true);
  let validated: PlaybookDiff;
  try {
    validated = validatePlaybookDiff(candidateRaw, source.base_id);
  } catch (error) {
    if (error instanceof PlaybookDiffError) return fail("invalid_args", error.message);
    throw error;
  }
  // ADR 0105 decision 11: Bots may propose rule or model steps, never shell command steps.
  const forbiddenCmd = hasAddedOrModifiedCommandStep(source.diff.custom_steps, validated.custom_steps);
  if (forbiddenCmd) {
    return fail(
      "command_step_forbidden",
      `Bots cannot propose command custom steps ("${forbiddenCmd.name}"); only the user may add or edit command steps in Settings.`,
    );
  }
  // Validate full system override against prompt safety rules if present
  if (validated.system) {
    const slot = promptSlot("turn.system");
    for (const [loc, text] of Object.entries(validated.system)) {
      if ((loc === "zh" || loc === "en") && typeof text === "string") {
        const checked = validatePromptText(slot, loc, text, engineSystemDefault(ctx.store, source, loc));
        if (!checked.ok) throw promptProblemsError(checked.problems);
        validated.system[loc] = checked.text;
      }
    }
  }
  const ui = uiLocale(ctx);
  const en = ui === "en";
  const diffLines = summarizePlaybookDiff(
    createFrom ? null : { name: source.name, diff: source.diff },
    { name: newName ?? source.name, diff: validated },
    ui,
  );
  if (!createFrom && diffLines.length === 0 && !args.bind_session) {
    return fail("no_change", "these edits change nothing on the engine");
  }
  if (!ctx.approved && setupVerdict(ctx) === "ask") {
    const heading = createFrom
      ? (en ? `Create custom engine "${newName}" (from ${source.id})` : `新建自定义引擎「${newName}」（基于 ${source.id}）`)
      : (en ? `Update workflow engine: ${source.name ?? source.id}` : `修改分工引擎：${source.name ?? source.id}`);
    const reachParts: string[] = [];
    if (args.bind_session) reachParts.push(en ? "binds this conversation" : "切换当前对话");
    if (!createFrom && !args.bind_session) reachParts.push(en ? `affects sessions using ${source.name ?? source.id}` : `影响使用「${source.name ?? source.id}」的对话`);
    const details = cardDetailLines(source.diff, validated, en);
    const summary = [
      heading,
      en ? `Reason: ${reason.replace(/\s*\n\s*/g, " ")}` : `理由：${reason.replace(/\s*\n\s*/g, " ")}`,
      ...(reachParts.length > 0 ? [en ? `Reach: ${reachParts.join(", ")}` : `影响：${reachParts.join("，")}`] : []),
      ...diffLines.map((line) => `+ ${line}`),
      ...details,
    ].join("\n");
    return {
      ok: false,
      waitApproval: {
        kind_key: PLAYBOOK_EDIT_KIND,
        target: createFrom ? `new:${newName}` : source.id,
        summary,
        run: (opts) =>
          runCollabTool(
            { ...ctx, approved: true, approvalId: opts?.approval_id ?? null, approvalMessageId: opts?.message_id ?? null },
            "propose_playbook_edit",
            args,
          ),
      },
      emitted: [],
    };
  }

  const actorMeta = {
    actor: "bot",
    botId: ctx.botId,
    turnId: ctx.turnId,
    approvalId: ctx.approvalId ?? null,
    messageId: ctx.approvalMessageId ?? null,
    reason,
  };

  let saved = createFrom
    ? ctx.store.createPlaybook({ from: source.id, name: newName!, diff: validated, ...actorMeta })
    : ctx.store.savePlaybook(source.id, { diff: validated, ...actorMeta });
  if (!createFrom && newName && !saved.builtin && newName !== saved.name) {
    saved = ctx.store.renamePlaybook(saved.id, { name: newName, ...actorMeta });
  }

  const emitted: ToolResult["emitted"] = [];
  if (args.bind_session === true) {
    ctx.store.setSessionPlaybook(ctx.sessionId, saved.id);
    emitted.push({ kind: "session", session: ctx.store.getSession(ctx.sessionId, { messageLimit: 1 }) });
  }

  return {
    ok: true,
    data: {
      id: saved.id,
      name: saved.name,
      revision: saved.revision,
      revision_id: saved.revision_id,
      changes: diffLines,
      ...(args.bind_session === true ? { bound_session_id: ctx.sessionId } : {}),
    },
    emitted,
  };
}
