/**
 * A live page's `form` block (ADR 0120, addendum 2, decision 7): fields whose values live only in
 * this window (`livepage-state`, keyed by form and field id). The node's actions are buttons that
 * fill the values into a quote or copy template (`{form.<id>}`) through `ctx.runAction`; nothing is
 * written to files or the daemon. Buttons stay disabled until every required field is filled.
 *
 * Test ids: `livepage-form-<id>`, `livepage-field-<id>-<field>`, `livepage-form-action-<id>-<i>`.
 */
import { platform, Text, View } from "nsh";
import { ColorField, ColorPicker, ColorSwatch, Input, NumberInput, Radio, RadioGroup, Slider, TimeField } from "nsh/base";
import type { LivePageFormField, LivePageFormNode } from "@real-bot/protocol";
import { blockValueOf, setBlockValue } from "../../../m/pages/livepage-state.svelte.ts";
import { coerceFieldValue, formStateKey, formVars, requiredFilled, type FormValue } from "../../../m/pages/livepage-forms.ts";
import { runtime } from "../../../runtime";
import { Button } from "../../Button";
import { Checkbox } from "../../Checkbox";
import { DatePicker } from "../../DatePicker";
import { MultiSelect } from "../../MultiSelect";
import { Select } from "../../Select";
import { Segmented } from "../../spend/Segmented";
import { Switch } from "../../Switch";
import type { LivePageBlockProps } from "./block-ctx";

const WORDS = {
  zh: {
    note: "填的内容只留在这个窗口里，按按钮后填进输入框，由你发出。",
    none: "（未选）",
    optional: "",
    required: "必填",
  },
  en: {
    note: "What you fill in stays in this window; the button puts it into the message box for you to send.",
    none: "(none)",
    optional: "",
    required: "required",
  },
};

const LONG_INPUTS = new Set<LivePageFormField["input"]>(["textarea", "radio", "multiselect"]);
const FIELD_GAP = 16;
const TWO_COLUMNS_FROM = 640;

const inputClass =
  "w-full px-[10px] text-[13px] text-ink bg-input-bg border border-line rounded-(--radius-sm) focus:border-field-focus-border";

