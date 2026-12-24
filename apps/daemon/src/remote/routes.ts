import { CONSULT_MEMBERS_MAX, ANNOTATION_REMOTE_CROP_BASE64_MAX, BOT_RUNNERS, BUILTIN_MODEL_ROLES, BUILTIN_PLAYBOOK_IDS, PLAYBOOK_DIFF_MAX, CLAUDE_EFFORTS, CLIENT_ONLY_CONTROL_OFFERS, CONTROL_NOTE_MAX, CONTROL_OFFERS, FILE_DROP_SESSION_ID, GIT_DIFF_BASES, GITHUB_LIST_FILTERS, LIVE_PAGE_STATES, PERMISSION_MODES, PROJECT_AGENTS, SPEECH_AUDIO_BASE64_MAX, SPEECH_FORMATS, SPEECH_PRESET_IDS, TRANSLATE_TEXT_MAX } from "@real-bot/protocol";
import type { RemoteRequest } from "@real-bot/remote";
import { HttpError } from "../errors";
import { isUlid } from "../ids";

type Check = (value: unknown) => boolean;
type Fields = Record<string, Check>;
const string: Check = v => typeof v === "string";
const bool: Check = v => typeof v === "boolean";
const id: Check = v => typeof v === "string" && isUlid(v);
const nullable = (check: Check): Check => v => v === null || check(v);
const list = (check: Check): Check => v => Array.isArray(v) && v.length <= 1000 && v.every(check);
const one = (...values: unknown[]): Check => v => values.includes(v);
const object = (fields: Fields, required: string[] = []): Check => v => !!v && typeof v === "object" && !Array.isArray(v) &&
  Object.entries(v).every(([k, value]) => Object.hasOwn(fields, k) && fields[k](value)) && required.every(k => Object.hasOwn(v, k));
const rate: Check = v => typeof v === "number" && Number.isFinite(v) && v >= 0;
const pricing = object({ input: rate, output: rate, cached_input: rate }, ["input", "output"]);
const positive: Check = v => typeof v === "number" && Number.isFinite(v) && v > 0;
const models = list(v => string(v) || object({ name: string, price: nullable(v => typeof v === "number" && Number.isFinite(v)), pricing, thinking_levels: list(string), strengths: list(string),
  max_output: nullable(v => positive(v) && Number.isInteger(v)), stream_tps_p10: nullable(positive), context_window: nullable(v => positive(v) && Number.isInteger(v)), reasoning_effective: nullable(bool), input_image: nullable(bool) }, ["name"])(v));
const schedule: Check = v => object({ kind: one("daily"), time: string }, ["kind", "time"])(v) ||
  object({ kind: one("weekly"), time: string, weekdays: list(string) }, ["kind", "time", "weekdays"])(v);
// A local agent's effort level: a short word; the daemon checks it against the runner's own list (ADR 0079).
const effort: Check = v => typeof v === "string" && /^[a-z]{2,12}$/.test(v);
const runner = one(...BOT_RUNNERS);
const permissionMode = one(...PERMISSION_MODES);
const bot = { name: string, duties: string, boundaries: string, avatar: nullable(string), model: nullable(string), provider_id: nullable(id), thinking_level: nullable(string), runner: nullable(runner), agent_model: nullable(string),
  agent_effort: nullable(effort), agent_config_dir: nullable(string), agent_custom_id: nullable(string), permission_mode: nullable(permissionMode) };
const apiFormat = one("openai", "anthropic");
const provider = { name: string, base_url: string, api_format: apiFormat, api_key: string, models, available_models: list(string), default_model: nullable(string) };
const mcp = { name: string, transport: one("stdio", "http"), command: string, args: list(string), url: string,
  headers: list(object({ name: string, value: string }, ["name", "value"])), auth: string, enabled: bool, usage_note: nullable(string) };
