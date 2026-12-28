import { expect, test } from "nsh/test";
import type { UrlOverlay } from "../m/session-url.ts";
import { FLOOR, PageRoute, viewOf, withoutHash, type AddressMove, type BackChain, type Cell, type PageHistory, type RouteRuntime } from "./page-route";

const ORIGIN = "https://relay.example.com";
const A = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const B = "01ARZ3NDEKTSV4RRFFQ69G5FAW";

/**
 * The page's history as NSH keeps it (measured, see `page-route.ts`): `setUrl` writes the current
 * entry or a new one after it, the page's own `back()` and the person's Back both come back as a
 * `change` a turn later (`flush`), with the address of the entry landed on.
 */
function fakePage(start = `${ORIGIN}/`, navigation = "navigate") {
  const entries = [start];
  let index = 0;
  const later: Array<() => void> = [];
  /** Addresses set while `lagging`, written at the next `flush` (NSH writes them a turn later). */
  const unwritten: Array<() => void> = [];
  let listener: ((url: string, move: AddressMove) => void) | null = null;
  const page: PageHistory & { entries: string[]; lagging: boolean; at(): number; nshGo(delta: number): void; flush(): void; press(): void; forward(): void; reload(): void } = {
    entries,
    lagging: false,
    at: () => index,
    href: () => entries[index]!,
    navigation: () => navigation,
    setUrl(url, history) {
      if (page.lagging) {
        unwritten.push(() => page.setUrl(url, history));
        return;
      }
      if (history === "push") {
        entries.length = index + 1;
        entries.push(url);
        index += 1;
      } else entries[index] = url;
    },
    back() {
      if (index === 0) {
        entries.length = 0; // left the page
        return;
      }
      index -= 1;
      later.push(() => listener?.(entries[index]!, "back"));
    },
    go(delta) {
      index += delta;
      later.push(() => listener?.(entries[index]!, delta < 0 ? "back" : "forward"));
    },
    whenAt(_hash, then) {
      later.push(then);
    },
    whenThere(ready, then) {
      later.push(() => {
        if (!ready()) throw new Error("waited for an address the page is not at");
        then();
      });
    },
    later(then) {
      later.push(then);
    },
    dialogDepth: () => 0,
    onAddress(next) {
      listener = next;
      return () => (listener = null);
    },
    /** NSH's own `history.go`: its pop is ignored, so the app hears nothing. */
    nshGo(delta) {
      index += delta;
    },
    flush() {
      const lagging = page.lagging;
      page.lagging = false;
      for (const write of unwritten.splice(0)) write();
      page.lagging = lagging;
      while (later.length) later.shift()!();
    },
    press() {
      page.back();
      page.flush();
    },
    forward() {
      index += 1;
      listener?.(entries[index]!, "forward");
    },
    reload() {
      navigation = "reload";
    },
  };
  return page;
}

/** The runtime as the tests drive it: what the route only reads, a test sets. */
type FakeRuntime = { -readonly [K in keyof RouteRuntime]: RouteRuntime[K] } & { selected: string[] };

function fakeRuntime(): FakeRuntime {
  const rt = {
    selected: [] as string[],
    selectedId: null as string | null,
    previewRelpath: null as string | null,
    previewAttachmentId: null as string | null,
    settingsOpen: false,
    sessionSettingsOpen: false,
    profileBotId: null as string | null,
    workspaceOpen: false,
    workspaceSelected: null as string | null,
    traceOpen: false,
    traceTaskId: null as string | null,
    gitOpen: false,
    routinesOpen: false,
    mailOpen: false,
    mailThreadId: null as string | null,
    spendOpen: false,
    terminalOpen: false,
    screenOpen: false,
    listPage: null as "usage" | "archived" | "roles" | "livepages" | null,
    connection: "connected",
    snapshot: { sessions: [{ id: A }, { id: B }], bots: [], settings: { workspace_path: "/w" } },
    applyOverlay(overlay: UrlOverlay) {
      rt.settingsOpen = overlay.kind === "settings";
      rt.sessionSettingsOpen = overlay.kind === "session" || overlay.kind === "bot";
      rt.profileBotId = overlay.kind === "bot" ? overlay.botId : null;
      rt.traceOpen = overlay.kind === "trace";
      rt.gitOpen = overlay.kind === "git";
      rt.mailOpen = overlay.kind === "mail";
      rt.mailThreadId = overlay.kind === "mail" ? (overlay.threadId ?? null) : null;
      rt.listPage = overlay.kind === "usage" || overlay.kind === "archived" || overlay.kind === "roles" || overlay.kind === "livepages" ? overlay.kind : null;
    },
    async selectSession(id: string) {
      rt.selected.push(id);
      rt.selectedId = id;
    },
  };
  return rt;
}

