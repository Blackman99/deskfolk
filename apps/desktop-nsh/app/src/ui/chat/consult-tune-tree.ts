/**
 * What the composer's "add a consultant" picker lists and does (ADR 0116 addendum): the project
 * agents in the first column, then an account column when that agent has more than one account,
 * then the agent's own models and levels as `agentTuneTree` lists them (the same levels a Bot's
 * picker puts under each local agent). Picking a model that takes no level, or a level, is the pick.
 */
import { isLocalProjectAgent, isThinkingLevel, PROJECT_AGENT_CAPS, PROJECT_AGENTS, type AgentsStatusResponse, type ClaudeCodeStatus, type ConsultMember, type ProjectAgent, type Provider } from "@real-bot/protocol";
import type { Copy } from "../../m/copy";
import type { MessengerApi } from "../../m/messenger-api";
import { loadClaudeModels, type Choice } from "../../m/claude-models.svelte";
import { accountChoices } from "../../m/chat/project-agent-options.svelte";
import { endpointProjectTuneTree } from "../../m/chat/endpoint-project-tune";
import { runnerSource } from "../../m/model-source";
import { agentAccountOptions, agentBlocker, agentStatusOf } from "../../m/runner-choice";
import { agentTuneModels } from "../../m/chat/bot-tune";
import type { TuneFocus, TuneLevel, TuneRow, TuneTree } from "../../m/chat/tune-picker";
import { agentTuneTree } from "./agent-tune-tree";

export type ConsultTuneSource = {
  readonly t: Copy;
  /** Your local agents as the daemon last saw them; null while asking, or from one that cannot say. */
  readonly agents: AgentsStatusResponse | null;
  /** Your Claude Code and its accounts; null while asking. */
  readonly claude: ClaudeCodeStatus | null;
  /** Configured model endpoints for `agent: "endpoint"` consultants. */
  readonly providers?: readonly Provider[];
  readonly defaultProviderId?: string | null;
  readonly client: Pick<MessengerApi, "claudeCodeModels"> | null;
  onPick(member: ConsultMember): void;
};

export const CONSULT_AGENT_LEVEL = "agent";

/** Your accounts on a project agent, when there is a second one to pick (or `current` is set); null otherwise. */
export function consultAccountChoices(
  agent: ProjectAgent,
  agents: AgentsStatusResponse | null,
  claude: ClaudeCodeStatus | null,
  t: Copy,
  current = "",
): Choice[] | null {
  if (!PROJECT_AGENT_CAPS[agent].accounts || !isLocalProjectAgent(agent)) return null;
  const choices = agent === "claude_code"
    ? accountChoices(claude, current, t.project.defaultAccount)
    : agentAccountOptions(agentStatusOf(agents, agent), current, t);
  return choices.length > 1 ? choices : null;
}

/** The account or endpoint name shown under a chosen consultant. */
export function consultAccountLabel(
  member: ConsultMember,
  agents: AgentsStatusResponse | null,
  claude: ClaudeCodeStatus | null,
  t: Copy,
  providers?: readonly Provider[],
): string | null {
  if (member.agent === "endpoint") {
    if (!member.provider_id) return null;
    return providers?.find((p) => p.id === member.provider_id)?.name ?? member.provider_id;
  }
  const current = member.config_dir ?? "";
  const choices = consultAccountChoices(member.agent, agents, claude, t, current);
  if (!choices) return null;
  return choices.find((choice) => choice.value === current)?.label ?? (current || null);
}

/** The first column: the agents a project session runs on; one the daemon found missing or signed out is listed but cannot be picked. */
export function consultAgentRows(t: Copy, agents: AgentsStatusResponse | null, providers?: readonly Provider[]): TuneRow[] {
  return PROJECT_AGENTS.map((agent): TuneRow => {
    const name = t.project.agentNames[agent];
    if (agent === "endpoint") {
      const hasEndpoints = Boolean(providers?.some((p) => p.models.length > 0));
      return {
        value: agent,
        label: name,
        detail: hasEndpoints ? undefined : t.sidebar.botRunnerAgentMissingShort,
        disabled: !hasEndpoints,
        mark: { kind: "custom", name },
      };
    }
    const blocker = agent === "claude_code" ? null : agentBlocker(agentStatusOf(agents, agent));
    return {
      value: agent,
      label: name,
      detail: blocker === "missing" ? t.sidebar.botRunnerAgentMissingShort : blocker === "signed_out" ? t.sidebar.botRunnerAgentSignedOutShort : undefined,
      disabled: blocker !== null,
      mark: runnerSource(agent, name, t),
    };
  });
}

