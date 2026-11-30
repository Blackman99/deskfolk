/**
 * The name the app's window goes by in the taskbar, Alt+Tab, Task Manager, the Window menu and to
 * screen readers. On NSH's window model the shell's launch options (with their title) configure the
 * engine's host, a window that never shows; the window the app renders in is the engine's own and
 * had no title, so on Windows it went by no name at all (ADR 0107 addendum 74). The app names it
 * itself as its root renders (`keepAppWindow`): `Deskfolk`, or `Deskfolk Dev` for a development
 * build, as the shell names the host window.
 */
import { appInfo } from "nsh";
import type { WindowRef } from "nsh/desktop";

export function appWindowTitle(info: { development: boolean } = appInfo()): string {
  return info.development ? "Deskfolk Dev" : "Deskfolk";
}

export function titleAppWindow(window: Pick<WindowRef, "set">): void {
  window.set({ title: appWindowTitle() });
}
