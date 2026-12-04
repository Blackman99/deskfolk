import { expect, test } from "nsh/test";
import { shellWindow } from "./app-window";

const window = {
  title: "Deskfolk Dev",
  titleBar: { style: "hidden" },
  backdrop: "sidebar",
  minSize: { width: 800, height: 600 },
  defaultSize: { width: 1100, height: 760 },
  activate: false,
  defaultPosition: { x: 10, y: 20 },
};

test("in the Mac shell the root opens the window the shell asks for, as the app's main", () => {
  expect(shellWindow("macos", { origin: "http://127.0.0.1:1", window })).toEqual({ ...window, id: "main" });
});

test("elsewhere, and with no window asked for, the root is the app as it is", () => {
  for (const os of ["windows", "linux", "web", "ios"]) expect(shellWindow(os, { window })).toBeNull();
  expect(shellWindow("macos", null)).toBeNull();
  expect(shellWindow("macos", {})).toBeNull();
  expect(shellWindow("macos", { window: "main" })).toBeNull();
  expect(shellWindow("macos", { window: [window] })).toBeNull();
});

test("the window's id is the app's own, whatever the shell sends", () => {
  expect(shellWindow("macos", { window: { ...window, id: "other" } })?.id).toBe("main");
});
