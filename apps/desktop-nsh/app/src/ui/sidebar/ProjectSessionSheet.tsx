/**
 * A project session (`ProjectSessionSheet.svelte`, ADR 0095), in one of two errands: `new` picks
 * the agent, then a directory to start in; `import` picks the agent, then a terminal session to
 * carry on, by the directory it ran in. The import sheet offers the agents whose terminal sessions
 * can be carried on (`PROJECT_AGENT_CAPS`). Mounted only while open, so a fresh mount is the reset.
 *
 * Props: `mode` (default `new`), `agent` (the one it opens on: the one whose "new" was chosen),
 * `onClose`. The directories are `ProjectDirPicker`'s, held until the listing is in: the terminal's
 * directories would otherwise land above the app's under your pointer.
 */
import { computed, effect, signal, Text, untracked, View } from "nsh";
import { PROJECT_AGENT_CAPS, type ProjectAgent } from "@real-bot/protocol";
import { agentsStatus, claudeStatus, loadAgentsStatus, loadClaudeStatus, projectAgentsChecking } from "../../m/chat/project-agent-options.svelte";
import { loadAgentSessions, type ImportListing } from "../../m/sidebar/import-claude-session";
import { installedProjectAgents } from "../../m/sidebar/project-groups";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { Icon } from "../Icon";
import { reduceMotion } from "../interface/motion";
import { Modal, narrowWindow } from "../Modal";
import { FieldError, FieldHint } from "../settings/provider-fields";
import { ProjectAgentTiles } from "./ProjectAgentTiles";
import { ProjectDirPicker } from "./ProjectDirPicker";

export function ProjectSessionSheet(props: { mode?: "new" | "import"; agent?: ProjectAgent; onClose: () => void }) {
  const t = () => copy();
  const mode = () => props.mode ?? "new";

  effect(() => {
    void runtime.connection;
    const client = runtime.client;
    if (!client) return;
    untracked(() => {
      loadClaudeStatus(client);
      loadAgentsStatus(client);
    });
  });

  const agents = computed(() =>
    installedProjectAgents(claudeStatus(), agentsStatus(), runtime.snapshot.providers).filter((each) => mode() === "new" || PROJECT_AGENT_CAPS[each].importable),
  );
  const picked = signal<ProjectAgent | null>(untracked(() => props.agent ?? null));
  const agent = computed<ProjectAgent | null>(() => {
    const list = agents();
    if (list.length === 0) return null;
    const current = picked();
    return current && list.includes(current) ? current : list[0]!;
  });
  /**
   * Each installed agent's terminal sessions, read once and side by side (another agent's are asked
   * of the agent itself, which takes a moment); enough of them that a directory from last week still
   * shows. Every installed agent's place the folders; the picked agent's are listed under them.
   */
  const lists = signal<Partial<Record<ProjectAgent, ImportListing[]>>>({});
  const failed = signal<Partial<Record<ProjectAgent, boolean>>>({});
  const asked = new Set<ProjectAgent>();
  effect(() => {
    const client = runtime.client;
    const importable = agents().filter((each) => PROJECT_AGENT_CAPS[each].importable);
    for (const each of importable) {
      if (asked.has(each)) continue;
      asked.add(each);
      if (!client) {
        untracked(() => failed.set({ ...failed(), [each]: true }));
        continue;
      }
      loadAgentSessions(client, each, 120).then(
        (listed) => lists.set({ ...untracked(lists), [each]: listed }),
        // The phone, or a daemon older than this agent's list: it has none to give.
        () => failed.set({ ...untracked(failed), [each]: true }),
      );
    }
  });
  /** Held until the picked agent's list is in (or could not be had); the others join as they come. */
  const items = computed<ImportListing[] | null>(() => {
    const current = agent();
    if (!current) return null;
    return lists()[current] || failed()[current] || !PROJECT_AGENT_CAPS[current].importable ? Object.values(lists()).flat() : null;
  });
  const loadFailed = () => {
    const current = agent();
    return current ? failed()[current] === true : false;
  };

  return (
    <Modal
      testID="project-session-sheet"
      title={mode() === "import" ? t().project.importTitle : t().project.newTitle}
      closeLabel={t().common.close}
      backLabel={t().common.back}
      pageOnPhone
      width={560}
      maxHeight={0.88}
      onClose={props.onClose}
      bodyClass={narrowWindow() ? "px-4 py-[18px] gap-4" : "px-6 py-5 gap-4"}
    >
      <If
        when={agent()}
        else={
          <If
            when={projectAgentsChecking()}
            else={
              <View testID="project-agents-empty">
                <EmptyState size="inline" level={3} title={t().project.noInstalledAgents} hint={t().project.noInstalledAgentsHint}>
                  <Button
                    testID="project-agents-open-settings"
                    variant="secondary"
                    onPress={() => {
                      props.onClose();
                      if (!runtime.settingsOpen) runtime.openSettings();
                    }}
                  >
                    {t().project.openAgentsSettings}
                  </Button>
                </EmptyState>
              </View>
            }
          >
            <View testID="project-agents-loading" role="text" class="flex-row items-center gap-2">
              <Icon name="spinner" size={14} class={`tint-brand shrink-0 ${reduceMotion() ? "" : "animate-spin"}`} />
              <FieldHint>{t().project.checkingAgents}</FieldHint>
            </View>
          </If>
        }
      >
        {(current) => (
          <>
            <View testID="project-agents" class="flex-col gap-1">
              <Text class={`${narrowWindow() ? "text-[14px]" : "text-[13px]"} font-semibold text-ink-secondary mb-[2px]`}>{t().project.agentHead}</Text>
              <ProjectAgentTiles agents={agents()} agent={current()} onPick={(each) => picked.set(each)} />
            </View>
            <View class="flex-col gap-2 pt-[14px] border-t border-line">
              <Text class={`${narrowWindow() ? "text-[14px]" : "text-[13px]"} font-semibold text-ink-secondary`}>{t().project.dirsHead}</Text>
              <If
                when={loadFailed()}
                else={
                  <If when={!items()}>
                    <View testID="import-loading" role="text" class="flex-row items-center gap-2">
                      <Icon name="spinner" size={14} class={`tint-brand shrink-0 ${reduceMotion() ? "" : "animate-spin"}`} />
                      <FieldHint>{t().sidebar.importClaudeLoading}</FieldHint>
                    </View>
                  </If>
                }
              >
                <FieldError testID="import-failed">{t().sidebar.importClaudeFailed}</FieldError>
              </If>
              <If when={items() || loadFailed()}>
                {/* Keyed on the agent: another agent is a fresh picker. */}
                <Each of={[current()]} key={(each) => each}>
                  {(each) => <ProjectDirPicker agent={each()} mode={mode()} items={items()} sessions={runtime.snapshot.sessions} />}
                </Each>
              </If>
            </View>
          </>
        )}
      </If>
    </Modal>
  );
}
