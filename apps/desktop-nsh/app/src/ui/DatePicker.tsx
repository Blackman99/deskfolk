/**
 * The app's date picker: one ISO date (`YYYY-MM-DD`) picked from a calendar in a popup under the
 * field on a desktop and as a sheet from the bottom on a phone. Built on nsh/base's `DatePicker`,
 * so the calendar navigation (arrows, Home/End, Page Up/Down, month/year views, Escape), focus and
 * what screen readers hear are NSH's; this supplies the theme styling, localized labels and trigger.
 */
import { platform, signal, Text, View } from "nsh";
import { DatePicker as BaseDatePicker, type CalendarEntry } from "nsh/base";
import { Icon } from "./Icon";
import { SCRIM_BLUR, shadow } from "./styles";

const WEEKDAYS = {
  zh: ["日", "一", "二", "三", "四", "五", "六"],
  en: ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"],
} as const;

const MONTHS = {
  zh: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
} as const;

export function DatePicker(props: {
  value?: string | null;
  placeholder?: string;
  locale?: "zh" | "en";
  ariaLabel?: string;
  disabled?: boolean;
  error?: boolean;
  /** Taller touch target for narrow / phone layouts. */
  tall?: boolean;
  placement?: "bottom" | "top";
  align?: "start" | "center" | "end";
  class?: string;
  testID?: string;
  onChange?: (value: string) => void;
}) {
  const open = signal(false);
  const locale = () => props.locale ?? "zh";
  const value = () => (props.value ? props.value.slice(0, 10) : null);
  const phone = () => !platform.desktop;

  const renderItem = (item: CalendarEntry) => {
    if (item.kind === "previous" || item.kind === "next") {
      return (
        <View
          class={`items-center justify-center rounded-(--radius-sm) border border-transparent group-hover:bg-line-subtle group-focus-visible:border-field-focus-border group-disabled:opacity-30 ${phone() ? "w-[36px] h-[36px]" : "w-[28px] h-[28px]"}`}
        >
          <Icon
            name={item.kind === "previous" ? "chevron-left" : "chevron-right"}
            size={12}
            class="tint-ink-secondary group-hover:tint-ink"
          />
        </View>
      );
    }
    if (item.kind === "monthToggle" || item.kind === "yearToggle") {
      return (
        <View
          class={`items-center justify-center rounded-(--radius-sm) border border-transparent px-2 group-hover:bg-line-subtle group-focus-visible:border-field-focus-border group-selected:bg-accent-tint group-selected:border-accent-border ${phone() ? "h-[36px]" : "h-[28px]"}`}
        >
          <Text class={`font-semibold text-ink group-selected:text-brand ${phone() ? "text-[14px]" : "text-[13px]"}`}>
            {item.kind === "monthToggle"
              ? MONTHS[locale()][item.value - 1]
              : locale() === "zh"
                ? `${item.value}年`
                : String(item.value)}
          </Text>
        </View>
      );
    }
    if (item.kind === "weekday") {
      return (
        <View class={`cursor-default w-full items-center justify-center ${phone() ? "h-[28px]" : "h-[24px]"}`}>
          <Text class="text-[11px] font-medium text-ink-muted">{WEEKDAYS[locale()][item.value]}</Text>
        </View>
      );
    }
    if (item.kind === "month" || item.kind === "year") {
      return (
        <View
          class={`w-full items-center justify-center rounded-(--radius-sm) border border-transparent group-hover:bg-line-subtle group-focus-visible:border-field-focus-border group-selected:bg-brand group-selected:border-brand group-selected:group-hover:bg-brand ${phone() ? "h-[42px]" : "h-[34px]"}`}
        >
          <Text class={`tabular-nums text-ink group-selected:text-on-accent group-selected:font-semibold ${phone() ? "text-[14px]" : "text-[12px]"}`}>
            {item.kind === "month" ? MONTHS[locale()][item.value - 1] : String(item.value)}
          </Text>
        </View>
      );
    }
    // Day cell: `data-today` and `data-outside` rank above `selected` in NSH's variant table, so
    // `selected` is combined with them explicitly so the chosen day always shows the brand fill.
    return (
      <View
        class={`w-full items-center justify-center rounded-(--radius-sm) border border-transparent group-hover:bg-line-subtle group-focus-visible:border-field-focus-border group-data-today:border-accent-border group-data-today:bg-accent-tint group-selected:bg-brand group-selected:border-brand group-selected:group-hover:bg-brand group-data-today:group-selected:bg-brand group-data-today:group-selected:border-brand group-data-outside:group-selected:bg-brand group-data-outside:group-selected:border-brand group-disabled:opacity-35 ${phone() ? "h-[40px]" : "h-[32px]"}`}
      >
        <Text
          class={`tabular-nums ${phone() ? "text-[14px]" : "text-[12px]"} text-ink group-data-outside:text-muted-light group-data-today:text-brand group-data-today:font-semibold group-selected:text-on-accent group-selected:font-semibold group-data-today:group-selected:text-on-accent group-data-outside:group-selected:text-on-accent`}
        >
          {String(item.value)}
        </Text>
      </View>
    );
  };

  return (
    <BaseDatePicker
      class={props.class ?? "w-full"}
      value={value()}
      open={open()}
      onOpenChange={(e) => open.set(e.open)}
      disabled={props.disabled}
      accessibilityLabel={props.ariaLabel}
      firstDayOfWeek={locale() === "zh" ? 1 : 0}
      previousAccessibilityLabel={locale() === "zh" ? "上个月" : "Previous month"}
      nextAccessibilityLabel={locale() === "zh" ? "下个月" : "Next month"}
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={4}
      margin={8}
      popupClass={`bg-pane border border-line ${phone() ? "border-b-0 rounded-t-(--radius-lg) px-4 pt-4 pb-6" : "rounded-(--radius-md) p-3 w-[280px]"}`}
      popupStyle={{ boxShadow: shadow("menu") }}
      backdropClass="bg-modal-backdrop"
      backdropStyle={SCRIM_BLUR}
      calendarClass="gap-2"
      headerClass="gap-1 pb-1"
      bodyClass="gap-1"
      monthClass="gap-[2px]"
      rowClass="gap-[2px]"
      itemClass="group cursor-pointer select-none disabled:cursor-default"
      renderItem={renderItem}
      onChange={(e) => {
        props.onChange?.(typeof e.value === "string" ? e.value.slice(0, 10) : "");
      }}
      trigger={
        <View
          testID={props.testID}
          accessibilityLabel={props.ariaLabel}
          class={`cursor-pointer select-none disabled:cursor-default flex-row items-center gap-2 w-full px-[10px] border rounded-(--radius-sm) bg-input-bg disabled:opacity-[0.45] disabled:bg-line-subtle ${props.tall ? "h-[40px]" : "h-[38px]"} ${open() ? "border-field-focus-border" : `hover:border-line-hover hover:bg-line-subtle ${props.error ? "border-danger" : "border-line"}`}`}
          style={{ boxShadow: props.disabled ? undefined : shadow("xs") }}
        >
          <Icon name="calendar" size={12} class={open() ? "tint-brand" : "tint-ink-muted"} />
          <Text class={`flex-1 tabular-nums text-[13px] ${value() ? "text-ink font-medium" : "text-ink-muted"}`}>
            {value() ?? props.placeholder ?? ""}
          </Text>
        </View>
      }
    />
  );
}
