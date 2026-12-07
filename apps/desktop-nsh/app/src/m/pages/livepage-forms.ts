/**
 * Pure helpers for live page forms and filter controls (ADR 0120, addendum 2, decision 7).
 *
 * A form's values live only in the window (`livepage-state`), keyed by `formStateKey`; they reach the
 * Agent only as the text of a template the user sends. Nothing here touches state: the components
 * read and write it and use these to decide what a stored value means.
 *
 * Value shapes per input: text, textarea, date (YYYY-MM-DD), time (HH:MM), color, select, radio,
 * segmented are strings; number is a number or null (empty); slider is a number; switch and
 * checkbox are booleans; multiselect is a string list.
 */
import type { LivePageFormField, LivePageFormNode, LivePageRow } from "@real-bot/protocol";

export type FormValue = string | number | boolean | string[] | null;

export function formStateKey(formId: string, fieldId: string): string {
  return `form:${formId}:${fieldId}`;
}

export function rangeKey(nodeId: string, field: string): string {
  return `range:${nodeId}:${field}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const optionValues = (f: LivePageFormField): string[] => (f.options ?? []).map((o) => o.value);

function clamp(f: LivePageFormField, n: number): number {
  let out = n;
  if (finite(f.min)) out = Math.max(f.min, out);
  if (finite(f.max)) out = Math.min(f.max, out);
  return out;
}

/**
 * A field's value before the user touches it. The explicit `default` when it fits the input; else:
 * text-like, select, date, time, color: ""; number: null (empty); slider: `min` (0 without one);
 * switch, checkbox: false; multiselect: []; radio and segmented: the first option's value (one
 * choice always stands), "" with no options.
 */
export function fieldDefault(f: LivePageFormField): FormValue {
  const d = f.default;
  switch (f.input) {
    case "text":
    case "textarea":
    case "color":
      return typeof d === "string" ? d : "";
    case "date":
      return typeof d === "string" && DATE_RE.test(d) ? d : "";
    case "time":
      return typeof d === "string" && TIME_RE.test(d) ? d.slice(0, 5) : "";
    case "number":
      return finite(d) ? d : null;
    case "slider":
      return finite(d) ? clamp(f, d) : clamp(f, finite(f.min) ? f.min : 0);
    case "switch":
    case "checkbox":
      return d === true || d === "true";
    case "select":
      return typeof d === "string" && optionValues(f).includes(d) ? d : "";
    case "radio":
    case "segmented":
      return typeof d === "string" && optionValues(f).includes(d) ? d : (optionValues(f)[0] ?? "");
    case "multiselect": {
      const all = optionValues(f);
      return Array.isArray(d) ? d.filter((x) => typeof x === "string" && all.includes(x)) : [];
    }
  }
}

/** A stored value as the field now reads it; the field's default when it no longer fits (the page was rewritten). */
export function coerceFieldValue(f: LivePageFormField, stored: unknown): FormValue {
  if (stored === undefined) return fieldDefault(f);
  switch (f.input) {
    case "text":
    case "textarea":
    case "color":
      return typeof stored === "string" ? stored : fieldDefault(f);
    case "date":
      return typeof stored === "string" && (stored === "" || DATE_RE.test(stored)) ? stored : fieldDefault(f);
    case "time":
      return typeof stored === "string" && (stored === "" || TIME_RE.test(stored)) ? stored.slice(0, 5) : fieldDefault(f);
    case "number":
      return stored === null ? null : finite(stored) ? stored : fieldDefault(f);
    case "slider":
      return finite(stored) ? clamp(f, stored) : fieldDefault(f);
    case "switch":
    case "checkbox":
      return typeof stored === "boolean" ? stored : fieldDefault(f);
    case "select":
      return typeof stored === "string" && (stored === "" || optionValues(f).includes(stored)) ? stored : fieldDefault(f);
    case "radio":
    case "segmented":
      return typeof stored === "string" && optionValues(f).includes(stored) ? stored : fieldDefault(f);
    case "multiselect": {
      if (!Array.isArray(stored) || stored.some((x) => typeof x !== "string")) return fieldDefault(f);
      const all = optionValues(f);
      return (stored as string[]).filter((x) => all.includes(x));
    }
  }
}

/** Whether a (coerced) value counts as filled for a required field: a ticked box, a non-empty text, a picked option. */
export function isFieldFilled(f: LivePageFormField, value: FormValue): boolean {
  switch (f.input) {
    case "number":
      return value !== null && finite(value);
    case "slider":
    case "switch":
      return true;
    case "checkbox":
      return value === true;
    case "multiselect":
      return Array.isArray(value) && value.length > 0;
    default:
      return typeof value === "string" && value.trim() !== "";
  }
}

/** Every required field is filled. `values` is keyed by field id; a missing one reads as its default. */
export function requiredFilled(node: LivePageFormNode, values: Readonly<Record<string, unknown>>): boolean {
  return node.fields.every((f) => !f.required || isFieldFilled(f, coerceFieldValue(f, values[f.id])));
}

/** `{ "form.<fieldId>": text }` for filling `{form.x}` in a template. `values` is keyed by field id. */
export function formVars(
  node: LivePageFormNode,
  values: Readonly<Record<string, unknown>>,
  locale: "zh" | "en",
): Record<string, string> {
  const out: Record<string, string> = {};
  const labelOf = (f: LivePageFormField, v: string) => f.options?.find((o) => o.value === v)?.label ?? v;
  for (const f of node.fields) {
    const v = coerceFieldValue(f, values[f.id]);
    let text: string;
    if (typeof v === "boolean") text = v ? (locale === "zh" ? "是" : "yes") : locale === "zh" ? "否" : "no";
    else if (typeof v === "number") text = String(v);
    else if (v === null) text = "";
    else if (Array.isArray(v)) text = v.map((x) => labelOf(f, x)).join(locale === "zh" ? "、" : ", ");
    else if (f.input === "select" || f.input === "radio" || f.input === "segmented") text = labelOf(f, v);
    else if (f.input === "date") text = v.slice(0, 10);
    else text = v;
    out[`form.${f.id}`] = text;
  }
  return out;
}

const two = (n: number) => String(n).padStart(2, "0");

/** A cell's calendar day as YYYY-MM-DD: an ISO date or datetime as written, or epoch seconds/milliseconds in local time; null when it is neither. */
export function dayOf(value: unknown): string | null {
  if (typeof value === "string") {
    const m = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(value.trim());
    return m ? m[1]! : null;
  }
  if (finite(value)) {
    const d = new Date(Math.abs(value) > 1e11 ? value : value * 1000);
    if (Number.isNaN(d.getTime())) return null;
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  }
  return null;
}

/** A cell read as a number: a number, or a string that is one; null otherwise. */
export function numberOf(value: unknown): number | null {
  if (finite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** The smallest and largest number in a column; null when it has none. */
export function numericBounds(rows: readonly LivePageRow[], field: string): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    const n = numberOf(row[field]);
    if (n === null) continue;
    if (n < min) min = n;
    if (n > max) max = n;
  }
  return min <= max ? { min, max } : null;
}

/** The earliest and latest day in a column (YYYY-MM-DD); null when it has none. */
export function dateBounds(rows: readonly LivePageRow[], field: string): { min: string; max: string } | null {
  let min: string | null = null;
  let max: string | null = null;
  for (const row of rows) {
    const d = dayOf(row[field]);
    if (d === null) continue;
    if (min === null || d < min) min = d;
    if (max === null || d > max) max = d;
  }
  return min !== null && max !== null ? { min, max } : null;
}
