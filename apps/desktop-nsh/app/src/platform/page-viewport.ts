/**
 * Keeps the web app's `#app` container aligned with `visualViewport` when a mobile browser's soft
 * keyboard opens without shrinking the layout viewport (iOS Safari, older WebViews, or a local web
 * build without `interactive-widget=resizes-content`).
 *
 * Without this, tapping the bottom chat composer makes the browser pan `visualViewport` down
 * (`offsetTop > 0`) to keep the focused field above the keyboard, pushing the fixed `#app` container
 * — and its top bar (`ChatHeader`) — off the top of the screen.
 *
 * On browsers that honor `interactive-widget=resizes-content` (Android Chrome 108+, Firefox
 * Android), the layout viewport shrinks natively with `offsetTop === 0`, so this leaves `#app`'s
 * inline styles untouched and only tracks whether the soft keyboard is open so docked composer
 * padding and the terminal's keyboard button stay accurate.
 *
 * The app runs inside a hidden same-origin `about:blank` frame of the host page (ADR 0107, Phase
 * 1c), so we resolve the parent page's `window`, `document` and `visualViewport` the same way
 * `page-service-worker.ts` and `page-route-install.ts` do.
 */

export type ViewportStyle = {
  top: string;
  bottom: string;
  height: string;
};

export type ViewportElement = {
  style: ViewportStyle;
};

export type FocusableElement = {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  isConnected?: boolean;
};

export type VisualViewportLike = {
  width: number;
  height: number;
  offsetTop: number;
  scale: number;
  addEventListener(type: "resize" | "scroll", listener: () => void): void;
  removeEventListener(type: "resize" | "scroll", listener: () => void): void;
};

export type PageDocumentLike = {
  activeElement?: FocusableElement | null;
  documentElement?: { clientHeight?: number } | null;
  getElementById(id: string): ViewportElement | null;
  addEventListener(type: "focusin" | "focusout", listener: (event?: { relatedTarget?: unknown }) => void): void;
  removeEventListener(type: "focusin" | "focusout", listener: (event?: { relatedTarget?: unknown }) => void): void;
};

export type PageWindowLike = {
  parent?: PageWindowLike | null;
  document?: PageDocumentLike;
  visualViewport?: VisualViewportLike | null;
  innerHeight?: number;
  scrollY?: number;
  scrollTo?(x: number, y: number): void;
  addEventListener?(type: "resize", listener: () => void): void;
  removeEventListener?(type: "resize", listener: () => void): void;
};

/** Minimum height drop (CSS px) treated as a soft keyboard rather than browser chrome resizing. */
export const SOFT_KEYBOARD_MIN_DROP = 100;

const NON_TEXT_INPUT_TYPES = /^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/i;

/** Whether `el` is a text field the browser would raise a soft keyboard for (matches NSH's `typing`). */
export function isEditableElement(el: unknown): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as FocusableElement;
  if (node.isConnected === false) return false;
  if (node.isContentEditable) return true;
  const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUT_TYPES.test(node.type ?? "text");
  return false;
}

/** Resolves the host page window around the app's hidden iframe, or null when not in a browser DOM. */
export function hostPageWindow(realm: PageWindowLike = globalThis as unknown as PageWindowLike): PageWindowLike | null {
  try {
    if (realm.parent && realm.parent !== realm && realm.parent.document) return realm.parent;
  } catch {
    // Cross-origin parent: fall back to the current realm.
  }
  return realm.document ? realm : null;
}

export type PageViewportHandle = {
  sync(): void;
  keyboardOpen(): boolean;
  dispose(): void;
};

/**
 * Installs visual-viewport syncing on `#app` in `realm`'s host page. Safe no-op outside a browser
 * page (native desktop builds, headless UI tests).
 */
