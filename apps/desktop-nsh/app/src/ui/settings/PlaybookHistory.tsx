/**
 * One engine's history beside the map on a wide window, in the picked step's place
 * (`settings/PlaybookHistory.svelte`, ADR 0085): every change, newest first, never rewritten. Read
 * again when the engine changes; picking a step, or ✕, goes back to the step.
 *
 * Props: `playbooks`; `playbook`; `name`; `onclose`. Test ids: `playbook-history-of-<id>`,
 * `playbook-history-close`, `playbook-history`.
 */
import type { Playbook, PlaybookRevision } from "@real-bot/protocol";
import { effect, signal, Text, View } from "nsh";
import { copy } from "../../runtime";
import { formatFullTimestamp } from "../../m/chat/chat-view.ts";
import type { Playbooks } from "../../m/settings/playbooks.svelte.ts";
import { IconButton } from "../IconButton";
import { shadow } from "../styles";

export function PlaybookHistory(props: { playbooks: Playbooks; playbook: Playbook; name: string; onclose: () => void }) {
  const c = () => copy().playbooks;
  const rows = signal<PlaybookRevision[] | null>(null);

  function refresh(id: string): void {
    void props.playbooks.revisions(id).then((read) => {
      if (props.playbook.id === id) rows.set(read);
    });
  }

  effect(() => {
    const id = props.playbook.id;
    void props.playbook.revision;
    refresh(id);
  });

  async function undoLatest(): Promise<void> {
    const id = props.playbook.id;
    const done = await props.playbooks.undo(id);
    if (done) refresh(id);
  }

  return (
    <View
      role="region"
      testID={`playbook-history-of-${props.playbook.id}`}
      accessibilityLabel={c().historyOf(props.name)}
      class="gap-[10px] p-[14px] bg-pane border border-line rounded-(--radius-md) min-w-0"
      style={{ boxShadow: shadow("xs") }}
    >
      <View class="flex-row items-center justify-between gap-2">
        <Text role="header" class="flex-1 min-w-0 text-[14px] font-semibold text-ink">{c().historyOf(props.name)}</Text>
        <IconButton testID="playbook-history-close" icon="x" size="xs" label={copy().common.close} onPress={props.onclose} />
      </View>
      <If when={rows()}>
        <View role="list" testID="playbook-history" class="gap-[6px]">
          {() =>
            (rows() ?? []).length === 0 ? (
              <Text class="text-[12px] text-ink-muted">{c().historyEmpty}</Text>
            ) : (
              (rows() ?? []).map((row, index) => (
                <View class={`gap-[2px] ${index > 0 ? "pt-[6px] border-t border-line-subtle" : ""}`}>
                  <View class="flex-row flex-wrap items-center gap-x-[10px] gap-y-1">
                    <Text class="text-[12px] font-semibold text-ink">{c().historyOp[row.op]}</Text>
                    <Text class="text-[12px] text-ink">{c().historyBy(row.actor)}</Text>
                    <Text class="text-[12px] font-mono text-ink-muted">{formatFullTimestamp(row.created_at)}</Text>
                    <Text class="text-[12px] text-ink-muted">{c().revision(row.revision)}</Text>
                    <If when={row.undoable}>
                      <View
                        role="button"
                        testID="playbook-history-undo"
                        disabled={props.playbooks.saving}
                        onPress={() => void undoLatest()}
                        class="cursor-pointer select-none group disabled:opacity-[0.5]"
                      >
                        <Text class="text-[12px] text-brand group-hover:underline">{c().undo}</Text>
                      </View>
                    </If>
                  </View>
                  <If when={row.reason}>
                    <Text class="text-[11px] text-ink-secondary">{row.reason}</Text>
                  </If>
                  <If when={(row.changes ?? []).length > 0}>
                    <Text class="text-[11px] font-mono text-ink-muted">{(row.changes ?? []).join(" · ")}</Text>
                  </If>
                </View>
              ))
            )
          }
        </View>
      </If>
    </View>
  );
}