const skill = { name: string, description: string, body: string, uses: list(string), enabled: bool };
const routine = { title: string, instruction: string, schedule, enabled: bool };
const revision = { if_revision: string };
type Route = { method: RemoteRequest["method"]; path: RegExp; body?: Fields; required?: string[]; query?: Fields; queryRequired?: string[]; patch?: boolean };
const entity = `(?:[0-9A-HJKMNP-TV-Z]{26}|${FILE_DROP_SESSION_ID})`;
const path = (pattern: string) => new RegExp(`^/v1/${pattern.replaceAll(":id", entity)}$`);
const routes: Route[] = [];
function add(method: Route["method"], pattern: string, body?: Fields, required?: string[], patch = false): void {
  routes.push({ method, path: path(pattern), body, required, patch });
}
function get(pattern: string, query?: Fields, queryRequired?: string[]): void { routes.push({ method: "GET", path: path(pattern), query, queryRequired }); }
get("(snapshot|settings|providers|bots|sessions|mcp-servers|skills|memories|routines|credential-operations|capabilities)");
get("(providers|bots|sessions|attachments|requests|tasks|skills)/:id");
get("sessions/:id/(judgements|routes|composer-suggestions)");
// ADR 0050: quality events, the report and lessons; marking a turn's trouble as the model's.
get("quality/events", { bot_id: string, ticket_id: string, category: one("model", "pipeline", "execution", "review_miss", "unclear", "orchestration"), limit: v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) });
get("quality/report", { days: v => typeof v === "string" && /^[1-9][0-9]?$/.test(v) });
get("lessons", { status: one("candidate", "active", "retired") });
get("shared-skills");
// ADR 0061: your Claude plan's usage, as your Claude Code reads it.
get("claude-usage", { refresh: one("1") });
// Your Claude Code (ADR 0061): seen and set up from the phone as on the Mac.
get("runtime/claude-code"); add("POST", "runtime/claude-code/detect");
add("PUT", "runtime/claude-code/path", { path: nullable(string) }, ["path"]);
add("PUT", "runtime/claude-code/accounts", { config_dirs: list(string) }, ["config_dirs"]);
// Project sessions (ADR 0095): your terminal Claude Code sessions to carry on, a new or imported
// session, its newest run, where a path its agent cites is, and your answer or Stop on a run.
get("runtime/claude-code/sessions", { limit: v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) });
// Any agent's terminal sessions to carry on (Codex, ADR 0099 addendum).
get(`runtime/agents/(${PROJECT_AGENTS.join("|")})/sessions`, { limit: v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) });
const projectEffort = one(...CLAUDE_EFFORTS, "none", "off", "minimal", "min", "default", "extra_high", "maximum");
add("POST", "project-sessions", { agent: one(...PROJECT_AGENTS), dir: string, config_dir: nullable(string),
  provider_id: nullable(string), model: nullable(string), effort: nullable(projectEffort),
  import: object({ session_id: string, config_dir: nullable(string) }, ["session_id"]) });
