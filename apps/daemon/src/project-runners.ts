/**
 * Project sessions' agents (ADR 0095, ADR 0099): each session runs the agent it was started with,
 * Claude Code (`project-runner.ts`), Codex (`project-runner-codex.ts`), Antigravity
 * (`project-runner-agy.ts`) or Grok (`project-runner-grok.ts`). This only sends a line,
 * an answer, a Stop or a change to the runner of the session's agent. Every agent has a runner of
 * its own: no session falls through to another agent's.
 */
import type { AgentUsageWindow, ProjectAgent } from "@real-bot/protocol";
import type { ResolvedAgent } from "./agents/runtime";
import type { AgyLaunch } from "./engine/agent/drivers/agy";
import type { CommandMemory } from "./project-acp";
import { createAgyProjectRunner } from "./project-runner-agy";
import { createGrokProjectRunner } from "./project-runner-grok";
import { createAcpProjectRunner, OPENCODE_PROJECT_PROFILE, ZCODE_PROJECT_PROFILE } from "./project-runner-acp";
import type { AcpLaunch } from "./agents/opencode-acp";
import type { RpcPeer } from "./engine/agent/jsonrpc";
import { createCompletionsClient, type CompletionsClient } from "./completions";
import { createCodexProjectRunner } from "./project-runner-codex";
import { createEndpointProjectRunner } from "./project-runner-endpoint";
import { createConsultDesk } from "./project-consult";
import type { MailService } from "./mail/service";
import type { MailSupervisor } from "./mail/supervisor";
import type { ProjectRunner, ProjectRunnerDeps } from "./project-runner";
import { createProjectRunner } from "./project-runner";
import type { WakeWatch } from "./wake";
import type { ShellStream } from "./workspace-tools";

export type ProjectRunnersDeps = ProjectRunnerDeps & {
  /** The Codex a Codex session's run starts; a test brings its stand-in. */
  resolveCodex?: () => Promise<ResolvedAgent>;
  /** The `agy` an Antigravity session's run starts (ADR 0111), its version and its `/quota`; a test brings stand-ins. */
  resolveAgy?: () => Promise<ResolvedAgent>;
  agyVersion?: (executable: string, env: Record<string, string>) => Promise<string>;
  agyQuota?: (executable: string, env: Record<string, string>) => Promise<AgentUsageWindow[]>;
  /** Discarding a session's own record from `agy`'s history; a test brings its stand-in. */
  agyDiscard?: (agy: AgyLaunch, sessionId: string) => Promise<void>;
  /** The commands `agy` offered in each directory, kept for the `/` list. */
  agyCommands?: CommandMemory;
  /** The Grok a Grok session's run starts on an account (ADR 0115), how long a call waits on a card, its billing, and its `/` commands; a test brings stand-ins. */
  resolveGrok?: (configDir: string | null) => Promise<ResolvedAgent>;
  grokHoldMs?: number;
  grokBilling?: (rpc: RpcPeer) => Promise<{ percent: number | null; end: number | null }>;
  grokCommands?: CommandMemory;
  /** The OpenCode a project session's run starts, its `/` commands and session cleanup; a test brings stand-ins. */
  resolveOpenCode?: () => Promise<ResolvedAgent>;
  opencodeCommands?: CommandMemory;
  opencodeDiscard?: (agent: AcpLaunch, sessionId: string) => Promise<void>;
  /** The ZCode a project session's run starts and its `/` commands; a test brings stand-ins. */
  resolveZCode?: () => Promise<ResolvedAgent>;
  zcodeCommands?: CommandMemory;
  /** How often a consultant's call looks at it (ADR 0116); a test's is short. */
  consultPollMs?: number;
  /** How long a consultant's call waits before saying it is still at it, whatever the asking agent; a test's is short. */
  consultWaitMs?: number;
  /** Optional mail supervisor & service for authorized project-session mail tools (ADR 0126). */
  mail?: MailSupervisor;
  mailService?: MailService;
  /** Completion client, shell stream hub, and local-endpoint override for built-in `endpoint` project sessions. */
  completions?: CompletionsClient;
  streams?: ShellStream;
  wake?: WakeWatch;
  localEndpoint?: (baseUrl: string) => boolean;
  endpointShellTimeoutMs?: number;
};

