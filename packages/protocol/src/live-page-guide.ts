/**
 * The Agent's guide to writing live pages (ADR 0120, addendum 2), read through the `describe_page`
 * tool: how to lay out a page, the design rules the renderer follows, the node catalog and the
 * reference pages as worked examples. Built from `live-page-catalog.ts` and
 * `live-page-examples.ts`, so it never drifts from what the validator accepts.
 *
 * Its own entry (`@real-bot/protocol/live-page-guide`): only the daemon reads it.
 */
import { LIVE_PAGE_HEAD_FIELDS, LIVE_PAGE_NODE_CATALOG, LIVE_PAGE_NODE_SPECS, type LivePageFieldSpec } from "./live-page-catalog.ts";
import { LIVE_PAGE_CELL_KINDS, LIVE_PAGE_ICONS, LIVE_PAGE_TONES } from "./live-page-enums.ts";
import { LIVE_PAGE_EXAMPLES } from "./live-page-examples.ts";
import { LIVE_PAGE_LIMITS } from "./live-pages.ts";

export const LIVE_PAGE_GUIDE_TOPICS = ["overview", "design", "data", "actions", "nodes", "examples"] as const;
export type LivePageGuideTopic = (typeof LIVE_PAGE_GUIDE_TOPICS)[number];

type Lang = "zh" | "en";
const pick = (lang: Lang, zh: string, en: string) => (lang === "zh" ? zh : en);

function overview(lang: Lang): string {
  const L = LIVE_PAGE_LIMITS;
  return pick(
    lang,
    `# 活页是什么
一份 *.page.json：你只写「结构 + 数据」，应用用原生控件画出来，桌面和手机都能用，跟着用户的主题和窗口大小走。不写样式、类名、脚本或表达式——设计由应用负责。

# 怎么做一页
1. 先想清楚这页回答哪一个问题，结论放最上面。
2. 数据多就用脚本算好写进同目录的 .json/.jsonl，页面里用 data.名字.file 引用；少量数据可以直接 rows 内联。汇总、比例、趋势都先算好，页面不做计算。
3. 写页面文件，调 show_page({ path })。返回的 warnings 里有字段写错、配色键对不上、版式问题，逐条改掉再调一次（同一路径原地更新）。
4. 之后数据变了，只要重写数据文件或页面文件，打开着的页面会自己刷新。

# 顶层
{ "deskfolk_page": 1, "title": "…", 页头字段…, "data": { 数据集… }, "layout": 根块 }
页头字段：${headFieldsLine(lang)}

# 上限
页面 ≤ ${L.maxPageBytes / 1024} KiB，数据文件 ≤ ${L.maxDataBytes / 1024 / 1024} MiB，数据集 ≤ ${L.maxDatasets}，每个 ≤ ${L.maxRowsPerDataset} 行，表格 ≤ ${L.maxColumns} 列，块 ≤ ${L.maxNodes} 个，嵌套 ≤ ${L.maxDepth} 层，页内标签 ≤ ${L.maxTabs}，一组动作 ≤ ${L.maxActions}。

更多：describe_page({ topic }) 可看 design（版式规则）、data（数据）、actions（按钮与回流）、nodes（全部块）、examples（四份参考页），或直接写块名如 chart、form。`,
    `# What a live page is
A *.page.json: you write structure and data only; the app draws it with native controls on desktop and phone, following the user's theme and window size. No styles, classes, scripts or expressions — design is the app's job.

# Making one
1. Decide the one question the page answers; put the conclusion at the top.
2. For a lot of data, compute it with a script into .json/.jsonl beside the page and reference it as data.<name>.file; a little data can sit inline as rows. Compute totals, shares and trends first — the page does no arithmetic.
3. Write the page file and call show_page({ path }). Its warnings name wrong fields, tone keys that match nothing and layout issues; fix them and call again (same path updates in place).
4. When data changes later, rewrite the data or page file: an open page refreshes by itself.

# Top level
{ "deskfolk_page": 1, "title": "…", head fields…, "data": { datasets… }, "layout": root block }
Head fields: ${headFieldsLine(lang)}

# Limits
Page ≤ ${L.maxPageBytes / 1024} KiB, data file ≤ ${L.maxDataBytes / 1024 / 1024} MiB, ≤ ${L.maxDatasets} datasets of ≤ ${L.maxRowsPerDataset} rows, ≤ ${L.maxColumns} table columns, ≤ ${L.maxNodes} blocks, nesting ≤ ${L.maxDepth}, ≤ ${L.maxTabs} inner tabs, ≤ ${L.maxActions} actions per group.

More: describe_page({ topic }) with design (layout rules), data, actions (buttons and quoting back), nodes (every block), examples (four reference pages), or a block name such as chart or form.`,
  );
}