get("project-sessions/:id/(run|replay|commands|tasks)");
get("project-sessions/:id/locate", { path: string }, ["path"]);
// Read-only Git & GitHub views for project sessions (ADR 0118).
const boundedStr = (max: number): Check => v => typeof v === "string" && v.length <= max;
const gitRepoParam = boundedStr(1024);
const gitWtParam = boundedStr(4096);
const gitRelPath = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 4096;
const gitCommitOid: Check = v => typeof v === "string" && /^[0-9a-f]{7,40}$/i.test(v);
const gitDiffMaxBytes: Check = v => typeof v === "string" && /^[1-9][0-9]{4,5}$/.test(v) && Number(v) >= 16_384 && Number(v) <= 716_800;
const gitLogLimit: Check = v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) && Number(v) <= 500;
const gitLogSkip: Check = v => typeof v === "string" && /^(0|[1-9][0-9]{0,5})$/.test(v);
get("project-sessions/:id/git", { repo: gitRepoParam, worktree: gitWtParam, quick: one("1"), other: one("1") });
get("project-sessions/:id/git/tree", { refresh: one("1") });
get("project-sessions/:id/git/changes", { base: one(...GIT_DIFF_BASES), scope: one("repo", "dir"), repo: gitRepoParam, worktree: gitWtParam });
get("project-sessions/:id/git/diff", { path: gitRelPath, base: one(...GIT_DIFF_BASES), commit: gitCommitOid, repo: gitRepoParam, worktree: gitWtParam, max_bytes: gitDiffMaxBytes }, ["path"]);
get("project-sessions/:id/git/log", { scope: one("branch", "all"), limit: gitLogLimit, skip: gitLogSkip, repo: gitRepoParam, worktree: gitWtParam });
get("project-sessions/:id/git/commits/[0-9a-fA-F]{7,40}", { repo: gitRepoParam, worktree: gitWtParam });
get("project-sessions/:id/github", { repo: gitRepoParam, worktree: gitWtParam, refresh: one("1") });
get("project-sessions/:id/github/related", { repo: gitRepoParam, worktree: gitWtParam, refresh: one("1") });
get("project-sessions/:id/github/(pulls|issues)", { filter: one(...GITHUB_LIST_FILTERS), q: boundedStr(256), repo: gitRepoParam, worktree: gitWtParam, refresh: one("1") });
get("project-sessions/:id/github/(pulls|issues)/[1-9][0-9]{0,7}", { repo: gitRepoParam, worktree: gitWtParam, refresh: one("1") });
// A picture in an issue's or PR's text, read from GitHub's own hosts (the daemon checks the host).
get("project-sessions/:id/github/image", { url: (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 4096 }, ["url"]);
// The consultant switch (ADR 0116 addendum 2026-11-23): at most CONSULT_MEMBERS_MAX members.
const consultMember = object({ agent: one(...PROJECT_AGENTS), model: nullable(string), effort: nullable(effort), config_dir: nullable(string), provider_id: nullable(string) }, ["agent"]);
const consultSetting: Check = v => object({ on: bool, members: list(consultMember) }, ["on", "members"])(v) && (v as { members: unknown[] }).members.length <= CONSULT_MEMBERS_MAX;
add("PATCH", "project-sessions/:id", { model: nullable(string), effort: nullable(projectEffort), mode: nullable(one("plan")), config_dir: nullable(string), provider_id: nullable(string), consult: nullable(consultSetting) }, [], true);
get("runtime/claude-code/models", { config_dir: string });
add("POST", "agent-runs/:id/(approve|deny|stop)");
// What it runs in the background and its subagents (ADR 0095, 25): a task opened, or ended. Claude Code names them.
get("agent-runs/:id/tasks/[A-Za-z0-9_-]{1,64}");
add("POST", "agent-runs/:id/tasks/[A-Za-z0-9_-]{1,64}/stop");
// A Bot conversation's and a plan's tool calls for the task map (ADR 0097).
get("sessions/:id/replay");
get("tasks/:id/replay");
// Your other local agents (ADR 0079), seen and set up from the phone as on the Mac, and their usage.
get("runtime/agents", { refresh: one("1"), wait: one("1") }); add("POST", "runtime/agents/detect", { runner, custom_id: nullable(string) }, ["runner"]);
add("PUT", "runtime/agents/path", { runner, path: nullable(string) }, ["runner", "path"]);
add("PUT", "runtime/agents/accounts", { runner, config_dirs: list(string) }, ["runner", "config_dirs"]);
add("PUT", "runtime/custom-agents", { agents: list(object({ id: string, name: string, command: string, args: list(string) }, ["name", "command"])) }, ["agents"]);
get("agent-usage", { refresh: one("1") });
// ADR 0080: every agent's usage in one answer, for the phone's usage page; `wait=0` at once, card by card.
get("usage", { refresh: one("1"), wait: one("0") });
const pageLimit: Check = v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) && Number(v) <= 200;
get("sessions/:id/snapshot", { limit: pageLimit });
get("sessions/:id/messages", {
  cursor: v => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\|[0-9A-HJKMNP-TV-Z]{26}$/.test(v),
  limit: pageLimit,
  category: one("all", "image", "file", "link", "text"),
  q: v => typeof v === "string" && v.length <= 200,
  origin: v => typeof v === "string" && v.length > 0 && v.length <= 128,
});
get("bots/:id/profile-revisions"); get("attachments/:id/content", { size: one("thumb", "preview"), range: string }); get("attachments/:id/stat");
get("tasks/:id/artifacts");
get("annotations", { relpath: v => typeof v === "string" && v.length <= 4096, session_id: id, target_session_id: id, message_id: id, target_message_id: id, status: one("draft", "open", "resolved") });
get("annotations/:id"); get("annotations/:id/crop");
get("tasks/:id/(trace|tickets|spec-revisions)");
// ADR 0083: one line's own flow, and a step's whole answer when it is opened.
get("messages/:id/trace"); get("call-runs/:id");
// The command card under a finished turn's reply.
get("turns/:id/commands");
get("sessions/:id/tasks");
get("(tasks|sessions)/:id/delegations");
get("tasks/:id/submissions");
get("sessions/:id/lead");
get("messages/:id/attribution");
// Built-in prompts (ADR 0064): read, edit, reset, keep yours against a newer default, take a change back.
const prompt = "prompts/[a-z][a-z0-9_.]{0,63}/(zh|en)";
get("prompts"); get(prompt);
get("prompt-revisions", { approval_id: id }, ["approval_id"]);
add("PUT", prompt, { text: string, if_revision: nullable(string), edit_session: string }, ["text", "if_revision"]);
add("POST", `${prompt}/(reset|keep-mine)`, { if_revision: nullable(string) }, ["if_revision"]);
add("POST", "prompt-revisions/:id/(undo|restore)", {});
// Engines (ADR 0085): read, change as a difference from the built-in, reset a step, make your own,
// rename or remove it, and a conversation's engine. The daemon checks a difference's shape.
const playbook = `playbooks/(?:${BUILTIN_PLAYBOOK_IDS.join("|")}|[0-9A-HJKMNP-TV-Z]{26})`;
// Room for an engine's own System section in both languages (ADR 0103) and its steps of your own,
// commands included, as on this machine (ADR 0105); the daemon checks each text and step.
const playbookDiff: Check = v => !!v && typeof v === "object" && !Array.isArray(v) && JSON.stringify(v).length <= PLAYBOOK_DIFF_MAX;
get("playbooks"); get(playbook); get(`${playbook}/revisions`);
get("playbooks/impact", { session_id: id });
get(`${playbook}/system`, { locale: one("zh", "en") }, ["locale"]);
add("POST", "playbooks", { from: string, name: string }, ["from", "name"]);
add("PUT", playbook, { diff: playbookDiff, if_revision: nullable(string) }, ["diff"]);
add("POST", `${playbook}/reset`, { step: nullable(string), if_revision: nullable(string) });
add("POST", `${playbook}/undo`, { if_revision: nullable(string) });
// A step of your own tried on a sample (ADR 0105): the phone may write the steps, so it may try them.
// The daemon checks both shapes; this only keeps their size in bounds.
const tryPart = (max: number): Check => v => !!v && typeof v === "object" && !Array.isArray(v) && JSON.stringify(v).length <= max;
add("POST", `${playbook}/custom-steps/try`, { step: tryPart(20_000), sample: tryPart(80_000) }, ["step"]);
add("PATCH", playbook, { name: string, if_revision: nullable(string) }, ["name"], true);
add("DELETE", playbook);
add("PUT", "sessions/:id/playbook", { playbook_id: nullable(string) }, ["playbook_id"]);
// Your interface profile (ADR 0106): read it with what windows found, change it as in Settings, its
// history, the latest change taken back or any restored, and what the phone found after applying it.
// The daemon checks a change's shape; this keeps its size in bounds (a stylesheet is up to 64 KB).
const interfacePart = (max: number): Check => v => !!v && typeof v === "object" && !Array.isArray(v) && JSON.stringify(v).length <= max;
get("interface");
get("interface/revisions", { turn_id: id, approval_id: id, limit: v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) });
get("interface/revisions/:id");
add("PATCH", "interface", { patch: interfacePart(200_000), if_revision: nullable(string), edit_session: string, reason: string }, ["patch"]);
add("POST", "interface/revisions/:id/(undo|restore)", {});
add("POST", "interface/window", { report: interfacePart(20_000) }, ["report"]);
// Changing a line of yours after it went out, and what it said before (ADR 0063).
add("PATCH", "messages/:id", { body: string }, ["body"]);
// ADR 0069: take back a line no Bot has read yet, or have the working Bot read it now.
add("POST", "messages/:id/(withdraw|insert)", {});
get("messages/:id/versions");
add("PUT", "sessions/:id/lead", { bot_id: nullable(id), confirmed: one(true) }, ["bot_id", "confirmed"]);
const planStatus: Check = one("active", "done", "parked");
const ticketStatus: Check = one("todo", "doing", "review", "done", "parked");
const specLines: Check = list((v) => typeof v === "string" && v.length <= 400);
const planSpec: Check = object(
  {
    kind: nullable(string),
    goal: string,
    acceptance: specLines,
    rules: specLines,
    process: specLines,
    progress: object({ done: specLines, open: specLines, blocked: specLines }, ["done", "open", "blocked"]),
    status: planStatus,
  },
  ["goal"],
);
const specRevision: Check = (v) => typeof v === "number" && Number.isInteger(v) && v >= 0;
add("PATCH", "tasks/:id/spec", { spec: planSpec, if_revision: specRevision }, ["spec"], true);
// Your new name for a job, or what size it is (ADR 0060): one of the two; the daemon refuses both at once.
add("PATCH", "tasks/:id", { title: v => typeof v === "string" && v.trim().length > 0 && v.length <= 400, scale: one("large", "single") }, []);
// Holds (叫停): your stop from the phone, and your lift of one. A bot_plan hold names its Bot and plan as `<id>:<id>`.
get("holds", { status: one("active", "all") });
get("holds/:id");
const holdScopeId: Check = v => typeof v === "string" && /^[0-9A-HJKMNP-TV-Z]{26}(?::[0-9A-HJKMNP-TV-Z]{26})?$/.test(v);
add("POST", "holds", { scope: one("global", "bot", "session", "plan", "ticket", "bot_plan", "turn"), scope_id: nullable(holdScopeId),
  action: one("pause", "cancel"), cascade: bool, lift_on_next_user_message: bool, session_id: nullable(id) }, ["scope"]);
