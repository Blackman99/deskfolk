/**
 * The basics tab (`ProfileBasics.svelte`): avatar, name, duties, boundaries, permission mode, and
 * one multi-level model picker whose first level is what runs the Bot (the app on an endpoint,
 * Claude Code, or another local agent), followed by account / endpoint, model and thinking level.
 * The draft and its autosave belong to ProfilePane, which outlives a tab switch.
 *
 * `bind:profileDraft` is `profileDraft` + `onProfileDraftChange` (the change goes out whole, and
 * `onProfileInput` / `onProfilePick` follow it as in the Svelte component: typing, and a pick).
 */
import { Input } from "nsh/base";
import { Text, View, effect, untracked, type JSX } from "nsh";
import { AGENT_KINDS, DEFAULT_PERMISSION_MODE, PERMISSION_MODES, isPermissionMode, type AgentsStatusResponse, type ClaudeCodeStatus } from "@real-bot/protocol";
import { loadClaudeModels } from "../../m/claude-models.svelte";
import { botNameErrorCopy, type CreateBotFieldErrors } from "../../m/panels/create-form";
import type { ProfileFields } from "../../m/panels/roster-edit";
import { agentAccountsOf, agentLabelOf, agentStatusOf, parseRunnerValue } from "../../m/runner-choice";
import { claudeAccountLabel, claudeAccountOf, claudeAgentBlocker, claudeAgentPaysPerToken } from "../../m/settings/claude-agent";
import { copy, runtime } from "../../runtime";
import { AvatarEditor } from "../AvatarEditor";
import { Select } from "../Select";
import { botTuneLabels, botTuneTree, type BotTuneSource } from "../chat/bot-tune-tree";
import { TunePicker } from "../chat/TunePicker";
import { FIELD, FIELD_ERROR, PANEL_CARD, PANEL_CARD_BODY, PANEL_CARD_HEAD, PANEL_CARD_TITLE, PANEL_SECTION } from "./panel-card";
import { applyTunePatchToDraft, draftToTuneBot } from "./profile-tune";

/** A form row: its label, the control, the hints under it. */
function Group(props: { testID?: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} class="flex-col gap-[5px] mt-3">
      {props.children}
    </View>
  );
}

const Label = (props: { children: string }) => <Text class="text-[12px] font-semibold text-ink-secondary">{props.children}</Text>;
const Hint = (props: { testID?: string; warn?: boolean; children: string }) => (
  <Text testID={props.testID} class={`text-[12px] leading-[1.4] ${props.warn ? "text-ink-secondary" : "text-ink-muted"}`}>{props.children}</Text>
);
const Err = (props: { testID?: string; children: string }) => (
  <Text role="alert" testID={props.testID} class={FIELD_ERROR}>{props.children}</Text>
);

