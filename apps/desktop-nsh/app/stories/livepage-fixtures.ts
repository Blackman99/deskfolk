/**
 * Live page fixtures for the width and block tests (ADR 0120, addendum 2), beside the four
 * reference pages: every block on one page, and tables nested in a row, a grid and a split's
 * detail. Made-up data.
 */

const days = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export const BLOCKS_PAGE = {
  deskfolk_page: 1,
  title: "所有块",
  subtitle: "每种块各放一个，看它们在各种宽度下的样子",
  icon: "grid",
  status: { label: "示例", tone: "info" },
  meta: [{ label: "数据", value: "编的" }],
  updated_at: "2026-12-07T05:00:00Z",
  refresh: "刷新所有块",
  actions: [{ do: "copy", text: "blocks.page.json", label: "复制文件名" }],
  data: {
    weekly: { rows: days.map((day, i) => ({ id: `d${i}`, day, done: 3 + ((i * 5) % 7), failed: i % 3 })) },
    tasks: {
      rows: [
        { id: "k1", title: "画首页", owner: "林夏", stage: "待办", risk: "low" },
        { id: "k2", title: "接支付", owner: "周舟", stage: "进行中", risk: "high" },
        { id: "k3", title: "写文档", owner: "陈默", stage: "完成", risk: "low" },
        { id: "k4", title: "压测", owner: "许诺", stage: "进行中", risk: "medium" },
      ],
    },
    releases: {
      rows: [
        { id: "r1", name: "v3.2 发布", day: "2026-12-10", kind: "发布" },
        { id: "r2", name: "冻结代码", day: "2026-12-08", kind: "里程碑" },
        { id: "r3", name: "复盘", day: "2026-12-12", kind: "会议" },
      ],
    },
    org: {
      rows: [
        { id: "a", name: "研发部", parent: null, size: 3 },
        { id: "b", name: "前端组", parent: "a", size: 1 },
        { id: "c", name: "后端组", parent: "a", size: 1 },
        { id: "d", name: "支付小组", parent: "c", size: 1 },
      ],
    },
    people: {
      rows: [
        { id: "p1", name: "林夏", team: "前端", done: true, share: 80, tags: "前端,设计", bytes: 2048000, cost: 1234.5, seen: "2026-12-07T04:00:00Z", day: "2026-12-07" },
        { id: "p2", name: "周舟", team: "后端", done: false, share: 35, tags: "后端", bytes: 512, cost: 88, seen: "2026-12-01T04:00:00Z", day: "2026-12-01" },
      ],
    },
  },
  layout: {
    type: "stack",
    children: [
      { type: "callout", tone: "ok", title: "结论", markdown: "所有块都能画出来，窄屏也不重叠。" },
      {
        type: "metrics",
        items: [
          { label: "完成", value: 32, unit: "个", delta: { value: 5 }, spark: [10, 14, 20, 26, 32] },
          { label: "失败", value: 3, tone: "danger", delta: { value: 1, good: "down" } },
          { label: "耗时", value: 1.8, unit: "s", delta: { value: -0.4, good: "down" } },
        ],
      },
      { type: "progress", label: "迁移进度", value: 37, max: 50 },
      { type: "steps", items: [{ title: "备份", state: "done" }, { title: "迁移", state: "current", note: "37/50" }, { title: "验证", state: "todo" }, { title: "旧库下线", state: "blocked", note: "等审批" }] },
      { type: "kv", columns: 2, items: [{ label: "版本", value: "v3.2", as: "code" }, { label: "状态", value: "灰度中", tone: "warn" }, { label: "负责人", value: "周舟" }, { label: "链接", value: "https://example.com/r/32", as: "url" }] },
      { type: "divider", label: "图表" },
      { type: "chart", kind: "bar", data: "weekly", x: "day", y: ["done", "failed"], title: "每天的任务", stacked: true },
      { type: "chart", kind: "line", data: "weekly", x: "day", y: ["done"], title: "完成趋势", height: "sm" },
      { type: "chart", kind: "donut", data: "tasks", x: "title", y: ["risk"], title: "环图（非数字的值按 0）", height: "sm" },
      { type: "divider", label: "数据视图" },
      { type: "board", id: "kanban", data: "tasks", column: "stage", columns: ["待办", "进行中", "完成"], title: "title", subtitle: "owner", badges: [{ field: "risk", tones: { high: "danger", medium: "warn", low: "ok" } }], actions: [{ do: "quote_to_composer", label: "问进度", template: "「{title}」进度如何？" }] },
      { type: "calendar", id: "cal", data: "releases", date: "day", title: "name", subtitle: "kind" },
      { type: "tree", id: "orgtree", data: "org", parent: "parent", title: "name" },
      {
        type: "table",
        id: "cells",
        data: "people",
        filters: [
          { field: "team", label: "组", as: "segmented" },
          { field: "name", label: "姓名", as: "select" },
          { field: "done", label: "只看完成的", as: "toggle" },
          { field: "day", label: "日期", as: "date_range" },
          { field: "share", label: "进度", as: "range" },
        ],
        columns: [
          { field: "name", title: "姓名", as: "avatar" },
          { field: "done", title: "完成", as: "check" },
          { field: "share", title: "进度", as: "progress" },
          { field: "tags", title: "标签", as: "tags" },
          { field: "bytes", title: "大小", as: "bytes" },
          { field: "cost", title: "花费", as: "currency", unit: "¥", hint: "含税" },
          { field: "seen", title: "最近", as: "relative_time" },
        ],
      },
      { type: "divider", label: "交互" },
      {
        type: "form",
        id: "ask",
        title: "改需求",
        fields: [
          { id: "scope", label: "范围", input: "segmented", options: ["只改文案", "改流程"] },
          { id: "note", label: "补充", input: "text", required: true, placeholder: "写点什么" },
          { id: "urgent", label: "加急", input: "switch" },
        ],
        actions: [{ do: "quote_to_composer", label: "发给 Agent", template: "按「{form.scope}」改：{form.note}（加急：{form.urgent}）" }],
      },
      {
        type: "form",
        id: "all",
        title: "每种输入",
        fields: [
          { id: "text", label: "单行", input: "text" },
          { id: "textarea", label: "多行", input: "textarea" },
          { id: "number", label: "数字", input: "number", min: 0, max: 10 },
          { id: "slider", label: "滑杆", input: "slider", min: 0, max: 100, step: 5, default: 40 },
          { id: "switch", label: "开关", input: "switch" },
          { id: "checkbox", label: "勾选", input: "checkbox" },
          { id: "radio", label: "单选", input: "radio", options: ["甲", "乙"] },
          { id: "select", label: "下拉", input: "select", options: [{ value: "a", label: "选项 A" }, { value: "b", label: "选项 B" }] },
          { id: "multiselect", label: "多选", input: "multiselect", options: ["红", "绿", "蓝"] },
          { id: "segmented", label: "分段", input: "segmented", options: ["日", "周", "月"] },
          { id: "date", label: "日期", input: "date" },
          { id: "time", label: "时间", input: "time" },
          { id: "color", label: "颜色", input: "color" },
        ],
        actions: [{ do: "copy", label: "复制", text: "{form.slider} {form.radio} {form.segmented}" }],
      },
      {
        type: "accordion",
        id: "faq",
        items: [
          { title: "第一个问题", child: { type: "text", markdown: "第一个答案" } },
          { title: "第二个问题", hint: "有说明", child: { type: "text", markdown: "第二个答案" } },
        ],
      },
      { type: "code", lang: "ts", title: "example.ts", code: "export const limit = 3;" },
      { type: "diff", title: "config.yaml", before: "timeout: 30\nretries: 1", after: "timeout: 60\nretries: 1" },
      { type: "gallery", images: [{ path: "shots/1.png", caption: "第一版" }, { path: "shots/2.png", caption: "第二版" }] },
      { type: "image", path: "shots/home.png", caption: "首页" },
      { type: "media", kind: "video", path: "clips/demo.mp4", caption: "演示" },
    ],
  },
};