add("POST", "holds/:id/lift", {});
// A button on one of the app's lines: a receipt's undo, a hand-over's 放行 and 退回, a ceiling's
// choices, a lesson's, a Bot's default model… (「全部停下」 from the phone's menu is a hold above).
// Every button a line can offer but the two the messenger keeps to itself. The list was written
// out here once and fell behind: from the phone, every card added after it was refused.
const sentControlOffers = CONTROL_OFFERS.filter((offer) => !CLIENT_ONLY_CONTROL_OFFERS.includes(offer));
add("POST", "messages/:id/control", { action: one(...sentControlOffers), task_id: id, note: v => typeof v === "string" && [...v].length <= CONTROL_NOTE_MAX }, ["action"]);
add("PATCH", "tickets/:id", { title: string, spec: string, status: ticketStatus, worker: nullable(id), depends_on: list(id), reviewer_bot_id: nullable(id),
  // A ticket's model (ADR 0049): an endpoint's, or a local agent's shaped as a ladder rung (ADR 0079).
  model_override: nullable(v => object({ provider_id: id, model: string }, ["provider_id", "model"])(v) ||
    object({ runner, model: string, effort: nullable(effort), config_dir: nullable(string), custom_id: nullable(string) }, ["runner", "model"])(v)),
  sample: one(true), if_revision: specRevision }, [], true);
