/**
 * A scripted OpenAI-compatible endpoint for isolated UI verification. It never calls a real model:
 * every answer is decided by the rules below, so a run is repeatable and costs nothing.
 *
 *   bun apps/daemon/scripts/fake-openai.ts            # listens on 127.0.0.1:17917
 *   REAL_BOT_FAKE_PORT=17918 bun apps/daemon/scripts/fake-openai.ts
 *   REAL_BOT_FAKE_READ_DELAY_MS=3000 REAL_BOT_FAKE_STREAM_DELAY_MS=4000 bun apps/daemon/scripts/fake-openai.ts
 *                                                     # answers late: a line being read, a turn at work, stay on screen
 *
 * Routes:
 *   GET  /v1/models                 — one model, `fixture`, with thinking levels.
 *   POST /v1/chat/completions       — `stream: false` (judgement, route pick, suggestions) answers `{}`,
 *                                     except the organizer, which gets a fixed plan (see `organize`), the
 *                                     scribe, which gets a queued patch or an empty one, a judgement with
 *                                     a queued answer, and the goal-coverage judge, which gets a verdict
 *                                     (see `coverage`); `stream: true` answers by the rules below, as SSE.
 *   POST /__next  { reply }         — queue one scripted reply: `{ content }` or `{ tool_calls: [{ name, arguments }] }`.
 *   POST /__next  { organizer }     — queue one organizer answer (a JSON string, or an object to stringify).
 *   POST /__next  { scribe }        — queue one scribe answer, `{ adds, raises, supersedes }` (a JSON string, or an object).
 *   POST /__next  { judgement }     — queue one participation judgement: "join", "pass", or `{ decision, reason }`.
 *                                     Without one a judgement still answers `{}`, which reads as a pass.
 *   POST /__next  { coverage }      — queue one goal-coverage verdict (a JSON string, or an object to stringify).
 *   POST /__next  { filing }        — queue one reading of where a line belongs (ADR 0057), e.g.
 *                                     `{ about: "jobs", jobs: [{ job: "J1", ticket: null, parts: [] }] }` or `{ about: "new" }`.
 *                                     Without one it reads a line as about the one job it was shown, else `unclear`.
 *   GET  /__log                     — every request received, newest last (messages trimmed).
 *
 * Rules for a streamed turn, when nothing is queued:
 *   1. The last message is a tool result → a short closing reply.
 *   2. The trigger carries a batch of annotations (`[批注 i/n · id=… · 给 Writer]` / `[Annotation i/n · id=… · for Writer]`, at the start of a line) →
 *      one `resolve_annotation` call per id, each with a note; then (rule 1) a closing reply.
 *   3. Otherwise → a plain acknowledgement quoting the first line of the trigger.
 */

type ChatPart = { type: string; text?: string };
type ChatMessage = { role: string; content: string | ChatPart[] | null; tool_calls?: unknown[]; tool_call_id?: string };
type Scripted = { content?: string; tool_calls?: Array<{ name: string; arguments: Record<string, unknown> }> };

const port = Number(process.env.REAL_BOT_FAKE_PORT ?? 17917);
/** How long a `stream: false` call (reading a line, filing it, a judgement) and a streamed turn wait before answering. */
const readDelayMs = Number(process.env.REAL_BOT_FAKE_READ_DELAY_MS ?? 0);
const streamDelayMs = Number(process.env.REAL_BOT_FAKE_STREAM_DELAY_MS ?? 0);
const queue: Scripted[] = [];
const organizerQueue: string[] = [];
const scribeQueue: string[] = [];
const judgementQueue: string[] = [];
const coverageQueue: string[] = [];
const filingQueue: string[] = [];
const log: Array<{ at: string; stream: boolean; tools: string[]; last: string; images: number }> = [];
let callSeq = 0;

function text(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part.type === "text" ? part.text ?? "" : "")).join("\n");
}

function images(content: ChatMessage["content"]): number {
  return Array.isArray(content) ? content.filter((part) => part.type === "image_url").length : 0;
}

/** The trigger: the user-role message the daemon marked `（本轮触发）`, else the last user message. */
function trigger(messages: ChatMessage[]): ChatMessage | undefined {
  const users = messages.filter((m) => m.role === "user");
  return users.find((m) => text(m.content).includes("（本轮触发）")) ?? users.at(-1);
}

/** A short call's kind, by its system prompt's opening line; the daemon's constants are not imported to keep this script standalone. */
function systemStarts(messages: ChatMessage[], opening: string): boolean {
  const system = messages.find((m) => m.role === "system");
  return text(system?.content ?? "").startsWith(opening);
}

function isOrganizerCall(messages: ChatMessage[]): boolean {
  return systemStarts(messages, "你在替这个会话整理「规划」和「任务」");
}

function isScribeCall(messages: ChatMessage[]): boolean {
  return systemStarts(messages, "你是书记员");
}

