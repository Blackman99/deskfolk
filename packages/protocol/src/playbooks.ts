/**
 * 引擎 (Playbook, ADR 0085, ADR 0103): how the app wraps a conversation. The floor — lines taken in
 * order, a stop that is a stop, approvals, the spend ledger — stays code under every engine. Whether
 * the conversation works in jobs at all is a step (`jobs`), and so is each of the app's own calls
 * hung on them; an engine says which run and with what numbers, and can carry a System section of
 * its own and leave groups of the app's tools out. The other prompts and the models stay global
 * (ADR 0064, ADR 0077), shown beside the steps that use them.
 *
 * Four engines are built in. What you change is kept as a diff from the built-in it is based on,
 * so a field you never touched follows a new default when the app is updated, and "differs from
 * built-in" and resetting a step come straight from the diff. Not the same thing as the engine
 * level (`engine_level`, ADR 0040), which is how far a data folder has been migrated.
 */
import type { Locale } from "./constants.ts";
import { compactCustomSteps, customStepRuns, validateCustomSteps, type CustomStep, type CustomStepView } from "./custom-steps.ts";
import type { BuiltinModelRole } from "./models.ts";

/** Where a step hangs: what sets it off, in the order Roles draws them. */
export const PLAYBOOK_HOOKS = ["line", "group", "turn", "handed_in", "accepted", "overturned", "compose"] as const;
export type PlaybookHook = (typeof PLAYBOOK_HOOKS)[number];

export const PLAYBOOK_STEP_IDS = [
  "intake",
  "reader",
  "jobs",
  "scribe",
  "derived_checks",
  "large_job",
  "judgement",
  "pacing",
  "compaction",
  "closing",
  "settle",
  "check_backs",
  "pickup",
  "checks",
  "wait_word",
  "escalation",
  "ceiling",
  "retrospective",
  "reflection",
  "composer",
] as const;
export type PlaybookStepId = (typeof PLAYBOOK_STEP_IDS)[number];

export type PlaybookParamUnit = "s" | "min" | "count" | "hops";

/** One number a step runs with: an integer in [min, max]. */
export type PlaybookParamSpec = { key: string; unit: PlaybookParamUnit; min: number; max: number; step: number; default: number };

export type PlaybookStepSpec = {
  id: PlaybookStepId;
  hook: PlaybookHook;
  /** The built-in call it makes, whose model and prompts are set on Roles; null when it makes none of its own. */
  role: BuiltinModelRole | null;
  /** Whether an engine may switch it off. A locked step runs as long as what it requires does; its numbers can still change. */
  switchable: boolean;
  /** What it stands on: with one of these off it does not run, whatever it is set to. */
  requires?: readonly PlaybookStepId[];
  /** May only be off while this other step is off too, because that step cannot do without it. */
  onWhile?: PlaybookStepId;
  params: readonly PlaybookParamSpec[];
};

