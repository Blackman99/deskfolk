/**
 * A live page filter's control other than chips (ADR 0120, addendum 2, phase 2): a dropdown, a
 * segmented switch, a toggle, a date range or a number range. Selections of the value-based ones
 * (`select`, `segmented`, `toggle`) go through `onSelect` into the list's own filter state; the two
 * range kinds keep `{ from, to }` in the window's block values under `rangeKey`, which the list
 * reads back with `activeRanges` and hands to `filterAndSortRows`.
 *
 * Test ids: `livepage-filterctl-<nodeId>-<field>`.
 */
import { Text, View } from "nsh";
import { NumberInput } from "nsh/base";
import type { LivePageFilterSpec, LivePageRow } from "@real-bot/protocol";
import { dateBounds, numericBounds, rangeKey } from "../../../m/pages/livepage-forms.ts";
import { setBlockValue } from "../../../m/pages/livepage-state.svelte.ts";
import { readRange, type StoredRange } from "../../../m/pages/livepage-ranges.ts";
import { runtime } from "../../../runtime";
import { DatePicker } from "../../DatePicker";
import { MultiSelect } from "../../MultiSelect";
import { Select } from "../../Select";
import { Segmented } from "../../spend/Segmented";
import { Switch } from "../../Switch";

const WORDS = {
  zh: { all: "全部", from: "从", to: "到", min: "最小", max: "最大" },
  en: { all: "All", from: "From", to: "To", min: "Min", max: "Max" },
};

export function LivePageFilterControl(props: {
  pageKey: string;
  nodeId: string;
  spec: LivePageFilterSpec;
  options: string[];
  rows: LivePageRow[];
  selected: string[];
  onSelect: (values: string[]) => void;
  compact: boolean;
}) {
  const locale = () => (runtime.snapshot.settings.locale === "en" ? "en" : "zh");
  const w = () => WORDS[locale()];
  const tid = `livepage-filterctl-${props.nodeId}-${props.spec.field}`;
  const range = () => readRange(props.pageKey, props.nodeId, props.spec.field);
  const patchRange = (patch: StoredRange) =>
    setBlockValue(props.pageKey, rangeKey(props.nodeId, props.spec.field), { ...range(), ...patch });
  const fieldWidth = () => (props.compact ? "flex-1 min-w-[120px]" : "w-[150px]");
  const row = () => (props.compact ? "min-h-[44px]" : "");

  const caption = () => (
    <Text class={`text-ink-muted ${props.compact ? "text-[12px]" : "text-[11px]"} font-medium`}>{props.spec.label}</Text>
  );

  switch (props.spec.as) {
    case "select":
      return (
        <View testID={tid} class="gap-[4px] min-w-0">
          {caption()}
          <If
            when={props.spec.multi}
            else={
              <Select
                value={props.selected[0] ?? ""}
                options={props.options}
                emptyLabel={w().all}
                ariaLabel={props.spec.label}
                size={props.compact ? "default" : "sm"}
                class={props.compact ? "" : "min-w-[140px]"}
                onChange={(v) => props.onSelect(v ? [v] : [])}
              />
            }
          >
            <MultiSelect
              values={props.selected}
              options={props.options}
              placeholder={w().all}
              ariaLabel={props.spec.label}
              onChange={(v) => props.onSelect(v)}
            />
          </If>
        </View>
      );
    case "segmented":
      return (
        <View testID={tid} class="gap-[4px] min-w-0">
          {caption()}
          <Segmented
            label={props.spec.label}
            items={[{ value: "", label: w().all }, ...props.options.map((o) => ({ value: o, label: o }))]}
            value={props.selected[0] ?? ""}
            onChange={(v) => props.onSelect(v ? [v] : [])}
          />
        </View>
      );
    case "toggle":
      return (
        <View testID={tid} class={`flex-row items-center gap-2 ${row()}`}>
          <Switch
            testID={`${tid}-switch`}
            label={props.spec.label}
            size={props.compact ? "md" : "sm"}
            checked={props.selected.includes("__on")}
            onChange={(on) => props.onSelect(on ? ["__on"] : [])}
          />
          <Text class={`text-ink-secondary ${props.compact ? "text-[14px]" : "text-[12px]"}`}>{props.spec.label}</Text>
        </View>
      );
    case "date_range": {
      const bounds = () => dateBounds(props.rows, props.spec.field);
      const str = (v: string | number | undefined) => (typeof v === "string" ? v : "");
      return (
        <View testID={tid} class="gap-[4px] min-w-0">
          {caption()}
          <View class="flex-row items-center gap-2">
            <View class={fieldWidth()}>
              <DatePicker
                value={str(range().from) || null}
                placeholder={bounds()?.min ?? w().from}
                locale={locale()}
                ariaLabel={`${props.spec.label} ${w().from}`}
                tall={props.compact}
                onChange={(v) => patchRange({ from: v })}
              />
            </View>
            <Text class="text-[12px] text-ink-muted">{"–"}</Text>
            <View class={fieldWidth()}>
              <DatePicker
                value={str(range().to) || null}
                placeholder={bounds()?.max ?? w().to}
                locale={locale()}
                ariaLabel={`${props.spec.label} ${w().to}`}
                tall={props.compact}
                onChange={(v) => patchRange({ to: v })}
              />
            </View>
          </View>
        </View>
      );
    }
    case "range": {
      const bounds = () => numericBounds(props.rows, props.spec.field);
      const num = (v: string | number | undefined) => (typeof v === "number" ? v : null);
      const box = `flex-row items-center border border-line rounded-(--radius-sm) bg-input-bg ${props.compact ? "min-h-[44px]" : "min-h-[32px]"}`;
      return (
        <View testID={tid} class="gap-[4px] min-w-0">
          {caption()}
          <View class="flex-row items-center gap-2">
            <NumberInput
              class={`${box} ${fieldWidth()}`}
              inputClass="flex-1 px-2 text-[13px] text-ink"
              testID={`${tid}-from`}
              value={num(range().from)}
              min={bounds()?.min}
              max={bounds()?.max}
              placeholder={bounds() ? String(bounds()!.min) : w().min}
              accessibilityLabel={`${props.spec.label} ${w().min}`}
              onChange={(e) => patchRange({ from: e.value ?? undefined })}
            />
            <Text class="text-[12px] text-ink-muted">{"–"}</Text>
            <NumberInput
              class={`${box} ${fieldWidth()}`}
              inputClass="flex-1 px-2 text-[13px] text-ink"
              testID={`${tid}-to`}
              value={num(range().to)}
              min={bounds()?.min}
              max={bounds()?.max}
              placeholder={bounds() ? String(bounds()!.max) : w().max}
              accessibilityLabel={`${props.spec.label} ${w().max}`}
              onChange={(e) => patchRange({ to: e.value ?? undefined })}
            />
          </View>
        </View>
      );
    }
    default:
      return null;
  }
}
