/**
 * The picker of one built-in call's model (ADR 0077; `settings/SideModelCard.svelte`): reading lines
 * (ADR 0055), organizing the board (ADR 0075) and the rest are all this card. Any model an endpoint
 * lists, or the default model; and, when `claude` is given, a Claude model run through your own Claude
 * Code (ADR 0061), or another local agent (ADR 0079) — all picked from one cascading `TunePicker`
 * (runner → endpoint or account → model), matching Bot settings.
 *
 * Props: `kind` (which setting this is; the card's `testID` is `side-model-<kind>`); `providers`;
 * `chosen` (null follows the default); `defaultModel`; `patch(patch)` (resolves null when saved);
 * `toPatch(next)`; `title` (what the picker is called); `followDefault(model)`; `failed` (said when a
 * choice was not saved); `claude` (`{ status, note }`: offers the Claude models of your Claude Code);
 * `agents` (finds your other local agents); `claudeModels` (asks Claude Code for its model list);
 * `framed` (false drops the card's own chrome, for a picker that sits inside another card).
 * Test ids: `side-model-<kind>`, `side-model-picker`, `side-model-error`,
 * `side-model-claude-note`, `side-model-agent-note`.
 */
import { effect, signal, Text, untracked, View } from "nsh";
import {
  isReaderAgentModel,
  isReaderClaudeModel,
  type AgentsStatusResponse,
  type ClaudeCodeStatus,
  type Provider,
  type ReaderModel,
  type SettingsPatch,
} from "@real-bot/protocol";
import { copy } from "../../runtime";
import { loadClaudeModels } from "../../m/claude-models.svelte.ts";
import type { MessengerApi } from "../../m/messenger-api.ts";
import { claudeReady } from "../../m/settings/claude-agent.ts";
import { agentLabelOf } from "../../m/runner-choice.ts";
import { modelChoiceLabels, modelChoiceTree, type ModelChoice, type ModelChoiceSource } from "../chat/model-tune-tree";
import { TunePicker } from "../chat/TunePicker";
import { narrowWindow } from "../Modal";
import { shadow } from "../styles";

function sameReaderModel(a: ReaderModel | null, b: ReaderModel | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (isReaderAgentModel(a) || isReaderAgentModel(b)) {
    return (
      isReaderAgentModel(a) &&
      isReaderAgentModel(b) &&
      a.runner === b.runner &&
      (a.custom_id ?? null) === (b.custom_id ?? null) &&
      (a.config_dir ?? null) === (b.config_dir ?? null) &&
      a.model === b.model
    );
  }
  return a.provider_id === b.provider_id && a.model === b.model;
}