export function LivePageForm(props: LivePageBlockProps<LivePageFormNode>) {
  const { node, ctx } = props;
  const locale = () => (runtime.snapshot.settings.locale === "en" ? "en" : "zh");
  const w = () => WORDS[locale()];
  const narrow = () => !platform.desktop || props.width() < TWO_COLUMNS_FROM;
  const rowH = () => (narrow() ? "min-h-[44px]" : "min-h-[34px]");

  const valueOf = (f: LivePageFormField): FormValue =>
    coerceFieldValue(f, blockValueOf<unknown>(ctx.pageKey(), formStateKey(node.id, f.id), undefined));
  const setValue = (f: LivePageFormField, v: unknown) => setBlockValue(ctx.pageKey(), formStateKey(node.id, f.id), v);
  const allValues = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const f of node.fields) out[f.id] = valueOf(f);
    return out;
  };
  const ready = () => requiredFilled(node, allValues());

  const str = (f: LivePageFormField) => {
    const v = valueOf(f);
    return typeof v === "string" ? v : "";
  };
  const options = (f: LivePageFormField) => f.options ?? [];

  const control = (f: LivePageFormField) => {
    const label = f.label;
    switch (f.input) {
      case "text":
        return (
          <Input
            testID={`livepage-field-${node.id}-${f.id}-input`}
            value={str(f)}
            placeholder={f.placeholder}
            accessibilityLabel={label}
            onChange={(e) => setValue(f, e.value)}
            class={`${inputClass} ${rowH()}`}
          />
        );
      case "textarea":
        return (
          <Input
            testID={`livepage-field-${node.id}-${f.id}-input`}
            multiline
            submitBehavior="newline"
            value={str(f)}
            placeholder={f.placeholder}
            accessibilityLabel={label}
            onChange={(e) => setValue(f, e.value)}
            class={`${inputClass} min-h-[88px] py-[6px]`}
          />
        );
      case "number":
        return (
          <NumberInput
            testID={`livepage-field-${node.id}-${f.id}-input`}
            value={(() => {
              const v = valueOf(f);
              return typeof v === "number" ? v : null;
            })()}
            min={f.min}
            max={f.max}
            step={f.step}
            placeholder={f.placeholder}
            accessibilityLabel={label}
            onChange={(e) => setValue(f, e.value)}
            class={`flex-row items-center border border-line rounded-(--radius-sm) bg-input-bg ${rowH()}`}
            inputClass="flex-1 px-[10px] text-[13px] text-ink"
          />
        );
      case "slider": {
        const num = () => {
          const v = valueOf(f);
          return typeof v === "number" ? v : (f.min ?? 0);
        };
        return (
          <View class={`flex-row items-center gap-3 ${rowH()}`}>
            <Slider
              testID={`livepage-field-${node.id}-${f.id}-input`}
              class="flex-1"
              min={f.min ?? 0}
              max={f.max ?? 100}
              step={f.step ?? 1}
              value={num()}
              accessibilityLabel={label}
              trackClass="h-[24px] justify-center"
              indicatorClass="h-[4px] rounded-full bg-line"
              rangeClass="rounded-full bg-brand"
              thumbClass="w-[16px] h-[16px] rounded-full bg-brand"
              onChange={(e) => setValue(f, e.value as number)}
            />
            <Text class="w-[44px] text-right text-[12px] text-ink-muted">{String(num())}</Text>
          </View>
        );
      }
      case "switch":
        return (
          <View class={`flex-row items-center ${rowH()}`}>
            <Switch
              testID={`livepage-field-${node.id}-${f.id}-input`}
              label={label}
              checked={valueOf(f) === true}
              onChange={(v) => setValue(f, v)}
            />
          </View>
        );
      case "checkbox":
        return (
          <View class={`justify-center ${rowH()}`}>
            <Checkbox
              testID={`livepage-field-${node.id}-${f.id}-input`}
              label={f.placeholder ?? label}
              checked={valueOf(f) === true}
              onChange={(v) => setValue(f, v)}
            />
          </View>
        );
      case "radio":
        return (
          <RadioGroup class="flex-col gap-[6px]" accessibilityLabel={label}>
            {options(f).map((o) => (
              <Radio
                testID={`livepage-field-${node.id}-${f.id}-${o.value}`}
                accessibilityLabel={o.label}
                checked={str(f) === o.value}
                onChange={() => setValue(f, o.value)}
                class={`cursor-pointer select-none flex-row items-center gap-2 px-3 py-[6px] border rounded-(--radius-md) ${narrow() ? "min-h-[44px]" : ""} ${
                  str(f) === o.value ? "border-brand bg-accent-tint" : "border-line-subtle hover:border-line-hover"
                }`}
              >
                <Text class="text-[13px] text-ink">{o.label}</Text>
              </Radio>
            ))}
          </RadioGroup>
        );
      case "select":
        return (
          <Select
            testID={`livepage-field-${node.id}-${f.id}-input`}
            value={str(f)}
            options={options(f)}
            emptyLabel={w().none}
            placeholder={f.placeholder}
            ariaLabel={label}
            size={narrow() ? "default" : "sm"}
            onChange={(v) => setValue(f, v)}
          />
        );
      case "multiselect":
        return (
          <MultiSelect
            testID={`livepage-field-${node.id}-${f.id}-input`}
            values={(() => {
              const v = valueOf(f);
              return Array.isArray(v) ? v : [];
            })()}
            options={options(f)}
            placeholder={f.placeholder ?? label}
            ariaLabel={label}
            onChange={(v) => setValue(f, v)}
          />
        );
      case "segmented":
        return (
          <Segmented
            testID={`livepage-field-${node.id}-${f.id}-input`}
            label={label}
            items={options(f).map((o) => ({ value: o.value, label: o.label, testID: `livepage-field-${node.id}-${f.id}-${o.value}` }))}
            value={str(f)}
            onChange={(v) => setValue(f, v)}
          />
        );
      case "date":
        return (
          <DatePicker
            testID={`livepage-field-${node.id}-${f.id}-input`}
            value={str(f) || null}
            placeholder={f.placeholder}
            locale={locale()}
            ariaLabel={label}
            tall={narrow()}
            onChange={(v) => setValue(f, v)}
          />
        );
      case "time":
        return (
          <View class={`flex-row items-center px-[10px] border border-line rounded-(--radius-sm) bg-input-bg self-start ${rowH()}`}>
            <TimeField
              testID={`livepage-field-${node.id}-${f.id}-input`}
              accessibilityLabel={label}
              value={str(f) || null}
              onChange={(e) => setValue(f, e.value ?? "")}
              class="flex-row items-center"
              segmentClass="px-[2px] text-[13px] text-ink rounded-(--radius-sm) focus:bg-accent-tint"
              separatorClass="text-[13px] text-ink-muted"
            />
          </View>
        );
      case "color":
        return (
          <ColorPicker value={str(f) || "#000000"} onChange={(e) => setValue(f, e.formatted)}>
            <View class={`flex-row items-center gap-2 ${rowH()}`}>
              <ColorSwatch class="w-[24px] h-[24px] rounded-(--radius-sm) border border-line" />
              <ColorField
                testID={`livepage-field-${node.id}-${f.id}-input`}
                accessibilityLabel={label}
                class="w-[120px] px-2 py-[4px] text-[13px] text-ink bg-input-bg border border-line rounded-(--radius-sm)"
              />
            </View>
          </ColorPicker>
        );
    }
  };

  const colW = () => (narrow() ? undefined : (props.width() - FIELD_GAP) / 2);
  const fieldStyle = (f: LivePageFormField) => {
    const half = colW();
    return half !== undefined && !LONG_INPUTS.has(f.input) ? { width: Math.floor(half) } : { width: "100%" as const };
  };

  return (
    <View testID={`livepage-form-${node.id}`} class="gap-3 min-w-0">
      <If when={node.title}>{(title) => <Text role="header" class="text-[14px] font-semibold text-ink">{title()}</Text>}</If>
      <View class="flex-row flex-wrap" style={{ columnGap: FIELD_GAP, rowGap: 12 }}>
        {node.fields.map((f) => (
          <View testID={`livepage-field-${node.id}-${f.id}`} class="gap-[4px] min-w-0" style={fieldStyle(f)}>
            <Text class={`text-ink-muted ${narrow() ? "text-[12px]" : "text-[11px]"} font-medium`}>
              {f.label}
              <If when={f.required}>
                <Text class="text-danger-text">{" *"}</Text>
              </If>
            </Text>
            {control(f)}
            <If when={f.hint}>{(hint) => <Text class="text-[11px] leading-[1.4] text-ink-muted">{hint()}</Text>}</If>
          </View>
        ))}
      </View>
      <If when={(node.actions ?? []).length > 0}>
        <View class="flex-row flex-wrap items-center gap-2">
          {(node.actions ?? []).map((action, i) => (
            <Button
              testID={`livepage-form-action-${node.id}-${i}`}
              variant={i === 0 ? "primary" : "secondary"}
              size={narrow() ? "lg" : "sm"}
              disabled={!ready()}
              onPress={() => ctx.runAction(action, [], formVars(node, allValues(), locale()))}
            >
              {ctx.actionLabel(action)}
            </Button>
          ))}
        </View>
        <Text class="text-[11px] text-ink-muted">{w().note}</Text>
      </If>
    </View>
  );
}
