/**
 * The node catalog of live pages (ADR 0120, addendum 2): every block an Agent can write, its
 * fields, what each means, and a minimal example. One list drives three things:
 * - the validator: blocks marked `generic` are checked field by field from their spec here
 *   (unknown fields warn; unknown enum values fall back in the app's lenient reading);
 * - the Agent's guide (`describe_page`), which prints the same list;
 * - the tests, which validate every example strictly.
 * The older blocks (`custom`) keep hand-written checks in `live-pages.ts`; their entries here are
 * the documentation and the field whitelist.
 */
import {
  LIVE_PAGE_CHART_KINDS,
  LIVE_PAGE_FORM_INPUTS,
  LIVE_PAGE_MEDIA_KINDS,
  LIVE_PAGE_STEP_STATES,
} from "./live-page-enums.ts";

/** Doc text: [Chinese, English]. */
export type LivePageDoc = readonly [string, string];

export type LivePageFieldSpec =
  | { t: "str"; req?: true; doc: LivePageDoc }
  | { t: "text"; req?: true; doc: LivePageDoc }
  | { t: "num"; req?: true; min?: number; max?: number; doc: LivePageDoc }
  | { t: "bool"; doc: LivePageDoc }
  /** A closed set; an unknown value is softable (dropped, or `fallback` when required). */
  | { t: "enum"; of: readonly string[]; req?: true; fallback?: string; doc: LivePageDoc }
  | { t: "tone"; doc: LivePageDoc }
  | { t: "cell"; doc: LivePageDoc }
  | { t: "icon"; doc: LivePageDoc }
  | { t: "tones"; doc: LivePageDoc }
  | { t: "scalar"; req?: true; doc: LivePageDoc }
  | { t: "strnum"; req?: true; doc: LivePageDoc }
  | { t: "nums"; max: number; doc: LivePageDoc }
  /** A string or a list of them; read as a list. */
  | { t: "strs"; max: number; req?: true; doc: LivePageDoc }
  /** The name of a dataset declared in the page's `data`. */
  | { t: "dataset"; req?: true; doc: LivePageDoc }
  /** A row field's name. */
  | { t: "field"; req?: true; doc: LivePageDoc }
  /** A block id, unique on the page (keeps its state across rewrites). */
  | { t: "id"; req?: true; doc: LivePageDoc }
  /** A safe path relative to the page's folder. */
  | { t: "path"; req?: true; doc: LivePageDoc }
  | { t: "actions"; doc: LivePageDoc }
  | { t: "badges"; doc: LivePageDoc }
  /** `["a", {"value": "b", "label": "B"}]`, read as `{ value, label }[]`. */
  | { t: "options"; max: number; doc: LivePageDoc }
  /** A scalar, or a list of strings (a multi-select's default). */
  | { t: "value"; doc: LivePageDoc }
  | { t: "list"; of: Readonly<Record<string, LivePageFieldSpec>>; max: number; min?: number; req?: true; doc: LivePageDoc }
  | { t: "obj"; of: Readonly<Record<string, LivePageFieldSpec>>; req?: true; doc: LivePageDoc }
  /** A child block. */
  | { t: "node"; req?: true; doc: LivePageDoc };

export type LivePageNodeSpec = {
  type: string;
  /** container: holds blocks; linked: reads a dataset; leaf: neither. */
  role: "container" | "leaf" | "linked";
  /** Checked from `fields` here (true), or by hand in `live-pages.ts`. */
  generic: boolean;
  /** Since which part of the protocol: the first version, or addendum 2's phase 1 or 2. */
  since: "v1" | "a2.1" | "a2.2";
  doc: LivePageDoc;
  fields: Readonly<Record<string, LivePageFieldSpec>>;
  /** A minimal, valid block (with the page data it needs, if any). */
  example: Record<string, unknown>;
};

const tone = (zh: string, en: string): LivePageFieldSpec => ({ t: "tone", doc: [zh, en] });
const str = (zh: string, en: string, req?: true): LivePageFieldSpec => (req ? { t: "str", req, doc: [zh, en] } : { t: "str", doc: [zh, en] });