const checkKind: Check = one("exists", "contains", "matches", "command");
const checkInput = {
  item: string,
  ticket_id: nullable(id),
  kind: checkKind,
  path: nullable(string),
  pattern: nullable(string),
  negate: bool,
  command: nullable(string),
  cwd: nullable(string),
  expect_exit: nullable((v: unknown) => typeof v === "number" && Number.isInteger(v)),
  expect_stdout: nullable(string),
  timeout_sec: nullable((v: unknown) => typeof v === "number" && Number.isInteger(v)),
};
add("POST", "tasks/:id/checks", checkInput, ["item", "kind"]);
add("PATCH", "checks/:id", { ...checkInput, ...revision }, [], true);
add("DELETE", "checks/:id", revision);
// A check from your words, put in force (ADR 0040 P3).
add("POST", "checks/:id/confirm", {});
// An entry of the requirements ledger, from the plan's board (ADR 0040 P3).
add("POST", "requirements/:id/action", { action: one("confirm", "reject", "waive", "not_here", "here_again", "whole_project", "keep"), task_id: id }, ["action", "task_id"]);
add("POST", "tasks/:id/checks/run", { check_id: nullable(id) });
get("workspace/tree", { path: string }); get("workspace/file", { path: string, size: one("thumb", "preview"), range: string }, ["path"]);
get("workspace/stat", { path: string }, ["path"]);
get("host/tree", { path: string });
get("events/catchup", { event_instance_id: v => typeof v === "string" && /^[0-9a-f]{32}$/.test(v), after_seq: v => typeof v === "string" && /^(0|[1-9][0-9]*)$/.test(v) && Number.isSafeInteger(Number(v)) }, ["event_instance_id", "after_seq"]);
get("approvals", { status: one("pending") });
// The kinds, and the purposes split out of them (ADR 0042): a `kind` filter names lines.
const SPEND_LINES = ["turn", "judgement", "route_pick", "route_review", "route_learn", "composer_suggest", "organize", "acceptance_check", "scribe", "vision", "reflect", "reader"];
const spendKind: Check = one(...SPEND_LINES);
// Remote query values are strings. Repeated local `kind` params arrive here as one comma-separated value.
const spendKinds: Check = (value) => typeof value === "string" && value.split(",").every((kind) => kind.length > 0 && spendKind(kind)) && value.split(",").length <= SPEND_LINES.length;
const isoTime: Check = (value) => {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return false;
  const instant = Date.parse(value);
  if (Number.isNaN(instant)) return false;
  const millis = (match[7] ?? "").padEnd(3, "0");
  return new Date(instant).toISOString() === `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${millis}Z`;
};
const iana: Check = (value) => {
  if (typeof value !== "string" || value.length > 80) return false;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: value }); return true; } catch { return false; }
};
const spendCursor: Check = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\|[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
const spendQuery = {
  from: isoTime,
  to: isoTime,
  kind: spendKinds,
  bot_id: (value: unknown) => value === "" || id(value),
  session_id: id,
  model: string,
  provider_id: id,
  turn_id: id,
};
get("spend/summary", { ...spendQuery, group_by: one("model", "session", "bot", "kind", "day"), tz: iana });
get("spend", { ...spendQuery, limit: pageLimit, cursor: spendCursor });
get("search", {
  q: string,
  limit: (v) => typeof v === "string" && /^[1-9][0-9]{0,3}$/.test(v) && Number(v) <= 1000,
  cursor: (v) => typeof v === "string" && v.length <= 256,
}, ["q"]);
get("notifications", { filter: one("actionable", "unread", "all"), limit: v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) && Number(v) <= 100, cursor: v => typeof v === "string" && v.length <= 256 });
get("notifications/:id");
get("notification-policy");
get("notification-device");
get("notifications/gotify-config");
add("POST", "models/probe", { endpoint_base_url: string, endpoint_api_key: string, api_format: apiFormat, provider_id: id });
add("POST", "bots", { ...bot, playbook_id: nullable(string) }, ["name", "duties", "boundaries"]);
add("POST", "providers", provider, ["name", "base_url"]);
add("POST", "providers/:id/speed-test", { model: string }, ["model"]);
add("POST", "mcp-servers", mcp, ["name"]);
add("POST", "skills", { ...skill, bot_id: id }, ["bot_id", "name", "description", "body"]);
add("POST", "routines", { ...routine, bot_id: id }, ["bot_id", "title", "instruction", "schedule"]);
add("POST", "sessions", { name: string, members: list(id), playbook_id: nullable(string) }, ["name", "members"]);
add("POST", "turns/:id/mark-model"); add("DELETE", "turns/:id/mark-model");
add("PATCH", "lessons/:id", { status: one("active", "retired"), action: one("warn", "block"), text: string }, [], true);
get("model-ladder"); add("PUT", "model-ladder", { items: list(v => object({ provider_id: id, model: string }, ["provider_id", "model"])(v) ||
  object({ runner, model: string, effort: nullable(effort), config_dir: nullable(string), custom_id: nullable(string) }, ["runner", "model"])(v)) }, ["items"]);
