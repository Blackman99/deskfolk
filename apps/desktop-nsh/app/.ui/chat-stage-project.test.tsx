/** A project session's body (`ProjectChat`) and a Bot↔Bot direct in its popup (`BotDmDialog`). */
import { expect, test } from "nsh/test";
import { copyFor } from "../src/m/copy.ts";
import { openStory } from "./fixture";

const t = copyFor("zh");
const said = (app: any): string => app.texts().find((x: string) => /^(sent:|edited:|tune:|answer:|ask:|stop|profile:|artifact:|annotation:|create-bot|cleaned|—)/.test(x)) ?? "";

async function project() {
  const app = await openStory("chat-stage");
  await app.waitFor("id:show-project", { timeout: 15_000 });
  await app.press("id:show-project");
  await app.waitFor("id:project-chat", { timeout: 15_000 });
  return app;
}

test("a project session shows its lines, the day, and a Bot's reply drawn as Markdown", async () => {
  const app = await project();
  await app.waitFor("text:把 README 的安装一节改短", { timeout: 10_000 });
  expect(app.texts()).toContain("再看一下测试");
  expect(app.texts()).toContain("已切到新的一天");
  // A long app line: its words, then the command it quotes as code of its own.
  expect(app.texts()).toContain("Antigravity 没先问就做了下面这一步（权限模式要求先问你），这一轮停在这里；那一步可能已经执行了：");
  expect(app.shows("id:project-line-app-quote")).toBe(true);
  expect(app.texts().some((text: string) => text.startsWith("cd /Users/dev/my-projects/real-bot/.wt/web-test && ") && text.endsWith("out.write_text(\"echo deploy\")\n'"))).toBe(true);
  expect(app.texts()).toContain("安装一节有 三段");
  expect(app.shows("id:project-input")).toBe(true);
  expect(app.shows("id:project-working")).toBe(false);
});

test("files from Finder, dropped anywhere on the conversation or copied and pasted, wait in the box", async () => {
  const app = await project();
  await app.dropFiles("id:project-chat", ["file:///tmp/data.csv"]);
  await app.waitFor("id:composer-attachment", { timeout: 10_000 });
  expect(app.texts()).toContain("data.csv");
  await app.paste("id:project-input", { uris: ["file:///tmp/spec.docx"] });
  await app.waitUntil(() => app.texts().includes("spec.docx"), { timeout: 10_000 });
});

test("a line typed in the box goes to the daemon's send and joins the lines", async () => {
  const app = await project();
  await app.type("id:project-input", "再跑一遍");
  await app.submit("id:project-input");
  await app.waitUntil(() => app.texts().includes("sent:再跑一遍"), { timeout: 10_000 });
  await app.waitFor("text:再跑一遍", { timeout: 5_000 });
  expect(app.value("id:project-input")).toBe("");
});

test("a / opens the agent's commands, and a command with choices goes on to them", async () => {
  const app = await project();
  // The list comes from the session's store a moment later, as it does from the daemon.
  await app.type("id:project-input", "/");
  await app.waitFor("id:command-compact", { timeout: 10_000 });
  expect(app.shows("id:command-advisor")).toBe(true);
  // A command whose hint names choices is filled in, and its choices follow.
  await app.press("id:command-advisor");
  await app.waitFor("id:command-choice-opus", { timeout: 5_000 });
  // The box reads back only what was typed; the line a pick writes is on screen.
  await app.waitUntil(() => app.texts().includes("/advisor "));
  for (const option of ["fable", "sonnet", "off"]) expect(app.shows(`id:command-choice-${option}`)).toBe(true);
  // Typing narrows them by their start; a pick takes the typed word's place and the list goes.
  await app.type("id:project-input", "o");
  await app.waitUntil(() => !app.shows("id:command-choice-fable"));
  expect(app.shows("id:command-choice-off")).toBe(true);
  await app.press("id:command-choice-off");
  await app.waitFor("id:command-choices", { state: "gone" });
  await app.waitUntil(() => app.texts().includes("/advisor off"));
  await app.submit("id:project-input");
  await app.waitUntil(() => said(app) === "sent:/advisor off", { timeout: 10_000 });
});

test("Enter on a command with choices fills it in; an argument no choice starts with goes as typed", async () => {
  const app = await project();
  await app.type("id:project-input", "/fa");
  await app.waitFor("id:command-fast", { timeout: 10_000 });
  await app.keyboard.press("enter");
  await app.waitFor("id:command-choice-on", { timeout: 5_000 });
  await app.waitUntil(() => app.texts().includes("/fast "));
  // Nothing is picked until you move or type: Enter sends the bare command.
  await app.keyboard.press("enter");
  await app.waitUntil(() => said(app).startsWith("sent:/fast"), { timeout: 10_000 });
  await app.type("id:project-input", "/review 12");
  await app.wait(400);
  expect(app.shows("id:command-choices")).toBe(false);
  expect(app.shows("id:command-menu")).toBe(false);
  await app.submit("id:project-input");
  await app.waitUntil(() => said(app) === "sent:/review 12", { timeout: 10_000 });
});

test("a run in flight is a working bubble; an approval waiting is answered from its card", async () => {
  const app = await project();
  await app.press("id:story-run");
  await app.waitFor("id:project-working", { timeout: 10_000 });
  expect(app.texts()).toContain("我先跑一遍测试，看哪些用例挂了");
  await app.press("id:story-approval");
  await app.waitFor("id:project-approval", { timeout: 10_000 });
  expect(app.texts().some((x: string) => x.includes("rm -rf dist"))).toBe(true);
  await app.press("id:project-allow");
  await app.waitUntil(() => said(app) === "answer:allow", { timeout: 10_000 });
  await app.waitUntil(() => !app.shows("id:project-approval"));
});

