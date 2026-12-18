/** Agent cascading picker (`agent-tune-tree.ts`): account -> model -> effort checked state and commit. */
import { expect, test } from "nsh/test";
import type { ClaudeCodeModel, PatchProjectSessionRequest } from "@real-bot/protocol";
import { copyFor } from "../../m/copy";
import type { TuneFocus, TuneTree } from "../../m/chat/tune-picker";
import { agentTuneTree, type AgentTuneSource } from "./agent-tune-tree";

const t = copyFor("zh");

const models: ClaudeCodeModel[] = [
  { value: "default", display_name: "默认模型", description: "", resolved_model: null, efforts: ["low", "high"] },
  { value: "gpt-5.6", display_name: "GPT-5.6", description: "", resolved_model: null, efforts: ["low", "high"] },
  { value: "gpt-5.6-mini", display_name: "GPT-5.6 mini", description: "", resolved_model: null, efforts: [] },
];

const accounts = [
  { value: "", label: "personal@a.com" },
  { value: "/Users/me/.codex-work", label: "work@b.com" },
];

function walk(tree: TuneTree, steps: [string, string][]): TuneFocus {
  return steps.reduce((focus, [level, value]) => tree.focusAt(level, value, focus), tree.start());
}

test("same model and effort under a different account are not checked before committing", () => {
  const picks: PatchProjectSessionRequest[] = [];
  const source: AgentTuneSource = {
    t,
    agentName: "Codex",
    tune: { account: "", model: "gpt-5.6", effort: "high" },
    models,
    accounts,
    accountLocked: false,
    client: null,
    onPick: (change) => picks.push(change),
  };
  const tree = agentTuneTree(source);

  // On the active account: account, model, and effort are all checked.
  const start = tree.start();
  expect(tree.checked("account", start)).toBe("");
  expect(tree.checked("model", start)).toBe("gpt-5.6");
  expect(tree.checked("effort", start)).toBe("high");

  // Focusing a different account: account still marks the active one, while neither the same model nor its effort is checked.
  const otherAccount = walk(tree, [["account", "/Users/me/.codex-work"]]);
  expect(tree.checked("account", otherAccount)).toBe("");
  expect(tree.rows("model", otherAccount).some((row) => row.value === tree.checked("model", otherAccount))).toBe(false);
  const sameModelOtherAccount = tree.focusAt("model", "gpt-5.6", otherAccount);
  expect(tree.rows("effort", sameModelOtherAccount).some((row) => row.value === tree.checked("effort", sameModelOtherAccount))).toBe(false);

  // Focusing back to the active account restores the checked model and effort, while another model's effort is unchecked.
  const back = tree.focusAt("account", "", sameModelOtherAccount);
  expect(tree.checked("model", back)).toBe("gpt-5.6");
  expect(tree.checked("effort", back)).toBe("high");
  const otherModel = tree.focusAt("model", "", back);
  expect(tree.rows("effort", otherModel).some((row) => row.value === tree.checked("effort", otherModel))).toBe(false);

  // Committing the same model & effort under the new account still sends config_dir.
  tree.commit("effort", tree.focusAt("effort", "high", sameModelOtherAccount));
  expect(picks).toEqual([{ config_dir: "/Users/me/.codex-work" }]);
});

test("default model and default effort (empty string) under a different account are not checked either", () => {
  const tree = agentTuneTree({
    t,
    agentName: "Codex",
    tune: { account: "", model: "", effort: "" },
    models,
    accounts,
    accountLocked: false,
    client: null,
    onPick: () => {},
  });
  const start = tree.start();
  expect(tree.checked("account", start)).toBe("");
  expect(tree.checked("model", start)).toBe("");
  expect(tree.checked("effort", start)).toBe("");

  const otherAccount = walk(tree, [["account", "/Users/me/.codex-work"]]);
  expect(tree.rows("model", otherAccount).some((row) => row.value === tree.checked("model", otherAccount))).toBe(false);
  expect(tree.rows("effort", otherAccount).some((row) => row.value === tree.checked("effort", otherAccount))).toBe(false);
});

test("single-account agent checks active model and effort, and unchecks effort on a different model", () => {
  const tree = agentTuneTree({
    t,
    agentName: "Codex",
    tune: { account: "", model: "gpt-5.6", effort: "high" },
    models,
    accounts: null,
    accountLocked: false,
    client: null,
    onPick: () => {},
  });
  const start = tree.start();
  expect(tree.checked("model", start)).toBe("gpt-5.6");
  expect(tree.checked("effort", start)).toBe("high");
  const otherModel = tree.focusAt("model", "", start);
  expect(tree.rows("effort", otherModel).some((row) => row.value === tree.checked("effort", otherModel))).toBe(false);
});