const BLANK = { account: "", endpoint: "", model: "", effort: "", thinking: "" };

export function consultTuneTree(source: ConsultTuneSource): TuneTree {
  const agents = new Map<ProjectAgent, TuneTree>();
  /** The accounts/endpoints, models and levels under one agent. */
  function under(agent: ProjectAgent): TuneTree {
    let tree = agents.get(agent);
    if (!tree) {
      if (agent === "endpoint") {
        tree = endpointProjectTuneTree({
          get t() {
            return source.t;
          },
          current: { providerId: "", model: "", effort: "" },
          get providers() {
            return source.providers ?? [];
          },
          get defaultProviderId() {
            return source.defaultProviderId ?? null;
          },
          onPick: () => {},
        });
      } else {
        tree = agentTuneTree({
          get t() {
            return source.t;
          },
          get agentName() {
            return source.t.project.agentNames[agent];
          },
          tune: BLANK,
          get models() {
            return agent === "claude_code" ? undefined : agentTuneModels(agentStatusOf(source.agents, agent), agent, "", source.t.project.modelDefault);
          },
          get accounts() {
            return consultAccountChoices(agent, source.agents, source.claude, source.t);
          },
          accountLocked: false,
          get client() {
            return source.client;
          },
          onPick: () => {},
        });
      }
      agents.set(agent, tree);
    }
    return tree;
  }
  const first = (): ProjectAgent => PROJECT_AGENTS[0];
  const agentOf = (focus: TuneFocus): ProjectAgent => (PROJECT_AGENTS as readonly string[]).includes(focus[CONSULT_AGENT_LEVEL] ?? "") ? (focus[CONSULT_AGENT_LEVEL] as ProjectAgent) : first();
  const agentLevel = (): TuneLevel => ({ key: CONSULT_AGENT_LEVEL, heading: source.t.project.consultAgentLevel, width: 180, details: true });
  const own = (focus: TuneFocus): TuneFocus => ({
    account: focus.account ?? "",
    endpoint: focus.endpoint ?? "",
    model: focus.model ?? "",
    effort: focus.effort ?? "",
    thinking: focus.thinking ?? "",
  });

  return {
    start: () => ({ ...BLANK, [CONSULT_AGENT_LEVEL]: first() }),
    levels: (focus) => [agentLevel(), ...under(agentOf(focus)).levels(own(focus))],
    room: (focus) => {
      const widest = PROJECT_AGENTS.map((agent) => under(agent).room(BLANK));
      const width = (levels: TuneLevel[]) => levels.reduce((sum, level) => sum + level.width, 0);
      return [agentLevel(), ...widest.reduce((most, path) => (width(path) > width(most) ? path : most), under(agentOf(focus)).room(own(focus)))];
    },
    rows: (level, focus) => (level === CONSULT_AGENT_LEVEL ? consultAgentRows(source.t, source.agents, source.providers) : under(agentOf(focus)).rows(level, own(focus))),
    checked: (level) => (level === CONSULT_AGENT_LEVEL ? "" : "__none__"),
    opensMore: (level, value, focus) => (level === CONSULT_AGENT_LEVEL ? true : under(agentOf(focus)).opensMore(level, value, own(focus))),
    focusAt: (level, value, focus) => {
      if (level === CONSULT_AGENT_LEVEL) {
        const same = value === agentOf(focus) && Boolean(focus[CONSULT_AGENT_LEVEL]);
        if (value === "claude_code") loadClaudeModels(source.client, same ? (focus.account || null) : null);
        if (same) return focus;
        return { ...BLANK, [CONSULT_AGENT_LEVEL]: value };
      }
      const next = under(agentOf(focus)).focusAt(level, value, own(focus));
      return { ...next, [CONSULT_AGENT_LEVEL]: agentOf(focus) };
    },
    commit: (level, focus) => {
      if (level === CONSULT_AGENT_LEVEL || level === "account" || level === "endpoint") return;
      const agent = agentOf(focus);
      if (agent === "endpoint") {
        const providerId = focus.endpoint || null;
        const model = focus.model || null;
        const rawThinking = focus.thinking || null;
        const effort = rawThinking && isThinkingLevel(rawThinking) ? rawThinking : null;
        if (!providerId || !model) return;
        source.onPick({ agent, provider_id: providerId, model, effort });
        return;
      }
      const account = focus.account || null;
      source.onPick({ agent, model: focus.model || null, effort: focus.effort || null, ...(account ? { config_dir: account } : {}) });
    },
  };
}
