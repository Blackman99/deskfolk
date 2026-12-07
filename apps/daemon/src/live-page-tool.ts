/**
 * Shared execution core for `show_page` (ADR 0120), used by both Bot collaboration tools and
 * project-session MCP runners. Validates the `*.page.json` file and any referenced external
 * `.json` / `.jsonl` dataset files before upserting a `live_pages` record.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import {
  LIVE_PAGE_LIMITS,
  isLivePageFilename,
  isLivePageHtmlFilename,
  parseLivePageDatasetText,
  parseLivePageText,
  resolveLivePageRelativePath,
  type LivePageProblem,
  type LivePageRow,
  type LivePageRecord,
  type LivePageStats,
} from "@real-bot/protocol";
import { checkLivePage, exampleForProblem } from "@real-bot/protocol/live-page-checks";
import type { Store } from "./store";

export const SHOW_PAGE_TOOL = "show_page" as const;
export const DESCRIBE_PAGE_TOOL = "describe_page" as const;

/** Most warnings one `show_page` result carries; the rest are counted, not listed. */
const MAX_WARNINGS = 30;
/** Most distinct node types `examples` shows after a failed validation. */
const MAX_EXAMPLES = 3;

/** The correct shape of a block a problem points at, from the node catalog. */
export type ShowPageExample = { type: string; example: Record<string, unknown> };

export type ShowPageOutcome =
  | {
      ok: true;
      record: LivePageRecord;
      stats: LivePageStats;
      warnings: LivePageProblem[];
    }
  | {
      ok: false;
      code: string;
      message: string;
      problems?: LivePageProblem[];
      /** For `invalid_live_page`: the catalog example of up to three block types the problems point at. */
      examples?: ShowPageExample[];
    };

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function resolveUnderRoot(opts: {
  rootDir: string;
  workDir?: string | null;
  rawPath: string;
  storeRelative: boolean;
}): { absPath: string; storedPath: string } | null {
  const trimmed = opts.rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(opts.rootDir);
  } catch {
    canonicalRoot = resolve(opts.rootDir);
  }

  const candidates: string[] = [];
  if (isAbsolute(trimmed)) {
    candidates.push(resolve(trimmed));
  } else {
    if (opts.workDir) candidates.push(resolve(opts.workDir, trimmed));
    candidates.push(resolve(canonicalRoot, trimmed));
  }

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch {
      continue;
    }
    if (!isInsideRoot(canonicalRoot, real)) return null;
    const rel = relative(canonicalRoot, real).replace(/\\/g, "/");
    return { absPath: real, storedPath: opts.storeRelative ? rel : real };
  }
  return null;
}

function examplesFor(text: string, problems: LivePageProblem[]): ShowPageExample[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const out: ShowPageExample[] = [];
  for (const problem of problems) {
    const found = exampleForProblem(raw, problem.at);
    if (!found || out.some((e) => e.type === found.type)) continue;
    out.push(found);
    if (out.length >= MAX_EXAMPLES) break;
  }
  return out;
}

