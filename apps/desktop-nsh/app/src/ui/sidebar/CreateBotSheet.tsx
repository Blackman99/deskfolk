/**
 * The new-Bot dialog (`CreateBotSheet.svelte`): a template, the avatar, name, duties and
 * boundaries, one multi-level model picker whose first level is who runs its turns (the app's loop,
 * Claude Code or another local agent) followed by endpoint/account, model and thinking level, and
 * the engine of its direct. A desktop dialog; a whole page on a phone. Mounted only while open, so
 * a fresh mount is the reset: with no endpoint a Bot could run on, the form starts on the agent the
 * setup chose (ADR 0078, ADR 0079).
 *
 * Props: `onClose`. The Bot is made through `runtime.createBot`, which closes the sheet itself when
 * it lands; a refusal is shown on its field, or on top. Making one takes seconds, so while it runs
 * the Create button turns and says so, and nothing closes the sheet, as `DangerDialog` does for a delete.
 */
import { effect, signal, Text, untracked, View } from "nsh";
import { AGENT_KINDS, BUILTIN_PLAYBOOK_IDS, type AgentsStatusResponse, type ClaudeCodeStatus } from "@real-bot/protocol";
import { templatesFor, type BotTemplate, type BotTemplateId } from "../../m/bot-templates";
import { loadClaudeModels } from "../../m/claude-models.svelte";
import {
  botNameErrorCopy,
  endpointModelPicker,
  mapCreateBotError,
  pickerValues,
  planCreateBot,
  type CreateBotDraft,
  type CreateBotFieldErrors,
} from "../../m/panels/create-form";
import { agentBlocker, agentLabelOf, agentStatusOf, parseRunnerValue, setupRunnerOf } from "../../m/runner-choice";
import { playbookName, Playbooks } from "../../m/settings/playbooks.svelte";
import { copy, runtime } from "../../runtime";
import { AvatarEditor } from "../AvatarEditor";
import { botTuneLabels, botTuneTree, type BotTuneSource } from "../chat/bot-tune-tree";
import { TunePicker } from "../chat/TunePicker";
import { Modal, ModalAction, narrowWindow } from "../Modal";
import { applyTunePatchToDraft, draftToTuneBot } from "../panels/profile-tune";
import { Select } from "../Select";
import { Chip, Field, FieldError, FieldHint, TextField } from "../settings/provider-fields";

