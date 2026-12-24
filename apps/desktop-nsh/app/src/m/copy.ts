import type { Locale } from "@real-bot/protocol";
import type { CopyShape } from "./copy/shape.ts";
import * as delegationText from "./copy/delegation.ts";
import * as groupLeadText from "./copy/group-lead.ts";
import * as routinesText from "./copy/routines.ts";
import * as calendarText from "./copy/calendar.ts";
import * as commonText from "./copy/common.ts";
import * as disconnectedText from "./copy/disconnected.ts";
import * as remoteText from "./copy/remote.ts";
import * as sidebarText from "./copy/sidebar.ts";
import * as settingsText from "./copy/settings.ts";
import * as topText from "./copy/top.ts";
import * as paneText from "./copy/pane.ts";
import * as openPlacementText from "./copy/open-placement.ts";
import * as terminalText from "./copy/terminal.ts";
import * as screenText from "./copy/screen.ts";
import * as screenLinuxText from "./copy/screen-linux.ts";
import * as screenWindowsText from "./copy/screen-windows.ts";
import * as streamText from "./copy/stream.ts";
import * as composerText from "./copy/composer.ts";
import * as chatText from "./copy/chat.ts";
import * as workQuestionText from "./copy/work-question.ts";
import * as controlText from "./copy/control.ts";
import * as threadText from "./copy/thread.ts";
import * as routesText from "./copy/routes.ts";
import * as traceText from "./copy/trace.ts";
import * as traceStepsText from "./copy/trace-steps.ts";
import * as planText from "./copy/plan.ts";
import * as detailText from "./copy/detail.ts";
import * as onboardingText from "./copy/onboarding.ts";
import * as sharedSkillsText from "./copy/shared-skills.ts";
import * as modelLadderText from "./copy/model-ladder.ts";
import * as claudeAgentText from "./copy/claude-agent.ts";
import * as agentsText from "./copy/agents.ts";
import * as usageText from "./copy/usage.ts";
import * as modelPickerText from "./copy/model-picker.ts";
import * as builtinModelsText from "./copy/builtin-models.ts";
import * as routingText from "./copy/routing.ts";
import * as playbooksText from "./copy/playbooks.ts";
import * as templatesText from "./copy/templates.ts";
import * as connectorsText from "./copy/connectors.ts";
import * as speechText from "./copy/speech.ts";
import * as translateText from "./copy/translate.ts";
import * as lessonsText from "./copy/lessons.ts";
import * as promptsText from "./copy/prompts.ts";
import * as notificationsText from "./copy/notifications.ts";
import * as permissionsText from "./copy/permissions.ts";
import * as projectText from "./copy/project.ts";
import * as taskmapText from "./copy/taskmap.ts";
import * as gitText from "./copy/git.ts";
import * as filedropText from "./copy/filedrop.ts";
import * as livepageText from "./copy/livepage.ts";
import * as mailText from "./copy/mail.ts";
import * as uiText from "./copy/ui.ts";

/** What the workspace is for (ADR 0092): where Bots' work is kept together, not a permission boundary. */
export const WORKSPACE_COPY = {
  zh: "工作区是所有 Bot 的产出集中存放、统一管理的地方，不是权限边界：Bot 能做什么由权限模式决定。",
  en: "The workspace is where every Bot's work is kept and managed together, not a permission boundary: what a Bot may do is set by its permission mode.",
} as const;

const zh = {
  delegation: delegationText.zh,
  groupLead: groupLeadText.zh,
  routines: routinesText.zh,
  calendar: calendarText.zh,
  common: commonText.zh,
  disconnected: disconnectedText.zh,
  remote: remoteText.zh,
  sidebar: sidebarText.zh,
  settings: settingsText.zh,
  top: topText.zh,
  pane: paneText.zh,
  openPlacement: openPlacementText.zh,
  terminal: terminalText.zh,
  screen: screenText.zh,
  screenWindows: screenWindowsText.zh,
  screenLinux: screenLinuxText.zh,
  stream: streamText.zh,
  composer: composerText.zh,
  chat: chatText.zh,
  workQuestion: workQuestionText.zh,
  control: controlText.zh,
  thread: threadText.zh,
  routes: routesText.zh,
  trace: traceText.zh,
  traceSteps: traceStepsText.zh,
  plan: planText.zh,
  detail: detailText.zh,
  onboarding: onboardingText.zh,
  sharedSkills: sharedSkillsText.zh,
  modelLadder: modelLadderText.zh,
  claudeAgent: claudeAgentText.zh,
  agents: agentsText.zh,
  usage: usageText.zh,
  modelPicker: modelPickerText.zh,
  builtinModels: builtinModelsText.zh,
  routing: routingText.zh,
  playbooks: playbooksText.zh,
  templates: templatesText.zh,
  connectors: connectorsText.zh,
  speech: speechText.zh,
  translate: translateText.zh,
  lessons: lessonsText.zh,
  prompts: promptsText.zh,
  notifications: notificationsText.zh,
  permissions: permissionsText.zh,
  project: projectText.zh,
  taskmap: taskmapText.zh,
  git: gitText.zh,
  filedrop: filedropText.zh,
  livepage: livepageText.zh,
  mail: mailText.zh,
  ui: uiText.zh,
};