export function executeShowPage(opts: {
  store: Store;
  sessionId: string;
  rootDir: string;
  workDir?: string | null;
  storeRelative: boolean;
  turnId?: string | null;
  runId?: string | null;
  rawPath: unknown;
  rawTitle?: unknown;
}): ShowPageOutcome {
  const rawPath = typeof opts.rawPath === "string" ? opts.rawPath.trim() : "";
  if (!rawPath) {
    return { ok: false, code: "invalid_args", message: "path is required and must point to a *.page.json file (or *.html when HTML live pages are enabled)" };
  }
  const isNative = isLivePageFilename(rawPath);
  const isHtml = !isNative && isLivePageHtmlFilename(rawPath);
  if (!isNative && !isHtml) {
    return {
      ok: false,
      code: "invalid_args",
      message: `Live page path "${rawPath}" must end with .page.json (preferred, for example reports/audit.page.json) or .html when HTML live pages are enabled.`,
    };
  }
  if (isHtml && opts.store.settingsCached().live_page_html_enabled !== true) {
    return {
      ok: false,
      code: "html_disabled",
      message:
        "HTML live pages are disabled in Settings › Behavior. Prefer a native *.page.json live page, or ask the user to enable HTML live pages on their Mac.",
    };
  }
  const titleOverride =
    typeof opts.rawTitle === "string" && opts.rawTitle.trim() ? opts.rawTitle.trim() : null;

  const resolved = resolveUnderRoot({
    rootDir: opts.rootDir,
    workDir: opts.workDir,
    rawPath,
    storeRelative: opts.storeRelative,
  });
  if (!resolved) {
    return {
      ok: false,
      code: "not_found",
      message: `Live page file "${rawPath}" was not found inside the allowed root directory.`,
    };
  }

  let st;
  try {
    st = statSync(resolved.absPath);
  } catch {
    return { ok: false, code: "not_found", message: `Cannot stat "${rawPath}".` };
  }
  if (!st.isFile()) {
    return { ok: false, code: "invalid_args", message: `"${rawPath}" is not a regular file.` };
  }

  if (isHtml) {
    if (st.size > LIVE_PAGE_LIMITS.maxHtmlBytes) {
      return {
        ok: false,
        code: "file_too_large",
        message: `HTML live page file is ${st.size} bytes, exceeding the limit of ${LIVE_PAGE_LIMITS.maxHtmlBytes} bytes.`,
      };
    }
    try {
      readFileSync(resolved.absPath, "utf8");
    } catch (err) {
      return { ok: false, code: "read_failed", message: `Failed to read "${rawPath}": ${err instanceof Error ? err.message : String(err)}` };
    }
    // Never read or trust the page's <title>; the app owns the filename/title chrome.
    const record = opts.store.upsertLivePage({
      sessionId: opts.sessionId,
      path: resolved.storedPath,
      title: titleOverride ?? basename(resolved.storedPath),
      turnId: opts.turnId ?? null,
      runId: opts.runId ?? null,
    });
    return {
      ok: true,
      record,
      stats: { datasets: 0, inlineRows: 0, externalFiles: [], nodes: 0, maxDepth: 0 },
      warnings: [],
    };
  }

  if (st.size > LIVE_PAGE_LIMITS.maxPageBytes) {
    return {
      ok: false,
      code: "file_too_large",
      message: `Live page file is ${st.size} bytes, exceeding the limit of ${LIVE_PAGE_LIMITS.maxPageBytes} bytes.`,
    };
  }

  let text: string;
  try {
    text = readFileSync(resolved.absPath, "utf8");
  } catch (err) {
    return { ok: false, code: "read_failed", message: `Failed to read "${rawPath}": ${err instanceof Error ? err.message : String(err)}` };
  }

  const parsed = parseLivePageText(text, { strictNodeTypes: true });
  if (!parsed.ok) {
    const examples = examplesFor(text, parsed.problems);
    return {
      ok: false,
      code: "invalid_live_page",
      message: `Live page validation failed with ${parsed.problems.length} problem(s). Fix the file and call show_page again; describe_page shows the format.`,
      problems: parsed.problems,
      ...(examples.length ? { examples } : {}),
    };
  }

  // Validate any referenced external dataset files right away so the Agent gets immediate feedback.
  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(opts.rootDir);
  } catch {
    canonicalRoot = resolve(opts.rootDir);
  }
  const externalProblems: LivePageProblem[] = [];
  const rowsByDataset: Record<string, LivePageRow[] | null> = {};
  for (const [name, def] of Object.entries(parsed.page.data ?? {})) {
    if (!("file" in def)) {
      rowsByDataset[name] = def.rows;
      continue;
    }
    rowsByDataset[name] = null;
    const target = resolveLivePageRelativePath(resolved.absPath, def.file);
    if (!target || !existsSync(target)) {
      externalProblems.push({
        at: `/data/${name}/file`,
        code: "data_file_not_found",
        message: `External dataset file "${def.file}" does not exist beside the live page.`,
      });
      continue;
    }
    let realData: string;
    try {
      realData = realpathSync(target);
    } catch {
      externalProblems.push({
        at: `/data/${name}/file`,
        code: "data_file_not_found",
        message: `External dataset file "${def.file}" cannot be resolved.`,
      });
      continue;
    }
    if (!isInsideRoot(canonicalRoot, realData)) {
      externalProblems.push({
        at: `/data/${name}/file`,
        code: "invalid_path",
        message: `External dataset file "${def.file}" escapes the allowed root directory.`,
      });
      continue;
    }
    const dsStat = statSync(realData);
    if (!dsStat.isFile()) {
      externalProblems.push({
        at: `/data/${name}/file`,
        code: "invalid_path",
        message: `External dataset "${def.file}" is not a regular file.`,
      });
      continue;
    }
    if (dsStat.size > LIVE_PAGE_LIMITS.maxDataBytes) {
      externalProblems.push({
        at: `/data/${name}/file`,
        code: "file_too_large",
        message: `External dataset "${def.file}" is ${dsStat.size} bytes, exceeding the ${LIVE_PAGE_LIMITS.maxDataBytes} byte limit.`,
      });
      continue;
    }
    const dsText = readFileSync(realData, "utf8");
    const dsParsed = parseLivePageDatasetText(dsText, def.file, { keyField: def.key });
    if (dsParsed.ok) rowsByDataset[name] = dsParsed.rows;
    else {
      for (const prob of dsParsed.problems.slice(0, 5)) {
        externalProblems.push({
          at: `/data/${name}${prob.at}`,
          code: prob.code,
          message: `${def.file}: ${prob.message}`,
        });
      }
    }
  }

  if (externalProblems.length > 0) {
    return {
      ok: false,
      code: "invalid_dataset",
      message: `External dataset validation failed with ${externalProblems.length} problem(s).`,
      problems: externalProblems,
    };
  }

  const record = opts.store.upsertLivePage({
    sessionId: opts.sessionId,
    path: resolved.storedPath,
    title: titleOverride ?? parsed.page.title,
    turnId: opts.turnId ?? null,
    runId: opts.runId ?? null,
  });

  let warnings = [...parsed.warnings, ...checkLivePage(parsed.page, rowsByDataset)];
  if (warnings.length > MAX_WARNINGS) {
    const extra = warnings.length - MAX_WARNINGS;
    warnings = [
      ...warnings.slice(0, MAX_WARNINGS),
      { at: "", code: "more_warnings", message: `${extra} more warning(s) not shown; fix these first.` },
    ];
  }
  return {
    ok: true,
    record,
    stats: parsed.stats,
    warnings,
  };
}

