/**
 * Live pages list on a phone, a narrow window, or a hosted tablet without a workbench (ADR 0120,
 * addendum 4): opened from Tools › 活页 in place of the conversation list, like `UsagePage` and
 * `RolesPage`. Lists open pages newest first, then closed ones (ended with 结束), with search,
 * single-row remove and 清空已关闭. Tapping a row opens it full-screen over this page so Back
 * returns here.
 */
import { computed, safeArea, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { isLivePageHtmlFilename, livePageStateOf, type LivePageRecord } from "@real-bot/protocol";
import { closedLivePages, livePageMatches, livePageName } from "../../m/pages/livepage-lists.ts";
import { setLivePagesState } from "../../m/pages/livepage-state-actions.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { tip } from "../tip";

export function LivePagesPage(props: {
  sessionName: (sessionId: string) => string;
  onOpen: (record: LivePageRecord) => void;
  onBack: () => void;
}) {
  const lp = () => copy().livepage;
  const snapshot = () => runtime.snapshot;
  const query = signal("");

  const allPages = computed<LivePageRecord[]>(() => {
    const snap = snapshot();
    return snap.livePageListOn ? snap.livePageList : [...snap.livePages].reverse();
  });
  const canManage = () => snapshot().livePageListOn;
  const needle = () => query().trim().toLowerCase();

  const matching = (rows: readonly LivePageRecord[]) => {
    const q = needle();
    if (!q) return rows.slice();
    const fallback = lp().title;
    return rows.filter((row) => livePageMatches(row, props.sessionName(row.session_id), q, fallback));
  };

  const openPages = computed(() => matching(allPages().filter((row) => livePageStateOf(row) === "open")));
  const closedPages = computed(() => matching(closedLivePages(allPages())));
  const allClosed = computed(() => closedLivePages(allPages()));

  const remove = async (records: readonly LivePageRecord[]) => {
    const done = await setLivePagesState(
      {
        api: runtime.client,
        listOn: snapshot().livePageListOn,
        t: lp(),
        say: (text) => showToast(text, { tone: "error" }),
      },
      records,
      "removed",
    );
    if (done && records.length > 0) showToast(lp().removedToast, { tone: "info" });
  };

  const pageRow = (row: () => LivePageRecord, ended: boolean) => {
    const record = row();
    const name = () => livePageName(row(), lp().title);
    const isHtml = () => isLivePageHtmlFilename(row().path);
    const session = () => props.sessionName(row().session_id);
    const meta = () => (ended ? lp().closedMeta(session()) : session());
    return (
      <View class="flex-row items-center gap-1 rounded-(--radius-lg) bg-pane border border-line-subtle overflow-hidden">
        <View
          role="button"
          testID={`livepages-row-${record.id}`}
          accessibilityLabel={`${name()} · ${meta()}`}
          tooltip={tip(`${name()}\n${meta()}\n${row().path}`)}
          onPress={() => props.onOpen(row())}
          class="cursor-pointer select-none flex-1 min-w-0 flex-row items-center gap-3 min-h-[56px] px-3 py-[10px] hover:bg-row-hover active:bg-row-hover"
        >
          <View
            accessible={false}
            class={`w-[32px] h-[32px] shrink-0 items-center justify-center rounded-(--radius-md) ${ended ? "bg-muted" : "bg-accent-tint"}`}
          >
            <Icon name={ended ? "history" : "layout"} size={16} class={ended ? "tint-ink-muted" : "tint-brand"} />
          </View>
          <View class="flex-1 min-w-0 gap-[2px]">
            <View class="flex-row items-center gap-[6px] min-w-0">
              <Text class={`text-[14px] font-medium line-clamp-1 shrink ${ended ? "text-ink-secondary" : "text-ink"}`}>
                {name()}
              </Text>
              <If when={isHtml()}>
                <View class="px-[5px] py-[1px] rounded-full border border-line bg-muted shrink-0">
                  <Text class="text-[10px] font-semibold text-ink-secondary">{lp().htmlChipBadge}</Text>
                </View>
              </If>
            </View>
            <Text class="text-[12px] text-ink-muted line-clamp-1">{meta()}</Text>
          </View>
        </View>
        <If when={canManage()}>
          <View
            role="button"
            testID={`livepages-remove-${record.id}`}
            accessibilityLabel={`${lp().remove} · ${name()}`}
            tooltip={tip(lp().removeHint)}
            onPress={() => void remove([row()])}
            class="cursor-pointer select-none group shrink-0 w-[40px] h-[40px] mr-[6px] items-center justify-center rounded-(--radius-control-sm) hover:bg-line-subtle active:bg-line-subtle"
          >
            <Icon name="x" size={16} class="tint-ink-muted group-hover:tint-ink" />
          </View>
        </If>
      </View>
    );
  };

  return (
    <View testID="livepages-page" class="flex-1 min-h-0 bg-sidebar-bg">
      <View
        class="flex-row items-center justify-between min-h-[52px] pb-[6px] pl-[8px] pr-[12px] bg-pane border-b border-line shrink-0"
        style={{ paddingTop: Math.max(6, safeArea().top) }}
      >
        <IconButton testID="livepages-page-back" icon="chevron-left" size="lg" label={copy().common.back} onPress={props.onBack} />
        <Text role="header" class="text-[16px] font-semibold text-ink">{lp().listsTitle}</Text>
        <View class="w-[38px] shrink-0" accessible={false} />
      </View>
      <If when={allPages().length > 0}>
        <View class="px-4 pt-3 pb-1 shrink-0">
          <View class="flex-row items-center gap-2 h-[38px] px-3 rounded-full border border-line bg-pane">
            <Icon name="search" size={16} class="tint-ink-muted shrink-0" />
            <Input
              testID="livepages-search"
              value={query()}
              onChange={(e) => query.set(e.value)}
              placeholder={lp().searchPlaceholder}
              accessibilityLabel={lp().searchPlaceholder}
              autoCapitalize="none"
              autoCorrect={false}
              class="flex-1 min-w-0 text-[14px] text-ink bg-transparent"
            />
            <If when={query().length > 0}>
              <View
                role="button"
                testID="livepages-search-clear"
                accessibilityLabel={lp().clearFilters}
                onPress={() => query.set("")}
                class="cursor-pointer select-none w-[24px] h-[24px] items-center justify-center rounded-full hover:bg-line-subtle"
              >
                <Icon name="x" size={12} class="tint-ink-muted" />
              </View>
            </If>
          </View>
        </View>
      </If>
      <Scroll class="flex-1 min-h-0" contentClass="px-4 pt-3 pb-[40px] gap-4">
        <If
          when={allPages().length > 0}
          else={
            <EmptyState
              testID="livepages-empty"
              title={lp().listsTitle}
              hint={lp().noneYet}
              badge={<Icon name="layout" size={12} class="tint-ink-muted" />}
            />
          }
        >
          <If
            when={openPages().length > 0 || closedPages().length > 0}
            else={
              <EmptyState
                testID="livepages-search-empty"
                size="inline"
                title={lp().emptyRows}
                badge={<Icon name="search" size={12} class="tint-ink-muted" />}
              />
            }
          >
            <If when={openPages().length > 0}>
              <View testID="livepages-open-section" class="gap-2">
                <If when={closedPages().length > 0}>
                  <Text role="none" class="px-1 text-[12px] font-semibold text-ink-muted">
                    {lp().openHeading}
                  </Text>
                </If>
                <Each of={openPages()} key={(row) => row.id}>
                  {(row) => pageRow(row, false)}
                </Each>
              </View>
            </If>
            <If when={closedPages().length > 0}>
              <View testID="livepages-closed-section" class="gap-2">
                <View class="flex-row items-center justify-between px-1">
                  <Text role="none" class="text-[12px] font-semibold text-ink-muted">
                    {lp().closedHeading}
                  </Text>
                  <If when={canManage() && allClosed().length > 0}>
                    <Button
                      size="sm"
                      variant="ghost"
                      testID="livepages-clear-closed"
                      onPress={() => void remove(allClosed())}
                    >
                      {lp().clearClosed}
                    </Button>
                  </If>
                </View>
                <Each of={closedPages()} key={(row) => row.id}>
                  {(row) => pageRow(row, true)}
                </Each>
              </View>
            </If>
          </If>
        </If>
      </Scroll>
    </View>
  );
}