test("the working bubble's subagent card holds its subagents only, and a chip's dot goes when its subagent ends", async () => {
  const app = await project();
  await app.press("id:story-run");
  await app.waitFor("id:project-working >> id:subagent-entry", { timeout: 10_000 });
  expect(app.shows("id:project-working >> id:subagent-sub-a")).toBe(true);
  expect(app.shows("id:project-working >> id:subagent-sub-b")).toBe(true);
  // The run's own commands are not subagents: no chip opens one as a subagent with no record.
  expect(app.shows("id:subagent-cmd-a")).toBe(false);
  expect(app.shows("id:subagent-cmd-b")).toBe(false);
  expect(app.shows("id:subagent-sub-a >> id:subagent-live")).toBe(true);
  await app.press("id:story-subagent-done");
  await app.waitUntil(() => !app.shows("id:subagent-sub-a >> id:subagent-live"), { timeout: 5_000 });
  expect(app.shows("id:subagent-sub-b >> id:subagent-live")).toBe(true);
});

test("a consultant's task wears its agent's logo and model, the card says it consulted, and it opens in the subagent popup (ADR 0116)", async () => {
  const app = await project();
  await app.press("id:story-run");
  await app.waitFor("id:project-working >> id:subagent-entry", { timeout: 10_000 });
  await app.press("id:story-consult");
  await app.waitFor("id:subagent-consult_c-1", { timeout: 10_000 });
  expect(app.shows("id:subagent-consult_c-1 >> id:agent-logo-codex")).toBe(true);
  expect(app.shows("id:subagent-sub-a >> id:agent-logo-codex")).toBe(false);
  expect(app.shows("id:subagent-model-consult_c-1")).toBe(true);
  expect(app.texts()).toContain("gpt-5.6-terra");
  // A card of a consultant among ordinary subagents keeps the subagent heading.
  expect(app.texts()).toContain(t.project.subagentsOpened);
  expect(app.texts()).not.toContain(t.project.consultedOpened);
  await app.press("id:subagent-consult_c-1");
  await app.waitFor("id:subagent-facts", { timeout: 10_000 });
  await app.waitUntil(() => app.texts().includes("Codex · gpt-5.6-terra"), { timeout: 10_000 });
});

test("the plan switch in the box tunes the session's mode", async () => {
  const app = await project();
  expect(app.texts()).toContain("plan-mode:off");
  await app.press("id:project-plan");
  await app.waitUntil(() => app.texts().includes("plan-mode:on"), { timeout: 10_000 });
  await app.press("id:project-plan");
  await app.waitUntil(() => app.texts().includes("plan-mode:off"), { timeout: 10_000 });
});

test("a Grok session's box has the plan switch, and with work going its Stop ends one task alone; Codex's only all of it", async () => {
  const app = await project();
  await app.press("id:story-agent-grok");
  await app.waitFor("id:project-plan");
  await app.press("id:project-plan");
  await app.waitUntil(() => app.texts().includes("plan-mode:on"), { timeout: 10_000 });
  await app.press("id:project-plan");
  await app.waitUntil(() => app.texts().includes("plan-mode:off"), { timeout: 10_000 });
  await app.press("id:story-run");
  await app.waitFor("id:stop-menu", { timeout: 10_000 });
  await app.press("id:stop-menu");
  await app.waitFor("id:stop-item-run");
  expect(app.shows("id:stop-item-task:cmd-b")).toBe(true);
  expect(app.shows("id:stop-item-task:sub-b")).toBe(true);
  await app.keyboard.press("escape");
  // Codex cannot end one task alone: no menu, Stop is for the whole run.
  await app.press("id:story-agent-codex");
  await app.waitFor("id:stop-menu", { state: "gone", timeout: 10_000 });
});

test("a batch of annotations sent in a project session shows as cards under your line: they open the file, and you mark them handled", async () => {
  const app = await project();
  await app.press("id:story-annotated");
  await app.waitFor("text:按这两条改", { timeout: 10_000 });
  await app.waitFor("id:annotation-card-pa-1", { timeout: 10_000 });
  expect(app.shows("id:annotation-card-pa-2")).toBe(true);
  expect(app.texts()).toContain("这里改成 let");
  await app.press("id:annotation-card-pa-1 >> id:annotation-toggle");
  await app.waitUntil(() => said(app) === "annotation:pa-1:resolved", { timeout: 10_000 });
  await app.press("id:annotation-card-pa-2 >> id:annotation-card-open");
  await app.waitUntil(() => said(app) === "artifact:/Users/dev/my-projects/real-bot/src/a.ts", { timeout: 10_000 });
});

test("a Bot↔Bot direct opens in a popup with its lines and delegation records, and closes", async () => {
  const app = await openStory("chat-stage");
  await app.waitFor("id:show-popup", { timeout: 15_000 });
  await app.press("id:show-popup");
  await app.waitFor("id:bot-dm-dialog", { timeout: 10_000 });
  await app.waitFor("text:Editor，帮我看一下这份周报的措辞。", { timeout: 10_000 });
  expect(app.texts()).toContain("看完了：第二段太长，建议拆成两条。");
  await app.waitFor("id:delegation-records", { timeout: 10_000 });
  expect(app.texts().some((x: string) => x.includes("审一下周报的措辞"))).toBe(true);
  // A read-only exchange: the box says so, and the line it came from is named in the strip.
  expect(app.texts()).toContain("Bot↔Bot 私聊只读：你不是参与者，只能看");
  expect(app.texts()).toContain(t.sidebar.botBotSource("Writer"));
  await app.press("id:modal-close");
  await app.waitUntil(() => !app.shows("id:bot-dm-dialog"), { timeout: 5_000 });
});

