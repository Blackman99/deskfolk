/**
 * Floating Chrome-style Find-in-Page bar anchored to the top-right of a `WebPane`.
 */
import { cleanup, signal, Text, View, type InputRef } from "nsh";
import { Input } from "nsh/base";
import { copy } from "../../runtime";
import { IconButton } from "../IconButton";
import { shadow } from "../styles";

export type WebFindBarHandle = {
  focus: () => void;
};

export function WebFindBar(props: {
  query: string;
  activeMatch: number;
  totalMatches: number;
  onQueryChange: (query: string) => void;
  onFindNext: () => void;
  onFindPrev: () => void;
  onClose: () => void;
  onHandle?: (handle: WebFindBarHandle | null) => void;
}) {
  const t = () => copy().pane;
  let inputRef: InputRef | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const draft = signal(props.query);

  cleanup(() => {
    if (debounceTimer) clearTimeout(debounceTimer);
    props.onHandle?.(null);
  });

  function setInputRef(node: InputRef | null) {
    inputRef = node;
    if (node) {
      props.onHandle?.({
        focus: () => {
          node.focus();
          const len = draft().length;
          if (len > 0) node.setSelection(0, len);
        },
      });
    }
  }

  function handleChange(value: string) {
    draft.set(value);
    if (debounceTimer) clearTimeout(debounceTimer);
    if (!value) {
      props.onQueryChange("");
      return;
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      props.onQueryChange(value);
    }, 80);
  }

  function handleSubmit() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
      props.onQueryChange(draft());
    } else if (draft()) {
      props.onFindNext();
    }
  }

  const countLabel = () => {
    if (!draft().trim()) return "";
    if (props.totalMatches <= 0) return t().webFindNoMatches;
    return `${props.activeMatch}/${props.totalMatches}`;
  };

  return (
    <View
      testID="web-find-bar"
      class="absolute top-[8px] right-[14px] flex-row items-center gap-[4px] px-[8px] py-[4px] rounded-(--radius-control) bg-pane border border-line"
      style={{ zIndex: 25, boxShadow: shadow("menu") }}
    >
      <Input
        ref={setInputRef}
        testID="web-find-input"
        value={draft()}
        onChange={(e) => handleChange(e.value)}
        onSubmit={handleSubmit}
        submitBehavior="submit"
        autoFocus={true}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={t().webFindPlaceholder}
        accessibilityLabel={t().webFindPlaceholder}
        class="w-[180px] h-[24px] px-[4px] text-[12px] text-ink"
      />
      <If when={countLabel()}>
        {(label) => (
          <Text
            testID="web-find-count"
            class={`text-[11px] font-mono px-[4px] shrink-0 ${props.totalMatches > 0 ? "text-ink-muted" : "text-danger"}`}
          >
            {label()}
          </Text>
        )}
      </If>
      <View class="w-[1px] h-[14px] bg-line mx-[2px]" />
      <IconButton
        testID="web-find-prev"
        icon="chevron-up"
        size="sm"
        label={t().webFindPrev}
        disabled={!draft().trim()}
        onPress={props.onFindPrev}
      />
      <IconButton
        testID="web-find-next"
        icon="chevron-down"
        size="sm"
        label={t().webFindNext}
        disabled={!draft().trim()}
        onPress={props.onFindNext}
      />
      <IconButton
        testID="web-find-close"
        icon="x"
        size="sm"
        label={t().webFindClose}
        onPress={props.onClose}
      />
    </View>
  );
}
