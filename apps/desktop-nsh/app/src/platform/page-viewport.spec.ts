import { describe, expect, test } from "bun:test";
import { installPageViewport, isEditableElement, type FocusableElement, type PageWindowLike, type ViewportStyle } from "./page-viewport";

function fakeHost(init: { width: number; height: number; layoutHeight?: number }) {
  const style: ViewportStyle = { top: "", bottom: "", height: "" };
  const vvListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();
  const docListeners = new Map<string, Set<(event?: { relatedTarget?: unknown }) => void>>();
  const scrollCalls: Array<[number, number]> = [];

  const vv = {
    width: init.width,
    height: init.height,
    offsetTop: 0,
    scale: 1,
    addEventListener(type: "resize" | "scroll", fn: () => void) {
      let set = vvListeners.get(type);
      if (!set) vvListeners.set(type, (set = new Set()));
      set.add(fn);
    },
    removeEventListener(type: "resize" | "scroll", fn: () => void) {
      vvListeners.get(type)?.delete(fn);
    },
  };

  const docEl = { clientHeight: init.layoutHeight ?? init.height };
  const doc = {
    activeElement: null as FocusableElement | null,
    documentElement: docEl,
    getElementById(id: string) {
      return id === "app" ? { style } : null;
    },
    addEventListener(type: "focusin" | "focusout", fn: (event?: { relatedTarget?: unknown }) => void) {
      let set = docListeners.get(type);
      if (!set) docListeners.set(type, (set = new Set()));
      set.add(fn);
    },
    removeEventListener(type: "focusin" | "focusout", fn: (event?: { relatedTarget?: unknown }) => void) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const page: PageWindowLike = {
    document: doc,
    visualViewport: vv,
    innerHeight: init.layoutHeight ?? init.height,
    scrollY: 0,
    scrollTo(x: number, y: number) {
      scrollCalls.push([x, y]);
      page.scrollY = y;
    },
    addEventListener(type: "resize", fn: () => void) {
      let set = winListeners.get(type);
      if (!set) winListeners.set(type, (set = new Set()));
      set.add(fn);
    },
    removeEventListener(type: "resize", fn: () => void) {
      winListeners.get(type)?.delete(fn);
    },
  };

  // App code runs inside a hidden child iframe whose `parent` is the real page.
  const realm: PageWindowLike = { parent: page };

  return {
    realm,
    page,
    doc,
    docEl,
    vv,
    style,
    scrollCalls,
    emitVv(type: "resize" | "scroll") {
      for (const fn of vvListeners.get(type) ?? []) fn();
    },
    emitWinResize() {
      for (const fn of winListeners.get("resize") ?? []) fn();
    },
    focus(el: FocusableElement | null) {
      doc.activeElement = el;
      for (const fn of docListeners.get("focusin") ?? []) fn();
    },
    blur(next: FocusableElement | null = null) {
      doc.activeElement = next;
      for (const fn of docListeners.get("focusout") ?? []) fn({ relatedTarget: next });
    },
    listenerCounts() {
      const count = (m: Map<string, Set<unknown>>) => [...m.values()].reduce((sum, s) => sum + s.size, 0);
      return count(vvListeners) + count(winListeners) + count(docListeners);
    },
  };
}

describe("page-viewport", () => {
  test("recognizes editable DOM elements", () => {
    expect(isEditableElement({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isEditableElement({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "button" })).toBe(false);
    expect(isEditableElement({ tagName: "DIV", isContentEditable: false })).toBe(false);
    expect(isEditableElement({ tagName: "TEXTAREA", isConnected: false })).toBe(false);
    expect(isEditableElement(null)).toBe(false);
  });

  test("fits #app to visualViewport when soft keyboard opens without shrinking layout viewport (iOS Safari / resizes-visual)", () => {
    const h = fakeHost({ width: 390, height: 844 });
    const changes: boolean[] = [];
    const handle = installPageViewport({ realm: h.realm, onKeyboardChange: (open) => changes.push(open) });

    // At rest: `#app` keeps its native `position: fixed; inset: 0`.
    expect(h.style).toEqual({ top: "", bottom: "", height: "" });
    expect(handle.keyboardOpen()).toBe(false);

    // Soft keyboard (300px) opens; browser keeps layoutHeight at 844 and pans visualViewport down by 300px.
    h.focus({ tagName: "TEXTAREA" });
    h.vv.height = 544;
    h.vv.offsetTop = 300;
    h.page.scrollY = 300;
    h.emitVv("resize");

    expect(h.style).toEqual({ top: "300px", bottom: "auto", height: "544px" });
    expect(h.scrollCalls).toEqual([[0, 0]]);
    expect(handle.keyboardOpen()).toBe(true);
    expect(changes).toEqual([true]);

    // After scrollTo(0, 0) lands, visualViewport.offsetTop returns to 0 while keyboard stays open.
    h.vv.offsetTop = 0;
    h.emitVv("scroll");
    expect(h.style).toEqual({ top: "0px", bottom: "auto", height: "544px" });
    expect(handle.keyboardOpen()).toBe(true);

    // Soft keyboard closes: `#app` clears inline overrides and restores `inset: 0`.
    h.vv.height = 844;
    h.vv.offsetTop = 0;
    h.blur();
    h.emitVv("resize");

    expect(h.style).toEqual({ top: "", bottom: "", height: "" });
    expect(handle.keyboardOpen()).toBe(false);
    expect(changes).toEqual([true, false]);

    handle.dispose();
    expect(h.listenerCounts()).toBe(0);
  });

  test("leaves #app untouched under interactive-widget=resizes-content (Android Chrome) while still tracking keyboard state", () => {
    const h = fakeHost({ width: 412, height: 915 });
    const handle = installPageViewport({ realm: h.realm });

    // User focuses composer and Chrome shrinks BOTH layout and visual viewports to 595px with offsetTop=0.
    h.focus({ tagName: "DIV", isContentEditable: true });
    h.docEl.clientHeight = 595;
    h.page.innerHeight = 595;
    h.vv.height = 595;
    h.vv.offsetTop = 0;
    h.emitVv("resize");

    expect(h.style).toEqual({ top: "", bottom: "", height: "" });
    expect(handle.keyboardOpen()).toBe(true);

    // Keyboard dismisses while input stays focused (e.g. Android Back button): height returns to 915.
    h.docEl.clientHeight = 915;
    h.page.innerHeight = 915;
    h.vv.height = 915;
    h.emitVv("resize");

    expect(h.style).toEqual({ top: "", bottom: "", height: "" });
    expect(handle.keyboardOpen()).toBe(false);

    handle.dispose();
  });

  test("does not mistake orientation change, desktop window resize, or pinch-zoom for a soft keyboard", () => {
    const h = fakeHost({ width: 390, height: 844 });
    let desktop = false;
    const handle = installPageViewport({ realm: h.realm, isDesktop: () => desktop });

    // Rotate portrait -> landscape while focused: width changes, so resting baseline resets.
    h.focus({ tagName: "TEXTAREA" });
    h.vv.width = 844;
    h.vv.height = 390;
    h.docEl.clientHeight = 390;
    h.emitVv("resize");
    expect(handle.keyboardOpen()).toBe(false);
    expect(h.style).toEqual({ top: "", bottom: "", height: "" });

    // Pinch-zoom in while keyboard was fitted: restores `#app` style so user can pan zoomed page.
    h.vv.width = 390;
    h.vv.height = 844;
    h.docEl.clientHeight = 844;
    h.emitVv("resize");

    h.vv.height = 544;
    h.vv.offsetTop = 200;
    h.emitVv("resize");
    expect(h.style.height).toBe("544px");

    h.vv.scale = 1.5;
    h.emitVv("resize");
    expect(h.style).toEqual({ top: "", bottom: "", height: "" });
    expect(handle.keyboardOpen()).toBe(false);

    // Desktop browser resizing shorter while focused never reports a soft keyboard.
    desktop = true;
    h.vv.scale = 1;
    h.vv.offsetTop = 0;
    h.vv.height = 844;
    h.docEl.clientHeight = 844;
    h.emitVv("resize");

    h.vv.height = 500;
    h.docEl.clientHeight = 500;
    h.emitWinResize();
    expect(handle.keyboardOpen()).toBe(false);

    handle.dispose();
  });

  test("ignores small non-keyboard visual/layout gaps (e.g. Android edge-to-edge bottom chin)", () => {
    const h = fakeHost({ width: 448, height: 923, layoutHeight: 947 });
    const handle = installPageViewport({ realm: h.realm });

    expect(h.style).toEqual({ top: "", bottom: "", height: "" });
    expect(handle.keyboardOpen()).toBe(false);

    handle.dispose();
  });
});
