/**
 * The confirmation before a loss (`overlays/DangerDialog.svelte`): a compact, single-surface alert
 * dialog showing what will go (with the target's agent logo when applicable), the consequences,
 * an optional box (`copy.option`, "delete its files too") kept by the caller, and clear actions.
 * While `busy` the confirm button says `copy.busy` and turns, and nothing closes the dialog:
 * deleting a group can take seconds, and the wait must not look like a press that did nothing.
 */
import { Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import type { BotRunner, ProjectAgent } from "@real-bot/protocol";
import type { DangerCopy } from "../../m/overlays/danger-confirm.ts";
import { viewportSize } from "../../platform/viewport";
import { WheelLayer } from "../../platform/wheel-layer";
import { copy as appCopy } from "../../runtime";
import { Checkbox } from "../Checkbox";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { InModal, narrowWindow } from "../Modal";
import { AgentLogo } from "../settings/AgentLogo";
import { SCRIM_BLUR, shadow } from "../styles";

export type { DangerCopy };

export function DangerDialog(props: {
  copy: DangerCopy;
  onDismiss: () => void;
  onConfirm: () => void;
  busy?: boolean;
  /** Whether the `option` box is ticked; the caller keeps it, so confirming reads it there. */
  optionChecked?: boolean;
  onOptionChange?: (checked: boolean) => void;
  testID?: string;
}) {
  const phone = () => narrowWindow();
  const cardWidth = () => (phone() ? viewportSize().width - 32 : Math.min(400, viewportSize().width - 48));
  const cardMaxHeight = () => Math.round(viewportSize().height * 0.86);
  const dismiss = () => {
    if (!props.busy) props.onDismiss();
  };
  const confirmText = () => (props.busy ? (props.copy.busy ?? props.copy.confirm) : props.copy.confirm);

  return (
    <Dialog
      open
      animation="fade"
      closeOnEscape={!props.busy}
      closeOnBackdropPress={!props.busy}
      onCancel={dismiss}
      onOpenChange={(e) => {
        if (!e.open) dismiss();
      }}
      backdropClass="bg-modal-backdrop"
      backdropStyle={SCRIM_BLUR}
      class="m-auto bg-pane overflow-hidden rounded-(--radius-xl) border border-line"
      style={{
        width: cardWidth(),
        maxHeight: cardMaxHeight(),
        boxShadow: shadow("dialog"),
      }}
    >
      <InModal.Provider value={true}>
        <WheelLayer>
          <View
            testID={props.testID ?? "danger-dialog"}
            role="alert"
            accessibilityLabel={props.copy.title}
            accessibilityState={{ busy: props.busy === true }}
            class="flex-col shrink min-h-0"
          >
            <Scroll testID="modal-scroll" class="shrink min-h-0">
              <View class={`flex-col gap-[14px] ${phone() ? "px-[18px] pt-[18px] pb-[14px]" : "px-5 pt-5 pb-4"}`}>
                <View class="flex-row items-center gap-[10px]">
                  <View
                    accessible={false}
                    class="w-[32px] h-[32px] rounded-(--radius-md) bg-danger-bg border border-danger-line items-center justify-center shrink-0"
                  >
                    <Icon name="alert-triangle" size={16} class="tint-danger-text" />
                  </View>
                  <Text role="header" class="flex-1 min-w-0 text-[15px] font-semibold leading-[1.35] text-ink line-clamp-1">
                    {props.copy.title}
                  </Text>
                  <IconButton
                    icon="x"
                    size="sm"
                    label={appCopy().common.close}
                    testID="modal-close"
                    disabled={props.busy}
                    onPress={dismiss}
                  />
                </View>

                <If when={props.copy.target}>
                  {(target: () => string) => (
                    <View
                      testID="danger-target"
                      class="flex-row items-center gap-[11px] px-3 py-[10px] rounded-(--radius-card-sm) border border-line bg-sidebar-bg"
                    >
                      <If when={props.copy.targetAgent}>
                        {(agent: () => BotRunner | ProjectAgent) => (
                          <View
                            testID="danger-target-logo"
                            accessible={false}
                            class="shrink-0 overflow-hidden"
                            style={{ borderRadius: 9 }}
                          >
                            <AgentLogo runner={agent()} size={34} />
                          </View>
                        )}
                      </If>
                      <View class="flex-1 min-w-0 gap-[2px]">
                        <Text class="text-[13px] font-semibold leading-[1.4] text-ink line-clamp-2">{target()}</Text>
                        <If when={props.copy.targetDetail}>
                          {(detail: () => string) => (
                            <Text testID="danger-target-detail" class="text-[12px] leading-[1.35] text-ink-muted line-clamp-1">
                              {detail()}
                            </Text>
                          )}
                        </If>
                      </View>
                    </View>
                  )}
                </If>

                <Text class="text-[13px] leading-[1.6] text-ink-secondary">{props.copy.body}</Text>

                <If when={props.copy.option}>
                  {(option: () => string) => (
                    <Checkbox
                      testID="danger-option"
                      label={option()}
                      checked={props.optionChecked === true}
                      disabled={props.busy}
                      onChange={(checked) => props.onOptionChange?.(checked)}
                      class={phone() ? "min-h-[44px] -my-1" : ""}
                    />
                  )}
                </If>
              </View>
            </Scroll>

            <View class={`flex-row justify-end gap-2 ${phone() ? "px-[18px] pb-[18px] pt-1" : "px-5 pb-5 pt-1"}`}>
              <View
                role="button"
                testID="danger-cancel"
                accessibilityLabel={props.copy.cancel}
                accessibilityState={{ disabled: props.busy === true }}
                disabled={props.busy}
                onPress={dismiss}
                class={`cursor-pointer select-none disabled:cursor-default flex-row items-center justify-center gap-[6px] border rounded-(--radius-control) px-4 active:scale-[0.97] disabled:opacity-[0.45] bg-btn-secondary-bg hover:bg-line-subtle border-line hover:border-line-hover ${phone() ? "flex-1 min-h-[44px]" : "h-[34px]"}`}
                style={{ boxShadow: shadow("xs") }}
              >
                <Text class="text-[13px] font-medium line-clamp-1 text-ink">{props.copy.cancel}</Text>
              </View>
              <View
                role="button"
                testID="danger-confirm"
                accessibilityLabel={confirmText()}
                accessibilityState={{ disabled: props.busy === true, busy: props.busy === true }}
                disabled={props.busy}
                onPress={props.onConfirm}
                class={`cursor-pointer select-none disabled:cursor-default flex-row items-center justify-center gap-[6px] border border-transparent rounded-(--radius-control) px-4 active:scale-[0.97] disabled:opacity-[0.55] bg-danger hover:opacity-90 ${phone() ? "flex-1 min-h-[44px]" : "h-[34px]"}`}
              >
                <If when={props.busy}>
                  <Icon name="spinner" size={12} class="animate-spin tint-on-danger" />
                </If>
                <Text class="text-[13px] font-semibold line-clamp-1 text-on-danger">{confirmText()}</Text>
              </View>
            </View>
          </View>
        </WheelLayer>
      </InModal.Provider>
    </Dialog>
  );
}