function cell(value: string): Cell<string> {
  const read = (() => value) as Cell<string>;
  read.set = (next) => (value = next);
  return read;
}

/** A route with no effects: each step below runs what the effects would, in their order. */
function setup(start = `${ORIGIN}/`, navigation = "navigate", chain: Partial<BackChain> = {}) {
  const page = fakePage(start, navigation);
  const rt = fakeRuntime();
  const back: BackChain = { backMobileLayer: () => false, backFromFloor: () => false, ...chain };
  const route = new PageRoute(page, rt, cell(withoutHash(start)), () => back);
  route.seed();
  route.armFloor();
  page.flush();
  page.onAddress((url, move) => {
    route.moved(url, move);
    const now = route.url();
    route.applySession(now);
    route.applyAttachment(now);
    route.applyOverlay(now);
  });
  const write = () => route.write(viewOf(rt));
  return { page, rt, route, write };
}

const path = (url: string) => url.replace(ORIGIN, "");

test("the first entry gets a floor under it, unless a reload kept the first load's", () => {
  const { page } = setup();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/"]);
  expect(page.at()).toBe(1);
  const reloaded = setup(`${ORIGIN}/?s=${A}`, "reload");
  expect(reloaded.page.entries.map(path)).toEqual([`/?s=${A}`]);
});

test("a conversation opened pushes its address, and closing it walks back to the roster's entry", () => {
  const { page, rt, route, write } = setup();
  rt.selectedId = A;
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`]);
  // The phone's own Back (top-back): the entry under it is the roster's, so history goes back to it.
  rt.selectedId = null;
  write();
  page.flush();
  expect(page.at()).toBe(1);
  expect(path(route.address())).toBe("/");
  expect(route.stack).toEqual([""]);
  expect(rt.selectedId).toBe(null);
});

test("a conversation opened from the roster has its entry before it shows, and showing it writes nothing more", async () => {
  const { page, rt, route, write } = setup();
  const entry = route.entryFirst(A);
  expect(entry).not.toBe(null);
  // The entry is there while the roster still shows: the picture of the roster's entry is the roster.
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`]);
  expect(rt.selectedId).toBe(null);
  page.flush();
  await entry;
  rt.selectedId = A;
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`]);
  expect(path(route.address())).toBe(`/?s=${A}`);
  expect(route.stack).toEqual(["", `?s=${A}`]);
  // Back puts it down onto the roster.
  page.press();
  expect(rt.selectedId).toBe(null);
  write();
  expect(page.entries.length).toBe(3);
  expect(page.at()).toBe(1);
});

test("a conversation opened from another (a link) has its entry first too; back to the one under it walks back, writing nothing first", async () => {
  const { page, rt, route, write } = setup();
  rt.selectedId = A;
  write();
  const entry = route.entryFirst(B);
  expect(entry).not.toBe(null);
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`, `/?s=${B}`]);
  expect(rt.selectedId).toBe(A);
  page.flush();
  await entry;
  rt.selectedId = B;
  write();
  expect(page.entries.length).toBe(4);
  // Back to A as `write` would go: a step back, so nothing is written ahead of it.
  expect(route.entryFirst(A)).toBe(null);
});

test("a conversation's entry first only from a screen the address names alone: nothing is written over a page or settings", () => {
  const { page, rt, route, write } = setup();
  page.flush();
  rt.applyOverlay({ kind: "usage" });
  write();
  expect(route.entryFirst(A)).toBe(null);
  rt.applyOverlay({ kind: "none" });
  write();
  page.flush();
  rt.applyOverlay({ kind: "settings" });
  write();
  const before = [...page.entries];
  expect(route.entryFirst(A)).toBe(null);
  expect(page.entries).toEqual(before);
});

test("a conversation whose address the page is at already (Back, Forward, a link) has nothing to wait for", () => {
  const { page, rt, route } = setup(`${ORIGIN}/?s=${A}`);
  // Seeded from the address; as a selection not applied yet, the address alone says it.
  rt.selectedId = null;
  const before = [...page.entries];
  expect(route.entryFirst(A)).toBe(null);
  expect(page.entries).toEqual(before);
});