add("POST", "skills/:id/share"); add("PATCH", "shared-skills/:id", { enabled: bool }, ["enabled"], true); add("DELETE", "shared-skills/:id");
// ADR 0062: taking back one change a retrospective made, from the plan's board.
add("POST", "retrospectives/:id/changes/[0-9]{1,2}/undo");
add("POST", "turns/stop", { turn_id: id }, ["turn_id"]); add("POST", "turns/continue", { message_id: id }, ["message_id"]);
add("POST", "sessions/:id/messages", { body: string, parent_id: nullable(id), ask_id: nullable(id), fork: bool, files: list(object({ filename: string, size: v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0, sha256: v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) }, ["filename", "size", "sha256"])), paths: list(v => typeof v === "string" && v.length > 0 && v.length <= 4096) }, ["body"]);
add("POST", "sessions/:id/members", { bot_id: id }, ["bot_id"]);
const num: Check = v => typeof v === "number" && Number.isFinite(v);
// The union of every anchor kind's fields; the daemon checks the shape per kind, this only shuts out strangers.
const anchor: Check = object({ start_line: num, start_col: num, end_line: num, end_col: num, quote: string, prefix: string, suffix: string, view: one("rendered"), span_length: num, span_hash: string,
  x: num, y: num, w: num, h: num, natural_width: num, natural_height: num, page: num, selector: string, tag: string, text: string, outer_html: string,
  rect: object({ x: num, y: num, w: num, h: num }, ["x", "y", "w", "h"]), start_ms: num, end_ms: num, duration_ms: num });
// The whole request is one logical message (≤ MAX_LOGICAL_MESSAGE), so a crop cannot be promised the 1 MB a local save takes.
const crop = nullable(object({ mime: one("image/png", "image/jpeg"), base64: v => typeof v === "string" && v.length <= ANNOTATION_REMOTE_CROP_BASE64_MAX && /^[A-Za-z0-9+/=]+$/.test(v) }, ["mime", "base64"]));
add("POST", "annotations", { target_message_id: id, relpath: string, anchor_kind: one("text_range", "image_region", "pdf_region", "html_element", "media_time"), anchor, content_sha256: v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v), body: string, crop }, ["target_message_id", "relpath", "anchor_kind", "anchor", "content_sha256", "body"]);
add("POST", "annotations/send", { session_id: id, body: string, annotation_ids: list(id) }, ["session_id", "annotation_ids"]);
add("PATCH", "annotations/:id", { body: string, anchor, crop, content_sha256: v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v), status: one("open", "resolved"), ...revision }, [], true);
add("DELETE", "annotations/:id", revision);
add("POST", "sessions/:id/read", { through_message_id: id });
add("POST", "sessions/:id/(archive|restore)", revision); add("POST", "bots/:id/(archive|restore)", revision);
add("POST", "sessions/:id/clear", { ...revision, erase_quotes: bool });
add("POST", "approvals/:id/resolve", { action: one("allow_once", "allow_from_now", "deny"), api_key: string }, ["action"]);
add("POST", "credential-operations/:id/resolve", { action: one("repair", "cancel"), value: string }, ["action"]);
add("POST", "notifications/read", { ids: list(id), through_ordinal: v => typeof v === "number" && Number.isInteger(v) && v >= 0, filter: one("all") });
add("POST", "notifications/retention-notice/read", {});
add("POST", "notifications/:id/acknowledge", { if_revision: v => typeof v === "number" && Number.isInteger(v) && v >= 0 }, ["if_revision"]);
add("PUT", "sessions/:id/notification-preference", { muted: bool, if_revision: v => typeof v === "number" && Number.isInteger(v) && v >= 0 }, ["muted", "if_revision"]);
add("POST", "notification-presence", { instance_id: string, visible: bool, focused: bool, session_id: nullable(id), at_latest: bool }, ["instance_id", "visible", "focused", "at_latest"]);
add("PATCH", "notification-policy", { categories: object({ approval: bool, ask: bool, failure: bool, interrupted: bool, reply: bool, routine_result: bool }), quiet_hours: object({ enabled: bool, start: string, end: string, time_zone: string }), if_revision: v => typeof v === "number" && Number.isInteger(v) && v >= 0 }, ["if_revision"], true);
add("PATCH", "notification-device", { badge: bool, sound: one("system"), preview: one("generic"), if_revision: v => typeof v === "number" && Number.isInteger(v) && v >= 0 }, ["if_revision"], true);
// A built-in call's model (ADR 0055, 0077, 0079): an endpoint's, one of a local agent of yours, or null.
const sideModel = nullable(v => object({ provider_id: id, model: string }, ["provider_id", "model"])(v) ||
  object({ runner, model: string, config_dir: nullable(string), custom_id: nullable(string) }, ["runner", "model"])(v));
