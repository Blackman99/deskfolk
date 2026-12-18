import { expect, test } from "nsh/test";
import type { AgentsStatusResponse, ClaudeCodeStatus, Provider } from "@real-bot/protocol";
import { copyFor } from "../../m/copy";
import {
  APP_RUNNER,
  MODEL_RUNNER_LEVEL,
  modelChoiceLabels,
  modelChoiceTree,
  singleAgentModelTree,
  singleModelTree,
  type ModelChoice,
  type ModelChoiceSource,
} from "./model-tune-tree";

const t = copyFor("zh");

const provider = (over: Partial<Provider> = {}): Provider => ({
  id: "p1",
  name: "Alpha",
  base_url: "https://api.example.com/v1",
  api_format: "openai",
  key_set: true,
  models: ["gpt-5", "gpt-5-mini"],
  model_catalog: [],
  available_models: [],
  default_model: "gpt-5",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...over,
});

const readyClaude: ClaudeCodeStatus = {
  path: "/usr/local/bin/claude",
  source: "known",
  version: "2.1.0",
  sdk_version: "2.1.0",
  outdated: false,
  logged_in: true,
  auth_method: "claudeai",
  subscription_type: "team",
  email: "me@example.com",
  base_url_set: false,
  proxy: null,
  proxy_source: null,
  checked_at: "2026-01-01T00:00:00Z",
  error: null,
  accounts: [
    { config_dir: null, config_directory: null, logged_in: true, auth_method: "claudeai", subscription_type: "team", email: "me@example.com", error: null, login_command: "claude auth login" },
    { config_dir: "/Users/me/.claude-b", config_directory: "/Users/me/.claude-b", logged_in: true, auth_method: "claudeai", subscription_type: "pro", email: "work@example.com", error: null, login_command: "claude auth login" },
  ],
};

