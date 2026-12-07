/**
 * Live pages (ADR 0120): declarative, NSH-native dynamic tabs authored by an Agent or Bot.
 *
 * Pure TypeScript with zero Node.js APIs so both the daemon and the NSH app (desktop QuickJS and
 * mobile web bundle) share the exact same schema, limits, dataset parsing, and validation.
 */

export const LIVE_PAGE_VERSION = 1 as const;
export const LIVE_PAGE_SUFFIX = ".page.json" as const;
export const LIVE_PAGE_HTML_SUFFIX = ".html" as const;

export const LIVE_PAGE_LIMITS = {
  maxPageBytes: 256 * 1024,
  maxHtmlBytes: 1024 * 1024,
  maxDataBytes: 4 * 1024 * 1024,
  maxDatasets: 8,
  maxRowsPerDataset: 5000,
  maxColumns: 16,
  maxNodes: 200,
  maxDepth: 6,
  maxTabs: 12,
  maxActions: 12,
} as const;

export const LIVE_PAGE_TONES = ["neutral", "info", "ok", "warn", "danger", "accent"] as const;
export type LivePageTone = (typeof LIVE_PAGE_TONES)[number];
const TONE_SET: ReadonlySet<string> = new Set(LIVE_PAGE_TONES);

export const LIVE_PAGE_CELL_KINDS = [
  "text",
  "number",
  "date",
  "datetime",
  "duration",
  "badge",
  "path",
  "url",
  "code",
] as const;
export type LivePageCellKind = (typeof LIVE_PAGE_CELL_KINDS)[number];
const CELL_KIND_SET: ReadonlySet<string> = new Set(LIVE_PAGE_CELL_KINDS);

export type LivePageScalar = string | number | boolean | null;
export type LivePageRow = Record<string, LivePageScalar>;

export type LivePageInlineDataset = { rows: LivePageRow[]; key?: string };
export type LivePageExternalDataset = { file: string; key?: string };
export type LivePageDataset = LivePageInlineDataset | LivePageExternalDataset;

export type LivePageAction =
  | { do: "open_file"; path?: string; field?: string; label?: string }
  | { do: "open_url"; url?: string; field?: string; label?: string }
  | { do: "copy"; text?: string; field?: string; label?: string }
  | { do: "quote_to_composer"; template: string; label?: string };

export type LivePageFilterSpec = {
  field: string;
  label: string;
  multi?: boolean;
};

export type LivePageSortSpec = {
  field: string;
  dir: "asc" | "desc";
};

export type LivePageSelectMode = "none" | "one" | "many";

export type LivePageLinkedBase = {
  id: string;
  data: string;
  search?: string[];
  filters?: LivePageFilterSpec[];
  sort?: LivePageSortSpec;
  group_by?: string;
  select?: LivePageSelectMode;
  actions?: LivePageAction[];
};

export type LivePageTableColumn = {
  field: string;
  title: string;
  as?: LivePageCellKind;
  tones?: Record<string, LivePageTone>;
  sortable?: boolean;
};

export type LivePageTableNode = LivePageLinkedBase & {
  type: "table";
  columns: LivePageTableColumn[];
};

export type LivePageListBadge = {
  field: string;
  tones?: Record<string, LivePageTone>;
};

export type LivePageListNode = LivePageLinkedBase & {
  type: "list";
  title: string;
  subtitle?: string;
  badges?: LivePageListBadge[];
};

export type LivePageFieldsItem = {
  label: string;
  field: string;
  as?: LivePageCellKind;
};

export type LivePageContainerNode =
  | { type: "stack"; children: LivePageNode[] }
  | { type: "row"; children: LivePageNode[] }
  | { type: "grid"; columns: 2 | 3 | 4; children: LivePageNode[] }
  | { type: "section"; title: string; collapsed?: boolean; children: LivePageNode[] }
  | { type: "tabs"; tabs: { title: string; child: LivePageNode }[] }
  | { type: "split"; list: LivePageTableNode | LivePageListNode; detail: LivePageNode };

export type LivePageLeafNode =
  | { type: "text"; markdown: string }
  | { type: "metric"; label: string; value: string | number; tone?: LivePageTone; hint?: string }
  | LivePageTableNode
  | LivePageListNode
  | { type: "fields"; items: LivePageFieldsItem[] }
  | { type: "actions"; actions: LivePageAction[] }
  | { type: "unknown"; rawType: string };

export type LivePageNode = LivePageContainerNode | LivePageLeafNode;

export type LivePageFile = {
  deskfolk_page: typeof LIVE_PAGE_VERSION;
  title: string;
  note?: string;
  data?: Record<string, LivePageDataset>;
  layout: LivePageNode;
};

export type LivePageProblem = {
  at: string;
  code: string;
  message: string;
};

export type LivePageStats = {
  datasets: number;
  inlineRows: number;
  externalFiles: string[];
  nodes: number;
  maxDepth: number;
};

export type LivePageValidationResult =
  | {
      ok: true;
      page: LivePageFile;
      problems: [];
      warnings: LivePageProblem[];
      stats: LivePageStats;
    }
  | {
      ok: false;
      unsupportedVersion?: number;
      problems: LivePageProblem[];
      warnings: LivePageProblem[];
      stats: LivePageStats;
    };

export type LivePageDatasetParseResult =
  | { ok: true; rows: LivePageRow[]; keyField: string; warnings: LivePageProblem[] }
  | { ok: false; problems: LivePageProblem[] };

/**
 * Where a presented live page stands on the desktop's lists (ADR 0120, addendum 1). Being in a tab
 * is the window's business, not a state:
 * - `open`: the agent's page in play — in a tab, or listed under 可接回 when no tab shows it;
 * - `closed`: ended with 结束 — out of 可接回, listed under 已关闭 to open again;
 * - `removed`: off both lists; its chip under the reply (or a new `show_page`) opens it again.
 */
