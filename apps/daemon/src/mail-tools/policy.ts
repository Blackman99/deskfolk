/**
 * Shared authorization, capability filtering, send-policy, and attachment path safety rules
 * for Bot and Project-session mail tools (ADR 0126).
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type {
  MailAccount,
  MailAgentGrant,
  MailGrantSurface,
  MailOutboxItem,
  PermissionMode,
} from "@real-bot/protocol";
import { isAgentCredentialPath } from "../engine/agent/credentials";
import { isProtectedAppDataPath } from "../engine/agent/app-data-guard";
import { ulid } from "../ids";
import { assertSafeEmailAddress } from "../mail/mime";
import type { MailToolName } from "../project-app-tools";
import type { Store } from "../store";
import { isWithinPath } from "../workspace-paths";

export type MailCapability = "read" | "compose" | "organize" | "manage";

export type MailCaller = {
  surface: MailGrantSurface;
  /** Bot ID for `bot`, canonical project directory path for `project`. */
  actorId: string;
  sessionId: string;
  /** Local agent kind (e.g. `"claude_code"`, `"codex"`, `"antigravity"`, `"zcode"`, `"grok"`, `"opencode"`, `"endpoint"`, or null for API Bot). */
  agentKind?: string | null;
  permissionMode: PermissionMode;
  isPlanMode?: boolean;
  isConsultant?: boolean;
  isReadOnlyTurn?: boolean;
  tainted: boolean;
  /** Workspace root (for Bots) or project directory (for project sessions), used to bound attachment I/O. */
  rootDir: string | null;
  /** Optional Bot workDir (relative to rootDir) for inbound attachment drops. */
  workDir?: string | null;
};

/** Agents whose shell/file calls cannot be pre-gated before execution (only stopped once `in_progress`). */
export function isUngatedAgent(agentKind: string | null | undefined): boolean {
  return agentKind === "antigravity" || agentKind === "zcode";
}

function normalizeProjectPath(dir: string): string {
  const trimmed = dir.trim();
  if (!trimmed) return "";
  try {
    if (existsSync(trimmed)) return realpathSync(trimmed).replace(/[\\/]+$/, "");
  } catch {
    // fallback to lexical
  }
  return resolve(trimmed).replace(/[\\/]+$/, "");
}

export function callerMatchesGrantScope(grant: MailAgentGrant, caller: MailCaller): boolean {
  if (grant.surface !== caller.surface) return false;
  if (grant.scope_mode === "all") return true;
  if (grant.scope_ids.length === 0) return false;
  if (caller.surface === "bot") return grant.scope_ids.includes(caller.actorId);
  const normActor = normalizeProjectPath(caller.actorId);
  return grant.scope_ids.some((dir) => normalizeProjectPath(dir) === normActor);
}

export function grantAllowsCapability(
  grant: MailAgentGrant,
  caller: MailCaller,
  cap: MailCapability,
): { ok: true } | { ok: false; reason: string } {
  if (caller.isConsultant) {
    return { ok: false, reason: "Consultants cannot access mail tools." };
  }
  if (!callerMatchesGrantScope(grant, caller)) {
    return { ok: false, reason: "This Bot or project directory is not authorized for this mail account." };
  }
  const hasCap =
    cap === "read"
      ? grant.can_read
      : cap === "compose"
        ? grant.can_compose
        : cap === "organize"
          ? grant.can_organize
          : grant.can_manage;
  if (!hasCap) {
    return { ok: false, reason: `Mail account grant does not permit '${cap}' on surface '${caller.surface}'.` };
  }
  if (cap === "read" && isUngatedAgent(caller.agentKind) && !grant.allow_ungated_agents) {
    return {
      ok: false,
      reason: `Reading external email is disabled by default for ${caller.agentKind} (ungated agent). Enable "Allow ungated agents to read mail" for this account in Settings › Mail if you accept the risk.`,
    };
  }
  return { ok: true };
}

export function assertAccountCapability(
  store: Store,
  accountId: string,
  caller: MailCaller,
  cap: MailCapability,
): { ok: true; account: MailAccount; grant: MailAgentGrant } | { ok: false; message: string } {
  let account: MailAccount;
  try {
    account = store.getMailAccount(accountId);
  } catch {
    return { ok: false, message: `Mail account ${accountId} not found.` };
  }
  if (!account.enabled) {
    return { ok: false, message: `Mail account ${account.email} is disabled.` };
  }
  const grant = store.getMailAgentGrant(account.id, caller.surface);
  const verdict = grantAllowsCapability(grant, caller, cap);
  if (!verdict.ok) return { ok: false, message: verdict.reason };
  return { ok: true, account, grant };
}