export function CreateBotSheet(props: { onClose: () => void }) {
  const t = () => copy();
  const draft = signal<CreateBotDraft>({
    name: "",
    duties: "",
    boundaries: "",
    avatar: "",
    model: "",
    thinkingLevel: "",
    runner: untracked(() => {
      const { providers, settings } = runtime.snapshot;
      return setupRunnerOf(providers, settings.builtin_models?.reader ?? settings.reader_model);
    }),
  });
  const set = (patch: Partial<CreateBotDraft>) => draft.set({ ...draft(), ...patch });
  const errors = signal<CreateBotFieldErrors>({});
  const failed = signal(false);
  /** The daemon is making the Bot: a second press would make a second one. */
  const saving = signal(false);

  /** What the daemon finds of your local agents and Claude accounts; the model picker's first level lists them. */
  const agents = signal<AgentsStatusResponse | null>(null);
  const claudeStatus = signal<ClaudeCodeStatus | null>(null);
  const playbooks = new Playbooks(() => runtime.client);
  const template = signal<BotTemplateId | null>(null);
  const playbookId = signal("");

  function refreshAgents(): void {
    const api = runtime.client;
    if (!api) return;
    void (async () => {
      try {
        agents.set(await api.agents());
      } catch {
        // The phone, or a daemon older than local agents: only the app's loop and Claude are offered.
        agents.set(null);
      }
    })();
  }
  function refreshClaude(): void {
    const api = runtime.client;
    if (!api) return;
    void (async () => {
      try {
        claudeStatus.set(await api.claudeCode());
      } catch {
        claudeStatus.set(null);
      }
    })();
  }

  if (runtime.client) {
    void playbooks.load();
    refreshAgents();
    refreshClaude();
  }

  const runner = () => draft().runner ?? "";
  const runnerPick = () => parseRunnerValue(runner());
  const agentRunner = () => (runnerPick().runner && runnerPick().runner !== "claude_code" ? runnerPick().runner : null);
  const agentName = () => {
    const r = agentRunner();
    return r ? agentLabelOf(r, runnerPick().customId, agents()) : "";
  };
  const agentStatus = () => {
    const r = agentRunner();
    return r ? agentStatusOf(agents(), r, runnerPick().customId) : null;
  };
  const agentBlocked = () => agentBlocker(agentStatus());
  const engineOptions = () => [
    { value: "", label: t().playbooks.followDefault(playbookName(playbooks.find(playbooks.defaultId), t().playbooks.builtin)) },
    ...playbooks.items.map((item) => ({ value: item.id, label: playbookName(item, t().playbooks.builtin) })),
  ];

  const providers = () => runtime.snapshot.providers;
  // Claude Code's own models, asked for once Claude Agent is picked.
  effect(() => {
    const api = runtime.client;
    const dir = draft().agentConfigDir || null;
    if (runner() === "claude_code") untracked(() => loadClaudeModels(api, dir));
  });
  const endpointModels = () => endpointModelPicker(providers(), t());
  const modelValues = () => pickerValues(endpointModels());

  function onInput(): void {
    errors.set({});
    failed.set(false);
  }

  function useTemplate(picked: BotTemplate): void {
    const text = t().templates.templates[picked.id]!;
    set({ name: text.name, duties: text.duties, boundaries: text.boundaries });
    template.set(picked.id);
    playbookId.set(picked.playbook === playbooks.defaultId ? "" : picked.playbook);
    onInput();
  }

  const tuneSource: BotTuneSource = {
    get t() {
      return t();
    },
    get bot() {
      return draftToTuneBot({ ...draft(), agentConfigDir: draft().agentConfigDir ?? "" });
    },
    get providers() {
      return providers();
    },
    get agents() {
      return agents();
    },
    get claude() {
      return claudeStatus();
    },
    get client() {
      return runtime.client;
    },
    onpick: (change) => {
      const next = applyTunePatchToDraft(change);
      // Leave agentConfigDir unset while default so a Claude-only setup keeps its default account.
      if (change.agent_config_dir === null && draft().agentConfigDir === undefined) delete next.agentConfigDir;
      if (Object.keys(next).length > 0) {
        set(next);
        onInput();
      }
    },
  };
  const tuneTree = botTuneTree(tuneSource);
  const tuneShown = () => botTuneLabels(tuneSource);
  const hasModelError = () => {
    const e = errors();
    return Boolean(e.model || e.thinkingLevel || e.agentModel || e.agentEffort || e.agentConfigDir || e.agentCustomId);
  };

  async function save(): Promise<void> {
    if (saving()) return;
    failed.set(false);
    errors.set({});
    const plan = planCreateBot(draft(), modelValues());
    if (!plan.ok) {
      errors.set(plan.errors);
      return;
    }
    const id = playbookId();
    saving.set(true);
    try {
      const error = await runtime.createBot(id && playbooks.list ? { ...plan.body, playbook_id: id } : plan.body);
      if (!error) return;
      const mapped = mapCreateBotError(error.status, error.message);
      if ("top" in mapped) failed.set(true);
      else errors.set(mapped);
    } finally {
      saving.set(false);
    }
  }

  return (
    <Modal
      testID="create-bot-sheet"
      title={t().sidebar.addBot}
      closeLabel={t().common.close}
      backLabel={t().common.back}
      pageOnPhone
      width={500}
      maxHeight={0.88}
      onClose={props.onClose}
      busy={saving()}
      bodyClass={narrowWindow() ? "px-4 py-[18px] gap-4" : "px-6 py-5 gap-4"}
      foot={
        <>
          <ModalAction testID="bot-cancel" disabled={saving()} onPress={props.onClose}>
            {t().common.close}
          </ModalAction>
          <ModalAction kind="primary" testID="bot-save" busy={saving()} onPress={() => void save()}>
            {saving() ? t().common.creating : t().sidebar.create}
          </ModalAction>
        </>
      }
    >
      <If when={failed()}>
        <FieldError testID="bot-failed">{t().sidebar.saveFailed}</FieldError>
      </If>

      <View testID="bot-templates" class="flex-col gap-1">
        <Text class={`${narrowWindow() ? "text-[14px]" : "text-[13px]"} font-semibold text-ink-secondary mb-[2px]`}>{t().templates.fromTemplate}</Text>
        <View class="flex-col gap-[6px]">
          <Each of={BUILTIN_PLAYBOOK_IDS.filter((way) => templatesFor(way).length > 0)} key={(way) => way}>
            {(way) => (
              <View class="flex-row flex-wrap items-center gap-x-[10px] gap-y-[6px]">
                <Text class="text-[12px] text-ink-muted">{t().playbooks.builtin[way()]}</Text>
                <Each of={templatesFor(way())} key={(item) => item.id}>
                  {(item) => (
                    <Chip
                      testID={`bot-template-${item().id}`}
                      label={t().templates.templates[item().id]!.name}
                      active={template() === item().id}
                      onPress={() => useTemplate(item())}
                    />
                  )}
                </Each>
              </View>
            )}
          </Each>
        </View>
      </View>

      <Field label={t().sidebar.botAvatar}>
        <AvatarEditor
          name={draft().name}
          avatar={draft().avatar}
          onAvatarChange={(avatar) => set({ avatar })}
          onChange={onInput}
        />
      </Field>

      <Field label={t().sidebar.botName}>
        <TextField testID="bot-name" label={t().sidebar.botName} value={draft().name} invalid={Boolean(errors().name)} onInput={(name) => (set({ name }), onInput())} />
        <If when={errors().name}>{(code) => <FieldError testID="bot-name-error">{botNameErrorCopy(code(), t().sidebar)}</FieldError>}</If>
      </Field>

      <Field label={t().sidebar.botDuties}>
        <TextField testID="bot-duties" label={t().sidebar.botDuties} multiline value={draft().duties} invalid={Boolean(errors().duties)} onInput={(duties) => (set({ duties }), onInput())} />
        <If when={errors().duties}>
          <FieldError testID="bot-duties-error">{t().sidebar.dutiesEmpty}</FieldError>
        </If>
      </Field>

      <Field label={t().sidebar.botBoundaries}>
        <TextField testID="bot-boundaries" label={t().sidebar.botBoundaries} multiline value={draft().boundaries} invalid={Boolean(errors().boundaries)} onInput={(boundaries) => (set({ boundaries }), onInput())} />
        <If when={errors().boundaries}>
          <FieldError testID="bot-boundaries-error">{t().sidebar.boundariesEmpty}</FieldError>
        </If>
      </Field>

      <Field label={t().sidebar.botModel}>
        <TunePicker
          testID="bot-model"
          tree={tuneTree}
          label={t().sidebar.botModel}
          mark={tuneShown().mark}
          value={tuneShown().value}
          level={tuneShown().level}
          aside={tuneShown().aside}
          title={tuneShown().title}
          sheetTitle={t().sidebar.botModel}
          disabled={false}
          variant="field"
          placement="bottom"
          error={hasModelError()}
          onOpen={() => {
            refreshAgents();
            refreshClaude();
            if (runner() === "claude_code") untracked(() => loadClaudeModels(runtime.client, draft().agentConfigDir || null));
          }}
        />
        <If
          when={!runner()}
          else={
            <If
              when={runner() === "claude_code"}
              else={
                <If when={agentRunner()}>
                  {(picked) => (
                    <>
                      <If
                        when={errors().agentCustomId}
                        else={
                          <If
                            when={agentBlocked() === "missing"}
                            else={
                              <If
                                when={agentBlocked() === "signed_out"}
                                else={<FieldHint testID="bot-runner-hint">{t().sidebar.botRunnerAgentCreateHint(agentName())}</FieldHint>}
                              >
                                <FieldError testID="runner-signed-out">{t().sidebar.botRunnerAgentSignedOut(agentName(), agentStatus()?.login_command ?? null)}</FieldError>
                              </If>
                            }
                          >
                            <FieldError testID="runner-missing">{t().sidebar.botRunnerAgentMissing(agentName(), AGENT_KINDS[picked()].command)}</FieldError>
                          </If>
                        }
                      >
                        <FieldError testID="bot-runner-error">{t().sidebar.botRunnerCustomInvalid}</FieldError>
                      </If>
                      <If when={!AGENT_KINDS[picked()].appTools}>
                        <FieldHint testID="runner-note">{t().sidebar.botRunnerNoAppTools(agentName())}</FieldHint>
                      </If>
                      <If when={errors().agentConfigDir}>
                        <FieldError>{t().sidebar.botAgentAccountInvalid}</FieldError>
                      </If>
                      <If when={errors().agentModel}>
                        <FieldError testID="bot-agent-model-error">{t().sidebar.botAgentModelInvalidOf(agentName())}</FieldError>
                      </If>
                      <If when={errors().agentEffort}>
                        <FieldError>{t().sidebar.botAgentEffortInvalid}</FieldError>
                      </If>
                    </>
                  )}
                </If>
              }
            >
              <FieldHint testID="bot-runner-hint">{t().sidebar.botRunnerClaudeCreateHint}</FieldHint>
              <If when={errors().agentConfigDir}>
                <FieldError>{t().sidebar.botAgentAccountInvalid}</FieldError>
              </If>
              <If when={errors().agentModel}>
                <FieldError testID="bot-agent-model-error">{t().sidebar.botAgentModelInvalid}</FieldError>
              </If>
              <If when={errors().agentEffort}>
                <FieldError>{t().sidebar.botAgentEffortInvalid}</FieldError>
              </If>
            </If>
          }
        >
          <If when={errors().model}>
            <FieldError testID="bot-model-error">{t().sidebar.botModelInvalid}</FieldError>
          </If>
          <If when={errors().thinkingLevel}>
            <FieldError testID="bot-thinking-error">{t().sidebar.botThinkingInvalid}</FieldError>
          </If>
          <If when={!errors().model && !errors().thinkingLevel}>
            <If when={!draft().model} else={<FieldHint testID="bot-runner-hint">{t().sidebar.botRunnerAppHint}</FieldHint>}>
              <FieldHint testID="bot-model-hint">{t().sidebar.botModelAutoHint}</FieldHint>
            </If>
          </If>
        </If>
      </Field>

      <If when={playbooks.list}>
        <View testID="bot-engine-field">
          <Field label={t().playbooks.label}>
            <Select testID="bot-engine" ariaLabel={t().playbooks.label} value={playbookId()} options={engineOptions()} onChange={(value) => playbookId.set(value)} />
            <FieldHint>{t().templates.engineHint}</FieldHint>
          </Field>
        </View>
      </If>
    </Modal>
  );
}
