/**
 * Built-in Model Endpoint runner for project sessions (`agent: "endpoint"`):
 * runs any configured OpenAI-compatible or Anthropic-format endpoint (e.g. DeepSeek, Qwen, Kimi,
 * Anthropic, local servers) directly in the project directory with Deskfolk's coding toolset,
 * `decideAction` permission gating, durable `project_api_messages` history, compaction, spend
 * accounting, live `ToolFrame`s, and task-map replay — with no external agent CLI required.
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import {
  isLocalEndpoint,
  PLAN_APPROVAL_KIND,
  type AgentReplayDecision,
  type AgentRun,
  type AgentRunApproval,
  type AgentRunToolInfo,
  type ClaudeCodeCommand,
  type EndpointModel,
  type Locale,
  type Message,
  type ProjectAgentMode,
  type Provider,
  type ThinkingLevel,
  type ToolFrame,
} from "@real-bot/protocol";
import { agentAnnotations } from "./annotation-context";
import { placeOfCall, shellActionOf } from "./claude-code/tool-place";
import {
  COMPACT_MAX_TOKENS,
  COMPACT_TIMEOUT_MS,
  capacityBytes,
  nearWindow,
  planCompaction,
  writeOutLoop,
} from "./compaction";
import type { ChatContentPart, ChatMessage, CompletionsClient, MappedUsage, ToolCall } from "./completions";
import { continueNote, hopLimits, isRetriedFailure, replyFailure, retryNote } from "./hop-limits";
import { HttpError } from "./errors";
import { isoNow, ulid } from "./ids";
import { namesSavedMail, projectPermission, sessionReadMail } from "./mail-tools/taint";
import { DEFAULT_BYTES_PER_TOKEN, promptBytes } from "./local-model";
import { pictureMime } from "./loop-pictures";
import { frameOf } from "./project-acp";
import {
  buildEndpointProjectPrompt,
  endpointClearBoundaryNote,
  endpointCompactNote,
  endpointCompactPrompt,
} from "./project-api-prompt";
import {
  actionOfEndpointTool,
  allCredentialConfigDirs,
  decideEndpointTool,
  endpointProjectTools,
  executeEndpointTool,
} from "./project-api-tools";
import { questionDesk, type QuestionDesk } from "./project-asks";
import { type ConsultDesk, type ConsultMount } from "./project-consult";
import { consultBrief } from "./project-consult-brief";
import type { ProjectRunner } from "./project-runner";
import { pickThinkingLevel } from "./route-decision";
import type { Store } from "./store";
import type { EditMessageResult } from "./store/message-edits";
import { projectCorrectionBody } from "./store/message-edits";
import { toChatMessages } from "./store/project-api-history";
import { emptyReplyNote } from "./turn-pace";
import { visionImage } from "./vision-image";
import type { WakeWatch } from "./wake";
import type { ShellStream } from "./workspace-tools";

const PICTURE_BYTES_MAX = 5_000_000;

/** Built-in slash commands handled directly by the endpoint project runner. */
export const ENDPOINT_PROJECT_COMMANDS: readonly ClaudeCodeCommand[] = [
  { name: "compact", description: "Compact earlier conversation history into a summary", argument_hint: "", aliases: [] },
  { name: "clear", description: "Clear conversation context and start fresh in this project", argument_hint: "", aliases: [] },
];

export type EndpointProjectRunnerDeps = {
  store: Store;
  completions: CompletionsClient;
  consult?: ConsultDesk;
  onTool?: (frame: ToolFrame) => void;
  streams?: ShellStream;
  wake?: WakeWatch;
  localEndpoint?: (baseUrl: string) => boolean;
  shellTimeoutMs?: number;
};

type QueuedLine = {
  messageId: string | null;
  text: string;
  attachments: Message["attachments"];
  editOf?: string;
  editBefore?: string;
};

type ApprovalAnswer =
  | { kind: "allow" }
  | { kind: "deny" }
  | { kind: "revise"; line: QueuedLine };

type PendingApproval = {
  approval: AgentRunApproval;
  resolve: (answer: ApprovalAnswer) => void;
};

type LiveRun = {
  sessionId: string;
  runId: string;
  controller: AbortController;
  questions: QuestionDesk;
  consultMount: ConsultMount | null;
  queue: QueuedLine[];
  approval: PendingApproval | null;
  partial: string;
  stopped: boolean;
  done: Promise<void>;
};

type ResolvedTarget = {
  provider: Provider;
  catalog: EndpointModel | undefined;
  baseUrl: string;
  apiKey: string;
  model: string;
  thinkingLevel: ThinkingLevel;
  maxOutput: number | undefined;
  contextWindow: number | undefined;
  supportsVision: boolean;
};

function slashOf(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const cmd = trimmed.slice(1).split(/\s+/)[0]?.toLowerCase() ?? "";
  return cmd === "compact" || cmd === "clear" ? cmd : null;
}

