/** Bridges ProfileBasics's ProfileFields draft with botTuneTree: draft -> BotTuneBot and PatchBotRequest -> Partial<ProfileFields>. */
import { expect, test } from "nsh/test";
import type { ProfileFields } from "../../m/panels/roster-edit";
import { applyTunePatchToDraft, draftToTuneBot } from "./profile-tune";

const baseDraft = (over: Partial<ProfileFields> = {}): ProfileFields => ({
  name: "Writer",
  duties: "Write",
  boundaries: "Workspace",
  avatar: "",
  model: "",
  thinkingLevel: "",
  runner: "",
  agentModel: "",
  agentEffort: "",
  agentConfigDir: "",
  permissionMode: "",
  ...over,
});

test("draftToTuneBot reads endpoint pin, runner, custom agent id and optional account dir", () => {
  expect(draftToTuneBot(baseDraft({ model: "p1::grok-4.6", thinkingLevel: "high" }))).toEqual({
    runner: null,
    agent_custom_id: null,
    model: "grok-4.6",
    provider_id: "p1",
    thinking_level: "high",
    agent_model: null,
    agent_effort: null,
    agent_config_dir: null,
  });

  expect(draftToTuneBot(baseDraft({ runner: "custom:acp-1", agentModel: "mine-large", agentEffort: "low", agentConfigDir: undefined }))).toEqual({
    runner: "custom",
    agent_custom_id: "acp-1",
    model: null,
    provider_id: null,
    thinking_level: null,
    agent_model: "mine-large",
    agent_effort: "low",
    agent_config_dir: undefined,
  });

  expect(draftToTuneBot(baseDraft({ runner: "claude_code", agentModel: "opus", agentEffort: "max", agentConfigDir: "/Users/me/.claude-work" }))).toEqual({
    runner: "claude_code",
    agent_custom_id: null,
    model: null,
    provider_id: null,
    thinking_level: null,
    agent_model: "opus",
    agent_effort: "max",
    agent_config_dir: "/Users/me/.claude-work",
  });
});

test("applyTunePatchToDraft maps endpoint picks, agent picks and runner moves back onto ProfileFields", () => {
  expect(applyTunePatchToDraft({ model: "grok-4.6", provider_id: "p1", thinking_level: "high" })).toEqual({
    model: "p1::grok-4.6",
    thinkingLevel: "high",
  });

  expect(applyTunePatchToDraft({ model: null, provider_id: null, thinking_level: null })).toEqual({
    model: "",
    thinkingLevel: "",
  });

  expect(
    applyTunePatchToDraft({
      runner: "claude_code",
      agent_model: "opus",
      agent_effort: "high",
      agent_config_dir: "/Users/me/.claude-b",
    }),
  ).toEqual({
    runner: "claude_code",
    agentModel: "opus",
    agentEffort: "high",
    agentConfigDir: "/Users/me/.claude-b",
  });

  expect(
    applyTunePatchToDraft({
      runner: "custom",
      agent_custom_id: "acp-2",
      agent_model: null,
      agent_effort: null,
    }),
  ).toEqual({
    runner: "custom:acp-2",
    agentModel: "",
    agentEffort: "",
  });

  expect(
    applyTunePatchToDraft({
      runner: null,
      agent_model: null,
      agent_effort: null,
      agent_config_dir: null,
      model: "grok-4.6",
      provider_id: "p2",
      thinking_level: "low",
    }),
  ).toEqual({
    runner: "",
    agentModel: "",
    agentEffort: "",
    agentConfigDir: "",
    model: "p2::grok-4.6",
    thinkingLevel: "low",
  });
});