export const SHOW_PAGE_MCP_DESCRIPTION =
  "Present a validated Deskfolk live page as an independent workbench tab in this session. Read describe_page first for the format, design rules and examples. Always prefer a native declarative *.page.json live page first (top-level deskfolk_page: 1, title, optional head fields subtitle, icon, status, meta, updated_at, refresh and actions, data with inline rows or sibling .json/.jsonl file refs, and a layout of containers stack/row/grid/section/tabs/accordion/split holding blocks text/callout/metric/metrics/kv/progress/steps/divider/chart/image/gallery/media/code/diff/table/list/board/calendar/tree/fields/form/actions) — it works natively on desktop and mobile. Only when the user truly needs custom interactive scripts/canvas (and has enabled HTML live pages in Settings › Behavior) may you pass a single self-contained offline *.html file (<= 1 MiB, no external network/CDN calls, never auto-opens, desktop macOS only). Calling show_page again for the same path updates the existing live page in place and returns immediately; the result lists warnings (unknown fields, design hints) worth fixing.";

export const DESCRIBE_PAGE_MCP_DESCRIPTION =
  "Read how to write a Deskfolk live page (*.page.json) before calling show_page: the format, the design rules, every block type with its fields and an example, data and actions. topic is optional: overview, nodes, examples, design, data, actions, or a block type name such as chart or table. Read-only.";

export const SHOW_PAGE_MCP_SPEC = {
  name: SHOW_PAGE_TOOL,
  description: SHOW_PAGE_MCP_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Path to the *.page.json file (preferred) or self-contained *.html file when HTML live pages are enabled, relative to the project directory or absolute within it.",
      },
      title: {
        type: "string",
        description: "Optional display title override for the reply chip (and native tab); defaults to the file's title (or filename for .html).",
      },
    },
    required: ["path"],
  },
  readOnly: true,
};

export const DESCRIBE_PAGE_MCP_SPEC = {
  name: DESCRIBE_PAGE_TOOL,
  description: DESCRIBE_PAGE_MCP_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      topic: {
        type: "string",
        description: "Optional: overview, nodes, examples, design, data, actions, or a block type name (for example chart). Leave out for the whole guide.",
      },
    },
  },
  readOnly: true,
};
