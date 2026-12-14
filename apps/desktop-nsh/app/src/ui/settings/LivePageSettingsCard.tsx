/**
 * Settings › Behavior: live-page preferences (ADR 0120).
 * - Auto-open behaviour when an Agent or Bot presents a native live page (`tab | background | side | off`,
 *   stored locally on this machine so Bots cannot alter it).
 * - Opt-in isolated HTML live pages (`settings.live_page_html_enabled`, stored in the daemon, local
 *   Mac only — disabled on remote/phone clients and surfaces an explicit error on older daemons).
 */
import { signal, Text, View } from "nsh";
import { livePageAutoOpen } from "../../m/pages/livepage-auto-open-store.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { InterfaceSegmented } from "./InterfaceSegmented";
import { SettingsCard } from "./SettingsCard";
import { SettingsCardHeader } from "./SettingsCardHeader";
import { SettingsRow } from "./SettingsRow";

export function LivePageSettingsCard() {
  const lp = () => copy().livepage;
  const saving = signal(false);
  const errorText = signal<string | null>(null);
  const remoteClient = () => runtime.hosted || runtime.client?.kind === "remote";
  const htmlEnabled = () => runtime.snapshot.settings.live_page_html_enabled === true;

  async function toggleHtml(next: boolean): Promise<void> {
    if (saving() || remoteClient()) return;
    saving.set(true);
    errorText.set(null);
    const err = await runtime.patchSettings({ live_page_html_enabled: next });
    saving.set(false);
    if (err) {
      errorText.set(err.status === 422 ? lp().settingsHtmlOldDaemon : err.message || lp().settingsHtmlSaveFailed);
    }
  }

  return (
    <SettingsCard testID="settings-card-livepage">
      <SettingsCardHeader
        title={lp().settingsTitle}
        subtitle={lp().settingsSubtitle}
        icon={
          <View class="w-[30px] h-[30px] rounded-(--radius-md) bg-accent-tint items-center justify-center shrink-0">
            <Icon name="layout" class="tint-brand" />
          </View>
        }
      />
      <View class="flex-col border-t border-line-subtle mt-1">
        <SettingsRow
          title={lp().settingsAutoOpenTitle}
          titleId="livepage-auto-open-label"
          desc={lp().settingsAutoOpenDesc}
        >
          <InterfaceSegmented
            testID="livepage-auto-open-mode"
            ariaLabel={lp().settingsAutoOpenTitle}
            value={livePageAutoOpen.mode}
            onPick={(value) => livePageAutoOpen.set(value)}
            options={[
              { value: "tab", label: lp().settingsAutoOpenTab, testID: "livepage-auto-open-tab" },
              { value: "background", label: lp().settingsAutoOpenBackground, testID: "livepage-auto-open-background" },
              { value: "side", label: lp().settingsAutoOpenSide, testID: "livepage-auto-open-side" },
              { value: "off", label: lp().settingsAutoOpenOff, testID: "livepage-auto-open-off" },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title={lp().settingsHtmlTitle}
          titleId="livepage-html-label"
          desc={remoteClient() ? lp().settingsHtmlRemoteOnly : lp().settingsHtmlDesc}
          last
        >
          <Switch
            testID="livepage-html-toggle"
            checked={htmlEnabled()}
            disabled={remoteClient()}
            busy={saving()}
            label={lp().settingsHtmlTitle}
            onChange={(checked) => void toggleHtml(checked)}
          />
        </SettingsRow>
      </View>
      <If when={errorText()}>
        <Text testID="livepage-html-error" class="text-[12px] text-danger mt-1">
          {errorText()!}
        </Text>
      </If>
    </SettingsCard>
  );
}