export const LIVE_PAGE_STATES = ["open", "closed", "removed"] as const;
export type LivePageState = (typeof LIVE_PAGE_STATES)[number];

/** `POST /v1/live-pages/state`: put these pages in one state (ADR 0120, addendum 1). */
export type LivePageStateRequest = { ids: string[]; state: LivePageState };
export type LivePageStateResponse = { items: LivePageRecord[] };

/** One persisted record of a live page presented in a session (`live_pages` table, ADR 0120). */
export type LivePageRecord = {
  id: string;
  session_id: string;
  path: string;
  title: string;
  turn_id: string | null;
  run_id: string | null;
  shown_at: string;
  updated_at: string;
  /** Absent from a runtime older than the lists (ADR 0120, addendum 1): read it as `open`. */
  state?: LivePageState;
  /** When `state` last changed; null while it never has. */
  state_at?: string | null;
};

/** A record's state, an older runtime's (which has none) read as `open`. */
export function livePageStateOf(record: Pick<LivePageRecord, "state">): LivePageState {
  return record.state === "closed" || record.state === "removed" ? record.state : "open";
}

export function isLivePageFilename(filename: string): boolean {
  const clean = filename.trim().replace(/[\\/]+$/, "");
  const base = clean.split(/[\\/]/).pop() ?? clean;
  return base.toLowerCase().endsWith(LIVE_PAGE_SUFFIX) && base.length > LIVE_PAGE_SUFFIX.length;
}

/**
 * Isolated HTML live-page escape hatch filename check (ADR 0120). Strictly `.html` (not `.htm`)
 * so the daemon and client agree on a single shared predicate.
 */
export function isLivePageHtmlFilename(filename: string): boolean {
  const clean = filename.trim().replace(/[\\/]+$/, "");
  const base = clean.split(/[\\/]/).pop() ?? clean;
  return base.toLowerCase().endsWith(LIVE_PAGE_HTML_SUFFIX) && base.length > LIVE_PAGE_HTML_SUFFIX.length;
}

export function isSupportedLivePageFilename(filename: string, opts: { allowHtml?: boolean } = {}): boolean {
  if (isLivePageFilename(filename)) return true;
  return opts.allowHtml === true && isLivePageHtmlFilename(filename);
}

export function isSafeLivePageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return false;
  return /^https?:\/\/[^/\s?#]+(?:[/?#].*)?$/i.test(trimmed);
}

/**
 * Resolve a relative path referenced inside a live page (`data.*.file` or `open_file`) against
 * the directory containing the live page file. Rejects absolute paths, URLs, null bytes, and any
 * traversal that escapes the page's directory.
 */
export function resolveLivePageRelativePath(pagePath: string, relPath: string): string | null {
  const raw = relPath.trim();
  if (!raw || raw.includes("\0")) return null;
  if (/^[a-zA-Z]:/.test(raw) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return null;
  if (raw.startsWith("/") || raw.startsWith("\\")) return null;

  const relParts = raw.replace(/\\/g, "/").split("/");
  const cleanRel: string[] = [];
  for (const part of relParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (cleanRel.length === 0) return null;
      cleanRel.pop();
      continue;
    }
    cleanRel.push(part);
  }
  if (cleanRel.length === 0) return null;

  const normalizedPage = pagePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const lastSlash = normalizedPage.lastIndexOf("/");
  if (lastSlash < 0) return cleanRel.join("/");
  const dir = normalizedPage.slice(0, lastSlash);
  if (!dir) return `/${cleanRel.join("/")}`;
  return `${dir}/${cleanRel.join("/")}`;
}

