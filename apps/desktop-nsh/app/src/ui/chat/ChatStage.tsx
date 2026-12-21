/**
 * A conversation's body (`ChatStage.svelte`): the transcript, the welcome of an empty one, and the
 * composer under it. The transcript is a virtualised, bottom-anchored `List` of the ported groups
 * (`TranscriptBotGroup`, `TranscriptUserGroup`, `TranscriptSystem`, `TranscriptAsk`,
 * `TranscriptApproval`) with the date and "New" lines, the delegation records of a Bot↔Bot direct and
 * the line that says an earlier page is on its way. Scrolling to the top pages older messages in
 * (`runtime.loadOlderMessages`); a reader at the newest line stays there as lines stream in; away
 * from it the scroll-to-bottom button and, for a card waiting on you out of sight, the waiting
 * chip appear (both on the composer). The message's menu, the picture enlarged and the file opened
 * from its chip are `stage-overlays.tsx`. The parts: `stage-context` (what is read of the runtime),
 * `stage-actions` (what the rows ask), `stage-object` (the rows' `TranscriptStage`), `stage-scroll`,
 * `stage-rows`, `stage-reading`, `stage-parts`.
 *
 * Differences from the Svelte stage, all from the platform: no history window (the list mounts only
 * what is near); the composer sits under the list in the column instead of floating over it (no
 * backdrop blur to see the transcript through), so no room is kept for it; the index strip's active
 * tick and the waiting chip read which rows are viewable instead of measuring rectangles; a secondary
 * press is `onContextMenu` of the groups, and the menu's selected text is what the line's selection
 * last reported (`lineSelection`); the file overlay has no preview inside (see `stage-overlays`).
 */
import { cleanup, computed, effect, List, platform, Scroll, signal, View, type ViewRef, type ViewStyle } from "nsh";
import type { Attachment, SessionSummary } from "@real-bot/protocol";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { narrowWindow } from "../Modal";
import { workspaceDropTarget } from "../workspace-drag";
import { ChatWelcome } from "./ChatWelcome";
import { Composer, type ComposerHandle } from "./Composer";
import type { ReadUris } from "./composer-drop";
import { MessageIndex } from "./MessageIndex";
import { buildStage } from "./stage-object";
import { createStageActions } from "./stage-actions";
import { createStageContext } from "./stage-context";
import { StageOverlays } from "./stage-overlays";
import { DelegationBlock, HistoryLoading, ROW_ROOM, StageRowView } from "./stage-parts";
import { trackReading } from "./stage-reading";
import { activeMessageId, createRowKeeper, hiddenWaitingFromRows, inverseIndexOf, invertedRows, stageRows } from "./stage-rows";
import { TranscriptClip } from "./message-pill";
import { createSendFlight, SendFlightLayer, SendFlightOf } from "./send-flight";
import { createStageScroll } from "./stage-scroll";
import { settled } from "../workbench/drag-settle";
import { onGlassCard } from "../glass";

/**
 * On the web the transcript draws as a layer of its own: a perspective, which moves nothing flat but
 * makes the browser give it one (NSH takes no `will-change`, and drops a transform that is the
 * identity). A sheet or dialog slides and fades over it on the page's main thread, one step a frame,
 * and without a layer WebKit painted the whole transcript again for every step: with 200 lines a
 * sheet's entrance drew 13 steps in place of 21. The native platforms keep their own layers.
 */
const LAYER: ViewStyle | undefined = platform.os === "web" ? { transform: [{ perspective: 1000 }] } : undefined;

