/**
 * The terminal draws in the app's palette (`palette.rs`), follows the appearance and interface
 * profile tokens (`--ink`, `--pane`), and leaves its ground to its parent so glass cards show
 * through.
 */
import { expect, test } from "nsh/test";
import { openStory } from "./fixture";

test("the terminal draws in the app's palette, follows appearance and custom tokens, and leaves its ground transparent", async () => {
  const app = await openStory("terminal-palette", { colorScheme: "light" });
  await app.waitFor("text:red");
  expect(app.spanStyle("text:red").color).toBe("#c62828ff");
  expect(app.spanStyle("text:plain").color).toBe("#121c20ff");
  // Inverse with no colours: the palette's ground as its text.
  expect(app.spanStyle("text:inverse").color).toBe("#ffffffff");
  // RuntimeTerminals paints no opaque ground of its own, so a glass card behind it shows through.
  expect(app.viewStyle("id:runtime-terminals").backgroundColor ?? "transparent").toMatch(/^(transparent|#00000000)$/);
  expect(app.viewStyle("id:palette-shell").backgroundColor).toBe("#ffffffff");

  await app.setColorScheme("dark");
  await app.waitUntil(() => app.spanStyle("text:red").color === "#ef6b6bff");
  expect(app.spanStyle("text:plain").color).toBe("#eef2f3ff");
  expect(app.spanStyle("text:inverse").color).toBe("#192125ff");
  expect(app.viewStyle("id:palette-shell").backgroundColor).toBe("#192125ff");

  // Custom interface tokens (--ink, --pane) recolour plain text, inverse cells and the ground live.
  await app.press("id:apply-custom");
  await app.waitUntil(() => app.spanStyle("text:plain").color === "#d4e4ffff");
  expect(app.spanStyle("text:inverse").color).toBe("#0a0c10ff");
  expect(app.spanStyle("text:red").color).toBe("#ef6b6bff");
  expect(app.viewStyle("id:palette-shell").backgroundColor).toBe("#0a0c10ff");

  await app.setColorScheme("light");
  await app.waitUntil(() => app.spanStyle("text:plain").color === "#3b2f2fff");
  expect(app.spanStyle("text:inverse").color).toBe("#fdf6e3ff");
  expect(app.spanStyle("text:red").color).toBe("#c62828ff");
  expect(app.viewStyle("id:palette-shell").backgroundColor).toBe("#fdf6e3ff");

  // A dark custom --pane while the window is light switches ANSI colours to the dark palette.
  await app.press("id:apply-inverted");
  await app.waitUntil(() => app.spanStyle("text:plain").color === "#c0caf5ff");
  expect(app.spanStyle("text:inverse").color).toBe("#1a1b26ff");
  expect(app.spanStyle("text:red").color).toBe("#ef6b6bff");

  await app.press("id:reset-theme");
  await app.waitUntil(() => app.spanStyle("text:plain").color === "#121c20ff");
});