/** The fields a metric has, inside `metric` and each of `metrics`' items. */
export const METRIC_FIELDS_SPEC: Readonly<Record<string, LivePageFieldSpec>> = {
  label: str("名称", "Label", true),
  value: { t: "strnum", req: true, doc: ["数值（数字或短文本）", "Value (a number or short text)"] },
  unit: str("单位，写在数值后面，如「ms」「个」", "Unit after the value, e.g. \"ms\""),
  tone: tone("有状态含义时才用：ok 好、warn 要注意、danger 有问题", "Only when it means a state: ok, warn, danger"),
  hint: str("一行说明", "One line of explanation"),
  delta: {
    t: "obj",
    doc: ["和上次比的变化", "Change since last time"],
    of: {
      value: { t: "strnum", req: true, doc: ["变化量，如 12 或 \"+3%\"", "The change, e.g. 12 or \"+3%\""] },
      good: { t: "enum", of: ["up", "down"], doc: ["往哪个方向是好事（决定红绿），默认 up", "Which way is good (green), default up"] },
    },
  },
  spark: { t: "nums", max: 60, doc: ["迷你走势，按时间顺序的数", "A tiny trend line: numbers in time order"] },
};

const COLLECTION_FIELDS: Readonly<Record<string, LivePageFieldSpec>> = {
  id: { t: "id", req: true, doc: ["块 id，页内唯一", "Block id, unique on the page"] },
  data: { t: "dataset", req: true, doc: ["数据集名", "Dataset name"] },
  title: { t: "field", req: true, doc: ["标题字段", "Title field"] },
  subtitle: { t: "field", doc: ["副标题字段", "Subtitle field"] },
  badges: { t: "badges", doc: ["徽标字段与配色", "Badge fields and their tones"] },
  actions: { t: "actions", doc: ["作用于点选那一项的动作", "Actions on the picked item"] },
};

