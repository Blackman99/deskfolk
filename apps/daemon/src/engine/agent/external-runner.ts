/**
 * A turn run by one of your local agents other than Claude Code (ADR 0079): Codex, Grok, OpenCode,
 * ZCode, Antigravity or an ACP agent of your own. One Deskfolk turn is one fresh session of
 * the agent in the turn's work dir, as for a Claude Agent turn (ADR 0061), and wrapped in the same
 * things: the Bot's permission mode and your approvals, holds and Stop, the effect ledger and its
 * records, the app's own tools, the closing reply with its bounces. The driver (`drivers/*`) speaks
 * the agent's protocol; everything here is the same for every agent.
 *
 * The boundary, as you chose it (2026-10-10): every call the agent asks about or has the app carry
 * out is decided before it runs (`gate`); a call the app only hears of after it ran is checked
 * then, and one its permission mode would have asked about or refused (ADR 0092), or one that touched
 * an agent's credentials, stops the turn (`agent_unguarded`). For an agent that asks about nothing
 * (Antigravity) every refusal is such a stop, so its driver names the agent's own folders
 * (`ownDirs`) and the rules leave those to it, as in its terminal (addendum 2026-11-24), and of the
 * keychain refuse it only what signs an agent in or holds the app's keys (addendum 2026-11-26). A
 * call checked after it ran is not stopped over advice on how to make it (`ran`): a search of the
 * whole home folder, a path that is nowhere.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { AGENT_KINDS, type BotRunner, type CustomAgent, type Turn } from "@real-bot/protocol";
import { assembleAgentTurnInput, type AgentInputPart } from "../../context";
import { memoryDigest } from "../../context/memory-digest";
import type { ToolCall } from "../../completions";
import { GROUP_STOP_GRACE_MS, recordLiveProc } from "../../live-procs";
import { botMailChatTools } from "../../mail-tools/bot-bridge";
import { botPermission, namesSavedMail, turnReadMail } from "../../mail-tools/taint";
import { INTERRUPT_FLAG, OWN_FILE_TOOLS, builtinTools, type ChatTool, type FailKind } from "../../prompts";
import { agentSystemPrompt } from "../../prompts/agent-system";
import { editedToolDescription, promptPage, turnPromptTextsIn } from "../../prompts/book";
import { classifyMessage } from "../../route-decision";
import { inboxLabel, type Store } from "../../store";
import { ENGINE_LEVELS } from "../../store/schema-gate";
import { heardNote } from "../../turn-inbox";
import { emptyReplyNote } from "../../turn-pace";
import { classifyPath } from "../../workspace-paths";
import { BOT_PARTIAL_MAX, clipTailCodePoints, PartialCoalescer } from "../../stream-coalesce";
import { producedPaths, snapshotWorkDir } from "../../workspace-tools";
import { AGENT_MCP_PREFIX, AGENT_MCP_TOKEN_ENV, AGENT_MCP_URL_ENV, mintAgentMcp, revokeAgentMcp } from "../../agent-mcp/bridge";
import { agentMcpShim } from "../../agent-mcp/launch";
import { estimateAgentCost } from "../../agents/agent-prices";
import { claudeLaunch, killsTree } from "../../claude-code/spawn";
import { readOnlyTools } from "../tools";
import type { EffectCall } from "../custom-steps";
import type { Live } from "../types";
import type { AgentRunnerDeps, AgentTool, AgentToolBridge } from "../agent-runner";
import type { AgentDriver, AgentEvent, AgentHost, AgentSession, AppTerminal, GateAnswer } from "./driver";
import { decideAction, type AppAction } from "./policy";
import { AgentStartError } from "./drivers/acp";

/** What the runner was asked for: from the Bot, or from a ladder rung or the ticket's model (`baseReason` says which). */
export type ExternalSettings = {
  runner: Exclude<BotRunner, "claude_code">;
  custom: CustomAgent | null;
  model: string | null;
  effort: string | null;
  configDir: string | null;
  baseReason: string | null;
};

/** The resolved command and environment (`agents/runtime.ts`). */
export type ExternalLaunch = { executable: string; args: string[]; env: Record<string, string> };

const WIND_DOWN_MS = 10_000;
const LOOP_RESULT_MAX = 2_000;
const STDERR_KEEP = 8 * 1024;
const PICTURE = /\.(png|jpe?g|gif|webp)$/i;
const TERMINAL_OUTPUT_MAX = 1024 * 1024;

type ModelTotals = { input: number; output: number; cached: number; cost: number };

/** Runs one at a time what must not interleave: approvals, questions and the app's tool calls. */
function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work);
    tail = next.catch(() => undefined);
    return next;
  };
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function agentLabel(runner: BotRunner, custom: CustomAgent | null): string {
  return runner === "custom" && custom ? custom.name : AGENT_KINDS[runner].label;
}

