/**
 * Cascading `TuneTree` builders shared by every model picker outside a Bot/project composer:
 * built-in calls (`SideModelCard`), the model ladder (`ModelLadderCard`), ticket overrides
 * (`TicketDetail`), onboarding (`ModelsStep`), and per-endpoint default models (`ProvidersTab`).
 *
 * Every one of them opens in the same cascading `TunePicker` as Bot settings (`bot-tune-tree.ts`):
 * runner → endpoint or account → model → effort (where the setting takes an effort), with no
 * separate account, effort, or provider dropdown beside it.
 */
import {
  AGENT_KINDS,
  isBotRunner,
  isClaudeEffort,
  type AgentStatus,
  type AgentsStatusResponse,
  type BotRunner,
  type ClaudeCodeStatus,
  type Provider,
} from "@real-bot/protocol";
import { thinkingLevelLabel, type Copy } from "../../m/copy";
import { claudeModelOptions, claudeModelsOf, effortChoices, loadClaudeModels, type Choice } from "../../m/claude-models.svelte";
import type { MessengerApi } from "../../m/messenger-api";
import { accountChoices } from "../../m/chat/project-agent-options.svelte";
import type { TuneFocus, TuneLevel, TuneRow, TuneTree } from "../../m/chat/tune-picker";
import { endpointSource, runnerSource, type ModelSource } from "../../m/model-source";
import { agentAccountOptions, agentLabelOf, agentModelsOf, agentReady, agentStatusOf, parseRunnerValue, runnerValueOf } from "../../m/runner-choice";
import { claudeReady } from "../../m/settings/claude-agent";

type Endpoint = Pick<Provider, "id" | "name" | "models" | "base_url" | "api_format">;

export type ModelChoiceEndpoint = { provider_id: string; model: string };
export type ModelChoiceAgent = {
  runner: BotRunner;
  model: string;
  config_dir: string | null;
  effort?: string | null;
  custom_id?: string | null;
};
export type ModelChoice = ModelChoiceEndpoint | ModelChoiceAgent;

export function isAgentChoice(choice: ModelChoice | null | undefined): choice is ModelChoiceAgent {
  return Boolean(choice) && "runner" in choice! && isBotRunner((choice as { runner?: unknown }).runner);
}

export const MODEL_RUNNER_LEVEL = "runner";
export const APP_RUNNER = "app";
const NONE = "__none__";

export type ModelChoiceSource = {
  readonly t: Copy;
  readonly chosen: ModelChoice | null;
  readonly providers: readonly Endpoint[];
  readonly offerClaude: boolean;
  readonly offerAgents: boolean;
  readonly claude: ClaudeCodeStatus | null;
  readonly agents: AgentsStatusResponse | null;
  readonly client: Pick<MessengerApi, "claudeCodeModels"> | null;
  /** Top-level "follow default" / "follow Bot" leaf row; omit when a concrete model is required. */
  readonly follow?: { label: string; detail?: string } | null;
  /** Whether agent models cascade to an effort column (ladder rungs and ticket overrides). */
  readonly withEffort?: boolean;
  /** Order Claude models fastest-first (`haiku` first), for built-in calls that hold up a line. */
  readonly claudeFastFirst?: boolean;
  /** Disable choices that cannot be picked (e.g. a duplicate rung already on the model ladder). */
  readonly isDisabled?: (choice: ModelChoice) => boolean;
  onPick(next: ModelChoice | null): void;
};

export type TuneTriggerLabels = {
  mark: ModelSource | null;
  value: string;
  level: string | null;
  aside: string | null;
  title: string;
};

type AgentEntry = {
  value: string;
  runner: BotRunner;
  customId: string | null;
  label: string;
  status: AgentStatus | null;
};

function sameAgentTarget(choice: ModelChoiceAgent, runner: BotRunner, customId: string | null): boolean {
  return choice.runner === runner && (choice.custom_id ?? null) === customId;
}