export const LIVE_PAGE_NODE_CATALOG: readonly LivePageNodeSpec[] = [
  // ——— Containers ———
  {
    type: "stack",
    role: "container",
    generic: false,
    since: "v1",
    doc: ["从上到下排列", "Blocks top to bottom"],
    fields: { children: { t: "list", of: {}, max: 200, doc: ["子块", "Child blocks"] } },
    example: { type: "stack", children: [{ type: "text", markdown: "上" }, { type: "text", markdown: "下" }] },
  },
  {
    type: "row",
    role: "container",
    generic: false,
    since: "v1",
    doc: ["并排；放不下时均匀换行", "Side by side; wraps into even lines when narrow"],
    fields: { children: { t: "list", of: {}, max: 200, doc: ["子块", "Child blocks"] } },
    example: { type: "row", children: [{ type: "metric", label: "A", value: 1 }, { type: "metric", label: "B", value: 2 }] },
  },
  {
    type: "grid",
    role: "container",
    generic: false,
    since: "v1",
    doc: ["网格，columns 是上限，窄了自动减列", "A grid; columns is a ceiling, fewer when narrow"],
    fields: {
      columns: { t: "num", req: true, min: 2, max: 4, doc: ["列数 2/3/4", "2, 3 or 4"] },
      children: { t: "list", of: {}, max: 200, doc: ["子块", "Child blocks"] },
    },
    example: { type: "grid", columns: 2, children: [{ type: "text", markdown: "a" }, { type: "text", markdown: "b" }] },
  },
  {
    type: "section",
    role: "container",
    generic: false,
    since: "v1",
    doc: ["带标题、可折叠的一段", "A titled, collapsible part"],
    fields: {
      id: { t: "id", doc: ["可选；重写页面后展开状态跟着它", "Optional; the open state follows it across rewrites"] },
      title: str("标题", "Title", true),
      collapsed: { t: "bool", doc: ["一开始收起", "Start collapsed"] },
      hint: str("标题旁的说明（悬停可见）", "Help next to the title (on hover)"),
      children: { t: "list", of: {}, max: 200, doc: ["子块", "Child blocks"] },
    },
    example: { type: "section", title: "细节", children: [{ type: "text", markdown: "…" }] },
  },
  {
    type: "tabs",
    role: "container",
    generic: false,
    since: "v1",
    doc: ["页内标签，一次看一个", "Inner tabs, one at a time"],
    fields: {
      id: { t: "id", doc: ["可选；重写后当前标签跟着它", "Optional; the current tab follows it"] },
      tabs: { t: "list", max: 12, of: { title: str("标签名", "Tab title", true), child: { t: "node", req: true, doc: ["内容", "Content"] } }, doc: ["标签", "Tabs"] },
    },
    example: { type: "tabs", tabs: [{ title: "A", child: { type: "text", markdown: "a" } }, { title: "B", child: { type: "text", markdown: "b" } }] },
  },
  {
    type: "accordion",
    role: "container",
    generic: true,
    since: "a2.2",
    doc: ["手风琴：一组可展开的项，一次只展开一个", "Accordion: items of which one opens at a time"],
    fields: {
      id: { t: "id", doc: ["可选；重写后展开的项跟着它", "Optional; the open item follows it"] },
      items: {
        t: "list",
        req: true,
        min: 1,
        max: 12,
        doc: ["项", "Items"],
        of: { title: str("标题", "Title", true), hint: str("标题旁的说明", "Help next to the title"), child: { t: "node", req: true, doc: ["内容", "Content"] } },
      },
    },
    example: { type: "accordion", items: [{ title: "为什么", child: { type: "text", markdown: "因为…" } }, { title: "怎么做", child: { type: "text", markdown: "先…" } }] },
  },
  {
    type: "split",
    role: "container",
    generic: false,
    since: "v1",
    doc: ["主从分栏：左边表格或列表，右边是选中那行的详情（窄屏时详情是单独一页）", "Master–detail: a table or list, and the picked row's detail (its own page when narrow)"],
    fields: {
      list: { t: "node", req: true, doc: ["table 或 list", "A table or list"] },
      detail: { t: "node", req: true, doc: ["详情，可用 fields 读选中的行", "The detail; fields reads the picked row"] },
    },
    example: {
      type: "split",
      list: { type: "list", id: "items", data: "items", title: "name" },
      detail: { type: "fields", items: [{ label: "名称", field: "name" }] },
    },
  },
  // ——— Text and figures ———
  {
    type: "text",
    role: "leaf",
    generic: false,
    since: "v1",
    doc: ["Markdown 文字", "Markdown text"],
    fields: { markdown: { t: "text", req: true, doc: ["Markdown", "Markdown"] } },
    example: { type: "text", markdown: "**结论**：可以上线。" },
  },
  {
    type: "callout",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["醒目的一段：结论、风险、下一步", "A highlighted note: a conclusion, a risk, a next step"],
    fields: {
      tone: tone("info 说明、ok 结论、warn 风险、danger 问题", "info, ok (conclusion), warn (risk), danger (problem)"),
      title: str("标题", "Title"),
      markdown: { t: "text", req: true, doc: ["内容（Markdown）", "Body (Markdown)"] },
    },
    example: { type: "callout", tone: "warn", title: "风险", markdown: "回滚脚本还没演练。" },
  },
  {
    type: "metric",
    role: "leaf",
    generic: false,
    since: "v1",
    doc: ["一个关键数字", "One key figure"],
    fields: METRIC_FIELDS_SPEC,
    example: { type: "metric", label: "错误率", value: 0.4, unit: "%", delta: { value: -0.2, good: "down" }, spark: [0.9, 0.7, 0.6, 0.4] },
  },
  {
    type: "metrics",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["一排关键数字（会自动换行，比把很多 metric 放进 row 好）", "A strip of key figures (wraps by itself; better than many metrics in a row)"],
    fields: { items: { t: "list", req: true, min: 1, max: 12, of: METRIC_FIELDS_SPEC, doc: ["各个数字", "The figures"] } },
    example: { type: "metrics", items: [{ label: "总数", value: 200 }, { label: "异常", value: 7, tone: "danger" }] },
  },
  {
    type: "kv",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["静态键值对（不依赖选中行）", "Static key–value pairs (not tied to a picked row)"],
    fields: {
      columns: { t: "num", min: 1, max: 3, doc: ["分几列排（1–3），窄了自动减", "Columns (1–3), fewer when narrow"] },
      items: {
        t: "list",
        req: true,
        min: 1,
        max: 40,
        doc: ["键值", "Pairs"],
        of: {
          label: str("键", "Key", true),
          value: { t: "scalar", req: true, doc: ["值", "Value"] },
          as: { t: "cell", doc: ["值的显示方式（同表格单元格）", "How the value shows (as a table cell)"] },
          tone: tone("值的配色（badge 时）", "The value's tone (as a badge)"),
          hint: str("说明", "Help"),
        },
      },
    },
    example: { type: "kv", columns: 2, items: [{ label: "版本", value: "v3.2", as: "code" }, { label: "状态", value: "已发布", as: "badge", tone: "ok" }] },
  },
  {
    type: "progress",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["进度条", "A progress bar"],
    fields: {
      label: str("名称", "Label", true),
      value: { t: "num", req: true, min: 0, doc: ["当前值", "Current value"] },
      max: { t: "num", min: 0, doc: ["满值，默认 100", "Full value, default 100"] },
      tone: tone("配色", "Tone"),
      hint: str("说明", "Help"),
    },
    example: { type: "progress", label: "迁移进度", value: 37, max: 50 },
  },
  {
    type: "steps",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["分步进度：做到哪一步了", "Steps: how far along"],
    fields: {
      items: {
        t: "list",
        req: true,
        min: 1,
        max: 30,
        doc: ["步骤", "Steps"],
        of: {
          title: str("步骤名", "Step", true),
          state: { t: "enum", of: LIVE_PAGE_STEP_STATES, doc: ["done 完成 / current 进行中 / todo 未开始 / blocked 卡住 / skipped 跳过", "done / current / todo / blocked / skipped"] },
          note: str("备注", "Note"),
        },
      },
    },
    example: { type: "steps", items: [{ title: "备份", state: "done" }, { title: "迁移", state: "current" }, { title: "验证", state: "todo" }] },
  },
  {
    type: "divider",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["分隔线，可带小标题", "A divider, with an optional label"],
    fields: { label: str("小标题", "Label") },
    example: { type: "divider", label: "附录" },
  },
  {
    type: "chart",
    role: "linked",
    generic: true,
    since: "a2.1",
    doc: ["图表：柱、线、环；数据先在 data 里算好，页面只画，不做计算", "A chart: bar, line or donut; compute the numbers into data first, the page only draws them"],
    fields: {
      kind: { t: "enum", of: LIVE_PAGE_CHART_KINDS, req: true, fallback: "bar", doc: ["bar 柱 / line 线 / donut 环", "bar / line / donut"] },
      data: { t: "dataset", req: true, doc: ["数据集名", "Dataset name"] },
      x: { t: "field", req: true, doc: ["横轴（环图：每块的名称）字段", "Category field (donut: the slice names)"] },
      y: { t: "strs", req: true, max: 6, doc: ["数值字段，一个或几个（几条线/几组柱）；环图只用第一个", "Value field(s), one per series; donut uses the first"] },
      title: str("标题", "Title"),
      stacked: { t: "bool", doc: ["柱图堆叠", "Stack the bars"] },
      height: { t: "enum", of: ["sm", "md", "lg"], doc: ["高度，默认 md", "Height, default md"] },
      tones: { t: "tones", doc: ["系列名或类别 → 配色", "Series or category → tone"] },
    },
    example: { type: "chart", kind: "bar", data: "weekly", x: "day", y: ["done", "failed"], title: "每天的任务" },
  },
  {
    type: "image",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["图片（活页目录内的相对路径）", "A picture (a path relative to the page)"],
    fields: {
      path: { t: "path", req: true, doc: ["相对路径", "Relative path"] },
      alt: str("替代文字", "Alt text"),
      caption: str("说明", "Caption"),
      fit: { t: "enum", of: ["contain", "cover"], doc: ["contain 完整显示（默认）/ cover 铺满裁切", "contain (default) or cover"] },
    },
    example: { type: "image", path: "shots/home.png", caption: "首页" },
  },
  {
    type: "code",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["代码块（带高亮和复制）", "A code block (highlighted, with copy)"],
    fields: { code: { t: "text", req: true, doc: ["代码", "Code"] }, lang: str("语言，如 ts、sql", "Language, e.g. ts"), title: str("标题", "Title") },
    example: { type: "code", lang: "sql", code: "select count(*) from orders;" },
  },
  {
    type: "diff",
    role: "leaf",
    generic: true,
    since: "a2.1",
    doc: ["改前改后对比", "Before and after, compared"],
    fields: {
      before: { t: "text", req: true, doc: ["改前", "Before"] },
      after: { t: "text", req: true, doc: ["改后", "After"] },
      lang: str("语言", "Language"),
      title: str("标题", "Title"),
    },
    example: { type: "diff", before: "timeout: 30", after: "timeout: 60", title: "config.yaml" },
  },
  {
    type: "media",
    role: "leaf",
    generic: true,
    since: "a2.2",
    doc: ["本地视频或音频（活页目录内）", "A local video or audio file (relative to the page)"],
    fields: {
      kind: { t: "enum", of: LIVE_PAGE_MEDIA_KINDS, req: true, fallback: "video", doc: ["video / audio", "video / audio"] },
      path: { t: "path", req: true, doc: ["相对路径", "Relative path"] },
      caption: str("说明", "Caption"),
    },
    example: { type: "media", kind: "video", path: "clips/demo.mp4", caption: "演示" },
  },
  {
    type: "gallery",
    role: "leaf",
    generic: true,
    since: "a2.2",
    doc: ["图集：一组图片左右翻看", "A gallery: pictures to swipe through"],
    fields: {
      images: {
        t: "list",
        req: true,
        min: 1,
        max: 24,
        doc: ["图片", "Pictures"],
        of: { path: { t: "path", req: true, doc: ["相对路径", "Relative path"] }, caption: str("说明", "Caption") },
      },
    },
    example: { type: "gallery", images: [{ path: "shots/1.png", caption: "第一版" }, { path: "shots/2.png", caption: "第二版" }] },
  },
  // ——— Data views ———
  {
    type: "table",
    role: "linked",
    generic: false,
    since: "v1",
    doc: ["表格：可搜、可筛、可排序、可分组、可多选；窄了先收起次要的列，再变卡片", "A table: search, filter, sort, group, pick many; folds columns when narrow, then becomes cards"],
    fields: {
      id: { t: "id", req: true, doc: ["块 id", "Block id"] },
      data: { t: "dataset", req: true, doc: ["数据集名", "Dataset name"] },
      columns: {
        t: "list",
        req: true,
        max: 16,
        doc: ["列：先写最重要的，次要的标 priority: low", "Columns, most important first; mark minor ones priority: low"],
        of: {
          field: { t: "field", req: true, doc: ["字段", "Field"] },
          title: str("列名", "Title", true),
          as: { t: "cell", doc: ["显示方式", "How it shows"] },
          tones: { t: "tones", doc: ["值 → 配色（badge/tags）", "Value → tone (badge, tags)"] },
          sortable: { t: "bool", doc: ["可点表头排序（默认可以）", "Header sorts (default true)"] },
          priority: { t: "enum", of: ["low"], doc: ["窄了先收起", "Folds first when narrow"] },
          unit: str("单位（number、currency 用）", "Unit (number, currency)"),
          hint: str("表头说明", "Header help"),
        },
      },
      search: { t: "strs", max: 16, doc: ["可搜索的字段", "Searchable fields"] },
      filters: {
        t: "list",
        max: 8,
        doc: ["筛选", "Filters"],
        of: {
          field: { t: "field", req: true, doc: ["字段", "Field"] },
          label: str("名称", "Label", true),
          multi: { t: "bool", doc: ["可多选", "Pick many"] },
          as: { t: "enum", of: ["chips", "select", "segmented", "toggle", "date_range", "range"], doc: ["chips 标签（默认）/ select 下拉 / segmented 分段 / toggle 开关（字段为真）/ date_range 日期范围 / range 数值范围", "chips (default) / select / segmented / toggle (field is true) / date_range / range"] },
        },
      },
      sort: { t: "obj", of: { field: { t: "field", req: true, doc: ["字段", "Field"] }, dir: { t: "enum", of: ["asc", "desc"], req: true, doc: ["方向", "Direction"] } }, doc: ["默认排序", "Default sort"] },
      group_by: { t: "field", doc: ["按这个字段分组", "Group by this field"] },
      select: { t: "enum", of: ["none", "one", "many"], doc: ["点选方式", "Picking"] },
      actions: { t: "actions", doc: ["作用于选中行的动作", "Actions on the picked rows"] },
    },
    example: {
      type: "table",
      id: "orders",
      data: "orders",
      search: ["customer"],
      filters: [{ field: "status", label: "状态" }],
      columns: [
        { field: "customer", title: "客户" },
        { field: "status", title: "状态", as: "badge", tones: { 已付: "ok", 待付: "warn" } },
        { field: "amount", title: "金额", as: "currency", unit: "¥" },
      ],
    },
  },
  {
    type: "list",
    role: "linked",
    generic: false,
    since: "v1",
    doc: ["列表：每行一个标题、副标题和徽标", "A list: a title, subtitle and badges per row"],
    fields: {
      id: { t: "id", req: true, doc: ["块 id", "Block id"] },
      data: { t: "dataset", req: true, doc: ["数据集名", "Dataset name"] },
      title: { t: "field", req: true, doc: ["标题字段", "Title field"] },
      subtitle: { t: "field", doc: ["副标题字段", "Subtitle field"] },
      badges: { t: "badges", doc: ["徽标", "Badges"] },
      search: { t: "strs", max: 16, doc: ["可搜索的字段", "Searchable fields"] },
      filters: { t: "list", max: 8, of: {}, doc: ["同 table", "As in table"] },
      sort: { t: "obj", of: {}, doc: ["同 table", "As in table"] },
      group_by: { t: "field", doc: ["分组字段", "Group field"] },
      select: { t: "enum", of: ["none", "one", "many"], doc: ["点选方式", "Picking"] },
      actions: { t: "actions", doc: ["动作", "Actions"] },
    },
    example: { type: "list", id: "todo", data: "todo", title: "title", subtitle: "owner", badges: [{ field: "state", tones: { 完成: "ok" } }] },
  },
  {
    type: "board",
    role: "linked",
    generic: true,
    since: "a2.2",
    doc: ["看板：按某个字段分列的卡片", "A board: cards in columns by a field"],
    fields: {
      ...COLLECTION_FIELDS,
      column: { t: "field", req: true, doc: ["分列字段", "The field that picks the column"] },
      columns: { t: "strs", max: 12, doc: ["列的顺序（不写按出现顺序）", "Column order (default: as they appear)"] },
    },
    example: { type: "board", id: "kanban", data: "tasks", column: "stage", columns: ["待办", "进行中", "完成"], title: "title", subtitle: "owner" },
  },
  {
    type: "calendar",
    role: "linked",
    generic: true,
    since: "a2.2",
    doc: ["日历：按日期字段排进月历，点一天看那天的项", "A calendar: rows by their date field in a month; a day lists its rows"],
    fields: { ...COLLECTION_FIELDS, date: { t: "field", req: true, doc: ["日期字段（YYYY-MM-DD 或 ISO 时间）", "Date field (YYYY-MM-DD or ISO)"] } },
    example: { type: "calendar", id: "releases", data: "releases", date: "day", title: "name" },
  },
  {
    type: "tree",
    role: "linked",
    generic: true,
    since: "a2.2",
    doc: ["树：按父项字段排成层级，可展开收起", "A tree: rows nested by their parent field"],
    fields: { ...COLLECTION_FIELDS, parent: { t: "field", req: true, doc: ["父项 key 字段（顶层为空）", "The parent row's key (empty at the top)"] } },
    example: { type: "tree", id: "org", data: "org", parent: "parent", title: "name" },
  },
  {
    type: "fields",
    role: "leaf",
    generic: false,
    since: "v1",
    doc: ["只在 split 的 detail 里：显示选中行的字段", "Only inside a split's detail: the picked row's fields"],
    fields: {
      items: { t: "list", max: 40, of: { label: str("名称", "Label", true), field: { t: "field", req: true, doc: ["字段", "Field"] }, as: { t: "cell", doc: ["显示方式", "How it shows"] } }, doc: ["字段", "Fields"] },
    },
    example: { type: "fields", items: [{ label: "名称", field: "name" }] },
  },
  {
    type: "form",
    role: "leaf",
    generic: true,
    since: "a2.2",
    doc: [
      "表单：填的值只留在窗口里，按动作按钮时用 {form.字段id} 代进模板，填进输入框由用户发出",
      "A form: values stay in the window; an action fills {form.<field id>} into its template and puts it in the composer for the user to send",
    ],
    fields: {
      id: { t: "id", req: true, doc: ["表单 id；重写页面后同 id 的值保留", "Form id; values with the same ids survive rewrites"] },
      title: str("标题", "Title"),
      fields: {
        t: "list",
        req: true,
        min: 1,
        max: 24,
        doc: ["字段", "Fields"],
        of: {
          id: { t: "str", req: true, doc: ["字段 id，模板里写 {form.这个id}", "Field id; templates read {form.<id>}"] },
          label: str("名称", "Label", true),
          input: { t: "enum", of: LIVE_PAGE_FORM_INPUTS, req: true, fallback: "text", doc: ["控件", "Control"] },
          options: { t: "options", max: 50, doc: ["选项（radio/select/multiselect/segmented）", "Options (radio, select, multiselect, segmented)"] },
          min: { t: "num", doc: ["最小值（number/slider）", "Min (number, slider)"] },
          max: { t: "num", doc: ["最大值", "Max"] },
          step: { t: "num", min: 0, doc: ["步长", "Step"] },
          default: { t: "value", doc: ["默认值", "Default"] },
          placeholder: str("占位提示", "Placeholder"),
          required: { t: "bool", doc: ["必填：没填时动作按钮不可用", "Required: actions stay disabled until filled"] },
          hint: str("说明", "Help"),
        },
      },
      actions: { t: "actions", doc: ["quote_to_composer / copy，模板里用 {form.字段id}", "quote_to_composer or copy; templates use {form.<field id>}"] },
    },
    example: {
      type: "form",
      id: "ask",
      title: "改需求",
      fields: [
        { id: "scope", label: "范围", input: "segmented", options: ["只改文案", "改流程"] },
        { id: "due", label: "截止", input: "date" },
        { id: "note", label: "补充", input: "textarea" },
      ],
      actions: [{ do: "quote_to_composer", label: "发给 Agent", template: "按「{form.scope}」改，{form.due} 前完成。{form.note}" }],
    },
  },
  {
    type: "actions",
    role: "leaf",
    generic: false,
    since: "v1",
    doc: ["一排按钮", "A row of buttons"],
    fields: { actions: { t: "actions", doc: ["动作", "Actions"] } },
    example: { type: "actions", actions: [{ do: "quote_to_composer", label: "刷新", template: "刷新这个页面" }] },
  },
];

