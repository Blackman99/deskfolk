/** Story for LivePageView (ADR 0120): staging-vs-prod feature audit, filters, split detail, actions, and stale-reload resilience. */
import { setColorScheme, signal, Text, View } from "nsh";
import { LivePageView } from "../src/ui/pages/LivePageView";
import { LivePageHtmlView } from "../src/ui/pages/LivePageHtmlView";
import { runtime } from "../src/runtime";

const SAMPLE_PAGE = JSON.stringify(
  {
    deskfolk_page: 1,
    title: "测试环境未上生产功能点盘点",
    note: "对比基线 v2.4.0..staging · 由 Agent 归纳整理 · 2026-12-06",
    data: {
      features: {
        rows: [
          {
            id: "f1",
            title: "新版多币种结算与汇率锁单",
            module: "billing",
            risk: "high",
            status: "待验收",
            owner: "alice",
            age_days: 11,
            pr: "https://github.com/org/repo/pull/412",
            doc: "notes/billing-migration.md",
            summary: "涉及订单表新增 currency_rate 列及回填脚本，需先于流量切换前执行 DB migration。",
          },
          {
            id: "f2",
            title: "发票批量导出失败自动重试",
            module: "billing",
            risk: "medium",
            status: "已测过",
            owner: "bob",
            age_days: 5,
            pr: "https://github.com/org/repo/pull/418",
            doc: "notes/invoice-retry.md",
            summary: "增加指数退避队列与幂等键，已在测试环境压测通过。",
          },
          {
            id: "f3",
            title: "工作台深色毛玻璃主题微调",
            module: "ui",
            risk: "low",
            status: "已测过",
            owner: "carol",
            age_days: 2,
            pr: "https://github.com/org/repo/pull/421",
            doc: "notes/glass-polish.md",
            summary: "调整边框对比度与非当前窗格标签透明度，无接口改动。",
          },
          {
            id: "f4",
            title: "Webhook 签名校验切换 SHA-256",
            module: "auth",
            risk: "high",
            status: "待灰度",
            owner: "dave",
            age_days: 9,
            pr: "https://github.com/org/repo/pull/409",
            doc: "notes/webhook-sha256.md",
            summary: "双栈兼容旧 SHA-1 头 14 天，需确认下游商户是否已配置新密钥。",
          },
        ],
      },
    },
    layout: {
      type: "stack",
      children: [
        {
          type: "grid",
          columns: 3,
          children: [
            { type: "metric", label: "未上线功能点", value: 4, tone: "accent", hint: "覆盖 3 个模块" },
            { type: "metric", label: "高风险项", value: 2, tone: "danger", hint: "含 DB migration / 签名切换" },
            { type: "metric", label: "最长滞留", value: "11 天", tone: "warn", hint: "新版多币种结算" },
          ],
        },
        {
          type: "split",
          list: {
            type: "table",
            id: "staging-features",
            data: "features",
            search: ["title", "module", "owner", "summary"],
            filters: [
              { field: "module", label: "模块", multi: true },
              { field: "risk", label: "风险" },
            ],
            sort: { field: "age_days", dir: "desc" },
            group_by: "module",
            select: "many",
            columns: [
              { field: "title", title: "功能点", sortable: true },
              { field: "risk", title: "风险", as: "badge", tones: { high: "danger", medium: "warn", low: "ok" } },
              { field: "status", title: "状态", as: "badge", tones: { 待验收: "warn", 已测过: "ok", 待灰度: "info" } },
              { field: "age_days", title: "滞留(天)", as: "number", sortable: true },
            ],
            actions: [
              {
                do: "quote_to_composer",
                label: "引用选中项追问",
                template: "- [{module}/{risk}] {title} ({pr})",
              },
            ],
          },
          detail: {
            type: "stack",
            children: [
              {
                type: "fields",
                items: [
                  { label: "功能点", field: "title" },
                  { label: "模块", field: "module", as: "badge" },
                  { label: "负责人", field: "owner" },
                  { label: "风险说明", field: "summary" },
                  { label: "PR 链接", field: "pr", as: "url" },
                  { label: "变更文档", field: "doc", as: "path" },
                ],
              },
              {
                type: "actions",
                actions: [
                  { do: "quote_to_composer", label: "追问这条", template: "请核查「{title}」上线前风险：{pr}" },
                  { do: "open_url", field: "pr", label: "打开 PR" },
                ],
              },
            ],
          },
        },
        {
          type: "section",
          title: "发布建议（可折叠）",
          collapsed: true,
          children: [
            { type: "text", markdown: "建议先分批上线 `ui` 与 `billing` 低风险项，再单独窗口执行 **DB migration**。" },
            { type: "future_widget", note: "forward-compat test" },
          ],
        },
      ],
    },
  },
  null,
  2,
);