test("a view the address carries shows once the page is at its address, which NSH writes a turn later", () => {
  const { page, rt, route, write } = setup();
  page.lagging = true;
  let shown = false;
  // As the view mounts, before the effect that writes the address.
  route.afterEntry(() => (shown = true));
  rt.applyOverlay({ kind: "settings" });
  write();
  expect(path(page.href())).toBe("/");
  expect(shown).toBe(false);
  page.flush();
  expect(path(page.href())).toBe("/?o=settings");
  expect(shown).toBe(true);
});

test("a view whose address the page is at already shows with nothing written", () => {
  const { page, route } = setup();
  const before = [...page.entries];
  let shown = false;
  route.afterEntry(() => (shown = true));
  page.flush();
  expect(shown).toBe(true);
  expect(page.entries).toEqual(before);
});

test("the browser's Back off a conversation closes it, and its Forward opens it again", () => {
  const { page, rt, write } = setup();
  rt.selectedId = A;
  write();
  page.press();
  expect(rt.selectedId).toBe(null);
  write();
  expect(page.entries.length).toBe(3); // nothing written: the address is the roster's already
  page.forward();
  expect(rt.selected).toEqual([A]);
});

test("Back closes a layer the address does not carry first, and the conversation's entry goes up again", () => {
  let searchOpen = true;
  const { page, rt, write } = setup(`${ORIGIN}/`, "navigate", { backMobileLayer: () => (searchOpen ? ((searchOpen = false), true) : false) });
  rt.selectedId = A;
  write();
  page.press();
  expect(rt.selectedId).toBe(A);
  expect(path(page.href())).toBe(`/?s=${A}`);
  // The next Back is the conversation's.
  page.press();
  expect(rt.selectedId).toBe(null);
});

test("a Back settings took as a step keeps its address on the entry NSH gave back, adding none", () => {
  let ctx: ReturnType<typeof setup>;
  ctx = setup(`${ORIGIN}/`, "navigate", { backMobileLayer: () => ctx.rt.settingsOpen });
  const { page, rt, route, write } = ctx;
  rt.settingsOpen = true;
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", "/?o=settings"]);
  // The browser's Back reaches the dialog first: it steps out of a tab's page and stays, and NSH
  // pushes its entry again, at the address under it, before the `change` comes.
  page.back();
  page.setUrl(page.href(), "push");
  page.flush();
  expect(rt.settingsOpen).toBe(true);
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", "/?o=settings"]);
  expect(page.at()).toBe(2);
  expect(path(route.address())).toBe("/?o=settings");
  // Off the list of tabs the dialog closes itself: the Back lands on the roster's entry.
  rt.settingsOpen = false;
  page.press();
  expect(path(route.address())).toBe("/");
  expect(page.at()).toBe(1);
});

