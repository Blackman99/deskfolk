/**
 * Floating notice shown when opening or importing a project session takes noticeable time (e.g. a
 * cold first-ever agent probe, carrying on a terminal session, or a remote link). Delayed briefly
 * so instant local openings never flash on screen; hidden while `ProjectSessionSheet` is open, as
 * the sheet shows its own inline spinner.
 */
import { cleanup, effect, Overlay, safeArea, signal, Text, View } from "nsh";
import type { CreatingProjectState } from "../../m/admin-mutations.svelte.ts";
import { dirDisplay } from "../../m/sidebar/project-groups";
import { widthAtMost } from "../../platform/viewport";
import { copy, runtime } from "../../runtime";
import { Icon } from "../Icon";
import { reduceMotion } from "../interface/motion";
import { shadow } from "../styles";

/** Grace period before showing the notice, so fast local openings stay completely quiet. */
export const OPENING_NOTICE_DELAY_MS = 150;

export function openingNoticeText(creating: CreatingProjectState): string {
  const t = copy();
  const agent = t.project.agentNames[creating.agent];
  if (creating.mode === "import") return t.project.importing(agent);
  if (creating.dir) return t.project.openingIn(agent, dirDisplay(creating.dir));
  return t.project.opening(agent);
}

export function ProjectOpeningNotice() {
  const phone = () => widthAtMost(680);
  const shown = signal(false);
  const active = () => (runtime.createProjectOpen ? null : runtime.creatingProject);

  effect(() => {
    const current = active();
    if (!current) {
      shown.set(false);
      return;
    }
    const timer = setTimeout(() => shown.set(true), OPENING_NOTICE_DELAY_MS);
    cleanup(() => clearTimeout(timer));
  });

  return (
    <If when={shown() ? active() : null}>
      {(creating) => (
        <Overlay
          class={phone() ? "left-[12px] right-[12px]" : "right-[16px] w-[320px]"}
          style={{ top: safeArea().top + (phone() ? 8 : 48) }}
        >
          <View
            testID="project-opening-notice"
            role="alert"
            accessibilityLabel={openingNoticeText(creating())}
            accessibilityState={{ busy: true }}
            class="flex-row items-center gap-[10px] bg-pane border border-line rounded-(--radius-lg) px-3 py-2"
            style={{ boxShadow: shadow("menu") }}
          >
            <View class={`items-center justify-center shrink-0 ${phone() ? "h-[36px]" : "h-[24px]"}`} accessible={false}>
              <Icon name="spinner" size={16} class={`tint-brand ${reduceMotion() ? "" : "animate-spin"}`} />
            </View>
            <Text testID="project-opening-notice-text" class="flex-1 min-w-0 text-[13px] font-medium text-ink leading-[20px] line-clamp-2">
              {openingNoticeText(creating())}
            </Text>
          </View>
        </Overlay>
      )}
    </If>
  );
}