function headFieldsLine(lang: Lang): string {
  return Object.entries(LIVE_PAGE_HEAD_FIELDS)
    .filter(([key]) => key !== "title")
    .map(([key, spec]) => `${key}（${spec.doc[lang === "zh" ? 0 : 1]}）`)
    .join(lang === "zh" ? "；" : "; ");
}

function design(lang: Lang): string {
  return pick(
    lang,
    `# 版式规则（渲染器按这些画，你按这些写）
- 一页一个问题。最上面是结论：一句 callout（ok 结论 / warn 风险 / danger 问题），或一排 metrics（4 个以上数字用 metrics，别把很多 metric 塞进 row）。
- 页头写 subtitle（一句话说这页是什么）、updated_at（数据时间）、meta（来源、基线、范围）和 refresh（「刷新」要说的话），别把这些写进正文。
- 主体只有一张大表 / 列表 / 分栏时，把它放在根 stack 的最后：它会占满窗口剩下的高度。其余页面整页滚动。
- 表格：最重要的列放前面，次要的标 priority: "low"——窗口窄时先收起它们（收起的列写在每行下面），剩不到 3 列才变卡片。8 列以上一定要标。
- 状态才上色：tones 只给有好坏含义的值（ok/warn/danger），类别区分用 badge 的中性色。配色只有 ${LIVE_PAGE_TONES.join("/")}，info 与 accent 相同。
- 多段内容用 section 分组（可带 id、hint、collapsed）；并列的几种视图用 tabs；能逐项展开的问答用 accordion；要看某一行的细节用 split（窄屏时详情是单独一页）。
- 嵌套别太深（≤ ${LIVE_PAGE_LIMITS.maxDepth} 层）：stack > section > tabs > split > stack > fields 已经到顶。
- 文字要短：长说明拆成 section；单个 text 不超过 3000 字。
- 宽度不用管：每块按自己的宽度排，row 会均匀换行，grid 的 columns 是上限，窄屏自动变单列。

单元格显示方式 as：${LIVE_PAGE_CELL_KINDS.join(", ")}（percent/progress 的值写 0–100；currency/number 可配 unit）。
图标 icon 只能从这些里选：${LIVE_PAGE_ICONS.join(", ")}。`,
    `# Layout rules (the renderer draws by these; write by them)
- One page, one question. The conclusion goes first: a callout (ok conclusion / warn risk / danger problem) or a metrics strip (use metrics for 4+ figures, not many metrics in a row).
- Put subtitle (what the page is), updated_at (when the data was taken), meta (source, baseline, scope) and refresh (what Refresh says) in the head, not in the body.
- When the body is one big table / list / split, make it the root stack's last block: it takes the window's remaining height. Other pages scroll as a whole.
- Tables: most important columns first; mark minor ones priority: "low" — they fold first when narrow (into a line under each row), and the table becomes cards only below 3 columns. Always mark them past 8 columns.
- Colour only states: tones only for values that mean good/bad (ok/warn/danger); categories use neutral badges. Tones are ${LIVE_PAGE_TONES.join("/")}; info equals accent.
- Group with section (optional id, hint, collapsed); parallel views with tabs; expandable Q&A with accordion; a row's details with split (a page of its own when narrow).
- Keep nesting shallow (≤ ${LIVE_PAGE_LIMITS.maxDepth}): stack > section > tabs > split > stack > fields is already the limit.
- Keep text short: split long explanations into sections; one text block under 3000 characters.
- Ignore width: every block lays out from its own width, rows wrap evenly, grid columns are a ceiling, narrow screens go single-column.

Cell kinds (as): ${LIVE_PAGE_CELL_KINDS.join(", ")} (percent/progress take 0–100; currency/number take a unit).
Icons: only ${LIVE_PAGE_ICONS.join(", ")}.`,
  );
}