function parseArgsJson(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "tool arguments must be a JSON object" };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (error) {
    return { ok: false, error: `invalid JSON arguments: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function activityLine(name: string, args: Record<string, unknown>): string {
  if (name === "shell" && typeof args.command === "string") {
    const first = args.command.trim().split("\n")[0]?.slice(0, 80) ?? "";
    return `shell ${first}`.trim();
  }
  if (typeof args.path === "string" && args.path.trim()) return `${name} ${args.path.trim()}`;
  if (typeof args.pattern === "string" && args.pattern.trim()) return `${name} ${args.pattern.trim()}`;
  return name;
}

function dailySpendCapBlocked(store: Store, now = new Date()): boolean {
  if (store.spendCapDue(now)) return true;
  return store.listHolds({ inForce: true }).some((hold) => hold.source === "spend_cap");
}

function picturePart(abs: string, name: string): ChatContentPart | null {
  const mime = pictureMime(name) ?? pictureMime(abs);
  if (!mime) return null;
  try {
    const image = visionImage(abs, mime, statSync(abs));
    if (image.bytes.byteLength > PICTURE_BYTES_MAX) return null;
    return { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.bytes.toString("base64")}` } };
  } catch {
    return null;
  }
}

function buildUserContent(
  store: Store,
  line: QueuedLine,
  locale: Locale,
  supportsVision: boolean,
): string | ChatContentPart[] {
  const en = locale === "en";
  const notes = line.messageId ? agentAnnotations(store, line.messageId, en ? "en" : "zh") : null;
  let brief: string | null = null;
  if (line.messageId) {
    try {
      const msg = store.getMessage(line.messageId);
      brief = consultBrief(store, msg, en);
    } catch {
      brief = null;
    }
  }
  const images: ChatContentPart[] = [];
  const attachedPaths: string[] = [];
  for (const att of line.attachments) {
    let abs: string;
    try {
      abs = store.getAttachmentFilePath(att);
    } catch {
      continue;
    }
    const img = supportsVision ? picturePart(abs, att.original_filename) : null;
    if (img) images.push(img);
    else attachedPaths.push(`${en ? "Attached: " : "附件："}${abs}`);
  }
  if (supportsVision) {
    for (const crop of notes?.crops ?? []) {
      images.push({ type: "image_url", image_url: { url: `data:${crop.mime};base64,${Buffer.from(crop.bytes).toString("base64")}` } });
    }
  }
  const text = [line.text.trim() ? line.text : "", ...attachedPaths, notes?.text ?? "", brief ?? ""].filter(Boolean).join("\n\n");
  if (images.length === 0) return text || line.text;
  return [...images, { type: "text", text: text || line.text }];
}

