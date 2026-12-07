/**
 * Horizontal divider and drag resizer between the sidebar's Bots and Projects panes.
 * Renders a quiet 1px hairline at rest; when both sections are expanded it exposes a 9px
 * `row-resize` grip that adjusts their vertical space ratio in place.
 */
import { PanResponder, signal, View } from "nsh";
import { SEAM_LINE } from "../glass";
import { tip } from "../tip";

export function SidebarSectionSplit(props: {
  draggable: boolean;
  label: string;
  onDragStart: () => void;
  onDragDelta: (dy: number) => void;
  onDragEnd: (moved: boolean) => void;
}) {
  const dragging = signal(false);
  let moved = false;

  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => props.draggable,
    onPanResponderGrant: () => {
      moved = false;
      dragging.set(true);
      props.onDragStart();
    },
    onPanResponderMove: (_e, g) => {
      if (Math.abs(g.dy) > 0) moved = true;
      props.onDragDelta(g.dy);
    },
    onPanResponderRelease: () => {
      dragging.set(false);
      props.onDragEnd(moved);
    },
    onPanResponderTerminate: () => {
      dragging.set(false);
      props.onDragEnd(moved);
    },
    onPanResponderTerminationRequest: () => false,
  });

  return (
    <View class={`relative mx-2 h-px ${SEAM_LINE} shrink-0`} style={{ zIndex: 5 }}>
      <If when={props.draggable}>
        <View
          role="button"
          testID="sidebar-sections-resizer"
          accessibilityLabel={props.label}
          tooltip={tip(props.label)}
          {...pan.panHandlers}
          class="absolute left-0 right-0 cursor-row-resize select-none group"
          style={{ top: -4, height: 9, cursor: "row-resize" }}
        >
          <View
            accessible={false}
            class={`absolute left-0 right-0 rounded-full ${dragging() ? "bg-brand" : "bg-transparent group-hover:bg-accent-border"}`}
            style={{ top: 3, height: 3, pointerEvents: "none" }}
          />
        </View>
      </If>
    </View>
  );
}