function isJudgementCall(messages: ChatMessage[]): boolean {
  return systemStarts(messages, "你正在做一次判断，不是轮次");
}

function isCoverageCall(messages: ChatMessage[]): boolean {
  return systemStarts(messages, "你在核对一件事做完了没有");
}

function isFilingCall(messages: ChatMessage[]): boolean {
  return systemStarts(messages, "你在替一个多 Bot 协作应用判断用户刚说的一句话是在说哪件事");
}

/** Where a line belongs, when nothing is queued: the one job the reading was shown, else no telling. */
function filing(messages: ChatMessage[]): string {
  const queued = filingQueue.shift();
  if (queued) return queued;
  let payload: { jobs?: Array<{ ref: string }> } = {};
  try {
    payload = JSON.parse(text(messages.filter((m) => m.role === "user").at(-1)?.content ?? "{}")) as typeof payload;
  } catch {
    payload = {};
  }
  const jobs = payload.jobs ?? [];
  return JSON.stringify(jobs.length === 1 ? { about: "jobs", jobs: [{ job: jobs[0]!.ref, ticket: null, parts: [] }] } : { about: "unclear" });
}

/**
 * The goal-coverage judge, when nothing is queued: one requirement per acceptance line of the
 * plan (else the brief's first line), covered when any delivery has text, missing otherwise. It
 * checks the pipeline end to end, not the job.
 */
function coverage(messages: ChatMessage[]): string {
  const queued = coverageQueue.shift();
  if (queued) return queued;
  let payload: { brief?: string; plan?: { acceptance?: string[] }; deliveries?: Array<{ path: string; excerpt: string | null }> } = {};
  try {
    payload = JSON.parse(text(messages.filter((m) => m.role === "user").at(-1)?.content ?? "{}")) as typeof payload;
  } catch {
    payload = {};
  }
  const items = payload.plan?.acceptance?.length ? payload.plan.acceptance : [(payload.brief ?? "交付").split("\n")[0]!.slice(0, 80)];
  const delivered = (payload.deliveries ?? []).filter((d) => d.excerpt && d.excerpt.trim());
  const status = delivered.length > 0 ? "covered" : "missing";
  return JSON.stringify({
    requirements: items.map((item) => ({ text: item, status, evidence: delivered.length > 0 ? `${delivered[0]!.path}（脚本评判）` : "没有" })),
    summary: delivered.length > 0 ? "脚本评判：交出了文件。" : "脚本评判：没有交出文件。",
  });
}

/**
 * A fixed filing, so a UI check can see a plan and its tickets without a model: a session with
 * no plan gets one named after the message, with one ticket in progress under the first Bot in
 * the room and the message filed under it; a session with a plan continues it, moving its first
 * ticket to review once a file has been handed over.
 */
function organize(messages: ChatMessage[]): string {
  const queued = organizerQueue.shift();
  if (queued) return queued;
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(text(messages.filter((m) => m.role === "user").at(-1)?.content ?? "{}")) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  const current = payload.current_plan as { spec?: Record<string, unknown> | null; tickets?: Array<{ id: string; title: string; status: string; worker: string | null }> } | null | undefined;
  const session = payload.session as { members?: string[] } | undefined;
  const worker = session?.members?.[0] ?? null;
  const message = payload.message as { body?: string } | null | undefined;
  if (!current) {
    const goal = (message?.body ?? "验证").split("\n")[0]!.slice(0, 60);
    return JSON.stringify({
      decision: "new",
      // No rules or Done when: the organizer no longer writes them (ADR 0042), and the store drops any.
      plan: { kind: "验证", goal, process: [`${worker ?? "Bot"} 做，用户验收`], progress: { done: [], open: ["初稿"], blocked: [] }, status: "active" },
      tickets: [{ id: "new-1", title: "初稿", spec: "先交第一版", status: "doing", worker }],
      message_ticket: "new-1",
    });
  }
  const since = payload.since_last_revision as { artifacts?: unknown[] } | undefined;
  const first = current.tickets?.[0];
  const delivered = (since?.artifacts?.length ?? 0) > 0;
  return JSON.stringify({
    decision: "continue",
    plan: current.spec ?? { goal: "验证", status: "active" },
    tickets: first && delivered ? [{ id: first.id, title: first.title, status: "review", worker: first.worker }] : [],
    message_ticket: payload.mode === "message" && first ? first.id : null,
  });
}

