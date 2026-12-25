import { describe, expect, test } from "bun:test";
import { MAIL_PROVIDER_PRESET_IDS } from "@real-bot/protocol";
import { MAIL_PROVIDER_GLYPHS, MAIL_PROVIDER_TILES, mailProviderLogoUri } from "./mail-provider-glyphs";

describe("mail provider brand logos", () => {
  test("every built-in mail provider preset has a tile and valid pure-vector SVG data URI", () => {
    for (const id of MAIL_PROVIDER_PRESET_IDS) {
      expect(MAIL_PROVIDER_TILES[id]).toBeDefined();
      expect(MAIL_PROVIDER_GLYPHS[id]).toBeDefined();

      const uri = mailProviderLogoUri(id, "#123456", 18);
      expect(uri.startsWith("data:image/svg+xml,")).toBe(true);

      const svg = decodeURIComponent(uri.slice("data:image/svg+xml,".length));
      // Exactly one xmlns (WebKit refuses duplicate xmlns attributes).
      expect(svg.match(/\bxmlns=/g)?.length).toBe(1);
      // No <text> elements so rendering never depends on system fonts.
      expect(svg).not.toContain("<text");
      // All currentColor placeholders resolved.
      expect(svg).not.toContain("currentColor");
      expect(svg).toContain('width="18"');
      expect(svg).toContain('height="18"');
    }
  });
});