test("settings closed by the app (✕, the bottom bar) leaves the going back to NSH, and the address lands where it goes", () => {
  const { page, rt, route, write } = setup();
  rt.settingsOpen = true;
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", "/?o=settings"]);
  rt.settingsOpen = false;
  write();
  // NSH takes the dialog's entry away (a `history.go(-1)` whose pop it ignores) and puts the
  // address the app set meanwhile on the entry it lands on.
  const waiting = page.href();
  page.entries[page.at()] = `${ORIGIN}/?o=settings`;
  page.entries[page.at() - 1] = waiting;
  page.nshGo(-1);
  expect(page.at()).toBe(1);
  expect(path(page.href())).toBe("/");
  expect(route.stack).toEqual([""]);
  expect(path(route.address())).toBe("/");
  // Nothing of ours is left waiting: a conversation opened and Back off it walk as ever.
  rt.selectedId = A;
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`]);
  page.press();
  expect(rt.selectedId).toBe(null);
  expect(path(route.address())).toBe("/");
});

test("a group's settings, a Bot opened from them, then the Bot's closed by the app: the address lands on the conversation", () => {
  const { page, rt, route, write } = setup();
  rt.selectedId = A;
  write();
  rt.sessionSettingsOpen = true;
  write();
  const groupAt = path(page.href());
  // The Bot takes the group settings' place (a swap): one dialog entry still.
  rt.profileBotId = B;
  write();
  expect(page.entries.length).toBe(4);
  expect(path(page.href())).not.toBe(groupAt);
  rt.sessionSettingsOpen = false;
  rt.profileBotId = null;
  write();
  const waiting = page.href();
  page.entries[page.at() - 1] = waiting;
  page.nshGo(-1);
  expect(path(page.href())).toBe(`/?s=${A}`);
  expect(route.stack).toEqual(["", `?s=${A}`]);
  // Back off the conversation is the roster's, as ever.
  page.press();
  expect(rt.selectedId).toBe(null);
  expect(path(route.address())).toBe("/");
});

test("Back on the floor closes the screen showing and goes up again; with nothing open it leaves the page", () => {
  const rt0 = { closed: 0 };
  let ctx: ReturnType<typeof setup>;
  ctx = setup(`${ORIGIN}/?s=${A}`, "navigate", {
    backFromFloor: () => {
      if (!ctx.rt.selectedId) return false;
      ctx.rt.selectedId = null;
      rt0.closed += 1;
      return true;
    },
  });
  const { page, rt } = ctx;
  expect(rt.selectedId).toBe(A); // seeded from the link
  expect(page.entries.map(path)).toEqual([`/?s=${A}${FLOOR}`, `/?s=${A}`]);
  page.press(); // onto the floor
  expect(rt0.closed).toBe(1);
  expect(page.entries.map(path)).toEqual([`/?s=${A}${FLOOR}`, "/"]);
  expect(page.at()).toBe(1);
  page.press(); // the floor again, nothing left: out of the page
  expect(page.entries.length).toBe(0);
});

test("a link to a conversation with nothing of ours under it rewrites its entry when the conversation closes", () => {
  const { page, rt, write } = setup(`${ORIGIN}/?s=${A}`, "reload");
  rt.selectedId = null;
  write();
  expect(page.entries.map(path)).toEqual(["/"]);
});

test("another conversation pushes, so Back retraces where you have been", () => {
  const { page, rt, write } = setup();
  rt.selectedId = A;
  write();
  rt.selectedId = B;
  write();
  expect(page.entries.map(path).slice(-2)).toEqual([`/?s=${A}`, `/?s=${B}`]);
  page.press();
  expect(rt.selected).toEqual([A]);
});

test("settings closed by the browser's Back moves only our books: no second step back out of the page", () => {
  const { page, rt, route, write } = setup();
  rt.applyOverlay({ kind: "settings" });
  write();
  expect(path(page.href())).toBe("/?o=settings");
  // NSH's modal took the Back: the page is at the roster before the settings' close is heard.
  page.back();
  rt.applyOverlay({ kind: "none" });
  write();
  page.flush();
  expect(page.at()).toBe(1);
  expect(path(route.address())).toBe("/");
  expect(page.entries.length).toBe(3);
});

/**
 * Settings open on their list, their levels reported as `SettingsModal` reports them: a press opens
 * a page one deeper (`open`), ‹ steps out of one (`stepOut`), and the route's Back steps out
 * through the chain as `stepOutOfSettings` does.
 */
function settingsSetup() {
  let depth = 0;
  const stepped = { count: 0 };
  let ctx: ReturnType<typeof setup>;
  ctx = setup(`${ORIGIN}/`, "navigate", {
    stepOutOfDialog: () => {
      stepped.count += 1;
      depth -= 1;
      ctx.route.levels([depth]);
    },
  });
  ctx.rt.settingsOpen = true;
  ctx.write();
  ctx.route.levels([0]);
  const open = () => {
    depth += 1;
    ctx.route.levels([depth]);
  };
  const stepOut = () => {
    depth -= 1;
    ctx.route.levels([depth]);
  };
  return { ...ctx, open, stepOut, depth: () => depth, stepped };
}

test("settings' pages each get an entry under the press that opens them, and Back steps out of one writing nothing", () => {
  const { page, rt, route, write, open, depth } = settingsSetup();
  open();
  open();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", "/?o=settings", "/?o=settings#l1", "/?o=settings#l2"]);
  page.press();
  expect(depth()).toBe(1);
  expect(page.at()).toBe(3);
  page.press();
  expect(depth()).toBe(0);
  expect(page.at()).toBe(2);
  // Nothing written on the way: the entries are as the presses left them.
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", "/?o=settings", "/?o=settings#l1", "/?o=settings#l2"]);
  expect(path(route.address())).toBe("/?o=settings");
  // Off the list the dialog closes itself (its own entry), as before.
  page.back();
  rt.applyOverlay({ kind: "none" });
  route.levels([]);
  write();
  page.flush();
  expect(page.at()).toBe(1);
  expect(path(route.address())).toBe("/");
});

test("a page a press opens by stepIn has its entry before it shows, and the levels then write nothing more", () => {
  const { page, route, depth, open } = settingsSetup();
  page.lagging = true;
  route.stepIn(open);
  // The entry is written while the list still shows: the picture of the list's entry is the list.
  expect(depth()).toBe(0);
  page.flush();
  expect(depth()).toBe(1);
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", "/?o=settings", "/?o=settings#l1"]);
  page.flush();
  expect(page.entries.length).toBe(4);
  // Back steps out of it as out of any page.
  page.lagging = false;
  page.press();
  expect(depth()).toBe(0);
  expect(page.at()).toBe(2);
});

test("a press by stepIn that opened nothing deeper after all leaves no entry behind", () => {
  const { page, route, depth } = settingsSetup();
  route.stepIn(() => {});
  page.flush();
  page.flush();
  expect(depth()).toBe(0);
  expect(page.at()).toBe(2);
  expect(path(page.href())).toBe("/?o=settings");
});

test("a layer over a conversation with an entry of its own: Back closes it with nothing written; closed by the app, its entry is gone back over", () => {
  const { page, rt, route, write } = setup();
  rt.selectedId = A;
  write();
  let open = false;
  const layer = () => route.levels(open ? [{ key: "picture", depth: 1, inModal: false, stepOut: close }] : []);
  const close = () => {
    open = false;
    layer();
  };
  route.stepIn(() => {
    open = true;
    layer();
  });
  page.flush();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`, `/?s=${A}#l1`]);
  page.press();
  expect(open).toBe(false);
  expect(rt.selectedId).toBe(A);
  expect(page.entries.length).toBe(4);
  expect(page.at()).toBe(2);
  // Open again, and closed by its own ✕: back over its entry, the conversation's showing.
  route.stepIn(() => {
    open = true;
    layer();
  });
  page.flush();
  close();
  page.flush();
  expect(page.at()).toBe(2);
  expect(rt.selectedId).toBe(A);
  // The next Back is the conversation's.
  page.press();
  expect(rt.selectedId).toBe(null);
});

