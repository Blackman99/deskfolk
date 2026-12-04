/**
 * Target conversation picker for "Send to Bot…" from the file-drop archive view.
 * Stages workspace paths on the chosen Bot session's composer without copying or auto-sending.
 */
import { computed, Scroll, Text, View } from "nsh";
import type { SessionSummary } from "@real-bot/protocol";
import { isImageFileName } from "../../m/chat/attachments.ts";
import { classifySession } from "../../m/sidebar/session-groups.ts";
import { sessionTitle } from "../../m/sidebar/session-title.ts";
import { rosterLabelsOf } from "../chat/labels";
import { copy, runtime } from "../../runtime";
import { EmptyInline } from "../EmptyState";
import { Modal } from "../Modal";
import { SessionAvatar } from "../SessionAvatar";
import { showToast } from "../../m/toast.svelte";

export function FileDropBotPicker(props: {
  paths: readonly string[];
  onClose: () => void;
  onPicked?: (sessionId: string) => void;
}) {
  const t = () => copy();
  const snapshot = () => runtime.snapshot;
  const botsById = computed(() => new Map(snapshot().bots.map((b) => [b.id, b] as const)));
  const targets = computed(() =>
    snapshot().sessions.filter((session) => {
      if (session.archived_at) return false;
      const kind = classifySession(session);
      return kind === "you-bot" || kind === "group";
    }),
  );

  function choose(session: SessionSummary): void {
    const view = runtime.sessionView(session.id);
    if (view) {
      const existing = new Set(view.stagedPaths.map((p) => p.path));
      const additions = props.paths
        .filter((relpath) => !existing.has(relpath))
        .map((relpath) => {
          const name = relpath.split("/").pop() || relpath;
          return {
            id: Math.random().toString(36).slice(2) + Date.now().toString(36),
            path: relpath,
            name,
            isDir: false,
            isImage: isImageFileName(name),
            previewUrl: null,
          };
        });
      if (additions.length > 0) {
        view.stagedPaths = [...view.stagedPaths, ...additions];
      }
    }
    showToast(t().filedrop.handToBotStaged(props.paths.length));
    props.onClose();
    if (props.onPicked) props.onPicked(session.id);
    else void runtime.selectSession(session.id);
  }

  return (
    <Modal title={t().filedrop.handToBotTitle} closeLabel={t().common.close} onClose={props.onClose} testID="filedrop-bot-picker" width={420}>
      <View class="gap-3">
        <Text class="text-[12px] text-ink-muted">{t().filedrop.handToBotHint}</Text>
        <If
          when={targets().length > 0}
          else={<EmptyInline text={t().filedrop.handToBotNoSessions} />}
        >
          <Scroll class="max-h-[320px]" contentClass="gap-1">
            <Each of={targets()} key={(s) => s.id}>
              {(session) => (
                <View
                  role="button"
                  testID={`filedrop-bot-target-${session().id}`}
                  onPress={() => choose(session())}
                  class="cursor-pointer select-none flex-row items-center gap-[10px] px-[10px] py-[8px] rounded-(--radius-md) hover:bg-row-hover active:bg-line-subtle"
                >
                  <SessionAvatar session={session()} bots={botsById()} size="sm" />
                  <Text class="flex-1 min-w-0 text-[14px] text-ink line-clamp-1">
                    {sessionTitle(session(), botsById(), rosterLabelsOf(t()))}
                  </Text>
                </View>
              )}
            </Each>
          </Scroll>
        </If>
      </View>
    </Modal>
  );
}
