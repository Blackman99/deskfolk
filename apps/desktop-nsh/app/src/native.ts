/**
 * The shell's own native components (apps/desktop-nsh/native/*), registered on every window's
 * view before the bundle loads. They reach the runtime with the shell's own address and token, so
 * no secret crosses as a prop.
 */
import { nativeComponent } from "nsh";

export const Terminal = nativeComponent<
  { terminalId: string; fontSize?: number; dark?: boolean },
  { exit: { code: number | null }; error: { message: string }; size: { rows: number; cols: number } }
>("deskfolk.terminal", {
  props: ["terminalId", "fontSize", "dark"],
  events: ["exit", "error", "size"],
});

export const Pdf = nativeComponent<
  { path: string; background?: string },
  { loaded: { pages: number; firstLine: string }; error: { message: string } }
>("deskfolk.pdf", {
  props: ["path", "background"],
  events: ["loaded", "error"],
});

export type NativeWebStateEvent = {
  url: string;
  title: string;
  loading: boolean;
  progress: number;
  canGoBack: boolean;
  canGoForward: boolean;
  secure: boolean;
};

export type NativeWebDownloadEvent = {
  state: "started" | "finished" | "failed";
  filename: string;
  path?: string;
  message?: string;
};

export const NativeWeb = nativeComponent<
  { src?: string; active?: boolean; dark?: boolean; userAgent?: string },
  {
    state: NativeWebStateEvent;
    favicon: { url: string };
    hover: { url: string };
    newTab: { url: string; background: boolean };
    zoom: { level: number };
    findResult: { found: boolean; activeMatch: number; totalMatches: number };
    download: NativeWebDownloadEvent;
    error: { message: string; code?: string };
  }
>("deskfolk.web", {
  props: ["src", "active", "dark", "userAgent"],
  events: ["state", "favicon", "hover", "newTab", "zoom", "findResult", "download", "error"],
});