/** Tables where the page is not their width: half a row, a grid cell, a split's detail. */
export const NESTED_PAGE = {
  deskfolk_page: 1,
  title: "嵌套的表格",
  data: {
    wide: {
      rows: Array.from({ length: 6 }, (_, i) => ({
        id: `w${i}`,
        name: `项目 ${i}`,
        owner: ["林夏", "周舟"][i % 2],
        status: ["正常", "关注"][i % 2],
        score: 60 + i * 5,
        due: `2026-12-${String(10 + i).padStart(2, "0")}`,
        note: "说明文字",
      })),
    },
  },
  layout: {
    type: "stack",
    children: [
      {
        type: "row",
        children: [
          {
            type: "table",
            id: "inrow",
            data: "wide",
            columns: [
              { field: "name", title: "名称" },
              { field: "owner", title: "负责" },
              { field: "status", title: "状态", as: "badge" },
              { field: "score", title: "得分", as: "number" },
              { field: "due", title: "截止", as: "date" },
              { field: "note", title: "备注", priority: "low" },
            ],
          },
          { type: "metrics", items: [{ label: "项目", value: 6 }, { label: "关注", value: 3, tone: "warn" }] },
        ],
      },
      {
        type: "grid",
        columns: 2,
        children: [
          { type: "list", id: "ingrid", data: "wide", title: "name", subtitle: "owner" },
          { type: "text", markdown: "网格里的另一格" },
        ],
      },
      {
        type: "split",
        list: { type: "list", id: "picker", data: "wide", title: "name" },
        detail: {
          type: "stack",
          children: [
            { type: "fields", items: [{ label: "名称", field: "name" }] },
            {
              type: "table",
              id: "indetail",
              data: "wide",
              columns: [
                { field: "name", title: "名称" },
                { field: "owner", title: "负责" },
                { field: "status", title: "状态", as: "badge" },
                { field: "score", title: "得分", as: "number" },
              ],
            },
          ],
        },
      },
    ],
  },
};

/**
 * The blocks page as an Agent might rewrite it: the form first, its `note` turned from text into a
 * number. Values with the same id and the same kind of input stay; `note` falls back to empty.
 */
export const BLOCKS_PAGE_REWRITTEN = (() => {
  const children = [...(BLOCKS_PAGE.layout.children as Record<string, unknown>[])];
  const at = children.findIndex((c) => c.type === "form" && c.id === "ask");
  const [form] = children.splice(at, 1) as [Record<string, unknown>];
  const fields = (form.fields as Record<string, unknown>[]).map((f) => (f.id === "note" ? { ...f, input: "number", required: false } : f));
  return { ...BLOCKS_PAGE, layout: { type: "stack", children: [{ ...form, fields }, ...children] } };
})();