export function SideModelCard(props: {
  kind: string;
  providers: readonly Provider[];
  chosen: ReaderModel | null;
  defaultModel: string | null;
  patch: (patch: SettingsPatch) => Promise<unknown | null>;
  toPatch: (next: ReaderModel | null) => SettingsPatch;
  title: string;
  followDefault: (model: string | null) => string;
  failed: string;
  claude?: { status: (() => Promise<ClaudeCodeStatus>) | null; note: string } | null;
  agents?: (() => Promise<AgentsStatusResponse>) | null;
  claudeModels?: Pick<MessengerApi, "claudeCodeModels"> | null;
  framed?: boolean;
}) {
  const busy = signal(false);
  const failed = signal(false);
  const claudeStatus = signal<ClaudeCodeStatus | null>(null);
  const agentsFound = signal<AgentsStatusResponse | null>(null);
  const framed = () => props.framed !== false;
  const phone = () => narrowWindow();

  void props.claude?.status?.().then(
    (status) => claudeStatus.set(status),
    () => claudeStatus.set(null),
  );
  if (props.agents) {
    const find = props.agents;
    // Called inside the try: a client that has no such call (an older Mac, a fake) fails as an answer does.
    void (async () => {
      try {
        agentsFound.set(await find());
      } catch {
        agentsFound.set(null);
      }
    })();
  }

  /** The agent whose model is chosen, whichever it is; Claude's is told apart where only it behaves differently. */
  const chosenAgent = () => (isReaderAgentModel(props.chosen) ? props.chosen : null);
  const claudeChosen = () => (isReaderClaudeModel(props.chosen) ? props.chosen : null);
  /** Offered once Claude Code is there and signed in, and kept while one of its models is what reads. */
  const claudeOffered = () => (props.claude ?? null) !== null && (claudeReady(claudeStatus()) || claudeChosen() !== null);
  effect(() => {
    const source = props.claudeModels ?? null;
    if (!claudeOffered()) return;
    const dir = claudeChosen()?.config_dir ?? null;
    untracked(() => {
      loadClaudeModels(source, null);
      if (dir) loadClaudeModels(source, dir);
    });
  });

  const chosenLabel = () => {
    const agent = chosenAgent();
    return agent && agent.runner !== "claude_code" ? agentLabelOf(agent.runner, agent.custom_id ?? null, agentsFound()) : "";
  };

  async function save(next: ReaderModel | null): Promise<void> {
    if (busy() || sameReaderModel(props.chosen, next)) return;
    busy.set(true);
    failed.set(false);
    try {
      const error = await props.patch(props.toPatch(next));
      failed.set(error !== null);
    } finally {
      busy.set(false);
    }
  }

  function toReaderModel(next: ModelChoice | null): ReaderModel | null {
    if (!next) return null;
    if ("runner" in next) {
      return {
        runner: next.runner,
        model: next.model,
        config_dir: next.config_dir ?? null,
        ...(next.custom_id ? { custom_id: next.custom_id } : {}),
      };
    }
    return { provider_id: next.provider_id, model: next.model };
  }

  const source: ModelChoiceSource = {
    get t() {
      return copy();
    },
    get chosen() {
      return props.chosen;
    },
    get providers() {
      return props.providers;
    },
    get offerClaude() {
      return (props.claude ?? null) !== null;
    },
    get offerAgents() {
      return (props.agents ?? null) !== null;
    },
    get claude() {
      return claudeStatus();
    },
    get agents() {
      return agentsFound();
    },
    get client() {
      return props.claudeModels ?? null;
    },
    get follow() {
      return { label: props.followDefault(props.defaultModel) };
    },
    withEffort: false,
    claudeFastFirst: true,
    onPick: (next) => {
      void save(toReaderModel(next));
    },
  };
  const tree = modelChoiceTree(source);
  const shown = () => modelChoiceLabels(source);

  const noteClass = "text-[12px] leading-[1.45] text-ink-muted";
  return (
    <View
      testID={`side-model-${props.kind}`}
      role="region"
      accessibilityLabel={props.title}
      class={`flex-col gap-[10px] min-w-0 ${framed() ? `bg-pane border border-line rounded-(--radius-md) ${phone() ? "p-3" : "px-[14px] py-3"}` : ""}`}
      style={{ boxShadow: framed() && !phone() ? shadow("xs") : undefined }}
    >
      <If when={failed()}>
        <Text role="alert" testID="side-model-error" class="text-[12px] text-danger-text">
          {props.failed}
        </Text>
      </If>
      <View class={phone() ? "" : "max-w-[320px]"}>
        <TunePicker
          testID="side-model-picker"
          tree={tree}
          label={props.title}
          mark={shown().mark}
          value={shown().value}
          level={shown().level}
          aside={shown().aside}
          title={shown().title}
          sheetTitle={props.title}
          disabled={busy()}
          variant="field"
          size="sm"
          placement="bottom"
          cascade="auto"
          onOpen={() => {
            if (claudeOffered()) untracked(() => loadClaudeModels(props.claudeModels ?? null, claudeChosen()?.config_dir ?? null));
          }}
        />
      </View>
      <If when={chosenAgent()}>
        <If
          when={claudeChosen()}
          else={
            <Text testID="side-model-agent-note" class={noteClass}>
              {copy().builtinModels.agentNote(chosenLabel())}
            </Text>
          }
        >
          <Text testID="side-model-claude-note" class={noteClass}>
            {props.claude?.note}
          </Text>
        </If>
      </If>
    </View>
  );
}
