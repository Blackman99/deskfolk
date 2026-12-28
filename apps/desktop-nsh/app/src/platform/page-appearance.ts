/**
 * Keeps the host browser page's chrome (`<meta name="theme-color">`, `<meta name="color-scheme">`,
 * and root `html` / `body` background & `color-scheme`) in sync with Deskfolk's active look on the
 * web.
 *
 * NSH's `setColorScheme(look)` only toggles classes on `#app`, leaving the host document's meta
 * tags and root background untouched. On mobile Chrome (e.g. Pixel PWAs / edge-to-edge bottom chin),
 * that leaves a bright white system bar or unpainted strip whenever the app runs in dark mode
 * against a light OS or during viewport transitions.
 */
import { hostPageWindow } from "./page-viewport";

export type PageLook = "light" | "dark" | "system";

/** Matches `theme.json` (`light.pane` / `dark.sidebar-bg`) for status/browser chrome tinting. */
export const LIGHT_THEME_COLOR = "#ffffff";
export const DARK_THEME_COLOR = "#13191c";

/** Matches `theme.json` (`light.pane` / `dark.pane`) for root `html` / `body` behind bottom bars. */
export const LIGHT_SURFACE_COLOR = "#ffffff";
export const DARK_SURFACE_COLOR = "#192125";

type MetaLike = {
  name?: string;
  content?: string;
  media?: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
};

type MediaQueryLike = {
  matches: boolean;
  addEventListener?(type: "change", listener: () => void): void;
  removeEventListener?(type: "change", listener: () => void): void;
};

type AppearanceDocLike = {
  documentElement?: { style: { colorScheme: string; backgroundColor: string } } | null;
  body?: { style: { backgroundColor: string } } | null;
  head?: { appendChild(node: MetaLike): void } | null;
  querySelector?(selector: string): MetaLike | null;
  querySelectorAll?(selector: string): Iterable<MetaLike>;
  createElement?(tag: string): MetaLike;
};

export type AppearanceWindowLike = {
  parent?: AppearanceWindowLike | null;
  document?: AppearanceDocLike;
  matchMedia?(query: string): MediaQueryLike;
};

export type PageAppearanceController = {
  apply(look: PageLook): void;
  dispose(): void;
};

function metaList(doc: AppearanceDocLike, selector: string): MetaLike[] {
  const found = doc.querySelectorAll?.(selector);
  return found ? Array.from(found) : [];
}

function resolveHostWindow(realm?: AppearanceWindowLike): AppearanceWindowLike | null {
  return hostPageWindow(realm as unknown as Parameters<typeof hostPageWindow>[0]) as AppearanceWindowLike | null;
}

/**
 * Creates a controller bound to `realm`'s host page document. Safe no-op outside a browser page
 * (native desktop builds, headless UI tests).
 */
export function createPageAppearance(options: { realm?: AppearanceWindowLike } = {}): PageAppearanceController {
  const page = resolveHostWindow(options.realm);
  const doc = page?.document;
  if (!page || !doc) return { apply() {}, dispose() {} };

  const mql = page.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
  let currentLook: PageLook | null = null;
  let listening = false;

  const paint = (look: PageLook) => {
    const dark = look === "dark" || (look === "system" && Boolean(mql?.matches));
    const surface = dark ? DARK_SURFACE_COLOR : LIGHT_SURFACE_COLOR;
    const themeColor = dark ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
    const scheme = look === "system" ? "light dark" : look;

    if (doc.documentElement?.style) {
      doc.documentElement.style.colorScheme = scheme;
      doc.documentElement.style.backgroundColor = surface;
    }
    if (doc.body?.style) {
      doc.body.style.backgroundColor = surface;
    }

    const schemeMeta = doc.querySelector?.('meta[name="color-scheme"]');
    if (schemeMeta) schemeMeta.setAttribute("content", scheme);

    const themeMetas = metaList(doc, 'meta[name="theme-color"]');
    if (themeMetas.length > 0) {
      for (const meta of themeMetas) {
        if (look === "system") {
          const media = meta.getAttribute("media") ?? meta.media ?? "";
          if (/prefers-color-scheme\s*:\s*dark/i.test(media)) meta.setAttribute("content", DARK_THEME_COLOR);
          else if (/prefers-color-scheme\s*:\s*light/i.test(media)) meta.setAttribute("content", LIGHT_THEME_COLOR);
          else meta.setAttribute("content", themeColor);
        } else {
          // Overwrite every theme-color meta (including media-queried ones) so the tag matching the
          // device's OS scheme immediately adopts the app's explicit light/dark look.
          meta.setAttribute("content", themeColor);
        }
      }
    } else if (doc.createElement && doc.head) {
      const meta = doc.createElement("meta");
      meta.setAttribute("name", "theme-color");
      meta.setAttribute("content", themeColor);
      doc.head.appendChild(meta);
    }
  };

  const onSchemeChange = () => {
    if (currentLook === "system") paint("system");
  };

  return {
    apply(look: PageLook) {
      const changed = look !== currentLook;
      currentLook = look;
      if (look === "system" && mql && !listening) {
        mql.addEventListener?.("change", onSchemeChange);
        listening = true;
      } else if (look !== "system" && mql && listening) {
        mql.removeEventListener?.("change", onSchemeChange);
        listening = false;
      }
      if (changed) paint(look);
    },
    dispose() {
      if (mql && listening) {
        mql.removeEventListener?.("change", onSchemeChange);
        listening = false;
      }
      currentLook = null;
    },
  };
}

let shared: PageAppearanceController | null = null;

/** Applies `look` to the host browser page (idempotent, lazy-initialized). */
export function syncPageAppearance(look: PageLook): void {
  shared ??= createPageAppearance();
  shared.apply(look);
}