/** Every step an engine has, in the order Roles walks them; defaults are what the app ran before engines. */
export const PLAYBOOK_STEPS: readonly PlaybookStepSpec[] = [
  { id: "intake", hook: "line", role: null, switchable: false, params: [{ key: "cap_s", unit: "s", min: 5, max: 300, step: 5, default: 45 }] },
  // Jobs read your words: a hand-over waiting on your word (ADR 0084) would wait for good unread.
  { id: "reader", hook: "line", role: "reader", switchable: true, onWhile: "jobs", params: [] },
  // The job kernel as one (ADR 0103): filing a line before it wakes anyone, plans and tickets, work
  // dirs, the end contract, delegation, hand-overs and reviews. They lean on each other, so they go
  // together; off, a conversation's lines never open a job and its Bots are offered no job's tools.
  { id: "jobs", hook: "line", role: null, switchable: true, params: [] },
  { id: "scribe", hook: "line", role: "scribe", switchable: true, requires: ["jobs"], params: [{ key: "adds_max", unit: "count", min: 1, max: 20, step: 1, default: 8 }] },
  // The rules a job can do without, each with a way of going on that already runs for a routine or a
  // small job (ADR 0103): off, your numbers offer no checks, nothing is read as a large job, and so on.
  { id: "derived_checks", hook: "line", role: null, switchable: true, requires: ["jobs"], params: [] },
  { id: "large_job", hook: "line", role: null, switchable: true, requires: ["jobs"], params: [] },
  { id: "judgement", hook: "group", role: "judgement", switchable: true, params: [] },
  // Only asks: a turn calls tools for as long as it works. Until 2026-10-17 the tools were also taken
  // away at a hop limit (160, the video engine 200); long jobs ran into it mid-work.
  { id: "pacing", hook: "turn", role: null, switchable: true, params: [{ key: "check_in_hops", unit: "hops", min: 10, max: 200, step: 5, default: 40 }] },
  { id: "compaction", hook: "turn", role: "compaction", switchable: false, params: [] },
  { id: "closing", hook: "turn", role: null, switchable: true, requires: ["jobs"], params: [] },
  { id: "settle", hook: "turn", role: "organizer", switchable: true, requires: ["jobs"], params: [{ key: "quiet_s", unit: "s", min: 10, max: 600, step: 10, default: 30 }] },
  {
    id: "check_backs", hook: "turn", role: null, switchable: false, params: [
      { key: "min_minutes", unit: "min", min: 1, max: 120, step: 1, default: 5 },
      { key: "per_hour", unit: "count", min: 1, max: 20, step: 1, default: 6 },
    ],
  },
  {
    id: "pickup", hook: "turn", role: null, switchable: true, requires: ["jobs"], params: [
      { key: "orphan_quiet_min", unit: "min", min: 1, max: 60, step: 1, default: 2 },
      { key: "pickups_per_hour", unit: "count", min: 1, max: 12, step: 1, default: 3 },
    ],
  },
  // Not switchable: a hand-over bound to a check of yours waits for it to run, so checks that never
  // ran would hold every such hand-over for good.
  { id: "checks", hook: "handed_in", role: "judge", switchable: false, requires: ["jobs"], params: [] },
  // Off, what is handed over goes through once its gates pass, as a routine's does.
  { id: "wait_word", hook: "handed_in", role: null, switchable: true, requires: ["jobs"], params: [] },
  { id: "escalation", hook: "handed_in", role: null, switchable: true, requires: ["jobs"], params: [{ key: "after_failures", unit: "count", min: 1, max: 10, step: 1, default: 2 }] },
  {
    id: "ceiling", hook: "handed_in", role: null, switchable: true, requires: ["jobs"], params: [
      { key: "streak", unit: "count", min: 2, max: 10, step: 1, default: 3 },
      { key: "attempts", unit: "count", min: 2, max: 20, step: 1, default: 6 },
    ],
  },
  { id: "retrospective", hook: "accepted", role: "retrospective", switchable: true, requires: ["jobs"], params: [] },
  { id: "reflection", hook: "overturned", role: "reflection", switchable: true, requires: ["jobs"], params: [] },
  { id: "composer", hook: "compose", role: "composer", switchable: false, params: [] },
];

export function playbookStep(id: PlaybookStepId): PlaybookStepSpec {
  return PLAYBOOK_STEPS.find((step) => step.id === id)!;
}

export function isPlaybookStepId(value: unknown): value is PlaybookStepId {
  return typeof value === "string" && (PLAYBOOK_STEP_IDS as readonly string[]).includes(value);
}

/** One step as an engine runs it. */
export type PlaybookStepSetting = { on: boolean; params: Record<string, number> };
export type PlaybookResolved = Record<PlaybookStepId, PlaybookStepSetting>;

/**
 * The groups of the app's tools an engine can leave out (ADR 0103): what a Bot can reach, not how it
 * works. Files and speaking are what a turn is; plans and hand-overs go with `jobs`; a Bot's profile,
 * skills and memory are what make it one, and annotations come to it on your lines anyway.
 */
