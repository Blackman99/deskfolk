import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { PermissionMode } from "@real-bot/protocol";
import { anchorAt, expandHome, type AgentDecision } from "./claude-code/policy";
import { agentRecordDirs } from "./engine/agent/credentials";
import { decideAction, type AppAction } from "./engine/agent/policy";
import { atomicWrite, fileEtag } from "./file-integrity";
import { asksKeychainForSecret } from "./keychains";
import type { AgentTool } from "./engine/agent-runner";
import { isMailToolName } from "./project-app-tools";
import { DESCRIBE_PAGE_MCP_SPEC, SHOW_PAGE_MCP_SPEC } from "./live-page-tool";
import { recordLiveProc, signalGroup, stopGroup } from "./live-procs";
import { killProcessTree, toolShell } from "./platform";
import type { AgentQuestion, QuestionDesk } from "./project-asks";
import { answerText } from "./project-asks";
import { CONSULT_TOOL_SPEC, type ConsultMount } from "./project-consult";
import type { ChatTool } from "./prompts";
import { COMMAND_STREAM_BYTES } from "./streams";
import { serializeToolResult } from "./tool-results";
import type { Store } from "./store";
import type { WakeWatch } from "./wake";
import { skipName } from "./workspace-browse";
import type { ShellStream } from "./workspace-tools";
import { SHELL_TIMEOUT_MS } from "./workspace-tools";

const READ_DEFAULT_LINES = 400;
const READ_MAX_LINES = 2000;
const READ_MAX_BYTES = 256 * 1024;
const GLOB_MAX_RESULTS = 200;
const GREP_MAX_RESULTS = 100;
const GREP_MAX_FILE_BYTES = 512 * 1024;
const LIST_MAX_ENTRIES = 200;
const SHELL_DEFAULT_TIMEOUT_MS = 120_000;
const SHELL_MAX_TIMEOUT_MS = SHELL_TIMEOUT_MS;
const SKIP_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "target"]);

export type ProjectApiToolName =
  | "read_file"
  | "edit_file"
  | "write_file"
  | "delete_file"
  | "list_dir"
  | "glob"
  | "grep"
  | "shell"
  | "ask_user"
  | "submit_plan"
  | "consult"
  | "describe_page"
  | "show_page";

function toChatTool(
  name: string,
  description: string,
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] },
): ChatTool {
  return { type: "function", function: { name, description, parameters } };
}