const STORY_SESSION = "story-livepage-session";

export default function LivePageStory() {
  const source = signal(SAMPLE_PAGE);
  const mode = signal<"native" | "html">("native");
  const htmlEnabled = signal(false);
  const dark = signal(false);
  const openedFile = signal<string | null>(null);
  const title = signal<string | null>(null);

  const toggleScheme = () => {
    const next = !dark();
    dark.set(next);
    setColorScheme(next ? "dark" : "light");
  };

  return (
    <View testID="story-livepage" class="flex-1 min-h-0 bg-pane">
      <View class="flex-row items-center gap-2 px-3 py-1 border-b border-line bg-muted">
        <View
          role="button"
          testID="story-lp-mode-html"
          onPress={() => mode.set(mode() === "native" ? "html" : "native")}
          class="cursor-pointer select-none px-2 py-1 rounded-(--radius-control-xs) border border-line bg-pane"
        >
          <Text class="text-[11px] text-ink">{mode() === "native" ? "HTML Escape" : "Native"}</Text>
        </View>
        <View
          role="button"
          testID="story-lp-html-toggle"
          onPress={() => htmlEnabled.set(!htmlEnabled())}
          class="cursor-pointer select-none px-2 py-1 rounded-(--radius-control-xs) border border-line bg-pane"
        >
          <Text class="text-[11px] text-ink">{htmlEnabled() ? "HTML:On" : "HTML:Off"}</Text>
        </View>
        <View
          role="button"
          testID="story-lp-theme"
          onPress={toggleScheme}
          class="cursor-pointer select-none px-2 py-1 rounded-(--radius-control-xs) border border-line bg-pane"
        >
          <Text class="text-[11px] text-ink">{dark() ? "Dark" : "Light"}</Text>
        </View>
        <View
          role="button"
          testID="story-lp-corrupt"
          onPress={() => source.set("{ bad json")}
          class="cursor-pointer select-none px-2 py-1 rounded-(--radius-control-xs) border border-line bg-pane"
        >
          <Text class="text-[11px] text-ink">Simulate Mid-Write</Text>
        </View>
        <View
          role="button"
          testID="story-lp-restore"
          onPress={() => source.set(SAMPLE_PAGE)}
          class="cursor-pointer select-none px-2 py-1 rounded-(--radius-control-xs) border border-line bg-pane"
        >
          <Text class="text-[11px] text-ink">Restore</Text>
        </View>
        <Text testID="story-lp-title" class="text-[11px] text-ink-muted">{`title:${title() ?? ""}`}</Text>
        <Text testID="story-lp-draft" class="text-[11px] text-ink-muted line-clamp-1">{`draft:${runtime.sessionView(STORY_SESSION).draft}`}</Text>
        <Text testID="story-lp-file" class="text-[11px] text-ink-muted">{`file:${openedFile() ?? ""}`}</Text>
      </View>
      <If
        when={mode() === "native"}
        else={
          <LivePageHtmlView
            path="reports/pricing-calc.html"
            sessionId={STORY_SESSION}
            sessionName="Release Review"
            api={null}
            enabled={htmlEnabled()}
          />
        }
      >
        <LivePageView
          source={source()}
          pagePath="reports/staging-audit.page.json"
          tabId="story-lp-tab"
          sessionId={STORY_SESSION}
          api={null}
          onOpenFile={(rel) => openedFile.set(rel)}
          onTitle={(next) => title.set(next)}
        />
      </If>
    </View>
  );
}
