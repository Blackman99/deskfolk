/**
 * Four reference live pages (ADR 0120, addendum 2): an inventory, a comparison matrix, an
 * inspection ledger and a checklist — the kinds of page people ask Agents for. They are the unit the
 * renderer's look is settled on, the examples the Agent's guide shows, and the fixtures the width
 * tests run. All data is made up and deterministic.
 *
 * A separate entry (`@real-bot/protocol/live-page-examples`) so the app's main bundle does not carry it.
 */
import type { LivePageRow } from "./live-pages.ts";

export type LivePageExample = {
  /** Stable name, used by stories, tests and the guide. */
  id: "inventory" | "comparison" | "ledger" | "checklist";
  /** What kind of page it shows how to make. */
  purpose: string;
  /** The `*.page.json` document, data inline. */
  page: Record<string, unknown>;
};

/** A small deterministic generator, so the ledger's 200 rows are the same on every run. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)]!;
}

const pad = (n: number, width = 3) => String(n).padStart(width, "0");

function inventoryPage(): Record<string, unknown> {
  const rand = seeded(7);
  const repos = ["web", "api", "worker", "admin"];
  const kinds = ["待上生产", "只留测试", "环境配置"];
  const authors = ["林夏", "周舟", "陈默", "许诺", "方圆"];
  const subjects = [
    "订单导出支持按月份分片",
    "登录失败次数按账号限流",
    "报表页首屏改为按需加载",
    "回调签名校验换成 SHA-256",
    "定时任务失败自动重试三次",
    "搜索结果高亮匹配片段",
    "附件上传改走分块",
    "审计日志补上操作人",
    "价格计算抽成公共模块",
    "通知模板支持多语言",
    "账单页加上汇率说明",
    "灰度开关读取改为缓存",
  ];
  const commits: LivePageRow[] = Array.from({ length: 24 }, (_, i) => {
    const repo = pick(rand, repos);
    const sha = Math.floor(rand() * 0xffffffff).toString(16).padStart(8, "0");
    return {
      id: sha,
      sha,
      kind: kinds[i % 3]!,
      repo,
      subject: pick(rand, subjects),
      author: pick(rand, authors),
      date: `2026-12-${pad(1 + (i % 7), 2)}`,
      files: 1 + Math.floor(rand() * 9),
      url: `https://example.com/${repo}/commit/${sha}`,
    };
  });
  const config: LivePageRow[] = [
    { id: "c1", file: "config/test.yaml", key: "feature.new_checkout", test: "true", prod: "false", state: "待决定" },
    { id: "c2", file: "config/test.yaml", key: "cache.ttl_seconds", test: "60", prod: "300", state: "按环境" },
    { id: "c3", file: "config/test.yaml", key: "payments.sandbox", test: "true", prod: "false", state: "按环境" },
    { id: "c4", file: ".env.test", key: "API_BASE", test: "已设置", prod: "已设置", state: "按环境" },
    { id: "c5", file: ".env.test", key: "SENTRY_DSN", test: "（无）", prod: "已设置", state: "只在生产" },
    { id: "c6", file: "config/test.yaml", key: "search.highlight", test: "true", prod: "（无）", state: "只在测试" },
    { id: "c7", file: "config/test.yaml", key: "rate_limit.login", test: "5", prod: "10", state: "按环境" },
  ];
  const services: LivePageRow[] = repos.map((repo, i) => ({
    id: repo,
    service: repo,
    test: `v2.${8 + i}.${i}`,
    prod: `v2.${7 + i}.${3 - (i % 3)}`,
    ahead: 3 + i * 4,
    deployed: `2026-12-0${i + 2}T0${i + 1}:30:00Z`,
    slot: i % 2 === 0 ? "蓝" : "绿",
  }));
  const commitTable = (id: string, kind: string, data: string) => ({
    type: "split",
    list: {
      type: "table",
      id,
      data,
      search: ["subject", "author", "sha"],
      filters: [
        { field: "repo", label: "仓库", multi: true },
        { field: "author", label: "作者" },
      ],
      sort: { field: "date", dir: "desc" },
      columns: [
        { field: "subject", title: "提交" },
        { field: "repo", title: "仓库", as: "badge" },
        { field: "author", title: "作者" },
        { field: "date", title: "日期", as: "date" },
        { field: "files", title: "文件数", as: "number", priority: "low" },
        { field: "sha", title: "SHA", as: "code", priority: "low" },
      ],
    },
    detail: {
      type: "stack",
      children: [
        {
          type: "fields",
          items: [
            { label: "提交", field: "subject" },
            { label: "仓库", field: "repo", as: "badge" },
            { label: "作者", field: "author" },
            { label: "SHA", field: "sha", as: "code" },
            { label: "链接", field: "url", as: "url" },
          ],
        },
        {
          type: "actions",
          actions: [
            { do: "quote_to_composer", label: "问问这条", template: `「${kind}」里的 {repo} 提交 {sha}（{subject}）：要不要上生产？` },
            { do: "open_url", field: "url", label: "打开提交" },
            { do: "copy", field: "sha", label: "复制 SHA" },
          ],
        },
      ],
    },
  });
  const byKind = (kind: string) => commits.filter((c) => c.kind === kind).length;
  return {
    deskfolk_page: 1,
    title: "测试环境 vs 生产：还没上线的改动",
    subtitle: "测试上有、生产还没有的提交和配置，按要不要上线分好类",
    icon: "layers",
    status: { label: "1 个开关待决定", tone: "warn" },
    meta: [
      { label: "比对", value: "两边线上槽位的提交" },
      { label: "不含", value: "各环境自己的配置文件" },
    ],
    updated_at: "2026-12-07T05:27:00Z",
    refresh: "刷新「测试环境 vs 生产」这一页",
    data: {
      pending: { rows: commits.filter((c) => c.kind === "待上生产") },
      test_only: { rows: commits.filter((c) => c.kind === "只留测试") },
      env: { rows: commits.filter((c) => c.kind === "环境配置") },
      config: { rows: config },
      services: { rows: services },
    },
    layout: {
      type: "stack",
      children: [
        {
          type: "callout",
          tone: "warn",
          title: "上线前要先决定一件事",
          markdown: "`feature.new_checkout` 在测试开着、生产关着。决定开不开之前，「待上生产」里的 8 个提交可以先上。",
        },
        {
          type: "metrics",
          items: [
            { label: "待上生产提交", value: byKind("待上生产"), tone: "accent", delta: { value: 3, good: "down" }, spark: [2, 4, 5, 5, 8] },
            { label: "只留测试", value: byKind("只留测试") },
            { label: "环境配置", value: byKind("环境配置") },
            { label: "待决定的开关", value: 1, tone: "warn" },
            { label: "要人工看的文件", value: 0, tone: "ok" },
            { label: "服务", value: services.length, hint: "测试比生产新" },
          ],
        },
        {
          type: "section",
          id: "config",
          title: "配置开关差异",
          children: [
            { type: "text", markdown: "只列两边取值不同的开关和只有一边有的配置项；像密钥的值一律只写「已设置」。**有 1 个开关待决定。**" },
            {
              type: "table",
              id: "config",
              data: "config",
              filters: [{ field: "state", label: "状态" }],
              columns: [
                { field: "key", title: "配置项", as: "code" },
                { field: "file", title: "文件", as: "path", priority: "low" },
                { field: "test", title: "测试" },
                { field: "prod", title: "生产" },
                { field: "state", title: "状态", as: "badge", tones: { 待决定: "warn", 只在测试: "info", 只在生产: "neutral", 按环境: "ok" } },
              ],
            },
          ],
        },
        {
          type: "section",
          id: "services",
          title: "各服务线上版本",
          collapsed: true,
          children: [
            {
              type: "table",
              id: "services",
              data: "services",
              columns: [
                { field: "service", title: "服务" },
                { field: "test", title: "测试", as: "code" },
                { field: "prod", title: "生产", as: "code" },
                { field: "ahead", title: "领先提交", as: "number" },
                { field: "slot", title: "槽位", as: "badge" },
                { field: "deployed", title: "部署时间", as: "datetime", priority: "low" },
              ],
            },
          ],
        },
        {
          type: "section",
          id: "commits",
          title: "提交明细",
          children: [
            {
              type: "tabs",
              id: "commit-kinds",
              tabs: [
                { title: "待上生产", child: commitTable("pending", "待上生产", "pending") },
                { title: "只留测试", child: commitTable("test-only", "只留测试", "test_only") },
                { title: "环境配置", child: commitTable("env", "环境配置", "env") },
              ],
            },
          ],
        },
        {
          type: "actions",
          actions: [
            { do: "quote_to_composer", label: "刷新这个页面", template: "刷新「测试环境 vs 生产」页面" },
            { do: "copy", label: "复制刷新命令", text: "python3 scripts/test-vs-prod.py" },
            { do: "open_file", label: "打开归类规则", path: "rules.json" },
          ],
        },
      ],
    },
  };
}

function comparisonPage(): Record<string, unknown> {
  const options: LivePageRow[] = [
    { id: "a", name: "方案 A · 托管服务", latency: 18, cost: 420, scale: "高", ops: "低", license: "商业", fit: "推荐", note: "托管、免运维；按量计费，冷数据贵。" },
    { id: "b", name: "方案 B · 自建开源", latency: 25, cost: 160, scale: "中", ops: "高", license: "Apache-2.0", fit: "可选", note: "成本最低；要自己做备份、升级和监控。" },
    { id: "c", name: "方案 C · 数据库插件", latency: 41, cost: 90, scale: "低", ops: "中", license: "PostgreSQL", fit: "不推荐", note: "复用现有库，百万级以上召回变慢。" },
    { id: "d", name: "方案 D · 搜索引擎内置", latency: 33, cost: 260, scale: "中", ops: "中", license: "SSPL", fit: "可选", note: "和全文检索一起查；许可证要法务确认。" },
  ];
  const level = { 高: "ok", 中: "warn", 低: "danger" } as const;
  const opsLevel = { 低: "ok", 中: "warn", 高: "danger" } as const;
  return {
    deskfolk_page: 1,
    title: "向量检索选型对比",
    subtitle: "四个方案的延迟、成本、运维和许可证，选一个先上",
    icon: "target",
    status: { label: "建议方案 A", tone: "ok" },
    meta: [
      { label: "压测", value: "100 万条 768 维 · top-10 · 单机 8 核" },
      { label: "成本", value: "按月估算" },
    ],
    updated_at: "2026-12-05T08:00:00Z",
    data: { options: { rows: options } },
    layout: {
      type: "stack",
      children: [
        {
          type: "callout",
          tone: "ok",
          title: "先上方案 A",
          markdown: "延迟最低、免运维；三个月后看账单再评估是否迁到方案 B。",
        },
        {
          type: "grid",
          columns: 3,
          children: [
            { type: "metric", label: "推荐", value: "方案 A", tone: "ok", hint: "延迟最低，免运维" },
            { type: "metric", label: "最省钱", value: "方案 C", hint: "每月约 ¥90" },
            { type: "metric", label: "要确认", value: "许可证", tone: "warn", hint: "方案 D 是 SSPL" },
          ],
        },
        {
          type: "split",
          list: {
            type: "table",
            id: "options",
            data: "options",
            sort: { field: "latency", dir: "asc" },
            columns: [
              { field: "name", title: "方案" },
              { field: "latency", title: "P95 延迟 (ms)", as: "number" },
              { field: "cost", title: "月成本 (¥)", as: "number" },
              { field: "scale", title: "扩展性", as: "badge", tones: level },
              { field: "ops", title: "运维负担", as: "badge", tones: opsLevel },
              { field: "license", title: "许可证", priority: "low" },
              { field: "fit", title: "结论", as: "badge", tones: { 推荐: "ok", 可选: "neutral", 不推荐: "danger" } },
            ],
          },
          detail: {
            type: "stack",
            children: [
              {
                type: "fields",
                items: [
                  { label: "方案", field: "name" },
                  { label: "结论", field: "fit", as: "badge" },
                  { label: "说明", field: "note" },
                  { label: "许可证", field: "license" },
                ],
              },
              { type: "actions", actions: [{ do: "quote_to_composer", label: "追问这个方案", template: "关于 {name}：{note} 还有什么风险？" }] },
            ],
          },
        },
        { type: "chart", kind: "bar", data: "options", x: "name", y: ["latency"], title: "P95 延迟 (ms)，越低越好", height: "sm" },
        {
          type: "accordion",
          id: "faq",
          items: [
            { title: "为什么不选最便宜的方案 C？", child: { type: "text", markdown: "百万级以上召回明显变慢，只适合十万条以内的小场景。" } },
            { title: "方案 D 还要确认什么？", child: { type: "text", markdown: "SSPL 许可证对托管再分发有限制，请法务确认后再列入候选。" } },
            {
              title: "下一步",
              child: {
                type: "steps",
                items: [
                  { title: "申请方案 A 的账号", state: "done" },
                  { title: "迁移 10% 流量试跑", state: "current" },
                  { title: "三个月后复盘成本", state: "todo" },
                ],
              },
            },
          ],
        },
      ],
    },
  };
}

function ledgerPage(): Record<string, unknown> {
  const rand = seeded(42);
  const sites = ["华东一区", "华东二区", "华北一区", "华南一区", "西南一区"];
  const kinds = ["服务器", "交换机", "存储", "UPS", "空调"];
  const statuses = ["正常", "正常", "正常", "关注", "异常", "待复检"];
  const owners = ["运维一组", "运维二组", "网络组", "设施组"];
  const rows: LivePageRow[] = Array.from({ length: 200 }, (_, i) => {
    const site = pick(rand, sites);
    const kind = pick(rand, kinds);
    const status = pick(rand, statuses);
    const day = 1 + Math.floor(rand() * 7);
    const hour = Math.floor(rand() * 24);
    return {
      id: `L${pad(i + 1)}`,
      asset: `${kind}-${site.slice(0, 2)}-${pad(i + 1)}`,
      site,
      kind,
      status,
      owner: pick(rand, owners),
      score: Math.round(60 + rand() * 40),
      checked_at: `2026-12-0${day}T${pad(hour, 2)}:15:00Z`,
      due: `2026-12-${pad(8 + Math.floor(rand() * 20), 2)}`,
      duration: Math.round(300 + rand() * 3000),
      report: `reports/${site}/${pad(i + 1)}.md`,
      ticket: status === "异常" ? `https://example.com/tickets/${4000 + i}` : null,
      note: status === "正常" ? "" : pick(rand, ["温度偏高", "风扇噪声", "电池老化", "端口闪断", "固件过旧"]),
    };
  });
  const count = (status: string) => rows.filter((r) => r.status === status).length;
  return {
    deskfolk_page: 1,
    title: "机房巡检台账 · 12 月第一周",
    subtitle: "低于 70 分或有异常项的设备要处理；选中几台可以一起派给负责组",
    icon: "server",
    meta: [
      { label: "范围", value: "5 个机房 · 200 台设备" },
      { label: "打分", value: "每台 12 项" },
    ],
    updated_at: "2026-12-07T02:00:00Z",
    refresh: "重新汇总这周的巡检台账",
    data: { checks: { rows } },
    layout: {
      type: "stack",
      children: [
        {
          type: "metrics",
          items: [
            { label: "设备", value: rows.length },
            { label: "异常", value: count("异常"), tone: "danger", delta: { value: -4, good: "down" } },
            { label: "关注", value: count("关注"), tone: "warn" },
            { label: "待复检", value: count("待复检") },
          ],
        },
        {
          type: "table",
          id: "ledger",
          data: "checks",
          search: ["asset", "note", "owner"],
          filters: [
            { field: "status", label: "状态", multi: true },
            { field: "site", label: "机房", multi: true },
            { field: "kind", label: "类型" },
          ],
          sort: { field: "score", dir: "asc" },
          select: "many",
          columns: [
            { field: "asset", title: "设备" },
            { field: "site", title: "机房" },
            { field: "status", title: "状态", as: "badge", tones: { 正常: "ok", 关注: "warn", 异常: "danger", 待复检: "info" } },
            { field: "score", title: "得分", as: "number" },
            { field: "owner", title: "负责", as: "avatar" },
            { field: "kind", title: "类型" },
            { field: "checked_at", title: "巡检时间", as: "datetime" },
            { field: "due", title: "复检日期", as: "date" },
            { field: "duration", title: "用时", as: "duration" },
            { field: "report", title: "报告", as: "path", priority: "low" },
            { field: "ticket", title: "工单", as: "url", priority: "low" },
            { field: "note", title: "备注", priority: "low" },
          ],
          actions: [
            { do: "quote_to_composer", label: "派给负责组", template: "- {asset}（{site}，{status}，{note}）→ {owner}" },
            { do: "copy", field: "asset", label: "复制设备号" },
          ],
        },
      ],
    },
  };
}

function checklistPage(): Record<string, unknown> {
  const items: LivePageRow[] = [
    ["数据库迁移脚本在预发跑过一遍", "发布前", "已完成", "后端"],
    ["回滚脚本写好并演练", "发布前", "进行中", "后端"],
    ["新接口的限流阈值确认", "发布前", "未开始", "后端"],
    ["前端资源已上 CDN 并预热", "发布前", "已完成", "前端"],
    ["客服知识库更新了新流程", "发布前", "未开始", "运营"],
    ["监控告警加上新指标", "发布中", "进行中", "运维"],
    ["灰度 5% 观察 30 分钟", "发布中", "未开始", "运维"],
    ["错误率和延迟对比基线", "发布中", "未开始", "运维"],
    ["全量后抽查十个订单", "发布后", "未开始", "测试"],
    ["发布说明发到用户群", "发布后", "未开始", "运营"],
    ["复盘会议约好时间", "发布后", "已完成", "项目"],
  ].map(([title, stage, status, owner], i) => ({
    id: `k${i + 1}`,
    title: title!,
    stage: stage!,
    status: status!,
    owner: owner!,
    how: `${owner} 负责；做完在群里回复「${title} 已完成」并附截图。`,
  }));
  const done = items.filter((r) => r.status === "已完成").length;
  return {
    deskfolk_page: 1,
    title: "v3.2 发布核对清单",
    subtitle: "周四 20:00 发布窗口；勾选几项后按「标记为已完成」告诉我，我来更新清单",
    icon: "check",
    status: { label: "发布前", tone: "warn" },
    updated_at: "2026-12-07T06:00:00Z",
    refresh: "按最新进度更新发布核对清单",
    data: { items: { rows: items } },
    layout: {
      type: "stack",
      children: [
        { type: "progress", label: "已完成", value: done, max: items.length, tone: "ok" },
        {
          type: "steps",
          items: [
            { title: "发布前", state: "current", note: `${items.filter((r) => r.stage === "发布前" && r.status !== "已完成").length} 项未完成` },
            { title: "发布中", state: "todo" },
            { title: "发布后", state: "todo" },
          ],
        },
        {
          type: "split",
          list: {
            type: "list",
            id: "checklist",
            data: "items",
            title: "title",
            subtitle: "owner",
            badges: [{ field: "status", tones: { 已完成: "ok", 进行中: "warn", 未开始: "neutral" } }],
            group_by: "stage",
            filters: [{ field: "status", label: "状态", multi: true }],
            select: "many",
            actions: [{ do: "quote_to_composer", label: "标记为已完成", template: "已完成：{title}" }],
          },
          detail: {
            type: "stack",
            children: [
              {
                type: "fields",
                items: [
                  { label: "事项", field: "title" },
                  { label: "阶段", field: "stage", as: "badge" },
                  { label: "状态", field: "status", as: "badge" },
                  { label: "怎么算完成", field: "how" },
                ],
              },
              { type: "actions", actions: [{ do: "quote_to_composer", label: "问问卡在哪", template: "「{title}」现在卡在哪？" }] },
            ],
          },
        },
      ],
    },
  };
}

export const LIVE_PAGE_EXAMPLES: readonly LivePageExample[] = [
  { id: "inventory", purpose: "盘点：先给结论数字，再分段列明细，底部放刷新入口", page: inventoryPage() },
  { id: "comparison", purpose: "对比矩阵：每个方案一行、每个维度一列，选中看详情", page: comparisonPage() },
  { id: "ledger", purpose: "台账：几百行可搜可筛的表，批量引用选中行", page: ledgerPage() },
  { id: "checklist", purpose: "核对清单：按阶段分组，勾选后引用给 Agent 更新", page: checklistPage() },
];
