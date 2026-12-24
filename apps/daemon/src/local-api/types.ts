import type { ProjectQuery, ProjectRunner } from "../project-runner";
import type { ClientEvent, RuntimeResponse, RuntimeSnapshot, ToolFrame } from "@real-bot/protocol";
import type { Ablation } from "../ablation";
import type { ClaudeCodeProbe } from "../claude-code/probe";
import type { ClaudeUsageProbe } from "../claude-code/usage";
import type { ClaudeCommandList } from "../claude-code/commands";
import type { ClaudeContextWindowProbe } from "../claude-code/context-window";
import type { ClaudeModelList } from "../claude-code/models";
import type { CompletionsClient } from "../completions";
import type { AgentQuery } from "../engine/agent-runner";
import type { RuntimeLifecycle } from "../lifecycle";
import type { McpHost } from "../mcp-host";
import { PresenceManager } from "../notifications";
import { Quiesce, TurnAdmission } from "../quiesce";
import type { GotifyFetch, GotifyPushService } from "../remote/gotify";
import type { MailSupervisor } from "../mail/supervisor";
import type { ScreenService } from "../remote/screen";
import type { CanonicalEncoder } from "../request-digest";
import type { Scheduler } from "../scheduler";
import { EventStream } from "../session-events";
import type { Store } from "../store";
import type { RequestScope } from "../store/receipts";
import type { SharedInstall } from "../store/schema-gate";
import { StreamHub, type StreamRead } from "../streams";
import { Terminals } from "../terminals";
import type { TurnEngine } from "../turn-engine";
import type { TrashMover } from "../workspace-trash";

export type SocketData = {
  authed: boolean;
  sync?: boolean;
  binaryStreams?: boolean;
};

