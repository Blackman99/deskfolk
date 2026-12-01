import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { builtinPlaybook, permissionClassOf, type ClientEvent, type CustomStep } from "@real-bot/protocol";
import { describePlaybookTool, listPlaybooksTool, proposePlaybookEditTool } from "../playbook-tools";
import { promptPage, savePromptText, turnPromptTextsIn } from "../prompts/book";
import { shellWorkspacePaths } from "../workspace-paths";
import { migratePlaybookRevisionOps } from "./playbook-migration";
import { Store } from ".";

const stores: Store[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const store = new Store();
  stores.push(store);
  const director = store.createBot({ name: "Director", duties: "film", boundaries: "none" });
  const writer = store.createBot({ name: "Writer", duties: "write", boundaries: "none" });
  const group = store.createGroup({ name: "MV", members: [director.bot.id, writer.bot.id] });
  return { store, director: director.bot, writer: writer.bot, direct: director.direct_session, group };
}

describe("engines", () => {
  test("four built-ins, 通用 the default, none changed", () => {
    const { store } = fixture();
    const list = store.listPlaybooks();
    expect(list.default_id).toBe("general");
    expect(list.items.map((item) => [item.id, item.builtin, item.revision, item.revision_id])).toEqual([
      ["general", true, 0, null],
      ["video", true, 0, null],
      ["coding", true, 0, null],
      ["plain", true, 0, null],
    ]);
    expect(list.items[1]!.resolved).toEqual(builtinPlaybook("video"));
    expect(store.settingsCached().default_playbook).toBe("general");
  });

  test("a change is a revision of its own: only what differs is kept, a stale one is refused, a step resets", () => {
    const { store } = fixture();
    const first = store.savePlaybook("video", { diff: { v: 1, steps: { settle: { params: { quiet_s: 120 } }, scribe: { on: false } } } });
    expect(first).toMatchObject({ revision: 1, diff: { steps: { settle: { params: { quiet_s: 120 } }, scribe: { on: false } } } });
    expect(first.resolved.settle.params.quiet_s).toBe(120);
    expect(first.resolved.scribe.on).toBe(false);
    // Saying the built-in's own value keeps nothing for it.
    const same = store.savePlaybook("video", { diff: { steps: { settle: { params: { quiet_s: 120 } }, scribe: { on: false }, intake: { params: { cap_s: builtinPlaybook("video").intake.params.cap_s! } } } }, ifRevision: first.revision_id });
    expect(same.revision).toBe(1);
    expect(() => store.savePlaybook("video", { diff: { steps: {} }, ifRevision: null })).toThrow("changed since you opened it");
    const reset = store.resetPlaybook("video", { step: "scribe", ifRevision: first.revision_id });
    expect(reset).toMatchObject({ revision: 2, diff: { steps: { settle: { params: { quiet_s: 120 } } } } });
    expect(store.listPlaybookRevisions("video").map((row) => [row.revision, row.op, row.actor])).toEqual([[2, "reset", "user"], [1, "edit", "user"]]);
    expect(store.listPlaybookRevisions("video")[1]!.before).toEqual({ name: null, diff: { v: 1, steps: {} } });
  });

  test("a diff names known steps and numbers only, switches off only what may be, and keeps numbers in range", () => {
    const { store } = fixture();
    expect(() => store.savePlaybook("general", { diff: { steps: { nonsense: {} } } })).toThrow("unknown step: nonsense");
    expect(() => store.savePlaybook("general", { diff: { steps: { composer: { on: false } } } })).toThrow("cannot be switched off");
    expect(() => store.savePlaybook("general", { diff: { steps: { reader: { on: false } } } })).toThrow("reader can only be off while jobs is off");
    expect(() => store.savePlaybook("general", { diff: { steps: { settle: { params: { quiet_s: 5 } } } } })).toThrow("from 10 to 600");
    expect(() => store.savePlaybook("general", { diff: { steps: { settle: { params: { loud: 5 } } } } })).toThrow("unknown number loud");
    expect(() => store.savePlaybook("general", { diff: { steps: { pacing: { params: { hop_limit: 400 } } } } })).toThrow("unknown number hop_limit");
    expect(() => store.savePlaybook("nobody", { diff: { steps: {} } })).toThrow("no such engine");
  });

  test("a hop limit saved before it was retired is not read, not shown, and does not block the next save", () => {
    const { store, direct } = fixture();
    const first = store.savePlaybook("general", { diff: { steps: { settle: { params: { quiet_s: 90 } } } } });
    // What a data folder from before 2026-10-17 holds: the hop limit, turned up to its old maximum.
    store.db.run("UPDATE playbooks SET diff = ? WHERE id = 'general'", [JSON.stringify({ v: 1, steps: { pacing: { params: { hop_limit: 400 } }, settle: { params: { quiet_s: 90 } } } })]);
    const read = store.getPlaybook("general");
    expect(read.diff).toEqual({ v: 1, steps: { settle: { params: { quiet_s: 90 } } } });
    expect(read.resolved.pacing).toEqual(builtinPlaybook("general").pacing);
    expect(store.playbookFor({ sessionId: direct.id }).resolved.pacing.params).toEqual({ check_in_hops: 40 });
    // The panel sends the engine's diff back whole with its change in it.
    const saved = store.savePlaybook("general", { diff: { ...read.diff, steps: { ...read.diff.steps, pacing: { params: { check_in_hops: 60 } } } }, ifRevision: first.revision_id });
    expect(saved.diff.steps).toEqual({ settle: { params: { quiet_s: 90 } }, pacing: { params: { check_in_hops: 60 } } });
  });

  test("a custom engine starts from another's changes, can be renamed, and once removed its conversations follow the default", () => {
    const { store, group } = fixture();
    store.savePlaybook("video", { diff: { steps: { scribe: { on: false } } } });
    const mine = store.createPlaybook({ from: "video", name: "  我的 视频 " });
    expect(mine).toMatchObject({ builtin: false, base_id: "video", name: "我的 视频", revision: 1, diff: { steps: { scribe: { on: false } } } });
    expect(store.renamePlaybook(mine.id, { name: "MV 专用", ifRevision: mine.revision_id })).toMatchObject({ name: "MV 专用", revision: 2 });
    expect(() => store.renamePlaybook("video", { name: "x" })).toThrow("keeps its name");
    store.setSessionPlaybook(group.id, mine.id);
    store.patchSettingsSync({ default_playbook: mine.id });
    expect(() => store.deletePlaybook(mine.id)).toThrow("is the default");
    store.patchSettingsSync({ default_playbook: "coding" });
    store.deletePlaybook(mine.id);
    expect(store.listPlaybooks().items.map((item) => item.id)).toEqual(["general", "video", "coding", "plain"]);
    expect(store.getSession(group.id).playbook_id).toBeNull();
    expect(() => store.getPlaybook(mine.id)).toThrow("no such engine");
    expect(() => store.patchSettingsSync({ default_playbook: "gone" })).toThrow("no such engine");
  });

  test("which engine a call runs under: the job's conversation, else the conversation (or where it came from), else the default", () => {
    const { store, director, direct, group } = fixture();
    expect(store.playbookFor({ sessionId: direct.id })).toMatchObject({ id: "general", revision: 0 });
    store.patchSettingsSync({ default_playbook: "coding" });
    expect(store.playbookFor({ sessionId: direct.id }).id).toBe("coding");
    store.setSessionPlaybook(group.id, "video");
    expect(store.playbookFor({ sessionId: group.id }).id).toBe("video");
    // A job opened in the group runs the group's engine even when its line is said in the direct.
    const plan = store.openTask({ sessionId: group.id, title: "MV" });
    expect(store.playbookFor({ sessionId: direct.id, taskId: plan.id }).id).toBe("video");
    const line = store.postMessage(direct.id, { body: "接着做" });
    const turn = store.createTurn({ sessionId: direct.id, botId: director.id, triggerMessageId: line.id, taskId: plan.id });
    expect(store.playbookFor({ turnId: turn.id }).id).toBe("video");
    // A Bot↔Bot direct opened from the group runs the group's.
    store.db.run("UPDATE sessions SET origin_session_id = ? WHERE id = ?", [group.id, direct.id]);
    expect(store.playbookFor({ sessionId: direct.id }).id).toBe("video");
    // Your change shows in what runs, with its revision.
    store.savePlaybook("video", { diff: { steps: { settle: { params: { quiet_s: 90 } } } } });
    expect(store.playbookFor({ sessionId: group.id })).toMatchObject({ id: "video", revision: 1, resolved: { settle: { params: { quiet_s: 90 } } } });
    expect(store.playbookParam({ sessionId: group.id }, "settle", "quiet_s")).toBe(90);
  });

  test("a call record carries the engine it ran under; a new Bot's direct and a new group can name theirs", () => {
    const { store, director, writer } = fixture();
    const made = store.createBot({ name: "Editor", duties: "cut", boundaries: "none", playbook_id: "video" });
    expect(made.direct_session.playbook_id).toBe("video");
    const room = store.createGroup({ name: "Code", members: [director.id, writer.id], playbook_id: "coding" });
    expect(room.playbook_id).toBe("coding");
    expect(() => store.createGroup({ name: "x", members: [director.id, writer.id], playbook_id: "nope" })).toThrow("no such engine");
    expect(() => store.createBot({ name: "Hire", duties: "x", boundaries: "x", playbook_id: "video" }, director.id)).toThrow("only the user chooses");
    const run = store.recordCallRun({ role: "scribe", sessionId: made.direct_session.id, outcome: "ok", verdict: null });
    expect(run).toMatchObject({ playbook_id: "video", playbook_revision: 0 });
    expect(store.getCallRun(run.id)).toMatchObject({ playbook_id: "video", playbook_revision: 0 });
  });

  test("a change to an engine is published as playbook.changed", () => {
    const { store } = fixture();
    const events: ClientEvent[] = [];
    store.onCommit((event) => events.push(event));
    store.savePlaybook("coding", { diff: { steps: { reflection: { on: false } } } });
    expect(events.filter((event) => event.event === "playbook.changed")).toEqual([
      { event: "playbook.changed", occurred_at: expect.any(String), id: "coding", default_id: "general" },
    ]);
  });

  test("tools_off strips disabled tool sections even when global turn.system is edited, and system_append appends cleanly", () => {
    const { store, direct } = fixture();
    const baseText = promptPage(store, "zh").resolve("turn.system").text;
    savePromptText(store, { id: "turn.system", locale: "zh", text: `${baseText}\n保持简洁。`, actor: "user" });
    store.savePlaybook("general", { diff: { steps: {}, tools_off: ["routines"], system_append: { zh: "改完代码先跑测试。" } } });
    const texts = turnPromptTextsIn(store, "zh", direct.id);
    expect(texts.system).toContain("保持简洁。");
    expect(texts.system).not.toContain("create_routine");
    expect(texts.system).toContain("改完代码先跑测试。");
  });

  test("revision summaries, one-click undo, and widening legacy playbook_revisions CHECK work cleanly", () => {
    const { store } = fixture();
    const first = store.savePlaybook("video", { diff: { v: 1, steps: { settle: { params: { quiet_s: 120 } }, scribe: { on: false } } } });
    const reset = store.resetPlaybook("video", { step: "scribe", ifRevision: first.revision_id });
    const revs = store.listPlaybookRevisions("video");
    expect(revs.map((r) => [r.revision, r.op, r.undoable])).toEqual([
      [2, "reset", true],
      [1, "edit", false],
    ]);
    expect(revs[0]!.changes?.length).toBeGreaterThan(0);

    const undone = store.undoPlaybook("video", { ifRevision: reset.revision_id });
    expect(undone).toMatchObject({ revision: 3, diff: { steps: { settle: { params: { quiet_s: 120 } }, scribe: { on: false } } } });
    expect(store.listPlaybookRevisions("video")[0]).toMatchObject({ revision: 3, op: "undo", undoable: true });

    // Legacy table without `'undo'` in CHECK is rebuilt in place without losing rows.
    const legacyDb = new Database(":memory:");
    try {
      legacyDb.run(`CREATE TABLE playbook_revisions (
        id TEXT PRIMARY KEY,
        playbook_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('create', 'edit', 'reset', 'rename', 'delete')),
        actor TEXT NOT NULL,
        bot_id TEXT,
        turn_id TEXT,
        approval_id TEXT,
        message_id TEXT,
        reason TEXT,
        before TEXT,
        after TEXT,
        created_at TEXT NOT NULL
      )`);
      legacyDb.run(`INSERT INTO playbook_revisions (id, playbook_id, revision, op, actor, created_at) VALUES ('r1', 'general', 1, 'edit', 'user', '2026-11-01T00:00:00Z')`);
      migratePlaybookRevisionOps(legacyDb);
      legacyDb.run(`INSERT INTO playbook_revisions (id, playbook_id, revision, op, actor, created_at) VALUES ('r2', 'general', 2, 'undo', 'user', '2026-11-01T00:01:00Z')`);
      const rows = legacyDb.query<{ id: string; op: string }, []>("SELECT id, op FROM playbook_revisions ORDER BY revision").all();
      expect(rows).toEqual([{ id: "r1", op: "edit" }, { id: "r2", op: "undo" }]);
    } finally {
      legacyDb.close();
    }
  });
});