export function ChatStage(props: {
  selected: SessionSummary | null;
  onOpenProfile: (botId: string) => void;
  onOpenArtifact: (relpath: string, att?: Attachment, messageId?: string, forceTree?: boolean) => void;
  onCreateBot: () => void;
  /** Reads what files dropped from Finder name; by default through `fs` (a story brings its own). */
  readFiles?: ReadUris;
}) {
  const t = () => copy();
  /** On a glass card (`glass.ts`) this leaves its ground to the card, as `content-glass.css` does. */
  const glassCard = onGlassCard();
  const selected = () => props.selected;
  const ctx = createStageContext(selected);
  const view = ctx.view;
  const highlightedId = () => view()?.highlightedMessageId ?? null;

  let composer: ComposerHandle | null = null;
  // Files dragged in from the workspace tree land on the composer's box, as `Composer.svelte` registered
  // its element (the shared `Composer` leaves the registering to its host, which owns the frame).
  let composerBox: ViewRef | null = null;
  cleanup(
    workspaceDropTarget(() => composerBox, {
      accepts: () => composer?.takesWorkspaceItems() ?? false,
      drop: (items) => composer?.stageWorkspaceItems(items),
    }),
  );
  const width = signal(0);
  const stageHeight = signal(0);
  /** Files from Finder over the conversation (the card itself hears its own): they go to the composer, which says so. */
  const fileOver = signal(false);

  const hasOlder = () => Boolean(view()?.hasOlderMessages);
  const loadingHistory = () => Boolean(view()?.historyLoading);
  const rows = () => stageRows(ctx.groups(), { earlier: hasOlder(), loadingHistory: loadingHistory(), delegations: ctx.delegationsShown(), newMarkId: ctx.newMarkId() });
  /** Newest first, each row the object it was while it shows the same (the list rebuilds a new one). */
  const keepRows = createRowKeeper();
  const inverted = computed(() => keepRows(invertedRows(rows())));

  const scroll = createStageScroll({
    sessionId: ctx.sessionId,
    highlightedId,
    highlightToken: () => view()?.searchHighlightToken ?? 0,
    indexOf: (id) => inverseIndexOf(inverted(), id),
    activeFor: (viewable, atEnd) => activeMessageId(inverted(), viewable, atEnd, ctx.lastMessageId()),
    hasOlder,
    olderLoading: () => Boolean(view()?.olderLoading),
    loadOlder: () => void runtime.loadOlderMessages(selected()?.id),
    onNearBottom: (near) => {
      const v = view();
      if (v) v.atBottom = near;
    },
  });
  /** A line of words you send flies from the box into the transcript (`send-flight`). */
  let stageNode: ViewRef | null = null;
  let transcriptNode: ViewRef | null = null;
  const flight = createSendFlight({ frame: () => stageNode, list: () => transcriptNode, atLatest: scroll.stick, session: ctx.sessionId, newest: ctx.lastMessageId });
  effect(() => flight.switched(ctx.sessionId()));
  cleanup(() => flight.dispose());
  const toBottom = () => {
    scroll.scrollToBottom(false);
    setTimeout(() => scroll.scrollToBottom(false), 120);
  };
  // Something outside the composer filled its draft and asked for the focus (a live page's quote).
  // Per conversation: switching to another one is not an ask.
  const seenFocusAsk = new Map<string, number>();
  effect(() => {
    const v = view();
    if (!v) return;
    const ask = v.composerFocusAsk;
    const before = seenFocusAsk.get(v.sessionId);
    seenFocusAsk.set(v.sessionId, ask);
    if (before !== undefined && ask !== before) setTimeout(() => composer?.focus(), 0);
  });
  const actions = createStageActions(ctx, {
    selected,
    onOpenArtifact: (...args) => props.onOpenArtifact(...args),
    focusComposer: () => composer?.focus(),
    toBottom,
  });
  const stage = buildStage(ctx, actions, {
    selected,
    highlightedId,
    onOpenProfile: (id) => props.onOpenProfile(id),
    onOpenArtifact: (...args) => props.onOpenArtifact(...args),
  });
  trackReading({ sessionId: ctx.sessionId, lastMessageId: ctx.lastMessageId, atLatest: scroll.stick, report: true });

  const hidden = () => hiddenWaitingFromRows(ctx.waiting(), inverted(), scroll.viewable());
  const empty = () => ctx.stream().length === 0;
  /** What the body shows: the list, the skeleton of a history on its way, or the welcome of an empty conversation. */
  const mode = (): "none" | "loading" | "welcome" | "list" => {
    if (!selected()) return "none";
    if (empty() && loadingHistory()) return "loading";
    if (empty() && ctx.delegations().length === 0) return "welcome";
    return "list";
  };
  const phone = settled(() => width() > 0 && width() <= 680);
  const sideRoom = () => (ctx.showMessageIndex() && !narrowWindow() ? 40 : phone() ? 12 : 24);
  const openArtifact = (path: string, messageId?: string) => props.onOpenArtifact(path, undefined, messageId);

  return (
    <View
      testID="chat-stage"
      ref={(node: ViewRef | null) => (stageNode = node)}
      class={`flex-1 min-h-0 relative overflow-hidden ${glassCard() ? "" : "bg-pane"}`}
      onLayout={(e) => {
        width.set(e.bounds.size.width);
        stageHeight.set(e.bounds.size.height);
      }}
      onFileDragEnter={() => fileOver.set(composer?.takesFiles() ?? false)}
      onFileDragLeave={() => fileOver.set(false)}
      onFileDrop={(e) => {
        fileOver.set(false);
        composer?.stageFiles(e.uris, e.mimeTypes);
      }}
    >
      <View class="flex-1 min-h-0">
        <If when={mode() === "none"}>
          <EmptyState title={t().top.pickSession} hint={t().top.pickSessionHint}>
            <Button variant="primary" icon="user-plus" onPress={props.onCreateBot}>
              {t().sidebar.addBot}
            </Button>
          </EmptyState>
        </If>
        <If when={mode() === "loading" || mode() === "welcome"}>
          <View class="flex-1 min-h-0">
            <If when={ctx.delegationsShown() ? selected() : null}>
              {(session: () => SessionSummary) => <DelegationBlock ctx={ctx} session={session()} onOpenArtifact={openArtifact} />}
            </If>
            <If when={mode() === "loading"} else={<StageWelcome ctx={ctx} stage={actions} onOpenProfile={props.onOpenProfile} selected={selected()} />}>
              <HistoryLoading />
            </If>
          </View>
        </If>
        <If when={mode() === "list"}>
          {/* Another conversation is another list: it opens at its newest line. All its padding and the
              gap between rows are in `contentStyle`: a List that has one drops `contentClass`'s whole,
              and the rows touched. Inverted, `paddingTop` is the end by the composer. */}
          <Each of={[ctx.sessionId()]} key={(id: string | null) => id ?? ""}>
            {() => {
              // A message's hover pill is an overlay: it shows only inside this list's frame.
              let listNode: ViewRef | null = null;
              return (
                <TranscriptClip.Provider value={() => listNode}>
                  <SendFlightOf.Provider value={flight}>
                    <List
                      testID="transcript"
                      ref={(node) => {
                        listNode = node;
                        transcriptNode = node;
                        scroll.ref(node);
                      }}
                      each={inverted()}
                      inverted
                      keyExtractor={(row) => row.id}
                      class={`flex-1 ${glassCard() ? "" : "bg-pane"}`}
                      style={LAYER}
                      contentStyle={{ paddingLeft: sideRoom(), paddingRight: sideRoom(), paddingTop: phone() ? 14 : 20, paddingBottom: (phone() ? 14 : 20) - ROW_ROOM, gap: 16 - ROW_ROOM }}
                      estimatedItemSize={96}
                      onScroll={scroll.onScroll}
                      onViewableItemsChange={(info) => scroll.onViewable(info.viewableItems.map((token) => token.index))}
                      onLoadMore={scroll.onLoadMore}
                    >
                      {(row) => (
                        <StageRowView
                          row={row()}
                          stage={stage}
                          ctx={ctx}
                          loadingEarlier={Boolean(view()?.olderLoading)}
                          onContextMenu={actions.openMenu}
                          onOpenArtifact={openArtifact}
                        />
                      )}
                    </List>
                  </SendFlightOf.Provider>
                </TranscriptClip.Provider>
              );
            }}
          </Each>
        </If>
        <If when={ctx.showMessageIndex() && selected()}>
          <Each of={[ctx.sessionId()]} key={(id: string | null) => id ?? ""}>
            {() => (
              <MessageIndex
                marks={ctx.indexMarks()}
                activeId={scroll.active()}
                locale={ctx.locale()}
                label={t().stream.messageIndex}
                emptyLabel={t().stream.messageIndexEmpty}
                sender={(mark) => (mark.kind === "system" ? t().common.system : ctx.whoAuthor(mark.author))}
                hasEarlier={hasOlder()}
                loading={Boolean(view()?.olderLoading)}
                earlierLabel={view()?.olderLoading ? t().stream.loadingEarlier : t().stream.loadEarlier}
                onLoadEarlier={() => void runtime.loadOlderMessages(selected()?.id)}
                onJump={scroll.jumpToIndexMark}
                maxHeight={Math.max(120, stageHeight() - 220)}
              />
            )}
          </Each>
        </If>
      </View>
      <View ref={(node: ViewRef | null) => (composerBox = node)} testID="composer-drop">
        <Composer
          selected={selected()}
          showScrollBottom={scroll.showBottom()}
          onScrollToBottom={() => scroll.scrollToBottom(true)}
          onSend={actions.sendFromComposer}
          onPickPrompt={actions.pickStarterPrompt}
          onEditLast={actions.editLastLine}
          hiddenWaiting={hidden()}
          onJumpWaiting={(id) => scroll.jumpToIndexMark({ id })}
          onHandle={(handle) => (composer = handle)}
          fileDragOver={fileOver()}
          readFiles={props.readFiles}
          flight={flight}
        />
      </View>
      <SendFlightLayer flight={flight} />
      <StageOverlays ctx={ctx} actions={actions} selected={selected()} onOpenProfile={props.onOpenProfile} onOpenArtifact={props.onOpenArtifact} />
    </View>
  );
}

/**
 * The welcome of an empty conversation, picking a starter fills the draft. It scrolls as the Svelte
 * `.stream` around it did: a stage shorter than the welcome hid the last starters under the composer.
 * `grow` keeps the content at least the stage's height, so a welcome that fits stays centred (`m-auto`).
 */
function StageWelcome(props: {
  ctx: ReturnType<typeof createStageContext>;
  stage: ReturnType<typeof createStageActions>;
  selected: SessionSummary | null;
  onOpenProfile: (botId: string) => void;
}) {
  return (
    <If when={props.selected}>
      {(session: () => SessionSummary) => (
        <Scroll testID="welcome-scroll" class="flex-1 min-h-0" contentClass="grow">
          <ChatWelcome
            selected={session()}
            selectedKind={props.ctx.selectedKind()}
            selectedPeerBot={props.ctx.selectedPeerBot()}
            locale={props.ctx.locale()}
            fileDrop={props.ctx.fileDrop()}
            lockedComposer={props.ctx.lockedComposer()}
            onOpenProfile={props.onOpenProfile}
            pickStarterPrompt={props.stage.pickStarterPrompt}
            titleOf={props.ctx.titleOf}
          />
        </Scroll>
      )}
    </If>
  );
}