export const ENGINE_TOOL_KINDS = ["roster", "routines", "setup", "prompts"] as const;
export type EngineToolKind = (typeof ENGINE_TOOL_KINDS)[number];

export function isEngineToolKind(value: unknown): value is EngineToolKind {
  return typeof value === "string" && (ENGINE_TOOL_KINDS as readonly string[]).includes(value);
}

/** The longest System section of its own an engine takes, in characters (the prompts' own check is tighter). */
export const PLAYBOOK_SYSTEM_MAX = 50_000;
/** The longest appended engine rules block, in characters. */
export const PLAYBOOK_APPEND_MAX = 10_000;

/**
 * The most a whole difference may hold, as JSON characters: two System sections at their longest and
 * every step of your own at its longest fit (ADR 0105). The phone's route allows the same.
 */
export const PLAYBOOK_DIFF_MAX = 200_000;

/** What an engine changes from what it is based on; only what differs. */
export type PlaybookStepDiff = { on?: boolean; params?: Record<string, number> };
export type PlaybookDiff = {
  v: 1;
  steps: Partial<Record<PlaybookStepId, PlaybookStepDiff>>;
  /** Its own System section, by language: whole, yours, and no update touches it. */
  system?: Partial<Record<Locale, string>>;
  /** Appended after the System section, by language, preserved across built-in updates. */
  system_append?: Partial<Record<Locale, string>>;
  /** The groups of tools its Bots are not offered. */
  tools_off?: EngineToolKind[];
  /** Steps of your own (ADR 0105), in the order you made them; no built-in has any. */
  custom_steps?: CustomStep[];
};

export const BUILTIN_PLAYBOOK_IDS = ["general", "video", "coding", "plain"] as const;
export type BuiltinPlaybookId = (typeof BUILTIN_PLAYBOOK_IDS)[number];
/** The engine a conversation runs when neither it nor Settings names one. */
export const DEFAULT_PLAYBOOK_ID: BuiltinPlaybookId = "general";

export function isBuiltinPlaybookId(value: unknown): value is BuiltinPlaybookId {
  return typeof value === "string" && (BUILTIN_PLAYBOOK_IDS as readonly string[]).includes(value);
}

export function emptyPlaybookDiff(): PlaybookDiff {
  return { v: 1, steps: {} };
}

/**
 * The built-in engines, each as what it changes from the defaults above. The first three are one way
 * of working, tuned on the usage history to 2026-10-11 (ADR 0085 has the numbers):
 * - 通用 (general), the default: no scribe, no reflection — no requirement written down and no card
 *   proposed behind your back. Most lines there are a question and its answer: the scribe came back
 *   empty on 30% of them. The retrospective runs (from 2026-10-14): Bots that learn from a delivery
 *   are part of what the app promises, so a fresh install has them; the two of 15 that looked back on
 *   one-line "jobs" were a migration's, made once. The settle stays: it is what keeps a job's board true.
 * - 视频 (video): the scribe stays (79 calls, 109 entries), the settle waits a minute so a fan-out of
 *   shots is filed once, check-backs are 15 minutes apart and three an hour (13 of 22 woke to nothing
 *   new, some 53 hops each), no model escalation (it only raised Claude Code's effort, and the
 *   send-backs were about likeness), and the ceiling's backstop comes a hand-over sooner.
 * - 代码 (coding): the scribe off (one entry from two calls); the rest as before, the data being thin.
 * The fourth is not using it (ADR 0103):
 * - 自由 (plain): no jobs, and nobody asking a long run how it is going. Your lines still read for a
 *   stop or a go on: a stop that is a stop has cost too many incidents to lose by choosing an engine.
 */