/** Builds the tool list offered to an endpoint project session (consultants get read tools; plan mode adds `submit_plan` and omits edits/shell). */
export function endpointProjectTools(opts: { readOnly: boolean; hasConsult: boolean; bridgeTools?: readonly AgentTool[]; planMode?: boolean }): ChatTool[] {
  const planning = Boolean(opts.planMode && !opts.readOnly);
  const tools: ChatTool[] = [
    toChatTool(
      "read_file",
      "Read a UTF-8 text file with 1-based line numbers. Supports `offset` and `limit` for slicing large files.",
      {
        type: "object",
        properties: {
          path: { type: "string", description: "File path (relative to the project directory, or absolute)." },
          offset: { type: "integer", description: "1-based starting line number (default 1)." },
          limit: { type: "integer", description: `Maximum lines to return (default ${READ_DEFAULT_LINES}, max ${READ_MAX_LINES}).` },
        },
        required: ["path"],
      },
    ),
    toChatTool(
      "list_dir",
      "List files and directories inside a folder (skipping common build/dependency noise by default).",
      {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path (default: project root)." },
        },
      },
    ),
    toChatTool(
      "glob",
      "Find files matching a glob pattern (e.g. `src/**/*.ts`) within the project directory or a subdirectory.",
      {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Glob pattern supporting `*`, `**`, `?`, `{a,b}`." },
          path: { type: "string", description: "Optional base directory relative to the project directory." },
        },
        required: ["pattern"],
      },
    ),
    toChatTool(
      "grep",
      "Search for a regular expression or literal text across files in the project directory.",
      {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Regular expression (or literal text when `fixed` is true)." },
          path: { type: "string", description: "Optional file or subdirectory to search (default: project root)." },
          glob: { type: "string", description: "Optional file glob filter, e.g. `*.ts` or `**/*.tsx`." },
          fixed: { type: "boolean", description: "Treat `pattern` as a literal string instead of a regex." },
          max_results: { type: "integer", description: `Maximum matching lines to return (default ${GREP_MAX_RESULTS}).` },
        },
        required: ["pattern"],
      },
    ),
    toChatTool(
      "ask_user",
      "Ask the user clarifying questions with optional choices and wait for their answers.",
      {
        type: "object",
        properties: {
          questions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                question: { type: "string" },
                header: { type: "string" },
                multiSelect: { type: "boolean" },
                options: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      label: { type: "string" },
                      description: { type: "string" },
                    },
                    required: ["label"],
                  },
                },
              },
              required: ["question"],
            },
          },
        },
        required: ["questions"],
      },
    ),
  ];

  if (planning) {
    tools.push(
      toChatTool(
        "submit_plan",
        "Present the completed Markdown implementation plan to the user for approval. Call this when your research is complete and the plan is ready to review.",
        {
          type: "object",
          properties: {
            plan: { type: "string", description: "The full implementation plan in Markdown (concrete files, steps, and verification)." },
          },
          required: ["plan"],
        },
      ),
    );
  }

  if (!opts.readOnly && !planning) {
    tools.push(
      toChatTool(
        "edit_file",
        "Replace exact text in an existing file. `old_string` must match uniquely unless `replace_all` is true.",
        {
          type: "object",
          properties: {
            path: { type: "string", description: "File path relative to the project directory (or absolute)." },
            old_string: { type: "string", description: "Exact existing text to replace." },
            new_string: { type: "string", description: "Replacement text." },
            replace_all: { type: "boolean", description: "Replace all occurrences instead of requiring a unique match." },
          },
          required: ["path", "old_string", "new_string"],
        },
      ),
      toChatTool(
        "write_file",
        "Create a new file or overwrite an existing file with the provided UTF-8 content (creates parent directories).",
        {
          type: "object",
          properties: {
            path: { type: "string", description: "File path relative to the project directory (or absolute)." },
            content: { type: "string", description: "Full file content." },
          },
          required: ["path", "content"],
        },
      ),
      toChatTool(
        "delete_file",
        "Delete a single file.",
        {
          type: "object",
          properties: {
            path: { type: "string", description: "File path to delete." },
          },
          required: ["path"],
        },
      ),
      toChatTool(
        "shell",
        "Run a foreground shell command inside the project directory and return its exit code, stdout, and stderr.",
        {
          type: "object",
          properties: {
            command: { type: "string", description: "Shell command to run." },
            cwd: { type: "string", description: "Optional working directory (default: project directory)." },
            timeout_ms: { type: "integer", description: `Optional timeout in milliseconds (default ${SHELL_DEFAULT_TIMEOUT_MS}, max ${SHELL_MAX_TIMEOUT_MS}).` },
          },
          required: ["command"],
        },
      ),
    );
  }

  if (opts.hasConsult && !opts.readOnly) {
    const asParams = (schema: Record<string, unknown>) => ({
      type: "object" as const,
      properties: (schema.properties as Record<string, unknown>) ?? {},
      ...(Array.isArray(schema.required) ? { required: schema.required as string[] } : {}),
    });
    if (opts.bridgeTools && opts.bridgeTools.length > 0) {
      for (const t of opts.bridgeTools) {
        tools.push(toChatTool(t.name, t.description, asParams(t.inputSchema)));
      }
    } else {
      tools.push(
        toChatTool(CONSULT_TOOL_SPEC.name, CONSULT_TOOL_SPEC.description, asParams(CONSULT_TOOL_SPEC.inputSchema)),
        toChatTool(DESCRIBE_PAGE_MCP_SPEC.name, DESCRIBE_PAGE_MCP_SPEC.description, asParams(DESCRIBE_PAGE_MCP_SPEC.inputSchema)),
        toChatTool(SHOW_PAGE_MCP_SPEC.name, SHOW_PAGE_MCP_SPEC.description, asParams(SHOW_PAGE_MCP_SPEC.inputSchema)),
      );
    }
  }

  return tools;
}