export async function runExternalSession(input: {
  deps: AgentRunnerDeps;
  turnId: string;
  live: Live;
  current: Turn;
  bot: ReturnType<Store["getBot"]>;
  settings: ExternalSettings;
  launch: ExternalLaunch;
  driver: AgentDriver;
  root: string;
  daemonPort: () => number | null;
}): Promise<void> {
  const { deps, turnId, live, bot, settings, launch, driver, root } = input;
  const { store, publish, publishTurn, occurred, lives, active } = deps;
  let current = input.current;
  const locale = live.locale ?? "zh";
  const en = locale === "en";
  const sessionId = current.session_id;
  const level = store.capabilities().engine_level;
  const label = agentLabel(settings.runner, settings.custom);
  live.agentLabel = label;
  let triggerBody = "";
  try {
    triggerBody = store.getMessage(current.trigger_message_id).body;
  } catch {
    triggerBody = "";
  }
  try {
    store.recordTurnRoute({
      turnId,
      decision: { providerId: "", model: settings.model ?? "default", thinkingLevel: settings.effort ?? "default",
        signature: classifyMessage(triggerBody), reasonCode: `agent_${settings.runner}`, ...(settings.baseReason ? { baseReasonCode: settings.baseReason } : {}) },
      continuesPrevious: false,
    });
  } catch {
    // best-effort, as for the hop loop
  }
  deps.closeChain(sessionId, current.bot_id);
  deps.holdChain(sessionId, current.bot_id);

  const cwdRel = live.workDir ?? live.planDir ?? ".";
  const cwdClass = classifyPath(root, cwdRel);
  const cwd = cwdClass.zone === "inside" ? cwdClass.abs : root;
  try {
    mkdirSync(cwd, { recursive: true });
  } catch {
    // the workspace root always exists; a work dir that cannot be made fails the agent's spawn
  }

  // The app's own tools, less the five every agent has its own of — or none, for an agent the app
  // cannot hand them to (a driver without `appTools`).
  const listed = driver.caps.appTools && deps.mcp ? await deps.mcp.listForTurn() : { tools: [], guides: [] };
  if (!active(turnId, live)) return;
  const inEngine = store.toolsIn(current.session_id);
  const { jobs } = inEngine;
  const offered = driver.caps.appTools
    ? [
        ...builtinTools(locale, level, editedToolDescription(promptPage(store, locale)), inEngine).filter((tool) => !OWN_FILE_TOOLS.has(tool.function.name)),
        ...listed.tools,
        ...botMailChatTools(store, current.bot_id, settings.runner, locale, current.session_id),
      ]
    : [];
  const chatTools: ChatTool[] = current.mode === "readonly" ? readOnlyTools(offered, listed.guides) : offered;
  live.toolNames = new Set(chatTools.map((tool) => tool.function.name));
  const params = new Map(listed.tools.map((tool) => [tool.function.name,
    Object.keys(((tool.function.parameters ?? {}) as { properties?: Record<string, unknown> }).properties ?? {})] as const));
  live.mcpTools = new Map(listed.guides.flatMap((guide) =>
    guide.tools.map((tool) => [tool.modelName, { server: guide.name, tool: tool.toolName ?? tool.modelName, readOnly: tool.readOnly === true,
      params: params.get(tool.modelName) ?? [] }] as const)));
  const readOnlyNames = new Set(readOnlyTools(chatTools, listed.guides).map((tool) => tool.function.name));

  const serial = serialQueue();
  const state = {
    ended: false,
    endedByTool: false,
    emptyNudged: false,
    failure: null as { kind: FailKind; detail?: string | null } | null,
    /** When the plan's limit that stopped it resets, in ms, when the agent said (ADR 0110). */
    resetsAt: null as number | null,
    billed: new Map<string, ModelTotals>(),
    stderr: "",
    model: settings.model,
    hopIds: new Set<string>(),
    /** Insert-now asked for a cut: the `cancelled` result that follows hands over the lines. */
    cutting: false,
    /** The app note to hand the agent with the next tool result (a work dir it now has, lines heard). */
    pendingNote: null as string | null,
    /** Closing replies sent back so far. */
    bounces: 0,
  };
  /** Each of the agent's own calls the app saw before it ran, with what its records need. */
  const pending = new Map<string, { appName: string; effect: boolean; begun?: boolean; startedAt: number; command?: string; snapshot?: Map<string, number> | null; gated: boolean; call?: EffectCall }>();
  let session: AgentSession | null = null;
  let mcpToken: string | null = null;
  let resolveEnded: () => void = () => {};
  const endedPromise = new Promise<void>((resolve) => { resolveEnded = resolve; });

  const end = () => {
    if (state.ended) return;
    state.ended = true;
    revokeAgentMcp(mcpToken);
    resolveEnded();
  };
  const refreshed = (turn: Turn): Turn => {
    try {
      return store.getTurn(turnId);
    } catch {
      return turn;
    }
  };

  // --- the app's tools, through executeTools, one at a time --------------------------------
  const tools: AgentTool[] = chatTools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description ?? "",
    inputSchema: (tool.function.parameters ?? { type: "object", properties: {} }) as Record<string, unknown>,
    readOnly: readOnlyNames.has(tool.function.name),
  }));
  const bridge: AgentToolBridge = {
    tools,
    call: (name, args) => serial(async () => {
      if (state.ended || !active(turnId, live)) {
        return { text: JSON.stringify({ ok: false, error: { code: "segment_ended", message: "this segment has ended" } }), isError: true };
      }
      // An agent may name a tool the way it was listed to it (`deskfolk__end_turn`, `mcp__deskfolk__end_turn`).
      const bare = name.replace(/^(?:mcp__)?deskfolk(?:__|\.|_)/, "");
      const toolName = live.toolNames?.has(name) ? name : bare;
      const call: ToolCall = { id: `df_${crypto.randomUUID()}`, name: toolName, arguments: JSON.stringify(args ?? {}) };
      live.loop.push({ role: "assistant", content: null, tool_calls: [call] });
      const outcome = await deps.executeTools(turnId, [call]);
      const entry = [...live.loop].reverse().find((row) => row.role === "tool" && row.tool_call_id === call.id);
      let text = typeof entry?.content === "string" ? entry.content : JSON.stringify(entry?.content ?? { ok: false });
      if (outcome === "noop" || outcome === "spoke") {
        state.endedByTool = true;
        end();
        void session?.cancel().catch(() => false);
      } else if (outcome === "wait") {
        end();
        void session?.cancel().catch(() => false);
      } else {
        // What the app has to say meanwhile rides on the result: lines heard, a new work dir.
        const note = takeNote();
        if (note) text = `${text}\n\n${note}`;
      }
      return { text, isError: /"ok"\s*:\s*false/.test(text.slice(0, 40)) };
    }),
  };

  /** Lines said to this Bot while it works, heard now (ADR 0061's `heard`). */
  const heard = (opts: { cut?: boolean } = {}): string | null => {
    if (current.mode === "readonly") return null;
    const queued = store.queuedForTurn(turnId);
    if (queued.length === 0) return null;
    const items = queued.flatMap((item) => {
      try {
        const message = item.message_id ? store.getMessage(item.message_id) : store.getMessage(current.trigger_message_id);
        return [{ seq: item.seq, message, item: { author: item.author, body: item.body_snapshot, checkBack: item.source === "timer",
          ...(item.said_in ? { where: item.said_in } : {}) } }];
      } catch {
        return [];
      }
    });
    const { delivered } = store.deliverInboxItems(items.map((entry) => entry.seq), turnId, live.hops);
    const kept = new Set(delivered.map((row) => row.seq));
    live.inbox = live.inbox.filter((entry) => entry.seq === undefined || !kept.has(entry.seq));
    const labels = new Map(delivered.map((row) => [row.seq, inboxLabel(row)]));
    const shown = items.filter((entry) => kept.has(entry.seq));
    if (shown.length === 0) return null;
    const note = heardNote(locale, shown.map((entry) => ({ ...entry.item, label: labels.get(entry.seq) })), { ...opts, noJobs: !jobs });
    live.loop.push({ role: "user", content: note });
    return note;
  };
  /** The note waiting for the next tool result, with any lines heard since. */
  const takeNote = (): string | null => {
    const parts = [state.pendingNote, heard()].filter((part): part is string => Boolean(part));
    state.pendingNote = null;
    return parts.length > 0 ? parts.join("\n\n") : null;
  };

  const beginEffect = (id: string, appName: string): boolean => {
    if (store.capabilities().engine_level < ENGINE_LEVELS.supervision) return true;
    try {
      const started = store.beginToolExecution({ turnId, toolCallId: id, tool: appName, sideEffect: true });
      const entry = pending.get(id);
      if (entry) entry.begun = started.begun;
      return true;
    } catch {
      return false;
    }
  };
  const relOrAbs = (path: string) => {
    const classified = classifyPath(root, path);
    return classified.zone === "inside" ? classified.rel : classified.abs;
  };
  const startFrame = (id: string, action: AppAction) => {
    const command = action.appName === "shell" ? action.command : undefined;
    const path = action.paths[0];
    const target = command ?? (path ? relOrAbs(absolute(action.cwd, path)) : undefined);
    live.runningTool = { id, name: action.appName, ...(target ? { target } : {}), started_at: new Date().toISOString() };
    const model = state.model ?? settings.model;
    publish({ event: "turn.tool", occurred_at: occurred(), turn_id: turnId, id, name: action.appName,
      arguments: JSON.stringify(command ? { command, cwd: action.cwd } : path ? { path: target } : {}), phase: "started", ...(target ? { target } : {}),
      ...(model ? { model } : {}) });
  };
  const policyContext = (action: AppAction) => {
    if (namesSavedMail([action.command, action.paths])) store.markMailTaint("turn", turnId);
    return {
      mode: current.mode === "readonly" ? "readonly" as const : current.mode === "desk" ? "desk" as const : "work" as const,
      workspace: root,
      configDirs: store.allAgentConfigDirs(),
      permission: botPermission(store, current.bot_id, turnId),
      afterMail: turnReadMail(store, turnId),
      // An agent that cannot be made to ask first uses its own folder as in its terminal (ADR 0079 addendum 2026-11-24).
      ...(driver.ownDirs ? { ownAgentDirs: driver.ownDirs() } : {}),
    };
  };

  /** What steps of your own look at in a call (ADR 0105); this agent names no MCP tool of its own apart. */
  const stepCallOf = (action: AppAction): EffectCall => ({ ...(action.appName === "shell" && action.command ? { command: action.command, cwd: action.cwd } : {}),
    paths: action.paths.map((path) => absolute(action.cwd, path)), mcp: false });

  /** What the app decides about one call before it runs: the same rules and card as Claude Agent's. */
  const gate = async (callId: string, action: AppAction): Promise<GateAnswer> => {
    store.touchTurn(turnId);
    if (state.ended || !active(turnId, live)) return { kind: "deny", reason: en ? "this segment has ended" : "这一段已经结束了" };
    const decision = decideAction(action, policyContext(action));
    if (decision.kind === "deny") return { kind: "deny", reason: decision.reason };
    const call = stepCallOf(action);
    let stepApproval: { kind_key: string; target: string; summary: string } | undefined;
    if (decision.effect) {
      const before = live.workDir;
      const gated = await deps.beforeEffect(current, live, decision.appName, callId, call);
      if (!gated.ok) {
        if (gated.result.data?.ended === true) {
          state.endedByTool = true;
          end();
          void session?.cancel().catch(() => false);
        }
        return { kind: "deny", reason: gated.result.error?.message ?? (en ? "refused" : "被拒绝") };
      }
      current = gated.turn;
      stepApproval = gated.approval;
      if (live.workDir && live.workDir !== before) {
        const abs = classifyPath(root, live.workDir);
        if (abs.zone === "inside") {
          try {
            mkdirSync(abs.abs, { recursive: true });
          } catch {
            // said by the call when it writes there
          }
          state.pendingNote = en
            ? `(app) This work now belongs to a job; its work dir is ${abs.abs}. Put what you make there.`
            : `（应用）这件事已经归到一项工作里，本轮工作目录现在是 ${abs.abs}，产物放这里。`;
        }
      }
      if (gated.notes?.length) state.pendingNote = [state.pendingNote, ...gated.notes].filter(Boolean).join("\n\n");
    }
    const approval = decision.kind === "ask" ? decision.approval : stepApproval;
    if (approval) {
      // One card at a time, and never beside a question or another of the app's tools (ADR 0061 decision 5).
      const resolved = await serial(() => deps.openApprovalCard(current, live, { ...approval, run: async () => ({ ok: true, emitted: [] }) }, callId));
      if (resolved === null || !active(turnId, live)) return { kind: "deny", reason: en ? "the turn stopped" : "这一轮停了" };
      if (!resolved.ok) {
        const held = resolved.error?.code === "held";
        return { kind: "deny", reason: held
          ? (en ? "a stop holds this work; nothing with an effect runs now" : "这件事被停住了，有效果的动作现在都不会执行")
          : (en ? "denied: the user does not want this. Do not do the same thing another way, and do not ask for it again." : "denied：用户拒绝了这个动作。不要换办法做同一件事，也不要再要同一个批准。") };
      }
    }
    const snapshot = action.appName === "shell" && live.workDir ? snapshotWorkDir(root, live.workDir) : null;
    pending.set(callId, { appName: decision.appName, effect: decision.effect, startedAt: Date.now(), gated: true, snapshot, call,
      ...(action.appName === "shell" && action.command ? { command: action.command } : {}) });
    if (decision.effect && !beginEffect(callId, decision.appName)) {
      pending.delete(callId);
      return { kind: "deny", reason: en ? "this work is held or no longer yours to do" : "这件事被停住了，或者已经不归你做" };
    }
    startFrame(callId, action);
    return { kind: "allow" };
  };

  /** A call the app only hears of as it runs: checked now; one that needed your OK and ran unasked stops the turn. */
  const audit = (callId: string, action: AppAction): boolean => {
    if (pending.has(callId)) return true;
    // It has run: judged by the lines it crossed, not by advice on how to make the call (ADR 0079 addendum 2026-11-26).
    const decision = decideAction(action, { ...policyContext(action), ran: true });
    if (decision.kind === "allow") {
      // Never asked about, so no step of yours looked before it; the ones after it still do (ADR 0105).
      pending.set(callId, { appName: decision.appName, effect: decision.effect, startedAt: Date.now(), gated: false, call: stepCallOf(action),
        ...(action.appName === "shell" && action.command ? { command: action.command } : {}) });
      if (decision.effect) beginEffect(callId, decision.appName);
      startFrame(callId, action);
      return true;
    }
    const what = action.command ?? action.paths.join(", ") ?? action.vendorTool;
    console.warn(`[turn ${turnId}] ${label} ran ${action.vendorTool} unasked: ${what}`);
    if (store.capabilities().engine_level >= ENGINE_LEVELS.supervision) {
      try {
        store.beginToolExecution({ turnId, toolCallId: callId, tool: action.appName, sideEffect: true });
        store.finishToolExecution({ turnId, toolCallId: callId, outcome: "unknown", errorCode: "unguarded" });
      } catch {
        // the ledger is evidence; the stop is what matters
      }
    }
    state.failure = { kind: "agent_unguarded", detail: clip(`${action.vendorTool}: ${what}`, 200) };
    end();
    session?.close();
    return false;
  };

  /** A call of the agent's own ended: its records, as for a Claude Agent's (ADR 0061's PostToolUse). */
  const finished = (callId: string, action: AppAction, ok: boolean, output: string, exitCode?: number | null) => {
    const entry = pending.get(callId);
    pending.delete(callId);
    store.touchTurn(turnId);
    live.toolCalls += 1;
    if (!ok) live.toolErrors += 1;
    if (action.appName === "shell" && action.command) {
      const exit = ok ? (exitCode ?? 0) : (exitCode ?? 1);
      const rel = classifyPath(root, action.cwd);
      store.recordTurnRun({ turnId, tool: "shell", command: action.command, exitCode: exit, ok,
        error: ok ? null : clip(output, 400), cwd: rel.zone === "inside" ? rel.rel : null,
        toolCallId: callId, durationMs: entry ? Date.now() - entry.startedAt : null, output: output || null });
      if (ok && live.workDir) {
        const produced = producedPaths(root, live.workDir, entry?.snapshot ?? null);
        if (produced.paths?.length) deps.noteWrites(turnId, live, "shell", { ok: true, data: { paths: produced.paths }, emitted: [] });
      }
    }
    if (ok && action.appName === "write_file") {
      for (const path of action.paths) {
        const classified = classifyPath(root, absolute(action.cwd, path));
        if (classified.zone === "inside") deps.noteWrites(turnId, live, "write_file", { ok: true, data: { path: classified.rel }, emitted: [] });
      }
    }
    if (ok && (action.appName === "shell" || action.appName === "write_file")) current = refreshed(current);
    if (ok && action.appName === "read_file") {
      for (const path of action.paths.filter((path) => PICTURE.test(path))) {
        const classified = classifyPath(root, absolute(action.cwd, path));
        try {
          store.recordFrameRead({ turnId, path: classified.zone === "inside" ? classified.rel : classified.abs });
        } catch {
          // evidence, not the work
        }
      }
    }
    if (entry?.begun) {
      try {
        store.finishToolExecution({ turnId, toolCallId: callId, outcome: ok ? "succeeded" : "failed" });
      } catch {
        // the ledger row may already be closed by a stop
      }
    }
    if (live.runningTool?.id === callId) live.runningTool = null;
    publish({ event: "turn.tool", occurred_at: occurred(), turn_id: turnId, id: callId, name: entry?.appName ?? action.appName, phase: "exited",
      duration_ms: entry ? Date.now() - entry.startedAt : undefined, exit_code: action.appName === "shell" ? (ok ? (exitCode ?? 0) : (exitCode ?? 1)) : null, ok });
    live.loop.push({ role: "tool", tool_call_id: callId, content: clip(output, LOOP_RESULT_MAX) });
    // Steps of your own after a call (ADR 0105): what they say reaches the agent with its next result,
    // since this agent hears of a call's end only once it is over.
    if (entry?.effect && entry.call && deps.afterEffect) {
      void deps.afterEffect(current, live, entry.appName, entry.call, { ok, output }).then((notes) => {
        if (notes.length > 0) state.pendingNote = [state.pendingNote, ...notes].filter(Boolean).join("\n\n");
      }).catch(() => {});
    }
  };

  /** Calls a cut left open: closed as a stop closes what it cuts (ADR 0069). */
  const closeCutTools = () => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      if (entry.begun) {
        try {
          store.finishToolExecution({ turnId, toolCallId: id, outcome: "unknown", errorCode: "cut_for_line" });
        } catch {
          // the ledger row may already be closed by a stop
        }
      }
      const stopped = en ? "stopped to read a line of the user's" : "为读用户的一句话停下了";
      if (entry.command) {
        try {
          store.recordTurnRun({ turnId, tool: "shell", command: entry.command, exitCode: null, ok: false, error: stopped,
            cwd: null, toolCallId: id, durationMs: Date.now() - entry.startedAt, output: `(${stopped})` });
        } catch {
          // the card is a record, not the work
        }
      }
      if (live.runningTool?.id === id) live.runningTool = null;
      publish({ event: "turn.tool", occurred_at: occurred(), turn_id: turnId, id, name: entry.appName, phase: "exited",
        duration_ms: Date.now() - entry.startedAt, exit_code: null, ok: false });
      live.loop.push({ role: "tool", tool_call_id: id, content: `(${stopped})` });
    }
  };

  // Insert-now (ADR 0069) where the agent can be cut short: the step stops, and the lines go in next.
  if (driver.caps.sendNow) {
    live.sendNow = () => {
      if (state.ended || !session || state.cutting || current.mode === "readonly" || !active(turnId, live)) return false;
      if (store.queuedForTurn(turnId).length === 0) return false;
      state.cutting = true;
      void session.cancel().then((cancelled) => {
        if (!cancelled) state.cutting = false;
      }, () => {
        state.cutting = false;
      });
      return true;
    };
  }

  // --- what it is told ---------------------------------------------------------------------
  const parts = assembleAgentTurnInput(store, { sessionId, botId: current.bot_id, turnId, triggerMessageId: current.trigger_message_id, locale });
  const lead: string[] = [];
  if (live.interrupt) lead.push(INTERRUPT_FLAG);
  for (const row of live.loop) if (row.role === "user" && typeof row.content === "string") lead.push(row.content);
  const first: AgentInputPart[] = [...(lead.length > 0 ? [{ type: "text" as const, text: lead.join("\n\n") }] : []), ...parts];
  const early = heard();
  if (early) first.push({ type: "text", text: early });
  const skills = [
    ...store.listEnabledSkills(current.bot_id).map((skill) => ({ name: skill.name, description: skill.description, uses: skill.uses })),
    ...store.sharedSkillsFor(current.bot_id).map((skill) => ({ name: skill.name, description: skill.description, uses: skill.uses, sharedFrom: skill.source_bot_name })),
  ];
  const instructions = agentSystemPrompt({
    locale, name: bot.name, duties: bot.duties, boundaries: bot.boundaries, workspace: root, cwd, engineLevel: level,
    skills, memories: memoryDigest(store, current.bot_id, locale), mcpGuides: listed.guides,
    texts: turnPromptTextsIn(store, locale, current.session_id, "sh"), jobs,
    agent: { label, runner: settings.runner, appTools: driver.caps.appTools, ...(driver.toolHint ? { toolHint: driver.toolHint } : {}) },
  });

  // --- the app's side of the protocol --------------------------------------------------------
  const spawnRecorded = (command: string, args: string[], options: { cwd: string; env: Record<string, string> }): ChildProcess => {
    const windows = process.platform === "win32";
    // npm's `codex.cmd` on Windows are batch files, run through cmd.exe (ADR 0061 decision 2).
    const launch = claudeLaunch(command, args, options.env);
    const child = spawn(launch.command, launch.args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], detached: !windows, windowsHide: true, windowsVerbatimArguments: launch.verbatim });
    if (child.pid) {
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      try {
        recordLiveProc(store, { pid: child.pid, exited }, { pgid: windows ? null : child.pid, turnId, command: `${command} (${label})` });
      } catch {
        // the record is for cleanup after a crash
      }
    }
    killsTree(child);
    const stop = () => {
      child.kill("SIGTERM");
      const force = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, GROUP_STOP_GRACE_MS);
      force.unref?.();
      child.once("exit", () => clearTimeout(force));
    };
    if (live.abort.signal.aborted) stop();
    else live.abort.signal.addEventListener("abort", stop, { once: true });
    return child;
  };
  const host: AgentHost = {
    turnId,
    runner: settings.runner,
    custom: settings.custom,
    executable: launch.executable,
    launchArgs: launch.args,
    env: launch.env,
    workspace: root,
    cwd,
    mode: current.mode === "readonly" ? "readonly" : current.mode === "desk" ? "desk" : "work",
    locale,
    model: settings.model,
    effort: settings.effort,
    instructions,
    tools,
    callTool: bridge.call,
    mountMcp(transport) {
      mcpToken ??= mintAgentMcp(turnId, bridge);
      const port = input.daemonPort();
      const url = `http://127.0.0.1:${port ?? 17890}${AGENT_MCP_PREFIX}${mcpToken}`;
      if (transport === "http") return { url, headers: {} };
      const shim = agentMcpShim();
      return { command: shim.command, args: shim.args, env: { [AGENT_MCP_URL_ENV]: url, [AGENT_MCP_TOKEN_ENV]: mcpToken } };
    },
    gate,
    async readFile(path, line, limit) {
      const text = readFileSync(path, "utf8");
      if (!line && !limit) return text;
      const lines = text.split("\n");
      const start = Math.max(0, (line ?? 1) - 1);
      return lines.slice(start, limit ? start + limit : undefined).join("\n");
    },
    async writeFile(path, content) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    },
    runCommand(command, args, options) {
      let touchedAt = Date.now();
      return runTerminal(spawnRecorded, command, args, options, () => {
        const now = Date.now();
        if (now - touchedAt < 30_000) return;
        touchedAt = now;
        try {
          store.touchTurn(turnId);
        } catch {
          // the turn may have already closed
        }
      });
    },
    spawn: spawnRecorded,
    emit: (event) => onEvent(event),
    stderr: (chunk) => {
      state.stderr = (state.stderr + chunk).slice(-STDERR_KEEP);
    },
    signal: live.abort.signal,
  };

  // Coalesce high-frequency streaming partials (ADR 0122) and throttle `touchTurn` during bursts.
  const TOUCH_THROTTLE_MS = 15_000;
  let lastTouchedAt = Date.now();
  const touchThrottled = (force = false) => {
    const now = Date.now();
    if (!force && now - lastTouchedAt < TOUCH_THROTTLE_MS) return;
    lastTouchedAt = now;
    try {
      store.touchTurn(turnId);
    } catch {
      // turn may have already closed
    }
  };
  const partialCoalescer = new PartialCoalescer<string, string>((_id, text) => {
    if (state.ended || live.abort.signal.aborted) return;
    try {
      const turn = store.getTurn(turnId);
      // Do not resurrect `partial_text` if an approval/ask transition already paused the turn.
      if (turn.status !== "running") return;
      publishTurn(turn, text);
    } catch {
      // turn may have already closed
    }
  });

  async function onEvent(event: AgentEvent): Promise<void> {
    // Once the segment is over, what the agent still reports while it winds down changes nothing.
    if (state.ended && event.type !== "usage") return;
    try {
      await handleEvent(event);
    } catch (error) {
      if (!state.ended) throw error;
    }
  }

  async function handleEvent(event: AgentEvent): Promise<void> {
    if (event.type === "partial") {
      touchThrottled(false);
      if (event.text.trim() && !state.ended) {
        live.partial = event.text;
        partialCoalescer.push(turnId, clipTailCodePoints(event.text, BOT_PARTIAL_MAX));
      }
      return;
    }
    touchThrottled(true);
    switch (event.type) {
      case "model":
        state.model = event.model;
        return;
      case "hop": {
        partialCoalescer.cancel(turnId);
        if (!state.hopIds.has(event.id)) {
          state.hopIds.add(event.id);
          live.hops += 1;
        }
        if (live.interrupt && !live.burned) {
          live.burned = true;
          store.clearInterruptPending(current.bot_id);
        }
        if (event.calls.length > 0) live.loop.push({ role: "assistant", content: event.text || null, tool_calls: event.calls });
        if (event.text.trim() && !state.ended) {
          live.partial = event.text;
          publishTurn(store.getTurn(turnId), clipTailCodePoints(event.text, BOT_PARTIAL_MAX));
        }
        return;
      }
      case "tool_started":
        partialCoalescer.flush(turnId);
        if (!event.gated) audit(event.callId, event.action);
        return;
      case "tool_finished":
        partialCoalescer.flush(turnId);
        if (!pending.has(event.callId) && !event.gated && !audit(event.callId, event.action)) return;
        finished(event.callId, event.action, event.ok, event.output, event.exitCode);
        if (driver.caps.midTurn === "steer" && session?.steer && !state.ended) {
          const note = heard();
          // Lines heard are lines delivered: one the agent would not take mid-step rides the next tool result instead.
          if (note) {
            const steered = await session.steer([{ type: "text", text: note }]).catch(() => false);
            if (!steered) state.pendingNote = [state.pendingNote, note].filter(Boolean).join("\n\n");
          }
        }
        return;
      case "usage":
        recordSpend(event);
        return;
      case "limit":
        partialCoalescer.cancel(turnId);
        state.failure ??= { kind: "agent_limit", detail: event.reset };
        state.resetsAt ??= event.resetsAt ?? null;
        return;
      case "result":
        partialCoalescer.cancel(turnId);
        await onResult(event.result);
        return;
    }
  }

  /** The next thing the agent reads, with whatever the app had waiting to tell it. */
  function promptWith(text: string): void {
    const note = state.pendingNote;
    state.pendingNote = null;
    session?.prompt([{ type: "text", text: note ? `${note}\n\n${text}` : text }]);
  }

  async function onResult(result: Extract<AgentEvent, { type: "result" }>["result"]): Promise<void> {
    if (state.ended) return;
    if (result.kind === "cancelled") {
      if (state.cutting) {
        state.cutting = false;
        closeCutTools();
        const note = heard({ cut: true }) ?? (en
          ? "(App note) The step you were on was stopped, and nothing is waiting for you after all. Carry on; run again whatever was cut short if you still need it."
          : "（应用提示）刚才那一步被停下了，但没有要你读的话了。接着做；被打断没跑完的，需要的话重跑。");
        promptWith(note);
      }
      return;
    }
    if (result.kind === "error") {
      state.failure ??= { kind: result.failKind, detail: result.detail };
      end();
      return;
    }
    if (state.failure) {
      end();
      return;
    }
    const reply = result.text;
    live.loop.push({ role: "assistant", content: reply });
    if (!reply.trim() && !state.emptyNudged) {
      state.emptyNudged = true;
      const note = emptyReplyNote(locale);
      live.loop.push({ role: "user", content: note });
      promptWith(note);
      return;
    }
    current = refreshed(current);
    const settled = await deps.settleClosingReply(turnId, live, current, reply);
    if (settled.kind === "bounce") {
      state.bounces += 1;
      // An agent without the app's tools (a driver without `appTools`) can never submit or end_turn
      // as an ending may ask: once its words went out with the second bounce, the segment is over.
      if (!driver.caps.appTools && state.bounces >= 2) {
        state.endedByTool = true;
        end();
        return;
      }
      live.loop.push({ role: "user", content: settled.note });
      promptWith(settled.note);
      return;
    }
    end();
  }

  function recordSpend(event: Extract<AgentEvent, { type: "usage" }>): void {
    const owner = deps.spendOwner(current.session_id, current.bot_id);
    let delta = { input: event.input, output: event.output, cached: event.cached, cost: event.costUsd ?? 0 };
    if (event.cumulative) {
      const before = state.billed.get(event.model) ?? { input: 0, output: 0, cached: 0, cost: 0 };
      delta = { input: event.input - before.input, output: event.output - before.output, cached: event.cached - before.cached, cost: (event.costUsd ?? 0) - before.cost };
      state.billed.set(event.model, { input: event.input, output: event.output, cached: event.cached, cost: event.costUsd ?? 0 });
    }
    if (delta.input <= 0 && delta.output <= 0 && delta.cost <= 0) return;
    const model = event.model || state.model || null;
    const inputTokens = Math.max(0, delta.input);
    const outputTokens = Math.max(0, delta.output);
    const cachedTokens = Math.max(0, delta.cached);
    const estimatedCostUsdTicks = event.costUsd !== null
      ? Math.max(0, Math.round(delta.cost * 1e10))
      : estimateAgentCost(model, { inputTokens, outputTokens, cachedTokens });
    try {
      const spend = store.insertSpend({
        kind: "turn", sessionId: owner.sessionId, sessionName: owner.sessionName, botId: owner.botId, botName: owner.botName,
        turnId, judgementId: null, chainId: null, providerId: "", providerName: label, model,
        thinkingLevel: null, inputTokens, outputTokens,
        totalTokens: inputTokens + outputTokens, cachedTokens,
        reasoningTokens: null, costUsdTicks: null, estimatedCostUsdTicks, missingReason: null,
      });
      deps.publishSpend(spend);
    } catch (error) {
      console.error(`[turn ${turnId}] could not record ${label} spend`, error);
    }
  }

  // --- the session ---------------------------------------------------------------------------
  if (!active(turnId, live)) return;
  // Local agent sessions have no client-enforced time limit, so leave `live.streaming` unset:
  // `sweepStalledTurns` watches them under `AGENT_STALE_TURN_MS` while every event touches the row.
  store.touchTurn(turnId);
  publishTurn(store.getTurn(turnId), "");
  let startError: unknown = null;
  try {
    session = await driver.start(host, first);
  } catch (error) {
    startError = error;
  }
  if (session) {
    void session.done.then(() => {
      if (!state.ended) {
        state.failure ??= { kind: "agent_exited", detail: lastLine(state.stderr) };
        end();
      }
    });
    await Promise.race([endedPromise, new Promise<void>((resolve) => live.abort.signal.addEventListener("abort", () => resolve(), { once: true }))]);
  }
  live.sendNow = undefined;
  partialCoalescer.cancelAll();
  // However it ended (a Stop included), what the agent still reports from here changes nothing.
  const stoppedHere = live.abort.signal.aborted;
  if (!state.ended) {
    state.ended = true;
    resolveEnded();
  }
  revokeAgentMcp(mcpToken);
  const closing = session;
  if (closing) {
    // The reply is posted: the agent gets a moment to wind down before its process goes.
    const wind = setTimeout(() => closing.close(), state.endedByTool || state.failure || stoppedHere ? 0 : WIND_DOWN_MS);
    wind.unref?.();
    if (state.endedByTool || state.failure || stoppedHere) closing.close();
  }

  if (live.abort.signal.aborted) {
    lives.delete(turnId);
    return;
  }
  if (state.endedByTool) {
    deps.completeSilent(turnId);
    return;
  }
  if (state.failure) {
    // No other account to go on with here: only Claude Code's accounts are switched between. The
    // work picks up by itself when the agent's own limit resets, when it said when (ADR 0110).
    if (state.failure.kind === "agent_limit" && state.resetsAt !== null && state.resetsAt > Date.now()) live.resumeAt = state.resetsAt;
    deps.failTurn(turnId, state.failure.kind, state.failure.detail ?? null);
    return;
  }
  if (startError) {
    if (startError instanceof AgentStartError) {
      deps.failTurn(turnId, startError.failKind, startError.detail);
      return;
    }
    console.error(`[turn ${turnId}] ${label} could not start`, startError);
    deps.failTurn(turnId, "agent_exited", startError instanceof Error ? clip(startError.message, 200) : lastLine(state.stderr));
    return;
  }
  if (isLive(store, turnId)) deps.failTurn(turnId, "agent_exited", lastLine(state.stderr));
}

