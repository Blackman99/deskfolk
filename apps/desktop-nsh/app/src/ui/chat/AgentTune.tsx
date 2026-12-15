/**
 * An agent's account, model and thinking level in the composer's cascading picker (`TunePicker`):
 * the accounts, each account's models, each model's levels (`AgentTune.svelte`). A project
 * session's (ADR 0095). With no account to pick (Codex, ADR 0099, any agent but Claude) the picker
 * starts at the models. What it lists and does is `agentTuneTree`'s, which a Bot's picker
 * (`BotTune`) also puts under each local agent.
 */
import { isLocalProjectAgent, type BotRunner, type ClaudeCodeModel, type PatchProjectSessionRequest, type ProjectAgent, type Provider } from "@real-bot/protocol";
import type { Choice } from "../../m/claude-models.svelte";
import type { MessengerApi } from "../../m/messenger-api";
import { endpointSource, runnerSource } from "../../m/model-source";
import { effectiveEndpointId, endpointProjectClosedLabel, endpointProjectTuneTree } from "../../m/chat/endpoint-project-tune";
import type { AgentTune as Tune } from "../../m/chat/project-agent-tune";
import { copy } from "../../runtime";
import { agentTuneLabels, agentTuneTree, type AgentTuneSource } from "./agent-tune-tree";
import { TunePicker, type ShownTuneHandle } from "./TunePicker";

export function AgentTune(props: {
  /** Whose runs they are: its mark on the picker. */
  agent: BotRunner | ProjectAgent;
  /** Its name: the phone sheet's heading, and what "your settings" are of. */
  agentName: string;
  tune: Tune;
  /** For `agent === "endpoint"`: the session's selected provider id, all providers, and Settings' default provider id. */
  providerId?: string;
  providers?: readonly Provider[];
  defaultProviderId?: string | null;
  /** The agent's own models when it is not Claude Code (as it lists them); left out, Claude Code's for the account. */
  models?: ClaudeCodeModel[];
  /** Your accounts, with a second one to pick; null leaves the account out. */
  accounts: Choice[] | null;
  /** A run is going: the account waits for it to end. */
  accountLocked: boolean;
  disabled: boolean;
  client: Pick<MessengerApi, "claudeCodeModels"> | null;
  onPick: (change: PatchProjectSessionRequest) => void;
  /** Called as the picker opens, to ask again for the accounts and models it lists. */
  onOpen?: () => void;
  /** The phone's: no closed picker, only its sheet, opened (and read) through `onHandle` from the composer's +. */
  bare?: boolean;
  onHandle?: (handle: ShownTuneHandle | null) => void;
  testID?: string;
}) {
  if (props.agent === "endpoint") {
    const epSource = {
      get t() {
        return copy();
      },
      get current() {
        return {
          providerId: props.providerId ?? "",
          model: props.tune.model,
          effort: props.tune.effort,
        };
      },
      get providers() {
        return props.providers ?? [];
      },
      get defaultProviderId() {
        return props.defaultProviderId ?? null;
      },
      onPick: (change: PatchProjectSessionRequest) => props.onPick(change),
    };
    const tree = endpointProjectTuneTree(epSource);
    const closed = () =>
      endpointProjectClosedLabel(epSource.current, epSource.providers, copy(), props.defaultProviderId ?? null);
    const activeProvider = () => {
      const id = effectiveEndpointId(props.providerId ?? "", props.providers ?? [], props.defaultProviderId ?? null);
      return (props.providers ?? []).find((p) => p.id === id) ?? null;
    };
    const mark = () => {
      const provider = activeProvider();
      return provider ? endpointSource(provider, copy()) : { kind: "custom" as const, name: props.agentName };
    };
    const shown = () => {
      const c = closed();
      return {
        value: c.primary,
        level: null as string | null,
        aside: c.secondary,
        title: c.secondary ? `${c.secondary} · ${c.primary}` : c.primary,
      };
    };
    return (
      <TunePicker
        tree={tree}
        label={copy().project.tuneLabel}
        mark={mark()}
        value={shown().value}
        level={shown().level}
        aside={shown().aside}
        title={shown().title}
        sheetTitle={props.agentName}
        disabled={props.disabled}
        onOpen={props.onOpen}
        bare={props.bare}
        onHandle={props.onHandle ? (handle) => props.onHandle?.(handle && { open: handle.open, shown: () => ({ mark: mark(), ...shown() }) }) : undefined}
        testID={props.testID ?? "agent-tune"}
      />
    );
  }

  const localRunner = props.agent as BotRunner;
  const source: AgentTuneSource = {
    get t() {
      return copy();
    },
    get agentName() {
      return props.agentName;
    },
    get tune() {
      return props.tune;
    },
    get models() {
      return props.models;
    },
    get accounts() {
      return props.accounts;
    },
    get accountLocked() {
      return props.accountLocked;
    },
    get client() {
      return props.client;
    },
    onPick: (change) => props.onPick(change),
  };
  const tree = agentTuneTree(source);
  const shown = () => agentTuneLabels(source);
  const mark = () => (isLocalProjectAgent(props.agent as ProjectAgent) ? runnerSource(localRunner, props.agentName, copy()) : runnerSource(localRunner, props.agentName, copy()));

  return (
    <TunePicker
      tree={tree}
      label={copy().project.tuneLabel}
      mark={mark()}
      value={shown().value}
      level={shown().level}
      aside={shown().aside}
      title={shown().title}
      sheetTitle={props.agentName}
      disabled={props.disabled}
      onOpen={props.onOpen}
      bare={props.bare}
      onHandle={props.onHandle ? (handle) => props.onHandle?.(handle && { open: handle.open, shown: () => ({ mark: mark(), ...shown() }) }) : undefined}
      testID={props.testID ?? "agent-tune"}
    />
  );
}
