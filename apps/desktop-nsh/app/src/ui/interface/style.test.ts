import "../../platform/install";
import { afterEach, describe, expect, test } from "nsh/test";
import { emptyInterfaceProfile } from "@real-bot/protocol";
import { setInterfaceStyle } from "../../m/interface/style.svelte.ts";
import { chatColumnStyle, chatColumnWidth } from "../chat/chat-width";
import { shadow } from "../styles";
import { SHADOWS } from "../shadows.generated";
import { stylesNotTaken } from "./look";
import { APP_THEME, styleVars, themeWith } from "./theme";

afterEach(() => {
  setInterfaceStyle({});
});

describe("the style layer (ADR 0117 decision 7)", () => {
  test("corners scale the radius tokens and NSH's own, leaving pills and circles; no style is the app's theme", () => {
    expect(styleVars(undefined, "macos")).toEqual({ theme: {}, light: {} });
    expect(JSON.stringify(themeWith([], {}))).toBe(JSON.stringify(APP_THEME));
    const sharp = themeWith([], { radius: "sharp" }).cssVars;
    const round = themeWith([], { radius: "round" }).cssVars;
    const app = APP_THEME.cssVars;
    expect(sharp.theme.radius).toBe("4px");
    expect(round.theme.radius).toBe("15px");
    for (const name of ["radius-xs", "radius-sm", "radius-control", "radius-md", "radius-lg", "radius-bubble", "radius-xl"]) {
      expect(parseFloat(sharp.light[name]!)).toBeLessThan(parseFloat(app.light[name]!));
      expect(parseFloat(round.light[name]!)).toBeGreaterThan(parseFloat(app.light[name]!));
    }
    expect(sharp.light["radius-full"]).toBe(app.light["radius-full"]);
    expect(round.light["radius-ball"]).toBe(app.light["radius-ball"]);
  });

  test("a token you set by name wins over the style's corner", () => {
    const file = themeWith([{ look: "light", name: "radius-md", value: "11px", from: "light:--radius-md" }], { radius: "round" });
    expect(file.cssVars.light["radius-md"]).toBe("11px");
    expect(file.cssVars.light["radius-lg"]).toBe("21px");
  });

  test("the font is the system's own cut on Apple's platforms, and said not to take elsewhere", () => {
    expect(styleVars({ font: "serif" }, "macos").theme["font-sans"]).toBe(".AppleSystemUIFontSerif");
    expect(styleVars({ font: "rounded" }, "ios").theme["font-sans"]).toBe("ui-rounded");
    expect(styleVars({ font: "serif" }, "windows").theme).toEqual({});
    const profile = { ...emptyInterfaceProfile(), style: { font: "rounded" as const } };
    expect(stylesNotTaken(profile, true, "macos")).toEqual([]);
    expect(stylesNotTaken(profile, true, "linux")).toEqual(["style.font: rounded (not on this platform)"]);
    expect(stylesNotTaken(profile, false, "linux")).toEqual([]);
  });

  test("flat turns shadows into edges, but keeps the ones that show state", () => {
    const light = SHADOWS.light;
    setInterfaceStyle({ elevation: "flat" });
    expect(shadow("xs")).toBe(light["pane-flat"]);
    expect(shadow("raised")).toBe(light["pane-flat"]);
    expect(shadow("menu")).toBe(light["pane-flat"].replace("0.5px", "1px"));
    for (const kept of ["focus-ring", "drag", "pane", "pane-flat", "pane-lift"] as const) expect(shadow(kept)).toBe(light[kept]);
    setInterfaceStyle({});
    expect(shadow("menu")).toBe(light.menu);
  });

  test("the conversation's width moves from the app's own, or lets go", () => {
    expect(chatColumnWidth(800)).toBe(800);
    setInterfaceStyle({ chat_width: "narrow" });
    expect(chatColumnWidth(760)).toBe(640);
    setInterfaceStyle({ chat_width: "wide" });
    expect(chatColumnStyle(800)).toEqual({ maxWidth: 1040 });
    setInterfaceStyle({ chat_width: "full" });
    expect(chatColumnWidth(800)).toBeNull();
    expect(chatColumnStyle(800)).toEqual({});
  });
});