/** Lists all enabled mail accounts that this caller may access for at least one of the requested capabilities. */
export function authorizedAccountsFor(
  store: Store,
  caller: MailCaller,
  cap?: MailCapability,
): Array<{ account: MailAccount; grant: MailAgentGrant }> {
  if (caller.isConsultant) return [];
  const caps: MailCapability[] = cap ? [cap] : ["read", "compose", "organize", "manage"];
  const out: Array<{ account: MailAccount; grant: MailAgentGrant }> = [];
  for (const account of store.listMailAccounts()) {
    if (!account.enabled) continue;
    const grant = store.getMailAgentGrant(account.id, caller.surface);
    if (caps.some((c) => grantAllowsCapability(grant, caller, c).ok)) {
      out.push({ account, grant });
    }
  }
  return out;
}

/**
 * Returns the exact subset of the 8 mail tools this caller should see.
 * Returns `[]` when no account grants this caller any capability (zero context bloat).
 */
export function availableMailToolsFor(store: Store, caller: MailCaller): MailToolName[] {
  if (caller.isConsultant) return [];
  const auth = authorizedAccountsFor(store, caller);
  if (auth.length === 0) return [];
  const anyRead = auth.some(({ grant }) => grantAllowsCapability(grant, caller, "read").ok);
  const anyCompose = auth.some(({ grant }) => grantAllowsCapability(grant, caller, "compose").ok);
  const anyOrganize = auth.some(({ grant }) => grantAllowsCapability(grant, caller, "organize").ok);
  const anyManage = auth.some(({ grant }) => grantAllowsCapability(grant, caller, "manage").ok);

  const tools: MailToolName[] = ["mail_overview"];
  if (anyRead) tools.push("mail_search", "mail_read");
  if (anyCompose) tools.push("mail_draft");
  if (anyOrganize) tools.push("mail_organize");
  if (anyRead && anyOrganize) tools.push("mail_save_attachment");
  if (anyCompose) tools.push("mail_send");
  if (anyManage) tools.push("mail_manage");
  return tools;
}

/** Checks whether a normalized lowercase email matches a grant's `send_allowlist`. */
export function isRecipientAllowlisted(address: string, allowlist: readonly string[]): boolean {
  const norm = address.trim().toLowerCase();
  const at = norm.lastIndexOf("@");
  if (at <= 0) return false;
  const domainPart = `@${norm.slice(at + 1)}`;
  return allowlist.some((entry) => {
    const e = entry.trim().toLowerCase();
    return e.startsWith("@") ? e === domainPart : e === norm;
  });
}

/** Why a send waits on your OK, for the card to say in your language. */
export type SendAskCause = "mode" | "per_mail" | "no_allowlist" | "outside_allowlist" | "hourly_limit" | "automated" | "your_draft" | "after_mail";

export type SendPolicyDecision =
  | { kind: "refuse"; reason: string }
  | { kind: "ask"; cause: SendAskCause; reason: string }
  | { kind: "allow_direct"; minUndoSeconds: number };

/**
 * Strictest-wins outbound send decision matrix (ADR 0126):
 * 1. Read-only / plan mode / consultant / hold -> refuse
 * 2. `ask_first` mode, a draft you wrote yourself, or `!grant.send_without_card` -> ask
 * 3. Any recipient outside `grant.send_allowlist` -> ask
 * 4. Account hourly send quota exceeded -> ask
 * 5. Replying to auto-submitted / mailing-list message -> ask
 * 6. Draft has attachments OR is a forward while caller is tainted by untrusted mail -> ask
 * 7. Otherwise -> allow direct send with >= 30s undo buffer.
 */