test("‹ goes back over its page's entry, and two at once go back two, not three", () => {
  const { page, route, open, stepOut, stepped } = settingsSetup();
  open();
  open();
  stepOut();
  stepOut();
  page.flush();
  expect(page.at()).toBe(2);
  expect(path(page.href())).toBe("/?o=settings");
  expect(stepped.count).toBe(0); // our own moves, not Backs to step for
  // The next press writes its entry over the ones gone back over.
  open();
  expect(page.entries.map(path).slice(2)).toEqual(["/?o=settings", "/?o=settings#l1"]);
  expect(path(route.address())).toBe("/?o=settings");
});

test("a dialog that closes takes its pages' entries with its own: no move of ours", () => {
  const { page, rt, route, open } = settingsSetup();
  open();
  // The endpoint editor over the tab's page, then its form: an entry of its own.
  route.levels([1, 0]);
  route.levels([1, 1]);
  expect(path(page.href())).toBe("/?o=settings#l2");
  const at = page.at();
  // The app closes the editor (a save, its ✕): NSH goes back over the editor's entries itself.
  route.levels([1]);
  page.flush();
  expect(page.at()).toBe(at);
  // The app closes settings from a page (Prompts' link to Roles): NSH again.
  rt.settingsOpen = false;
  route.levels([]);
  page.flush();
  expect(page.at()).toBe(at);
  // A press later in settings starts from the list's entry again.
  rt.settingsOpen = true;
  route.levels([0]);
  route.levels([1]);
  expect(path(page.href())).toBe("/?o=settings#l1");
});

test("Forward onto a page closed since goes back to the one showing", () => {
  const { page, open, stepped } = settingsSetup();
  open();
  page.press();
  expect(page.at()).toBe(2);
  page.forward();
  page.flush();
  expect(page.at()).toBe(2);
  expect(stepped.count).toBe(1); // the Back's step only
});

test("a reload on a page of settings opens their list, and its entry says so", () => {
  const { page } = setup(`${ORIGIN}/?o=settings#l2`, "reload");
  expect(page.entries.map(path)).toEqual(["/?o=settings"]);
});

