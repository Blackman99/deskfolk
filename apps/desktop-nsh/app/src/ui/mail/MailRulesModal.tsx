/**
 * Modal editor for declarative Mail Rules and Smart Mailboxes (ADR 0125).
 */
import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { MailFilterField, MailFilterOperator, MailFlagColor, MailRuleAction } from "@real-bot/protocol";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Modal } from "../Modal";
import { Select } from "../Select";

export function MailRulesModal(props: {
  open: boolean;
  mode: "rules" | "smart";
  onClose: () => void;
}) {
  const m = () => copy().mail;
  const name = signal("");
  const match = signal<"all" | "any">("all");
  const field = signal<MailFilterField>("from");
  const op = signal<MailFilterOperator>("contains");
  const value = signal("");
  const actionType = signal<MailRuleAction["type"]>("set_flag");
  const flagColor = signal<MailFlagColor>("orange");

  async function saveNew(): Promise<void> {
    const api = runtime.client;
    if (!api || !name().trim()) return;
    const filter = {
      match: match(),
      conditions: [{ field: field(), op: op(), value: value().trim() }],
    };
    try {
      if (props.mode === "smart") {
        await api.saveMailSmartMailbox({ name: name().trim(), filter });
      } else {
        const action: MailRuleAction =
          actionType() === "set_flag"
            ? { type: "set_flag", color: flagColor() }
            : actionType() === "mark_read"
              ? { type: "mark_read" }
              : actionType() === "mark_junk"
                ? { type: "mark_junk" }
                : { type: "move_trash" };
        await api.saveMailRule({ name: name().trim(), filter, actions: [action] });
      }
      name.set("");
      value.set("");
      showToast(m().save);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <If when={props.open}>
      <Modal
        testID="mail-rules-modal"
        closeLabel={copy().common.close}
        backLabel={copy().common.back}
        pageOnPhone
        onClose={props.onClose}
        title={props.mode === "smart" ? m().smartBoxTitle : m().rulesTitle}
      >
      <Scroll class="max-h-[540px] px-4 py-3">
        <View class="flex-col gap-3">
          {/* Existing items */}
          <If when={props.mode === "smart"}>
            <Each of={mailStore.smartMailboxes()} key={(b) => b.id}>
              {(box) => (
                <View class="flex-row items-center justify-between px-3 py-2 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
                  <Text class="text-[13px] font-medium text-ink">{box().name}</Text>
                  <Button size="sm" variant="ghost" onPress={() => void runtime.client?.deleteMailSmartMailbox(box().id)}>
                    {m().delete}
                  </Button>
                </View>
              )}
            </Each>
          </If>
          <If when={props.mode === "rules"}>
            <Each of={mailStore.rules()} key={(r) => r.id}>
              {(rule) => (
                <View class="flex-row items-center justify-between px-3 py-2 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
                  <Text class="text-[13px] font-medium text-ink">{rule().name}</Text>
                  <Button size="sm" variant="ghost" onPress={() => void runtime.client?.deleteMailRule(rule().id)}>
                    {m().delete}
                  </Button>
                </View>
              )}
            </Each>
          </If>

          {/* New item form */}
          <View class="flex-col gap-2 pt-2 border-t border-line">
            <Text class="text-[12px] font-semibold text-ink-secondary">
              {props.mode === "smart" ? m().newSmartBox : m().newRule}
            </Text>
            <Input
              testID="mail-rule-name"
              value={name()}
              onChange={(e) => name.set(e.value)}
              placeholder="Name"
              class="h-8 px-2.5 text-[13px] bg-sidebar-bg border border-line rounded-(--radius-control-sm) text-ink"
            />
            <Select
              value={match()}
              options={[
                { value: "all", label: m().matchAll },
                { value: "any", label: m().matchAny },
              ]}
              onChange={(v) => match.set(v as "all" | "any")}
            />
            <View class="flex-row items-center gap-2">
              <View class="flex-1">
                <Select
                  value={field()}
                  options={[
                    { value: "from", label: m().from },
                    { value: "subject", label: m().subject },
                    { value: "body", label: "Body" },
                    { value: "is_unread", label: m().markUnread },
                    { value: "is_vip", label: m().viewVip },
                    { value: "has_attachment", label: "Has attachment" },
                  ]}
                  onChange={(v) => field.set(v as MailFilterField)}
                />
              </View>
              <View class="flex-1">
                <Select
                  value={op()}
                  options={[
                    { value: "contains", label: "contains" },
                    { value: "equals", label: "equals" },
                    { value: "is_true", label: "is true" },
                    { value: "is_false", label: "is false" },
                  ]}
                  onChange={(v) => op.set(v as MailFilterOperator)}
                />
              </View>
            </View>
            <If when={op() !== "is_true" && op() !== "is_false"}>
              <Input
                testID="mail-rule-value"
                value={value()}
                onChange={(e) => value.set(e.value)}
                placeholder="Match text…"
                class="h-8 px-2.5 text-[13px] bg-sidebar-bg border border-line rounded-(--radius-control-sm) text-ink"
              />
            </If>
            <If when={props.mode === "rules"}>
              <View class="flex-row items-center gap-2">
                <View class="flex-1">
                  <Select
                    value={actionType()}
                    options={[
                      { value: "set_flag", label: m().flag },
                      { value: "mark_read", label: m().markRead },
                      { value: "mark_junk", label: m().junk },
                      { value: "move_trash", label: m().trash },
                    ]}
                    onChange={(v) => actionType.set(v as MailRuleAction["type"])}
                  />
                </View>
                <If when={actionType() === "set_flag"}>
                  <View class="flex-1">
                    <Select
                      value={flagColor()}
                      options={[
                        { value: "red", label: m().flagColors.red },
                        { value: "orange", label: m().flagColors.orange },
                        { value: "yellow", label: m().flagColors.yellow },
                        { value: "green", label: m().flagColors.green },
                        { value: "blue", label: m().flagColors.blue },
                        { value: "purple", label: m().flagColors.purple },
                        { value: "gray", label: m().flagColors.gray },
                      ]}
                      onChange={(v) => flagColor.set(v as MailFlagColor)}
                    />
                  </View>
                </If>
              </View>
            </If>
            <View class="flex-row justify-end gap-2 pt-2">
              <Button size="sm" variant="ghost" onPress={props.onClose}>{m().cancel}</Button>
              <Button testID="mail-rule-save" size="sm" variant="primary" disabled={!name().trim()} onPress={() => void saveNew()}>
                {m().save}
              </Button>
            </View>
          </View>
        </View>
      </Scroll>
    </Modal>
    </If>
  );
}