const readyAgents: AgentsStatusResponse = {
  items: [
    {
      runner: "codex",
      custom_id: null,
      label: "Codex",
      path: "/usr/local/bin/codex",
      source: "known",
      version: "1.0.0",
      logged_in: true,
      auth: "OpenAI",
      login_command: null,
      models: [
        { id: "gpt-5.6", name: "GPT-5.6", efforts: ["low", "high"] },
        { id: "gpt-5.6-mini", name: "GPT-5.6 Mini", efforts: [] },
      ],
      default_model: "gpt-5.6",
      proxy: null,
      proxy_source: null,
      checked_at: "2026-01-01T00:00:00Z",
      error: null,
      accounts: [
        { config_dir: null, logged_in: true, auth: "OpenAI", error: null, login_command: null },
        { config_dir: "/Users/me/.codex-b", logged_in: true, auth: "Work", error: null, login_command: null },
      ],
    },
    {
      runner: "antigravity",
      custom_id: null,
      label: "Antigravity",
      path: "/usr/local/bin/agy",
      source: "known",
      version: "1.0.0",
      logged_in: true,
      auth: "Google",
      login_command: null,
      models: [{ id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)", efforts: [] }],
      default_model: "gemini-4-neon-high",
      proxy: null,
      proxy_source: null,
      checked_at: "2026-01-01T00:00:00Z",
      error: null,
    },
  ],
  custom_agents: [],
};

function makeSource(over: Partial<ModelChoiceSource> = {}) {
  const picks: Array<ModelChoice | null> = [];
  const source: ModelChoiceSource = {
    t,
    chosen: null,
    providers: [provider(), provider({ id: "p2", name: "Beta", models: ["grok-4.6"] })],
    offerClaude: true,
    offerAgents: true,
    claude: readyClaude,
    agents: readyAgents,
    client: null,
    follow: { label: "跟随默认模型（gpt-5）" },
    withEffort: false,
    onPick: (next) => picks.push(next),
    ...over,
  };
  return { source, tree: modelChoiceTree(source), picks };
}

test("modelChoiceTree lists follow-default, app endpoints, Claude Agent, and ready local agents at runner level", () => {
    const { tree } = makeSource();
    const start = tree.start();
    expect(start).toEqual({ [MODEL_RUNNER_LEVEL]: "" });
    expect(tree.levels(start).map((level) => level.key)).toEqual([MODEL_RUNNER_LEVEL]);
    expect(tree.rows(MODEL_RUNNER_LEVEL, start).map((row) => row.value)).toEqual(["", APP_RUNNER, "claude_code", "codex", "antigravity"]);
    expect(tree.opensMore(MODEL_RUNNER_LEVEL, "", start)).toBe(false);
    expect(tree.opensMore(MODEL_RUNNER_LEVEL, APP_RUNNER, start)).toBe(true);
    expect(tree.opensMore(MODEL_RUNNER_LEVEL, "claude_code", start)).toBe(true);
  });

  test("cascades runner -> account -> model for Claude Agent and commits model + config_dir in one pick", () => {
    const { tree, picks } = makeSource({ claudeFastFirst: true });
    let focus = tree.focusAt(MODEL_RUNNER_LEVEL, "claude_code", tree.start());
    expect(tree.levels(focus).map((level) => level.key)).toEqual([MODEL_RUNNER_LEVEL, "account", "model"]);
    expect(tree.rows("account", focus).map((row) => row.value)).toEqual(["", "/Users/me/.claude-b"]);
    expect(tree.rows("model", focus)[0]?.value).toBe("haiku");

    focus = tree.focusAt("account", "/Users/me/.claude-b", focus);
    focus = tree.focusAt("model", "opus", focus);
    tree.commit("model", focus);
    expect(picks).toEqual([{ runner: "claude_code", model: "opus", config_dir: "/Users/me/.claude-b" }]);
  });

  test("cascades to effort column when withEffort is true and commits full rung", () => {
    const { tree, picks } = makeSource({ follow: null, withEffort: true });
    let focus = tree.focusAt(MODEL_RUNNER_LEVEL, "codex", tree.start());
    focus = tree.focusAt("account", "/Users/me/.codex-b", focus);
    focus = tree.focusAt("model", "gpt-5.6", focus);
    expect(tree.opensMore("model", "gpt-5.6", focus)).toBe(true);
    expect(tree.levels(focus).map((level) => level.key)).toEqual([MODEL_RUNNER_LEVEL, "account", "model", "effort"]);
    expect(tree.rows("effort", focus).map((row) => row.value)).toEqual(["", "low", "high"]);

    focus = tree.focusAt("effort", "high", focus);
    tree.commit("effort", focus);
    expect(picks).toEqual([{ runner: "codex", model: "gpt-5.6", config_dir: "/Users/me/.codex-b", effort: "high" }]);

    // An agent whose models take no efforts commits directly from the model column.
    focus = tree.focusAt(MODEL_RUNNER_LEVEL, "antigravity", focus);
    expect(tree.opensMore("model", "gemini-4-neon-high", focus)).toBe(false);
    focus = tree.focusAt("model", "gemini-4-neon-high", focus);
    tree.commit("model", focus);
    expect(picks[1]).toEqual({ runner: "antigravity", model: "gemini-4-neon-high", config_dir: null, effort: null });
  });

  test("omits runner level when no agents are offered and starts directly at endpoints", () => {
    const { tree, picks } = makeSource({ offerClaude: false, offerAgents: false, claude: null, agents: null });
    const start = tree.start();
    expect(tree.levels(start).map((level) => level.key)).toEqual(["endpoint"]);
    expect(tree.rows("endpoint", start).map((row) => row.value)).toEqual(["", "p1", "p2"]);

    let focus = tree.focusAt("endpoint", "p2", start);
    expect(tree.levels(focus).map((level) => level.key)).toEqual(["endpoint", "model"]);
    focus = tree.focusAt("model", "grok-4.6", focus);
    tree.commit("model", focus);
    expect(picks).toEqual([{ provider_id: "p2", model: "grok-4.6" }]);

    // Picking follow-default at endpoint level commits null.
    focus = tree.focusAt("endpoint", "", focus);
    tree.commit("endpoint", focus);
    expect(picks[1]).toBeNull();
  });

  test("disables already-taken choices via isDisabled while keeping other efforts selectable", () => {
    const { tree } = makeSource({
      follow: null,
      withEffort: true,
      isDisabled: (choice) =>
        "runner" in choice &&
        choice.runner === "codex" &&
        choice.model === "gpt-5.6" &&
        choice.config_dir === null &&
        choice.effort === "high",
    });
    let focus = tree.focusAt(MODEL_RUNNER_LEVEL, "codex", tree.start());
    focus = tree.focusAt("model", "gpt-5.6", focus);
    // Not all efforts are disabled, so the model row remains enabled.
    expect(tree.rows("model", focus).find((row) => row.value === "gpt-5.6")?.disabled).toBe(false);
    const efforts = tree.rows("effort", focus);
    expect(efforts.find((row) => row.value === "high")?.disabled).toBe(true);
    expect(efforts.find((row) => row.value === "low")?.disabled).toBe(false);
  });

  test("modelChoiceLabels formats follow-default, endpoint, and agent with account and effort", () => {
    expect(modelChoiceLabels(makeSource().source)).toMatchObject({ value: "跟随默认模型（gpt-5）", mark: null, aside: null });
    expect(modelChoiceLabels(makeSource({ chosen: { provider_id: "p2", model: "grok-4.6" } }).source)).toMatchObject({
      value: "grok-4.6",
      aside: "Beta",
    });
    const agentLabels = modelChoiceLabels(
      makeSource({
        withEffort: true,
        chosen: { runner: "codex", model: "gpt-5.6", config_dir: "/Users/me/.codex-b", effort: "high" },
      }).source,
    );
    expect(agentLabels.value).toBe("GPT-5.6");
    expect(agentLabels.level).toBe(t.sidebar.thinkingLevels.high);
    expect(agentLabels.aside).toContain("/Users/me/.codex-b");
  });

test("singleModelTree picks a model in one column", () => {
    const picks: string[] = [];
    const tree = singleModelTree({ heading: "模型", models: ["a", "b"], current: "a", onPick: (m) => picks.push(m) });
    expect(tree.levels(tree.start()).map((level) => level.key)).toEqual(["model"]);
    expect(tree.checked("model", tree.start())).toBe("a");
    tree.commit("model", tree.focusAt("model", "b", tree.start()));
    expect(picks).toEqual(["b"]);
  });

  test("singleAgentModelTree cascades account -> model when multiple accounts exist", () => {
    const picks: Array<{ model: string; configDir: string }> = [];
    const { tree, labels } = singleAgentModelTree({
      t,
      runner: "claude_code",
      customId: null,
      claude: readyClaude,
      agents: null,
      client: null,
      model: "sonnet",
      configDir: "",
      onPick: (next) => picks.push(next),
    });
    expect(tree.levels(tree.start()).map((level) => level.key)).toEqual(["account", "model"]);
    expect(labels().aside).toBe("me@example.com");
    expect(tree.checked("account", tree.start())).toBe("");
    expect(tree.checked("model", tree.start())).toBe("sonnet");
    let focus = tree.focusAt("account", "/Users/me/.claude-b", tree.start());
    expect(tree.rows("model", focus).some((row) => row.value === tree.checked("model", focus))).toBe(false);
    focus = tree.focusAt("model", "opus", focus);
    tree.commit("model", focus);
    expect(picks).toEqual([{ model: "opus", configDir: "/Users/me/.claude-b" }]);
  });