/** Resolves a tool path argument relative to `projectDir` (expanding `~`). */
export function resolveProjectToolPath(projectDir: string, raw: string, home = homedir()): string {
  const expanded = expandHome(raw.trim() || ".", home, process.platform);
  return isAbsolute(expanded) ? resolve(expanded) : resolve(projectDir, expanded);
}

/** Maps a tool call into an `AppAction` for `decideAction` and `frameOf`. */
export function actionOfEndpointTool(name: string, args: Record<string, unknown>, projectDir: string): AppAction {
  const pathArg = typeof args.path === "string" && args.path.trim() ? [args.path.trim()] : [];
  if (name === "shell") {
    const cwd = typeof args.cwd === "string" && args.cwd.trim() ? anchorAt(projectDir, expandHome(args.cwd.trim(), homedir(), process.platform), process.platform) : projectDir;
    return { appName: "shell", vendorTool: "shell", paths: [], command: typeof args.command === "string" ? args.command : "", cwd };
  }
  if (name === "edit_file" || name === "write_file" || name === "delete_file") {
    return { appName: "write_file", vendorTool: name, paths: pathArg, cwd: projectDir };
  }
  if (name === "read_file") {
    return { appName: "read_file", vendorTool: name, paths: pathArg, cwd: projectDir };
  }
  if (name === "list_dir" || name === "glob" || name === "grep") {
    return { appName: "list_dir", vendorTool: name, paths: pathArg.length > 0 ? pathArg : [projectDir], cwd: projectDir };
  }
  return { appName: "other", vendorTool: name, paths: [], cwd: projectDir };
}

/** Collects every configured agent account directory so credential protection matches local agents. */
export function allCredentialConfigDirs(store: Store): string[] {
  const dirs = new Set<string>(store.claudeCodeConfigDirs());
  for (const runner of ["codex", "grok", "antigravity", "opencode", "zcode"] as const) {
    for (const dir of store.agentConfigDirs(runner)) dirs.add(dir);
  }
  return [...dirs];
}

/** Evaluates one endpoint tool call against Deskfolk's permission mode, plan mode, and credential boundaries. */
export function decideEndpointTool(opts: {
  action: AppAction;
  projectDir: string;
  permission: PermissionMode;
  readOnly: boolean;
  planMode?: boolean;
  configDirs: string[];
  accounts?: (runner: "claude_code" | "grok") => string[];
  home?: string;
  /** The session read mail from outside (ADR 0126). */
  afterMail?: boolean;
}): AgentDecision {
  const home = opts.home ?? homedir();
  const { action } = opts;
  if (action.appName === "shell" && asksKeychainForSecret(action.command ?? "", process.platform)) {
    return { kind: "deny", reason: "accessing system keychains or stored secrets is not permitted" };
  }
  if (opts.planMode && !opts.readOnly && (action.appName === "write_file" || action.appName === "shell")) {
    return { kind: "deny", reason: "Plan mode is active: file edits and shell commands are disabled until the user approves the plan." };
  }
  // App-internal read-only / interactive / mail tools bypass filesystem policy (mail tools enforce their own policy).
  if (
    action.vendorTool === "ask_user" ||
    action.vendorTool === "submit_plan" ||
    action.vendorTool === "consult" ||
    action.vendorTool === "describe_page" ||
    action.vendorTool === "show_page" ||
    isMailToolName(action.vendorTool)
  ) {
    if (opts.readOnly && action.vendorTool !== "ask_user") {
      return { kind: "deny", reason: `tool ${action.vendorTool} is not available in read-only mode` };
    }
    return { kind: "allow", effect: false, appName: "other" };
  }
  return decideAction(action, {
    mode: opts.readOnly ? "readonly" : "work",
    workspace: opts.projectDir,
    home,
    configDirs: opts.configDirs,
    readableDirs: agentRecordDirs(home, opts.accounts ?? (() => []), process.platform),
    permission: opts.readOnly ? "read_only" : opts.permission,
    afterMail: opts.afterMail ?? false,
  });
}