export function evaluateSendPolicy(opts: {
  caller: MailCaller;
  grant: MailAgentGrant;
  draft: MailOutboxItem;
  recentHourlySends: number;
  replyTargetIsAutoOrList?: boolean;
}): SendPolicyDecision {
  const { caller, grant, draft, recentHourlySends, replyTargetIsAutoOrList } = opts;
  if (caller.isConsultant) return { kind: "refuse", reason: "Consultants cannot send email." };
  if (caller.isReadOnlyTurn || caller.permissionMode === "read_only") {
    return { kind: "refuse", reason: "Sending email is refused in read-only mode." };
  }
  if (caller.isPlanMode) {
    return { kind: "refuse", reason: "Sending email is refused while plan mode is active." };
  }
  const allRecipients = [...draft.to, ...draft.cc, ...draft.bcc].map((a) => a.address);
  if (allRecipients.length === 0) {
    return { kind: "refuse", reason: "At least one recipient is required." };
  }
  for (const addr of allRecipients) {
    try {
      assertSafeEmailAddress(addr, "recipient");
    } catch (err) {
      return { kind: "refuse", reason: err instanceof Error ? err.message : "invalid recipient" };
    }
  }
  if (caller.permissionMode === "ask_first") {
    return { kind: "ask", cause: "mode", reason: "Permission mode is ask_first." };
  }
  if (draft.drafted_by === null) {
    return { kind: "ask", cause: "your_draft", reason: "The user wrote this draft; sending it is theirs to confirm." };
  }
  if (!grant.send_without_card) {
    return { kind: "ask", cause: "per_mail", reason: "Account requires per-email approval." };
  }
  if (grant.send_allowlist.length === 0) {
    return { kind: "ask", cause: "no_allowlist", reason: "Auto-send allowlist is empty; confirmation required." };
  }
  const outside = allRecipients.filter((r) => !isRecipientAllowlisted(r, grant.send_allowlist));
  if (outside.length > 0) {
    return { kind: "ask", cause: "outside_allowlist", reason: `Recipient(s) outside auto-send allowlist: ${outside.join(", ")}` };
  }
  if (recentHourlySends >= grant.send_hourly_limit) {
    return {
      kind: "ask",
      cause: "hourly_limit",
      reason: `Auto-send hourly limit (${grant.send_hourly_limit}/hour) reached; confirmation required.`,
    };
  }
  if (replyTargetIsAutoOrList) {
    return { kind: "ask", cause: "automated", reason: "Source message is an automated or mailing-list email (Auto-Submitted/List-Id)." };
  }
  if (caller.tainted && (draft.attachments.length > 0 || draft.reply_mode === "forward")) {
    return {
      kind: "ask",
      cause: "after_mail",
      reason: "Turn/session read untrusted external mail; sending attachments or forwarding requires confirmation.",
    };
  }
  return { kind: "allow_direct", minUndoSeconds: 30 };
}

/** Hard-blocked sensitive filenames/path segments for outbound mail attachments. */
const SENSITIVE_ATTACHMENT_BASENAME =
  /^(?:\.env(?:\..+)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|credentials\.json|secrets?\.json|\.npmrc|\.netrc|\.pypirc|\.git-credentials)$/i;

const SENSITIVE_ATTACHMENT_DIR = /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.kube|\.config\/gcloud)(?:\/|$)/i;

export const MAX_OUTBOUND_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MiB per file

/**
 * Validates and snapshots a local file from the caller's workspace or project directory into an
 * immutable staging copy under `<dataDir>/mail-cache/outbox-staging/<draftId>/`, recording SHA-256.
 */