test("a question the agent asks waits at the conversation's end, under what it said, and is answered there", async () => {
  const app = await project();
  await app.press("id:story-ask");
  await app.waitFor("id:project-asks", { timeout: 10_000 });
  // Under the run's bubble (what it said before asking, then its foot), not among the lines.
  expect(app.shows("id:project-asks >> text:要改哪一份 README？")).toBe(true);
  expect(app.shows("id:project-line-pj-ask-open")).toBe(false);
  expect(app.texts()).toContain("两份都提到了安装，先确认几件事。");
  expect(app.texts()).toContain("根目录");
  expect(app.texts()).toContain("docs 目录");
  expect(app.texts()).toContain(t.project.waitingAnswer(t.project.agentNames.claude_code));
  expect(app.shows("id:project-approval")).toBe(false);
  // One question has no steps, and its button replies.
  expect(app.shows("id:project-asks >> id:ask-step-1")).toBe(false);
  expect(app.shows(`id:project-asks >> text:${t.stream.reply}`)).toBe(true);
  await app.press("id:project-asks >> label:docs 目录");
  await app.press("id:project-asks >> id:ask-send");
  await app.waitUntil(() => said(app) === "ask:pj-ask-open:docs 目录|", { timeout: 10_000 });
  // Answered, the card goes back among the lines with the answer, and the run goes on.
  await app.waitFor("id:project-line-pj-ask-open >> id:ask-answered", { timeout: 10_000 });
  expect(app.shows("id:project-asks")).toBe(false);
  expect(app.shows("id:project-line-pj-ask-open >> id:ask-input")).toBe(false);
});