export type EndpointToolExecCtx = {
  store: Store;
  projectDir: string;
  runId: string;
  toolCallId: string;
  signal: AbortSignal;
  questions: QuestionDesk;
  consultMount: ConsultMount | null;
  stream?: ShellStream;
  wake?: WakeWatch;
  shellTimeoutMs?: number;
};

export type EndpointToolOutcome = { ok: boolean; output: string };

function okJson(data: Record<string, unknown>): EndpointToolOutcome {
  return { ok: true, output: serializeToolResult({ ok: true, data }, null) };
}

function errJson(message: string): EndpointToolOutcome {
  return { ok: false, output: serializeToolResult({ ok: false, error: message }, null) };
}

/** Executes an already-authorized endpoint project tool call. */
export async function executeEndpointTool(
  name: string,
  args: Record<string, unknown>,
  ctx: EndpointToolExecCtx,
): Promise<EndpointToolOutcome> {
  try {
    switch (name) {
      case "read_file":
        return execReadFile(args, ctx.projectDir);
      case "edit_file":
        return await execEditFile(args, ctx.projectDir);
      case "write_file":
        return await execWriteFile(args, ctx.projectDir);
      case "delete_file":
        return execDeleteFile(args, ctx.projectDir);
      case "list_dir":
        return execListDir(args, ctx.projectDir);
      case "glob":
        return execGlob(args, ctx.projectDir);
      case "grep":
        return execGrep(args, ctx.projectDir);
      case "shell":
        return await execShell(args, ctx);
      case "ask_user":
        return await execAskUser(args, ctx.questions);
      case "consult":
      case "describe_page":
      case "show_page": {
        if (!ctx.consultMount) return errJson(`tool ${name} is not available here`);
        const res = await ctx.consultMount.bridge.call(name, args);
        return { ok: !res.isError, output: res.text };
      }
      default:
        if (isMailToolName(name)) {
          if (!ctx.consultMount) return errJson(`tool ${name} is not available here`);
          const res = await ctx.consultMount.bridge.call(name, args);
          return { ok: !res.isError, output: res.text };
        }
        return errJson(`unknown tool: ${name}`);
    }
  } catch (error) {
    return errJson(error instanceof Error ? error.message : String(error));
  }
}

function execReadFile(args: Record<string, unknown>, projectDir: string): EndpointToolOutcome {
  if (typeof args.path !== "string" || !args.path.trim()) return errJson("path is required");
  const abs = resolveProjectToolPath(projectDir, args.path);
  if (!existsSync(abs)) return errJson(`file not found: ${args.path}`);
  const st = statSync(abs);
  if (st.isDirectory()) return errJson(`${args.path} is a directory; use list_dir instead`);
  if (st.size > 4 * 1024 * 1024) return errJson(`file is too large (${st.size} bytes)`);
  const buf = readFileSync(abs);
  if (buf.subarray(0, 8192).includes(0)) return errJson("file appears to be binary");
  const allLines = buf.toString("utf8").split(/\r?\n/);
  const offset = typeof args.offset === "number" && Number.isFinite(args.offset) ? Math.max(1, Math.floor(args.offset)) : 1;
  const limit = typeof args.limit === "number" && Number.isFinite(args.limit)
    ? Math.max(1, Math.min(READ_MAX_LINES, Math.floor(args.limit)))
    : READ_DEFAULT_LINES;
  const start = offset - 1;
  const slice = allLines.slice(start, start + limit);
  const formatted: string[] = [];
  let bytes = 0;
  let truncatedByBytes = false;
  for (let i = 0; i < slice.length; i++) {
    const line = `${offset + i}: ${slice[i]}`;
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > READ_MAX_BYTES) {
      truncatedByBytes = true;
      break;
    }
    formatted.push(line);
  }
  const endLine = offset + formatted.length - 1;
  return okJson({
    path: args.path,
    total_lines: allLines.length,
    shown_lines: formatted.length > 0 ? `${offset}-${endLine}` : "0",
    truncated: endLine < allLines.length || truncatedByBytes,
    content: formatted.join("\n"),
  });
}