const en: CopyShape<typeof zh> = {
  delegation: delegationText.en,
  groupLead: groupLeadText.en,
  routines: routinesText.en,
  calendar: calendarText.en,
  common: commonText.en,
  disconnected: disconnectedText.en,
  remote: remoteText.en,
  sidebar: sidebarText.en,
  settings: settingsText.en,
  top: topText.en,
  pane: paneText.en,
  openPlacement: openPlacementText.en,
  terminal: terminalText.en,
  screen: screenText.en,
  screenWindows: screenWindowsText.en,
  screenLinux: screenLinuxText.en,
  stream: streamText.en,
  composer: composerText.en,
  chat: chatText.en,
  workQuestion: workQuestionText.en,
  control: controlText.en,
  thread: threadText.en,
  routes: routesText.en,
  trace: traceText.en,
  traceSteps: traceStepsText.en,
  plan: planText.en,
  detail: detailText.en,
  onboarding: onboardingText.en,
  sharedSkills: sharedSkillsText.en,
  modelLadder: modelLadderText.en,
  claudeAgent: claudeAgentText.en,
  agents: agentsText.en,
  usage: usageText.en,
  modelPicker: modelPickerText.en,
  builtinModels: builtinModelsText.en,
  routing: routingText.en,
  playbooks: playbooksText.en,
  templates: templatesText.en,
  connectors: connectorsText.en,
  speech: speechText.en,
  translate: translateText.en,
  lessons: lessonsText.en,
  prompts: promptsText.en,
  notifications: notificationsText.en,
  permissions: permissionsText.en,
  project: projectText.en,
  taskmap: taskmapText.en,
  git: gitText.en,
  filedrop: filedropText.en,
  livepage: livepageText.en,
  mail: mailText.en,
  ui: uiText.en,
};

export const COPY = { zh, en };

export type Copy = CopyShape<typeof zh>;

/**
 * What the local confirmation said when it could not ask yet, for the note beside the approve
 * button: Windows without Hello, or Linux without a polkit agent or policy file. Null for any other
 * code, which is not a note but a failure (or, for a cancelled sheet, nothing).
 */
export function confirmNote(t: Copy, code: string | null | undefined): string | null {
  if (code === "hello_not_configured") return t.remote.confirmNeedsHello;
  if (code === "confirm_agent_missing") return t.remote.confirmNoAgent;
  if (code === "confirm_not_configured") return t.remote.confirmNotConfigured;
  return null;
}

/**
 * The remote screen's words on a phone, for the computer it reached: a Mac's Screen Sharing by
 * default, a Windows PC's or Linux desktop's VNC server when its link said `host: "windows"` or
 * `"linux"` (`/remote/features`).
 */
export function screenCopy(t: Copy, host: "mac" | "windows" | "linux"): Copy["screen"] {
  if (host === "windows") return { ...t.screen, ...t.screenWindows };
  if (host === "linux") return { ...t.screen, ...t.screenLinux };
  return t.screen;
}

/**
 * The app's words in a language, with the ones you changed (ADR 0106) laid over them. A change only
 * takes where the app has words of its own at that key, and keeps every `{placeholder}` they had;
 * the rest are left out (`copyOverrideProblem` says why). The result is cached per change set.
 */
export function copyFor(locale: Locale, overrides?: Readonly<Record<string, string>> | null): Copy {
  const base = locale === "en" ? en : zh;
  if (!overrides || Object.keys(overrides).length === 0) return base;
  const cache = overridden.get(overrides);
  const hit = cache?.get(locale);
  if (hit) return hit;
  const out = withCopyOverrides(base, overrides);
  overridden.set(overrides, (cache ?? new Map()).set(locale, out));
  return out;
}

const overridden = new WeakMap<object, Map<Locale, Copy>>();

const PLACEHOLDER = /\{[a-zA-Z_][a-zA-Z0-9_]*\}/g;

function wordsAt(base: unknown, key: string): unknown {
  let at: unknown = base;
  for (const part of key.split(".")) {
    if (!at || typeof at !== "object" || !Object.hasOwn(at, part)) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/** Why a change of the app's words at `key` cannot take, or null. */
export function copyOverrideProblem(base: Copy, key: string, text: string): string | null {
  const own = wordsAt(base, key);
  if (typeof own !== "string") return own === undefined ? "no words at that key" : "not plain words at that key";
  const need = new Set(own.match(PLACEHOLDER) ?? []);
  const have = new Set(text.match(PLACEHOLDER) ?? []);
  for (const placeholder of need) if (!have.has(placeholder)) return `keeps ${placeholder}`;
  for (const placeholder of have) if (!need.has(placeholder)) return `has no ${placeholder}`;
  return null;
}

/** The app's words with the changes that can take laid over them; copies only the objects on their way. */
export function withCopyOverrides(base: Copy, overrides: Readonly<Record<string, string>>): Copy {
  const root: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
  for (const [key, text] of Object.entries(overrides)) {
    if (copyOverrideProblem(base, key, text)) continue;
    const parts = key.split(".");
    let into = root;
    for (const part of parts.slice(0, -1)) {
      const next = { ...(into[part] as Record<string, unknown>) };
      into[part] = next;
      into = next;
    }
    into[parts.at(-1)!] = text;
  }
  return root as unknown as Copy;
}

/** Every plain string of the app's words with its key, for a Bot looking up what to change. */
export function copyLeaves(base: Copy): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (value: unknown, path: string) => {
    if (typeof value === "string") out[path] = value;
    else if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) walk(child, path ? `${path}.${key}` : key);
    }
  };
  walk(base, "");
  return out;
}

/** Known thinking-level labels, falling back to the endpoint's own token. */
export function thinkingLevelLabel(
  labels: Record<string, string> | undefined,
  level: string,
): string {
  return labels?.[level] ?? level;
}
