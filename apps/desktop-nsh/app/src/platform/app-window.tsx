/**
 * The Mac shell's window, made by the app. Since NSH 0.8 an embedded view mounts a plain root in
 * itself rather than in an implicit `main` window of its own (longbridge/nsh#3514), and the Mac
 * shell's view never shows: the shell finds the window NSH makes and gives it its title bar, its
 * material, its place and its size memory (`host/src/window.rs`). So there the root is a
 * `<Window>`, opened as the shell says in `host.params.window` (its title, the hidden title bar, the
 * sidebar's material, its sizes and place, whether it takes the keyboard as it shows), which NSH
 * makes a window of its own, as it made the implicit one before.
 *
 * Everywhere else the root is the app as it is: Windows and Linux run NSH's own runner, whose root
 * still opens the implicit window (`win.rs`, `gtk.rs`); the web and the headless tests have none.
 */
import { host, platform, type JSX } from "nsh";
import { Window, type WindowOptions } from "nsh/desktop";

/** The window the Mac shell asks for (`params.window`), or `null` where the root needs none. */
export function shellWindow(os: string, params: Record<string, unknown> | null): WindowOptions | null {
  if (os !== "macos" || !params) return null;
  const window = params.window;
  if (!window || typeof window !== "object" || Array.isArray(window)) return null;
  return { ...(window as Partial<WindowOptions>), id: "main" };
}

/** `view` as the app's root: in the Mac shell's window there, as it is elsewhere. */
export function appRoot(view: () => JSX.Element): () => JSX.Element {
  const window = shellWindow(platform.os, host.available() ? (host.params as Record<string, unknown>) : null);
  if (!window) return view;
  return () => <Window {...window}>{view()}</Window>;
}