function claudeModelsFor(
  acct: string,
  chosen: ModelChoiceAgent | null,
  fastFirst: boolean,
): Choice[] {
  const listed = claudeModelOptions(claudeModelsOf(acct || null));
  const ordered = fastFirst
    ? [...listed.filter((model) => model.value === "haiku"), ...listed.filter((model) => model.value !== "haiku")]
    : [...listed];
  if (chosen && chosen.runner === "claude_code" && !ordered.some((model) => model.value === chosen.model)) {
    ordered.push({ value: chosen.model, label: chosen.model });
  }
  return ordered;
}

function otherAgentModelsFor(
  status: AgentStatus | null,
  chosen: ModelChoiceAgent | null,
  runner: BotRunner,
  customId: string | null,
): Array<{ id: string; name: string; efforts: readonly string[] }> {
  const listed = agentModelsOf(status).map((model) => ({
    id: model.id,
    name: model.name?.trim() || model.id,
    efforts: model.efforts ?? [],
  }));
  if (chosen && sameAgentTarget(chosen, runner, customId) && !listed.some((model) => model.id === chosen.model)) {
    listed.push({ id: chosen.model, name: chosen.model, efforts: [] });
  }
  return listed;
}

function accountsForAgent(
  runner: BotRunner,
  customId: string | null,
  claude: ClaudeCodeStatus | null,
  agents: AgentsStatusResponse | null,
  current: string,
  t: Copy,
): Choice[] | null {
  if (!AGENT_KINDS[runner].configDirVar) return null;
  const choices =
    runner === "claude_code"
      ? accountChoices(claude, current, t.project.defaultAccount)
      : agentAccountOptions(agentStatusOf(agents, runner, customId), current, t);
  return choices.length > 1 ? choices : null;
}

function effortsForAgentModel(
  runner: BotRunner,
  customId: string | null,
  acct: string,
  modelId: string,
  agents: AgentsStatusResponse | null,
  chosen: ModelChoiceAgent | null,
): string[] {
  let levels: string[];
  if (runner === "claude_code") {
    levels = [...effortChoices(claudeModelsOf(acct || null), modelId)];
  } else {
    const status = agentStatusOf(agents, runner, customId);
    const listed = agentModelsOf(status).find((model) => model.id === modelId);
    const takes = AGENT_KINDS[runner].efforts.filter(isClaudeEffort);
    const own = listed?.efforts ?? [];
    levels = own.length > 0 ? own.filter((level) => takes.some((taken) => taken === level)) : [...takes];
  }
  if (
    chosen &&
    sameAgentTarget(chosen, runner, customId) &&
    (chosen.config_dir ?? "") === acct &&
    chosen.model === modelId &&
    chosen.effort &&
    !levels.includes(chosen.effort)
  ) {
    levels.push(chosen.effort);
  }
  return levels;
}

function offeredAgents(source: ModelChoiceSource): AgentEntry[] {
  const entries: AgentEntry[] = [];
  const chosenAgent = isAgentChoice(source.chosen) ? source.chosen : null;
  if (source.offerClaude && (claudeReady(source.claude) || chosenAgent?.runner === "claude_code")) {
    entries.push({
      value: "claude_code",
      runner: "claude_code",
      customId: null,
      label: source.t.claudeAgent.title,
      status: null,
    });
  }
  if (source.offerAgents) {
    for (const status of source.agents?.items ?? []) {
      if (status.runner === "claude_code") continue;
      const customId = status.custom_id ?? null;
      const isChosen = chosenAgent !== null && sameAgentTarget(chosenAgent, status.runner, customId);
      if (!isChosen && (!agentReady(status) || agentModelsOf(status).length === 0)) continue;
      entries.push({
        value: runnerValueOf(status.runner, customId),
        runner: status.runner,
        customId,
        label: agentLabelOf(status.runner, customId, source.agents),
        status,
      });
    }
  }
  if (chosenAgent && chosenAgent.runner !== "claude_code") {
    const customId = chosenAgent.custom_id ?? null;
    const value = runnerValueOf(chosenAgent.runner, customId);
    if (!entries.some((entry) => entry.value === value)) {
      entries.push({
        value,
        runner: chosenAgent.runner,
        customId,
        label: agentLabelOf(chosenAgent.runner, customId, source.agents),
        status: agentStatusOf(source.agents, chosenAgent.runner, customId),
      });
    }
  }
  return entries;
}