add("PATCH", "settings", { endpoint_base_url: string, endpoint_api_key: string, endpoint_models: models, endpoint_default_model: string,
  default_provider_id: nullable(id), reader_model: sideModel,
  // An older window's organizer (ADR 0075): an endpoint's only; builtin_models takes a Claude model too (ADR 0077).
  organizer_model: nullable(object({ provider_id: id, model: string }, ["provider_id", "model"])),
  builtin_models: object(Object.fromEntries(BUILTIN_MODEL_ROLES.map((role) => [role, sideModel]))),
  launch_at_login: bool, locale: one("en", "zh"), theme: one("system", "light", "dark"), default_playbook: string,
  // The day's spend cap (ADR 0088): USD, or null for none.
  spend_cap_usd: nullable(positive),
  // The app's permission mode (ADR 0092).
  permission_mode: permissionMode,
  if_revision: v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 }, [], true);
// The speech endpoint (ADR 0073): set up like the settings, under their revision; a transcription
// carries its recording as base64, bounded under the link's one-megabyte message.
add("PATCH", "speech", { enabled: bool, preset: one(...SPEECH_PRESET_IDS), format: one(...SPEECH_FORMATS), base_url: string, model: string,
  language: nullable(string), key_provider_id: nullable(id), api_key: string, if_revision: v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 }, [], true);
add("POST", "speech/transcribe", { audio: v => typeof v === "string" && v.length > 0 && v.length <= SPEECH_AUDIO_BASE64_MAX, mime: string }, ["audio", "mime"]);
// Translating words you selected (ADR 0121): the words, and the conversation the spend is billed to.
add("POST", "translate", { text: v => typeof v === "string" && v.length > 0 && v.length <= TRANSLATE_TEXT_MAX, session_id: id }, ["text", "session_id"]);
for (const [name, fields] of Object.entries({ bots: bot, providers: provider, "mcp-servers": mcp, skills: skill, routines: routine,
  memories: { subject: string, body: string, enabled: bool }, sessions: { name: string } } as Record<string, Fields>)) add("PATCH", `${name}/:id`, { ...fields, ...revision }, [], true);
add("DELETE", "sessions/:id", { ...revision, erase_quotes: bool });
add("DELETE", "(bots|providers|mcp-servers|skills|memories|routines)/:id", revision);
add("DELETE", "sessions/:id/messages", { ...revision, erase_quotes: bool });
add("DELETE", "sessions/:id/members", { ...revision, bot_id: id }, ["bot_id"]);
for (const method of ["PUT", "DELETE"] as const) add(method, "messages/:id/reactions", { emoji: string }, ["emoji"]);
add("POST", "messages/:id/answer", { selected: list(string), custom: nullable(string) });
add("POST", "messages/:id/work-answer", { body: v => typeof v === "string" && Boolean(v.trim()) }, ["body"]);
add("PUT", "workspace/file", { path: string, content: string }, ["path", "content"]);
// Into the Mac's Trash, where Finder can put it back — never an unlink.
add("POST", "workspace/trash", { paths: list(string) }, ["paths"]);

