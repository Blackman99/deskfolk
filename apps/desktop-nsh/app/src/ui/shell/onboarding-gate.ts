import { FILE_DROP_SESSION_ID, type RuntimeSnapshot } from "@real-bot/protocol";

export type OnboardingSnapshot = Pick<RuntimeSnapshot, "settings" | "bots" | "sessions">;

/**
 * Whether a window opening onto `snap` should enter the shell instead of the first-run wizard.
 * Only a fresh install opens on onboarding automatically: once setup has been completed (or a
 * workspace, any Bot, or any conversation beyond File Drop already exists), removing the last
 * model configuration keeps the user in the app. The wizard can still be opened explicitly via
 * `onShowOnboarding`.
 */
export function hasPassedInitialOnboarding(snap: OnboardingSnapshot): boolean {
  return Boolean(
    snap.settings.wizard_complete ||
      snap.settings.workspace_path ||
      snap.bots.length > 0 ||
      snap.sessions.some((s) => s.id !== FILE_DROP_SESSION_ID),
  );
}