export function createProjectRunners(deps: ProjectRunnersDeps): ProjectRunner {
  const { store } = deps;
  // Consultants (ADR 0116) run on these same runners: the desk reaches them through the whole.
  let whole: ProjectRunner | null = null;
  const consult = createConsultDesk({
    store,
    runner: () => whole!,
    ...(deps.mail ? { mail: deps.mail } : {}),
    ...(deps.mailService ? { mailService: deps.mailService } : {}),
    ...(deps.consultPollMs !== undefined ? { pollMs: deps.consultPollMs } : {}),
    ...(deps.consultWaitMs !== undefined ? { waitMs: deps.consultWaitMs } : {}),
  });
  const runners: Record<ProjectAgent, ProjectRunner> = {
    claude_code: createProjectRunner({ ...deps, consult }),
    codex: createCodexProjectRunner({ store, consult, onTool: deps.onTool, ...(deps.resolveCodex ? { resolve: deps.resolveCodex } : {}) }),
    antigravity: createAgyProjectRunner({
      store, consult, onTool: deps.onTool, ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}), ...(deps.resolveAgy ? { resolve: deps.resolveAgy } : {}),
      ...(deps.agyVersion ? { version: deps.agyVersion } : {}), ...(deps.agyCommands ? { commands: deps.agyCommands } : {}),
      ...(deps.agyQuota ? { quota: deps.agyQuota } : {}), ...(deps.agyDiscard ? { discard: deps.agyDiscard } : {}),
    }),
    grok: createGrokProjectRunner({
      store, consult, onTool: deps.onTool, ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}), ...(deps.resolveGrok ? { resolve: deps.resolveGrok } : {}),
      ...(deps.grokHoldMs !== undefined ? { holdMs: deps.grokHoldMs } : {}), ...(deps.grokBilling ? { billing: deps.grokBilling } : {}),
      ...(deps.grokCommands ? { commands: deps.grokCommands } : {}),
    }),
    opencode: createAcpProjectRunner(OPENCODE_PROJECT_PROFILE, {
      store, consult, onTool: deps.onTool, ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}),
      ...(deps.resolveOpenCode ? { resolve: deps.resolveOpenCode } : {}),
      ...(deps.opencodeCommands ? { commands: deps.opencodeCommands } : {}),
      ...(deps.opencodeDiscard ? { discard: deps.opencodeDiscard } : {}),
    }),
    zcode: createAcpProjectRunner(ZCODE_PROJECT_PROFILE, {
      store, consult, onTool: deps.onTool, ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}),
      ...(deps.resolveZCode ? { resolve: deps.resolveZCode } : {}),
      ...(deps.zcodeCommands ? { commands: deps.zcodeCommands } : {}),
    }),
    endpoint: createEndpointProjectRunner({
      store,
      completions: deps.completions ?? createCompletionsClient(),
      consult,
      onTool: deps.onTool,
      ...(deps.streams ? { streams: deps.streams } : {}),
      ...(deps.wake ? { wake: deps.wake } : {}),
      ...(deps.localEndpoint ? { localEndpoint: deps.localEndpoint } : {}),
      ...(deps.endpointShellTimeoutMs !== undefined ? { shellTimeoutMs: deps.endpointShellTimeoutMs } : {}),
    }),
  };
  const all = Object.values(runners);
  // A row older than the agent column is Claude Code's (`projectOf` reads it so).
  const of = (sessionId: string): ProjectRunner => runners[store.projectOf(sessionId)?.agent ?? "claude_code"];
  const ofRun = (runId: string): ProjectRunner => of(store.getAgentRun(runId).session_id);
  /** A line of yours that quotes a mail puts it in the agent's conversation, as reading it would (ADR 0126). */
  const noteQuotedMail = (message: { id: string; session_id: string }): void => {
    if (store.hasMailTaint("message", message.id)) store.markMailTaint("session", message.session_id);
  };
  whole = {
    heard: (message) => {
      noteQuotedMail(message);
      of(message.session_id).heard(message);
    },
    noteEdited: (result) => {
      noteQuotedMail(result.message);
      of(result.message.session_id).noteEdited(result);
    },
    answer: (runId, allow) => ofRun(runId).answer(runId, allow),
    answerAsk: (sessionId, askId, input) => of(sessionId).answerAsk(sessionId, askId, input),
    // A session's consultants stop with it (ADR 0116): its Stop, its history cleared, it deleted.
    stop: (runId) => {
      const run = ofRun(runId).stop(runId);
      consult.stopConsultants(run.session_id);
      return run;
    },
    stopSession: (sessionId) => {
      consult.stopConsultants(sessionId);
      of(sessionId).stopSession(sessionId);
    },
    // Its consultants' records go with it (ADR 0116): each on its own agent, a Claude Code session's Antigravity one too.
    discardAgentSession: (sessionId) => {
      store.clearMailTaint("session", sessionId);
      for (const consultant of store.consultantsOf(sessionId)) of(consultant).discardAgentSession?.(consultant);
      of(sessionId).discardAgentSession?.(sessionId);
    },
    // A consultant's task stops that consultant; any other is the agent's own.
    stopTask: (runId, taskId) => (consult.stopTask(runId, taskId) ? store.getAgentRun(runId) : ofRun(runId).stopTask(runId, taskId)),
    taskOutput: (runId, taskId) => ofRun(runId).taskOutput(runId, taskId),
    tune: (sessionId, change) => of(sessionId).tune(sessionId, change),
    resumeAfterLimits: (now) => {
      for (const runner of all) runner.resumeAfterLimits?.(now);
    },
    async idle() {
      await Promise.all(all.map((runner) => runner.idle()));
    },
    close() {
      consult.close();
      for (const runner of all) runner.close();
    },
  };
  return whole;
}