export function installPageViewport(options: {
  realm?: PageWindowLike;
  /** True on non-touch desktop environments: never reports a soft keyboard from window resizes. */
  isDesktop?: () => boolean;
  onKeyboardChange?: (open: boolean) => void;
} = {}): PageViewportHandle {
  const noop: PageViewportHandle = { sync() {}, keyboardOpen: () => false, dispose() {} };
  const page = hostPageWindow(options.realm);
  const doc = page?.document;
  const vv = page?.visualViewport;
  const app = doc?.getElementById("app") ?? null;
  if (!page || !doc || !vv || !app) return noop;

  const isDesktop = options.isDesktop ?? (() => false);
  let fitted = false;
  let lastTop = "";
  let lastHeight = "";
  let kbOpen = false;
  let restingWidth = Math.round(vv.width);
  let restingHeight = vv.height;
  let focused = isEditableElement(doc.activeElement);

  const reportKeyboard = (next: boolean) => {
    if (next === kbOpen) return;
    kbOpen = next;
    options.onKeyboardChange?.(next);
  };

  const resetStyle = () => {
    if (!fitted) return;
    fitted = false;
    lastTop = "";
    lastHeight = "";
    app.style.top = "";
    app.style.bottom = "";
    app.style.height = "";
  };

  const sync = () => {
    const scale = Number.isFinite(vv.scale) ? vv.scale : 1;
    const width = Math.round(vv.width);
    const visualHeight = vv.height;
    const offsetTop = vv.offsetTop;
    const layoutHeight = doc.documentElement?.clientHeight || page.innerHeight || visualHeight;

    // Pinch-zoomed: leave `#app` alone so the browser can pan the zoomed view normally.
    if (scale > 1.01) {
      resetStyle();
      reportKeyboard(false);
      return;
    }

    // Orientation or horizontal resize resets the resting baseline height for this width.
    if (Math.abs(width - restingWidth) > 2) {
      restingWidth = width;
      restingHeight = visualHeight;
    }

    const visualGap = layoutHeight - visualHeight;
    // Only override `#app`'s `inset: 0` when the visual viewport is shrunk by a soft keyboard
    // (`>= SOFT_KEYBOARD_MIN_DROP`) or panned (`offsetTop > 0.5`). Small non-keyboard gaps (e.g. a
    // ~24px Android Chrome edge-to-edge bottom chin or subpixel rounding) must leave `#app` pinned
    // to `inset: 0` so it never pulls short of the bottom edge or zeroes out `safeArea().bottom`.
    const shrunk = visualGap >= SOFT_KEYBOARD_MIN_DROP;
    const shifted = offsetTop > 0.5;

    if (!shrunk && !shifted) {
      resetStyle();
    } else {
      const top = `${Math.max(0, Math.round(offsetTop))}px`;
      const height = `${Math.max(0, Math.round(visualHeight))}px`;
      if (!fitted || top !== lastTop || height !== lastHeight) {
        fitted = true;
        lastTop = top;
        lastHeight = height;
        app.style.top = top;
        app.style.bottom = "auto";
        app.style.height = height;
      }
      if ((page.scrollY ?? 0) > 0) page.scrollTo?.(0, 0);
    }

    // Update the resting height whenever no keyboard is compressing the viewport (tracks split-screen
    // resizes and mobile browser address-bar show/hide cleanly).
    if (!focused && !shrunk) {
      restingHeight = visualHeight;
    } else if (visualHeight > restingHeight) {
      restingHeight = visualHeight;
    }

    // Detect soft keyboard in both `resizes-visual` (visualGap) and `resizes-content` (resting drop
    // while a text field holds focus on a touch device).
    const nextKb =
      !isDesktop() &&
      (visualGap >= SOFT_KEYBOARD_MIN_DROP || (focused && restingHeight - visualHeight >= SOFT_KEYBOARD_MIN_DROP));
    reportKeyboard(nextKb);
  };

  const onFocusIn = () => {
    focused = isEditableElement(doc.activeElement);
    sync();
  };
  const onFocusOut = (event?: { relatedTarget?: unknown }) => {
    focused = isEditableElement(event?.relatedTarget);
    sync();
  };

  vv.addEventListener("resize", sync);
  vv.addEventListener("scroll", sync);
  page.addEventListener?.("resize", sync);
  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("focusout", onFocusOut);
  sync();

  return {
    sync,
    keyboardOpen: () => kbOpen,
    dispose() {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
      page.removeEventListener?.("resize", sync);
      doc.removeEventListener("focusin", onFocusIn);
      doc.removeEventListener("focusout", onFocusOut);
      resetStyle();
      reportKeyboard(false);
    },
  };
}
