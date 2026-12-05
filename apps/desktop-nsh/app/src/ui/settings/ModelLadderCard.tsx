/**
 * The model ladder's own page (ADR 0054; `settings/ModelLadderCard.svelte`): the models a Bot's turn
 * climbs when one fails, weakest first, each a rung on a rail whose colour deepens up the ladder. A
 * rung is moved by its grip (dragged, or the arrow keys while the grip has the focus), taken off by
 * its ×, and both editing an existing rung and adding a new one use the same cascading `TunePicker`
 * as Bot settings (runner → endpoint or account → model → effort), with no separate effort or
 * account dropdowns.
 *
 * Props: `ladder` (read and saved by its owner); `providers`; `claudeCode` / `agents` (what the
 * daemon finds; absent or failing, none are offered); `claudeModels` (asks Claude Code for its model
 * list per account). Test ids: `model-ladder`, `ladder-error`, `ladder-empty`, `ladder-scale`,
 * `ladder-rung-<model>`, `ladder-rung-picker-<model>`, `ladder-step-<model>`, `ladder-remove-<model>`,
 * `ladder-grip-<model>`, `ladder-add` (the picker).
 */
import {
  isLadderAgentRung,
  MODEL_LADDER_MAX,
  sameLadderRung,
  type AgentsStatusResponse,
  type ClaudeCodeStatus,
  type ModelLadderRung,
  type Provider,
} from "@real-bot/protocol";
import { colorScheme, effect, keymap, PanResponder, signal, Text, token, untracked, View } from "nsh";
import { copy } from "../../runtime";
import { loadClaudeModels } from "../../m/claude-models.svelte.ts";
import type { MessengerApi } from "../../m/messenger-api.ts";
import { agentLabelOf } from "../../m/runner-choice.ts";
import { claudeReady } from "../../m/settings/claude-agent.ts";
import { ladderPlace, ladderSlot, movedTo, type LadderDrag } from "../../m/settings/ladder-drag.ts";
import type { ModelLadder } from "../../m/settings/model-ladder.svelte.ts";
import { hasModelChoices, modelChoiceLabels, modelChoiceTree, type ModelChoice, type ModelChoiceSource } from "../chat/model-tune-tree";
import { TunePicker } from "../chat/TunePicker";
import { Icon } from "../Icon";
import { narrowWindow } from "../Modal";
import { shadow } from "../styles";
import { tip } from "../tip";
import { mixColors } from "../spend/spend-style";

/** How far a press moves before it is a drag rather than a press on the grip. */
const DRAG_PX = 4;
const GAP = 8;

/** The rung's colour at `strength` percent up the ladder: a pale wash of the accent to the accent itself. */
export function rungColor(strength: number): string {
  const strong = String(token("brand"));
  const weak = mixColors(strong, String(token("pane")), 22);
  return mixColors(strong, weak, strength);
}

function toLadderRung(choice: ModelChoice): ModelLadderRung {
  if ("runner" in choice) {
    return {
      runner: choice.runner,
      model: choice.model,
      effort: choice.effort ?? null,
      config_dir: choice.config_dir ?? null,
      ...(choice.custom_id ? { custom_id: choice.custom_id } : {}),
    };
  }
  return { provider_id: choice.provider_id, model: choice.model };
}

