/**
 * The closed value sets of live pages (ADR 0120, addenda 2): tones, cell kinds, icons, filter
 * controls, form inputs and the like. In a module of their own, with no imports, so the validator
 * (`live-pages.ts`) and the node catalog (`live-page-catalog.ts`) share them without a cycle.
 */

export const LIVE_PAGE_TONES = ["neutral", "info", "ok", "warn", "danger", "accent"] as const;
export type LivePageTone = (typeof LIVE_PAGE_TONES)[number];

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
  // Addendum 2, phase 1.
  "check",
  "percent",
  "progress",
  "tags",
  "avatar",
  "relative_time",
  "currency",
  "bytes",
] as const;
export type LivePageCellKind = (typeof LIVE_PAGE_CELL_KINDS)[number];

/**
 * A page's or block's icon: a short list of the app's own icons (`m/icons.ts`), so a page cannot
 * ask for one the app does not draw.
 */
export const LIVE_PAGE_ICONS = [
  "activity",
  "archive",
  "bell",
  "book",
  "bot",
  "box",
  "calendar",
  "check",
  "clipboard",
  "clock",
  "code",
  "coins",
  "dollar",
  "file",
  "filter",
  "flow",
  "folder",
  "gauge",
  "globe",
  "grid",
  "hierarchy",
  "history",
  "image",
  "info",
  "kanban",
  "layers",
  "link",
  "list",
  "lock",
  "message",
  "monitor",
  "package",
  "server",
  "settings",
  "shield",
  "sparkles",
  "star",
  "table",
  "tag",
  "target",
  "terminal",
  "users",
  "wrench",
  "zap",
] as const;
export type LivePageIcon = (typeof LIVE_PAGE_ICONS)[number];

/** How a filter offers its values (addendum 2, phase 2). `chips` is the default. */
export const LIVE_PAGE_FILTER_CONTROLS = ["chips", "select", "segmented", "toggle", "date_range", "range"] as const;
export type LivePageFilterControl = (typeof LIVE_PAGE_FILTER_CONTROLS)[number];

/** A form field's control (addendum 2, phase 2). */
export const LIVE_PAGE_FORM_INPUTS = [
  "text",
  "textarea",
  "number",
  "slider",
  "switch",
  "checkbox",
  "radio",
  "select",
  "multiselect",
  "segmented",
  "date",
  "time",
  "color",
] as const;
export type LivePageFormInput = (typeof LIVE_PAGE_FORM_INPUTS)[number];

export const LIVE_PAGE_STEP_STATES = ["done", "current", "todo", "blocked", "skipped"] as const;
export type LivePageStepState = (typeof LIVE_PAGE_STEP_STATES)[number];

export const LIVE_PAGE_CHART_KINDS = ["bar", "line", "donut"] as const;
export type LivePageChartKind = (typeof LIVE_PAGE_CHART_KINDS)[number];

export const LIVE_PAGE_MEDIA_KINDS = ["video", "audio"] as const;
export type LivePageMediaKind = (typeof LIVE_PAGE_MEDIA_KINDS)[number];
