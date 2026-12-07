/**
 * Translating words you selected (ADR 0121): the words go to the model chosen for the call, else
 * the default one, framed by the `call.translate` prompt in the app's language; the answer comes back
 * as written, and the call is billed to the conversation the words were selected in. With no model
 * at all it says so, and set up on a local agent alone it runs on the model lines are read on.
 */
import { afterEach, expect, test } from "bun:test";
import type { JudgeRequest } from "../completions";
import { createBuiltinTargets } from "../engine/builtin-models";
import { createTranslator, translationTimeMs, translationTokens } from "../engine/translate";
import { HttpError } from "../errors";
import { createScenario, type Scenario } from "../test-kit/scenario";

const open: Scenario[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

async function setup(locale?: "zh" | "en") {
  const h = await createScenario(locale ? { locale } : {});
  open.push(h);
  const [bot] = h.createBots({ name: "助手", duties: "帮忙" });
  const session = h.direct(bot!);
  return { h, session };
}

const billed = (h: Scenario) =>
  h.store.db.query<{ kind: string; purpose: string; session_id: string; model: string | null }, []>(
    "SELECT kind, purpose, session_id, model FROM spend WHERE purpose = 'translate' ORDER BY created_at, id",
  ).all();

test("selected words go to the default model inside the translation prompt, come back as written, and are billed to their conversation", async () => {
  const { h, session } = await setup();
  const asked: JudgeRequest[] = [];
  h.judge("translate").handle(({ request }) => {
    asked.push(request);
    return "\n你好，世界。\n";
  });

  expect(await h.engine.translate("Hello, world.", session)).toEqual({ text: "你好，世界。", model: "scenario", truncated: false });

  expect(asked).toHaveLength(1);
  const [request] = asked;
  expect(request!.model).toBe("scenario");
  expect(request!.prompt?.id).toBe("call.translate");
  expect(request!.messages).toHaveLength(2);
  expect(request!.messages[0]).toMatchObject({ role: "system" });
  expect(String(request!.messages[0]!.content)).toContain("把它译成简体中文。");
  expect(String(request!.messages[0]!.content)).not.toContain("英文");
  // The words alone, as selected: nothing of the conversation goes with them.
  expect(request!.messages[1]).toEqual({ role: "user", content: "Hello, world." });
  // Room for the answer, and the time to write it out: a built-in call is not streamed.
  expect(request!.maxTokens).toBe(1024);
  expect(request!.timeoutMs).toBe(60_000 + 1024 * 40);
  expect(billed(h)).toEqual([{ kind: "composer_suggest", purpose: "translate", session_id: session, model: "scenario" }]);
});

test("a long selection gets the room and the time to be written out whole, within what most models allow", () => {
  expect(translationTokens("短")).toBe(1024);
  expect(translationTokens("x".repeat(4000))).toBe(6000);
  expect(translationTokens("x".repeat(20_000))).toBe(8192);
  // Over six minutes for the longest: the call is not streamed, so its limit covers the whole answer.
  expect(translationTimeMs(8192)).toBe(60_000 + 8192 * 40);
});

test("each version of the prompt translates into its own language, whatever the words are in", async () => {
  const { h, session } = await setup("en");
  let system = "";
  h.judge("translate").handle(({ request }) => {
    system = String(request.messages[0]!.content);
    return "Hello.";
  });
  expect((await h.engine.translate("你好。", session)).text).toBe("Hello.");
  expect(system).toContain("Translate it into English.");
  expect(system).not.toContain("Chinese");
});

test("a model chosen for translating is the one asked", async () => {
  const { h, session } = await setup();
  const provider = h.store.providersCached()[0]!;
  await h.store.patchProvider(provider.id, { models: [{ name: "scenario" }, { name: "fast" }] });
  await h.store.patchSettings({ builtin_models: { translate: { provider_id: provider.id, model: "fast" } } });
  const models: string[] = [];
  h.judge("translate").handle(({ request }) => {
    models.push(request.model);
    return "快";
  });
  expect(await h.engine.translate("fast", session)).toMatchObject({ text: "快", model: "fast" });
  expect(models).toEqual(["fast"]);
});

test("an answer cut off at its cap is shown as far as it goes; an empty or failed one is a failure, and still billed", async () => {
  const { h, session } = await setup();
  const answers = [{ content: "前半段", toolCalls: [], hadToolCalls: false, usage: null, failKind: null, truncated: true }, "   "];
  h.judge("translate").handle(() => answers.shift()!);
  expect(await h.engine.translate("the first half and the second half", session)).toEqual({ text: "前半段", model: "scenario", truncated: true });
  const failure = await h.engine.translate("nothing", session).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(HttpError);
  expect(failure).toMatchObject({ status: 502, code: "translate_failed" });
  expect(billed(h)).toHaveLength(2);
});

test("with no model chosen and no endpoint it says there is none; set up on a local agent alone it runs on the model lines are read on", async () => {
  const { h, session } = await setup();
  const asked: Array<{ model: string; effort: string | null; prompt: unknown }> = [];
  const translator = createTranslator({
    store: h.store,
    completions: { judge: async () => { throw new Error("no endpoint here"); } } as never,
    credentials: async () => null,
    routingTarget: () => null,
    spend: { callOf: () => { throw new Error("not an endpoint"); }, recordResponseSpend: () => null as never, recordClaudeSpend: () => null as never, spendOwner: (sessionId) => ({ sessionId, sessionName: null, botId: null, botName: null }) },
    builtinTarget: createBuiltinTargets({ store: h.store, credentials: async () => null }),
    claudeJudge: async ({ target, prompt }) => {
      asked.push({ model: target.model, effort: target.effort ?? null, prompt });
      return { content: "你好", usage: null, fail: null };
    },
  });

  const none = await translator.translate("hello", session).catch((error: unknown) => error);
  expect(none).toMatchObject({ status: 409, code: "translate_no_model" });

  await h.store.patchSettings({ builtin_models: { reader: { runner: "claude_code", model: "haiku", config_dir: null } } });
  expect(await translator.translate("hello", session)).toEqual({ text: "你好", model: "haiku", truncated: false });
  // A reading's effort, the least: left to Claude Code.
  expect(asked).toEqual([{ model: "haiku", effort: null, prompt: "hello" }]);
});