export function ModelLadderCard(props: {
  ladder: ModelLadder;
  providers: readonly Provider[];
  claudeCode?: (() => Promise<ClaudeCodeStatus>) | null;
  agents?: (() => Promise<AgentsStatusResponse>) | null;
  claudeModels?: Pick<MessengerApi, "claudeCodeModels"> | null;
}) {
  const t = () => copy();
  const ladder = props.ladder;
  const phone = () => narrowWindow();

  const claudeStatus = signal<ClaudeCodeStatus | null>(null);
  const agentsFound = signal<AgentsStatusResponse | null>(null);
  void props.claudeCode?.().then(
    (status) => claudeStatus.set(status),
    () => claudeStatus.set(null),
  );
  if (props.agents) {
    const ask = props.agents;
    // Called inside the try: a client that has no such call (an older Mac, a fake) fails as an answer does.
    void (async () => {
      try {
        agentsFound.set(await ask());
      } catch {
        agentsFound.set(null);
      }
    })();
  }

  /** The rung being dragged and where it would land; the others make room while it is held. */
  const drag = signal<LadderDrag | null>(null);
  /** Each rung's place in the list, by its key, as laid out. */
  const boxes = new Map<string, { y: number; height: number }>();
  /** Bumped as rungs are laid out, so the rail between two follows their height. */
  const laidOut = signal(0);

  const key = (rung: ModelLadderRung) =>
    JSON.stringify(
      isLadderAgentRung(rung)
        ? { runner: rung.runner, model: rung.model, effort: rung.effort, config_dir: rung.config_dir, ...(rung.custom_id ? { custom_id: rung.custom_id } : {}) }
        : { provider_id: rung.provider_id, model: rung.model },
    );
  const providerName = (id: string) => props.providers.find((provider) => provider.id === id)?.name ?? id;
  const agentName = (rung: ModelLadderRung) =>
    isLadderAgentRung(rung) ? (rung.runner === "claude_code" ? t().claudeAgent.title : agentLabelOf(rung.runner, rung.custom_id ?? null, agentsFound())) : "";
  const named = (rung: ModelLadderRung) =>
    isLadderAgentRung(rung) ? `${rung.model} · ${agentName(rung)}` : props.providers.length > 1 ? `${rung.model} · ${providerName(rung.provider_id)}` : rung.model;

  const onLadder = (rung: ModelLadderRung, skipIndex?: number) =>
    ladder.rungs.some((kept, at) => at !== skipIndex && sameLadderRung(kept, rung));

  // This computer's account's list for what to add, and each Claude rung's own account's for its levels.
  effect(() => {
    const source = props.claudeModels ?? null;
    if (!claudeReady(claudeStatus())) return;
    const dirs = new Set<string | null>([
      null,
      ...ladder.rungs.filter(isLadderAgentRung).filter((rung) => rung.runner === "claude_code").map((rung) => rung.config_dir ?? null),
    ]);
    untracked(() => dirs.forEach((dir) => loadClaudeModels(source, dir)));
  });

  function replace(index: number, next: ModelLadderRung): void {
    const current = ladder.rungs[index];
    if (ladder.busy || !current || sameLadderRung(current, next) || onLadder(next, index)) return;
    void ladder.save(ladder.rungs.map((kept, at) => (at === index ? next : kept)));
  }

  function add(next: ModelLadderRung): void {
    if (ladder.busy || onLadder(next)) return;
    void ladder.save([...ladder.rungs, next]);
  }

  const addSource: ModelChoiceSource = {
    get t() {
      return t();
    },
    chosen: null,
    get providers() {
      return props.providers;
    },
    get offerClaude() {
      return (props.claudeCode ?? null) !== null;
    },
    get offerAgents() {
      return (props.agents ?? null) !== null;
    },
    get claude() {
      return claudeStatus();
    },
    get agents() {
      return agentsFound();
    },
    get client() {
      return props.claudeModels ?? null;
    },
    follow: null,
    withEffort: true,
    isDisabled: (choice) => onLadder(toLadderRung(choice)),
    onPick: (choice) => {
      if (choice) add(toLadderRung(choice));
    },
  };
  const addTree = modelChoiceTree(addSource);

  /** Where a rung stands now, counting the place a held rung would land in. */
  const placeOf = (index: number) => {
    const held = drag();
    return held ? ladderPlace(index, held.from, held.slot) : index;
  };
  /** How far up the ladder a place is, 0 at the weakest and 100 at the strongest: the rung's colour. */
  const strength = (place: number) => (ladder.rungs.length > 1 ? Math.round((place / (ladder.rungs.length - 1)) * 100) : 100);
  const offsetOf = (index: number) => {
    const held = drag();
    return !held ? 0 : index === held.from ? held.dy : (placeOf(index) - index) * held.shift;
  };

  function reorder(from: number, slot: number): void {
    if (ladder.busy || from === slot || slot < 0 || slot >= ladder.rungs.length) return;
    void ladder.save(movedTo(ladder.rungs.slice(), from, slot));
  }

  /** The grip that has the keyboard focus: ↑ and ↓ move its rung. */
  const gripFocus = signal<number | null>(null);
  effect(() => {
    const at = gripFocus();
    if (at === null) return;
    const move = (by: number) => {
      // The focus stays on the grip: the rung's view is kept by its key as the list reorders.
      const to = at + by;
      if (ladder.busy || to < 0 || to >= ladder.rungs.length) return;
      reorder(at, to);
      gripFocus.set(to);
    };
    const off = [keymap.bind("up", () => move(-1), { when: "always" }), keymap.bind("down", () => move(1), { when: "always" })];
    return () => off.forEach((fn) => fn());
  });

  /** A drag by a rung's grip: its middle follows the pointer between the first rung's top and the last one's bottom. */
  function gripPan(index: () => number) {
    let cancelled = false;
    let off: (() => void) | null = null;
    let started = false;
    const metrics = () => {
      const rungs = ladder.rungs.slice();
      const rows = rungs.map((rung) => boxes.get(key(rung)));
      return rows.every((row) => row !== undefined) ? (rows as { y: number; height: number }[]) : null;
    };
    const finish = () => {
      off?.();
      off = null;
      started = false;
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => !ladder.busy && Math.hypot(g.dx, g.dy) >= DRAG_PX && metrics() !== null,
      onPanResponderGrant: () => {
        cancelled = false;
        started = true;
        // Escape puts the rung back.
        off = keymap.bind(
          "escape",
          () => {
            cancelled = true;
            drag.set(null);
          },
          { when: "always" },
        );
      },
      onPanResponderMove: (_e, g) => {
        const rows = metrics();
        if (!rows || cancelled) return;
        const from = index();
        const own = rows[from]!;
        const middles = rows.map((row) => row.y + row.height / 2);
        const lowest = rows[0]!.y - own.y;
        const highest = rows[rows.length - 1]!.y + rows[rows.length - 1]!.height - (own.y + own.height);
        const dy = Math.min(highest, Math.max(lowest, g.dy));
        drag.set({ from, slot: ladderSlot(middles, from, middles[from]! + dy), dy, shift: own.height + GAP });
      },
      onPanResponderRelease: () => {
        const landed = drag();
        drag.set(null);
        const was = started;
        finish();
        if (!was || cancelled || !landed) return;
        reorder(landed.from, landed.slot);
      },
      onPanResponderTerminate: () => {
        drag.set(null);
        finish();
      },
    });
  }

  const mutedText = "text-[12px] leading-[1.45] text-ink-muted";

  const row = (rung: ModelLadderRung, index: () => number) => {
    const pan = gripPan(index);
    const dragging = () => drag() !== null;
    const held = () => drag()?.from === index();
    const last = () => index() === ladder.rungs.length - 1;
    const deep = () => strength(placeOf(index())) > 60;
    const deepest = () => strength(placeOf(index())) > 80;
    const numberInk = () => (deepest() || (colorScheme() === "dark" && deep()) ? "text-on-accent" : "text-ink");
    const rungSource: ModelChoiceSource = {
      get t() {
        return t();
      },
      get chosen() {
        return ladder.rungs[index()] ?? rung;
      },
      get providers() {
        return props.providers;
      },
      get offerClaude() {
        return (props.claudeCode ?? null) !== null;
      },
      get offerAgents() {
        return (props.agents ?? null) !== null;
      },
      get claude() {
        return claudeStatus();
      },
      get agents() {
        return agentsFound();
      },
      get client() {
        return props.claudeModels ?? null;
      },
      follow: null,
      withEffort: true,
      isDisabled: (choice) => onLadder(toLadderRung(choice), index()),
      onPick: (choice) => {
        if (choice) replace(index(), toLadderRung(choice));
      },
    };
    const rungTree = modelChoiceTree(rungSource);
    const rungShown = () => modelChoiceLabels(rungSource);
    const buttonClass = `items-center justify-center rounded-(--radius-sm) hover:bg-row-hover ${phone() ? "w-[34px] h-[38px]" : "w-[30px] h-[30px]"}`;
    const rowHeight = () => (laidOut() >= 0 ? (boxes.get(key(rung))?.height ?? 36) : 36);

    return (
      <View
        testID={`ladder-rung-${rung.model}`}
        accessibilityState={{ selected: held() }}
        onLayout={(e) => {
          boxes.set(key(rung), { y: e.bounds.origin.y, height: e.bounds.size.height });
          laidOut.set(laidOut() + 1);
        }}
        class={`flex-row items-center min-w-0 ${phone() ? "gap-2" : "gap-[10px]"}`}
        style={{ transform: dragging() ? `translateY(${offsetOf(index())}px)` : undefined, zIndex: held() ? 1 : 0 }}
      >
        {/* The rail from this node to the next, shading on towards it; it would bend while a rung is held. */}
        <If when={!last() && !dragging()}>
          <View
            class="absolute w-[3px] rounded-[2px]"
            style={{
              left: 10,
              top: rowHeight() / 2,
              height: rowHeight() + GAP,
              backgroundImage: `linear-gradient(${rungColor(strength(placeOf(index())))}, ${rungColor(strength(placeOf(index()) + 1))})`,
            }}
          />
        </If>
        <View
          testID={`ladder-step-${rung.model}`}
          class="relative items-center justify-center w-[23px] h-[23px] rounded-full shrink-0"
          style={{ backgroundColor: rungColor(strength(placeOf(index()))) }}
        >
          <Text class={`text-[11px] font-bold ${numberInk()}`}>{String(placeOf(index()) + 1)}</Text>
        </View>
        <View
          class={`flex-1 min-w-0 flex-row items-center gap-[4px] rounded-(--radius-md) ${held() ? "bg-pane" : ""}`}
          style={{ boxShadow: held() ? shadow("md") : undefined }}
        >
          <View class="flex-1 min-w-0">
            <TunePicker
              testID={`ladder-rung-picker-${rung.model}`}
              tree={rungTree}
              label={named(rung)}
              mark={rungShown().mark}
              value={rungShown().value}
              level={rungShown().level}
              aside={rungShown().aside}
              title={rungShown().title}
              sheetTitle={t().modelLadder.title}
              disabled={ladder.busy}
              variant="field"
              size="sm"
              placement="bottom"
              cascade="auto"
            />
          </View>
          <View
            role="button"
            testID={`ladder-remove-${rung.model}`}
            accessibilityLabel={t().modelLadder.remove(rung.model)}
            tooltip={tip(t().modelLadder.remove(rung.model))}
            disabled={ladder.busy}
            onPress={() => void ladder.save(ladder.rungs.filter((_, at) => at !== index()))}
            class={`cursor-pointer select-none disabled:cursor-default ${buttonClass} disabled:opacity-[0.4]`}
          >
            <Text class={`text-ink-muted ${phone() ? "text-[18px]" : "text-[16px]"}`}>×</Text>
          </View>
          {/* Not disabled while a save is out: the arrow keys would lose the focus they move with. */}
          <View
            role="button"
            focusable
            testID={`ladder-grip-${rung.model}`}
            accessibilityLabel={t().modelLadder.move(rung.model)}
            accessibilityState={{ disabled: ladder.busy }}
            tooltip={tip(t().modelLadder.move(rung.model))}
            onPress={() => gripFocus.set(index())}
            onFocus={() => gripFocus.set(index())}
            onBlur={() => untracked(() => gripFocus() === index() && gripFocus.set(null))}
            class={`cursor-grab select-none ${buttonClass}`}
            {...pan.panHandlers}
          >
            <Icon name="grip" size={12} filled class={held() ? "tint-brand" : "tint-ink-muted"} />
          </View>
        </View>
      </View>
    );
  };

  return (
    <If when={ladder.available}>
      <View
        role="region"
        testID="model-ladder"
        accessibilityLabel={t().modelLadder.title}
        class={`flex-col gap-[10px] bg-pane border border-line rounded-(--radius-md) min-w-0 ${phone() ? "p-3" : "px-[14px] py-3"}`}
        style={{ boxShadow: phone() ? undefined : shadow("xs") }}
      >
        <If when={ladder.failed}>
          <Text role="alert" testID="ladder-error" class="text-[12px] text-danger-text">
            {t().modelLadder.failed}
          </Text>
        </If>
        <If when={ladder.rungs.length > 0} else={<Text testID="ladder-empty" class={mutedText}>{t().modelLadder.empty}</Text>}>
          {/* The colours' legend: words too, since a colour alone says nothing to some. */}
          <If when={ladder.rungs.length > 1}>
            <View testID="ladder-scale" accessible={false} class="flex-row items-center gap-2 max-w-[240px]">
              <Text class="text-[11px] text-ink-muted">{t().modelLadder.weaker}</Text>
              <View
                class="flex-1 h-1 rounded-[2px]"
                style={{ backgroundImage: `linear-gradient(to right, ${rungColor(0)}, ${rungColor(100)})` }}
              />
              <Text class="text-[11px] text-ink-muted">{t().modelLadder.stronger}</Text>
            </View>
          </If>
          <View class="flex-col min-w-0" style={{ gap: GAP }}>
            <Each of={ladder.rungs.slice()} key={(rung) => key(rung)}>
              {(rung, index) => row(rung(), index)}
            </Each>
          </View>
        </If>
        <If when={hasModelChoices(addSource) && ladder.rungs.length < MODEL_LADDER_MAX}>
          <View class={phone() ? "" : "max-w-[320px]"}>
            <TunePicker
              testID="ladder-add"
              tree={addTree}
              label={t().modelLadder.add}
              value=""
              placeholder={t().modelLadder.add}
              title={t().modelLadder.add}
              sheetTitle={t().modelLadder.add}
              disabled={ladder.busy}
              variant="field"
              size="sm"
              placement="bottom"
              cascade="auto"
            />
          </View>
        </If>
      </View>
    </If>
  );
}