function data(lang: Lang): string {
  return pick(
    lang,
    `# 数据
"data": { "名字": { "rows": [ {…}, … ], "key": "id" } } 或 { "file": "orders.jsonl", "key": "id" }
- 每行是扁平对象，值只能是字符串、数字、布尔或 null；每行要有唯一的 key 字段（默认 id）。
- file 是活页同目录或子目录下的 .json（数组）或 .jsonl（一行一个对象），不能用绝对路径或 ../ 跳出去。
- 表格、列表、看板、日历、树、图表通过 data 字段引用数据集名；列、筛选、排序、徽标通过字段名引用行里的键——写错的字段在 show_page 的 warnings 里会列出来。
- 图表不做计算：先把要画的数按行算好（如每天一行，done/failed 两列），页面只画。
- 日期用 YYYY-MM-DD，时间用 ISO（如 2026-12-07T13:27:00Z），页面按用户本地时间显示。
- 数据会变时让脚本重写数据文件即可，打开着的页面会跟着刷新。`,
    `# Data
"data": { "name": { "rows": [ {…}, … ], "key": "id" } } or { "file": "orders.jsonl", "key": "id" }
- Each row is a flat object of strings, numbers, booleans or null, with a unique key field (default id).
- file is a .json (array) or .jsonl (one object per line) in the page's folder or below; no absolute paths or ../.
- Tables, lists, boards, calendars, trees and charts name a dataset in data; columns, filters, sorts and badges name row keys — show_page's warnings list misspelt fields.
- Charts do no arithmetic: compute what to draw into rows first (one row per day with done/failed columns, say); the page only draws.
- Dates as YYYY-MM-DD, times as ISO (2026-12-07T13:27:00Z); the page shows the user's local time.
- When data changes, have the script rewrite the data file: the open page follows.`,
  );
}

function actions(lang: Lang): string {
  return pick(
    lang,
    `# 按钮与回流
动作只有四种，页面不会直接触发你、也不会写文件：
- { "do": "quote_to_composer", "label": "…", "template": "…{字段}…" }：把文字填进用户的输入框，由用户改了再发给你。这是页面把东西交回给你的唯一办法。
- { "do": "copy", "text": "…" 或 "field": "字段" }：复制到剪贴板。
- { "do": "open_url", "url": "https://…" 或 "field": "字段" }：只允许 http/https。
- { "do": "open_file", "path": "相对路径" 或 "field": "字段" }：在应用里打开活页目录下的文件。
模板里 {字段} 取当前行（或选中的几行，每行一句）的值；表单里用 {form.字段id} 取用户填的值。
放在哪：表格/列表的 actions 作用于选中的行；split 的 detail 里的 actions 作用于当前那一行；form 的 actions 用表单的值；页头 actions 和 refresh 作用于整页。
用户填的表单值、勾选只留在窗口里，按按钮才会进输入框；要长期记住的状态（比如清单的完成情况），请让用户按按钮告诉你，再由你改数据文件。`,
    `# Buttons and quoting back
Only four actions; a page never triggers you or writes files:
- { "do": "quote_to_composer", "label": "…", "template": "…{field}…" }: puts text in the user's composer for them to edit and send to you. The only way a page hands something back.
- { "do": "copy", "text": "…" or "field": "field" }: to the clipboard.
- { "do": "open_url", "url": "https://…" or "field": "field" }: http/https only.
- { "do": "open_file", "path": "relative path" or "field": "field" }: opens a file in the page's folder in the app.
{field} takes the current row's value (or one line per picked row); in a form, {form.<field id>} takes what the user filled in.
Where they act: a table's/list's actions on picked rows; actions in a split's detail on the current row; a form's on its values; head actions and refresh on the page.
Form values and ticks stay in the window until a button puts them in the composer; for state that must last (a checklist's progress), have the user tell you with a button and update the data file yourself.`,
  );
}

function fieldLine(name: string, spec: LivePageFieldSpec, lang: Lang, indent = "  "): string[] {
  const doc = spec.doc[lang === "zh" ? 0 : 1];
  const req = "req" in spec && spec.req ? (lang === "zh" ? "（必填）" : " (required)") : "";
  const kind =
    spec.t === "enum" ? ` ${spec.of.join("|")}` : spec.t === "tone" ? ` ${LIVE_PAGE_TONES.join("|")}` : spec.t === "cell" ? " <as>" : spec.t === "icon" ? " <icon>" : "";
  const lines = [`${indent}- ${name}${kind}${req}: ${doc}`];
  if ((spec.t === "list" || spec.t === "obj") && Object.keys(spec.of).length > 0) {
    for (const [sub, subSpec] of Object.entries(spec.of)) lines.push(...fieldLine(sub, subSpec, lang, `${indent}  `));
  }
  return lines;
}

