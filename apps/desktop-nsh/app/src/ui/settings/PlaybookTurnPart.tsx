/**
 * What a Bot's turn is given in an engine (`settings/PlaybookTurnPart.svelte`, ADR 0103):
 * appended engine-specific System rules (recommended, preserved across built-in updates), full System
 * replacement (advanced), and which groups of the app's tools it is offered.
 *
 * Props: `playbook`; `locale`; `api` (reads the built-in text); `onsave(diff)`; `saving`; `error`.
 * Test ids: `engine-append-part`, `engine-append-write`, `engine-append-clear`, `engine-append`,
 * `engine-append-save`, `engine-append-cancel`, `engine-system-write`, `engine-system-restore`,
 * `engine-system`, `engine-system-save`, `engine-system-cancel`, `engine-tool-<kind>`.
 */
import { ENGINE_TOOL_KINDS, PLAYBOOK_APPEND_MAX, type EngineToolKind, type Locale, type Playbook, type PlaybookDiff } from "@real-bot/protocol";
import { effect, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import { copy } from "../../runtime";
import type { MessengerApi } from "../../m/messenger-api.ts";
import type { PlaybookSaveError } from "../../m/settings/playbooks.svelte.ts";
import { Button } from "../Button";
import { Switch } from "../Switch";

export function PlaybookTurnPart(props: {
  playbook: Playbook;
  locale: Locale;
  api: MessengerApi | null;
  onsave: (diff: PlaybookDiff) => void | Promise<unknown>;
  saving: boolean;
  error: PlaybookSaveError | null;
}) {
  const c = () => copy().playbooks.turn;
  const own = () => props.playbook.diff.system?.[props.locale] ?? null;
  const ownAppend = () => props.playbook.diff.system_append?.[props.locale] ?? null;
  /** The full System text being written; null while closed. */
  const draft = signal<string | null>(null);
  /** The appended System rules being written; null while closed. */
  const appendDraft = signal<string | null>(null);
  const loadFailed = signal(false);

  // Another engine shown: what is open was about the one before.
  effect(() => {
    void props.playbook.id;
    untracked(() => {
      draft.set(null);
      appendDraft.set(null);
      loadFailed.set(false);
    });
  });

  function writeAppend(): void {
    appendDraft.set(ownAppend() ?? "");
  }

  function withAppend(text: string | null): PlaybookDiff {
    const { [props.locale]: _gone, ...others } = props.playbook.diff.system_append ?? {};
    const system_append = text === null ? others : { ...others, [props.locale]: text };
    const { system_append: _before, ...diff } = props.playbook.diff;
    return Object.keys(system_append).length > 0 ? { ...diff, system_append } : diff;
  }

  async function saveAppend(): Promise<void> {
    const text = appendDraft();
    if (text === null) return;
    const trimmed = text.trim();
    await props.onsave(withAppend(trimmed ? trimmed : null));
    appendDraft.set(null);
  }

  async function clearAppend(): Promise<void> {
    await props.onsave(withAppend(null));
    appendDraft.set(null);
  }

  async function write(): Promise<void> {
    loadFailed.set(false);
    const mine = own();
    if (mine !== null) {
      draft.set(mine);
      return;
    }
    try {
      draft.set(props.api ? (await props.api.playbookSystem(props.playbook.id, props.locale)).text : null);
    } catch {
      loadFailed.set(true);
    }
  }

  function withSystem(text: string | null): PlaybookDiff {
    const { [props.locale]: _gone, ...others } = props.playbook.diff.system ?? {};
    const system = text === null ? others : { ...others, [props.locale]: text };
    const { system: _before, ...diff } = props.playbook.diff;
    return Object.keys(system).length > 0 ? { ...diff, system } : diff;
  }

  async function save(): Promise<void> {
    const text = draft();
    if (text === null || !text.trim()) return;
    await props.onsave(withSystem(text));
    draft.set(null);
  }

  async function restore(): Promise<void> {
    await props.onsave(withSystem(null));
    draft.set(null);
  }

  function setTool(kind: EngineToolKind, offered: boolean): void {
    const off = (props.playbook.diff.tools_off ?? []).filter((other) => other !== kind);
    const { tools_off: _before, ...diff } = props.playbook.diff;
    const next = offered ? off : [...off, kind];
    void props.onsave(next.length > 0 ? { ...diff, tools_off: next } : diff);
  }

  const partClass = "gap-2 mt-2 pt-3 border-t border-line min-w-0";
  const titleClass = "text-[12px] font-semibold text-ink-secondary";
  const hintClass = "text-[12px] leading-[1.5] text-ink-secondary";

  return (
    <>
      <View testID="engine-append-part" class={partClass}>
        <Text role="header" class={titleClass}>{c().append}</Text>
        <Text class={hintClass}>{ownAppend() === null ? c().appendNone : c().appendOwn}</Text>
        <If
          when={appendDraft() === null}
          else={
            <>
              <Input
                testID="engine-append"
                multiline
                submitBehavior="newline"
                maxLength={PLAYBOOK_APPEND_MAX}
                placeholder={c().appendPlaceholder}
                accessibilityLabel={c().append}
                value={appendDraft() ?? ""}
                onChange={(e) => appendDraft.set(e.value)}
                class="w-full min-h-[96px] px-2 py-[6px] text-[12px] text-ink bg-input-bg border border-line rounded-(--radius-sm) focus:border-field-focus-border"
              />
              <View class="flex-row flex-wrap gap-2">
                <Button testID="engine-append-save" size="sm" variant="primary" disabled={props.saving || !(appendDraft() ?? "").trim()} onPress={() => void saveAppend()}>
                  {c().save}
                </Button>
                <Button testID="engine-append-cancel" size="sm" variant="ghost" disabled={props.saving} onPress={() => appendDraft.set(null)}>
                  {copy().playbooks.cancel}
                </Button>
              </View>
            </>
          }
        >
          <If when={ownAppend() !== null}>
            <Text class="px-2 py-1 text-[11px] leading-[1.5] font-mono text-ink bg-chip border border-line rounded-(--radius-sm)">{ownAppend()}</Text>
          </If>
          <View class="flex-row flex-wrap gap-2">
            <Button testID="engine-append-write" size="sm" disabled={props.saving} onPress={writeAppend}>
              {ownAppend() === null ? c().appendWrite : c().appendEdit}
            </Button>
            <If when={ownAppend() !== null}>
              <Button testID="engine-append-clear" size="sm" variant="ghost" disabled={props.saving} onPress={() => void clearAppend()}>
                {c().appendClear}
              </Button>
            </If>
          </View>
        </If>
      </View>

      <View testID="engine-system-part" class={partClass}>
        <Text role="header" class={titleClass}>{c().system}</Text>
        <Text class={hintClass}>{own() === null ? c().systemBuiltin : c().systemOwn}</Text>
        <If
          when={draft() === null}
          else={
            <>
              <Input
                testID="engine-system"
                multiline
                submitBehavior="newline"
                accessibilityLabel={c().system}
                value={draft() ?? ""}
                onChange={(e) => draft.set(e.value)}
                class="w-full min-h-[180px] px-2 py-[6px] text-[12px] text-ink bg-input-bg border border-line rounded-(--radius-sm) focus:border-field-focus-border"
              />
              <Text class={hintClass}>{c().writeHint}</Text>
              <View class="flex-row flex-wrap gap-2">
                <Button testID="engine-system-save" size="sm" variant="primary" disabled={props.saving || !(draft() ?? "").trim()} onPress={() => void save()}>
                  {c().save}
                </Button>
                <Button testID="engine-system-cancel" size="sm" variant="ghost" disabled={props.saving} onPress={() => draft.set(null)}>
                  {copy().playbooks.cancel}
                </Button>
              </View>
            </>
          }
        >
          <View class="flex-row flex-wrap gap-2">
            <Button testID="engine-system-write" size="sm" disabled={props.saving} onPress={() => void write()}>
              {own() === null ? c().write : c().edit}
            </Button>
            <If when={own() !== null}>
              <Button testID="engine-system-restore" size="sm" variant="ghost" disabled={props.saving} onPress={() => void restore()}>
                {c().restore}
              </Button>
            </If>
          </View>
          <If when={loadFailed()}>
            <Text role="alert" class="text-[12px] text-danger-text">{copy().playbooks.failed}</Text>
          </If>
        </If>
        <If when={props.error}>
          <Text role="alert" class="text-[12px] text-danger-text">{props.error === "conflict" ? copy().playbooks.conflict : copy().playbooks.failed}</Text>
        </If>
      </View>

      <View testID="engine-tools-part" class={partClass}>
        <Text role="header" class={titleClass}>{c().tools}</Text>
        <Text class={hintClass}>{c().toolsHint}</Text>
        {() =>
          ENGINE_TOOL_KINDS.map((kind) => (
            <View class="flex-row items-center justify-between gap-3">
              <Text class="text-[13px] text-ink">{copy().prompts.toolKinds[kind]}</Text>
              <Switch
                testID={`engine-tool-${kind}`}
                label={copy().prompts.toolKinds[kind]}
                disabled={props.saving}
                checked={!(props.playbook.diff.tools_off ?? []).includes(kind)}
                onChange={(offered) => setTool(kind, offered)}
              />
            </View>
          ))
        }
      </View>
    </>
  );
}
