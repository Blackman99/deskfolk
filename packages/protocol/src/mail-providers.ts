/**
 * Built-in email provider presets (ADR 0125, patterned after ADR 0072 built-in connectors).
 * Users pick a provider card, enter their address + app password / OAuth sign-in, or pick `custom`.
 */
import type { MailAuthKind, MailTlsMode } from "./mail.ts";

export const MAIL_PROVIDER_PRESET_IDS = [
  "icloud",
  "gmail",
  "outlook",
  "qq",
  "163",
  "126",
  "exmail",
  "alimail",
  "feishu_mail",
  "lark_mail",
  "fastmail",
  "custom",
] as const;

export type MailProviderPresetId = (typeof MAIL_PROVIDER_PRESET_IDS)[number];

export type MailProviderPreset = {
  id: MailProviderPresetId;
  domains: readonly string[];
  authKinds: readonly MailAuthKind[];
  defaultAuthKind: MailAuthKind;
  imap: { host: string; port: number; tls: MailTlsMode };
  smtp: { host: string; port: number; tls: MailTlsMode };
  /** True for 163/126 which require RFC 2971 IMAP ID before SELECT. */
  requiresImapId: boolean;
  /** True for Gmail which automatically stores sent messages in Sent Mail on SMTP submit. */
  serverAutoSavesSent: boolean;
  /** True for iCloud where IMAP login may accept the local-part before `@` if full address is rejected. */
  imapUsernameLocalPartFallback?: boolean;
};

export const MAIL_PROVIDER_PRESETS: readonly MailProviderPreset[] = [
  {
    id: "icloud",
    domains: ["icloud.com", "me.com", "mac.com"],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.mail.me.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.mail.me.com", port: 587, tls: "starttls" },
    requiresImapId: false,
    serverAutoSavesSent: false,
    imapUsernameLocalPartFallback: true,
  },
  {
    id: "gmail",
    domains: ["gmail.com", "googlemail.com"],
    authKinds: ["password", "oauth_google"],
    defaultAuthKind: "password",
    imap: { host: "imap.gmail.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.gmail.com", port: 465, tls: "tls" },
    requiresImapId: false,
    serverAutoSavesSent: true,
  },
  {
    id: "outlook",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.cn"],
    authKinds: ["oauth_microsoft"],
    defaultAuthKind: "oauth_microsoft",
    imap: { host: "outlook.office365.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.office365.com", port: 587, tls: "starttls" },
    requiresImapId: false,
    serverAutoSavesSent: true,
  },
  {
    id: "qq",
    domains: ["qq.com", "foxmail.com"],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.qq.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.qq.com", port: 465, tls: "tls" },
    requiresImapId: false,
    serverAutoSavesSent: true,
  },
  {
    id: "163",
    domains: ["163.com"],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.163.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.163.com", port: 465, tls: "tls" },
    requiresImapId: true,
    serverAutoSavesSent: false,
  },
  {
    id: "126",
    domains: ["126.com", "yeah.net"],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.126.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.126.com", port: 465, tls: "tls" },
    requiresImapId: true,
    serverAutoSavesSent: false,
  },
  {
    id: "exmail",
    domains: [],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.exmail.qq.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.exmail.qq.com", port: 465, tls: "tls" },
    requiresImapId: false,
    serverAutoSavesSent: true,
  },
  {
    id: "alimail",
    domains: ["aliyun.com"],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.qiye.aliyun.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.qiye.aliyun.com", port: 465, tls: "tls" },
    requiresImapId: false,
    serverAutoSavesSent: false,
  },
  {
    id: "feishu_mail",
    domains: [],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.feishu.cn", port: 993, tls: "tls" },
    smtp: { host: "smtp.feishu.cn", port: 465, tls: "tls" },
    requiresImapId: false,
    serverAutoSavesSent: true,
  },
  {
    id: "lark_mail",
    domains: [],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.larksuite.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.larksuite.com", port: 465, tls: "tls" },
    requiresImapId: false,
    serverAutoSavesSent: true,
  },
  {
    id: "fastmail",
    domains: ["fastmail.com", "fastmail.fm"],
    authKinds: ["password"],
    defaultAuthKind: "password",
    imap: { host: "imap.fastmail.com", port: 993, tls: "tls" },
    smtp: { host: "smtp.fastmail.com", port: 465, tls: "tls" },
    requiresImapId: false,
    serverAutoSavesSent: false,
  },
  {
    id: "custom",
    domains: [],
    authKinds: ["password", "oauth_google", "oauth_microsoft"],
    defaultAuthKind: "password",
    imap: { host: "", port: 993, tls: "tls" },
    smtp: { host: "", port: 465, tls: "tls" },
    requiresImapId: false,
    serverAutoSavesSent: false,
  },
];

export function mailPresetById(id: string): MailProviderPreset | null {
  return MAIL_PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null;
}

export function detectMailPresetForEmail(email: string): MailProviderPreset | null {
  const at = email.trim().toLowerCase().lastIndexOf("@");
  if (at === -1) return null;
  const domain = email.trim().toLowerCase().slice(at + 1);
  if (!domain) return null;
  return MAIL_PROVIDER_PRESETS.find((preset) => preset.domains.includes(domain)) ?? null;
}