function nodeSection(type: string, lang: Lang, withExample = true): string {
  const spec = LIVE_PAGE_NODE_SPECS.get(type);
  if (!spec) return "";
  const lines = [`## ${type} — ${spec.doc[lang === "zh" ? 0 : 1]}`];
  for (const [name, f] of Object.entries(spec.fields)) lines.push(...fieldLine(name, f, lang));
  if (withExample) lines.push(`  ${lang === "zh" ? "例" : "e.g."}: ${JSON.stringify(spec.example)}`);
  return lines.join("\n");
}

function nodes(lang: Lang): string {
  const groups: [string, string, string[]][] = [
    ["容器", "Containers", ["stack", "row", "grid", "section", "tabs", "accordion", "split"]],
    ["文字与数字", "Text and figures", ["text", "callout", "metric", "metrics", "kv", "progress", "steps", "divider"]],
    ["图表与媒体", "Charts and media", ["chart", "image", "gallery", "media", "code", "diff"]],
    ["数据视图", "Data views", ["table", "list", "board", "calendar", "tree", "fields"]],
    ["交互", "Interaction", ["form", "actions"]],
  ];
  const covered = new Set(groups.flatMap((g) => g[2]));
  const rest = LIVE_PAGE_NODE_CATALOG.map((s) => s.type).filter((t) => !covered.has(t));
  if (rest.length) groups.push(["其他", "Other", rest]);
  return [
    pick(lang, "# 全部块（字段、含义、最小例子）", "# Every block (fields, meaning, a minimal example)"),
    ...groups.map(([zh, en, types]) => [`# ${pick(lang, zh, en)}`, ...types.map((t) => nodeSection(t, lang))].join("\n\n")),
  ].join("\n\n");
}

/** A reference page cut to a few rows per dataset: the shape, not the bulk. */
function trimmed(page: Record<string, unknown>): Record<string, unknown> {
  const data = page.data as Record<string, { rows?: unknown[] }> | undefined;
  if (!data) return page;
  const out: Record<string, unknown> = {};
  for (const [name, ds] of Object.entries(data)) out[name] = ds.rows ? { ...ds, rows: ds.rows.slice(0, 2) } : ds;
  return { ...page, data: out };
}

function examples(lang: Lang): string {
  return [
    pick(lang, "# 四份参考页（数据只留前两行，照着它们的结构写）", "# Four reference pages (data cut to two rows; follow their structure)"),
    ...LIVE_PAGE_EXAMPLES.map((e) => `## ${e.id} — ${e.purpose}\n${JSON.stringify(trimmed(e.page))}`),
  ].join("\n\n");
}

/** The guide, whole or one topic (a node type also works as a topic: its fields and example). */
export function describeLivePageFormat(opts: { topic?: string; lang: "zh" | "en" }): string {
  const lang = opts.lang;
  const topic = (opts.topic ?? "").trim().toLowerCase();
  switch (topic) {
    case "":
    case "overview":
      return [overview(lang), design(lang)].join("\n\n");
    case "design":
      return design(lang);
    case "data":
      return data(lang);
    case "actions":
      return actions(lang);
    case "nodes":
      return nodes(lang);
    case "examples":
      return examples(lang);
    case "all":
      return [overview(lang), design(lang), data(lang), actions(lang), nodes(lang), examples(lang)].join("\n\n");
  }
  if (LIVE_PAGE_NODE_SPECS.has(topic)) return nodeSection(topic, lang);
  const example = LIVE_PAGE_EXAMPLES.find((e) => e.id === topic);
  if (example) return `## ${example.id} — ${example.purpose}\n${JSON.stringify(trimmed(example.page))}`;
  return pick(
    lang,
    `没有「${opts.topic}」这个主题。可用：${LIVE_PAGE_GUIDE_TOPICS.join(", ")}, all，或块名：${LIVE_PAGE_NODE_CATALOG.map((s) => s.type).join(", ")}。`,
    `No topic "${opts.topic}". Topics: ${LIVE_PAGE_GUIDE_TOPICS.join(", ")}, all, or a block name: ${LIVE_PAGE_NODE_CATALOG.map((s) => s.type).join(", ")}.`,
  );
}