export const BUILTIN_PLAYBOOKS: Record<BuiltinPlaybookId, PlaybookDiff> = {
  general: { v: 1, steps: { scribe: { on: false }, reflection: { on: false } } },
  video: {
    v: 1,
    steps: {
      settle: { params: { quiet_s: 60 } },
      check_backs: { params: { min_minutes: 15, per_hour: 3 } },
      escalation: { on: false },
      ceiling: { params: { attempts: 5 } },
    },
  },
  coding: { v: 1, steps: { scribe: { on: false } } },
  plain: { v: 1, steps: { jobs: { on: false }, pacing: { on: false } } },
};

/** What every step runs with before any engine changes it. */
export function playbookDefaults(): PlaybookResolved {
  const out = {} as PlaybookResolved;
  for (const step of PLAYBOOK_STEPS) {
    out[step.id] = { on: true, params: Object.fromEntries(step.params.map((param) => [param.key, param.default])) };
  }
  return out;
}

/** What each step is set to, before asking whether what it stands on runs. */
function applyDiff(base: PlaybookResolved, diff: PlaybookDiff | null | undefined): PlaybookResolved {
  const out = {} as PlaybookResolved;
  for (const step of PLAYBOOK_STEPS) {
    const from = base[step.id];
    const change = diff?.steps[step.id];
    out[step.id] = {
      on: step.switchable && typeof change?.on === "boolean" ? change.on : from.on,
      // Only the numbers the step still has: a stored diff can name one since retired (pacing.hop_limit).
      params: { ...from.params, ...Object.fromEntries(Object.entries(change?.params ?? {}).filter(([key]) => key in from.params)) },
    };
  }
  return out;
}

function builtinSettings(id: BuiltinPlaybookId): PlaybookResolved {
  return applyDiff(playbookDefaults(), BUILTIN_PLAYBOOKS[id]);
}

/**
 * What runs, given what each step is set to: a step goes off with what it requires, and one that
 * another cannot do without stays on while that one runs. Worked out last and from the settings, so
 * an engine that switches `jobs` back on gets the steps under it as they were set.
 */
function running(set: PlaybookResolved): PlaybookResolved {
  const out = {} as PlaybookResolved;
  for (const step of PLAYBOOK_STEPS) {
    const on = (set[step.id].on || (step.onWhile !== undefined && set[step.onWhile].on)) && !step.requires?.some((id) => !set[id].on);
    out[step.id] = { on, params: set[step.id].params };
  }
  return out;
}

/** What a built-in engine runs. */
export function builtinPlaybook(id: BuiltinPlaybookId): PlaybookResolved {
  return running(builtinSettings(id));
}

/** What an engine runs: its built-in, with your changes over it. */
export function resolvePlaybook(base: BuiltinPlaybookId, diff: PlaybookDiff | null | undefined): PlaybookResolved {
  return running(applyDiff(builtinSettings(base), diff));
}

/** The steps that do not run while this one is off. */
export function stepsRequiring(id: PlaybookStepId): PlaybookStepId[] {
  return PLAYBOOK_STEPS.filter((step) => step.requires?.includes(id)).map((step) => step.id);
}

/** Why a step is not running although it could: the step it stands on that is off; null when nothing stops it. */
export function stoppedBy(id: PlaybookStepId, resolved: PlaybookResolved): PlaybookStepId | null {
  return playbookStep(id).requires?.find((other) => !resolved[other].on) ?? null;
}

export class PlaybookDiffError extends Error {}

function validateLocalizedMap(raw: unknown, where: string, maxChars: number): Partial<Record<Locale, string>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PlaybookDiffError(`${where} must be an object`);
  const texts: Partial<Record<Locale, string>> = {};
  for (const [locale, text] of Object.entries(raw as Record<string, unknown>)) {
    if (locale !== "zh" && locale !== "en") throw new PlaybookDiffError(`${where}: unknown language ${locale}`);
    if (typeof text !== "string" || !text.trim()) throw new PlaybookDiffError(`${where}.${locale} must be text`);
    if (text.length > maxChars) throw new PlaybookDiffError(`${where}.${locale} is at most ${maxChars} characters`);
    texts[locale] = text;
  }
  return texts;
}

