/**
 * Bridges `ProfileBasics`'s form draft (`ProfileFields`) with the cascading multi-level model picker
 * (`botTuneTree`): reads the draft as the Bot shape the tree walks, and maps a committed pick's
 * `PatchBotRequest` back into a partial draft update.
 */
import { isThinkingLevel, type PatchBotRequest } from "@real-bot/protocol";
import type { CreateBotDraft } from "../../m/panels/create-form";
import type { ProfileFields } from "../../m/panels/roster-edit";
import { parseRunnerValue, runnerValueOf } from "../../m/runner-choice";
import { modelSelectValue, parseModelSelectValue } from "../../m/settings/provider-form";
import type { BotTuneBot } from "../chat/bot-tune-tree";

type DraftTuneFields = Pick<CreateBotDraft, "model" | "thinkingLevel" | "runner" | "agentModel" | "agentEffort" | "agentConfigDir">;

export function draftToTuneBot(draft: DraftTuneFields): BotTuneBot {
  const { runner, customId } = parseRunnerValue(draft.runner);
  const parsed = parseModelSelectValue(draft.model);
  return {
    runner,
    agent_custom_id: customId,
    model: parsed.model || null,
    provider_id: parsed.provider_id,
    thinking_level: draft.thinkingLevel && isThinkingLevel(draft.thinkingLevel) ? draft.thinkingLevel : null,
    agent_model: draft.agentModel || null,
    agent_effort: draft.agentEffort || null,
    agent_config_dir: draft.agentConfigDir === undefined ? undefined : draft.agentConfigDir || null,
  };
}

export function applyTunePatchToDraft(patch: PatchBotRequest): Partial<ProfileFields> {
  const change: Partial<ProfileFields> = {};
  if (patch.runner !== undefined) {
    change.runner = runnerValueOf(patch.runner, patch.agent_custom_id ?? null);
  }
  if (patch.model !== undefined) {
    change.model = patch.model ? (patch.provider_id ? modelSelectValue(patch.provider_id, patch.model) : patch.model) : "";
  }
  if (patch.thinking_level !== undefined) {
    change.thinkingLevel = patch.thinking_level ?? "";
  }
  if (patch.agent_model !== undefined) {
    change.agentModel = patch.agent_model ?? "";
  }
  if (patch.agent_effort !== undefined) {
    change.agentEffort = patch.agent_effort ?? "";
  }
  if (patch.agent_config_dir !== undefined) {
    change.agentConfigDir = patch.agent_config_dir ?? "";
  }
  return change;
}