function offeredEndpoints(source: ModelChoiceSource): Endpoint[] {
  const list = source.providers.filter((provider) => provider.models.length > 0);
  if (source.chosen && !isAgentChoice(source.chosen)) {
    const id = source.chosen.provider_id;
    if (!list.some((provider) => provider.id === id)) {
      const found = source.providers.find((provider) => provider.id === id);
      list.push(found ?? { id, name: id, models: [], base_url: null, api_format: "openai" });
    }
  }
  return list;
}

/** Whether `modelChoiceTree` has at least one selectable model or follow option. */
export function hasModelChoices(source: ModelChoiceSource): boolean {
  return Boolean(source.follow) || offeredEndpoints(source).length > 0 || offeredAgents(source).length > 0;
}

export function modelChoiceTree(source: ModelChoiceSource): TuneTree {
  const chosenAgent = () => (isAgentChoice(source.chosen) ? source.chosen : null);
  const chosenEndpoint = () => (source.chosen && !isAgentChoice(source.chosen) ? source.chosen : null);
  const agents = () => offeredAgents(source);
  const endpoints = () => offeredEndpoints(source);
  const hasRunnerLevel = () => agents().length > 0;

  const runnerLevel = (): TuneLevel => ({ key: MODEL_RUNNER_LEVEL, heading: source.t.sidebar.botRunner, width: 200, details: true });
  const endpointLevel = (): TuneLevel => ({ key: "endpoint", heading: source.t.composer.tuneEndpoint, width: 240, details: Boolean(source.follow && !hasRunnerLevel()) });
  const accountLevel = (runner: BotRunner, label: string): TuneLevel => ({
    key: "account",
    heading: runner === "claude_code" ? source.t.project.accountLabel : source.t.project.accountLabelOf(label),
    width: 264,
  });
  const modelLevel = (leaf: boolean): TuneLevel => ({ key: "model", heading: source.t.project.modelLabel, width: 290, details: true, leaf });
  const effortLevel = (): TuneLevel => ({ key: "effort", heading: source.t.project.effortLabel, width: 140, leaf: true });

  const agentEntry = (value: string): AgentEntry | undefined => agents().find((entry) => entry.value === value);

  const accountsOf = (entry: AgentEntry): Choice[] | null => {
    const own = chosenAgent();
    const current = own && sameAgentTarget(own, entry.runner, entry.customId) ? (own.config_dir ?? "") : "";
    return accountsForAgent(entry.runner, entry.customId, source.claude, source.agents, current, source.t);
  };

  const effortsOf = (entry: AgentEntry, acct: string, modelId: string): string[] => {
    if (!source.withEffort || !modelId) return [];
    return effortsForAgentModel(entry.runner, entry.customId, acct, modelId, source.agents, chosenAgent());
  };

  const agentChoice = (entry: AgentEntry, acct: string, modelId: string, effort: string | null): ModelChoiceAgent => ({
    runner: entry.runner,
    model: modelId,
    config_dir: acct || null,
    ...(source.withEffort ? { effort: effort || null } : {}),
    ...(entry.customId ? { custom_id: entry.customId } : {}),
  });

  const modelEffortsAllDisabled = (entry: AgentEntry, acct: string, modelId: string, efforts: string[]): boolean => {
    if (!source.isDisabled) return false;
    return ["", ...efforts].every((effort) => source.isDisabled!(agentChoice(entry, acct, modelId, effort || null)));
  };

  const runnerOf = (focus: TuneFocus): string => {
    if (!hasRunnerLevel()) return APP_RUNNER;
    return focus[MODEL_RUNNER_LEVEL] ?? "";
  };

  function runnerRows(): TuneRow[] {
    const rows: TuneRow[] = [];
    if (source.follow) {
      rows.push({ value: "", label: source.follow.label, detail: source.follow.detail });
    }
    if (endpoints().length > 0) {
      rows.push({
        value: APP_RUNNER,
        label: source.t.composer.tuneRunnerApp,
        detail: source.t.composer.tuneRunnerAppHint,
        mark: { kind: "custom", name: source.t.composer.tuneRunnerApp },
      });
    }
    for (const entry of agents()) {
      rows.push({
        value: entry.value,
        label: entry.label,
        detail: source.t.composer.tuneRunnerAgent,
        mark: runnerSource(entry.runner, entry.label, source.t),
      });
    }
    return rows;
  }

  function endpointRows(): TuneRow[] {
    const rows: TuneRow[] = [];
    if (!hasRunnerLevel() && source.follow) {
      rows.push({ value: "", label: source.follow.label, detail: source.follow.detail });
    }
    for (const provider of endpoints()) {
      rows.push({
        value: provider.id,
        label: provider.name,
        mark: endpointSource(provider, source.t),
      });
    }
    return rows;
  }

  function endpointModelRows(endpointId: string): TuneRow[] {
    const provider = endpoints().find((entry) => entry.id === endpointId);
    const listed = provider?.models ?? [];
    const own = chosenEndpoint();
    const rows: TuneRow[] = listed.map((model) => ({
      value: model,
      label: model,
      disabled: source.isDisabled?.({ provider_id: endpointId, model }) ?? false,
    }));
    if (own && own.provider_id === endpointId && !listed.includes(own.model)) {
      rows.push({
        value: own.model,
        label: own.model,
        detail: source.t.sidebar.botModelUnlisted,
        disabled: source.isDisabled?.({ provider_id: endpointId, model: own.model }) ?? false,
      });
    }
    return rows;
  }

  function agentModelRows(entry: AgentEntry, acct: string): TuneRow[] {
    const own = chosenAgent();
    if (entry.runner === "claude_code") {
      return claudeModelsFor(acct, own, source.claudeFastFirst === true).map((model) => {
        const efforts = effortsOf(entry, acct, model.value);
        const disabled =
          efforts.length > 0
            ? modelEffortsAllDisabled(entry, acct, model.value, efforts)
            : (source.isDisabled?.(agentChoice(entry, acct, model.value, null)) ?? false);
        return {
          value: model.value,
          label: model.label,
          detail: model.label !== model.value ? model.value : undefined,
          disabled,
        };
      });
    }
    return otherAgentModelsFor(entry.status, own, entry.runner, entry.customId).map((model) => {
      const efforts = effortsOf(entry, acct, model.id);
      const disabled =
        efforts.length > 0
          ? modelEffortsAllDisabled(entry, acct, model.id, efforts)
          : (source.isDisabled?.(agentChoice(entry, acct, model.id, null)) ?? false);
      return {
        value: model.id,
        label: model.name,
        detail: model.name !== model.id ? model.id : undefined,
        disabled,
      };
    });
  }

  function effortRowsFor(entry: AgentEntry, acct: string, modelId: string): TuneRow[] {
    const levels = effortsOf(entry, acct, modelId);
    return [
      {
        value: "",
        label: source.t.project.effortDefault,
        disabled: source.isDisabled?.(agentChoice(entry, acct, modelId, null)) ?? false,
      },
      ...levels.map((level) => ({
        value: level,
        label: thinkingLevelLabel(source.t.sidebar.thinkingLevels, level),
        disabled: source.isDisabled?.(agentChoice(entry, acct, modelId, level)) ?? false,
      })),
    ];
  }

  function levelsUnder(runnerValue: string, focus: TuneFocus): TuneLevel[] {
    if (!runnerValue) return [];
    if (runnerValue === APP_RUNNER) {
      return [endpointLevel(), ...(focus.endpoint ? [modelLevel(true)] : [])];
    }
    const entry = agentEntry(runnerValue);
    if (!entry) return [];
    const accounts = accountsOf(entry);
    const acct = focus.account ?? "";
    const hasEffort = Boolean(focus.model && effortsOf(entry, acct, focus.model).length > 0);
    return [
      ...(accounts ? [accountLevel(entry.runner, entry.label)] : []),
      modelLevel(!source.withEffort),
      ...(hasEffort ? [effortLevel()] : []),
    ];
  }

  function roomUnder(runnerValue: string): TuneLevel[] {
    if (!runnerValue) return [];
    if (runnerValue === APP_RUNNER) {
      return endpoints().length > 0 ? [endpointLevel(), modelLevel(true)] : [endpointLevel()];
    }
    const entry = agentEntry(runnerValue);
    if (!entry) return [];
    const accounts = accountsOf(entry);
    const mayTakeEffort =
      source.withEffort === true &&
      (entry.runner === "claude_code" || AGENT_KINDS[entry.runner].efforts.length > 0);
    return [
      ...(accounts ? [accountLevel(entry.runner, entry.label)] : []),
      modelLevel(!mayTakeEffort),
      ...(mayTakeEffort ? [effortLevel()] : []),
    ];
  }

  return {
    start: (): TuneFocus => {
      const own = source.chosen;
      if (!own) {
        if (source.follow) return hasRunnerLevel() ? { [MODEL_RUNNER_LEVEL]: "" } : { endpoint: "" };
        if (hasRunnerLevel()) {
          const first = endpoints().length > 0 ? APP_RUNNER : (agents()[0]?.value ?? "");
          return first === APP_RUNNER
            ? { [MODEL_RUNNER_LEVEL]: APP_RUNNER, endpoint: endpoints()[0]?.id ?? "", model: "" }
            : { [MODEL_RUNNER_LEVEL]: first, account: "", model: "", effort: "" };
        }
        return { endpoint: endpoints()[0]?.id ?? "", model: "" };
      }
      if (isAgentChoice(own)) {
        return {
          [MODEL_RUNNER_LEVEL]: runnerValueOf(own.runner, own.custom_id ?? null),
          account: own.config_dir ?? "",
          model: own.model,
          effort: own.effort ?? "",
        };
      }
      return hasRunnerLevel()
        ? { [MODEL_RUNNER_LEVEL]: APP_RUNNER, endpoint: own.provider_id, model: own.model }
        : { endpoint: own.provider_id, model: own.model };
    },

    levels: (focus) => {
      if (!hasRunnerLevel()) {
        return [endpointLevel(), ...(focus.endpoint ? [modelLevel(true)] : [])];
      }
      return [runnerLevel(), ...levelsUnder(runnerOf(focus), focus)];
    },

    room: () => {
      if (!hasRunnerLevel()) return roomUnder(APP_RUNNER);
      const width = (levels: TuneLevel[]) => levels.reduce((sum, level) => sum + level.width, 0);
      const candidates = [
        ...(endpoints().length > 0 ? [roomUnder(APP_RUNNER)] : []),
        ...agents().map((entry) => roomUnder(entry.value)),
      ];
      const widest = candidates.reduce((most, path) => (width(path) > width(most) ? path : most), [] as TuneLevel[]);
      return [runnerLevel(), ...widest];
    },

    rows: (level, focus) => {
      if (level === MODEL_RUNNER_LEVEL) return runnerRows();
      if (level === "endpoint") return endpointRows();
      const runnerValue = runnerOf(focus);
      if (runnerValue === APP_RUNNER) return endpointModelRows(focus.endpoint ?? "");
      const entry = agentEntry(runnerValue);
      if (!entry) return [];
      if (level === "account") return accountsOf(entry) ?? [];
      if (level === "model") return agentModelRows(entry, focus.account ?? "");
      return effortRowsFor(entry, focus.account ?? "", focus.model ?? "");
    },

    checked: (level, focus) => {
      const own = source.chosen;
      if (!own) {
        if (!source.follow) return NONE;
        if (hasRunnerLevel()) return level === MODEL_RUNNER_LEVEL ? "" : NONE;
        return level === "endpoint" ? "" : NONE;
      }
      if (isAgentChoice(own)) {
        const ownRunner = runnerValueOf(own.runner, own.custom_id ?? null);
        if (level === MODEL_RUNNER_LEVEL) return ownRunner;
        if (runnerOf(focus) !== ownRunner) return NONE;
        if (level === "account") return own.config_dir ?? "";
        if ((focus.account ?? "") !== (own.config_dir ?? "")) return NONE;
        if (level === "model") return own.model;
        if ((focus.model ?? "") !== own.model) return NONE;
        return own.effort ?? "";
      }
      if (level === MODEL_RUNNER_LEVEL) return APP_RUNNER;
      if (hasRunnerLevel() && runnerOf(focus) !== APP_RUNNER) return NONE;
      if (level === "endpoint") return own.provider_id;
      if ((focus.endpoint ?? "") !== own.provider_id) return NONE;
      return own.model;
    },

    opensMore: (level, value, focus) => {
      if (level === MODEL_RUNNER_LEVEL) return value !== "";
      if (level === "endpoint") return value !== "";
      if (level === "account") return true;
      if (level === "model") {
        const runnerValue = runnerOf(focus);
        if (runnerValue === APP_RUNNER) return false;
        const entry = agentEntry(runnerValue);
        if (!entry) return false;
        return effortsOf(entry, focus.account ?? "", value).length > 0;
      }
      return false;
    },

    focusAt: (level, value, focus) => {
      if (level === MODEL_RUNNER_LEVEL) {
        if (value === focus[MODEL_RUNNER_LEVEL]) return focus;
        if (value === "") return { [MODEL_RUNNER_LEVEL]: "" };
        if (value === APP_RUNNER) {
          const own = chosenEndpoint();
          return { [MODEL_RUNNER_LEVEL]: APP_RUNNER, endpoint: own?.provider_id ?? endpoints()[0]?.id ?? "", model: own?.model ?? "" };
        }
        const entry = agentEntry(value);
        const own = chosenAgent();
        const same = entry && own && sameAgentTarget(own, entry.runner, entry.customId);
        const acct = same ? (own.config_dir ?? "") : "";
        if (entry?.runner === "claude_code") loadClaudeModels(source.client, acct || null);
        return {
          [MODEL_RUNNER_LEVEL]: value,
          account: acct,
          model: same ? own.model : "",
          effort: same ? (own.effort ?? "") : "",
        };
      }
      if (level === "endpoint") {
        if (value === focus.endpoint) return focus;
        const own = chosenEndpoint();
        const model = own && own.provider_id === value ? own.model : "";
        return { ...focus, endpoint: value, model };
      }
      if (level === "account") {
        if (value === focus.account) return focus;
        const entry = agentEntry(runnerOf(focus));
        if (entry?.runner === "claude_code") loadClaudeModels(source.client, value || null);
        const own = chosenAgent();
        const same = entry && own && sameAgentTarget(own, entry.runner, entry.customId) && (own.config_dir ?? "") === value;
        return { ...focus, account: value, model: same ? own.model : "", effort: same ? (own.effort ?? "") : "" };
      }
      if (level === "model") {
        if (value === focus.model) return focus;
        const entry = agentEntry(runnerOf(focus));
        const own = chosenAgent();
        const same =
          entry &&
          own &&
          sameAgentTarget(own, entry.runner, entry.customId) &&
          (own.config_dir ?? "") === (focus.account ?? "") &&
          own.model === value;
        return { ...focus, model: value, effort: same ? (own.effort ?? "") : "" };
      }
      return value === focus.effort ? focus : { ...focus, effort: value };
    },

    commit: (level, focus) => {
      if (level === MODEL_RUNNER_LEVEL) {
        if (focus[MODEL_RUNNER_LEVEL] === "" && source.follow) source.onPick(null);
        return;
      }
      if (level === "endpoint") {
        if (focus.endpoint === "" && source.follow) source.onPick(null);
        return;
      }
      if (level === "account") return;
      const runnerValue = runnerOf(focus);
      if (runnerValue === APP_RUNNER) {
        if (!focus.endpoint || !focus.model) return;
        source.onPick({ provider_id: focus.endpoint, model: focus.model });
        return;
      }
      const entry = agentEntry(runnerValue);
      if (!entry || !focus.model) return;
      const effort = level === "effort" ? (focus.effort || null) : null;
      source.onPick(agentChoice(entry, focus.account ?? "", focus.model, effort));
    },
  };
}