/**
 * A diff as the API takes it: known steps only, `on` only on a step that can be switched off, known
 * numbers only, each an integer in its range. Throws {@link PlaybookDiffError} with what is wrong.
 */
export function validatePlaybookDiff(value: unknown, base: BuiltinPlaybookId): PlaybookDiff {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PlaybookDiffError("diff must be an object");
  const raw = value as Record<string, unknown>;
  const allowedKeys = new Set(["v", "steps", "system", "system_append", "tools_off", "custom_steps"]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) throw new PlaybookDiffError(`diff: unknown field ${key}`);
  }
  if (raw.v !== undefined && raw.v !== 1) throw new PlaybookDiffError("diff.v must be 1");
  const steps = raw.steps ?? {};
  if (!steps || typeof steps !== "object" || Array.isArray(steps)) throw new PlaybookDiffError("diff.steps must be an object");
  const out: PlaybookDiff = emptyPlaybookDiff();
  for (const [id, change] of Object.entries(steps as Record<string, unknown>)) {
    if (!isPlaybookStepId(id)) throw new PlaybookDiffError(`unknown step: ${id}`);
    const spec = playbookStep(id);
    if (!change || typeof change !== "object" || Array.isArray(change)) throw new PlaybookDiffError(`${id} must be an object`);
    const { on, params, ...rest } = change as { on?: unknown; params?: unknown };
    if (Object.keys(rest).length > 0) throw new PlaybookDiffError(`${id}: unknown field ${Object.keys(rest)[0]}`);
    const kept: PlaybookStepDiff = {};
    if (on !== undefined) {
      if (typeof on !== "boolean") throw new PlaybookDiffError(`${id}.on must be true or false`);
      if (!spec.switchable) throw new PlaybookDiffError(`${id} always runs; it cannot be switched off`);
      kept.on = on;
    }
    if (params !== undefined) {
      if (!params || typeof params !== "object" || Array.isArray(params)) throw new PlaybookDiffError(`${id}.params must be an object`);
      const numbers: Record<string, number> = {};
      for (const [key, number] of Object.entries(params as Record<string, unknown>)) {
        const param = spec.params.find((candidate) => candidate.key === key);
        if (!param) throw new PlaybookDiffError(`${id}: unknown number ${key}`);
        if (typeof number !== "number" || !Number.isInteger(number) || number < param.min || number > param.max) {
          throw new PlaybookDiffError(`${id}.${key} must be a whole number from ${param.min} to ${param.max}`);
        }
        numbers[key] = number;
      }
      if (Object.keys(numbers).length > 0) kept.params = numbers;
    }
    if (kept.on !== undefined || kept.params) out.steps[id] = kept;
  }
  if (raw.system !== undefined) {
    out.system = validateLocalizedMap(raw.system, "diff.system", PLAYBOOK_SYSTEM_MAX);
  }
  if (raw.system_append !== undefined) {
    out.system_append = validateLocalizedMap(raw.system_append, "diff.system_append", PLAYBOOK_APPEND_MAX);
  }
  if (raw.tools_off !== undefined) {
    if (!Array.isArray(raw.tools_off)) throw new PlaybookDiffError("diff.tools_off must be a list");
    for (const kind of raw.tools_off) {
      if (!isEngineToolKind(kind)) throw new PlaybookDiffError(`diff.tools_off: ${String(kind)} cannot be left out`);
    }
    out.tools_off = raw.tools_off as EngineToolKind[];
  }
  if (raw.custom_steps !== undefined) {
    out.custom_steps = validateCustomSteps(raw.custom_steps, (message) => {
      throw new PlaybookDiffError(message);
    });
  }
  const set = applyDiff(builtinSettings(base), out);
  for (const step of PLAYBOOK_STEPS) {
    if (step.onWhile && !set[step.id].on && set[step.onWhile].on) throw new PlaybookDiffError(`${step.id} can only be off while ${step.onWhile} is off`);
  }
  const compact = compactPlaybookDiff(base, out);
  if (JSON.stringify(compact).length > PLAYBOOK_DIFF_MAX) throw new PlaybookDiffError(`an engine's changes are at most ${PLAYBOOK_DIFF_MAX} characters`);
  return compact;
}