export const LIVE_PAGE_NODE_SPECS: ReadonlyMap<string, LivePageNodeSpec> = new Map(LIVE_PAGE_NODE_CATALOG.map((s) => [s.type, s]));

/** The page's own fields, its head (addendum 2, phase 1). */
export const LIVE_PAGE_HEAD_FIELDS: Readonly<Record<string, LivePageFieldSpec>> = {
  title: str("标题", "Title", true),
  subtitle: str("副标题：一句话说这页是什么", "Subtitle: what this page is, in a line"),
  icon: { t: "icon", doc: ["图标", "Icon"] },
  status: { t: "obj", of: { label: str("状态文字", "Status", true), tone: tone("配色", "Tone") }, doc: ["页头的状态徽标", "A status badge in the head"] },
  meta: {
    t: "list",
    max: 8,
    of: { label: str("名称", "Label", true), value: str("值", "Value", true) },
    doc: ["页头的出处信息：来源、基线、范围", "Head facts: source, baseline, scope"],
  },
  updated_at: str("数据的时间（ISO），页头显示「x 分钟前」", "When the data was taken (ISO); the head shows \"x min ago\""),
  note: str("一行备注", "A note line"),
  refresh: str("「刷新」按钮填进输入框的话，如「刷新这个页面」", "What Refresh puts in the composer, e.g. \"refresh this page\""),
  actions: { t: "actions", doc: ["页头右侧的按钮", "Buttons at the head's right"] },
};
