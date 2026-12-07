/**
 * Reference checks and design hints for a validated live page (ADR 0120, addendum 2). The
 * validator accepts a page whose fields name nothing in its data; these checks tell the Agent
 * so, as warnings with a JSON Pointer into the source document, and add a few design hints.
 */
import { LIVE_PAGE_NODE_SPECS } from "./live-page-catalog.ts";
import {
  livePageTemplateFields,
  type LivePageFile,
  type LivePageProblem,
  type LivePageRow,
} from "./live-pages.ts";

const SAMPLE_ROWS = 200;
const MAX_LISTED_FIELDS = 8;
const MAX_LISTED_VALUES = 5;
const MAX_CHART_CATEGORIES = 60;
const MAX_DONUT_CATEGORIES = 8;
const MAX_TABLE_COLUMNS = 8;
const MAX_METRIC_VALUE_CHARS = 12;
const MAX_TEXT_CHARS = 3000;
const ACTION_TEMPLATE_KEYS = ["template", "text", "url", "path"] as const;

type Rows = LivePageRow[] | null;
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function knownFields(rows: Rows): Set<string> | null {
  if (!rows || rows.length === 0) return null;
  const out = new Set<string>();
  for (const row of rows.slice(0, SAMPLE_ROWS)) for (const k of Object.keys(row)) out.add(k);
  return out;
}

function listed(items: Iterable<string>, max: number): string {
  const all = [...items];
  const shown = all.slice(0, max).join(", ");
  return all.length > max ? `${shown}, … (${all.length} in all)` : shown;
}