describe("steps of your own (ADR 0105)", () => {
  const lint: CustomStep = { id: "u_lintafterwrite", name: "写完 TS 跑 lint", on: true, at: "after_effect", match: { tools: ["write_file"], paths: ["src/**/*.ts"] },
    run: { kind: "command", command: "pnpm -s eslint $DESKFOLK_PATHS" }, then: "note" };
  const gate: CustomStep = { id: "u_ffprobe0001", name: "量一下视频", on: true, at: "handed_in", match: { paths: ["**/*.mp4"] },
    run: { kind: "command", command: "ffprobe -v error x.mp4" }, then: "gate" };

  test("shellWorkspacePaths catches visible relative, quoted and redirected workspace paths (and documents known heuristic gaps)", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "rb-shell-paths-")));
    dirs.push(dir);
    expect(shellWorkspacePaths(dir, "rm .env")).toEqual([".env"]);
    expect(shellWorkspacePaths(dir, "echo SECRET=1 >> .env.local")).toEqual([".env.local"]);
    expect(shellWorkspacePaths(dir, "cat ./sub/.env")).toEqual(["sub/.env"]);
    expect(shellWorkspacePaths(dir, "cat '.env'", "sub")).toEqual(["sub/.env"]);
    expect(shellWorkspacePaths(dir, "touch src/index.ts")).toEqual(["src/index.ts"]);
    // Known heuristic limits (best-effort, not a shell evaluator): globs, subshells, inline scripts are not expanded.
    expect(shellWorkspacePaths(dir, "rm .env*")).not.toContain(".env");
    expect(shellWorkspacePaths(dir, "cat $(echo .env)")).not.toContain(".env");
    expect(shellWorkspacePaths(dir, `python -c "open('.env')"`)).not.toContain(".env");
  });

  test("per-step bounce budget is decoupled from built-in end-contract bounces, and step-approval never escalates Bot permission mode", () => {
    const { store, director, direct } = fixture();
    store.patchSettingsSync({ permission_mode: "ask_first" });
    const line = store.postMessage(direct.id, { body: "开始" });
    const turn = store.createTurn({ sessionId: direct.id, botId: director.id, triggerMessageId: line.id });
    expect(store.stepBounceLeft(turn.id, { id: "u_step1", max_retries: 3 })).toBe(true);
    store.bounceForSteps(turn.id, [{ id: "u_step1", max_retries: 1 }]);
    expect(store.stepBounceLeft(turn.id, { id: "u_step1", max_retries: 1 })).toBe(false);
    expect(store.stepBounceLeft(turn.id, { id: "u_step2", max_retries: 2 })).toBe(true);
    // Built-in end-contract bounce budget is untouched by custom-step bounces.
    expect(store.endBounceLeft(turn.id)).toBe(true);
    // step-approval is once-only: even an explicit allow_from_now API call never moves the Bot to auto.
    const approval = store.insertApproval({ turnId: turn.id, messageId: null, kind_key: "step-approval", target: "git push --force", summary: "guard" });
    store.resolveApproval(approval.id, "allow_from_now");
    expect(store.permissionModeFor(director.id)).toBe("ask_first");
    expect(store.getBot(director.id).permission_mode).toBeNull();
  });

  test("Bot collaboration tools: list, describe, reject command steps, and gate rule/model edits on setup approval card", async () => {
    const { store, director, direct } = fixture();
    const line = store.postMessage(direct.id, { body: "检查引擎" });
    const turn = store.createTurn({ sessionId: direct.id, botId: director.id, triggerMessageId: line.id });
    const ctx = { store, sessionId: direct.id, botId: director.id, turnId: turn.id, parentId: null, occurred: () => new Date().toISOString() };

    expect(permissionClassOf("playbook-edit")).toBe("setup");
    expect(listPlaybooksTool(ctx).ok).toBe(true);
    expect(describePlaybookTool(ctx, { id: "coding" })).toMatchObject({ ok: true, data: { playbook: { id: "coding" } } });

    // ADR 0105 decision 11: Bots cannot propose shell command steps.
    const refused = proposePlaybookEditTool(ctx, {
      id: "coding",
      reason: "跑命令检查",
      diff: { custom_steps: [lint] },
    });
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe("command_step_forbidden");
    expect(refused.waitApproval).toBeUndefined();

    // Non-command steps (rule / model) + system_append go through a playbook-edit setup approval card with full details.
    const guardRule: CustomStep = {
      id: "u_noforcepush1",
      name: "禁强推",
      on: true,
      at: "before_effect",
      match: { tools: ["shell"], command_regex: "\\bgit\\s+push\\s+--force\\b" },
      run: { kind: "rule" },
      then: "ask_approval",
    };
    const gated = proposePlaybookEditTool(ctx, {
      id: "coding",
      reason: "强推前确认并追加测试守则",
      diff: { custom_steps: [guardRule], system_append: { zh: "改完先跑单测。" } },
    });
    expect(gated.ok).toBe(false);
    if (!gated.ok && gated.waitApproval) {
      expect(gated.waitApproval.kind_key).toBe("playbook-edit");
      expect(gated.waitApproval.summary).toContain("ask_approval");
      expect(gated.waitApproval.summary).toContain("\\bgit\\s+push\\s+--force\\b");
      expect(gated.waitApproval.summary).toContain("改完先跑单测。");
      const applied = await gated.waitApproval.run({ approval_id: "ap_test", message_id: line.id });
      expect(applied.ok).toBe(true);
    } else {
      throw new Error("expected waitApproval");
    }
    expect(store.getPlaybook("coding").diff.custom_steps).toEqual([guardRule]);
    expect(store.getPlaybook("coding").diff.system_append).toEqual({ zh: "改完先跑单测。" });
    expect(store.listPlaybookRevisions("coding")[0]).toMatchObject({ actor: "bot", bot_id: director.id, reason: "强推前确认并追加测试守则" });
  });

  test("kept with the engine, saved the same twice as one revision, copied into an engine made from it", () => {
    const { store, direct } = fixture();
    const saved = store.savePlaybook("general", { diff: { steps: {}, custom_steps: [{ ...lint, name: " 写完 TS 跑 lint " }, gate] } });
    expect(saved.revision).toBe(1);
    expect(saved.diff.custom_steps).toEqual([lint, gate]);
    expect(saved.custom_steps!.map((step) => [step.id, step.running])).toEqual([["u_lintafterwrite", true], ["u_ffprobe0001", true]]);
    // The same steps, their fields in another order, change nothing.
    const { then, ...rest } = lint;
    const again = store.savePlaybook("general", { diff: JSON.parse(JSON.stringify({ steps: {}, custom_steps: [{ then, ...rest }, gate] })), ifRevision: saved.revision_id });
    expect(again.revision).toBe(1);
    expect(store.getPlaybook("general").diff.custom_steps).toEqual([lint, gate]);
    const mine = store.createPlaybook({ from: "general", name: "带检查的" });
    expect(mine.diff.custom_steps).toEqual([lint, gate]);
    // What runs at a moment, where: the general engine has jobs, so a hand-in step runs.
    expect(store.customStepsAt({ sessionId: direct.id }, "after_effect").map((step) => step.id)).toEqual(["u_lintafterwrite"]);
    expect(store.customStepsAt({ sessionId: direct.id }, "handed_in").map((step) => step.id)).toEqual(["u_ffprobe0001"]);
    expect(store.customStepsAt({ sessionId: direct.id }, "turn_end")).toEqual([]);
  });

  test("in an engine with no jobs a hand-in step stays as set but does not run; a switched-off one never runs", () => {
    const { store, direct } = fixture();
    // Below work items there is only the way that level runs, with jobs (ADR 0103).
    store.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('engine_level', '8')");
    const plainish = store.createPlaybook({ from: "plain", name: "自由加规矩" });
    store.savePlaybook(plainish.id, { diff: { steps: {}, custom_steps: [lint, gate, { ...lint, id: "u_lintoff00001", on: false }] } });
    store.setSessionPlaybook(direct.id, plainish.id);
    expect(store.getPlaybook(plainish.id).custom_steps!.map((step) => [step.id, step.running])).toEqual([
      ["u_lintafterwrite", true], ["u_ffprobe0001", false], ["u_lintoff00001", false],
    ]);
    expect(store.customStepsAt({ sessionId: direct.id }, "after_effect").map((step) => step.id)).toEqual(["u_lintafterwrite"]);
    expect(store.customStepsAt({ sessionId: direct.id }, "handed_in")).toEqual([]);
  });

  test("a stored step a save would refuse is passed over when read, the rest kept", () => {
    const { store } = fixture();
    store.savePlaybook("coding", { diff: { steps: {}, custom_steps: [lint] } });
    const stored = JSON.parse(store.db.query<{ diff: string }, []>("SELECT diff FROM playbooks WHERE id = 'coding'").get()!.diff);
    stored.custom_steps.push({ ...gate, then: "refuse" });
    store.db.run("UPDATE playbooks SET diff = ? WHERE id = 'coding'", [JSON.stringify(stored)]);
    expect(store.getPlaybook("coding").diff.custom_steps).toEqual([lint]);
  });

  test("a step's call record says which step it was and the hand-over it judged; the latest per step is what counts", () => {
    const { store, direct } = fixture();
    const verdict = (outcome: "pass" | "fail") => ({ kind: "custom_step" as const, run: "command" as const, outcome, then: "gate" as const, applied: outcome === "fail", reason: null });
    const first = store.recordCallRun({ role: "custom_step", sessionId: direct.id, outcome: "ok", verdict: verdict("fail"),
      customStep: { id: gate.id, name: gate.name, at: "handed_in" }, submissionId: "sub-1", now: new Date("2026-11-04T01:00:00Z") });
    expect(first).toMatchObject({ custom_step: { id: gate.id, name: "量一下视频", at: "handed_in" }, submission_id: "sub-1" });
    expect(store.getCallRun(first.id)).toMatchObject({ custom_step: { id: gate.id }, submission_id: "sub-1" });
    store.recordCallRun({ role: "custom_step", sessionId: direct.id, outcome: "ok", verdict: verdict("pass"),
      customStep: { id: gate.id, name: gate.name, at: "handed_in" }, submissionId: "sub-1", now: new Date("2026-11-04T01:05:00Z") });
    const runs = store.customStepRunsForSubmission("sub-1");
    expect(runs.map((run) => run.verdict)).toEqual([verdict("pass")]);
    // An app's own call carries neither field.
    const own = store.recordCallRun({ role: "reader", sessionId: direct.id, outcome: "failed", verdict: null });
    expect(store.getCallRun(own.id)).not.toHaveProperty("custom_step");
  });
});