async function execEditFile(args: Record<string, unknown>, projectDir: string): Promise<EndpointToolOutcome> {
  if (typeof args.path !== "string" || !args.path.trim()) return errJson("path is required");
  if (typeof args.old_string !== "string" || args.old_string.length === 0) return errJson("old_string must be non-empty");
  if (typeof args.new_string !== "string") return errJson("new_string must be a string");
  const abs = resolveProjectToolPath(projectDir, args.path);
  if (!existsSync(abs)) return errJson(`file not found: ${args.path}`);
  const replaceAll = args.replace_all === true;
  const raw = readFileSync(abs);
  const etag = fileEtag(raw);
  const original = raw.toString("utf8");
  const count = original.split(args.old_string).length - 1;
  if (count === 0) return errJson("old_string was not found in the file");
  if (count > 1 && !replaceAll) {
    return errJson(`old_string matched ${count} times; provide more surrounding context or set replace_all=true`);
  }
  const updated = replaceAll
    ? original.split(args.old_string).join(args.new_string)
    : original.replace(args.old_string, () => args.new_string as string);
  atomicWrite(abs, updated, etag);
  return okJson({ path: args.path, replacements: replaceAll ? count : 1 });
}

async function execWriteFile(args: Record<string, unknown>, projectDir: string): Promise<EndpointToolOutcome> {
  if (typeof args.path !== "string" || !args.path.trim()) return errJson("path is required");
  if (typeof args.content !== "string") return errJson("content must be a string");
  const abs = resolveProjectToolPath(projectDir, args.path);
  mkdirSync(dirname(abs), { recursive: true });
  atomicWrite(abs, args.content);
  return okJson({ path: args.path, bytes: Buffer.byteLength(args.content) });
}

function execDeleteFile(args: Record<string, unknown>, projectDir: string): EndpointToolOutcome {
  if (typeof args.path !== "string" || !args.path.trim()) return errJson("path is required");
  const abs = resolveProjectToolPath(projectDir, args.path);
  if (!existsSync(abs)) return errJson(`file not found: ${args.path}`);
  const st = lstatSync(abs);
  if (st.isDirectory()) return errJson("delete_file removes a single file, not a directory");
  unlinkSync(abs);
  return okJson({ path: args.path, deleted: true });
}

function execListDir(args: Record<string, unknown>, projectDir: string): EndpointToolOutcome {
  const rel = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
  const abs = resolveProjectToolPath(projectDir, rel);
  if (!existsSync(abs)) return errJson(`directory not found: ${rel}`);
  if (!statSync(abs).isDirectory()) return errJson(`${rel} is not a directory`);
  const entries = readdirSync(abs, { withFileTypes: true })
    .filter((entry) => !skipName(entry.name))
    .sort((a, b) => (a.isDirectory() !== b.isDirectory() ? (a.isDirectory() ? -1 : 1) : a.name.localeCompare(b.name)));
  const shown = entries.slice(0, LIST_MAX_ENTRIES).map((entry) => ({
    name: entry.name,
    kind: entry.isDirectory() ? "dir" : entry.isSymbolicLink() ? "symlink" : "file",
  }));
  return okJson({ path: rel, entries: shown, truncated: entries.length > LIST_MAX_ENTRIES, total: entries.length });
}