function decide(messages: ChatMessage[]): Scripted {
  const queued = queue.shift();
  if (queued) return queued;
  const last = messages.at(-1);
  if (last?.role === "tool") {
    const resolved = messages.filter((m) => m.role === "tool" && text(m.content).includes('"resolved"')).length;
    return { content: resolved > 0 ? `已按批注改好，逐条标成了已处理（${resolved} 条）。` : "好了。" };
  }
  const body = text(trigger(messages)?.content ?? "");
  const ids = [...body.matchAll(/^\[(?:批注|Annotation) \d+\/\d+ · id=([0-9A-HJKMNP-TV-Z]{26}) · /gm)].map((m) => m[1]!);
  if (ids.length > 0) {
    return {
      tool_calls: ids.map((id, i) => ({ name: "resolve_annotation", arguments: { id, note: `按第 ${i + 1} 条意见改了` } })),
    };
  }
  const first = body.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("【") && line !== "（本轮触发）") ?? "";
  return { content: `收到：${first.slice(0, 60)}` };
}

function sse(chunks: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

/**
 * The prompt's size, messages and tool definitions, counted generously (three characters a token).
 * A fixed small number read as an endpoint that silently cut the prompt to fit its context, and
 * every turn failed with 「提示词超出了模型的上下文窗口」.
 */
function promptTokens(request: unknown): number {
  return Math.max(1, Math.ceil(JSON.stringify(request).length / 3));
}

function streamed(reply: Scripted, request: unknown): Response {
  const prompt = promptTokens(request);
  const usage = { prompt_tokens: prompt, completion_tokens: 20, total_tokens: prompt + 20 };
  const chunks: unknown[] = [];
  if (reply.tool_calls?.length) {
    reply.tool_calls.forEach((call, index) => {
      chunks.push({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: `call_${++callSeq}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } }] });
    });
    chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
  } else {
    const content = reply.content ?? "";
    for (let i = 0; i < content.length; i += 12) chunks.push({ choices: [{ index: 0, delta: { content: content.slice(i, i + 12) } }] });
    chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  }
  chunks.push({ choices: [], usage });
  return sse(chunks);
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/v1/models") {
      return Response.json({ object: "list", data: [{ id: "fixture", object: "model", reasoning_efforts: ["low", "medium", "high"] }] });
    }
    if (request.method === "GET" && url.pathname === "/__log") return Response.json(log);
    if (request.method === "POST" && url.pathname === "/__next") {
      const body = (await request.json()) as {
        reply?: Scripted;
        organizer?: string | Record<string, unknown>;
        scribe?: string | Record<string, unknown>;
        judgement?: string | Record<string, unknown>;
        coverage?: string | Record<string, unknown>;
        filing?: string | Record<string, unknown>;
      };
      if (body.reply) queue.push(body.reply);
      if (body.organizer !== undefined) organizerQueue.push(typeof body.organizer === "string" ? body.organizer : JSON.stringify(body.organizer));
      if (body.scribe !== undefined) scribeQueue.push(typeof body.scribe === "string" ? body.scribe : JSON.stringify(body.scribe));
      if (body.judgement !== undefined) {
        const verdict = body.judgement === "join" || body.judgement === "pass" ? { decision: body.judgement, reason: "scripted" } : body.judgement;
        judgementQueue.push(typeof verdict === "string" ? verdict : JSON.stringify(verdict));
      }
      if (body.coverage !== undefined) coverageQueue.push(typeof body.coverage === "string" ? body.coverage : JSON.stringify(body.coverage));
      if (body.filing !== undefined) filingQueue.push(typeof body.filing === "string" ? body.filing : JSON.stringify(body.filing));
      return Response.json({
        queued: queue.length,
        organizer: organizerQueue.length,
        scribe: scribeQueue.length,
        judgement: judgementQueue.length,
        coverage: coverageQueue.length,
        filing: filingQueue.length,
      });
    }
    if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
      const body = (await request.json()) as { messages?: ChatMessage[]; stream?: boolean; tools?: Array<{ function?: { name?: string } }> };
      const messages = body.messages ?? [];
      const last = trigger(messages);
      log.push({
        at: new Date().toISOString(),
        stream: Boolean(body.stream),
        tools: (body.tools ?? []).map((tool) => tool.function?.name ?? "?"),
        last: text(last?.content ?? "").slice(0, 4000),
        images: messages.reduce((n, m) => n + images(m.content), 0),
      });
      if (!body.stream) {
        if (readDelayMs > 0) await Bun.sleep(readDelayMs);
        const content = isOrganizerCall(messages)
          ? organize(messages)
          : isScribeCall(messages)
            ? (scribeQueue.shift() ?? '{"adds": [], "raises": [], "supersedes": []}')
            : isJudgementCall(messages)
              ? (judgementQueue.shift() ?? "{}")
              : isCoverageCall(messages)
                ? coverage(messages)
                : isFilingCall(messages)
                  ? filing(messages)
                  : "{}";
        return Response.json({ choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } });
      }
      if (streamDelayMs > 0) await Bun.sleep(streamDelayMs);
      return streamed(decide(messages), { messages, tools: body.tools });
    }
    return new Response("not found", { status: 404 });
  },
});

console.log(`fake OpenAI endpoint on http://${server.hostname}:${server.port}/v1`);