test("Back onto an earlier load's page of settings goes on to settings' own entry", () => {
  const { page, rt, route, write, open, stepped } = settingsSetup();
  open();
  // A reload on the tab's page and a page after it; Back reaches the earlier load's entry for the
  // tab's page, which NSH hands over as an `open`.
  page.setUrl(`${ORIGIN}/?o=settings`, "push");
  page.nshGo(-1);
  expect(path(page.href())).toBe("/?o=settings#l1");
  route.moved(page.href(), "open");
  page.flush();
  expect(page.at()).toBe(2);
  expect(path(page.href())).toBe("/?o=settings");
  expect(stepped.count).toBe(0);
  expect(rt.settingsOpen).toBe(true);
  write();
  expect(path(route.address())).toBe("/?o=settings");
});

test("an earlier load's entry handed over after a reload opens what it names", () => {
  const { rt, route } = setup(`${ORIGIN}/`, "reload");
  route.moved(`${ORIGIN}/?s=${B}`, "open");
  route.applySession(route.url());
  expect(rt.selected).toEqual([B]);
  expect(route.stack).toEqual([`?s=${B}`]);
});

test("a page over the roster has an address of its own", () => {
  const { page, rt, write } = setup();
  rt.applyOverlay({ kind: "usage" });
  write();
  expect(path(page.href())).toBe("/?o=usage");
  page.press();
  expect(rt.listPage).toBe(null);
});

test("a file picked in the workspace stays while the snapshot moves: the page's address never names it", () => {
  const { rt, route, write } = setup();
  const applied: UrlOverlay[] = [];
  const apply = rt.applyOverlay;
  rt.applyOverlay = (overlay) => {
    applied.push(overlay);
    apply(overlay);
    rt.workspaceOpen = overlay.kind === "workspace";
    if (overlay.kind === "workspace") rt.workspaceSelected = overlay.selected ?? "";
  };
  // A link to the workspace opens it.
  route.applyOverlay(new URL(`${ORIGIN}/?o=workspace`));
  expect(applied).toEqual([{ kind: "workspace", selected: null }]);
  applied.length = 0;
  write();
  expect(path(route.address())).toBe("/?o=workspace");
  // A file pressed in it: the address stays as it was.
  rt.workspaceSelected = "notes.md";
  write();
  expect(path(route.address())).toBe("/?o=workspace");
  // A conversation moved on the Mac: the effect that applies the address runs again, and the file stays.
  rt.snapshot = { ...rt.snapshot, sessions: [...rt.snapshot.sessions] };
  route.applyOverlay(route.url());
  expect(applied).toEqual([]);
  expect(rt.workspaceSelected).toBe("notes.md");
});