export function stageOutboundAttachment(opts: {
  rawPath: string;
  rootDir: string;
  stagingRootDir: string;
  draftId: string;
  configDirs?: string[];
}): {
  ok: true;
  attachment: {
    id: string;
    filename: string;
    mime_type: string;
    size: number;
    local_path: string;
    sha256: string;
    source_path: string;
  };
} | { ok: false; message: string } {
  const { rawPath, rootDir, stagingRootDir, draftId, configDirs = [] } = opts;
  const trimmed = rawPath.trim();
  if (!trimmed) return { ok: false, message: "file path is required" };
  const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(rootDir, trimmed);
  if (!existsSync(candidate)) return { ok: false, message: `file not found: ${rawPath}` };

  let realRoot: string;
  let realFile: string;
  try {
    realRoot = realpathSync(rootDir);
    const lst = lstatSync(candidate);
    if (lst.isSymbolicLink()) {
      realFile = realpathSync(candidate);
    } else {
      realFile = realpathSync(candidate);
    }
  } catch {
    return { ok: false, message: `cannot resolve file path: ${rawPath}` };
  }

  if (!isWithinPath(realRoot, realFile, process.platform)) {
    return { ok: false, message: "outbound attachment must be a real file inside the workspace or project directory" };
  }
  const st = statSync(realFile);
  if (!st.isFile()) return { ok: false, message: "outbound attachment must be a regular file" };
  if (st.size > MAX_OUTBOUND_ATTACHMENT_BYTES) {
    return { ok: false, message: `attachment exceeds ${Math.round(MAX_OUTBOUND_ATTACHMENT_BYTES / (1024 * 1024))} MiB limit` };
  }

  const home = homedir();
  if (isAgentCredentialPath(realFile, home, process.platform, configDirs) || isProtectedAppDataPath(realFile, home)) {
    return { ok: false, message: "refused: sensitive credential or app runtime file cannot be attached to email" };
  }
  const base = basename(realFile);
  const normPosix = realFile.replace(/\\/g, "/");
  if (SENSITIVE_ATTACHMENT_BASENAME.test(base) || SENSITIVE_ATTACHMENT_DIR.test(normPosix)) {
    return { ok: false, message: `refused: sensitive file '${base}' cannot be attached to email` };
  }

  const bytes = readFileSync(realFile);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const attId = ulid();
  const safeName = sanitizeFilename(base, "attachment");
  const destDir = join(stagingRootDir, "outbox-staging", draftId);
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const destPath = join(destDir, `${attId}-${safeName}`);
  writeFileSync(destPath, bytes, { mode: 0o600 });

  return {
    ok: true,
    attachment: {
      id: attId,
      filename: safeName,
      mime_type: guessMimeType(safeName),
      size: bytes.byteLength,
      local_path: destPath,
      sha256,
      source_path: realFile,
    },
  };
}

/** Strips path separators, control chars, and Unicode bidi overrides; prefixes sequence index so special files like AGENTS.md are never created. */
export function sanitizeFilename(raw: string, fallback = "file"): string {
  const stripped = basename(raw.replace(/\\/g, "/"))
    .replace(/[\x00-\x1f\x7f\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "")
    .replace(/[/:*?"<>|]/g, "_")
    .trim();
  const safe = stripped.replace(/^\.+/, "") || fallback;
  return safe.slice(0, 140);
}

/**
 * Drops an inbound mail attachment or `.eml` into an isolated directory inside the Bot's workDir
 * or the project session's `.deskfolk/mail/<messageId>/` (with auto `.gitignore` `*` and `0600`).
 */
export function writeIsolatedMailFile(opts: {
  surface: MailGrantSurface;
  rootDir: string;
  workDir?: string | null;
  messageId: string;
  seqIndex: number;
  rawFilename: string;
  bytes: Uint8Array;
}): { absPath: string; relPath: string } {
  const safeMsgId = opts.messageId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "msg";
  const seq = String(Math.max(1, opts.seqIndex)).padStart(2, "0");
  const safeName = `${seq}-${sanitizeFilename(opts.rawFilename, "attachment")}`;
  let baseRel: string;
  if (opts.surface === "project") {
    baseRel = join(".deskfolk", "mail", safeMsgId);
    const deskfolkMailRoot = join(opts.rootDir, ".deskfolk", "mail");
    mkdirSync(deskfolkMailRoot, { recursive: true, mode: 0o700 });
    const gitignorePath = join(deskfolkMailRoot, ".gitignore");
    if (!existsSync(gitignorePath)) {
      writeFileSync(gitignorePath, "*\n", { mode: 0o600 });
    }
  } else {
    baseRel = opts.workDir ? join(opts.workDir, "mail-attachments", safeMsgId) : join("mail-attachments", safeMsgId);
  }
  const destDir = join(opts.rootDir, baseRel);
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const absPath = join(destDir, safeName);
  writeFileSync(absPath, opts.bytes, { mode: 0o600 });
  if (process.platform === "darwin") {
    try {
      Bun.spawnSync(["/usr/bin/xattr", "-w", "com.apple.quarantine", "0081;00000000;Deskfolk;", absPath], {
        stdout: "ignore",
        stderr: "ignore",
      });
    } catch {
      // best-effort quarantine xattr
    }
  }
  return { absPath, relPath: join(baseRel, safeName).replace(/\\/g, "/") };
}

function guessMimeType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".txt") || lower.endsWith(".md") || lower.endsWith(".log")) return "text/plain";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (lower.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  return "application/octet-stream";
}
