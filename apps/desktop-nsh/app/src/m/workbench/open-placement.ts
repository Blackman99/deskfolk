/**
 * Where each kind of window opens on the workbench when it is not open yet.
 *
 * Something already on screen is only brought forward — a conversation's one preview and one
 * flow, the one calendar and ledger turn or come forward where they are — so this only
 * ever decides where a new tab goes: beside the one in front, over it, in a pane split off in some
 * direction, in the pane already there on that side, or floating. The choice is per browser, like
 * the layout it shapes (ADR 0025): it lives in this machine's storage, not the daemon.
 */
import { forgetStored, readStored, writeStored } from "../storage.ts";
import { isFrame } from "./float-frame.ts";
import type { FloatFrame } from "./layout-types.ts";
import type { PaneContent } from "./pane-content.ts";

/**
 * The kinds of window, as the settings list them. A Bot↔Bot direct is none: it opens in a popup over
 * the conversation it came from (ADR 0091). A job is one tab, its tickets and spec parts of it
 * (ADR 0086), so it is one kind.
 */
export type OpenKind =
  | "chat"
  | "trace"
  | "preview"
  | "livepage"
  | "workspace"
  | "terminal"
  | "routines"
  | "spend"
  | "usage"
  | "roles"
  | "map"
  | "git"
  | "web"
  | "filedrop"
  | "mail"
  | "mail-compose";

export const OPEN_KINDS: readonly OpenKind[] = [
  "chat",
  "trace",
  "preview",
  "livepage",
  "workspace",
  "terminal",
  "routines",
  "spend",
  "usage",
  "roles",
  "map",
  "git",
  "web",
  "filedrop",
  "mail",
  "mail-compose",
];

/**
 * - `tab`: a new tab in the pane the keyboard is in, brought forward.
 * - `tab-background`: the same, left behind the one in front; the keyboard stays where it is.
 * - `replace`: in place of the same kind of window in front of you — in the pane the keyboard is
 *   in, else the nearest pane showing one. A new tab when none does, or when that one holds an
 *   unsaved edit.
 * - `split-*`: the pane the keyboard is in is divided that way and the new pane takes it.
 * - `side-*`: into the pane next door on that side; when the keyboard is already in that side's
 *   pane, into it; only when neither is there, split off that way. Opening one file after another
 *   stacks them in one pane instead of dividing the window again each time.
 * - `float`: a pane of its own over the layout, in the middle.
 */
export type OpenPlacement =
  | "tab"
  | "tab-background"
  | "replace"
  | "split-left"
  | "split-right"
  | "split-up"
  | "split-down"
  | "side-left"
  | "side-right"
  | "side-up"
  | "side-down"
  | "float";

export type OpenPlacementGroup = "tabs" | "split" | "side" | "float";

/** The choices in the order the picker lists them, under their heading. */
export const OPEN_PLACEMENT_GROUPS: readonly { group: OpenPlacementGroup; placements: readonly OpenPlacement[] }[] = [
  { group: "tabs", placements: ["tab", "replace", "tab-background"] },
  { group: "split", placements: ["split-right", "split-down", "split-left", "split-up"] },
  { group: "side", placements: ["side-right", "side-down", "side-left", "side-up"] },
  { group: "float", placements: ["float"] },
];

export const OPEN_PLACEMENTS: readonly OpenPlacement[] = OPEN_PLACEMENT_GROUPS.flatMap((row) => row.placements);

const PLACEMENT_SET: ReadonlySet<string> = new Set(OPEN_PLACEMENTS);
const KIND_SET: ReadonlySet<string> = new Set(OPEN_KINDS);

/**
 * What a new install does. Going through conversations one after another replaces the one you are
 * reading instead of piling up tabs; what belongs to a conversation — its files, its job's views,
 * the workspace — opens in a column beside it, so reading it never hides
 * the conversation; a terminal goes under, as in an editor; the calendar, the ledger and the usage
 * are big enough to want a pane to themselves.
 */