export function checkLivePage(page: LivePageFile, rowsByDataset: Record<string, LivePageRow[] | null>): LivePageProblem[] {
  const out: LivePageProblem[] = [];
  const add = (at: string, code: string, message: string) => out.push({ at, code, message });
  const rowsOf = (name: unknown): Rows => (typeof name === "string" ? (rowsByDataset[name] ?? null) : null);

  function checkField(at: string, field: unknown, rows: Rows, what: string) {
    const name = str(field);
    if (name === null || name === "") return;
    const known = knownFields(rows);
    if (!known || known.has(name)) return;
    add(at, "unknown_field", `${what} "${name}" is not a field of the dataset. Known fields: ${listed(known, MAX_LISTED_FIELDS)}.`);
  }

  function checkTones(at: string, field: unknown, tones: unknown, rows: Rows) {
    if (!isObj(tones) || typeof field !== "string" || !rows || rows.length === 0) return;
    const known = knownFields(rows);
    if (!known || !known.has(field)) return;
    const values = new Set<string>();
    for (const row of rows) {
      const v = row[field];
      if (v !== null && v !== undefined) values.add(String(v));
    }
    const keys = Object.keys(tones);
    if (keys.length === 0) return;
    if (keys.some((k) => values.has(k))) return;
    add(at, "unknown_tone_value", `None of the tones keys (${listed(keys, MAX_LISTED_VALUES)}) matches a value of "${field}". Its values include: ${listed(values, MAX_LISTED_VALUES)}.`);
  }

  function checkBadges(at: string, badges: unknown, rows: Rows) {
    asArr(badges).forEach((b, i) => {
      if (!isObj(b)) return;
      checkField(`${at}/${i}/field`, b.field, rows, "Badge field");
      checkTones(`${at}/${i}/tones`, b.field, b.tones, rows);
    });
  }

  function checkActions(at: string, actions: unknown, rows: Rows) {
    asArr(actions).forEach((a, i) => {
      if (!isObj(a)) return;
      checkField(`${at}/${i}/field`, a.field, rows, "Action field");
      for (const key of ACTION_TEMPLATE_KEYS) {
        const text = str(a[key]);
        if (text === null) continue;
        const where = `${at}/${i}/${key}`;
        if (/\{\{[^{}]+\}\}/.test(text)) {
          add(where, "double_braces", "`{{name}}` works, but the form is `{name}`.");
        }
        for (const name of livePageTemplateFields(text)) {
          if (name.startsWith("form.")) continue;
          checkField(where, name, rows, "Template field");
        }
      }
    });
  }

  function checkLinked(ptr: string, node: Obj, rows: Rows) {
    const type = node.type;
    for (const [i, s] of asArr(node.search).entries()) checkField(`${ptr}/search/${i}`, s, rows, "Search field");
    // `search` may also be a lone string.
    if (typeof node.search === "string") checkField(`${ptr}/search`, node.search, rows, "Search field");
    asArr(node.filters).forEach((f, i) => {
      if (isObj(f)) checkField(`${ptr}/filters/${i}/field`, f.field, rows, "Filter field");
    });
    if (isObj(node.sort)) checkField(`${ptr}/sort/field`, node.sort.field, rows, "Sort field");
    checkField(`${ptr}/group_by`, node.group_by, rows, "group_by field");
    if (type === "table") {
      const columns = asArr(node.columns);
      columns.forEach((c, i) => {
        if (!isObj(c)) return;
        checkField(`${ptr}/columns/${i}/field`, c.field, rows, "Column field");
        checkTones(`${ptr}/columns/${i}/tones`, c.field, c.tones, rows);
      });
      if (columns.length > MAX_TABLE_COLUMNS && !columns.some((c) => isObj(c) && c.priority === "low")) {
        add(
          `${ptr}/columns`,
          "design_hint",
          `This table has ${columns.length} columns and none is priority: "low". Under ~700pt wide about ${columns.length - 6} of them fold away from the end; mark the minor columns priority: "low" so those fold first.`,
        );
      }
    } else {
      checkField(`${ptr}/title`, node.title, rows, "Title field");
      checkField(`${ptr}/subtitle`, node.subtitle, rows, "Subtitle field");
      checkBadges(`${ptr}/badges`, node.badges, rows);
      if (type === "board") checkField(`${ptr}/column`, node.column, rows, "Column field");
      if (type === "calendar") checkField(`${ptr}/date`, node.date, rows, "Date field");
      if (type === "tree") checkField(`${ptr}/parent`, node.parent, rows, "Parent field");
    }
    checkActions(`${ptr}/actions`, node.actions, rows);
  }

  function checkChart(ptr: string, node: Obj, rows: Rows) {
    checkField(`${ptr}/x`, node.x, rows, "x field");
    const y = Array.isArray(node.y) ? node.y : node.y === undefined ? [] : [node.y];
    y.forEach((f, i) => checkField(Array.isArray(node.y) ? `${ptr}/y/${i}` : `${ptr}/y`, f, rows, "y field"));
    const x = str(node.x);
    if (!rows || x === null || !knownFields(rows)?.has(x)) return;
    const categories = new Set(rows.map((r) => String(r[x] ?? "")));
    if (categories.size > MAX_CHART_CATEGORIES) {
      add(ptr, "design_hint", `This chart has ${categories.size} categories; only the first ${MAX_CHART_CATEGORIES} are drawn. Aggregate or filter in data first.`);
    }
    if (node.kind === "donut" && categories.size > MAX_DONUT_CATEGORIES) {
      add(ptr, "design_hint", `A donut with ${categories.size} slices is hard to read; keep it to ${MAX_DONUT_CATEGORIES} or fewer (group the rest as "Other"), or use a bar chart.`);
    }
  }

  function checkMetricValue(at: string, value: unknown) {
    if (typeof value === "string" && value.length > MAX_METRIC_VALUE_CHARS) {
      add(at, "design_hint", `A metric value of ${value.length} characters is truncated (about ${MAX_METRIC_VALUE_CHARS} fit). Shorten it, or put the detail in hint or a kv block.`);
    }
  }

  /** `detail`: the dataset rows a split's list reads, for blocks inside its detail. */
  function walk(node: unknown, ptr: string, detail: Rows): void {
    if (!isObj(node)) return;
    const type = node.type;
    switch (type) {
      case "stack":
      case "row":
      case "grid":
      case "section": {
        const children = asArr(node.children);
        if (type === "row" && children.filter((c) => isObj(c) && c.type === "metric").length >= 5) {
          add(ptr, "design_hint", 'A row with 5 or more metric children squeezes each figure; use one "metrics" block (items: [...]), which wraps by itself.');
        }
        children.forEach((c, i) => walk(c, `${ptr}/children/${i}`, detail));
        return;
      }
      case "tabs":
        asArr(node.tabs).forEach((t, i) => isObj(t) && walk(t.child, `${ptr}/tabs/${i}/child`, detail));
        return;
      case "accordion":
        asArr(node.items).forEach((t, i) => isObj(t) && walk(t.child, `${ptr}/items/${i}/child`, detail));
        return;
      case "split": {
        const list = node.list;
        walk(list, `${ptr}/list`, detail);
        walk(node.detail, `${ptr}/detail`, isObj(list) ? rowsOf(list.data) : null);
        return;
      }
      case "table":
      case "list":
      case "board":
      case "calendar":
      case "tree":
        checkLinked(ptr, node, rowsOf(node.data));
        return;
      case "chart":
        checkChart(ptr, node, rowsOf(node.data));
        return;
      case "fields":
        asArr(node.items).forEach((it, i) => {
          if (isObj(it)) checkField(`${ptr}/items/${i}/field`, it.field, detail, "Field");
        });
        return;
      case "actions":
        checkActions(`${ptr}/actions`, node.actions, detail);
        return;
      case "form":
        checkActions(`${ptr}/actions`, node.actions, detail);
        return;
      case "metric":
        checkMetricValue(`${ptr}/value`, node.value);
        return;
      case "metrics":
        asArr(node.items).forEach((it, i) => isObj(it) && checkMetricValue(`${ptr}/items/${i}/value`, it.value));
        return;
      case "text": {
        const md = str(node.markdown);
        if (md && md.length > MAX_TEXT_CHARS) {
          add(`${ptr}/markdown`, "design_hint", `This text block is ${md.length} characters; split it into sections (or tabs, or an accordion) so it can be scanned.`);
        }
        return;
      }
      default:
        return;
    }
  }

  checkActions("/actions", (page as unknown as Obj).actions, null);
  walk(page.layout, "/layout", null);
  return out;
}

const unescapePointer = (s: string) => s.replace(/~1/g, "/").replace(/~0/g, "~");

/**
 * The catalog example of the deepest block (an object with a catalogued string `type`) on the
 * JSON Pointer path in the raw document: shown when validation fails, to give the right shape.
 */
export function exampleForProblem(raw: unknown, at: string): { type: string; example: Record<string, unknown> } | null {
  let cur: unknown = raw;
  let found: string | null = null;
  const consider = (v: unknown) => {
    if (isObj(v) && typeof v.type === "string" && LIVE_PAGE_NODE_SPECS.has(v.type)) found = v.type;
  };
  consider(cur);
  for (const seg of at.split("/").filter((s) => s !== "").map(unescapePointer)) {
    if (Array.isArray(cur)) cur = cur[Number(seg)];
    else if (isObj(cur)) cur = cur[seg];
    else break;
    if (cur === undefined) break;
    consider(cur);
  }
  if (found === null) return null;
  const spec = LIVE_PAGE_NODE_SPECS.get(found);
  if (!spec) return null;
  return { type: found, example: JSON.parse(JSON.stringify(spec.example)) as Record<string, unknown> };
}
