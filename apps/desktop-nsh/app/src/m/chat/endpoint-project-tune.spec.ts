import { describe, expect, test } from "bun:test";
import { projectAgentCaps, type Provider } from "@real-bot/protocol";
import { copyFor } from "../copy.ts";
import { sameMember } from "./consult.ts";
import { effectiveEndpointId, endpointProjectClosedLabel, endpointProjectTuneTree } from "./endpoint-project-tune.ts";

const t = copyFor("zh");

const deepseek: Provider = {
  id: "prov_ds",
  name: "DeepSeek",
  base_url: "https://api.deepseek.com",
  api_format: "openai",
  key_set: true,
  models: ["deepseek-reasoner", "deepseek-chat"],
  model_catalog: [
    { name: "deepseek-reasoner", price: null, thinking_levels: ["none", "low", "high"], strengths: [] },
    { name: "deepseek-chat", price: null, thinking_levels: ["none", "high"], strengths: [] },
  ],
  available_models: [],
  default_model: "deepseek-reasoner",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const customEp: Provider = {
  id: "prov_custom",
  name: "MyProxy",
  base_url: "https://proxy.example.com/v1",
  api_format: "openai",
  key_set: true,
  models: ["gpt-5"],
  model_catalog: [{ name: "gpt-5", price: null, thinking_levels: [], strengths: [] }],
  available_models: [],
  default_model: "gpt-5",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

describe("endpoint project sessions frontend helpers", () => {
  test("projectAgentCaps safely falls back for unknown future agent values", () => {
    expect(projectAgentCaps("future_agent")).toEqual({
      plan: false,
      commands: false,
      accounts: false,
      importable: false,
      branches: false,
      replay: false,
      tasks: false,
      stopsTask: false,
      asksFirst: false,
    });
    expect(projectAgentCaps("endpoint").asksFirst).toBe(true);
    expect(projectAgentCaps("endpoint").replay).toBe(true);
    expect(projectAgentCaps("endpoint").plan).toBe(true);
  });

  test("endpointProjectTuneTree cascades endpoint → model → thinking and commits PATCH", () => {
    const picks: unknown[] = [];
    const tree = endpointProjectTuneTree({
      t,
      current: { providerId: "prov_ds", model: "deepseek-reasoner", effort: "high" },
      providers: [deepseek, customEp],
      defaultProviderId: "prov_ds",
      onPick: (change) => picks.push(change),
    });

    const start = tree.start();
    expect(start).toEqual({ endpoint: "prov_ds", model: "deepseek-reasoner", thinking: "high" });
    expect(tree.checked("endpoint", start)).toBe("prov_ds");
    expect(tree.checked("model", start)).toBe("deepseek-reasoner");
    expect(tree.checked("thinking", start)).toBe("high");
    const otherModel = tree.focusAt("model", "deepseek-chat", start);
    expect(tree.checked("thinking", otherModel)).toBe("");
    const otherEndpoint = tree.focusAt("model", "gpt-5", tree.focusAt("endpoint", "prov_custom", start));
    expect(tree.checked("model", otherEndpoint)).toBe("");
    expect(tree.checked("thinking", otherEndpoint)).toBe("");
    expect(tree.rows("endpoint", start).map((r) => r.value)).toEqual(["prov_ds", "prov_custom"]);
    expect(tree.rows("model", start).map((r) => r.value)).toEqual(["deepseek-reasoner", "deepseek-chat"]);
    expect(tree.rows("thinking", start).map((r) => r.value)).toEqual(["none", "low", "high"]);

    tree.commit("thinking", { endpoint: "prov_ds", model: "deepseek-chat", thinking: "none" });
    expect(picks).toEqual([{ provider_id: "prov_ds", model: "deepseek-chat", effort: "none" }]);

    expect(effectiveEndpointId("", [deepseek, customEp], "prov_custom")).toBe("prov_custom");
    expect(endpointProjectClosedLabel({ providerId: "prov_ds", model: "deepseek-reasoner", effort: "high" }, [deepseek], t)).toEqual({
      primary: `deepseek-reasoner · ${t.sidebar.thinkingLevels.high}`,
      secondary: "DeepSeek",
    });
  });

  test("consult sameMember distinguishes same model across different endpoints", () => {
    expect(
      sameMember(
        { agent: "endpoint", provider_id: "prov_ds", model: "m1", effort: "high" },
        { agent: "endpoint", provider_id: "prov_custom", model: "m1", effort: "high" },
      ),
    ).toBe(false);
    expect(
      sameMember(
        { agent: "endpoint", provider_id: "prov_ds", model: "m1", effort: "high" },
        { agent: "endpoint", provider_id: "prov_ds", model: "m1", effort: "high" },
      ),
    ).toBe(true);
  });
});