export const OPEN_PLACEMENT_DEFAULTS: Readonly<Record<OpenKind, OpenPlacement>> = {
  chat: "replace",
  trace: "side-right",
  preview: "side-right",
  // Live pages open as a new focused tab in the current pane.
  livepage: "tab",
  workspace: "side-right",
  terminal: "side-down",
  routines: "tab",
  spend: "tab",
  usage: "tab",
  roles: "tab",
  // Like the flow: a project session's map beside the conversation it draws.
  map: "side-right",
  // Project Git & GitHub views open beside the conversation so diffs can be read alongside chat.
  git: "side-right",
  // External web links opened in the in-app WebView sit beside the conversation.
  web: "side-right",
  // Categorized file-drop browser opens beside the file-drop chat.
  filedrop: "side-right",
  // Integrated mail client opens as its own focused tab; compose drafts open beside or as a tab.
  mail: "tab",
  "mail-compose": "side-right",
};

export function isOpenPlacement(value: unknown): value is OpenPlacement {
  return typeof value === "string" && PLACEMENT_SET.has(value);
}

/** Which kind of window this content is, for its placement. */
export function openKindOf(content: PaneContent): OpenKind {
  return content.kind;
}

const STORAGE_KEY = "real-bot-open-placement";

export type OpenPlacements = Record<OpenKind, OpenPlacement>;

/** The choices kept on this machine over the defaults. A kind or a value this build does not know is dropped. */
export function loadOpenPlacements(): OpenPlacements {
  const choices: OpenPlacements = { ...OPEN_PLACEMENT_DEFAULTS };
  const raw = readStored(STORAGE_KEY);
  if (!raw) return choices;
  try {
    const kept: unknown = JSON.parse(raw);
    if (!kept || typeof kept !== "object" || Array.isArray(kept)) return choices;
    for (const [kind, value] of Object.entries(kept)) {
      if (KIND_SET.has(kind) && isOpenPlacement(value)) choices[kind as OpenKind] = value;
    }
  } catch {
    // Unreadable: the defaults, as with any setting kept here.
  }
  return choices;
}

/** Only what differs from the defaults is kept, so a better default reaches everyone who never chose. */
export function saveOpenPlacements(choices: OpenPlacements): void {
  const changed: Partial<OpenPlacements> = {};
  for (const kind of OPEN_KINDS) {
    if (choices[kind] !== OPEN_PLACEMENT_DEFAULTS[kind]) changed[kind] = choices[kind];
  }
  if (Object.keys(changed).length === 0) forgetStored(STORAGE_KEY);
  else writeStored(STORAGE_KEY, JSON.stringify(changed));
}

export function forgetOpenPlacements(): void {
  forgetStored(STORAGE_KEY);
}

const FRAMES_KEY = "real-bot-open-float-frames";

export type FloatFrames = Partial<Record<OpenKind, FloatFrame>>;

/**
 * Where each kind of window last floated, as you left it: the frame a move or a resize of a
 * floating pane ended on, by the kind of the tab in front of it. A kind set to open floating opens
 * there again. Per machine, like the layout it is part of.
 */
export function loadFloatFrames(): FloatFrames {
  const raw = readStored(FRAMES_KEY);
  if (!raw) return {};
  try {
    const kept: unknown = JSON.parse(raw);
    if (!kept || typeof kept !== "object" || Array.isArray(kept)) return {};
    const frames: FloatFrames = {};
    for (const [kind, frame] of Object.entries(kept)) {
      if (KIND_SET.has(kind) && isFrame(frame) && frame.width > 0 && frame.height > 0) {
        frames[kind as OpenKind] = { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
      }
    }
    return frames;
  } catch {
    return {};
  }
}

export function rememberFloatFrame(kind: OpenKind, frame: FloatFrame): void {
  writeStored(FRAMES_KEY, JSON.stringify({ ...loadFloatFrames(), [kind]: { ...frame } }));
}

export function forgetFloatFrames(): void {
  forgetStored(FRAMES_KEY);
}