function orderLocales(map?: Partial<Record<Locale, string>>): Partial<Record<Locale, string>> | undefined {
  if (!map) return undefined;
  const out = { ...(map.zh ? { zh: map.zh } : {}), ...(map.en ? { en: map.en } : {}) };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** A diff with only what differs from the built-in left in it. */
export function compactPlaybookDiff(base: BuiltinPlaybookId, diff: PlaybookDiff): PlaybookDiff {
  const builtin = builtinSettings(base);
  const out = emptyPlaybookDiff();
  for (const step of PLAYBOOK_STEPS) {
    const change = diff.steps[step.id];
    if (!change) continue;
    const kept: PlaybookStepDiff = {};
    if (change.on !== undefined && change.on !== builtin[step.id].on) kept.on = change.on;
    const params = Object.fromEntries(Object.entries(change.params ?? {}).filter(([key, value]) => builtin[step.id].params[key] !== value));
    if (Object.keys(params).length > 0) kept.params = params;
    if (kept.on !== undefined || kept.params) out.steps[step.id] = kept;
  }
  // No built-in has any of these: whatever is set differs. In one order, so the same choice reads the same.
  const system = orderLocales(diff.system);
  if (system) out.system = system;
  const append = orderLocales(diff.system_append);
  if (append) out.system_append = append;
  const off = ENGINE_TOOL_KINDS.filter((kind) => diff.tools_off?.includes(kind));
  if (off.length > 0) out.tools_off = off;
  if (diff.custom_steps && diff.custom_steps.length > 0) out.custom_steps = compactCustomSteps(diff.custom_steps);
  return out;
}

/** Human-readable change lines between two engine snapshots, for history and Bot approval cards. */
export function summarizePlaybookDiff(
  before: { name: string | null; diff: PlaybookDiff } | null,
  after: { name: string | null; diff: PlaybookDiff } | null,
  locale: Locale = "zh",
): string[] {
  const en = locale === "en";
  if (!before && after) return [en ? `Created${after.name ? ` "${after.name}"` : ""}` : `新建${after.name ? `「${after.name}」` : ""}`];
  if (before && !after) return [en ? `Removed${before.name ? ` "${before.name}"` : ""}` : `删除${before.name ? `「${before.name}」` : ""}`];
  if (!before || !after) return [];
  const lines: string[] = [];
  if (before.name !== after.name && after.name) {
    lines.push(en ? `Name: ${before.name ?? "—"} → ${after.name}` : `名称：${before.name ?? "—"} → ${after.name}`);
  }
  for (const id of PLAYBOOK_STEP_IDS) {
    const a = before.diff.steps[id];
    const b = after.diff.steps[id];
    if (JSON.stringify(a ?? null) === JSON.stringify(b ?? null)) continue;
    const parts: string[] = [];
    if (a?.on !== b?.on && b?.on !== undefined) parts.push(b.on ? (en ? "on" : "开") : (en ? "off" : "关"));
    else if (a?.on !== undefined && b?.on === undefined) parts.push(en ? "reset switch" : "恢复默认开关");
    const paramKeys = new Set([...Object.keys(a?.params ?? {}), ...Object.keys(b?.params ?? {})]);
    for (const k of paramKeys) {
      if (a?.params?.[k] !== b?.params?.[k]) parts.push(`${k}=${b?.params?.[k] ?? (en ? "default" : "默认")}`);
    }
    lines.push(`${id}: ${parts.join(", ") || (en ? "reset" : "恢复默认")}`);
  }
  if (JSON.stringify(before.diff.system ?? null) !== JSON.stringify(after.diff.system ?? null)) {
    lines.push(en ? (after.diff.system ? "Updated System section" : "Restored built-in System section") : (after.diff.system ? "修改了专属系统指令" : "恢复内置系统指令"));
  }
  if (JSON.stringify(before.diff.system_append ?? null) !== JSON.stringify(after.diff.system_append ?? null)) {
    lines.push(en ? (after.diff.system_append ? "Updated appended System rules" : "Cleared appended System rules") : (after.diff.system_append ? "修改了追加系统守则" : "清空了追加系统守则"));
  }
  if (JSON.stringify(before.diff.tools_off ?? null) !== JSON.stringify(after.diff.tools_off ?? null)) {
    lines.push(en ? `Tools off: ${(after.diff.tools_off ?? []).join(", ") || "none"}` : `停用工具组：${(after.diff.tools_off ?? []).join("、") || "无"}`);
  }
  const oldSteps = new Map((before.diff.custom_steps ?? []).map((s) => [s.id, s]));
  const newSteps = new Map((after.diff.custom_steps ?? []).map((s) => [s.id, s]));
  for (const [id, step] of newSteps) {
    const prev = oldSteps.get(id);
    if (!prev) lines.push(en ? `+ Custom step "${step.name}" (${step.at})` : `+ 新增环节「${step.name}」（${step.at}）`);
    else if (JSON.stringify(prev) !== JSON.stringify(step)) lines.push(en ? `~ Custom step "${step.name}"` : `~ 修改环节「${step.name}」`);
  }
  for (const [id, step] of oldSteps) {
    if (!newSteps.has(id)) lines.push(en ? `- Removed step "${step.name}"` : `- 删除环节「${step.name}」`);
  }
  return lines;
}

/** An engine's steps of your own as the API shows them: each with whether it runs there. */
export function customStepViews(diff: PlaybookDiff, resolved: PlaybookResolved): CustomStepView[] {
  return (diff.custom_steps ?? []).map((step) => ({ ...step, running: customStepRuns(step, resolved.jobs.on) }));
}

/** An engine as the API shows it. */
export type Playbook = {
  /** A built-in's own id (`general`, `video`, `coding`), or a custom engine's. */
  id: string;
  builtin: boolean;
  /** The built-in it is based on: itself for a built-in. */
  base_id: BuiltinPlaybookId;
  /** A custom engine's name; null for a built-in, which the app names. */
  name: string | null;
  /** How many times it has been changed; 0 is as built in. */
  revision: number;
  /** The latest change, for `if_revision`; null when never changed. */
  revision_id: string | null;
  /** What you changed from the built-in. */
  diff: PlaybookDiff;
  /** What it runs. */
  resolved: PlaybookResolved;
  /** Its steps of your own (ADR 0105); empty for one with none, and on a server from before them. */
  custom_steps?: CustomStepView[];
  updated_at: string | null;
};

export type PlaybookRevisionOp = "create" | "edit" | "reset" | "rename" | "delete" | "undo";

/** One change to an engine, kept for its history; never rewritten. */
export type PlaybookRevision = {
  id: string;
  playbook_id: string;
  revision: number;
  op: PlaybookRevisionOp;
  /** `user`, `app`, or the id of the Bot that proposed it. */
  actor: string;
  bot_id: string | null;
  turn_id: string | null;
  approval_id: string | null;
  message_id: string | null;
  reason: string | null;
  before: { name: string | null; diff: PlaybookDiff } | null;
  after: { name: string | null; diff: PlaybookDiff } | null;
  /** Human-readable field diff summary (computed on read). */
  changes?: string[];
  /** True when this is the latest revision and can be undone in one click. */
  undoable?: boolean;
  created_at: string;
};

/** What moving to an engine with no jobs would leave standing (ADR 0103). */
export type PlaybookImpact = {
  /** The conversations it would move. */
  sessions: number;
  /** The jobs still open in them, which stop where they are until those conversations move back. */
  open_jobs: number;
};

export type PlaybookList = {
  /** The engine a conversation runs unless it names one (Settings). */
  default_id: string;
  items: Playbook[];
};
