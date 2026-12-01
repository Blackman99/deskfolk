/**
 * The app's unified animated switch (`Switch.svelte`): the sole wrapper around `nsh/base`'s Switch.
 *
 * Motion uses NSH's own style transitions rather than animated-value frame loops:
 * - Track colour only fades briefly after `checked` actually changes, so mounting an already-on
 *   switch or changing the theme never lags behind the page.
 * - Thumb slide and press scale arm on first pointer entry or first value change, never on mount,
 *   so sheets and dialogs open with switches already at rest.
 * - Both go instant under `reduceMotion()` (system setting or interface profile).
 */
import { cleanup, effect, signal, type JSX, type ViewRef, type ViewStyle } from "nsh";
import { Switch as BaseSwitch } from "nsh/base";
import type { UiFloor } from "@real-bot/protocol";
import { floor as markFloor } from "./interface/floor";
import { reduceMotion } from "./interface/motion";
import { DURATION, shadow } from "./styles";

export type SwitchSize = "md" | "sm";

/** Thumb lift: 0.5px border + soft drop in light, dark rim in dark, automatic hairline in flat style. */
const THUMB_SHADOW = "card" as const;

/** Subtle overshoot (~4%, <1pt) for a crisp toggle settle without frame-by-frame JS animation. */
const THUMB_MOVE: ViewStyle = {
  transitionProperty: "transform",
  transitionDuration: DURATION.base,
  transitionTimingFunction: "cubic-bezier(0.3, 1.35, 0.5, 1)",
};

/** Longer than `DURATION.base` so clearing the class never cancels an in-flight colour transition. */
const TRACK_FADE_WINDOW_MS = DURATION.base + 150;

const SIZE: Record<SwitchSize, { track: string; thumb: string }> = {
  md: {
    track: "w-[40px] h-[22px]",
    thumb: "w-[18px] h-[18px] checked:translate-x-[18px]",
  },
  sm: {
    track: "w-[32px] h-[18px]",
    thumb: "w-[14px] h-[14px] checked:translate-x-[14px]",
  },
};

const STANDALONE_HIT_SLOP = { top: 8, bottom: 8, left: 4, right: 4 } as const;

export function Switch(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Saving in flight: ignores presses without dimming the switch as if it were disabled. */
  busy?: boolean;
  label?: string;
  testID?: string;
  size?: SwitchSize;
  /** Marks the switch as one of the floor (ADR 0108): checks thumb contrast on track over `floorOn`. */
  floor?: UiFloor;
  floorOn?: string;
  class?: string;
  children?: JSX.Element;
}) {
  const eased = signal(false);
  const fading = signal(false);
  let seen = false;
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;

  effect(() => {
    void props.checked;
    if (!seen) {
      seen = true;
      return;
    }
    eased.set(true);
    fading.set(true);
    if (fadeTimer !== undefined) clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      fadeTimer = undefined;
      fading.set(false);
    }, TRACK_FADE_WINDOW_MS);
  });
  cleanup(() => {
    if (fadeTimer !== undefined) clearTimeout(fadeTimer);
  });

  const still = () => reduceMotion();
  const dims = () => SIZE[props.size ?? "md"];
  const locked = () => props.disabled === true || props.busy === true;
  const content = props.children;
  const hasContent = content !== undefined && content !== null && content !== false;
  const marked = props.floor
    ? markFloor(props.floor, () => ({
        ink: "switch-thumb",
        ground: [props.floorOn ?? "pane", props.checked ? "brand" : "line"],
      }))
    : null;
  const floorRef = (node: ViewRef) => marked?.(node);

  return (
    <BaseSwitch
      ref={floorRef}
      checked={props.checked}
      disabled={locked()}
      accessibilityLabel={props.label}
      testID={props.testID}
      hitSlop={hasContent ? undefined : STANDALONE_HIT_SLOP}
      onMouseEnter={() => eased.set(true)}
      onChange={(e) => {
        if (!locked()) props.onChange(e.checked);
      }}
      class={`cursor-pointer select-none disabled:cursor-default flex-row items-center gap-2 rounded-full focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2 ${props.busy ? "" : "disabled:opacity-[0.45]"} ${props.class ?? ""}`}
      trackClass={`shrink-0 rounded-full justify-center px-[2px] bg-line checked:bg-brand ${dims().track} ${fading() && !still() ? "transition-colors duration-[180ms]" : ""}`}
      thumbClass={`rounded-full bg-switch-thumb active:scale-[0.9] ${dims().thumb}`}
      thumbStyle={{
        boxShadow: shadow(THUMB_SHADOW),
        ...(eased() && !still() ? THUMB_MOVE : {}),
      }}
    >
      {content}
    </BaseSwitch>
  );
}
