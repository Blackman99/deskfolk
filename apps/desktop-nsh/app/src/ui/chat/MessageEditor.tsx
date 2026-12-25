/**
 * A line of yours, changed in its own bubble (ADR 0063; `MessageEditor.svelte`). Respects the
 * interface profile's `send_key` setting just like the composer: by default Enter keeps the change
 * and Shift+Enter starts a new line, and with `mod_enter` ⌘/Ctrl+Enter keeps the change while Enter
 * starts a new line (⌘/Ctrl+Enter always saves, as in `ComposerEditor`). Esc leaves the line as it
 * was; an Enter that only confirms an input method's candidate is not a save. The words are plain
 * text: a name you mention is its `@Name`, as the line itself stores it.
 */
import { cleanup, effect, keymap, platform, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  COMPOSER_IME_IDLE,
  composerImeKeyAction,
  composerImeOnEnd,
  composerImeOnStart,
  composerImeOnUpdate,
  type ComposerImeState,
} from "../../m/chat/composer-ime";
import { interfaceBehaviour } from "../../m/interface/behaviour.svelte";
import { formatShortcut } from "../../m/keymap";
import { copy } from "../../runtime";
import { Button } from "../Button";
import { narrowWindow } from "../Modal";

/** The tallest the field grows before it scrolls inside. */
const MAX_HEIGHT = 360;
/** The field's own padding, top and bottom (the content size is of the text alone). */
const PAD = 16;

export function MessageEditor(props: {
  value: string;
  saving: boolean;
  /** Why the last save did not land, already in words. */
  error: string | null;
  onInput: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const MOD_ENTER = formatShortcut(["mod", "Enter"]);
  let ime: ComposerImeState = COMPOSER_IME_IDLE;
  let alive = true;
  const content = signal(0);
  const focused = signal(false);
  const height = () => Math.min(MAX_HEIGHT, Math.max(content() + PAD, 38));
  const modSends = () => interfaceBehaviour().send_key === "mod_enter";
  const hint = () => (modSends() ? copy().chat.modEditHint(MOD_ENTER) : copy().chat.editHint);

  const saveFromKey = (mod: boolean) => {
    const action = composerImeKeyAction({ isComposing: false, key: "Enter", keyCode: 0, metaKey: mod, ctrlKey: mod }, ime, Date.now());
    if (action === "swallow") {
      ime = COMPOSER_IME_IDLE;
      return;
    }
    if (action === "pass" && !props.saving) props.onSave();
  };

  cleanup(() => {
    alive = false;
  });

  // Before the window's own Escape chain: this one closes the editor, nothing behind it.
  keymap.bind("escape", () => props.onCancel(), { when: "always" });
  // ⌘/Ctrl+Enter always saves while this field has focus, matching `ComposerEditor`.
  effect(() => {
    if (!focused()) return;
    return keymap.bind("mod+enter", () => saveFromKey(true), { when: "always" });
  });

  return (
    <View role="group" accessibilityLabel={copy().chat.editThisLine} testID="msg-editor" class="w-full min-w-0 gap-[8px]">
      <Input
        testID="msg-editor-field"
        accessibilityLabel={copy().chat.editThisLine}
        multiline
        autoFocus
        submitBehavior={modSends() ? "newline" : "submit"}
        value={props.value}
        disabled={props.saving}
        ref={(node) => {
          // Place the caret at the end once on open; a controlled `selectedRange` would pull it back on every edit.
          queueMicrotask(() => {
            if (!alive) return;
            node.setSelection(props.value.length);
          });
        }}
        onFocus={() => focused.set(true)}
        onBlur={() => focused.set(false)}
        onChange={(e) => props.onInput(e.value)}
        onContentSizeChange={(e) => content.set(e.size.height)}
        onCompositionChange={(e) => {
          ime = e.composing ? (ime.composing ? composerImeOnUpdate(ime) : composerImeOnStart()) : composerImeOnEnd(Date.now());
        }}
        onSubmit={() => {
          if (!modSends()) saveFromKey(false);
        }}
        class={`w-full px-[10px] py-[8px] border rounded-(--radius-sm) bg-pane text-ink text-[14px] ${props.error ? "border-danger-line" : "border-accent-border"}`}
        style={{ height: height() }}
      />
      <If when={props.error}>
        {(error) => (
          <Text role="alert" testID="msg-editor-error" class="text-[12px] text-danger-text">{error()}</Text>
        )}
      </If>
      <View class="flex-row flex-wrap items-center justify-between gap-[8px]">
        <If when={platform.desktop}>
          <Text testID="msg-editor-hint" class="text-[12px] text-ink-muted">{hint()}</Text>
        </If>
        <View class="flex-row gap-[8px] ml-auto">
          <Button testID="msg-editor-cancel" size={narrowWindow() ? "lg" : "sm"} disabled={props.saving} onPress={props.onCancel}>
            {copy().chat.editCancel}
          </Button>
          <Button testID="msg-editor-save" variant="primary" size={narrowWindow() ? "lg" : "sm"} disabled={props.saving} onPress={props.onSave}>
            {props.saving ? copy().chat.editSaving : copy().chat.editSave}
          </Button>
        </View>
      </View>
    </View>
  );
}