export function createEndpointProjectRunner(deps: EndpointProjectRunnerDeps): ProjectRunner {
  const { store, completions } = deps;
  const liveRuns = new Map<string, LiveRun>();
  const isLocal = deps.localEndpoint ?? isLocalEndpoint;

  const updateRun = (runId: string, patch: Parameters<Store["updateAgentRun"]>[1]) => {
    try {
      return store.updateAgentRun(runId, patch);
    } catch {
      return null;
    }
  };

  async function resolveTarget(sessionId: string): Promise<ResolvedTarget | { error: string }> {
    const en = store.settingsCached().locale === "en";
    const project = store.projectOf(sessionId);
    if (!project) return { error: en ? "Not a project session." : "不是项目会话。" };
    const providers = store.providersCached();
    const defaultId = store.settingsCached().default_provider_id;
    let provider: Provider | null = null;
    if (project.providerId) {
      provider = providers.find((p) => p.id === project.providerId) ?? null;
      if (!provider) {
        return {
          error: en
            ? "The model endpoint selected for this session no longer exists. Pick another endpoint in the composer."
            : "这个会话选中的模型端点已不存在，请在输入框重新选择端点。",
        };
      }
    } else {
      provider =
        (defaultId ? providers.find((p) => p.id === defaultId && p.models.length > 0) : null) ??
        providers.find((p) => p.models.length > 0) ??
        null;
    }
    if (!provider || !provider.base_url) {
      return {
        error: en
          ? "No model endpoint with models is configured. Add one in Settings → Models."
          : "还没有配置可用的模型端点。请先在「设置 → 模型」添加端点并启用模型。",
      };
    }
    const model = project.model?.trim() || provider.default_model || provider.models[0] || null;
    if (!model) {
      return {
        error: en
          ? `Endpoint "${provider.name}" has no enabled models.`
          : `端点「${provider.name}」没有启用的模型。`,
      };
    }
    const apiKey = (await store.endpointKey(provider.id)) ?? "";
    if (!apiKey && !isLocal(provider.base_url)) {
      return {
        error: en
          ? `Endpoint "${provider.name}" has no API key set.`
          : `端点「${provider.name}」还没有设置 API Key。`,
      };
    }
    const catalog = provider.model_catalog.find((entry) => entry.name === model);
    const supportedLevels = catalog?.thinking_levels ?? [];
    const thinkingLevel: ThinkingLevel =
      project.effort ??
      (supportedLevels.length > 0 ? pickThinkingLevel("coding", supportedLevels) : "");
    const supportsVision = catalog?.input_image !== false;
    return {
      provider,
      catalog,
      baseUrl: provider.base_url,
      apiKey,
      model,
      thinkingLevel,
      maxOutput: catalog?.max_output,
      contextWindow: catalog?.context_window,
      supportsVision,
    };
  }

  function recordSpend(sessionId: string, runId: string, target: ResolvedTarget, usage: MappedUsage | null, missingReason: "stream_interrupted" | "endpoint_omitted" | null): void {
    try {
      store.insertSpend({
        kind: "turn",
        purpose: "project",
        sessionId,
        botId: null,
        turnId: runId,
        providerId: target.provider.id,
        providerName: target.provider.name,
        model: target.model,
        thinkingLevel: target.thinkingLevel || null,
        inputTokens: usage?.input_tokens ?? null,
        outputTokens: usage?.output_tokens ?? null,
        totalTokens: usage?.total_tokens ?? null,
        cachedTokens: usage?.cached_tokens ?? null,
        reasoningTokens: usage?.reasoning_tokens ?? null,
        costUsdTicks: usage?.cost_usd_ticks ?? null,
        missingReason: usage ? null : missingReason,
      });
    } catch (error) {
      console.error(`[project-endpoint ${sessionId}] could not record spend`, error);
    }
  }

  async function compactSession(
    live: LiveRun,
    target: ResolvedTarget,
    locale: Locale,
    opts: { force?: boolean; systemBytes: number; toolsBytes: number; bytesPerToken?: number; fitBytes?: number } = { systemBytes: 0, toolsBytes: 0 },
  ): Promise<boolean> {
    const active = store.listActiveProjectApiMessages(live.sessionId);
    if (active.length < 2) return false;
    const chatMsgs = toChatMessages(active);
    const capacity = capacityBytes(target.contextWindow, opts.bytesPerToken ?? DEFAULT_BYTES_PER_TOKEN, opts.fitBytes ?? 120_000);
    const planned = opts.force
      ? {
          old: chatMsgs,
          tail: [] as ChatMessage[],
          inputBytes: Math.max(24_000, Math.floor(capacity * 0.6)),
        }
      : planCompaction(chatMsgs, {
          capacity,
          fixed: opts.systemBytes + opts.toolsBytes,
          bytesPerToken: opts.bytesPerToken ?? DEFAULT_BYTES_PER_TOKEN,
        });
    if (!planned || planned.old.length === 0) return false;

    const written = writeOutLoop(planned.old, planned.inputBytes, locale);
    const judged = await completions.judge({
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      apiFormat: target.provider.api_format,
      workspaceId: target.provider.workspace_id,
      model: target.model,
      thinkingLevel: store.lightestThinkingLevelFor(target.model, target.provider.id) ?? undefined,
      maxTokens: COMPACT_MAX_TOKENS,
      timeoutMs: COMPACT_TIMEOUT_MS,
      signal: live.controller.signal,
      messages: [
        { role: "system", content: endpointCompactPrompt(locale) },
        { role: "user", content: written },
      ],
    });
    if (judged.usage) recordSpend(live.sessionId, live.runId, target, judged.usage, null);
    if (!judged.content?.trim()) return false;

    const tailCount = planned.tail.length;
    const keptRows = tailCount > 0 ? active.slice(active.length - tailCount) : [];
    store.compactProjectApiHistory(
      live.sessionId,
      endpointCompactNote(judged.content, locale),
      keptRows,
      live.runId,
    );
    return true;
  }

  function emitToolFrame(
    live: LiveRun,
    callId: string,
    frameName: string,
    phase: "started" | "exited",
    info: AgentRunToolInfo,
    extra: { command?: string; target?: string; ok?: boolean },
  ): void {
    deps.onTool?.({
      type: "tool",
      turn_id: live.runId,
      id: callId,
      name: frameName,
      phase,
      ...(extra.command ? { command: extra.command } : {}),
      ...(extra.target ? { target: extra.target } : {}),
      agent_run: { ...info, ...(extra.ok !== undefined ? { ok: extra.ok } : {}) },
    });
  }

  async function processLine(live: LiveRun, line: QueuedLine): Promise<void> {
    const locale: Locale = store.settingsCached().locale === "en" ? "en" : "zh";
    const en = locale === "en";
    const project = store.projectOf(live.sessionId);
    if (!project) return;
    const readOnly = store.projectPermissionMode(live.sessionId) === "read_only";

    const slash = slashOf(line.text);
    if (slash === "clear") {
      store.advanceProjectApiEpoch(live.sessionId, endpointClearBoundaryNote(locale), live.runId);
      store.recordProjectContext(live.sessionId, null);
      store.insertAgentLine(live.sessionId, {
        kind: "system",
        body: en ? "Executed /clear: conversation context has been reset." : "已执行 /clear：已重置本会话上下文。",
      });
      return;
    }

    const resolved = await resolveTarget(live.sessionId);
    if ("error" in resolved) {
      store.insertAgentLine(live.sessionId, { kind: "system", body: resolved.error });
      updateRun(live.runId, { status: "failed", error: resolved.error, activity: null, partial: null });
      return;
    }

    if (slash === "compact") {
      updateRun(live.runId, { activity: en ? "Compacting context…" : "正在压缩上下文…" });
      const ok = await compactSession(live, resolved, locale, { force: true, systemBytes: 0, toolsBytes: 0 });
      store.insertAgentLine(live.sessionId, {
        kind: "system",
        body: ok
          ? (en ? "Executed /compact: earlier conversation compacted into a summary." : "已执行 /compact：已将之前的对话压缩为摘要。")
          : (en ? "Nothing to compact yet." : "当前对话还不需要压缩。"),
      });
      return;
    }

    // Repair any dangling tool calls left from an earlier Stop or daemon restart.
    store.patchDanglingProjectToolCalls(live.sessionId, undefined, live.runId);

    const userContent = buildUserContent(store, line, locale, resolved.supportsVision);
    store.appendProjectApiMessage({
      sessionId: live.sessionId,
      runId: live.runId,
      role: "user",
      content: userContent,
    });

    const configDirs = allCredentialConfigDirs(store);
    const home = homedir();

    let lastFitBytes = 0;
    let bytesPerToken = DEFAULT_BYTES_PER_TOKEN;
    let compactedThisHop = false;
    let retried = false;
    let continued = false;
    let emptyNudged = false;
    let transientMessages: ChatMessage[] = [];
    let cutPrefix = "";
    const textSegments: string[] = [];

    for (let hop = 0; ; hop++) {
      if (live.controller.signal.aborted || live.stopped) break;

      // Refresh target and plan mode each hop so live model/thinking/plan toggles take effect immediately.
      const hopResolved = hop === 0 ? resolved : await resolveTarget(live.sessionId);
      if ("error" in hopResolved) {
        store.insertAgentLine(live.sessionId, { kind: "system", body: hopResolved.error });
        updateRun(live.runId, { status: "failed", error: hopResolved.error, activity: null, partial: null });
        return;
      }
      const planMode = !readOnly && store.projectOf(live.sessionId)?.mode === "plan";
      const tools = endpointProjectTools({
        readOnly,
        hasConsult: Boolean(live.consultMount),
        bridgeTools: live.consultMount?.bridge.tools,
        planMode,
      });
      const systemPrompt = buildEndpointProjectPrompt({
        projectDir: project.dir,
        readOnly,
        planMode,
        hasConsult: Boolean(live.consultMount),
        locale,
      });
      const toolsBytes = promptBytes([], tools);
      const systemBytes = Buffer.byteLength(systemPrompt);

      // Enforce daily spend cap at hop boundaries.
      if (dailySpendCapBlocked(store)) {
        const cap = store.settingsCached().spend_cap_usd;
        const capMsg = en
          ? `Stopped: daily spend cap${cap ? ` ($${cap})` : ""} reached.`
          : `已停止：今日花费已达到上限${cap ? `（$${cap}）` : ""}。`;
        store.insertAgentLine(live.sessionId, { kind: "system", body: capMsg });
        updateRun(live.runId, { status: "stopped", error: capMsg, activity: null, partial: null });
        return;
      }

      let activeRows = store.listActiveProjectApiMessages(live.sessionId);
      let chatHistory = toChatMessages(activeRows);
      const reqMessages: ChatMessage[] = [{ role: "system", content: systemPrompt }, ...chatHistory, ...transientMessages];
      const reqBytes = promptBytes(reqMessages, tools);

      if (!compactedThisHop && nearWindow(reqBytes, hopResolved.contextWindow, bytesPerToken)) {
        updateRun(live.runId, { activity: en ? "Compacting context…" : "正在压缩上下文…" });
        const did = await compactSession(live, hopResolved, locale, {
          systemBytes,
          toolsBytes,
          bytesPerToken,
          fitBytes: lastFitBytes,
        });
        if (did) {
          compactedThisHop = true;
          activeRows = store.listActiveProjectApiMessages(live.sessionId);
          chatHistory = toChatMessages(activeRows);
        }
      }

      const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }, ...chatHistory, ...transientMessages];
      const limits = hopLimits(hopResolved.catalog, isLocal(hopResolved.baseUrl));
      live.partial = [...textSegments, cutPrefix].filter((s) => s.trim()).join("\n\n");
      updateRun(live.runId, { status: "running", activity: null, approval: null, partial: live.partial || null });

      let hopText = "";
      const result = await completions.complete({
        baseUrl: hopResolved.baseUrl,
        apiKey: hopResolved.apiKey,
        apiFormat: hopResolved.provider.api_format,
        workspaceId: hopResolved.provider.workspace_id,
        model: hopResolved.model,
        thinkingLevel: hopResolved.thinkingLevel,
        maxTokens: limits.maxTokens,
        wallMs: limits.wallMs,
        affinity: `deskfolk-project-${live.sessionId}`,
        messages,
        tools,
        signal: live.controller.signal,
        onToken: (token) => {
          hopText += token;
          live.partial = [...textSegments, cutPrefix, hopText].filter((s) => s.trim()).join("\n\n");
          updateRun(live.runId, { partial: live.partial });
        },
      });

      if (live.controller.signal.aborted || live.stopped) {
        if (hopText.trim()) textSegments.push(hopText.trim());
        break;
      }

      if (!result.ok) {
        if (result.usage) recordSpend(live.sessionId, live.runId, hopResolved, result.usage, result.missingReason);
        if (result.failKind === "context_full" && !compactedThisHop) {
          updateRun(live.runId, { activity: en ? "Context full, compacting…" : "上下文已满，正在压缩…" });
          const did = await compactSession(live, hopResolved, locale, {
            systemBytes,
            toolsBytes,
            bytesPerToken,
            fitBytes: lastFitBytes,
          });
          if (did) {
            compactedThisHop = true;
            continue;
          }
        }
        if (isRetriedFailure(result.failKind) && !retried) {
          retried = true;
          transientMessages.push({ role: "user", content: retryNote(locale, result.failKind) });
          continue;
        }
        const detail = result.errorDetail ? (en ? `: ${result.errorDetail}` : `：${result.errorDetail}`) : "";
        const errMsg = en
          ? `Model request failed (${result.failKind})${detail}`
          : `模型请求失败（${result.failKind}）${detail}。`;
        store.insertAgentLine(live.sessionId, { kind: "system", body: errMsg });
        updateRun(live.runId, { status: "failed", error: errMsg, activity: null, partial: null });
        return;
      }

      compactedThisHop = false;
      const sentBytes = promptBytes(messages, tools);
      lastFitBytes = Math.max(lastFitBytes, sentBytes);
      if (result.usage?.input_tokens && result.usage.input_tokens > 0) {
        bytesPerToken = Math.max(1, sentBytes / result.usage.input_tokens);
        store.recordProjectContext(live.sessionId, {
          used: result.usage.input_tokens,
          limit: hopResolved.contextWindow ?? null,
          model: hopResolved.model,
        });
      }
      recordSpend(live.sessionId, live.runId, hopResolved, result.usage, result.missingReason);

      const failure = replyFailure(result);
      if (failure) {
        if (!retried) {
          retried = true;
          transientMessages.push({ role: "user", content: retryNote(locale, failure) });
          continue;
        }
        const errMsg = en
          ? `Model reply failed (${failure}).`
          : `模型回复异常（${failure}）。`;
        store.insertAgentLine(live.sessionId, { kind: "system", body: errMsg });
        updateRun(live.runId, { status: "failed", error: errMsg, activity: null, partial: null });
        return;
      }
      retried = false;

      // Output reached max_tokens without completing: carry on once (or ask to split cut tool args).
      if (result.finishReason === "length" && result.toolCalls.length === 0) {
        if (continued) {
          const errMsg = en
            ? "Model reply was truncated twice at the output limit."
            : "模型回复连续两次达到输出上限被截断。";
          store.insertAgentLine(live.sessionId, { kind: "system", body: errMsg });
          updateRun(live.runId, { status: "failed", error: errMsg, activity: null, partial: null });
          return;
        }
        continued = true;
        if (result.content.trim()) {
          cutPrefix = cutPrefix ? `${cutPrefix}\n\n${result.content}` : result.content;
          transientMessages.push({ role: "assistant", content: result.content });
        }
        transientMessages.push({ role: "user", content: continueNote(locale, result.toolArgsCut === true) });
        continue;
      }
      continued = false;

      // Empty reply (no text and no tool calls): ask once rather than silently ending the run.
      if (result.toolCalls.length === 0 && !result.content.trim()) {
        if (!emptyNudged) {
          emptyNudged = true;
          transientMessages.push({ role: "user", content: emptyReplyNote(locale) });
          continue;
        }
        if (textSegments.length === 0 && !cutPrefix.trim()) {
          const errMsg = en
            ? "Model returned an empty reply."
            : "模型连续返回空回复。";
          store.insertAgentLine(live.sessionId, { kind: "system", body: errMsg });
          updateRun(live.runId, { status: "failed", error: errMsg, activity: null, partial: null });
          return;
        }
      }
      emptyNudged = false;

      const combinedContent = cutPrefix
        ? [cutPrefix, result.content].filter((s) => s.trim()).join("\n\n")
        : result.content;
      cutPrefix = "";
      transientMessages = [];

      const finalHopText = combinedContent.trim();
      if (finalHopText) textSegments.push(finalHopText);

      store.appendProjectApiMessage({
        sessionId: live.sessionId,
        runId: live.runId,
        role: "assistant",
        content: combinedContent,
        toolCalls: result.toolCalls,
        carry: result.carry ?? null,
        model: hopResolved.model,
        providerId: hopResolved.provider.id,
      });

      if (result.toolCalls.length === 0) {
        const reply = textSegments.join("\n\n").trim();
        if (planMode && reply) {
          const answer = await waitApproval(live, { kind_key: PLAN_APPROVAL_KIND, target: project.dir, summary: reply }, null);
          if (live.controller.signal.aborted || live.stopped) return;
          updateRun(live.runId, { status: "running", approval: null });
          store.insertAgentLine(live.sessionId, { kind: "bot", body: reply });
          if (answer.kind === "allow") {
            store.tuneProjectSession(live.sessionId, { mode: null });
            live.queue.unshift({
              messageId: null,
              text: en ? "The plan is approved. Implement it now." : "计划已批准，现在按计划去做。",
              attachments: [],
            });
          } else if (answer.kind === "revise") {
            live.queue.unshift(answer.line);
          }
          return;
        }
        if (reply) store.insertAgentLine(live.sessionId, { kind: "bot", body: reply });
        return;
      }

      // Execute tool calls sequentially so approval cards and file writes stay ordered and clear.
      for (const call of result.toolCalls) {
        if (live.controller.signal.aborted || live.stopped) break;
        const step = await runOneToolCall(live, call, hopResolved, project.dir, readOnly, planMode, locale, configDirs, home, textSegments);
        if (step === "keep_planning") return;
      }
    }

    // If loop ended via Stop with partial text, preserve what was said and patch dangling tool calls.
    if (live.stopped || live.controller.signal.aborted) {
      const kept = [...textSegments, cutPrefix].filter((s) => s.trim()).join("\n\n").trim();
      if (kept) {
        store.insertAgentLine(live.sessionId, { kind: "bot", body: kept });
        store.appendProjectApiMessage({
          sessionId: live.sessionId,
          runId: live.runId,
          role: "assistant",
          content: `${kept}\n\n[Interrupted by user Stop]`,
          model: resolved.model,
          providerId: resolved.provider.id,
        });
      }
      store.patchDanglingProjectToolCalls(live.sessionId, "Interrupted by user Stop.", live.runId);
    }
  }

  async function waitApproval(live: LiveRun, approval: AgentRunApproval, activity: string | null): Promise<ApprovalAnswer> {
    updateRun(live.runId, { status: "waiting_approval", approval, activity, ...(approval.kind_key === PLAN_APPROVAL_KIND ? { partial: null } : {}) });
    const answer = await new Promise<ApprovalAnswer>((resolveApproval) => {
      live.approval = { approval, resolve: resolveApproval };
    });
    live.approval = null;
    return answer;
  }

  async function runOneToolCall(
    live: LiveRun,
    call: ToolCall,
    target: ResolvedTarget,
    projectDir: string,
    readOnly: boolean,
    planMode: boolean,
    locale: Locale,
    configDirs: string[],
    home: string,
    textSegments: string[],
  ): Promise<"continue" | "keep_planning"> {
    const en = locale === "en";
    const startedAt = isoNow();
    const parsed = parseArgsJson(call.arguments);
    if (!parsed.ok) {
      store.appendProjectApiMessage({
        sessionId: live.sessionId,
        runId: live.runId,
        role: "tool",
        toolCallId: call.id,
        toolName: call.name,
        content: JSON.stringify({ ok: false, error: parsed.error }),
        model: target.model,
        providerId: target.provider.id,
        ok: false,
        startedAt,
        endedAt: isoNow(),
      });
      return "continue";
    }

    const args = parsed.value;
    if (call.name === "submit_plan") {
      if (readOnly) {
        store.appendProjectApiMessage({
          sessionId: live.sessionId,
          runId: live.runId,
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: JSON.stringify({ ok: false, error: "Consultants cannot submit plans; answer directly." }),
          model: target.model,
          providerId: target.provider.id,
          ok: false,
          startedAt,
          endedAt: isoNow(),
        });
        return "continue";
      }
      const planText = typeof args.plan === "string" ? args.plan.trim() : "";
      if (!planText) {
        store.appendProjectApiMessage({
          sessionId: live.sessionId,
          runId: live.runId,
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: JSON.stringify({ ok: false, error: "plan must be a non-empty markdown string" }),
          model: target.model,
          providerId: target.provider.id,
          ok: false,
          startedAt,
          endedAt: isoNow(),
        });
        return "continue";
      }
      const answer = await waitApproval(live, { kind_key: PLAN_APPROVAL_KIND, target: projectDir, summary: planText }, null);
      if (live.controller.signal.aborted || live.stopped) return "keep_planning";
      updateRun(live.runId, { status: "running", approval: null });
      store.insertAgentLine(live.sessionId, { kind: "bot", body: planText });
      textSegments.length = 0;
      if (answer.kind === "allow") {
        store.tuneProjectSession(live.sessionId, { mode: null });
        store.appendProjectApiMessage({
          sessionId: live.sessionId,
          runId: live.runId,
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: JSON.stringify({
            ok: true,
            approved: true,
            message: en
              ? "The plan is approved. Plan mode is now off; implement the plan now."
              : "计划已批准，已退出计划模式，现在按计划开始实现。",
          }),
          model: target.model,
          providerId: target.provider.id,
          ok: true,
          startedAt,
          endedAt: isoNow(),
        });
        return "continue";
      }
      if (answer.kind === "revise") {
        store.appendProjectApiMessage({
          sessionId: live.sessionId,
          runId: live.runId,
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: JSON.stringify({
            ok: true,
            approved: false,
            feedback: answer.line.text,
            message: en
              ? "The user requested revisions to the plan. Stay in plan mode, update the plan based on their feedback, and call submit_plan again."
              : "用户对计划提出了修改意见。请保持计划模式，按意见调整方案后再次调用 submit_plan。",
          }),
          model: target.model,
          providerId: target.provider.id,
          ok: true,
          startedAt,
          endedAt: isoNow(),
        });
        return "continue";
      }
      store.appendProjectApiMessage({
        sessionId: live.sessionId,
        runId: live.runId,
        role: "tool",
        toolCallId: call.id,
        toolName: call.name,
        content: JSON.stringify({
          ok: true,
          approved: false,
          message: en
            ? "The user chose to keep planning and will tell you what to adjust next."
            : "用户选择接着改计划，等待用户的下一步说明。",
        }),
        model: target.model,
        providerId: target.provider.id,
        ok: true,
        startedAt,
        endedAt: isoNow(),
      });
      return "keep_planning";
    }

    const action = actionOfEndpointTool(call.name, args, projectDir);
    if (namesSavedMail([action.command, action.paths])) store.markMailTaint("session", live.sessionId);
    const decision = decideEndpointTool({
      action,
      projectDir,
      permission: projectPermission(store, live.sessionId),
      afterMail: sessionReadMail(store, live.sessionId),
      readOnly,
      planMode,
      configDirs,
      accounts: (runner) => (runner === "claude_code" ? store.claudeCodeConfigDirs() : store.agentConfigDirs(runner)),
      home,
    });

    const framed = frameOf(action);
    const placed = placeOfCall(framed.place.tool, framed.place.input, {
      projectDir,
      cwd: action.cwd,
      home,
      configDirs,
    });
    const place = placed.place;
    const shellAction = placed.action ?? (action.appName === "shell" ? shellActionOf(action.command ?? "") : undefined);
    const frameBase: AgentRunToolInfo = {
      session_id: live.sessionId,
      agent_id: null,
      place,
      ...(shellAction ? { action: shellAction } : {}),
      model: target.model,
      at: startedAt,
    };

    let replayDecision: AgentReplayDecision;
    let allowed = false;
    let denialReason = "";

    if (decision.kind === "allow") {
      allowed = true;
      replayDecision = { decision: "accept", source: "policy", reason_type: "policy" };
    } else if (decision.kind === "deny") {
      allowed = false;
      denialReason = decision.reason;
      replayDecision = { decision: "reject", source: "policy", reason_type: "policy" };
    } else {
      const answer = await waitApproval(live, decision.approval, activityLine(call.name, args));
      if (live.controller.signal.aborted || live.stopped) return "keep_planning";
      updateRun(live.runId, { status: "running", approval: null });
      const userAllowed = answer.kind === "allow";
      allowed = userAllowed;
      if (userAllowed) {
        replayDecision = { decision: "accept", source: "user", reason_type: "user_temporary" };
      } else {
        denialReason = "User denied this action.";
        replayDecision = { decision: "reject", source: "user", reason_type: "user_reject" };
      }
    }

    if (!allowed) {
      const endedAt = isoNow();
      emitToolFrame(live, call.id, framed.name, "started", frameBase, { command: framed.command, target: framed.target });
      emitToolFrame(live, call.id, framed.name, "exited", { ...frameBase, at: endedAt, ok: false }, { command: framed.command, target: framed.target, ok: false });
      store.appendProjectApiMessage({
        sessionId: live.sessionId,
        runId: live.runId,
        role: "tool",
        toolCallId: call.id,
        toolName: call.name,
        content: JSON.stringify({ ok: false, error: denialReason }),
        model: target.model,
        providerId: target.provider.id,
        place,
        action: shellAction ?? null,
        decision: replayDecision,
        ok: false,
        startedAt,
        endedAt,
      });
      return "continue";
    }

    updateRun(live.runId, { activity: activityLine(call.name, args) });
    emitToolFrame(live, call.id, framed.name, "started", frameBase, { command: framed.command, target: framed.target });

    const outcome = await executeEndpointTool(call.name, args, {
      store,
      projectDir,
      runId: live.runId,
      toolCallId: call.id,
      signal: live.controller.signal,
      questions: live.questions,
      consultMount: live.consultMount,
      stream: deps.streams,
      wake: deps.wake,
      shellTimeoutMs: deps.shellTimeoutMs,
    });

    const endedAt = isoNow();
    emitToolFrame(live, call.id, framed.name, "exited", { ...frameBase, at: endedAt, ok: outcome.ok }, {
      command: framed.command,
      target: framed.target,
      ok: outcome.ok,
    });

    store.appendProjectApiMessage({
      sessionId: live.sessionId,
      runId: live.runId,
      role: "tool",
      toolCallId: call.id,
      toolName: call.name,
      content: outcome.output,
      model: target.model,
      providerId: target.provider.id,
      place,
      action: shellAction ?? null,
      decision: replayDecision,
      ok: outcome.ok,
      startedAt,
      endedAt,
    });
    return "continue";
  }

  function startRun(sessionId: string, first: QueuedLine): void {
    const run = store.createAgentRun(sessionId);
    const controller = new AbortController();
    const questions = questionDesk(store, sessionId, (open) => {
      updateRun(run.id, {
        asks: open,
        status: open.length > 0 ? "waiting_approval" : "running",
      });
    });

    const live: LiveRun = {
      sessionId,
      runId: run.id,
      controller,
      questions,
      consultMount: null,
      queue: [first],
      approval: null,
      partial: "",
      stopped: false,
      done: Promise.resolve(),
    };
    live.consultMount = deps.consult?.mount(sessionId, run.id, {
      waitApproval: async (rawApproval, timeoutMs) => {
        const approval: AgentRunApproval = { ...rawApproval, id: rawApproval.id ?? ulid() };
        const waitPromise = waitApproval(live, approval, null);
        if (!timeoutMs || timeoutMs <= 0) {
          const ans = await waitPromise;
          if (!live.stopped) updateRun(live.runId, { status: "running", approval: null });
          return ans.kind === "allow" ? "allow" : "deny";
        }
        const raced = await Promise.race([
          waitPromise.then((ans) => (ans.kind === "allow" ? ("allow" as const) : ("deny" as const))),
          new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), timeoutMs)),
        ]);
        if (raced === "timeout" && live.approval) {
          live.approval = null;
          if (!live.stopped) updateRun(live.runId, { status: "running", approval: null });
        } else if (!live.stopped) {
          updateRun(live.runId, { status: "running", approval: null });
        }
        return raced;
      },
      isPlanMode: () => store.projectOf(sessionId)?.mode === "plan",
    }) ?? null;

    live.done = (async () => {
      try {
        while (live.queue.length > 0 && !live.stopped && !live.controller.signal.aborted) {
          const next = live.queue.shift()!;
          await processLine(live, next);
          const current = store.getAgentRun(live.runId);
          if (current.status === "failed" || current.status === "stopped") break;
        }
        const finalRun = store.getAgentRun(live.runId);
        if (finalRun.status === "running" || finalRun.status === "waiting_approval") {
          updateRun(live.runId, {
            status: live.stopped ? "stopped" : "completed",
            activity: null,
            partial: null,
            approval: null,
            asks: [],
          });
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (!live.stopped) {
          store.insertAgentLine(sessionId, { kind: "system", body: msg });
          updateRun(live.runId, { status: "failed", error: msg, activity: null, partial: null, approval: null, asks: [] });
        }
      } finally {
        live.questions.close();
        live.consultMount?.close();
        if (live.approval) {
          const resolveApproval = live.approval.resolve;
          live.approval = null;
          resolveApproval({ kind: "deny" });
        }
        if (liveRuns.get(sessionId) === live) liveRuns.delete(sessionId);
      }
    })();

    liveRuns.set(sessionId, live);
  }

  function stopLive(live: LiveRun): AgentRun {
    live.stopped = true;
    live.queue.length = 0;
    live.questions.close();
    if (live.approval) {
      const resolveApproval = live.approval.resolve;
      live.approval = null;
      resolveApproval({ kind: "deny" });
    }
    live.controller.abort();
    return updateRun(live.runId, { status: "stopped", activity: null, partial: null, approval: null, asks: [] }) ?? store.getAgentRun(live.runId);
  }

  return {
    heard(message: Message): void {
      const project = store.projectOf(message.session_id);
      if (!project) return;
      if (!project.parentId && message.body.trim()) {
        store.nameProjectSessionIfUnnamed(message.session_id, message.body);
      }
      const existing = liveRuns.get(message.session_id);
      if (existing) {
        if (existing.questions.takeLine(message)) return;
        // A line sent while a plan approval card waits feeds revision feedback straight into planning.
        if (existing.approval?.approval.kind_key === PLAN_APPROVAL_KIND) {
          const pending = existing.approval;
          existing.approval = null;
          pending.resolve({
            kind: "revise",
            line: { messageId: message.id, text: message.body, attachments: message.attachments },
          });
          return;
        }
        existing.queue.push({ messageId: message.id, text: message.body, attachments: message.attachments });
        return;
      }
      startRun(message.session_id, { messageId: message.id, text: message.body, attachments: message.attachments });
    },

    noteEdited(result: EditMessageResult): void {
      const edit = result.edit;
      if (!edit) return;
      const message = result.message;
      const locale: Locale = store.settingsCached().locale === "en" ? "en" : "zh";
      const existing = liveRuns.get(message.session_id);
      if (existing) {
        const directAt = existing.queue.findIndex((entry) => entry.messageId === message.id && !entry.editOf);
        if (directAt >= 0) {
          existing.queue[directAt] = { messageId: message.id, text: message.body, attachments: message.attachments };
          return;
        }
        const corrAt = existing.queue.findIndex((entry) => entry.editOf === message.id);
        if (corrAt >= 0) {
          const before = existing.queue[corrAt]!.editBefore ?? edit.body_before;
          existing.queue[corrAt] = {
            messageId: null,
            text: projectCorrectionBody(locale, edit.body_after, before),
            attachments: [],
            editOf: message.id,
            editBefore: before,
          };
          return;
        }
        existing.queue.push({
          messageId: null,
          text: projectCorrectionBody(locale, edit.body_after, edit.body_before),
          attachments: [],
          editOf: message.id,
          editBefore: edit.body_before,
        });
        return;
      }
      startRun(message.session_id, {
        messageId: null,
        text: projectCorrectionBody(locale, edit.body_after, edit.body_before),
        attachments: [],
        editOf: message.id,
        editBefore: edit.body_before,
      });
    },

    answer(runId: string, allow: boolean): AgentRun {
      const run = store.getAgentRun(runId);
      const live = liveRuns.get(run.session_id);
      if (!live || live.runId !== runId || !live.approval) {
        throw new HttpError(409, "conflict", "run is not waiting for approval");
      }
      const resolveApproval = live.approval.resolve;
      live.approval = null;
      resolveApproval(allow ? { kind: "allow" } : { kind: "deny" });
      return store.getAgentRun(runId);
    },

    answerAsk(sessionId: string, askId: string, input: { selected?: unknown; custom?: unknown }): Message {
      const live = liveRuns.get(sessionId);
      if (!live) throw new HttpError(422, "invalid_args", "ask is no longer pending");
      return live.questions.answer(askId, input);
    },

    stop(runId: string): AgentRun {
      const run = store.getAgentRun(runId);
      const live = liveRuns.get(run.session_id);
      if (!live || live.runId !== runId) {
        if (run.status === "running" || run.status === "waiting_approval") {
          return updateRun(runId, { status: "stopped", activity: null, partial: null, approval: null, asks: [] }) ?? run;
        }
        return run;
      }
      return stopLive(live);
    },

    stopSession(sessionId: string): void {
      const live = liveRuns.get(sessionId);
      if (live) stopLive(live);
    },

    tune(_sessionId: string, _change: { model?: string | null; effort?: string | null; mode?: ProjectAgentMode | null }): void {
      // Next hop reads `store.projectOf(sessionId)` fresh, so model/thinking changes take effect automatically.
    },

    stopTask(runId: string, _taskId: string): AgentRun {
      return store.getAgentRun(runId);
    },

    async taskOutput(): Promise<null> {
      return null;
    },

    async idle(): Promise<void> {
      await Promise.all([...liveRuns.values()].map((live) => live.done));
    },

    close(): void {
      for (const live of liveRuns.values()) stopLive(live);
    },
  };
}
