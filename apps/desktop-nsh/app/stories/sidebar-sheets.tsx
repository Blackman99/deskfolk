/**
 * The dialogs that create things from the sidebar: a new Bot, a new group, a new project session
 * (and carrying a terminal session on). The shell mounts them from the runtime's own flags
 * (`createBotOpen`, `createGroupOpen`, `createProjectOpen`), as `Shell.svelte` does; the buttons
 * here set them as the sidebar's menus do. `story-read` asks the runtime itself (a fresh GET of the
 * snapshot) what exists, so a test can see what a sheet created. `host.params.slowCreate` (ms) holds
 * `runtime.createBot` that long before it asks the runtime, so a test sees the sheet while a Bot is
 * being made.
 */
import { host, Scroll, signal, Text, View } from "nsh";
import { AGENT_KINDS, isLocalProjectAgent, PROJECT_AGENTS, type AgentsStatusResponse, type ClaudeCodeStatus, type LocalProjectAgent, type ProjectAgent } from "@real-bot/protocol";
import { rememberAgentsStatus, rememberClaudeStatus } from "../src/m/chat/project-agent-options.svelte";
import { runtime } from "../src/runtime";
import { CreateBotSheet } from "../src/ui/sidebar/CreateBotSheet";
import { CreateGroupSheet } from "../src/ui/sidebar/CreateGroupSheet";
import { ProjectSessionSheet } from "../src/ui/sidebar/ProjectSessionSheet";

const slowCreate = Number((host.params as { slowCreate?: number }).slowCreate ?? 0);
if (slowCreate > 0) {
  const real = runtime.createBot.bind(runtime);
  Object.defineProperty(runtime, "createBot", {
    configurable: true,
    value: async (body: Parameters<typeof real>[0]) => {
      await new Promise((resolve) => setTimeout(resolve, slowCreate));
      return real(body);
    },
  });
}

const installedParam = (host.params as { installedAgents?: ProjectAgent[] }).installedAgents;
function applyInstalledAgents() {
  if (installedParam === undefined) return;
  const has = (agent: ProjectAgent) => installedParam.includes(agent);
  rememberClaudeStatus({ path: has("claude_code") ? "/usr/local/bin/claude" : null, logged_in: has("claude_code") ? true : null } as unknown as ClaudeCodeStatus);
  rememberAgentsStatus({
    items: PROJECT_AGENTS.filter((a): a is Exclude<LocalProjectAgent, "claude_code"> => a !== "claude_code" && isLocalProjectAgent(a)).map((runner) => ({
      runner, custom_id: null, label: AGENT_KINDS[runner].label, path: has(runner) ? `/usr/local/bin/${runner}` : null,
      source: has(runner) ? "path" : null, version: null, logged_in: has(runner) ? true : null, auth: null,
      login_command: null, models: [], default_model: null, proxy: null, proxy_source: null,
      checked_at: "2026-11-01T10:00:00.000Z", error: null,
    })),
    custom_agents: [],
  } satisfies AgentsStatusResponse);
}
applyInstalledAgents();
if (installedParam !== undefined && !installedParam.includes("endpoint")) {
  const snapDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(runtime), "snapshot")!;
  const realSnap = snapDesc.get!;
  Object.defineProperty(runtime, "snapshot", {
    configurable: true,
    set: snapDesc.set,
    get() {
      const snap = realSnap.call(runtime);
      return { ...snap, providers: [] };
    },
  });
}

/**
 * `host.params.fakeSessions`: the agents' terminal sessions are made up, so the import sheet has
 * something to list (the isolated runtime has no terminal sessions of its own). Claude Code's `c1`,
 * Codex's `x1` and Grok's `g1` ran in the same directory; Antigravity has none.
 */
const fakeSessions = Boolean((host.params as { fakeSessions?: boolean }).fakeSessions);
function fakeAgentSessions() {
  const api = runtime.client;
  if (!fakeSessions || !api) return;
  const listing = (id: string, agent: string, title: string) => ({
    session_id: id, config_dir: null, title, cwd: "/Users/a/proj", git_branch: null, modified_at: "2026-11-01T10:00:00.000Z", size: 10, agent,
  });
  Object.defineProperty(api, "agentSessions", {
    configurable: true,
    value: async (agent: string) => ({
      items: agent === "antigravity" ? []
        : agent === "codex" ? [listing("x1", "codex", "Codex thread")]
        : agent === "grok" ? [listing("g1", "grok", "Grok session")]
        : [listing("c1", "claude_code", "Claude thread")],
      error: null,
    }),
  });
}

function StoryButton(props: { id: string; label: string; onPress: () => void }) {
  return (
    <View role="button" testID={props.id} onPress={props.onPress} class="px-2 py-1 border border-line rounded-(--radius-sm)">
      <Text class="text-[12px] text-ink">{props.label}</Text>
    </View>
  );
}

export default function SidebarSheets() {
  const read = signal("");
  const refresh = async () => {
    const api = runtime.client;
    if (!api) return;
    const fresh = await api.snapshot();
    read.set(
      JSON.stringify({
        bots: fresh.bots.map((bot) => ({ name: bot.name, runner: bot.runner ?? "", duties: bot.duties, model: bot.model ?? "" })),
        groups: fresh.sessions.filter((s) => s.kind === "group").map((s) => s.name),
        projects: fresh.sessions.filter((s) => s.kind === "project").map((s) => ({ dir: s.project_dir, agent: s.project_agent ?? "claude_code" })),
      }),
    );
  };
  const visibleBots = () => runtime.snapshot.bots.filter((bot) => !bot.archived_at);

  return (
    <View class="flex-1 bg-pane">
      <View class="flex-row flex-wrap items-center gap-2 p-2 border-b border-line">
        <StoryButton id="story-open-bot" label="new bot" onPress={() => (runtime.createBotOpen = true)} />
        <StoryButton id="story-open-group" label="new group" onPress={() => (runtime.createGroupOpen = true)} />
        <StoryButton id="story-open-project" label="new project" onPress={() => runtime.openCreateProject("new", "claude_code")} />
        <StoryButton id="story-open-codex" label="new codex project" onPress={() => runtime.openCreateProject("new", "codex")} />
        <StoryButton id="story-open-antigravity" label="new antigravity project" onPress={() => runtime.openCreateProject("new", "antigravity")} />
        <StoryButton id="story-open-grok" label="new grok project" onPress={() => runtime.openCreateProject("new", "grok")} />
        <StoryButton id="story-open-import" label="carry on" onPress={() => (fakeAgentSessions(), runtime.openCreateProject("import", "claude_code"))} />
        <StoryButton id="story-read" label="read" onPress={() => void refresh()} />
        <Text testID="story-open" class="text-[12px] text-ink-muted">
          {`open:${runtime.createBotOpen ? "bot," : ""}${runtime.createGroupOpen ? "group," : ""}${runtime.createProjectOpen ? "project" : ""}`}
        </Text>
      </View>
      <Scroll class="flex-1">
        <Text testID="story-state" class="p-2 text-[11px] text-ink-muted">{read()}</Text>
      </Scroll>
      <If when={runtime.createBotOpen}>
        <CreateBotSheet onClose={() => (runtime.createBotOpen = false)} />
      </If>
      <If when={runtime.createProjectOpen}>
        <ProjectSessionSheet mode={runtime.createProjectMode} agent={runtime.createProjectAgent} onClose={() => (runtime.createProjectOpen = false)} />
      </If>
      <If when={runtime.createGroupOpen}>
        <CreateGroupSheet bots={visibleBots()} onClose={() => (runtime.createGroupOpen = false)} />
      </If>
    </View>
  );
}
