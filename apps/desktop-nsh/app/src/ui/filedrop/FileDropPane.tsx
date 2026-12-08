/**
 * Wrapper for the file-drop session on desktop workbench and narrow/mobile screens.
 * Keeps the original `ChatStage` intact while adding an in-place `[ Chat | Browse ]` header switch
 * (remembered locally), a desktop button to pop Browse out into a right-hand side pane (flipping
 * the main pane back to Chat), and a direct Clear History action with confirmation.
 */
import { signal, Text, View } from "nsh";
import { FILE_DROP_SESSION_ID, type Attachment, type SessionSummary } from "@real-bot/protocol";
import { loadFileDropMode, saveFileDropMode, type FileDropViewMode } from "../../m/filedrop/archive-model.ts";
import { messageById } from "../../m/snapshot.ts";
import { showToast } from "../../m/toast.svelte";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { Modal } from "../Modal";
import { ChatHeader } from "../chat/ChatHeader";
import { ChatStage } from "../chat/ChatStage";
import { onGlassCard, SEAM_BORDER } from "../glass";
import { tip } from "../tip";
import { FileDropArchiveView } from "./FileDropArchiveView";

export function FileDropModeSwitch(props: {
  mode: FileDropViewMode;
  onChange: (next: FileDropViewMode) => void;
  compact?: boolean;
}) {
  const t = () => copy();
  const pill = (value: FileDropViewMode, label: string, testID: string) => {
    const active = () => props.mode === value;
    return (
      <View
        role="tab"
        testID={testID}
        accessibilityState={{ selected: active() }}
        onPress={() => props.onChange(value)}
        class={`cursor-pointer select-none ${props.compact ? "px-[8px] h-[26px]" : "px-[10px] h-[26px]"} rounded-(--radius-control-xs) items-center justify-center ${
          active() ? "bg-pane border border-line" : "border border-transparent hover:bg-row-hover"
        }`}
      >
        <Text class={`text-[12px] font-medium ${active() ? "text-ink" : "text-ink-muted"}`}>{label}</Text>
      </View>
    );
  };
  return (
    <View
      testID="filedrop-mode-switch"
      role="tablist"
      class="flex-row items-center p-[2px] rounded-(--radius-control-sm) bg-chip border border-line shrink-0"
    >
      {pill("chat", t().filedrop.modeChat, "filedrop-mode-chat")}
      {pill("archive", t().filedrop.modeArchive, "filedrop-mode-archive")}
    </View>
  );
}

