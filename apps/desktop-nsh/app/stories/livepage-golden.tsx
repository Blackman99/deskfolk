/**
 * The four reference live pages (ADR 0120, addendum 2): inventory, comparison, ledger, checklist.
 * Where their look is settled at every width (resize the window), and the fixture the width tests
 * open (`host.params.page` picks one, `host.params.scheme` "dark" starts dark).
 */
import { host, setColorScheme, signal, Text, View } from "nsh";
import { LIVE_PAGE_EXAMPLES } from "@real-bot/protocol/live-page-examples";
import { LivePageView } from "../src/ui/pages/LivePageView";
import { runtime } from "../src/runtime";

const STORY_SESSION = "story-livepage-golden";

export default function LivePageGoldenStory(props: { page?: string; scheme?: "light" | "dark" } = {}) {
  const params = { ...(host.params as { page?: string; scheme?: string }), ...props };
  const current = signal(LIVE_PAGE_EXAMPLES.find((e) => e.id === params.page)?.id ?? "inventory");
  const dark = signal(params.scheme === "dark");
  if (params.scheme) setColorScheme(dark() ? "dark" : "light");
  const example = () => LIVE_PAGE_EXAMPLES.find((e) => e.id === current())!;
  const source = () => JSON.stringify(example().page);

  return (
    <View testID="story-livepage-golden" class="flex-1 min-h-0 bg-pane">
      <View class="flex-row flex-wrap items-center gap-2 px-3 py-1 border-b border-line bg-muted">
        {LIVE_PAGE_EXAMPLES.map((e) => (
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