test("a file no attachment backs gets an entry under the press that opens it: Back closes it writing nothing, the next Back the conversation", () => {
  const { page, rt, route, write } = setup();
  rt.selectedId = A;
  write();
  // A path pressed in a message: its stand-in's id holds the path, which the address never names.
  rt.previewAttachmentId = "virtual-preview-out/report.md";
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`, `/?s=${A}&a=file`]);
  // Another such file opened in its place: no entry of its own.
  rt.previewAttachmentId = "virtual-preview-out/other.md";
  write();
  expect(page.entries.length).toBe(4);
  // Back: the file closes, the conversation stays, and nothing is written (a push with no press
  // would have Chrome's Back pass over the page's entries).
  page.press();
  expect(rt.previewAttachmentId).toBe(null);
  expect(rt.selectedId).toBe(A);
  write();
  expect(page.entries.length).toBe(4);
  expect(path(route.address())).toBe(`/?s=${A}`);
  page.press();
  expect(rt.selectedId).toBe(null);
  // A reload at the file's entry opens nothing of it.
  const reloaded = setup(`${ORIGIN}/?s=${A}&a=file`, "reload");
  expect(reloaded.rt.previewAttachmentId).toBe(null);
});

test("Git page drill-down: leaving directly steps back over its level, and Back from preview restores the level", () => {
  const { page, rt, route, write } = setup();
  rt.selectedId = A;
  write();
  rt.gitOpen = true;
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`, `/?s=${A}&o=git`]);

  let detailOpen = false;
  const syncLevel = () =>
    route.levels(
      detailOpen
        ? [{ key: "git-changes", depth: 1, inModal: false, stepOut: () => { detailOpen = false; syncLevel(); } }]
        : [],
    );
  route.stepIn(() => {
    detailOpen = true;
    syncLevel();
  });
  page.flush();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", `/?s=${A}`, `/?s=${A}&o=git`, `/?s=${A}&o=git#l1`]);

  // Open a file preview directly over the diff level (`#l1`).
  rt.previewAttachmentId = "virtual-preview-src/app.ts";
  write();
  expect(page.entries.map(path)).toEqual([
    `/${FLOOR}`,
    "/",
    `/?s=${A}`,
    `/?s=${A}&o=git`,
    `/?s=${A}&o=git#l1`,
    `/?s=${A}&o=git&a=file`,
  ]);
  // First Back closes preview and returns to `#l1`; second Back steps out of `#l1` to file list.
  page.press();
  expect(rt.previewAttachmentId).toBe(null);
  expect(rt.gitOpen).toBe(true);
  expect(detailOpen).toBe(true);
  page.press();
  expect(detailOpen).toBe(false);
  expect(rt.gitOpen).toBe(true);
  expect(page.at()).toBe(3);

  // Drill in again, then leave Git directly (e.g. "Quote to composer" returning to chat).
  route.stepIn(() => {
    detailOpen = true;
    syncLevel();
  });
  page.flush();
  expect(page.at()).toBe(4);
  rt.gitOpen = false;
  write();
  detailOpen = false;
  syncLevel();
  page.flush();
  expect(page.at()).toBe(2);
  expect(path(route.address())).toBe(`/?s=${A}`);
  expect(rt.gitOpen).toBe(false);
  expect(rt.selectedId).toBe(A);
});

test("livepages list page: opening a live page pushes `a=file`, Back returns to the list, next Back to the roster", () => {
  const { page, rt, route, write } = setup();
  rt.listPage = "livepages";
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", "/?o=livepages"]);

  rt.previewAttachmentId = "virtual-preview-reports/board.page.json";
  write();
  expect(page.entries.map(path)).toEqual([`/${FLOOR}`, "/", "/?o=livepages", "/?o=livepages&a=file"]);

  page.press();
  expect(rt.previewAttachmentId).toBe(null);
  expect(rt.listPage).toBe("livepages");
  write();
  expect(path(route.address())).toBe("/?o=livepages");

  page.press();
  expect(rt.listPage).toBe(null);
  expect(path(route.address())).toBe("/");
});

test("mail thread deep-link (`/?o=mail&k=<id>`): seeds thread directly, Back steps to mail list then roster", () => {
  let rtRef: FakeRuntime | null = null;
  const { page, rt, route, write } = setup(`${ORIGIN}/?o=mail&k=thr_1`, "navigate", {
    backFromFloor() {
      if (rtRef!.mailThreadId) {
        rtRef!.mailThreadId = null;
        return true;
      }
      if (rtRef!.mailOpen) {
        rtRef!.mailOpen = false;
        return true;
      }
      return false;
    },
  });
  rtRef = rt;
  expect(rt.mailOpen).toBe(true);
  expect(rt.mailThreadId).toBe("thr_1");
  write();
  expect(path(route.address())).toBe("/?o=mail&k=thr_1");

  // Back from deep-linked thread hits the floor and steps out to the Mail list (`/?o=mail`).
  page.press();
  expect(rt.mailOpen).toBe(true);
  expect(rt.mailThreadId).toBe(null);
  expect(path(route.address())).toBe("/?o=mail");

  // Opening a thread from the list pushes `/?o=mail&k=thr_2`; Back returns to `/?o=mail`.
  rt.mailThreadId = "thr_2";
  write();
  expect(path(route.address())).toBe("/?o=mail&k=thr_2");
  // Switching to another thread replaces the current entry instead of stacking.
  rt.mailThreadId = "thr_3";
  write();
  expect(path(route.address())).toBe("/?o=mail&k=thr_3");
  expect(page.entries.map(path).slice(-2)).toEqual(["/?o=mail", "/?o=mail&k=thr_3"]);

  page.press();
  expect(rt.mailOpen).toBe(true);
  expect(rt.mailThreadId).toBe(null);
  expect(path(route.address())).toBe("/?o=mail");

  // Next Back closes Mail to the roster.
  page.press();
  expect(rt.mailOpen).toBe(false);
  expect(path(route.address())).toBe("/");
});
