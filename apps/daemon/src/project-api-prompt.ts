import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Locale } from "@real-bot/protocol";
import { platform } from "node:os";

const RULE_FILE_MAX_BYTES = 32_768;
const RULE_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/** Reads the project's instruction file (`AGENTS.md`, falling back to `CLAUDE.md`) up to 32 KiB. */
export function readProjectRuleFile(projectDir: string): { name: string; content: string; truncated: boolean } | null {
  for (const name of RULE_FILES) {
    const abs = join(projectDir, name);
    if (!existsSync(abs)) continue;
    try {
      const raw = readFileSync(abs);
      if (raw.byteLength === 0) continue;
      if (raw.byteLength <= RULE_FILE_MAX_BYTES) {
        return { name, content: raw.toString("utf8"), truncated: false };
      }
      return { name, content: raw.subarray(0, RULE_FILE_MAX_BYTES).toString("utf8"), truncated: true };
    } catch {
      continue;
    }
  }
  return null;
}

/** System prompt for a model-endpoint project session (normal, plan mode, or read-only consultant). */
export function buildEndpointProjectPrompt(opts: {
  projectDir: string;
  readOnly: boolean;
  planMode?: boolean;
  hasConsult: boolean;
  locale: Locale;
}): string {
  const osName = platform() === "darwin" ? "macOS" : platform() === "win32" ? "Windows" : "Linux";
  const planning = Boolean(opts.planMode && !opts.readOnly);
  const lines: string[] = [
    "You are a coding agent working directly inside the user's project directory.",
    `Project directory: ${opts.projectDir}`,
    `Host OS: ${osName}`,
    "",
    "Guidelines:",
    "- Base every claim about the codebase on files you actually read or search results you observed.",
    "- Prefer `read_file`, `glob`, and `grep` over running shell commands for reading and searching.",
    opts.readOnly
      ? "- This session is read-only: inspect files, analyze, and answer without modifying files or running commands."
      : planning
        ? "- PLAN MODE IS ACTIVE: inspect the codebase with read-only tools and do NOT modify files or run shell commands. Use `ask_user` if key requirements or trade-offs are ambiguous. When your plan is ready, call `submit_plan` with a clear, actionable Markdown implementation plan (concrete files, steps, and verification) and wait for the user's approval."
        : "- Prefer `edit_file` for targeted changes to existing files, and `write_file` for creating new files or full rewrites.",
    opts.readOnly
      ? "- When asked for a recommendation or review, cite concrete file paths and line numbers."
      : planning
        ? "- Cite concrete file paths and line numbers in your plan. Once the user approves, plan mode ends and file-editing and shell tools become available."
        : "- Verify your changes (e.g., tests or typechecks via `shell`) before claiming a task is complete.",
    "- Keep responses concise, direct, and technical. Match the user's language.",
  ];
  if (opts.hasConsult && !opts.readOnly) {
    lines.push("- Use `consult` only when the user explicitly asks to consult another agent or model; never call it unprompted.");
  }
  const rules = readProjectRuleFile(opts.projectDir);
  if (rules) {
    lines.push(
      "",
      `Project instructions from ${rules.name}${rules.truncated ? " (truncated to 32 KiB)" : ""}:`,
      "```",
      rules.content.trim(),
      "```",
    );
  }
  return lines.join("\n");
}

/** Prompt used when compacting an endpoint project session's earlier history. */
export function endpointCompactPrompt(locale: Locale): string {
  if (locale === "en") {
    return [
      "Summarize the earlier part of this coding session so the agent can continue seamlessly.",
      "Preserve: the user's goals and constraints, key files read or edited (with exact paths), commands run and their outcomes, decisions made, and any remaining open tasks or blockers.",
      "Be concise and factual; omit raw file dumps and redundant tool logs.",
    ].join("\n");
  }
  return [
    "总结这段项目会话的前半部分，让模型能无缝接着做下去。",
    "必须保留：用户的目标与约束、读过或改过的关键文件（保留准确路径）、跑过的命令与结果、已敲定的方案决策、以及尚未完成的工作或阻塞点。",
    "简洁客观，省略大段原始文件内容和重复的工具日志。",
  ].join("\n");
}

/** Prefix wrapped around the compacted summary placed at the start of the active context epoch. */
export function endpointCompactNote(summary: string, locale: Locale): string {
  const head = locale === "en"
    ? "[Earlier conversation in this project session was compacted into the summary below:]"
    : "[本段项目会话之前的对话与工具调用已压缩为以下摘要：]";
  return `${head}\n\n${summary.trim()}`;
}

/** Boundary note placed when the user runs `/clear`. */
export function endpointClearBoundaryNote(locale: Locale): string {
  return locale === "en"
    ? "[The user cleared the earlier conversation context with /clear. Treat the next message as a fresh start in this project directory.]"
    : "[用户执行了 /clear 清空了之前的上下文。请将接下来的消息视为在这个项目目录里的新起点。]";
}