export function FileDropPane(props: {
  selected: SessionSummary;
  /** Desktop workbench vs narrow/mobile shell. */
  narrow?: boolean;
  /** Desktop-only: open the archive view as a sibling side pane. */
  onOpenSidePane?: () => void;
  /** Narrow/mobile header wiring (only passed when `narrow` is true). */
  pinnedSessionIds?: string[];
  onTogglePin?: (id: string) => void;
  onToggleSessionSettings?: () => void;
  onShowOnboarding?: () => void;
  onOpenProfile: (botId: string) => void;
  onOpenArtifact: (relpath: string, att?: Attachment, messageId?: string, forceTree?: boolean) => void;
  onCreateBot: () => void;
}) {
  const t = () => copy();
  const glassCard = onGlassCard();
  const mode = signal<FileDropViewMode>(loadFileDropMode());
  const clearOpen = signal(false);
  const clearing = signal(false);

  function setMode(next: FileDropViewMode): void {
    mode.set(next);
    saveFileDropMode(next);
  }

  function popOutSidePane(): void {
    setMode("chat");
    props.onOpenSidePane?.();
  }

  async function locateInChat(messageId: string): Promise<void> {
    setMode("chat");
    await runtime.selectSession(FILE_DROP_SESSION_ID, { messageId });
    const loaded = messageById(runtime.snapshot.messages, messageId)?.session_id === FILE_DROP_SESSION_ID;
    if (!loaded) showToast(t().filedrop.locateNotFound, { tone: "error" });
  }

  async function confirmClear(): Promise<void> {
    if (clearing()) return;
    clearing.set(true);
    try {
      const err = await runtime.clearSessionHistory(FILE_DROP_SESSION_ID);
      if (err) showToast(err.message || t().composer.sendRefused, { tone: "error" });
      else clearOpen.set(false);
    } finally {
      clearing.set(false);
    }
  }

  return (
    <View testID="filedrop-pane" class="flex-1 min-h-0 min-w-0">
      <If
        when={props.narrow}
        else={
          <View
            testID="filedrop-desktop-bar"
            role="header"
            class={`flex-row items-center justify-between shrink-0 gap-2 min-h-[52px] px-3 py-[6px] ${glassCard() ? "" : "bg-pane"} border-b ${SEAM_BORDER}`}
          >
            <View class="flex-row items-center gap-[10px] min-w-0">
              <View class="w-[30px] h-[30px] shrink-0 rounded-(--radius-md) bg-accent-tint items-center justify-center" accessible={false}>
                <Icon name="file" size={16} class="tint-brand" />
              </View>
              <Text class="text-[14px] font-semibold text-ink line-clamp-1">{t().filedrop.title}</Text>
            </View>
            <View class="flex-row items-center gap-2 shrink-0">
              <FileDropModeSwitch mode={mode()} onChange={setMode} />
              <If when={props.onOpenSidePane}>
                <View
                  role="button"
                  testID="filedrop-open-side"
                  tooltip={tip(t().filedrop.openSidePane)}
                  accessibilityLabel={t().filedrop.openSidePane}
                  onPress={popOutSidePane}
                  class="cursor-pointer select-none w-[28px] h-[28px] rounded-(--radius-control-sm) items-center justify-center border border-line bg-pane hover:bg-row-hover active:scale-[0.97]"
                >
                  <Icon name="split-right" size={16} class="tint-ink-secondary" />
                </View>
              </If>
              <View
                role="button"
                testID="filedrop-clear-history"
                tooltip={tip(t().filedrop.clearHistory)}
                accessibilityLabel={t().filedrop.clearHistory}
                onPress={() => clearOpen.set(true)}
                class="cursor-pointer select-none px-[8px] h-[28px] rounded-(--radius-control-sm) items-center justify-center border border-line bg-pane hover:bg-row-hover active:scale-[0.97]"
              >
                <Text class="text-[12px] text-ink-secondary">{t().filedrop.clearHistory}</Text>
              </View>
            </View>
          </View>
        }
      >
        <ChatHeader
          selected={props.selected}
          pinnedSessionIds={props.pinnedSessionIds ?? []}
          onTogglePin={props.onTogglePin ?? (() => {})}
          onToggleSessionSettings={props.onToggleSessionSettings ?? (() => {})}
          onCreateBot={props.onCreateBot}
          onShowOnboarding={props.onShowOnboarding ?? (() => {})}
          extraActions={
            <View class="flex-row items-center gap-[6px] pr-2 shrink-0">
              <FileDropModeSwitch mode={mode()} onChange={setMode} compact />
              <View
                role="button"
                testID="filedrop-mobile-clear"
                accessibilityLabel={t().filedrop.clearHistory}
                onPress={() => clearOpen.set(true)}
                class="cursor-pointer select-none w-[32px] h-[32px] rounded-(--radius-control-sm) items-center justify-center hover:bg-row-hover active:bg-line-subtle"
              >
                <Icon name="trash" size={16} class="tint-ink-secondary" />
              </View>
            </View>
          }
        />
      </If>

      <If
        when={mode() === "archive"}
        else={
          <ChatStage
            selected={props.selected}
            onOpenProfile={props.onOpenProfile}
            onOpenArtifact={props.onOpenArtifact}
            onCreateBot={props.onCreateBot}
          />
        }
      >
        <FileDropArchiveView
          narrow={props.narrow}
          onOpenArtifact={props.onOpenArtifact}
          onLocateMessage={(id) => void locateInChat(id)}
        />
      </If>

      <If when={clearOpen()}>
        <Modal
          title={t().filedrop.clearHistoryTitle}
          closeLabel={t().common.close}
          onClose={() => clearOpen.set(false)}
          testID="filedrop-clear-modal"
          width={420}
        >
          <View class="gap-4">
            <Text class="text-[13px] text-ink-secondary">{t().filedrop.clearHistoryBody}</Text>
            <View class="flex-row justify-end gap-2">
              <Button variant="ghost" onPress={() => clearOpen.set(false)} disabled={clearing()}>
                {t().filedrop.cancelSelect}
              </Button>
              <Button testID="filedrop-clear-confirm" variant="danger" onPress={() => void confirmClear()} disabled={clearing()}>
                {t().filedrop.clearConfirm}
              </Button>
            </View>
          </View>
        </Modal>
      </If>
    </View>
  );
}