test("a question the run no longer waits on is read-only, among the lines", async () => {
  const app = await project();
  await app.press("id:story-ask");
  await app.waitFor("text:测试跑哪一组？", { timeout: 10_000 });
  expect(app.shows("id:project-line-pj-ask-ended >> id:ask-input")).toBe(false);
  await expect(app.press("id:project-line-pj-ask-ended >> label:根目录")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  expect(app.shows("id:project-asks >> id:ask-input")).toBe(true);
});

test("questions asked together are one card, a step at a time, sent together once each has its answer", async () => {
  const app = await project();
  const agent = t.project.agentNames.claude_code;
  await app.press("id:story-ask-many");
  await app.waitFor("id:project-asks", { timeout: 10_000 });
  expect(app.texts()).toContain(t.project.askingMany(agent, 3));
  expect(app.texts()).toContain("两份都提到了安装，先确认几件事。");
  // One question at a time, with a step for each.
  expect(app.shows("id:project-asks >> text:先改哪一份 README？")).toBe(true);
  expect(app.shows("text:改完要跑哪些检查？")).toBe(false);
  expect(app.shows("text:还有什么要注意的？")).toBe(false);
  expect(app.count("id:project-asks >> id:ask-input")).toBe(1);
  expect(app.shows("id:project-asks >> id:ask-step-3")).toBe(true);
  expect(app.shows("id:project-line-pj-ask-many-1")).toBe(false);
  // Its button goes on to the next while others have no answer.
  expect(app.shows(`id:project-asks >> text:${t.project.askNext}`)).toBe(true);
  await app.press("id:project-asks >> label:根目录");
  await app.press("id:project-asks >> id:ask-send");
  await app.waitFor("id:project-asks >> text:改完要跑哪些检查？", { timeout: 5_000 });
  expect(app.shows("text:先改哪一份 README？")).toBe(false);
  expect(said(app)).toBe("—");
  // Straight to the last: words of your own; the second has none yet, so the button goes there and nothing is sent.
  await app.press(`label:${t.project.askStep(3, false)}`);
  await app.waitFor("id:project-asks >> text:还有什么要注意的？", { timeout: 5_000 });
  await app.type("id:project-asks >> id:ask-input", "别动 CHANGELOG");
  expect(app.shows(`id:project-asks >> text:${t.project.askNext}`)).toBe(true);
  await app.press("id:project-asks >> id:ask-send");
  await app.waitFor("id:project-asks >> text:改完要跑哪些检查？", { timeout: 5_000 });
  expect(said(app)).toBe("—");
  // The steps say which have their answers.
  expect(app.shows(`label:${t.project.askStep(1, true)}`)).toBe(true);
  expect(app.shows(`label:${t.project.askStep(3, true)}`)).toBe(true);
  expect(app.shows(`label:${t.project.askStep(2, false)}`)).toBe(true);
  await app.press("id:project-asks >> label:单元测试");
  await app.press("id:project-asks >> label:类型检查");
  // Each has an answer now: the button sends them all, oldest first.
  expect(app.shows(`id:project-asks >> text:${t.project.askSubmit}`)).toBe(true);
  await app.press("id:project-asks >> id:ask-send");
  await app.waitUntil(() => app.texts().includes("answers:pj-ask-many-1=根目录|;pj-ask-many-2=单元测试,类型检查|;pj-ask-many-3=|别动 CHANGELOG"), { timeout: 10_000 });
  // Answered, they are one card among the lines, still a step at a time.
  await app.waitFor("id:project-asks-pj-ask-many-1", { timeout: 10_000 });
  expect(app.shows("id:project-asks")).toBe(false);
  expect(app.texts()).toContain(t.project.askedMany(agent, 3));
  expect(app.shows("id:project-asks-pj-ask-many-1 >> text:先改哪一份 README？")).toBe(true);
  expect(app.count("id:project-asks-pj-ask-many-1 >> id:ask-answered")).toBe(1);
  await app.press("id:project-asks-pj-ask-many-1 >> id:ask-step-3");
  await app.waitFor("id:project-asks-pj-ask-many-1 >> text:还有什么要注意的？", { timeout: 5_000 });
  expect(app.texts()).toContain("别动 CHANGELOG");
});

test("an answer refused on the way stops there: its question shows why, and the rest go when sent again", async () => {
  const app = await project();
  await app.press("id:story-ask-refuse");
  await app.press("id:story-ask-many");
  await app.waitFor("id:project-asks", { timeout: 10_000 });
  await app.press("id:project-asks >> label:docs 目录");
  await app.press("id:project-asks >> id:ask-send");
  await app.waitFor("id:project-asks >> text:改完要跑哪些检查？", { timeout: 5_000 });
  await app.press("id:project-asks >> label:截图对比");
  await app.press("id:project-asks >> id:ask-send");
  await app.waitFor("id:project-asks >> text:还有什么要注意的？", { timeout: 5_000 });
  await app.type("id:project-asks >> id:ask-input", "慢慢来");
  await app.press("id:project-asks >> id:ask-send");
  // The first went; the second was refused, and shows with why; the third waits.
  await app.waitFor("id:project-asks >> id:ask-error", { timeout: 10_000 });
  expect(app.texts()).toContain("暂时答不了，再试一次");
  expect(app.shows("id:project-asks >> text:改完要跑哪些检查？")).toBe(true);
  expect(app.texts()).toContain("answers:pj-ask-many-1=docs 目录|");
  // Still one card of three, the first answered in it.
  expect(app.shows("id:project-asks >> id:ask-step-3")).toBe(true);
  await app.press("id:project-asks >> id:ask-send");
  await app.waitUntil(() => app.texts().includes("answers:pj-ask-many-1=docs 目录|;pj-ask-many-2=截图对比|;pj-ask-many-3=|慢慢来"), { timeout: 10_000 });
  await app.waitFor("id:project-asks-pj-ask-many-1", { timeout: 10_000 });
});

test("the consultant pill sits beside Plan for every agent; its menu lists the members, removing one sends the rest, and the switch toggles (ADR 0116)", async () => {
  const app = await project();
  await app.waitFor("id:project-consult", { timeout: 10_000 });
  expect(app.texts()).toContain("consult:off:");
  expect(app.shows("id:consult-logos")).toBe(false);
  await app.press("id:story-consult-members");
  await app.waitFor("id:consult-logos", { timeout: 10_000 });
  expect(app.shows("id:project-consult >> id:agent-logo-claude_code")).toBe(true);
  expect(app.shows("id:project-consult >> id:agent-logo-codex")).toBe(true);
  // Codex has no plan switch of its own here; the consultant one is there all the same.
  await app.press("id:story-agent-codex");
  await app.waitFor("id:project-consult");
  await app.press("id:project-consult");
  await app.waitFor("id:consult-member-1", { timeout: 5_000 });
  expect(app.texts()).toContain(t.project.consultSwitch);
  expect(app.texts()).toContain("Opus 5.5");
  expect(app.shows("id:consult-member-2")).toBe(false);
  expect(app.shows("id:consult-add")).toBe(true);
  // The switch turns it off and on; the members stay.
  await app.press("id:consult-switch");
  await app.waitUntil(() => app.texts().includes("consult:off:claude_code/claude-opus-5-5/-,codex/-/high"), { timeout: 10_000 });
  await app.press("id:consult-switch");
  await app.waitUntil(() => app.texts().includes("consult:on:claude_code/claude-opus-5-5/-,codex/-/high"), { timeout: 10_000 });
  // Removing one sends the rest.
  await app.press("id:consult-remove-0");
  await app.waitUntil(() => app.texts().includes("consult:on:codex/-/high"), { timeout: 10_000 });
  await app.waitFor("id:consult-member-1", { state: "gone" });
  expect(JSON.parse(said(app).replace(/^tune:/, ""))).toEqual({ consult: { on: true, members: [{ agent: "codex", model: null, effort: "high" }] } });
  // The last one out turns it off.
  await app.press("id:consult-remove-0");
  await app.waitUntil(() => app.texts().includes("consult:off:"), { timeout: 10_000 });
});

test("adding a consultant is a pick of agent, model and level; the first one turns the switch on, and the menu stops offering at three", async () => {
  const app = await project();
  await app.press("id:story-agents");
  await app.press("id:project-consult");
  await app.waitFor("id:consult-add", { timeout: 5_000 });
  // Nothing to ask yet: the switch cannot go on.
  await app.press("id:consult-add");
  await app.waitFor("id:tune-row-agent-codex", { timeout: 5_000 });
  await app.press("id:tune-row-agent-codex");
  await app.waitFor("id:tune-row-model-default", { timeout: 5_000 });
  await app.press("id:tune-row-model-default");
  await app.waitFor("id:tune-row-effort-high", { timeout: 5_000 });
  await app.press("id:tune-row-effort-high");
  await app.waitUntil(() => app.texts().includes("consult:on:codex/-/high"), { timeout: 10_000 });
  await app.waitFor("id:consult-member-0", { timeout: 5_000 });
  // The same agent on another model is another consultant.
  await app.press("id:consult-add");
  await app.waitFor("id:tune-row-agent-claude_code", { timeout: 5_000 });
  await app.press("id:tune-row-agent-claude_code");
  await app.waitFor("id:tune-row-model-opus", { timeout: 5_000 });
});

test("a press outside the consultant menu puts it away; a pick in its add picker does not", async () => {
  const app = await project();
  await app.press("id:story-agents");
  await app.press("id:project-consult");
  await app.waitFor("id:consult-menu", { timeout: 5_000 });
  // Plan, beside it, is outside the menu.
  await app.press("id:project-plan");
  await app.waitFor("id:consult-menu", { state: "gone", timeout: 5_000 });
  // Open again: a pick in the add picker keeps the menu up, with the new member in it.
  await app.press("id:project-consult");
  await app.press("id:consult-add");
  await app.waitFor("id:tune-row-agent-codex", { timeout: 5_000 });
  await app.press("id:tune-row-agent-codex");
  await app.waitFor("id:tune-row-model-default", { timeout: 5_000 });
  await app.press("id:tune-row-model-default");
  await app.waitFor("id:tune-row-effort-high", { timeout: 5_000 });
  await app.press("id:tune-row-effort-high");
  await app.waitFor("id:consult-member-0", { timeout: 5_000 });
  expect(app.shows("id:consult-menu")).toBe(true);
});

test("in a Claude Code session the consultant menu offers another agent's own models: Antigravity's, picked by name (ADR 0116 addendum)", async () => {
  const app = await project();
  await app.press("id:story-agents");
  await app.press("id:project-consult");
  await app.waitFor("id:consult-add", { timeout: 5_000 });
  await app.press("id:consult-add");
  await app.waitFor("id:tune-row-agent-antigravity", { timeout: 5_000 });
  await app.press("id:tune-row-agent-antigravity");
  // Its own list, asked for as the menu opened (nothing had asked before): not only the default.
  await app.waitFor("id:tune-row-model-story-agy-alpha", { timeout: 10_000 });
  expect(app.shows("id:tune-row-model-story-agy-beta")).toBe(true);
  expect(app.shows("id:tune-column-effort")).toBe(false);
  await app.press("id:tune-row-model-story-agy-alpha");
  await app.waitFor("id:consult-member-0", { timeout: 5_000 });
  expect(app.shows("id:tune-column-effort")).toBe(false);
  expect(said(app)).toContain('"agent":"antigravity","model":"story-agy-alpha","effort":null');
});

test("when an agent has multiple accounts, adding a consultant lets you pick the account and shows it on the member row", async () => {
  const app = await project();
  await app.press("id:story-accounts");
  await app.press("id:project-consult");
  await app.waitFor("id:consult-add", { timeout: 5_000 });
  await app.press("id:consult-add");
  await app.waitFor("id:tune-row-agent-codex", { timeout: 5_000 });
  await app.press("id:tune-row-agent-codex");
  await app.waitFor("id:tune-row-account-/Users/dev/.codex-work", { timeout: 10_000 });
  await app.press("id:tune-row-account-/Users/dev/.codex-work");
  await app.waitFor("id:tune-row-model-gpt-5.6-terra", { timeout: 5_000 });
  await app.press("id:tune-row-model-gpt-5.6-terra");
  await app.waitFor("id:tune-row-effort-high", { timeout: 5_000 });
  await app.press("id:tune-row-effort-high");
  await app.waitUntil(() => app.texts().includes("consult:on:codex/gpt-5.6-terra/high@/Users/dev/.codex-work"), { timeout: 10_000 });
  await app.waitFor("id:consult-member-account-0", { timeout: 5_000 });
  expect(app.texts()).toContain("work · /Users/dev/.codex-work");

  // Same agent and model on the default account can be added as a second consultant.
  await app.press("id:consult-add");
  await app.waitFor("id:tune-row-agent-codex", { timeout: 5_000 });
  await app.press("id:tune-row-agent-codex");
  await app.waitFor("id:tune-row-account-default", { timeout: 5_000 });
  await app.press("id:tune-row-account-default");
  await app.waitFor("id:tune-row-model-gpt-5.6-terra", { timeout: 5_000 });
  await app.press("id:tune-row-model-gpt-5.6-terra");
  await app.waitFor("id:tune-row-effort-high", { timeout: 5_000 });
  await app.press("id:tune-row-effort-high");
  await app.waitFor("id:consult-member-1", { timeout: 5_000 });
  expect(app.shows("id:consult-member-account-1")).toBe(true);
});

test("a project session's composer shows context window usage when reported and hides it when cleared", async () => {
  const app = await project();
  expect(app.shows("id:project-context")).toBe(false);

  await app.press("id:story-context-normal");
  await app.waitFor("id:project-context", { timeout: 5_000 });
  expect(app.shows("id:project-context-ring")).toBe(true);
  expect(app.texts()).toContain("34%");
  expect(app.shows("label:上下文占用：68k / 200k tokens（34%）")).toBe(true);
  const normalColor = app.spanStyle("id:project-context >> text:34%").color;

  await app.press("id:story-context-high");
  await app.waitUntil(() => app.texts().includes("92%"), { timeout: 5_000 });
  expect(app.shows("id:project-context-ring")).toBe(true);
  expect(app.shows("label:上下文占用：184k / 200k tokens（92%）")).toBe(true);
  const dangerColor = app.spanStyle("id:project-context >> text:92%").color;
  expect(dangerColor).not.toBe(normalColor);

  await app.press("id:story-context-nolimit");
  await app.waitUntil(() => app.texts().includes("42.3k"), { timeout: 5_000 });
  expect(app.shows("id:project-context-ring")).toBe(true);
  expect(app.shows("label:上下文占用：42.3k tokens")).toBe(true);

  await app.press("id:story-context-clear");
  await app.waitFor("id:project-context", { state: "gone", timeout: 5_000 });
});

test("on a phone width the composer has no context ring: the header has it (`ProjectContextTop`)", async () => {
  const app = await openStory("chat-stage", { width: 390, height: 844 });
  await app.waitFor("id:show-project", { timeout: 15_000 });
  await app.press("id:show-project");
  await app.waitFor("id:project-plus", { timeout: 15_000 });
  await app.press("id:story-context-normal");
  // Before, the ring alone showed beside the microphone at once; give it time to show anyway.
  await app.wait(500);
  expect(app.count("id:project-context")).toBe(0);
  expect(app.shows("id:project-plus")).toBe(true);
});

test("project lines open the line menu on right click without triggering the pane menu, while blank space opens the pane menu", async () => {
  const app = await project();
  await app.waitFor("id:project-line-agent", { timeout: 10_000 });
  await app.rightClick("id:project-line-agent");
  await app.waitFor("id:project-line-menu", { timeout: 5_000 });
  expect(app.texts()).not.toContain("pane-menu");
  expect(app.shows("id:project-menu-select-text")).toBe(false);
  // Arrow keys navigate inside the menu and Copy ID writes the line's id.
  await app.keyboard.press("arrowdown");
  await app.press("id:project-menu-copy-id");
  await app.waitFor("id:project-line-menu", { state: "gone", timeout: 5_000 });
  await app.waitUntil(() => app.clipboard() === "pj-2", { timeout: 5_000 });

  // Right clicking a user bubble also opens the line menu; Escape puts it away.
  await app.rightClick("id:project-line-you >> nth=0");
  await app.waitFor("id:project-line-menu", { timeout: 5_000 });
  await app.keyboard.press("escape");
  await app.waitFor("id:project-line-menu", { state: "gone", timeout: 5_000 });

  // Hovering an agent line reveals the message pill whose More button opens the same menu.
  await app.hover("id:project-line-agent");
  await app.waitFor("id:act-more", { timeout: 5_000 });
  await app.press("id:act-more");
  await app.waitFor("id:project-line-menu", { timeout: 5_000 });
  await app.keyboard.press("escape");
  await app.waitFor("id:project-line-menu", { state: "gone", timeout: 5_000 });

  // Right clicking a day divider reaches the pane menu instead of the line menu.
  await app.rightClick("id:project-day >> nth=0");
  await app.waitUntil(() => app.texts().includes("pane-menu"), { timeout: 5_000 });
  expect(app.shows("id:project-line-menu")).toBe(false);
});

test("streaming project output opens the selection menu on right click instead of the pane menu", async () => {
  const app = await project();
  await app.press("id:story-run");
  await app.waitFor("id:project-working", { timeout: 10_000 });

  await app.rightClick("id:project-working");
  await app.waitFor("id:selection-context-menu", { timeout: 5_000 });
  expect(app.texts()).not.toContain("pane-menu");
  expect(app.shows("id:selection-menu-copy")).toBe(true);

  await app.press("id:selection-menu-copy");
  await app.waitFor("id:selection-context-menu", { state: "gone", timeout: 5_000 });
  await app.waitUntil(() => app.clipboard() === "我先跑一遍测试，看哪些用例挂了", { timeout: 5_000 });

  // Escape also closes the menu, and right clicking blank space still opens the pane menu.
  await app.rightClick("id:project-working");
  await app.waitFor("id:selection-context-menu", { timeout: 5_000 });
  await app.keyboard.press("escape");
  await app.waitFor("id:selection-context-menu", { state: "gone", timeout: 5_000 });

  await app.rightClick("id:project-day >> nth=0");
  await app.waitUntil(() => app.texts().includes("pane-menu"), { timeout: 5_000 });
  expect(app.shows("id:selection-context-menu")).toBe(false);
});

test("an empty project session renders the branded empty state", async () => {
  const app = await openStory("chat-stage");
  await app.waitFor("id:story-project-empty", { timeout: 15_000 });
  await app.press("id:story-project-empty");
  await app.waitFor("id:project-empty", { timeout: 10_000 });
  expect(app.texts()).toContain(t.project.empty(t.project.agentNames.claude_code));
});

test("on a phone width the consultants' settings open in a BottomSheet from the composer's +", async () => {
  const app = await openStory("chat-stage", { width: 390, height: 844 });
  await app.waitFor("id:show-project", { timeout: 15_000 });
  await app.press("id:show-project");
  await app.waitFor("id:project-plus", { timeout: 15_000 });
  // Off, the consultants are in the + (ADR 0116 addendum 2026-11-23); on, a chip on the row.
  expect(app.shows("id:project-consult")).toBe(false);
  await app.press("id:project-plus");
  await app.press("id:project-plus-consult");
  await app.waitFor("id:bottom-sheet-panel >> id:consult-menu", { timeout: 5_000 });
  await app.press("id:consult-sheet >> id:bottom-sheet-close");
  await app.waitFor("id:consult-menu", { state: "gone", timeout: 5_000 });
});

test("a project session has ✨ input suggestions: pressing ✨ shows chips, picking one fills the box, and a live run blocks ✨", async () => {
  const app = await project();
  await app.waitFor("id:suggest-button", { timeout: 5_000 });
  expect(app.enabled("id:suggest-button")).toBe(true);
  expect(app.shows("id:suggest-chip")).toBe(false);

  await app.press("id:suggest-button");
  await app.waitFor("id:composer-suggestions", { timeout: 5_000 });
  await app.waitFor("text:跑全套测试", { timeout: 5_000 });
  expect(app.shows("text:检查类型")).toBe(true);

  // Picking a chip fills the project composer's draft, ready to send.
  await app.press("text:检查类型");
  await app.waitUntil(() => app.texts().includes("检查 @real-bot/protocol 里的类型定义"), { timeout: 5_000 });

  // Pressing ✨ while chips are out puts them away.
  await app.press("id:suggest-button");
  await app.waitFor("id:suggest-chip", { state: "gone", timeout: 5_000 });

  // While the agent run is live, ✨ waits until the reply ends.
  await app.press("id:story-run");
  await app.waitFor("id:project-working", { timeout: 10_000 });
  expect(app.enabled("id:suggest-button")).toBe(false);
});

test("on a phone width a project line's menu offers Select text and opens MessageTextSheet for agent and user lines", async () => {
  const app = await openStory("chat-stage", { width: 390, height: 844 });
  await app.waitFor("id:show-project", { timeout: 15_000 });
  await app.press("id:show-project");
  await app.waitFor("id:project-line-agent", { timeout: 15_000 });

  // Agent Markdown line: bottom sheet has Select text, opening the full-page text sheet.
  await app.rightClick("id:project-line-agent");
  await app.waitFor("id:bottom-sheet-panel >> id:project-line-menu", { timeout: 5_000 });
  await app.waitFor("id:project-menu-select-text", { timeout: 5_000 });
  await app.press("id:project-menu-select-text");
  await app.waitFor("id:project-line-menu", { state: "gone", timeout: 5_000 });
  await app.waitFor("id:message-text-sheet", { timeout: 5_000 });
  await app.waitFor("id:modal-back", { timeout: 5_000 });
  expect(app.texts().some((line) => line.includes(t.project.agentNames.claude_code))).toBe(true);
  expect(app.texts().some((line) => line.includes("改好后告诉你"))).toBe(true);
  await app.press("id:modal-back");
  await app.waitFor("id:message-text-sheet", { state: "gone", timeout: 5_000 });

  // User plain-text line: opens the same text sheet with the user's words and closes on Escape.
  await app.rightClick("id:project-line-you >> nth=0");
  await app.waitFor("id:project-menu-select-text", { timeout: 5_000 });
  await app.press("id:project-menu-select-text");
  await app.waitFor("id:message-text-sheet", { timeout: 5_000 });
  await app.waitFor("id:project-text-sheet-body", { timeout: 5_000 });
  expect(app.texts().some((line) => line.includes(t.common.you))).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:message-text-sheet", { state: "gone", timeout: 5_000 });
});

test("a sent user message in a project session can be edited via menu, hover pill, or ↑, and shows Edited with earlier versions", async () => {
  const app = await project();
  await app.waitFor("text:再看一下测试", { timeout: 10_000 });

  // Agent lines and annotated batches are not editable.
  await app.rightClick("id:project-line-agent");
  await app.waitFor("id:project-line-menu", { timeout: 5_000 });
  expect(app.shows("id:project-menu-edit")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:project-line-menu", { state: "gone", timeout: 5_000 });

  // Right-click a user bubble -> Edit -> inline editor opens -> save -> updates text, shows Edited and earlier version.
  await app.rightClick("id:project-line-pj-4 >> id:project-line-you");
  await app.waitFor("id:project-menu-edit", { timeout: 5_000 });
  await app.press("id:project-menu-edit");
  await app.waitFor("id:msg-editor", { timeout: 5_000 });
  expect(app.value("id:msg-editor-field")).toBe("再看一下测试");
  await app.type("id:msg-editor-field", "，加上边界用例");
  await app.press("id:msg-editor-save");
  await app.waitFor("id:msg-editor", { state: "gone", timeout: 5_000 });
  await app.waitUntil(() => app.texts().includes("再看一下测试，加上边界用例"), { timeout: 5_000 });
  await app.waitFor("id:project-line-pj-4 >> id:msg-edited", { timeout: 5_000 });
  await app.press("id:project-line-pj-4 >> id:msg-edited");
  await app.waitFor("id:project-line-pj-4 >> id:msg-versions", { timeout: 5_000 });
  expect(app.shows("id:project-line-pj-4 >> id:msg-version")).toBe(true);
  expect(app.texts()).toContain("再看一下测试");

  // Hovering a user bubble reveals Edit in the hover pill; Escape cancels without changing.
  await app.hover("id:project-line-pj-1 >> id:project-line-you");
  await app.waitFor("id:act-edit", { timeout: 5_000 });
  await app.press("id:act-edit");
  await app.waitFor("id:msg-editor", { timeout: 5_000 });
  expect(app.value("id:msg-editor-field")).toBe("把 README 的安装一节改短");
  await app.keyboard.press("escape");
  await app.waitFor("id:msg-editor", { state: "gone", timeout: 5_000 });

  // ↑ in an empty composer opens the latest editable user line (pj-4).
  await app.type("id:project-input", "x");
  await app.keyboard.press("backspace");
  await app.waitUntil(() => app.value("id:project-input") === "", { timeout: 5_000 });
  await app.keyboard.press("up");
  await app.waitFor("id:msg-editor", { timeout: 5_000 });
  expect(app.value("id:msg-editor-field")).toBe("再看一下测试，加上边界用例");
  await app.press("id:msg-editor-cancel");
  await app.waitFor("id:msg-editor", { state: "gone", timeout: 5_000 });

  // A batch of annotations is not editable.
  await app.press("id:story-annotated");
  await app.waitFor("id:project-line-pj-5", { timeout: 5_000 });
  await app.rightClick("id:project-line-pj-5 >> id:project-line-you");
  await app.waitFor("id:project-line-menu", { timeout: 5_000 });
  expect(app.shows("id:project-menu-edit")).toBe(false);
  await app.keyboard.press("escape");
});

test("on a phone width a project user line's BottomSheet menu offers Edit and saves inline", async () => {
  const app = await openStory("chat-stage", { width: 390, height: 844 });
  await app.waitFor("id:show-project", { timeout: 15_000 });
  await app.press("id:show-project");
  await app.waitFor("id:project-line-pj-4", { timeout: 15_000 });

  await app.rightClick("id:project-line-pj-4 >> id:project-line-you");
  await app.waitFor("id:bottom-sheet-panel >> id:project-menu-edit", { timeout: 5_000 });
  await app.press("id:project-menu-edit");
  await app.waitFor("id:msg-editor", { timeout: 5_000 });
  await app.type("id:msg-editor-field", "（手机改）");
  await app.press("id:msg-editor-save");
  await app.waitFor("id:msg-editor", { state: "gone", timeout: 5_000 });
  await app.waitFor("id:project-line-pj-4 >> id:msg-edited", { timeout: 5_000 });
  expect(app.texts()).toContain("再看一下测试（手机改）");
});

test("in a narrow desktop pane the project composer keeps one toolbar row by moving context usage top-right and hiding Plan/Consult labels", async () => {
  // Wide desktop pane (> 680): full Plan/Consult labels and context pill stay on the single tool row.
  const wide = await project();
  await wide.press("id:story-context-normal");
  await wide.waitFor("id:project-composer-tool-row >> id:project-context", { timeout: 5_000 });
  expect(wide.shows("id:project-composer-context-top")).toBe(false);
  expect(wide.shows("id:project-plan >> text:计划")).toBe(true);
  expect(wide.shows("id:project-consult >> text:参谋")).toBe(true);

  // Narrow desktop pane (520 wide inside an 1100 desktop window): context moves to top-right, Plan/Consult drop their words, all controls stay on one row.
  const narrow = await openStory("chat-stage", { width: 1100, height: 760 }, { paneWidth: 520 });
  await narrow.waitFor("id:show-project", { timeout: 15_000 });
  await narrow.press("id:show-project");
  await narrow.waitFor("id:project-chat", { timeout: 15_000 });
  await narrow.press("id:story-consult-members");
  await narrow.press("id:story-context-normal");
  await narrow.press("id:story-run");
  await narrow.waitFor("id:project-composer-context-top >> id:project-context-text", { timeout: 5_000 });

  expect(narrow.shows("id:project-composer-tool-row >> id:project-context")).toBe(false);
  expect(narrow.shows("id:project-composer-tool-row >> id:project-attach")).toBe(true);
  expect(narrow.shows("id:project-composer-tool-row >> id:project-plan")).toBe(true);
  expect(narrow.shows("id:project-composer-tool-row >> id:project-consult >> id:consult-logos")).toBe(true);
  expect(narrow.shows("id:project-composer-tool-row >> id:project-tune")).toBe(true);
  expect(narrow.shows("id:project-composer-tool-row >> id:stop-menu")).toBe(true);
  expect(narrow.shows("id:project-composer-tool-row >> id:send-button")).toBe(true);
  expect(narrow.shows("id:project-plan >> text:计划")).toBe(false);
  expect(narrow.shows("id:project-consult >> text:参谋")).toBe(false);

  // Icon-only Plan and Consult controls remain directly interactive.
  await narrow.press("id:project-plan");
  await narrow.waitUntil(() => narrow.texts().includes("plan-mode:on"), { timeout: 5_000 });
  await narrow.press("id:project-consult");
  await narrow.waitFor("id:consult-menu", { timeout: 5_000 });
  await narrow.keyboard.press("escape");
  await narrow.waitFor("id:consult-menu", { state: "gone", timeout: 5_000 });

  // Ultra-narrow desktop split pane (360 wide inside an 1100 window): consultant logos collapse to count while context stays top-right with full text.
  const tight = await openStory("chat-stage", { width: 1100, height: 760 }, { paneWidth: 360 });
  await tight.waitFor("id:show-project", { timeout: 15_000 });
  await tight.press("id:show-project");
  await tight.waitFor("id:project-chat", { timeout: 15_000 });
  await tight.press("id:story-consult-members");
  await tight.press("id:story-context-normal");
  await tight.waitFor("id:project-composer-context-top >> id:project-context-text", { timeout: 5_000 });
  await tight.waitFor("id:project-consult >> id:consult-count", { timeout: 5_000 });
  expect(tight.shows("id:project-consult >> id:consult-logos")).toBe(false);
});

test("while history is loading for a project session that already has seeded lines, the loading indicator renders above them", async () => {
  const app = await project();
  await app.waitFor("text:把 README 的安装一节改短", { timeout: 10_000 });
  expect(app.shows("id:history-loading")).toBe(false);
  await app.press("id:story-history-loading");
  await app.waitFor("id:history-loading", { timeout: 5_000 });
  expect(app.texts()).toContain(t.stream.loadingHistory);
  expect(app.texts()).toContain("把 README 的安装一节改短");
  await app.press("id:story-history-loading");
  await app.waitFor("id:history-loading", { state: "gone", timeout: 5_000 });
});
