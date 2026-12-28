import { describe, expect, test } from "bun:test";
import {
  createPageAppearance,
  DARK_SURFACE_COLOR,
  DARK_THEME_COLOR,
  LIGHT_SURFACE_COLOR,
  LIGHT_THEME_COLOR,
  type AppearanceWindowLike,
} from "./page-appearance";

type FakeMeta = {
  attrs: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
};

function makeMeta(attrs: Record<string, string>): FakeMeta {
  const store = { ...attrs };
  return {
    attrs: store,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(store, name) ? store[name]! : null;
    },
    setAttribute(name: string, value: string) {
      store[name] = value;
    },
  };
}

function fakeHost(options: { dark?: boolean; withMetas?: boolean } = {}) {
  const metas: FakeMeta[] = options.withMetas === false
    ? []
    : [
        makeMeta({ name: "color-scheme", content: "light dark" }),
        makeMeta({ name: "theme-color", content: "#ffffff", media: "(prefers-color-scheme: light)" }),
        makeMeta({ name: "theme-color", content: "#000000", media: "(prefers-color-scheme: dark)" }),
      ];

  const htmlStyle = { colorScheme: "", backgroundColor: "" };
  const bodyStyle = { backgroundColor: "" };
  const listeners = new Set<() => void>();
  const mql = {
    matches: Boolean(options.dark),
    addEventListener(_type: "change", fn: () => void) {
      listeners.add(fn);
    },
    removeEventListener(_type: "change", fn: () => void) {
      listeners.delete(fn);
    },
  };

  const doc = {
    documentElement: { style: htmlStyle },
    body: { style: bodyStyle },
    head: {
      appendChild(node: unknown) {
        metas.push(node as FakeMeta);
      },
    },
    querySelector(selector: string) {
      if (selector === 'meta[name="color-scheme"]') return metas.find((m) => m.getAttribute("name") === "color-scheme") ?? null;
      return null;
    },
    querySelectorAll(selector: string) {
      if (selector === 'meta[name="theme-color"]') return metas.filter((m) => m.getAttribute("name") === "theme-color");
      return [];
    },
    createElement(_tag: string) {
      return makeMeta({});
    },
  };

  const page: AppearanceWindowLike = {
    document: doc,
    matchMedia: () => mql,
  };
  const realm: AppearanceWindowLike = { parent: page };

  return {
    realm,
    htmlStyle,
    bodyStyle,
    metas,
    mql,
    setSystemDark(next: boolean) {
      mql.matches = next;
      for (const fn of listeners) fn();
    },
    listenerCount: () => listeners.size,
  };
}

describe("page-appearance", () => {
  test("syncs html/body surface, color-scheme, and theme-color meta tags for explicit dark and light looks", () => {
    const h = fakeHost({ dark: false });
    const ctrl = createPageAppearance({ realm: h.realm });

    // User picks dark mode in-app while OS is light: both media-queried theme-color tags take dark.
    ctrl.apply("dark");
    expect(h.htmlStyle).toEqual({ colorScheme: "dark", backgroundColor: DARK_SURFACE_COLOR });
    expect(h.bodyStyle).toEqual({ backgroundColor: DARK_SURFACE_COLOR });
    expect(h.metas[0]!.getAttribute("content")).toBe("dark");
    expect(h.metas[1]!.getAttribute("content")).toBe(DARK_THEME_COLOR);
    expect(h.metas[2]!.getAttribute("content")).toBe(DARK_THEME_COLOR);
    expect(h.listenerCount()).toBe(0);

    // User switches to light mode in-app.
    ctrl.apply("light");
    expect(h.htmlStyle).toEqual({ colorScheme: "light", backgroundColor: LIGHT_SURFACE_COLOR });
    expect(h.bodyStyle).toEqual({ backgroundColor: LIGHT_SURFACE_COLOR });
    expect(h.metas[0]!.getAttribute("content")).toBe("light");
    expect(h.metas[1]!.getAttribute("content")).toBe(LIGHT_THEME_COLOR);
    expect(h.metas[2]!.getAttribute("content")).toBe(LIGHT_THEME_COLOR);

    ctrl.dispose();
  });

  test("restores media-queried theme-color tags and tracks OS dark mode changes in system mode", () => {
    const h = fakeHost({ dark: true });
    const ctrl = createPageAppearance({ realm: h.realm });

    ctrl.apply("system");
    expect(h.htmlStyle).toEqual({ colorScheme: "light dark", backgroundColor: DARK_SURFACE_COLOR });
    expect(h.bodyStyle).toEqual({ backgroundColor: DARK_SURFACE_COLOR });
    expect(h.metas[0]!.getAttribute("content")).toBe("light dark");
    expect(h.metas[1]!.getAttribute("content")).toBe(LIGHT_THEME_COLOR);
    expect(h.metas[2]!.getAttribute("content")).toBe(DARK_THEME_COLOR);
    expect(h.listenerCount()).toBe(1);

    // OS switches to light mode while app follows system.
    h.setSystemDark(false);
    expect(h.htmlStyle).toEqual({ colorScheme: "light dark", backgroundColor: LIGHT_SURFACE_COLOR });
    expect(h.bodyStyle).toEqual({ backgroundColor: LIGHT_SURFACE_COLOR });

    // Switching to an explicit look detaches the matchMedia listener.
    ctrl.apply("dark");
    expect(h.listenerCount()).toBe(0);

    ctrl.dispose();
  });

  test("creates a theme-color meta tag when the host page has none", () => {
    const h = fakeHost({ dark: true, withMetas: false });
    const ctrl = createPageAppearance({ realm: h.realm });

    ctrl.apply("dark");
    expect(h.metas).toHaveLength(1);
    expect(h.metas[0]!.getAttribute("name")).toBe("theme-color");
    expect(h.metas[0]!.getAttribute("content")).toBe(DARK_THEME_COLOR);

    ctrl.dispose();
  });
});