// Terminals. A paired device has the same reach as the window here — that is the decision, and
// the gate is remote itself (default off, native activation), not a second one bolted on.
// `host/tree` already let a device read outside the workspace, so this is not a new frontier.
const axis: Check = v => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 1000;
const offset: Check = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const base64: Check = v => typeof v === "string" && v.length <= 87_384 && /^[A-Za-z0-9+/]*={0,2}$/.test(v);
get("terminals");
get("terminals/:id");
get("terminals/:id/scrollback", { from: v => typeof v === "string" && /^(0|[1-9][0-9]{0,15})$/.test(v) });
get("terminals/:id/screen");
add("POST", "terminals", { cwd: string, rows: axis, cols: axis }, ["cwd"]);
add("POST", "terminals/:id/input", { data: base64 }, ["data"]);
add("POST", "terminals/:id/resize", { rows: axis, cols: axis }, ["rows", "cols"]);
add("POST", "terminals/:id/signal", { signal: one("SIGINT", "SIGQUIT", "SIGTSTP", "SIGTERM", "SIGKILL") }, ["signal"]);
add("POST", "terminals/:id/watch", { from: offset });
add("POST", "terminals/:id/unwatch", {});
add("POST", "terminals/:id/clear", {});
const colour: Check = v => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);
add("POST", "terminals/:id/colors", { foreground: colour, background: colour, cursor: colour, palette: v => Array.isArray(v) && v.length <= 16 && v.every(colour) }, ["foreground", "background"]);
add("DELETE", "terminals/:id");
const streamId: Check = v => typeof v === "string" && /^[0-9A-HJKMNP-TV-Z]{26}:[A-Za-z0-9_-]{1,128}$/.test(v);
add("POST", "streams/watch", { id: streamId, from: offset }, ["id"]);
add("POST", "streams/unwatch", { id: streamId }, ["id"]);
// Live pages (ADR 0120): moving pages between open, closed and removed from the phone's list too.
add("POST", "live-pages/state", { ids: v => Array.isArray(v) && v.length >= 1 && v.length <= 500 && v.every(id), state: one(...LIVE_PAGE_STATES) }, ["ids", "state"]);
// Integrated mail client (ADR 0125): mobile read, triage, search, and draft/reply routes (account setup & S/MIME remain desktop-only).
get("mail/accounts");
get("mail/folders", { account_id: id });
get("mail/threads", { view: boundedStr(64), account_id: id, folder_id: id, smart_mailbox_id: id, flag_color: boundedStr(16), unread: one("1"), flagged: one("1"), has_attachment: one("1"), limit: v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v), offset: v => typeof v === "string" && /^(0|[1-9][0-9]{0,4})$/.test(v) });
get("mail/threads/thr_[0-9a-f]{16,32}");
get("mail/messages/:id");
get("mail/search", { q: boundedStr(512), account_id: id, limit: v => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) });
get("mail/outbox", { account_id: id, states: boundedStr(128) });
get("mail/vips");
get("mail/smart-mailboxes");
get("mail/reminders");
const mailAddr = object({ name: string, address: string }, ["address"]);
add("POST", "mail/messages/batch", { message_ids: list(string), op: object({ op: one("mark_read", "mark_unread", "set_flag", "clear_flag", "archive", "mark_junk", "move_trash", "move_folder", "mute_thread"), color: boundedStr(16), target_folder_id: id, muted: bool }, ["op"]) }, ["message_ids", "op"]);
add("POST", "mail/drafts", { account_id: id, to: list(mailAddr), cc: list(mailAddr), bcc: list(mailAddr), subject: boundedStr(1000), text_body: boundedStr(200_000), in_reply_to: nullable(string), reply_mode: one("new", "reply", "reply_all", "forward"), source_message_id: nullable(id) }, ["account_id"]);
add("PATCH", "mail/drafts/:id", { to: list(mailAddr), cc: list(mailAddr), bcc: list(mailAddr), subject: boundedStr(1000), text_body: boundedStr(200_000) });
add("POST", "mail/drafts/:id/send", { scheduled_at: nullable(string), skip_undo: bool });
add("POST", "mail/outbox/:id/undo", {});

export function validateBusiness(request: RemoteRequest): void {
  try {
    const route = routes.find(r => r.method === request.method && r.path.test(request.path));
    if (!route) throw new HttpError(404, "not_found", "unknown remote route");
    if (!object(route.body ?? {}, route.required)(request.body ?? {}) || !object(route.query ?? {}, route.queryRequired)(request.query ?? {}) ||
      (route.patch && !Object.keys(request.body ?? {}).some(k => k !== "if_revision")) ||
      (request.ifMatch !== undefined && !(request.method === "PUT" && request.path === "/v1/workspace/file"))) {
      throw new HttpError(422, "invalid_args", "invalid remote properties");
    }
    // A job's PATCH is its new name or its size, one at a time (ADR 0060).
    if (request.method === "PATCH" && /^\/v1\/tasks\/[^/]+$/.test(request.path) && Object.keys(request.body ?? {}).length !== 1) {
      throw new HttpError(422, "invalid_args", "a job's PATCH is {title} or {scale}");
    }
    if (/^\/v1\/credential-operations\//.test(request.path) && request.body?.action === "repair" && !request.body.value) throw new HttpError(422, "invalid_args", "credential value required");
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, "invalid_args", "invalid remote properties");
  }
}