function execGlob(args: Record<string, unknown>, projectDir: string): EndpointToolOutcome {
  if (typeof args.pattern !== "string" || !args.pattern.trim()) return errJson("pattern is required");
  const base = typeof args.path === "string" && args.path.trim() ? resolveProjectToolPath(projectDir, args.path) : projectDir;
  if (!existsSync(base) || !statSync(base).isDirectory()) return errJson(`directory not found: ${args.path ?? "."}`);
  const glob = new Bun.Glob(args.pattern.trim());
  const matches: string[] = [];
  let truncated = false;
  for (const hit of glob.scanSync({ cwd: base, dot: false, onlyFiles: true })) {
    const parts = hit.split(/[\\/]/);
    if (parts.some((p) => SKIP_DIRS.has(p))) continue;
    matches.push(hit);
    if (matches.length >= GLOB_MAX_RESULTS) {
      truncated = true;
      break;
    }
  }
  matches.sort();
  return okJson({ matches, count: matches.length, truncated });
}

function execGrep(args: Record<string, unknown>, projectDir: string): EndpointToolOutcome {
  if (typeof args.pattern !== "string" || !args.pattern) return errJson("pattern is required");
  const maxResults = typeof args.max_results === "number" && Number.isFinite(args.max_results)
    ? Math.max(1, Math.min(300, Math.floor(args.max_results)))
    : GREP_MAX_RESULTS;
  let re: RegExp;
  try {
    const source = args.fixed === true ? args.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : args.pattern;
    re = new RegExp(source);
  } catch (error) {
    return errJson(`invalid regex: ${error instanceof Error ? error.message : String(error)}`);
  }
  const target = typeof args.path === "string" && args.path.trim() ? resolveProjectToolPath(projectDir, args.path) : projectDir;
  if (!existsSync(target)) return errJson(`path not found: ${args.path ?? "."}`);
  const filterGlob = typeof args.glob === "string" && args.glob.trim() ? new Bun.Glob(args.glob.trim()) : null;
  const hits: Array<{ file: string; line: number; text: string }> = [];
  let truncated = false;

  const scanFile = (abs: string) => {
    if (truncated) return;
    let st;
    try {
      st = statSync(abs);
    } catch {
      return;
    }
    if (!st.isFile() || st.size > GREP_MAX_FILE_BYTES) return;
    let buf: Buffer;
    try {
      buf = readFileSync(abs);
    } catch {
      return;
    }
    if (buf.subarray(0, 4096).includes(0)) return;
    const display = relative(projectDir, abs) || abs;
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i]!)) continue;
      hits.push({ file: display, line: i + 1, text: lines[i]!.slice(0, 400) });
      if (hits.length >= maxResults) {
        truncated = true;
        return;
      }
    }
  };

  if (statSync(target).isFile()) {
    scanFile(target);
  } else {
    const walk = (dir: string) => {
      if (truncated) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (truncated) return;
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
          walk(join(dir, entry.name));
        } else if (entry.isFile()) {
          const abs = join(dir, entry.name);
          const relPath = relative(target, abs);
          if (filterGlob && !filterGlob.match(relPath) && !filterGlob.match(entry.name)) continue;
          scanFile(abs);
        }
      }
    };
    walk(target);
  }

  return okJson({ matches: hits, count: hits.length, truncated });
}

