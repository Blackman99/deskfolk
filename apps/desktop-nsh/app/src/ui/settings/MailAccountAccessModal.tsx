/**
 * Per-account Bot & Project-session mail authorization dialog (ADR 0126).
 * Separately configures capabilities (read / compose / organize / manage), scope (selected Bots
 * or project directories vs all), auto-send allowlist + hourly limit, and ungated-agent read opt-in.
 * On mobile/remote (`runtime.hosted`), only tightening/revoking permissions is enabled.
 */
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  normalizeSendAllowlistEntry,
  type MailAccount,
  type MailAgentGrant,
  type MailGrantScopeMode,
  type MailGrantSurface,
} from "@real-bot/protocol";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Checkbox } from "../Checkbox";
import { Modal } from "../Modal";
import { Select } from "../Select";
import { Switch } from "../Switch";
import { SettingsRow } from "./SettingsRow";

export function MailAccountAccessModal(props: { account: MailAccount; onClose: () => void }) {
  const m = () => copy().mail;
  const surface = signal<MailGrantSurface>("bot");
  const saving = signal(false);
  const newProjectDir = signal("");
  const newAllowEntry = signal("");

  const isRemote = () => runtime.hosted;
  const grant = (): MailAgentGrant => mailStore.grantFor(props.account.id, surface());

  const bots = () => (runtime.snapshot?.bots ?? []).filter((b) => !b.archived_at);
  const knownProjectDirs = (): string[] => {
    const set = new Set<string>();
    for (const s of runtime.snapshot?.sessions ?? []) {
      if (s.kind === "project" && s.project_dir) set.add(s.project_dir);
    }
    for (const d of grant().scope_ids) set.add(d);
    return [...set].sort();
  };

  async function savePatch(patch: Partial<MailAgentGrant>): Promise<void> {
    const api = runtime.client;
    if (!api || saving()) return;
    saving.set(true);
    try {
      const updated = await api.upsertMailAccountGrant(props.account.id, {
        surface: surface(),
        ...patch,
      });
      const rest = mailStore.grants().filter((g) => !(g.account_id === updated.account_id && g.surface === updated.surface));
      mailStore.grants.set([...rest, updated]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      saving.set(false);
    }
  }

  function toggleScopeId(id: string): void {
    const cur = grant().scope_ids;
    const exists = cur.includes(id);
    if (!exists && isRemote()) return;
    const next = exists ? cur.filter((x) => x !== id) : [...cur, id];
    void savePatch({ scope_mode: "selected", scope_ids: next });
  }

  function addCustomProjectDir(): void {
    const dir = newProjectDir().trim();
    if (!dir || isRemote()) return;
    const cur = grant().scope_ids;
    if (!cur.includes(dir)) {
      void savePatch({ scope_mode: "selected", scope_ids: [...cur, dir] });
    }
    newProjectDir.set("");
  }

  function addAllowlistEntry(): void {
    const raw = newAllowEntry().trim();
    if (!raw || isRemote()) return;
    const check = normalizeSendAllowlistEntry(raw);
    if (!check.ok) {
      showToast(check.error);
      return;
    }
    const cur = grant().send_allowlist;
    if (!cur.includes(check.value)) {
      void savePatch({ send_allowlist: [...cur, check.value] });
    }
    newAllowEntry.set("");
  }

  function removeAllowlistEntry(entry: string): void {
    void savePatch({ send_allowlist: grant().send_allowlist.filter((e) => e !== entry) });
  }

  return (
    <Modal
      title={`${m().agentAccessTitle} · ${props.account.email}`}
      closeLabel={copy().common.close}
      onClose={props.onClose}
      width={560}
    >
      <View testID="mail-access-modal" class="flex-col gap-3.5">
        {/* Surface Tabs: Bot vs Project Sessions */}
        <View class="flex-row gap-2">
          <Button
            testID="mail-access-tab-bot"
            size="sm"
            variant={surface() === "bot" ? "primary" : "secondary"}
            onPress={() => surface.set("bot")}
          >
            {m().agentAccessSurfaceBot}
          </Button>
          <Button
            testID="mail-access-tab-project"
            size="sm"
            variant={surface() === "project" ? "primary" : "secondary"}
            onPress={() => surface.set("project")}
          >
            {m().agentAccessSurfaceProject}
          </Button>
        </View>

        <If when={isRemote()}>
          <View class="px-3 py-2 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
            <Text class="text-[12px] text-ink-muted leading-[1.4]">{m().agentAccessRemoteHint}</Text>
          </View>
        </If>

        {/* Capabilities */}
        <View class="flex-col rounded-(--radius-card-sm) bg-sidebar-bg border border-line px-3 pb-2.5">
          <SettingsRow title={m().grantReadLabel} desc={m().grantReadDesc}>
            <Switch
              testID="mail-grant-read"
              label={m().grantReadLabel}
              checked={grant().can_read}
              disabled={saving() || (isRemote() && !grant().can_read)}
              onChange={(v) => void savePatch({ can_read: v })}
            />
          </SettingsRow>
          <SettingsRow title={m().grantComposeLabel} desc={m().grantComposeDesc}>
            <Switch
              testID="mail-grant-compose"
              label={m().grantComposeLabel}
              checked={grant().can_compose}
              disabled={saving() || (isRemote() && !grant().can_compose)}
              onChange={(v) => void savePatch({ can_compose: v })}
            />
          </SettingsRow>
          <SettingsRow title={m().grantOrganizeLabel} desc={m().grantOrganizeDesc}>
            <Switch
              testID="mail-grant-organize"
              label={m().grantOrganizeLabel}
              checked={grant().can_organize}
              disabled={saving() || (isRemote() && !grant().can_organize)}
              onChange={(v) => void savePatch({ can_organize: v })}
            />
          </SettingsRow>
          <SettingsRow title={m().grantManageLabel} desc={m().grantManageDesc} last>
            <Switch
              testID="mail-grant-manage"
              label={m().grantManageLabel}
              checked={grant().can_manage}
              disabled={saving() || (isRemote() && !grant().can_manage)}
              onChange={(v) => void savePatch({ can_manage: v })}
            />
          </SettingsRow>
        </View>

        {/* Scope */}
        <View class="flex-col gap-2 p-3 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[13px] font-semibold text-ink">{m().grantScopeLabel}</Text>
            <View class="w-[150px]">
              <Select
                testID="mail-grant-scope-mode"
                size="sm"
                ariaLabel={m().grantScopeLabel}
                value={grant().scope_mode}
                options={[
                  { value: "selected", label: m().grantScopeSelected },
                  ...(!isRemote() || grant().scope_mode === "all" ? [{ value: "all", label: m().grantScopeAll }] : []),
                ]}
                onChange={(v) => void savePatch({ scope_mode: v as MailGrantScopeMode })}
              />
            </View>
          </View>

          <If when={grant().scope_mode === "selected"}>
            <If
              when={surface() === "bot"}
              else={
                <View class="flex-col gap-2">
                  <If
                    when={knownProjectDirs().length > 0}
                    else={<Text class="text-[12px] text-ink-muted">{m().grantScopeProjectsEmpty}</Text>}
                  >
                    <View class="flex-col gap-1.5">
                      <Each of={knownProjectDirs()} key={(d) => d}>
                        {(dir) => (
                          <Checkbox
                            testID={`mail-scope-proj-${dir()}`}
                            checked={grant().scope_ids.includes(dir())}
                            disabled={saving() || (isRemote() && !grant().scope_ids.includes(dir()))}
                            label={dir()}
                            onChange={() => toggleScopeId(dir())}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                  <If when={!isRemote()}>
                    <View class="flex-row items-center gap-2 pt-1">
                      <Input
                        testID="mail-scope-add-project-input"
                        value={newProjectDir()}
                        onChange={(e) => newProjectDir.set(e.value)}
                        placeholder={m().grantAddProjectDirPlaceholder}
                        class="flex-1 h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
                      />
                      <Button size="sm" variant="secondary" disabled={!newProjectDir().trim()} onPress={addCustomProjectDir}>
                        {m().grantAddBtn}
                      </Button>
                    </View>
                  </If>
                </View>
              }
            >
              <If
                when={bots().length > 0}
                else={<Text class="text-[12px] text-ink-muted">{m().grantScopeBotsEmpty}</Text>}
              >
                <View class="flex-col gap-1.5">
                  <Each of={bots()} key={(b) => b.id}>
                    {(bot) => (
                      <Checkbox
                        testID={`mail-scope-bot-${bot().id}`}
                        checked={grant().scope_ids.includes(bot().id)}
                        disabled={saving() || (isRemote() && !grant().scope_ids.includes(bot().id))}
                        label={bot().name}
                        onChange={() => toggleScopeId(bot().id)}
                      />
                    )}
                  </Each>
                </View>
              </If>
            </If>
          </If>
        </View>

        {/* Auto-Send Without Per-Email Card + Allowlist + Hourly Quota */}
        <View class="flex-col gap-2.5 p-3 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
          <SettingsRow title={m().grantAutoSendLabel} desc={m().grantAutoSendDesc} last={!grant().send_without_card}>
            <Switch
              testID="mail-grant-autosend"
              label={m().grantAutoSendLabel}
              checked={grant().send_without_card}
              disabled={saving() || (isRemote() && !grant().send_without_card)}
              onChange={(v) => void savePatch({ send_without_card: v })}
            />
          </SettingsRow>

          <If when={grant().send_without_card}>
            <View class="flex-col gap-2 pt-1">
              <Text class="text-[12px] font-medium text-ink">{m().grantAllowlistLabel}</Text>
              <If when={grant().send_allowlist.length > 0}>
                <View class="flex-row flex-wrap gap-1.5">
                  <Each of={grant().send_allowlist} key={(e) => e}>
                    {(entry) => (
                      <View class="flex-row items-center gap-1 px-2 py-0.5 rounded-(--radius-control-sm) bg-input-bg border border-line">
                        <Text class="text-[12px] text-ink">{entry()}</Text>
                        <Button size="sm" variant="ghost" onPress={() => removeAllowlistEntry(entry())}>
                          ×
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
              <If when={!isRemote()}>
                <View class="flex-row items-center gap-2">
                  <Input
                    testID="mail-grant-allowlist-input"
                    value={newAllowEntry()}
                    onChange={(e) => newAllowEntry.set(e.value)}
                    placeholder={m().grantAllowlistPlaceholder}
                    class="flex-1 h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
                  />
                  <Button
                    testID="mail-grant-allowlist-add"
                    size="sm"
                    variant="secondary"
                    disabled={!newAllowEntry().trim()}
                    onPress={addAllowlistEntry}
                  >
                    {m().grantAddBtn}
                  </Button>
                </View>
              </If>
              <SettingsRow title={m().grantHourlyLimitLabel} desc={m().grantHourlyLimitDesc} last>
                <View class="w-[100px]">
                  <Select
                    testID="mail-grant-hourly-limit"
                    size="sm"
                    ariaLabel={m().grantHourlyLimitLabel}
                    value={String(grant().send_hourly_limit)}
                    options={[5, 10, 20, 50, 100]
                      .filter((n) => !isRemote() || n <= grant().send_hourly_limit)
                      .map((n) => ({ value: String(n), label: `${n}/h` }))}
                    onChange={(v) => void savePatch({ send_hourly_limit: Number(v) })}
                  />
                </View>
              </SettingsRow>
            </View>
          </If>
        </View>

        {/* Ungated Agents Read Opt-In (Antigravity / ZCode) */}
        <View class="flex-col rounded-(--radius-card-sm) bg-sidebar-bg border border-line px-3 pb-2.5">
          <SettingsRow title={m().grantUngatedReadLabel} desc={m().grantUngatedReadDesc} last>
            <Switch
              testID="mail-grant-ungated-read"
              label={m().grantUngatedReadLabel}
              checked={grant().allow_ungated_agents}
              disabled={saving() || (isRemote() && !grant().allow_ungated_agents)}
              onChange={(v) => void savePatch({ allow_ungated_agents: v })}
            />
          </SettingsRow>
        </View>
      </View>
    </Modal>
  );
}
