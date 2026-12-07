import type { ToolDef } from "../tool-schema";

export const DESCRIBE_PAGE: ToolDef = {
  name: "describe_page",
  description: {
    zh: "读怎么写活页（*.page.json）：格式、设计规则、每种块的字段和示例、数据与动作。写或改活页前先读，再调用 show_page。topic 可选：overview、nodes、examples、design、data、actions，或某种块的名字（如 chart、table）；不写则给全文。只读，不改任何东西。",
    en: "Read how to write a live page (*.page.json): the format, the design rules, every block type with its fields and an example, data and actions. Read it before writing or changing a page, then call show_page. topic is optional: overview, nodes, examples, design, data, actions, or a block type name (such as chart or table); leave it out for the whole guide. Read-only.",
  },
  properties: {
    topic: {
      type: "string",
      description: {
        zh: "可选：overview、nodes、examples、design、data、actions，或块的名字（如 chart）。",
        en: "Optional: overview, nodes, examples, design, data, actions, or a block type name (such as chart).",
      },
    },
  },
};

export const SHOW_PAGE: ToolDef = {
  name: "show_page",
  description: {
    zh: "把你写好的活页文件作为独立标签展示给用户。先用 describe_page 读格式、设计规则和示例。优先使用原生声明式活页（*.page.json，桌面与手机均可原生渲染：顶层 deskfolk_page: 1、title、可选 note，页头字段 subtitle、icon、status、meta、updated_at、refresh、actions，data 内联 rows 或同目录 .json/.jsonl 文件引用，以及 layout：容器 stack/row/grid/section/tabs/accordion/split，块 text/callout/metric/metrics/kv/progress/steps/divider/chart/image/gallery/media/code/diff/table/list/board/calendar/tree/fields/form/actions）。仅当页面确需自定义交互计算或画布且用户已在「设置 › 行为」开启 HTML 活页时，才可传入单文件自包含的离线 *.html（≤ 1 MiB、禁止联网与外链 CDN、从不自动弹出、仅在 macOS 桌面渲染）。同一路径再次调用会原地更新。若只是过程辅助视图请写进 scratch/，若用户要的就是这份活页则写进当前工作目录。只做校验与登记并立刻返回，不会阻塞等待用户操作；结果里的 warnings（字段对不上、设计提示）值得改掉。",
    en: "Present a validated live page as an independent workbench tab. Read describe_page first for the format, design rules and examples. Always prefer a native declarative *.page.json live page first (renders natively on desktop and phone: top-level deskfolk_page: 1, title, optional note, head fields subtitle, icon, status, meta, updated_at, refresh and actions, inline rows or sibling .json/.jsonl file datasets, and a layout of containers stack/row/grid/section/tabs/accordion/split holding blocks text/callout/metric/metrics/kv/progress/steps/divider/chart/image/gallery/media/code/diff/table/list/board/calendar/tree/fields/form/actions). Only when custom client-side calculation or canvas is strictly required and the user has enabled HTML live pages in Settings › Behavior may you pass a single self-contained offline *.html file (<= 1 MiB, no external network/CDN calls, never auto-opens, macOS desktop only). Calling it again for the same path updates the entry in place. Put ad-hoc visual aids under scratch/ and requested deliverables in the current working directory. Validates and returns immediately; the result's warnings (unknown fields, design hints) are worth fixing.",
  },
  properties: {
    path: {
      type: "string",
      description: {
        zh: "活页文件路径（优先 *.page.json；开启 HTML 活页后也可为单文件离线 *.html），相对于工作区根或当前工作目录。",
        en: "Path to the *.page.json file (preferred) or offline single-file *.html when enabled, relative to the workspace root or current work dir.",
      },
    },
    title: {
      type: "string",
      description: {
        zh: "可选的标签显示标题；省略则使用活页文件里的 title。",
        en: "Optional tab title override; defaults to the title inside the live page file.",
      },
    },
  },
  required: ["path"],
};
