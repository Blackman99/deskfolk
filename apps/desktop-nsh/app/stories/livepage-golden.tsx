/**
 * The four reference live pages (ADR 0120, addendum 2): inventory, comparison, ledger, checklist.
 * Where their look is settled at every width (resize the window), and the fixture the width tests
 * open (`host.params.page` picks one, `host.params.scheme` "dark" starts dark).
 */
import { host, setColorScheme, signal, Text, View } from "nsh";
import { LIVE_PAGE_EXAMPLES } from "@real-bot/protocol/live-page-examples";
import { BLOCKS_PAGE, BLOCKS_PAGE_REWRITTEN, NESTED_PAGE } from "./livepage-fixtures";
import { LivePageView } from "../src/ui/pages/LivePageView";
import { runtime } from "../src/runtime";

const STORY_SESSION = "story-livepage-golden";

/** The reference pages, then the test fixtures. */
const PAGES: { id: string; page: Record<string, unknown> }[] = [
  ...LIVE_PAGE_EXAMPLES.map((e) => ({ id: e.id as string, page: e.page })),
  { id: "blocks", page: BLOCKS_PAGE },
  { id: "nested", page: NESTED_PAGE },
];

export default function LivePageGoldenStory(props: { page?: string; scheme?: "light" | "dark" } = {}) {
  const params = { ...(host.params as { page?: string; scheme?: string }), ...props };
  const current = signal(PAGES.find((e) => e.id === params.page)?.id ?? "inventory");
  const dark = signal(params.scheme === "dark");
  if (params.scheme) setColorScheme(dark() ? "dark" : "light");
  /** The blocks page as rewritten by an Agent: same tab, a new file. */
  const rewritten = signal(false);
  const example = () => PAGES.find((e) => e.id === current())!;
  const source = () => JSON.stringify(rewritten() && current() === "blocks" ? BLOCKS_PAGE_REWRITTEN : example().page);

  return (
    <View testID="story-livepage-golden" class="flex-1 min-h-0 bg-pane">
      <View class="flex-row flex-wrap items-center gap-2 px-3 py-1 border-b border-line bg-muted">
        {PAGES.map((e) => (
          <View
            role="button"
            testID={`story-golden-${e.id}`}
            onPress={() => current.set(e.id)}
            class={`cursor-pointer select-none px-2 py-1 rounded-(--radius-control-xs) border ${
              current() === e.id ? "border-accent-border bg-accent-tint" : "border-line bg-pane"
            }`}
          >
            <Text class="text-[11px] text-ink">{e.id}</Text>
          </View>
        ))}
        <View
          role="button"
          testID="story-golden-rewrite"
          onPress={() => rewritten.set(!rewritten())}
          class="cursor-pointer select-none px-2 py-1 rounded-(--radius-control-xs) border border-line bg-pane"
        >
          <Text class="text-[11px] text-ink">{rewritten() ? "Rewritten" : "Rewrite"}</Text>
        </View>
        <View
          role="button"
          testID="story-golden-theme"
          onPress={() => {
            dark.set(!dark());
            setColorScheme(dark() ? "dark" : "light");
          }}
          class="cursor-pointer select-none px-2 py-1 rounded-(--radius-control-xs) border border-line bg-pane"
        >
          <Text class="text-[11px] text-ink">{dark() ? "Dark" : "Light"}</Text>
        </View>
        <Text testID="story-golden-draft" class="text-[11px] text-ink-muted line-clamp-1 flex-1 min-w-0">
          {`draft:${runtime.sessionView(STORY_SESSION).draft}`}
        </Text>
      </View>
      {() => {
        const e = example();
        return (
          <LivePageView
            source={source()}
            pagePath={`golden/${e.id}.page.json`}
            tabId={`story-golden-${e.id}`}
            sessionId={STORY_SESSION}
            api={null}
          />
        );
      }}
    </View>
  );
}