export type LocalApiOptions = {
  store: Store;
  token: string;
  onQuit?: () => void;
  engine?: TurnEngine;
  completions?: CompletionsClient;
  /**
   * Which endpoints are model servers on this computer or network (ADR 0067): probed for their
   * models' windows, given local time limits and checked for cut prompts. Tests that stand a fake
   * cloud endpoint up on 127.0.0.1 turn it off.
   */
  localEndpoint?: (baseUrl: string) => boolean;
  /** What a transcription reaches the speech endpoint with (ADR 0073); tests answer for it. */
  speechFetch?: typeof fetch;
  /** What outbound Gotify push requests use; tests replace it. */
  gotifyFetch?: GotifyFetch;
  sleep?: (ms: number) => Promise<void>;
  mcp?: McpHost;
  /** Skip the calendar ticker (tests that drive `engine.fireRoutine` themselves). */
  schedule?: boolean;
  /** Keep a Mac on power out of idle sleep while work is under way (`keep-awake.ts`); only the daemon's own entry sets it. */
  keepAwake?: boolean;
  now?: () => Date;
  canonicalEncoder?: CanonicalEncoder;
  admission?: TurnAdmission;
  remoteStatus?: () => NonNullable<RuntimeSnapshot["remoteStatus"]>;
  /** The remote screen's switch and sessions, set from the window only (ADR 0056). */
  screen?: ScreenService;
  /**
   * Dev-only bridge to the pairing side of the setup channel. The packaged window reaches it over
   * its inherited socketpair, which a source build has no way to obtain; absent in production, and
   * the route 404s without it.
   */
  devSetup?: (request: unknown) => Promise<unknown>;
  runtimeInfo?: () => RuntimeResponse;
  lifecycle?: RuntimeLifecycle;
  onHandoff?: () => void;
  onRuntimeStop?: () => void;
  policyV1?: boolean;
  pushSettingsV2?: boolean;
  /** Where Deskfolk's own zsh shell integration is written, for terminals the person opens. */
  dataDir?: string;
  /** How workspace files reach the Trash; the Mac's own Trash when absent. */
  trash?: TrashMover;
  /** Side-calls switched off for a benchmark (see `ablation.ts`); ignored when `engine` is given. */
  ablation?: Ablation;
  /**
   * Runs once the engine is up and before the scheduler starts, whose first tick is immediate: boot
   * tells you what a restart cut off (ADR 0041) before a check-back or routine that fell due while
   * the daemon was down can wake a Bot.
   */
  beforeScheduler?: (engine: TurnEngine) => void;
  /**
   * The installed app that shares this database, as boot reads it for the engine level
   * (`raiseEngineLevel`); null or absent when none does. `POST /v1/capabilities/raise` names it in
   * the log line when a developer's opt-in lets the level past it.
   */
  installedApp?: () => SharedInstall | null;
  /** Where that route writes what it did: daemon.log, as boot does. */
  log?: (line: string) => void;
  /** What the daemon knows of the user's own Claude Code (ADR 0061); one is made when absent. */
  claudeCode?: ClaudeCodeProbe;
  /** Test stand-in for probing Claude Code while keeping the store-backed `createClaudeCodeProbe` wiring intact. */
  claudeDescribe?: (deps: import("../claude-code/status").DescribeDeps) => Promise<import("@real-bot/protocol").ClaudeCodeStatus>;
  /** Your Claude plan's usage, asked of that Claude Code; one is made when absent. */
  claudeUsage?: ClaudeUsageProbe;
  /** Each Claude account's models, as Claude Code's `/model` lists them (ADR 0095). */
  claudeModels?: ClaudeModelList;
  /** Authoritative context window size per Claude account and model, via `getContextUsage`. */
  claudeContextWindow?: ClaudeContextWindowProbe;
  /** The slash commands Claude Code offers an account in a directory (ADR 0098). */
  claudeCommands?: ClaudeCommandList;
  /** What typing `/` offers in a Codex session: the commands the app carries out and the directory's skills (ADR 0099). */
  codexCommands?: import("../agents/codex-commands").CodexCommandList;
  /** Your terminal sessions of each agent, listed and read for carrying on (ADR 0095); one is made when absent. */
  agentSessions?: import("../agents/agent-sessions").AgentSessions;
  /** The commands `agy` offered in each directory, as its project sessions' runs heard them (ADR 0111). */
  agyCommands?: import("../project-acp").CommandMemory;
  /** Project sessions' `agy` (ADR 0111), its `--version` and its `/quota` windows; a test's stand-ins. */
  projectAgy?: () => Promise<import("../agents/runtime").ResolvedAgent>;
  projectAgyVersion?: (executable: string, env: Record<string, string>) => Promise<string>;
  projectAgyQuota?: (executable: string, env: Record<string, string>) => Promise<import("@real-bot/protocol").AgentUsageWindow[]>;
  /** A test's stand-in for discarding an Antigravity session's own record once the session is deleted or cleared. */
  projectAgyDiscard?: (agy: import("../engine/agent/drivers/agy").AgyLaunch, sessionId: string) => Promise<void>;
  /** The commands Grok offered in each directory, as its project sessions' runs and `/` lists heard them (ADR 0115). */
  grokCommands?: import("../project-acp").CommandMemory;
  /** Project sessions' Grok on an account (ADR 0115), how long a call waits on a card before Grok is told it waits, and its billing; a test's stand-ins. */
  projectGrok?: (configDir: string | null) => Promise<import("../agents/runtime").ResolvedAgent>;
  projectGrokHoldMs?: number;
  projectGrokBilling?: (rpc: import("../engine/agent/jsonrpc").RpcPeer) => Promise<{ percent: number | null; end: number | null }>;
  /** The commands OpenCode and ZCode offered in each directory, and test stand-ins for their project runners. */
  opencodeCommands?: import("../project-acp").CommandMemory;
  projectOpenCode?: () => Promise<import("../agents/runtime").ResolvedAgent>;
  projectOpenCodeDiscard?: (agent: import("../agents/opencode-acp").AcpLaunch, sessionId: string) => Promise<void>;
  zcodeCommands?: import("../project-acp").CommandMemory;
  projectZCode?: () => Promise<import("../agents/runtime").ResolvedAgent>;
  /** Stands in for the Agent SDK's `query` in tests, so no Claude Code is started. */
  agentQuery?: AgentQuery;
  /** Project sessions' Claude Code (ADR 0095); a test's stand-in for the SDK's query. */
  projectQuery?: ProjectQuery;
  /** How long a project session's run waits once its tasks have all ended; a test's is short. */
  /** How often a consultant's call looks at it (ADR 0116); a test's is short. */
  projectConsultPollMs?: number;
  /** How long a consultant's call waits before saying it is still at it (ADR 0116); a test's is short. */
  projectConsultWaitMs?: number;
  projectSettleMs?: number;
  /** Project sessions' Codex (ADR 0099); a test's stand-in app-server. */
  projectCodex?: () => Promise<import("../agents/runtime").ResolvedAgent>;
  /** What the daemon knows of your other local agents (ADR 0079); one is made when absent. */
  agents?: import("../agents/status").AgentProbe;
  /** Test stand-in for probing one local agent while keeping the store-backed `createAgentProbe` wiring intact. */
  agentDescribe?: import("../agents/status").AgentProbeDeps["describe"];
  /** Their usage; one is made when absent. */
  agentUsage?: import("../agents/usage").AgentUsageProbe;
  /** Every agent's usage in one answer (ADR 0080); one is made from the two above when absent. */
  usage?: import("../agents/usage-overview").UsageOverview;
};

export type LocalApi = {
  dispatchBusiness: (request: Request, scope: RequestScope) => Promise<Response>;
  fetch: (request: Request, server: Bun.Server<SocketData>) => Promise<Response | undefined>;
  websocket: {
    data: SocketData;
    open: (ws: Bun.ServerWebSocket<SocketData>) => void;
    message: (ws: Bun.ServerWebSocket<SocketData>, message: string | Buffer) => void;
    close: (ws: Bun.ServerWebSocket<SocketData>) => void;
  };
  publish: (event: ClientEvent) => void;
  engine: TurnEngine;
  /** Project sessions' runs (ADR 0095). */
  projects: ProjectRunner;
  scheduler: Scheduler | null;
  quiesce: Quiesce;
  subscribeSync: EventStream["subscribe"];
  syncCursor: EventStream["cursor"];
  terminals: Terminals;
  streams: StreamHub;
  /** Start sending a stream to one watcher, from a byte offset, with its backlog first. */
  watchStream: (id: string, watcher: string, from: number) => void;
  unwatchStream: (id: string, watcher: string) => void;
  /** Stream frames, with the watchers they are meant for; the remote link routes by device id. */
  subscribeStreams: (listener: (id: string, read: StreamRead, watchers: readonly string[]) => void) => () => void;
  subscribeTools: (listener: (frame: ToolFrame) => void) => () => void;
  presence: PresenceManager;
  gotify: GotifyPushService;
  mail: MailSupervisor;
};