export function ProfileBasics(props: {
  profileDraft: ProfileFields;
  /** The Svelte `bind:profileDraft`: the change goes out whole. */
  onProfileDraftChange: (draft: ProfileFields) => void;
  profileErrors: CreateBotFieldErrors;
  profileSaving: boolean;
  profileFailed: boolean;
  profileSavedTick: number;
  unlistedPin: string | null;
  claudeStatus: ClaudeCodeStatus | null;
  claudeUnavailable: boolean;
  /** What the daemon finds of your other local agents (ADR 0079); null until asked, or away from the computer. */
  agents?: AgentsStatusResponse | null;
  agentsUnavailable?: boolean;
  onOpenModelPicker?: () => void;
  onProfileInput: () => void;
  onProfilePick: () => void;
  /** Edge to edge, with no gutter round it (ProfilePane on a wider window). */
  flush?: boolean;
}) {
  const t = () => copy();
  const draft = () => props.profileDraft;
  const snapshot = () => runtime.snapshot;
  const set = (change: Partial<ProfileFields>) => props.onProfileDraftChange({ ...props.profileDraft, ...change });
  /** A change from a pick: the draft, then the autosave. */
  const pick = (change: Partial<ProfileFields>) => {
    set(change);
    props.onProfilePick();
  };
  /** A change from typing. */
  const type = (change: Partial<ProfileFields>) => {
    set(change);
    props.onProfileInput();
  };

  // Its own permission mode, or the app's (ADR 0092). Only you set it; a Bot never does.
  const appPermissionMode = () => snapshot().settings.permission_mode ?? DEFAULT_PERMISSION_MODE;
  const permissionChoices = () => [
    { value: "", label: t().permissions.follow(t().permissions.modes[appPermissionMode()]) },
    ...PERMISSION_MODES.map((mode) => ({ value: mode, label: t().permissions.modes[mode] })),
  ];
  const effectivePermission = () => (isPermissionMode(draft().permissionMode) ? (draft().permissionMode as keyof ReturnType<typeof t>["permissions"]["descriptions"]) : appPermissionMode());
  function onPermissionChange(value: string): void {
    if ((draft().permissionMode ?? "") === value) return;
    pick({ permissionMode: value });
  }

  const runnerPick = () => parseRunnerValue(draft().runner);
  /** The local agent other than Claude this Bot runs on, when it does. */
  const agentRunner = () => (runnerPick().runner && runnerPick().runner !== "claude_code" ? runnerPick().runner : null);
  const agentKind = () => (agentRunner() ? AGENT_KINDS[agentRunner()!] : null);
  const agentStatus = () => (agentRunner() ? agentStatusOf(props.agents ?? null, agentRunner()!, runnerPick().customId) : null);
  const agentName = () => (agentRunner() ? agentLabelOf(agentRunner()!, runnerPick().customId, props.agents ?? null) : "");
  const agentAccounts = () => agentAccountsOf(agentStatus());
  /** The account it runs on, when that is one listed; the daemon's own environment while none is picked. */
  const agentAccount = () => agentAccounts().find((account) => account.config_dir === (draft().agentConfigDir || null)) ?? null;
  const agentBlockerNow = (): "missing" | "signed_out" | null => {
    const status = agentStatus();
    if (!status) return null;
    if (!status.path) return "missing";
    const account = agentAccount();
    return (account ? account.logged_in : status.logged_in) === false ? "signed_out" : null;
  };
  const otherLoginCommand = () => agentAccount()?.login_command ?? agentStatus()?.login_command ?? null;
  const agentAuth = () => agentAccount()?.auth ?? agentStatus()?.auth ?? null;

  /** Claude Code's own models for the account the Bot spends, asked for once Claude Agent is picked. */
  const claudeAccount = () => draft().agentConfigDir || null;
  effect(() => {
    const api = runtime.client;
    const dir = claudeAccount();
    if (draft().runner === "claude_code") untracked(() => loadClaudeModels(api, dir));
  });

  /** The account this Bot's turns spend, as Claude Code reports it; the daemon's own while none is picked. */
  const agentSignIn = () => claudeAccountOf(props.claudeStatus, draft().agentConfigDir) ?? props.claudeStatus;
  /** What signs a listed account in, when that is the one picked. */
  const agentLoginCommand = () =>
    draft().agentConfigDir ? (props.claudeStatus?.accounts?.find((entry) => entry.config_dir === draft().agentConfigDir)?.login_command ?? null) : null;

  const tuneSource: BotTuneSource = {
    get t() {
      return t();
    },
    get bot() {
      return draftToTuneBot(draft());
    },
    get providers() {
      return snapshot().providers;
    },
    get agents() {
      return props.agents ?? null;
    },
    get claude() {
      return props.claudeStatus;
    },
    get client() {
      return runtime.client;
    },
    onpick: (change) => {
      const next = applyTunePatchToDraft(change);
      if (Object.keys(next).length > 0) pick(next);
    },
  };
  const tuneTree = botTuneTree(tuneSource);
  const tuneShown = () => botTuneLabels(tuneSource);
  const hasModelError = () => {
    const e = props.profileErrors;
    return Boolean(e.model || e.thinkingLevel || e.agentModel || e.agentEffort || e.agentConfigDir || e.agentCustomId);
  };

  /** What the Claude Agent runner reports under the model picker. */
  const claudeRunnerHint = (): JSX.Element => {
    const status = props.claudeStatus;
    if (props.claudeUnavailable) return <Hint testID="profile-runner-hint">{t().sidebar.botRunnerClaudeUnavailable}</Hint>;
    if (!status) return <Hint testID="profile-runner-hint">{t().sidebar.botRunnerClaudeChecking}</Hint>;
    const blocker = claudeAgentBlocker(status, agentSignIn());
    if (blocker === "missing") return <Err testID="profile-runner-missing">{t().sidebar.botRunnerClaudeMissing}</Err>;
    if (blocker === "signed_out") {
      const command = agentLoginCommand();
      return <Err testID="profile-runner-signed-out">{command ? t().sidebar.botRunnerClaudeAccountSignedOut(command) : t().sidebar.botRunnerClaudeSignedOut}</Err>;
    }
    return (
      <Text testID="profile-runner-account" class={`text-[12px] leading-[1.4] ${claudeAgentPaysPerToken(agentSignIn()) ? "text-warn-text" : "text-ink-muted"}`}>
        {t().sidebar.botRunnerClaudeHint(claudeAccountLabel(agentSignIn() ?? status, t()))}
      </Text>
    );
  };

  /** What another local agent reports under the model picker. */
  const otherRunnerHint = (): JSX.Element => {
    const name = agentName();
    const kind = agentKind()!;
    return (
      <>
        {props.profileErrors.agentCustomId ? (
          <Err testID="profile-runner-hint">{t().sidebar.botRunnerCustomInvalid}</Err>
        ) : props.agentsUnavailable ? (
          <Hint testID="profile-runner-hint">{t().sidebar.botRunnerAgentUnavailable(name)}</Hint>
        ) : !props.agents ? (
          <Hint testID="profile-runner-hint">{t().sidebar.botRunnerAgentChecking(name)}</Hint>
        ) : agentBlockerNow() === "missing" ? (
          <Err testID="profile-runner-missing">{t().sidebar.botRunnerAgentMissing(name, kind.command)}</Err>
        ) : agentBlockerNow() === "signed_out" ? (
          <Err testID="profile-runner-signed-out">{t().sidebar.botRunnerAgentSignedOut(name, otherLoginCommand())}</Err>
        ) : (
          <Hint testID="profile-runner-account">{t().sidebar.botRunnerAgentHint(name, agentAuth())}</Hint>
        )}
        {!kind.appTools ? <Hint testID="profile-runner-note">{t().sidebar.botRunnerNoAppTools(name)}</Hint> : null}
      </>
    );
  };

  return (
    <View testID="profile-basics" class={props.flush ? PANEL_SECTION : PANEL_CARD}>
      <View class={PANEL_CARD_HEAD}>
        <Text class={PANEL_CARD_TITLE}>{t().detail.botBasics}</Text>
        <Text testID="profile-save-state" role="text" class={`text-[12px] ${props.profileFailed ? "text-danger-text" : "text-ink-muted"}`}>
          {props.profileSaving
            ? t().sidebar.autoSaving
            : props.profileFailed
              ? t().sidebar.saveFailed
              : props.profileSavedTick > 0
                ? t().sidebar.autoSaved
                : t().sidebar.autoSaveHint}
        </Text>
      </View>
      <View class={PANEL_CARD_BODY}>
        <View class="pb-[14px] border-b border-line-subtle">
          <AvatarEditor name={draft().name} avatar={draft().avatar} onAvatarChange={(avatar) => set({ avatar })} onChange={props.onProfilePick} />
        </View>

        <Group>
          <Label>{t().sidebar.botName}</Label>
          <Input
            testID="profile-name"
            autoCorrect={false}
            accessibilityLabel={t().sidebar.botName}
            value={draft().name}
            placeholder={t().sidebar.botName}
            onChange={(e) => type({ name: e.value })}
            class={FIELD}
          />
          <If when={props.profileErrors.name}>
            {(error) => <Err testID="profile-name-error">{botNameErrorCopy(error(), t().sidebar)}</Err>}
          </If>
        </Group>

        <Group>
          <Label>{t().sidebar.botDuties}</Label>
          <Input
            testID="profile-duties"
            accessibilityLabel={t().sidebar.botDuties}
            multiline
            value={draft().duties}
            placeholder={t().sidebar.botDuties}
            onChange={(e) => type({ duties: e.value })}
            class={`${FIELD} min-h-[140px] leading-[1.5]`}
          />
          <If when={props.profileErrors.duties}>
            <Err testID="profile-duties-error">{t().sidebar.dutiesEmpty}</Err>
          </If>
        </Group>

        <Group>
          <Label>{t().sidebar.botBoundaries}</Label>
          <Input
            testID="profile-boundaries"
            accessibilityLabel={t().sidebar.botBoundaries}
            multiline
            value={draft().boundaries}
            placeholder={t().sidebar.botBoundaries}
            onChange={(e) => type({ boundaries: e.value })}
            class={`${FIELD} min-h-[100px] leading-[1.5]`}
          />
          <If when={props.profileErrors.boundaries}>
            <Err testID="profile-boundaries-error">{t().sidebar.boundariesEmpty}</Err>
          </If>
        </Group>

        <If when={draft().permissionMode !== undefined}>
          <Group>
            <Label>{t().permissions.botLabel}</Label>
            <Select testID="profile-permission" ariaLabel={t().permissions.botLabel} value={draft().permissionMode} options={permissionChoices()} onChange={onPermissionChange} />
            <Hint testID="profile-permission-hint">
              {draft().permissionMode
                ? t().permissions.descriptions[effectivePermission()]
                : t().permissions.followHint(t().permissions.descriptions[effectivePermission()])}
            </Hint>
          </Group>
        </If>

        <Group testID="profile-model-group">
          <Label>{t().sidebar.botModel}</Label>
          <TunePicker
            testID="profile-model"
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
            cascade="auto"
            error={hasModelError()}
            onOpen={() => {
              props.onOpenModelPicker?.();
              if (draft().runner === "claude_code") untracked(() => loadClaudeModels(runtime.client, claudeAccount()));
            }}
          />
          <If
            when={draft().runner === "claude_code"}
            else={
              <If
                when={agentRunner() && agentKind()}
                else={
                  <>
                    <If when={props.profileErrors.model}>
                      <Err testID="profile-model-error">{t().sidebar.botModelInvalid}</Err>
                    </If>
                    <If when={props.profileErrors.thinkingLevel}>
                      <Err testID="profile-thinking-error">{t().sidebar.botThinkingInvalid}</Err>
                    </If>
                    <If when={!props.profileErrors.model && !props.profileErrors.thinkingLevel}>
                      <If
                        when={props.unlistedPin && draft().model === props.unlistedPin}
                        else={
                          <If when={!draft().model} else={<Hint testID="profile-runner-hint">{t().sidebar.botRunnerAppHint}</Hint>}>
                            <Hint testID="profile-model-hint">{t().sidebar.botModelAutoHint}</Hint>
                          </If>
                        }
                      >
                        <Hint testID="profile-model-hint">{t().sidebar.botModelUnlistedHint}</Hint>
                      </If>
                    </If>
                  </>
                }
              >
                {otherRunnerHint()}
                <If when={props.profileErrors.agentConfigDir}>
                  <Err>{t().sidebar.botAgentAccountInvalid}</Err>
                </If>
                <If when={props.profileErrors.agentModel}>
                  <Err>{t().sidebar.botAgentModelInvalidOf(agentName())}</Err>
                </If>
                <If when={props.profileErrors.agentEffort}>
                  <Err testID="profile-effort-error">{t().sidebar.botAgentEffortInvalid}</Err>
                </If>
              </If>
            }
          >
            {claudeRunnerHint()}
            <If when={props.profileErrors.agentConfigDir}>
              <Err>{t().sidebar.botAgentAccountInvalid}</Err>
            </If>
            <If when={props.profileErrors.agentModel}>
              <Err>{t().sidebar.botAgentModelInvalid}</Err>
            </If>
            <If when={props.profileErrors.agentEffort}>
              <Err testID="profile-effort-error">{t().sidebar.botAgentEffortInvalid}</Err>
            </If>
          </If>
        </Group>
      </View>
    </View>
  );
}