/** What the closed `TunePicker` trigger shows for a `ModelChoiceSource`. */
export function modelChoiceLabels(source: ModelChoiceSource): TuneTriggerLabels {
  const own = source.chosen;
  if (!own) {
    if (source.follow) {
      return {
        mark: null,
        value: source.follow.label,
        level: null,
        aside: null,
        title: source.follow.detail ? `${source.follow.label} · ${source.follow.detail}` : source.follow.label,
      };
    }
    return { mark: null, value: "", level: null, aside: null, title: "" };
  }
  if (!isAgentChoice(own)) {
    const endpoint = source.providers.find((provider) => provider.id === own.provider_id) ?? null;
    const many = source.providers.filter((provider) => provider.models.length > 0).length > 1 || offeredAgents(source).length > 0;
    const aside = many ? (endpoint?.name ?? own.provider_id) : null;
    return {
      mark: endpoint ? endpointSource(endpoint, source.t) : null,
      value: own.model,
      level: null,
      aside,
      title: [endpoint?.name ?? own.provider_id, own.model].filter(Boolean).join("\n"),
    };
  }
  const customId = own.custom_id ?? null;
  const name = own.runner === "claude_code" ? source.t.claudeAgent.title : agentLabelOf(own.runner, customId, source.agents);
  const acct = own.config_dir ?? "";
  const modelLabel =
    own.runner === "claude_code"
      ? (claudeModelOptions(claudeModelsOf(acct || null)).find((row) => row.value === own.model)?.label ?? own.model)
      : (agentModelsOf(agentStatusOf(source.agents, own.runner, customId)).find((row) => row.id === own.model)?.name?.trim() || own.model);
  const level =
    source.withEffort && own.effort
      ? thinkingLevelLabel(source.t.sidebar.thinkingLevels, own.effort)
      : null;
  const accounts = accountsForAgent(own.runner, customId, source.claude, source.agents, acct, source.t);
  const accountLabel = accounts?.find((row) => row.value === acct)?.label ?? null;
  const aside = accountLabel ?? name;
  return {
    mark: runnerSource(own.runner, name, source.t),
    value: modelLabel,
    level,
    aside,
    title: [name, accountLabel, modelLabel, level].filter(Boolean).join("\n"),
  };
}

