/**
 * What the card for a mail says before it goes out (ADR 0126): everything the other side will get,
 * in the language you use the app in. What you allow is bound to this content by its hash, so what
 * the card leaves out would be allowed unseen: an HTML version that says something else than the
 * text, where its links lead, a body too long to show whole.
 */
import type { Locale, MailOutboxItem } from "@real-bot/protocol";
import { stripHtmlToText } from "../mail/html-text";
import { sayIn, takeCodePoints } from "../text";
import type { SendAskCause } from "./policy";

const BODY_SHOWN = 4_000;
const LINKS_SHOWN = 12;

export type SendOp = "send" | "schedule" | "reschedule" | "retry";

/** Why it asks. Every mail asks unless you said otherwise, so that by itself needs no saying. */
function causeText(cause: SendAskCause, say: (zh: string, en: string) => string): string | null {
  switch (cause) {
    case "outside_allowlist": return say("有收件人不在免批准名单里", "a recipient is not on the list that needs no approval");
    case "no_allowlist": return say("免批准名单是空的", "the list that needs no approval is empty");
    case "hourly_limit": return say("这一小时的免批准额度用完了", "this hour's sends without approval are used up");
    case "automated": return say("回复的是自动发送的邮件或邮件列表", "it answers an automated mail or a mailing list");
    case "after_mail": return say("读过外部邮件，又要带附件或转发", "it attaches files or forwards after reading mail from outside");
    case "your_draft": return say("这是你自己写的草稿", "you wrote this draft yourself");
    case "mode":
    case "per_mail": return null;
  }
}

function shown(text: string, say: (zh: string, en: string) => string): string {
  const cut = takeCodePoints(text.trim(), BODY_SHOWN);
  return cut.truncated
    ? `${cut.text}\n${say(`……还有 ${cut.original - BODY_SHOWN} 字没显示，全文在「邮箱 › 草稿」`, `… ${cut.original - BODY_SHOWN} more characters; the whole mail is in Mail › Drafts`)}`
    : cut.text;
}

/** Where an HTML mail's links lead, each once. */
export function linksIn(html: string): string[] {
  const links = new Set<string>();
  for (const [, quoted, bare] of html.matchAll(/\bhref\s*=\s*(?:["']([^"'<>]{1,2000})["']|([^\s"'<>]{1,2000}))/gi)) links.add((quoted ?? bare ?? "").trim());
  links.delete("");
  return [...links];
}

const sameWords = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

export function sendCardText(draft: MailOutboxItem, op: SendOp, cause: SendAskCause, scheduledAt: string | null, locale: Locale): string {
  const say = sayIn(locale);
  const colon = say("：", ": ");
  const people = (list: MailOutboxItem["to"]) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ");
  const head = {
    send: say("发送这封邮件", "Send this mail"),
    schedule: say("定时发送这封邮件", "Schedule this mail"),
    reschedule: say("改这封邮件的发送时间", "Change when this mail goes out"),
    retry: say("重新发送这封邮件", "Send this mail again"),
  }[op];
  const why = causeText(cause, say);
  const lines = [
    why ? say(`${head}（${why}）`, `${head} (${why})`) : head,
    `${say("发件人", "From")}${colon}${people([{ name: draft.from_name, address: draft.from_address }])}`,
    `${say("收件人", "To")}${colon}${people(draft.to)}`,
  ];
  if (draft.cc.length) lines.push(`${say("抄送", "Cc")}${colon}${people(draft.cc)}`);
  if (draft.bcc.length) lines.push(`${say("密送", "Bcc")}${colon}${people(draft.bcc)}`);
  lines.push(`${say("主题", "Subject")}${colon}${draft.subject || say("（没有主题）", "(no subject)")}`);
  if (scheduledAt) lines.push(`${say("发送时间", "Goes out")}${colon}${new Date(scheduledAt).toLocaleString(locale === "en" ? "en-US" : "zh-CN")}`);
  if (draft.smime_sign || draft.smime_encrypt) {
    lines.push(`S/MIME: ${[draft.smime_sign ? say("签名", "signed") : "", draft.smime_encrypt ? say("加密", "encrypted") : ""].filter(Boolean).join(say("、", ", "))}`);
  }
  for (const file of draft.attachments) {
    lines.push(`${say("附件", "Attachment")}${colon}${file.filename} (${file.size} B${file.source_path ? say(`，来自 ${file.source_path}`, `, from ${file.source_path}`) : ""})`);
  }
  lines.push("", shown(draft.text_body, say) || say("（正文是空的）", "(no text)"));
  if (draft.html_body) {
    const words = stripHtmlToText(draft.html_body);
    if (!sameWords(words, draft.text_body)) {
      lines.push("", say("HTML 版本和上面的文字不一样，多数收件人看到的是它：", "The HTML version says something else, and most readers will see it instead:"), shown(words, say));
    }
    const links = linksIn(draft.html_body);
    if (links.length) {
      lines.push("", `${say("链接", "Links")}${say("：", ":")}`, ...links.slice(0, LINKS_SHOWN));
      if (links.length > LINKS_SHOWN) lines.push(say(`……还有 ${links.length - LINKS_SHOWN} 个`, `… and ${links.length - LINKS_SHOWN} more`));
    }
  }
  return lines.join("\n");
}
