import { describe, expect, test } from "bun:test";
import { FILE_DROP_SESSION_ID, type Bot, type SessionSummary } from "@real-bot/protocol";
import { emptySnapshot } from "../../m/snapshot.ts";
import { hasPassedInitialOnboarding, type OnboardingSnapshot } from "./onboarding-gate.ts";

function makeSnapshot(over: {
  wizard_complete?: boolean;
  workspace_path?: string | null;
  bots?: Bot[];
  sessions?: SessionSummary[];
} = {}): OnboardingSnapshot {
  const base = emptySnapshot();
  return {
    settings: {
      ...base.settings,
      wizard_complete: over.wizard_complete ?? false,
      workspace_path: over.workspace_path ?? null,
    },
    bots: over.bots ?? [],
    sessions: over.sessions ?? [],
  };
}

const fileDropSession = { id: FILE_DROP_SESSION_ID, kind: "direct" } as SessionSummary;
const projectSession = { id: "01PROJECTSESSION0000000000", kind: "project" } as SessionSummary;
const bot = { id: "01BOT000000000000000000000" } as Bot;

describe("hasPassedInitialOnboarding", () => {
  test("returns false for a fresh install with no workspace, bots, or user sessions", () => {
    expect(hasPassedInitialOnboarding(makeSnapshot())).toBe(false);
    expect(hasPassedInitialOnboarding(makeSnapshot({ sessions: [fileDropSession] }))).toBe(false);
  });

  test("returns true when setup is complete", () => {
    expect(hasPassedInitialOnboarding(makeSnapshot({ wizard_complete: true }))).toBe(true);
  });

  test("returns true when the last model config was removed from an already-configured app", () => {
    expect(hasPassedInitialOnboarding(makeSnapshot({ wizard_complete: false, workspace_path: "/tmp/ws" }))).toBe(true);
    expect(hasPassedInitialOnboarding(makeSnapshot({ wizard_complete: false, bots: [bot] }))).toBe(true);
    expect(hasPassedInitialOnboarding(makeSnapshot({ wizard_complete: false, sessions: [fileDropSession, projectSession] }))).toBe(true);
  });
});