export function interpolateLivePageTemplate(template: string, row: LivePageRow | null | undefined): string {
  if (!row) return template;
  return template.replace(/\{([^{}]+)\}/g, (match, field: string) => {
    const key = field.trim();
    if (!Object.prototype.hasOwnProperty.call(row, key)) return match;
    const val = row[key];
    return val === null || val === undefined ? "" : String(val);
  });
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pointer(base: string, seg: string | number): string {
  const escaped = String(seg).replace(/~/g, "~0").replace(/\//g, "~1");
  return base ? `${base}/${escaped}` : `/${escaped}`;
}

function warnUnknownFields(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  at: string,
  warnings: LivePageProblem[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      warnings.push({ at: pointer(at, key), code: "unknown_field", message: `Unknown field "${key}" ignored.` });
    }
  }
}

function isScalar(value: unknown): value is LivePageScalar {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  return false;
}

function validateRowsArray(
  rawRows: unknown,
  keyField: string,
  at: string,
  maxRows: number,
  problems: LivePageProblem[],
): LivePageRow[] | null {
  if (!Array.isArray(rawRows)) {
    problems.push({ at, code: "expected_array", message: "Dataset rows must be an array." });
    return null;
  }
  if (rawRows.length > maxRows) {
    problems.push({
      at,
      code: "too_many_rows",
      message: `Dataset has ${rawRows.length} rows, exceeding the limit of ${maxRows}.`,
    });
    return null;
  }
  const seenKeys = new Set<string>();
  const rows: LivePageRow[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const rowAt = pointer(at, i);
    const raw = rawRows[i];
    if (!isPlainRecord(raw)) {
      problems.push({ at: rowAt, code: "expected_object", message: "Each dataset row must be an object." });
      continue;
    }
    const row: LivePageRow = {};
    let rowValid = true;
    for (const [k, v] of Object.entries(raw)) {
      if (!isScalar(v)) {
        problems.push({
          at: pointer(rowAt, k),
          code: "invalid_cell_value",
          message: `Cell "${k}" must be a string, finite number, boolean, or null.`,
        });
        rowValid = false;
      } else {
        row[k] = v;
      }
    }
    const keyVal = row[keyField];
    if (keyVal === undefined || keyVal === null || (typeof keyVal !== "string" && typeof keyVal !== "number") || String(keyVal).trim() === "") {
      problems.push({
        at: pointer(rowAt, keyField),
        code: "missing_row_key",
        message: `Row is missing a non-empty string or number key field "${keyField}".`,
      });
      rowValid = false;
    } else {
      const keyStr = String(keyVal);
      if (seenKeys.has(keyStr)) {
        problems.push({
          at: pointer(rowAt, keyField),
          code: "duplicate_row_key",
          message: `Duplicate row key "${keyStr}" in field "${keyField}".`,
        });
        rowValid = false;
      } else {
        seenKeys.add(keyStr);
      }
    }
    if (rowValid) rows.push(row);
  }
  return rows;
}

export function parseLivePageDatasetText(
  text: string,
  filename: string,
  opts: { keyField?: string; maxBytes?: number; maxRows?: number } = {},
): LivePageDatasetParseResult {
  const keyField = opts.keyField?.trim() || "id";
  const maxBytes = opts.maxBytes ?? LIVE_PAGE_LIMITS.maxDataBytes;
  const maxRows = opts.maxRows ?? LIVE_PAGE_LIMITS.maxRowsPerDataset;
  const problems: LivePageProblem[] = [];

  const byteLen = utf8ByteLength(text);
  if (byteLen > maxBytes) {
    return {
      ok: false,
      problems: [{ at: "", code: "file_too_large", message: `Data file is ${byteLen} bytes, exceeding the limit of ${maxBytes} bytes.` }],
    };
  }

  const lower = filename.trim().toLowerCase();
  if (lower.endsWith(".jsonl")) {
    const parsedRows: unknown[] = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (!line) continue;
      try {
        parsedRows.push(JSON.parse(line));
      } catch (err) {
        problems.push({
          at: pointer("", parsedRows.length),
          code: "invalid_json",
          message: `Line ${i + 1} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
        });
        return { ok: false, problems };
      }
      if (parsedRows.length > maxRows) {
        problems.push({
          at: "",
          code: "too_many_rows",
          message: `Dataset exceeds the limit of ${maxRows} rows.`,
        });
        return { ok: false, problems };
      }
    }
    const rows = validateRowsArray(parsedRows, keyField, "", maxRows, problems);
    if (!rows || problems.length > 0) return { ok: false, problems };
    return { ok: true, rows, keyField, warnings: [] };
  }

  if (lower.endsWith(".json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return {
        ok: false,
        problems: [{ at: "", code: "invalid_json", message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` }],
      };
    }
    const rows = validateRowsArray(parsed, keyField, "", maxRows, problems);
    if (!rows || problems.length > 0) return { ok: false, problems };
    return { ok: true, rows, keyField, warnings: [] };
  }

  return {
    ok: false,
    problems: [{ at: "", code: "unsupported_data_extension", message: `External dataset "${filename}" must end with .json or .jsonl.` }],
  };
}

function validateToneMap(
  raw: unknown,
  at: string,
  problems: LivePageProblem[],
): Record<string, LivePageTone> | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainRecord(raw)) {
    problems.push({ at, code: "expected_object", message: "tones must be an object mapping values to tones." });
    return undefined;
  }
  const out: Record<string, LivePageTone> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string" || !TONE_SET.has(v)) {
      problems.push({
        at: pointer(at, k),
        code: "invalid_tone",
        message: `Invalid tone "${String(v)}". Expected one of: ${LIVE_PAGE_TONES.join(", ")}.`,
      });
    } else {
      out[k] = v as LivePageTone;
    }
  }
  return out;
}

const ACTION_FIELDS: Record<LivePageAction["do"], ReadonlySet<string>> = {
  open_file: new Set(["do", "path", "field", "label"]),
  open_url: new Set(["do", "url", "field", "label"]),
  copy: new Set(["do", "text", "field", "label"]),
  quote_to_composer: new Set(["do", "template", "label"]),
};

