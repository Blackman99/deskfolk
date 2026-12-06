import type { ToolDef } from "../tool-schema";

export const SHOW_PAGE: ToolDef = {
  name: "show_page",
  description: {
    zh: "把你写好的活页文件作为独立标签展示给用户。优先使用原生声明式活页（*.page.json，桌面与手机均可原生渲染：顶层 deskfolk_page: 1、title、可选 note、data 内联 rows 或同目录 .json/.jsonl 文件引用，以及 layout 容器 stack/row/grid/section/tabs/split 与叶子 text/metric/table/list/fields/actions）。仅当页面确需自定义交互计算或画布且用户已在「设置 › 行为」开启 HTML 活页时，才可传入单文件自包含的离线 *.html（≤ 1 MiB、禁止联网与外链 CDN、从不自动弹出、仅在 macOS 桌面渲染）。同一路径再次调用会原地更新。若只是过程辅助视图请写进 scratch/，若用户要的就是这份活页则写进当前工作目录。只做校验与登记并立刻返回，不会阻塞等待用户操作。",
    en: "Present a validated live page as an independent workbench tab. Always prefer a native declarative *.page.json live page first (renders natively on desktop and phone: top-level deskfolk_page: 1, title, optional note, inline rows or sibling .json/.jsonl file datasets, layout using stack/row/grid/section/tabs/split + text/metric/table/list/fields/actions). Only when custom client-side calculation or canvas is strictly required and the user has enabled HTML live pages in Settings › Behavior may you pass a single self-contained offline *.html file (<= 1 MiB, no external network/CDN calls, never auto-opens, macOS desktop only). Calling it again for the same path updates the entry in place. Put ad-hoc visual aids under scratch/ and requested deliverables in the current working directory. Validates and returns immediately.",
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
