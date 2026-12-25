import { describe, expect, test } from "bun:test";
import {
  allowsFromNow,
  appleMailFlagColorFromKeywords,
  appleMailKeywordsForFlagColor,
  detectMailPresetForEmail,
  isValidMailFilterGroup,
  isValidMailRuleActions,
  MAIL_FLAG_COLORS,
  mailAuthKeychainName,
  mailPresetById,
  mailSmimeKeychainName,
  parseMailtoUrl,
  permissionClassOf,
  permissionVerdict,
} from "./index.ts";

describe("mail protocol helpers (ADR 0125)", () => {
  test("round-trips all 7 Apple Mail flag colors through IMAP keywords", () => {
    for (const color of MAIL_FLAG_COLORS) {
      const { add } = appleMailKeywordsForFlagColor(color);
      expect(appleMailFlagColorFromKeywords(add)).toBe(color);
    }
    expect(appleMailFlagColorFromKeywords(["\\Seen"])).toBeNull();
    expect(appleMailFlagColorFromKeywords(["\\Flagged"])).toBe("red");
  });

  test("parses RFC 6068 mailto URIs cleanly", () => {
    const parsed = parseMailtoUrl(
      "mailto:alice@example.com,bob@example.com?cc=carol@example.com&bcc=dave@example.com&subject=Hello%20World&body=Line%201%0ALine%202",
    );
    expect(parsed).toEqual({
      to: ["alice@example.com", "bob@example.com"],
      cc: ["carol@example.com"],
      bcc: ["dave@example.com"],
      subject: "Hello World",
      body: "Line 1\nLine 2",
    });
    expect(parseMailtoUrl("https://example.com")).toBeNull();
  });

  test("detects built-in mail provider presets from email domain", () => {
    expect(detectMailPresetForEmail("user@icloud.com")?.id).toBe("icloud");
    expect(detectMailPresetForEmail("user@163.com")?.requiresImapId).toBe(true);
    expect(detectMailPresetForEmail("user@gmail.com")?.serverAutoSavesSent).toBe(true);
    expect(detectMailPresetForEmail("user@outlook.com")?.defaultAuthKind).toBe("oauth_microsoft");
    expect(detectMailPresetForEmail("user@qq.com")?.id).toBe("qq");
    expect(detectMailPresetForEmail("user@unknown-corp.example")).toBeNull();
    expect(mailPresetById("feishu_mail")?.imap.host).toBe("imap.feishu.cn");
    expect(mailPresetById("feishu_mail")?.smtp.host).toBe("smtp.feishu.cn");
    expect(mailPresetById("lark_mail")?.imap).toEqual({ host: "imap.larksuite.com", port: 993, tls: "tls" });
    expect(mailPresetById("lark_mail")?.smtp).toEqual({ host: "smtp.larksuite.com", port: 465, tls: "tls" });
    expect(mailPresetById("custom")?.id).toBe("custom");
  });

  test("validates filter AST and rule actions", () => {
    expect(
      isValidMailFilterGroup({
        match: "all",
        conditions: [{ field: "from", op: "contains", value: "boss@corp.com" }],
      }),
    ).toBe(true);
    expect(isValidMailFilterGroup({ match: "all", conditions: [] })).toBe(false);
    expect(isValidMailRuleActions([{ type: "set_flag", color: "orange" }, { type: "mark_read" }])).toBe(true);
    expect(isValidMailRuleActions([{ type: "move_folder", folder_id: "" }])).toBe(false);
  });

  test("external_send permission class asks even under allow_all and never escalates", () => {
    expect(permissionClassOf("mail-send")).toBe("external_send");
    expect(allowsFromNow("mail-send")).toBe(false);
    expect(permissionVerdict("read_only", "external_send")).toBe("refuse");
    expect(permissionVerdict("ask_first", "external_send")).toBe("ask");
    expect(permissionVerdict("auto", "external_send")).toBe("ask");
    expect(permissionVerdict("allow_all", "external_send")).toBe("ask");
  });

  test("keychain namespaces format cleanly", () => {
    expect(mailAuthKeychainName("01ABC")).toBe("mail-auth:01ABC");
    expect(mailSmimeKeychainName("01XYZ")).toBe("mail-smime:01XYZ");
  });
});