async function execShell(args: Record<string, unknown>, ctx: EndpointToolExecCtx): Promise<EndpointToolOutcome> {
  if (typeof args.command !== "string" || !args.command.trim()) return errJson("command is required");
  const command = args.command;
  const cwd = typeof args.cwd === "string" && args.cwd.trim()
    ? resolveProjectToolPath(ctx.projectDir, args.cwd)
    : ctx.projectDir;
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return errJson(`cwd not found: ${args.cwd ?? ctx.projectDir}`);

  const requestedTimeout = typeof args.timeout_ms === "number" && Number.isFinite(args.timeout_ms)
    ? Math.max(1000, Math.min(SHELL_MAX_TIMEOUT_MS, Math.floor(args.timeout_ms)))
    : SHELL_DEFAULT_TIMEOUT_MS;
  const timeoutMs = ctx.shellTimeoutMs ?? requestedTimeout;
  const shell = toolShell();
  const posix = process.platform !== "win32";
  const streamId = `${ctx.runId}:${ctx.toolCallId}`;
  const streaming = Boolean(ctx.stream);
  if (streaming) ctx.stream!.open(streamId, COMMAND_STREAM_BYTES);

  try {
    const proc = Bun.spawn(shell.argv(command), {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: posix,
    });
    const pgid = posix ? proc.pid : null;
    const killNow = () => {
      if (pgid === null) killProcessTree(proc.pid);
      else signalGroup(pgid, "SIGKILL");
    };
    try {
      recordLiveProc(ctx.store, proc, { pgid, turnId: ctx.runId, toolCallId: ctx.toolCallId, command });
    } catch {
      killNow();
      return errJson("failed to register shell process");
    }

    let interrupted = () => {};
    const stopped = new Promise<"interrupted">((resolveStop) => {
      interrupted = () => resolveStop("interrupted");
    });
    const abort = () => {
      if (pgid === null) killProcessTree(proc.pid);
      else void stopGroup(pgid);
      interrupted();
    };
    if (ctx.signal.aborted) {
      abort();
      return errJson("interrupted");
    }
    ctx.signal.addEventListener("abort", abort, { once: true });

    let cancelTimeout = () => {};
    const expired = new Promise<"timeout">((resolveTimeout) => {
      const kill = () => {
        killNow();
        resolveTimeout("timeout");
      };
      if (ctx.wake) cancelTimeout = ctx.wake.awakeTimeout(timeoutMs, kill);
      else {
        const timer = setTimeout(kill, timeoutMs);
        cancelTimeout = () => clearTimeout(timer);
      }
    });

    const drain = async (pipe: ReadableStream<Uint8Array>): Promise<string> => {
      const decoder = new TextDecoder();
      let text = "";
      for await (const chunk of pipe) {
        text += decoder.decode(chunk, { stream: true });
        if (streaming) ctx.stream?.push(streamId, chunk);
      }
      return text + decoder.decode();
    };

    const settled = await Promise.race([
      Promise.all([drain(proc.stdout), drain(proc.stderr), proc.exited]),
      expired,
      stopped,
    ]);
    cancelTimeout();
    ctx.signal.removeEventListener("abort", abort);
    if (settled === "interrupted" || ctx.signal.aborted) return errJson("interrupted");
    if (settled === "timeout") return errJson(`command timed out after ${Math.round(timeoutMs / 1000)}s and was killed`);
    const [stdout, stderr, exitCode] = settled;
    return okJson({ exit_code: exitCode, stdout, stderr });
  } finally {
    if (streaming) ctx.stream!.close(streamId);
  }
}

async function execAskUser(args: Record<string, unknown>, questions: QuestionDesk): Promise<EndpointToolOutcome> {
  const rawList = Array.isArray(args.questions) ? args.questions : [];
  const parsed: AgentQuestion[] = rawList
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => ({
      question: typeof item.question === "string" ? item.question : "",
      header: typeof item.header === "string" ? item.header : null,
      multiSelect: item.multiSelect === true,
      options: Array.isArray(item.options)
        ? item.options
            .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object" && typeof (o as { label?: unknown }).label === "string"))
            .map((o) => ({ label: String(o.label), description: typeof o.description === "string" ? o.description : null }))
        : [],
    }))
    .filter((q) => q.question.trim().length > 0 || (q.header?.trim().length ?? 0) > 0);
  if (parsed.length === 0) return errJson("at least one question is required");
  const answers = await questions.ask(parsed);
  if (!answers) return errJson("interrupted before the user answered");
  const formatted = parsed.map((q, i) => ({
    question: q.question,
    answer: answerText(answers[i]!),
  }));
  return okJson({ answers: formatted });
}
