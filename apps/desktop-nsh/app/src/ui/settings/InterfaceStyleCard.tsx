/**
 * The style layer of the interface profile (ADR 0117 decision 7) as Settings shows it: corners,
 * shadows, the conversation's width and the font, each a closed choice with the app's own first.
 * A pick patches the profile through `editInterfaceOrToast`, so every window and phone takes it.
 * A runtime older than the layer refuses a change naming it: the card says to update instead.
 *
 * Props: `style` (the profile's; absent from an older runtime); `keeps` (the runtime keeps the
 * layer); `phone` (the conversation's width, which a phone never shows, is left out).
 * Test ids: `style-<key>` on each group, `style-<key>-<value>` on its choices, `style-needs-update`.
 */
import { Text, View } from "nsh";
import { INTERFACE_STYLE_SPECS, type InterfaceStyle, type InterfaceStyleKey } from "@real-bot/protocol";
import { copy, runtime } from "../../runtime";
import { editInterfaceOrToast } from "../../m/settings/interface-edit.ts";
import { InterfaceSegmented } from "./InterfaceSegmented";
import { SettingsCard } from "./SettingsCard";
import { SettingsRow } from "./SettingsRow";

const KEYS: readonly InterfaceStyleKey[] = ["radius", "elevation", "chat_width", "font"];

export function InterfaceStyleCard(props: { style: InterfaceStyle | undefined; keeps: boolean; phone: boolean }) {
  const t = () => copy();
  const c = () => t().ui.style;
  const keys = () => KEYS.filter((key) => !(props.phone && key === "chat_width"));
  const labels = (key: InterfaceStyleKey) => c()[key] as unknown as Record<string, string> & { name: string; hint: string };

  function choose(key: InterfaceStyleKey, value: string): void {
    const fallback = INTERFACE_STYLE_SPECS[key].values[0];
    void editInterfaceOrToast(runtime, { style: { [key]: value === fallback ? null : value } });
  }

  return (
    <SettingsCard testID="interface-style">
      <Text role="header" class="text-[14px] font-semibold text-ink">{t().ui.sections.style}</Text>
      <If
        when={props.keeps}
        else={<Text testID="style-needs-update" class="text-[13px] leading-[1.5] text-ink-muted">{c().needsUpdate}</Text>}
      >
        <Text class="text-[12px] leading-[1.5] text-ink-muted">{c().intro}</Text>
        <View class="flex-col border-t border-line-subtle">
          <Each of={keys()} key={(key) => key}>
            {(key) => {
              const values = INTERFACE_STYLE_SPECS[key()].values;
              const current = () => (props.style?.[key()] as string | undefined) ?? values[0]!;
              return (
                <SettingsRow title={labels(key()).name} titleId={`interface-style-${key()}`} desc={labels(key()).hint} last={key() === keys()[keys().length - 1]}>
                  <InterfaceSegmented
                    testID={`style-${key()}`}
                    ariaLabel={labels(key()).name}
                    value={current()}
                    onPick={(value) => choose(key(), value)}
                    options={values.map((value) => ({ value, label: labels(key())[value] ?? value, testID: `style-${key()}-${value}` }))}
                  />
                </SettingsRow>
              );
            }}
          </Each>
        </View>
      </If>
    </SettingsCard>
  );
}