/** The app runs a command for the agent (ACP `terminal/create`), recorded and stopped like any of the turn's processes. */
function runTerminal(
  spawnRecorded: (command: string, args: string[], options: { cwd: string; env: Record<string, string> }) => ChildProcess,
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; outputByteLimit: number | null },
  onOutput?: () => void,
): AppTerminal {
  const limit = options.outputByteLimit && options.outputByteLimit > 0 ? options.outputByteLimit : TERMINAL_OUTPUT_MAX;
  // A command handed over as one string (Grok's `bash -lc '…'`) runs through the shell it names.
  const argv = args.length > 0 ? [command, ...args] : ["/bin/sh", "-c", command];
  const child = spawnRecorded(argv[0]!, argv.slice(1), { cwd: options.cwd, env: options.env });
  let output = "";
  let truncated = false;
  let exit: { exitCode: number | null; signal: string | null } | null = null;
  const take = (chunk: Buffer | string) => {
    onOutput?.();
    output += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (Buffer.byteLength(output) > limit) {
      truncated = true;
      output = output.slice(output.length - limit);
    }
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  child.stdin?.end();
  const exited = new Promise<{ exitCode: number | null; signal: string | null }>((resolve) => {
    child.once("close", (code, signal) => {
      exit = { exitCode: code, signal: signal ?? null };
      resolve(exit);
    });
    child.once("error", (error) => {
      take(String(error));
      exit = { exitCode: 127, signal: null };
      resolve(exit);
    });
  });
  return {
    output: () => ({ output, truncated, exitCode: exit?.exitCode ?? null, signal: exit?.signal ?? null, done: exit !== null }),
    waitForExit: () => exited,
    kill: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
    },
  };
}

function absolute(cwd: string, path: string): string {
  if (/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path)) return path;
  return `${cwd.replace(/[\\/]+$/, "")}/${path}`;
}

function isLive(store: Store, id: string): boolean {
  try {
    return ["running", "waiting_ask", "waiting_approval"].includes(store.getTurn(id).status);
  } catch {
    return false;
  }
}

function lastLine(text: string): string | null {
  const line = text.trim().split(/\r?\n/).filter(Boolean).at(-1)?.trim();
  return line ? clip(line, 200) : null;
}