/**
 * A one-level `TuneTree` for choosing a model from a single endpoint (e.g. a provider card's
 * default model on Settings › Models, or Onboarding Step 3 on an endpoint).
 */
export function singleModelTree(source: {
  readonly heading: string;
  readonly models: readonly string[];
  readonly current: string;
  onPick(model: string): void;
}): TuneTree {
  const rows = (): TuneRow[] => {
    const list = source.models.map((model): TuneRow => ({ value: model, label: model }));
    if (source.current && !source.models.includes(source.current)) {
      list.push({ value: source.current, label: source.current });
    }
    return list;
  };
  const level = (): TuneLevel => ({ key: "model", heading: source.heading, width: 280, leaf: true });
  return {
    start: () => ({ model: source.current }),
    levels: () => [level()],
    room: () => [level()],
    rows: () => rows(),
    checked: () => source.current || NONE,
    opensMore: () => false,
    focusAt: (_level, value, focus) => (value === focus.model ? focus : { model: value }),
    commit: (_level, focus) => {
      if (focus.model) source.onPick(focus.model);
    },
  };
}

/**
 * A cascading `TuneTree` for a single pre-selected local agent (Onboarding Step 3):
 * optional account column when the agent has multiple accounts, then the agent's concrete models.
 */
export function singleAgentModelTree(source: {
  readonly t: Copy;
  readonly runner: BotRunner;
  readonly customId: string | null;
  readonly claude: ClaudeCodeStatus | null;
  readonly agents: AgentsStatusResponse | null;
  readonly client: Pick<MessengerApi, "claudeCodeModels"> | null;
  readonly model: string;
  readonly configDir: string;
  onPick(next: { model: string; configDir: string }): void;
}): { tree: TuneTree; labels: () => TuneTriggerLabels } {
  const entry = (): AgentEntry => ({
    value: runnerValueOf(source.runner, source.customId),
    runner: source.runner,
    customId: source.customId,
    label: source.runner === "claude_code" ? source.t.claudeAgent.title : agentLabelOf(source.runner, source.customId, source.agents),
    status: source.runner === "claude_code" ? null : agentStatusOf(source.agents, source.runner, source.customId),
  });
  const accounts = () => accountsForAgent(source.runner, source.customId, source.claude, source.agents, source.configDir, source.t);
  const accountLevel = (): TuneLevel => ({
    key: "account",
    heading: source.runner === "claude_code" ? source.t.project.accountLabel : source.t.project.accountLabelOf(entry().label),
    width: 264,
  });
  const modelLevel = (): TuneLevel => ({ key: "model", heading: source.t.project.modelLabel, width: 290, details: true, leaf: true });

  const modelRowsFor = (acct: string): TuneRow[] => {
    const current: ModelChoiceAgent | null = source.model
      ? { runner: source.runner, model: source.model, config_dir: source.configDir || null, ...(source.customId ? { custom_id: source.customId } : {}) }
      : null;
    if (source.runner === "claude_code") {
      return claudeModelsFor(acct, current, false).map((model) => ({
        value: model.value,
        label: model.label,
        detail: model.label !== model.value ? model.value : undefined,
      }));
    }
    return otherAgentModelsFor(entry().status, current, source.runner, source.customId).map((model) => ({
      value: model.id,
      label: model.name,
      detail: model.name !== model.id ? model.id : undefined,
    }));
  };

  const tree: TuneTree = {
    start: () => ({ account: source.configDir, model: source.model }),
    levels: () => (accounts() ? [accountLevel(), modelLevel()] : [modelLevel()]),
    room: () => (accounts() ? [accountLevel(), modelLevel()] : [modelLevel()]),
    rows: (level, focus) => (level === "account" ? (accounts() ?? []) : modelRowsFor(focus.account ?? "")),
    checked: (level, focus) => {
      if (level === "account") return source.configDir;
      if (accounts() && (focus.account ?? "") !== source.configDir) return NONE;
      return source.model || NONE;
    },
    opensMore: (level) => level === "account",
    focusAt: (level, value, focus) => {
      if (level === "account") {
        if (value === focus.account) return focus;
        if (source.runner === "claude_code") loadClaudeModels(source.client, value || null);
        return { account: value, model: value === source.configDir ? source.model : "" };
      }
      return value === focus.model ? focus : { ...focus, model: value };
    },
    commit: (level, focus) => {
      if (level === "account" || !focus.model) return;
      source.onPick({ model: focus.model, configDir: focus.account ?? "" });
    },
  };

  const labels = (): TuneTriggerLabels => {
    const e = entry();
    const acct = source.configDir;
    const accts = accounts();
    const accountLabel = accts?.find((row) => row.value === acct)?.label ?? null;
    const modelLabel = !source.model
      ? ""
      : source.runner === "claude_code"
        ? (claudeModelOptions(claudeModelsOf(acct || null)).find((row) => row.value === source.model)?.label ?? source.model)
        : (agentModelsOf(e.status).find((row) => row.id === source.model)?.name?.trim() || source.model);
    return {
      mark: source.model ? runnerSource(e.runner, e.label, source.t) : null,
      value: modelLabel,
      level: null,
      aside: source.model ? (accountLabel ?? e.label) : null,
      title: [e.label, accountLabel, modelLabel].filter(Boolean).join("\n"),
    };
  };

  return { tree, labels };
}

/** Re-export for callers checking a runner value string. */
export { parseRunnerValue };