function validateActions(
  raw: unknown,
  at: string,
  problems: LivePageProblem[],
  warnings: LivePageProblem[],
): LivePageAction[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    problems.push({ at, code: "expected_array", message: "actions must be an array." });
    return undefined;
  }
  if (raw.length > LIVE_PAGE_LIMITS.maxActions) {
    problems.push({ at, code: "too_many_actions", message: `At most ${LIVE_PAGE_LIMITS.maxActions} actions are allowed.` });
    return undefined;
  }
  const out: LivePageAction[] = [];
  for (let i = 0; i < raw.length; i++) {
    const itemAt = pointer(at, i);
    const item = raw[i];
    if (!isPlainRecord(item) || typeof item.do !== "string") {
      problems.push({ at: itemAt, code: "invalid_action", message: 'Action must be an object with a "do" field.' });
      continue;
    }
    const label = item.label === undefined ? undefined : typeof item.label === "string" ? item.label : null;
    if (label === null) {
      problems.push({ at: pointer(itemAt, "label"), code: "expected_string", message: "Action label must be a string." });
      continue;
    }
    switch (item.do) {
      case "open_file": {
        warnUnknownFields(item, ACTION_FIELDS.open_file, itemAt, warnings);
        const path = typeof item.path === "string" ? item.path : undefined;
        const field = typeof item.field === "string" ? item.field : undefined;
        if (!path && !field) {
          problems.push({ at: itemAt, code: "missing_action_target", message: 'open_file requires "path" or "field".' });
          continue;
        }
        if (path !== undefined && resolveLivePageRelativePath("page.page.json", path) === null) {
          problems.push({ at: pointer(itemAt, "path"), code: "invalid_path", message: `open_file path "${path}" must be a safe relative path.` });
          continue;
        }
        out.push({ do: "open_file", ...(path ? { path } : {}), ...(field ? { field } : {}), ...(label ? { label } : {}) });
        break;
      }
      case "open_url": {
        warnUnknownFields(item, ACTION_FIELDS.open_url, itemAt, warnings);
        const url = typeof item.url === "string" ? item.url : undefined;
        const field = typeof item.field === "string" ? item.field : undefined;
        if (!url && !field) {
          problems.push({ at: itemAt, code: "missing_action_target", message: 'open_url requires "url" or "field".' });
          continue;
        }
        if (url !== undefined && !isSafeLivePageUrl(url)) {
          problems.push({ at: pointer(itemAt, "url"), code: "invalid_url", message: `open_url "${url}" must use http:// or https://.` });
          continue;
        }
        out.push({ do: "open_url", ...(url ? { url } : {}), ...(field ? { field } : {}), ...(label ? { label } : {}) });
        break;
      }
      case "copy": {
        warnUnknownFields(item, ACTION_FIELDS.copy, itemAt, warnings);
        const text = typeof item.text === "string" ? item.text : undefined;
        const field = typeof item.field === "string" ? item.field : undefined;
        if (text === undefined && !field) {
          problems.push({ at: itemAt, code: "missing_action_target", message: 'copy requires "text" or "field".' });
          continue;
        }
        out.push({ do: "copy", ...(text !== undefined ? { text } : {}), ...(field ? { field } : {}), ...(label ? { label } : {}) });
        break;
      }
      case "quote_to_composer": {
        warnUnknownFields(item, ACTION_FIELDS.quote_to_composer, itemAt, warnings);
        if (typeof item.template !== "string" || !item.template.trim()) {
          problems.push({ at: pointer(itemAt, "template"), code: "expected_string", message: "quote_to_composer requires a non-empty template string." });
          continue;
        }
        out.push({ do: "quote_to_composer", template: item.template, ...(label ? { label } : {}) });
        break;
      }
      default:
        problems.push({
          at: pointer(itemAt, "do"),
          code: "unknown_action",
          message: `Unknown action "${item.do}". Allowed: open_file, open_url, copy, quote_to_composer.`,
        });
    }
  }
  return out;
}

const TOP_FIELDS = new Set(["deskfolk_page", "title", "note", "data", "layout"]);
const DATASET_INLINE_FIELDS = new Set(["rows", "key"]);
const DATASET_FILE_FIELDS = new Set(["file", "key"]);
const STACK_ROW_FIELDS = new Set(["type", "children"]);
const GRID_FIELDS = new Set(["type", "columns", "children"]);
const SECTION_FIELDS = new Set(["type", "title", "collapsed", "children"]);
const TABS_FIELDS = new Set(["type", "tabs"]);
const TAB_ITEM_FIELDS = new Set(["title", "child"]);
const SPLIT_FIELDS = new Set(["type", "list", "detail"]);
const TEXT_FIELDS = new Set(["type", "markdown"]);
const METRIC_FIELDS = new Set(["type", "label", "value", "tone", "hint"]);
const FIELDS_NODE_FIELDS = new Set(["type", "items"]);
const FIELDS_ITEM_FIELDS = new Set(["label", "field", "as"]);
const ACTIONS_NODE_FIELDS = new Set(["type", "actions"]);
const TABLE_FIELDS = new Set(["type", "id", "data", "search", "filters", "sort", "group_by", "select", "actions", "columns"]);
const TABLE_COL_FIELDS = new Set(["field", "title", "as", "tones", "sortable"]);
const LIST_FIELDS = new Set(["type", "id", "data", "search", "filters", "sort", "group_by", "select", "actions", "title", "subtitle", "badges"]);
const LIST_BADGE_FIELDS = new Set(["field", "tones"]);
const FILTER_FIELDS = new Set(["field", "label", "multi"]);
const SORT_FIELDS = new Set(["field", "dir"]);

export type LivePageValidateOptions = {
  maxBytes?: number;
  strictNodeTypes?: boolean;
};

export function validateLivePageObject(
  raw: unknown,
  opts: { strictNodeTypes?: boolean } = {},
): LivePageValidationResult {
  const problems: LivePageProblem[] = [];
  const warnings: LivePageProblem[] = [];
  const stats: LivePageStats = { datasets: 0, inlineRows: 0, externalFiles: [], nodes: 0, maxDepth: 0 };

  if (!isPlainRecord(raw)) {
    problems.push({ at: "", code: "expected_object", message: "Live page document must be a JSON object." });
    return { ok: false, problems, warnings, stats };
  }

  const version = raw.deskfolk_page;
  if (typeof version !== "number" || !Number.isInteger(version)) {
    problems.push({ at: "/deskfolk_page", code: "missing_version", message: 'Document must declare "deskfolk_page": 1.' });
    return { ok: false, problems, warnings, stats };
  }
  if (version !== LIVE_PAGE_VERSION) {
    problems.push({
      at: "/deskfolk_page",
      code: "unsupported_version",
      message: `Unsupported deskfolk_page version ${version}; this build supports version ${LIVE_PAGE_VERSION}.`,
    });
    return { ok: false, unsupportedVersion: version, problems, warnings, stats };
  }

  warnUnknownFields(raw, TOP_FIELDS, "", warnings);

  if (typeof raw.title !== "string" || !raw.title.trim()) {
    problems.push({ at: "/title", code: "expected_string", message: "title must be a non-empty string." });
  }
  if (raw.note !== undefined && typeof raw.note !== "string") {
    problems.push({ at: "/note", code: "expected_string", message: "note must be a string." });
  }

  const datasets: Record<string, LivePageDataset> = {};
  const datasetNames = new Set<string>();
  if (raw.data !== undefined) {
    if (!isPlainRecord(raw.data)) {
      problems.push({ at: "/data", code: "expected_object", message: "data must be an object mapping dataset names to definitions." });
    } else {
      const entries = Object.entries(raw.data);
      stats.datasets = entries.length;
      if (entries.length > LIVE_PAGE_LIMITS.maxDatasets) {
        problems.push({
          at: "/data",
          code: "too_many_datasets",
          message: `Document defines ${entries.length} datasets, exceeding the limit of ${LIVE_PAGE_LIMITS.maxDatasets}.`,
        });
      }
      for (const [name, def] of entries) {
        const dsAt = pointer("/data", name);
        if (!name.trim()) {
          problems.push({ at: dsAt, code: "invalid_dataset_name", message: "Dataset name cannot be empty." });
          continue;
        }
        if (!isPlainRecord(def)) {
          problems.push({ at: dsAt, code: "expected_object", message: "Dataset definition must be an object." });
          continue;
        }
        const keyField = def.key === undefined ? undefined : typeof def.key === "string" && def.key.trim() ? def.key.trim() : null;
        if (keyField === null) {
          problems.push({ at: pointer(dsAt, "key"), code: "expected_string", message: "Dataset key must be a non-empty string." });
          continue;
        }
        const hasRows = "rows" in def;
        const hasFile = "file" in def;
        if (hasRows === hasFile) {
          problems.push({ at: dsAt, code: "invalid_dataset", message: 'Dataset must specify exactly one of "rows" or "file".' });
          continue;
        }
        if (hasRows) {
          warnUnknownFields(def, DATASET_INLINE_FIELDS, dsAt, warnings);
          const rows = validateRowsArray(def.rows, keyField ?? "id", pointer(dsAt, "rows"), LIVE_PAGE_LIMITS.maxRowsPerDataset, problems);
          if (rows) {
            stats.inlineRows += rows.length;
            datasets[name] = { rows, ...(keyField ? { key: keyField } : {}) };
            datasetNames.add(name);
          }
        } else {
          warnUnknownFields(def, DATASET_FILE_FIELDS, dsAt, warnings);
          if (typeof def.file !== "string" || !def.file.trim()) {
            problems.push({ at: pointer(dsAt, "file"), code: "expected_string", message: "Dataset file must be a non-empty relative path." });
            continue;
          }
          const lowerFile = def.file.trim().toLowerCase();
          if (!lowerFile.endsWith(".json") && !lowerFile.endsWith(".jsonl")) {
            problems.push({
              at: pointer(dsAt, "file"),
              code: "unsupported_data_extension",
              message: `Dataset file "${def.file}" must end with .json or .jsonl.`,
            });
            continue;
          }
          if (resolveLivePageRelativePath("page.page.json", def.file) === null) {
            problems.push({
              at: pointer(dsAt, "file"),
              code: "invalid_path",
              message: `Dataset file "${def.file}" must be a relative path inside the page's directory.`,
            });
            continue;
          }
          stats.externalFiles.push(def.file.trim());
          datasets[name] = { file: def.file.trim(), ...(keyField ? { key: keyField } : {}) };
          datasetNames.add(name);
        }
      }
    }
  }

  const seenLinkedIds = new Set<string>();
  const strict = opts.strictNodeTypes ?? false;

  function validateLinkedBase(obj: Record<string, unknown>, at: string): LivePageLinkedBase | null {
    if (typeof obj.id !== "string" || !obj.id.trim()) {
      problems.push({ at: pointer(at, "id"), code: "expected_string", message: "Linked node requires a non-empty string id." });
      return null;
    }
    const id = obj.id.trim();
    if (seenLinkedIds.has(id)) {
      problems.push({ at: pointer(at, "id"), code: "duplicate_node_id", message: `Duplicate node id "${id}".` });
    } else {
      seenLinkedIds.add(id);
    }

    if (typeof obj.data !== "string" || !obj.data.trim()) {
      problems.push({ at: pointer(at, "data"), code: "expected_string", message: "Linked node requires a dataset name in data." });
      return null;
    }
    const data = obj.data.trim();
    if (!datasetNames.has(data)) {
      problems.push({ at: pointer(at, "data"), code: "unknown_dataset", message: `Dataset "${data}" is not declared in top-level data.` });
    }

    let search: string[] | undefined;
    if (obj.search !== undefined) {
      if (!Array.isArray(obj.search) || obj.search.some((s) => typeof s !== "string" || !s.trim())) {
        problems.push({ at: pointer(at, "search"), code: "invalid_search", message: "search must be an array of non-empty field names." });
      } else {
        search = obj.search as string[];
      }
    }

    let filters: LivePageFilterSpec[] | undefined;
    if (obj.filters !== undefined) {
      if (!Array.isArray(obj.filters)) {
        problems.push({ at: pointer(at, "filters"), code: "expected_array", message: "filters must be an array." });
      } else {
        filters = [];
        for (let i = 0; i < obj.filters.length; i++) {
          const fAt = pointer(pointer(at, "filters"), i);
          const f = obj.filters[i];
          if (!isPlainRecord(f) || typeof f.field !== "string" || !f.field.trim() || typeof f.label !== "string" || !f.label.trim()) {
            problems.push({ at: fAt, code: "invalid_filter", message: "Filter must have non-empty string field and label." });
            continue;
          }
          warnUnknownFields(f, FILTER_FIELDS, fAt, warnings);
          if (f.multi !== undefined && typeof f.multi !== "boolean") {
            problems.push({ at: pointer(fAt, "multi"), code: "expected_boolean", message: "Filter multi must be a boolean." });
            continue;
          }
          filters.push({ field: f.field, label: f.label, ...(f.multi !== undefined ? { multi: f.multi } : {}) });
        }
      }
    }

    let sort: LivePageSortSpec | undefined;
    if (obj.sort !== undefined) {
      const sAt = pointer(at, "sort");
      if (!isPlainRecord(obj.sort) || typeof obj.sort.field !== "string" || !obj.sort.field.trim() || (obj.sort.dir !== "asc" && obj.sort.dir !== "desc")) {
        problems.push({ at: sAt, code: "invalid_sort", message: 'sort must be { field: string, dir: "asc" | "desc" }.' });
      } else {
        warnUnknownFields(obj.sort, SORT_FIELDS, sAt, warnings);
        sort = { field: obj.sort.field, dir: obj.sort.dir };
      }
    }

    let group_by: string | undefined;
    if (obj.group_by !== undefined) {
      if (typeof obj.group_by !== "string" || !obj.group_by.trim()) {
        problems.push({ at: pointer(at, "group_by"), code: "expected_string", message: "group_by must be a non-empty field name." });
      } else {
        group_by = obj.group_by;
      }
    }

    let select: LivePageSelectMode | undefined;
    if (obj.select !== undefined) {
      if (obj.select !== "none" && obj.select !== "one" && obj.select !== "many") {
        problems.push({ at: pointer(at, "select"), code: "invalid_select", message: 'select must be "none", "one", or "many".' });
      } else {
        select = obj.select;
      }
    }

    const actions = validateActions(obj.actions, pointer(at, "actions"), problems, warnings);
    return {
      id,
      data,
      ...(search ? { search } : {}),
      ...(filters ? { filters } : {}),
      ...(sort ? { sort } : {}),
      ...(group_by ? { group_by } : {}),
      ...(select ? { select } : {}),
      ...(actions ? { actions } : {}),
    };
  }

  function validateTable(obj: Record<string, unknown>, at: string): LivePageTableNode | null {
    warnUnknownFields(obj, TABLE_FIELDS, at, warnings);
    const base = validateLinkedBase(obj, at);
    if (!Array.isArray(obj.columns) || obj.columns.length === 0) {
      problems.push({ at: pointer(at, "columns"), code: "expected_array", message: "table requires a non-empty columns array." });
      return null;
    }
    if (obj.columns.length > LIVE_PAGE_LIMITS.maxColumns) {
      problems.push({
        at: pointer(at, "columns"),
        code: "too_many_columns",
        message: `table has ${obj.columns.length} columns, exceeding the limit of ${LIVE_PAGE_LIMITS.maxColumns}.`,
      });
      return null;
    }
    const columns: LivePageTableColumn[] = [];
    for (let i = 0; i < obj.columns.length; i++) {
      const cAt = pointer(pointer(at, "columns"), i);
      const col = obj.columns[i];
      if (!isPlainRecord(col) || typeof col.field !== "string" || !col.field.trim() || typeof col.title !== "string" || !col.title.trim()) {
        problems.push({ at: cAt, code: "invalid_column", message: "Column requires non-empty string field and title." });
        continue;
      }
      warnUnknownFields(col, TABLE_COL_FIELDS, cAt, warnings);
      let as: LivePageCellKind | undefined;
      if (col.as !== undefined) {
        if (typeof col.as !== "string" || !CELL_KIND_SET.has(col.as)) {
          problems.push({ at: pointer(cAt, "as"), code: "invalid_cell_kind", message: `Unknown cell kind "${String(col.as)}".` });
        } else {
          as = col.as as LivePageCellKind;
        }
      }
      const tones = validateToneMap(col.tones, pointer(cAt, "tones"), problems);
      let sortable: boolean | undefined;
      if (col.sortable !== undefined) {
        if (typeof col.sortable !== "boolean") {
          problems.push({ at: pointer(cAt, "sortable"), code: "expected_boolean", message: "sortable must be a boolean." });
        } else {
          sortable = col.sortable;
        }
      }
      columns.push({
        field: col.field,
        title: col.title,
        ...(as ? { as } : {}),
        ...(tones ? { tones } : {}),
        ...(sortable !== undefined ? { sortable } : {}),
      });
    }
    if (!base) return null;
    return { type: "table", ...base, columns };
  }

  function validateList(obj: Record<string, unknown>, at: string): LivePageListNode | null {
    warnUnknownFields(obj, LIST_FIELDS, at, warnings);
    const base = validateLinkedBase(obj, at);
    if (typeof obj.title !== "string" || !obj.title.trim()) {
      problems.push({ at: pointer(at, "title"), code: "expected_string", message: "list requires a non-empty title field name." });
      return null;
    }
    if (obj.subtitle !== undefined && (typeof obj.subtitle !== "string" || !obj.subtitle.trim())) {
      problems.push({ at: pointer(at, "subtitle"), code: "expected_string", message: "list subtitle must be a non-empty field name." });
    }
    let badges: LivePageListBadge[] | undefined;
    if (obj.badges !== undefined) {
      if (!Array.isArray(obj.badges)) {
        problems.push({ at: pointer(at, "badges"), code: "expected_array", message: "list badges must be an array." });
      } else {
        badges = [];
        for (let i = 0; i < obj.badges.length; i++) {
          const bAt = pointer(pointer(at, "badges"), i);
          const b = obj.badges[i];
          if (!isPlainRecord(b) || typeof b.field !== "string" || !b.field.trim()) {
            problems.push({ at: bAt, code: "invalid_badge", message: "list badge requires a non-empty field name." });
            continue;
          }
          warnUnknownFields(b, LIST_BADGE_FIELDS, bAt, warnings);
          const tones = validateToneMap(b.tones, pointer(bAt, "tones"), problems);
          badges.push({ field: b.field, ...(tones ? { tones } : {}) });
        }
      }
    }
    if (!base) return null;
    return {
      type: "list",
      ...base,
      title: obj.title,
      ...(typeof obj.subtitle === "string" ? { subtitle: obj.subtitle } : {}),
      ...(badges ? { badges } : {}),
    };
  }

  function validateNode(nodeRaw: unknown, at: string, depth: number, inDetail: boolean): LivePageNode | null {
    stats.nodes += 1;
    if (depth > stats.maxDepth) stats.maxDepth = depth;
    if (stats.nodes > LIVE_PAGE_LIMITS.maxNodes) {
      if (stats.nodes === LIVE_PAGE_LIMITS.maxNodes + 1) {
        problems.push({ at, code: "too_many_nodes", message: `Layout exceeds the limit of ${LIVE_PAGE_LIMITS.maxNodes} nodes.` });
      }
      return null;
    }
    if (depth > LIVE_PAGE_LIMITS.maxDepth) {
      problems.push({ at, code: "max_depth_exceeded", message: `Layout nesting depth exceeds the limit of ${LIVE_PAGE_LIMITS.maxDepth}.` });
      return null;
    }
    if (!isPlainRecord(nodeRaw) || typeof nodeRaw.type !== "string") {
      problems.push({ at, code: "invalid_node", message: 'Layout node must be an object with a string "type".' });
      return null;
    }

    const validateChildren = (rawChildren: unknown, childBase: string): LivePageNode[] => {
      if (!Array.isArray(rawChildren)) {
        problems.push({ at: childBase, code: "expected_array", message: "children must be an array." });
        return [];
      }
      const out: LivePageNode[] = [];
      for (let i = 0; i < rawChildren.length; i++) {
        const child = validateNode(rawChildren[i], pointer(childBase, i), depth + 1, inDetail);
        if (child) out.push(child);
      }
      return out;
    };

    switch (nodeRaw.type) {
      case "stack":
        warnUnknownFields(nodeRaw, STACK_ROW_FIELDS, at, warnings);
        return { type: "stack", children: validateChildren(nodeRaw.children, pointer(at, "children")) };
      case "row":
        warnUnknownFields(nodeRaw, STACK_ROW_FIELDS, at, warnings);
        return { type: "row", children: validateChildren(nodeRaw.children, pointer(at, "children")) };
      case "grid": {
        warnUnknownFields(nodeRaw, GRID_FIELDS, at, warnings);
        const cols = nodeRaw.columns;
        if (cols !== 2 && cols !== 3 && cols !== 4) {
          problems.push({ at: pointer(at, "columns"), code: "invalid_grid_columns", message: "grid columns must be 2, 3, or 4." });
          return null;
        }
        return { type: "grid", columns: cols, children: validateChildren(nodeRaw.children, pointer(at, "children")) };
      }
      case "section": {
        warnUnknownFields(nodeRaw, SECTION_FIELDS, at, warnings);
        if (typeof nodeRaw.title !== "string" || !nodeRaw.title.trim()) {
          problems.push({ at: pointer(at, "title"), code: "expected_string", message: "section requires a non-empty title." });
          return null;
        }
        if (nodeRaw.collapsed !== undefined && typeof nodeRaw.collapsed !== "boolean") {
          problems.push({ at: pointer(at, "collapsed"), code: "expected_boolean", message: "section collapsed must be a boolean." });
        }
        return {
          type: "section",
          title: nodeRaw.title,
          ...(typeof nodeRaw.collapsed === "boolean" ? { collapsed: nodeRaw.collapsed } : {}),
          children: validateChildren(nodeRaw.children, pointer(at, "children")),
        };
      }
      case "tabs": {
        warnUnknownFields(nodeRaw, TABS_FIELDS, at, warnings);
        if (!Array.isArray(nodeRaw.tabs) || nodeRaw.tabs.length === 0) {
          problems.push({ at: pointer(at, "tabs"), code: "expected_array", message: "tabs requires a non-empty array." });
          return null;
        }
        if (nodeRaw.tabs.length > LIVE_PAGE_LIMITS.maxTabs) {
          problems.push({ at: pointer(at, "tabs"), code: "too_many_tabs", message: `tabs exceeds the limit of ${LIVE_PAGE_LIMITS.maxTabs}.` });
          return null;
        }
        const tabs: { title: string; child: LivePageNode }[] = [];
        for (let i = 0; i < nodeRaw.tabs.length; i++) {
          const tAt = pointer(pointer(at, "tabs"), i);
          const item = nodeRaw.tabs[i];
          if (!isPlainRecord(item) || typeof item.title !== "string" || !item.title.trim()) {
            problems.push({ at: tAt, code: "invalid_tab", message: "Each tab requires a non-empty title and a child node." });
            continue;
          }
          warnUnknownFields(item, TAB_ITEM_FIELDS, tAt, warnings);
          const child = validateNode(item.child, pointer(tAt, "child"), depth + 1, inDetail);
          if (child) tabs.push({ title: item.title, child });
        }
        return { type: "tabs", tabs };
      }
      case "split": {
        warnUnknownFields(nodeRaw, SPLIT_FIELDS, at, warnings);
        const listRaw = nodeRaw.list;
        const listAt = pointer(at, "list");
        let listNode: LivePageTableNode | LivePageListNode | null = null;
        if (!isPlainRecord(listRaw) || (listRaw.type !== "table" && listRaw.type !== "list")) {
          problems.push({ at: listAt, code: "invalid_split_list", message: 'split.list must be a "table" or "list" node.' });
        } else {
          stats.nodes += 1;
          if (depth + 1 > stats.maxDepth) stats.maxDepth = depth + 1;
          if (depth + 1 > LIVE_PAGE_LIMITS.maxDepth) {
            problems.push({ at: listAt, code: "max_depth_exceeded", message: `Layout nesting depth exceeds the limit of ${LIVE_PAGE_LIMITS.maxDepth}.` });
          } else {
            listNode = listRaw.type === "table" ? validateTable(listRaw, listAt) : validateList(listRaw, listAt);
          }
        }
        const detail = validateNode(nodeRaw.detail, pointer(at, "detail"), depth + 1, true);
        if (!listNode || !detail) return null;
        return { type: "split", list: listNode, detail };
      }
      case "text": {
        warnUnknownFields(nodeRaw, TEXT_FIELDS, at, warnings);
        if (typeof nodeRaw.markdown !== "string") {
          problems.push({ at: pointer(at, "markdown"), code: "expected_string", message: "text node requires a markdown string." });
          return null;
        }
        return { type: "text", markdown: nodeRaw.markdown };
      }
      case "metric": {
        warnUnknownFields(nodeRaw, METRIC_FIELDS, at, warnings);
        if (typeof nodeRaw.label !== "string" || !nodeRaw.label.trim()) {
          problems.push({ at: pointer(at, "label"), code: "expected_string", message: "metric requires a non-empty label." });
          return null;
        }
        if (typeof nodeRaw.value !== "string" && (typeof nodeRaw.value !== "number" || !Number.isFinite(nodeRaw.value))) {
          problems.push({ at: pointer(at, "value"), code: "invalid_metric_value", message: "metric value must be a string or finite number." });
          return null;
        }
        let tone: LivePageTone | undefined;
        if (nodeRaw.tone !== undefined) {
          if (typeof nodeRaw.tone !== "string" || !TONE_SET.has(nodeRaw.tone)) {
            problems.push({ at: pointer(at, "tone"), code: "invalid_tone", message: `Invalid metric tone "${String(nodeRaw.tone)}".` });
          } else {
            tone = nodeRaw.tone as LivePageTone;
          }
        }
        if (nodeRaw.hint !== undefined && typeof nodeRaw.hint !== "string") {
          problems.push({ at: pointer(at, "hint"), code: "expected_string", message: "metric hint must be a string." });
        }
        return {
          type: "metric",
          label: nodeRaw.label,
          value: nodeRaw.value,
          ...(tone ? { tone } : {}),
          ...(typeof nodeRaw.hint === "string" ? { hint: nodeRaw.hint } : {}),
        };
      }
      case "table":
        return validateTable(nodeRaw, at);
      case "list":
        return validateList(nodeRaw, at);
      case "fields": {
        warnUnknownFields(nodeRaw, FIELDS_NODE_FIELDS, at, warnings);
        if (!inDetail) {
          problems.push({ at, code: "fields_outside_detail", message: '"fields" node can only appear inside a split.detail view.' });
          return null;
        }
        if (!Array.isArray(nodeRaw.items) || nodeRaw.items.length === 0) {
          problems.push({ at: pointer(at, "items"), code: "expected_array", message: "fields requires a non-empty items array." });
          return null;
        }
        const items: LivePageFieldsItem[] = [];
        for (let i = 0; i < nodeRaw.items.length; i++) {
          const iAt = pointer(pointer(at, "items"), i);
          const item = nodeRaw.items[i];
          if (!isPlainRecord(item) || typeof item.label !== "string" || !item.label.trim() || typeof item.field !== "string" || !item.field.trim()) {
            problems.push({ at: iAt, code: "invalid_field_item", message: "fields item requires non-empty label and field." });
            continue;
          }
          warnUnknownFields(item, FIELDS_ITEM_FIELDS, iAt, warnings);
          let as: LivePageCellKind | undefined;
          if (item.as !== undefined) {
            if (typeof item.as !== "string" || !CELL_KIND_SET.has(item.as)) {
              problems.push({ at: pointer(iAt, "as"), code: "invalid_cell_kind", message: `Unknown cell kind "${String(item.as)}".` });
            } else {
              as = item.as as LivePageCellKind;
            }
          }
          items.push({ label: item.label, field: item.field, ...(as ? { as } : {}) });
        }
        return { type: "fields", items };
      }
      case "actions": {
        warnUnknownFields(nodeRaw, ACTIONS_NODE_FIELDS, at, warnings);
        const actions = validateActions(nodeRaw.actions, pointer(at, "actions"), problems, warnings);
        if (!actions || actions.length === 0) {
          problems.push({ at: pointer(at, "actions"), code: "expected_array", message: "actions node requires at least one valid action." });
          return null;
        }
        return { type: "actions", actions };
      }
      default: {
        if (strict) {
          problems.push({ at: pointer(at, "type"), code: "unknown_node_type", message: `Unknown node type "${nodeRaw.type}".` });
          return null;
        }
        warnings.push({ at: pointer(at, "type"), code: "unknown_node_type", message: `Unsupported node type "${nodeRaw.type}".` });
        return { type: "unknown", rawType: nodeRaw.type };
      }
    }
  }

  const layout = validateNode(raw.layout, "/layout", 1, false);
  if (problems.length > 0 || !layout) {
    return { ok: false, problems, warnings, stats };
  }

  return {
    ok: true,
    page: {
      deskfolk_page: LIVE_PAGE_VERSION,
      title: (raw.title as string).trim(),
      ...(typeof raw.note === "string" && raw.note.trim() ? { note: raw.note.trim() } : {}),
      ...(Object.keys(datasets).length > 0 ? { data: datasets } : {}),
      layout,
    },
    problems: [],
    warnings,
    stats,
  };
}

export function parseLivePageText(
  text: string,
  opts: LivePageValidateOptions = {},
): LivePageValidationResult {
  const maxBytes = opts.maxBytes ?? LIVE_PAGE_LIMITS.maxPageBytes;
  const stats: LivePageStats = { datasets: 0, inlineRows: 0, externalFiles: [], nodes: 0, maxDepth: 0 };
  const byteLen = utf8ByteLength(text);
  if (byteLen > maxBytes) {
    return {
      ok: false,
      problems: [{ at: "", code: "file_too_large", message: `Live page file is ${byteLen} bytes, exceeding the limit of ${maxBytes} bytes.` }],
      warnings: [],
      stats,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      problems: [{ at: "", code: "invalid_json", message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` }],
      warnings: [],
      stats,
    };
  }
  return validateLivePageObject(parsed, { strictNodeTypes: opts.strictNodeTypes });
}
