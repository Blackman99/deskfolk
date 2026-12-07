# 活页：由 Agent / Bot 在会话中推出的原生动态独立标签 / Live pages: agent-driven native dynamic tabs

Status: accepted 2026-12-06. Builds on [ADR 0074](0074-where-windows-open.md) (where windows open), [ADR 0106](0106-the-interface-is-yours-too.md) (superseding the "not done" note on Bot-authored panels), [ADR 0107](0107-spike-native-desktop-on-nsh.md) (native desktop & phone web on NSH), [ADR 0116](0116-consultants-in-project-sessions.md) (project-session MCP tools), and [ADR 0117](0117-styles-without-a-stylesheet.md) (no model-authored styles or classes).

## 背景 / Context

用户在与 Bot 或项目会话 Agent 协作时，经常需要把整理出的结构化信息（例如「测试环境尚未上生产的功能点盘点」、对比矩阵、巡检台账、多步核对清单等）以可搜索、可筛选、可分组、可钻取详情的动态页面形式单独摆在旁边，而不是淹没在聊天转录的静态 Markdown 里，也不被会话唯一的产物预览标签（`preview`）顶掉。

需求来源千变万化，但桌面与手机共用同一套 NSH TSX 界面（手机页在严格 CSP 下禁止动态执行文本脚本），且 [ADR 0117](0117-styles-without-a-stylesheet.md) 已经验证模型直接写 NSH 类名或样式表不可靠、难以安全隔离。因此需要一套「**外壳与画法解耦、声明式原生为主、隔离 HTML 为逃生口**」的动态独立标签机制。

## 决定 / Decisions

### 1. 领域命名与边界 / Terminology and boundaries

- **术语**：**活页（Live page）**——Agent 或 Bot 在会话中写出的一份结构化页面文件，由应用在工作台里以独立标签页打开（窄屏与手机上为会话内全屏页），不是第二个系统窗口，也不是小程序或插件。
- **代码标识**：标签种类与文件种类均使用 `livepage`（避免与表示手机整屏宿主的 `host: "pane" | "page"` 冲突）。
- **文件约定**：扩展名为 `*.page.json`，顶层必须带版本键 `"deskfolk_page": 1`。`json` 已在可识别路径扩展名内，回复里写路径即可直接点开。
- **工具名**：Bot 协作工具与项目会话 MCP 工具统一命名为 `show_page`。
- **职责边界**：模型只产出「结构 + 数据」，不写类名、内联样式、表达式或脚本；排序、筛选、搜索、分组、选中联动等高频本地交互由应用原生渲染器承接；复杂业务计算留在 Agent 侧，重写文件或数据文件即原地刷新。

### 2. 双轨统一外壳 / Unified shell with native-first dual renderers

- **统一外壳**负责：独立标签生命周期、会话归属（`sessionId`）、非阻塞 `show_page` 工具、回复下方入口行、不抢键盘焦点的打开策略、手机端全屏页降级以及「引用到输入框」回流。
- **默认画法（主轨）**：NSH 原生声明式视图（`*.page.json`），天然继承主题令牌、深浅色、毛玻璃与桌面/手机双端一致性，无 WebView 隔离负担。
- **逃生口（副轨，分期实施）**：当需求确实需要页面内自算（计算器、滑杆模拟）、自定义画布动画，或 HTML 本身就是交付物时，允许经同一外壳以隔离 WebView 打开 `.html` 独立标签。该开关默认需用户开启、**从不自动弹出**，且工具说明明确要求优先使用原生活页。
- **暂不做沙箱内运行动态 NSH 代码**：NSH Rust 嵌入层虽支持独立引擎与资源限制，但手机端无解、打包未含运行时构建链、且模型不熟 NSH 语法，留作远期替换 HTML 逃生口的备选，不在本 ADR 实施。

### 3. 活页文件协议 v1（`packages/protocol/src/live-pages.ts`）

结构与数据分离，大数据由 Agent 运行脚本落盘到旁路文件，避免模型逐行输出耗费 token：

```ts
type LivePageFile = {
  deskfolk_page: 1;                  // 未知版本：整页提示「这个版本画不了」
  title: string;
  note?: string;                     // 纯文本：来源口径、对比基准、生成时间
  data?: Record<string, Dataset>;
  layout: Node;
};

type Dataset =
  | { rows: Row[]; key?: string }    // 内联数据
  | { file: string; key?: string };  // 同目录或子目录下的 .json（数组）或 .jsonl
type Row = Record<string, string | number | boolean | null>;
// key：每行稳定 id 的字段名，默认 "id"；缺失或重复视为校验错误

type Node = Container | Leaf;
type Container =
  | { type: "stack"; children: Node[] }
  | { type: "row"; children: Node[] }                       // 窄屏自动转纵向
  | { type: "grid"; columns: 2 | 3 | 4; children: Node[] }  // 窄屏自动减列
  | { type: "section"; title: string; collapsed?: boolean; children: Node[] }
  | { type: "tabs"; tabs: { title: string; child: Node }[] }
  | { type: "split"; list: Table | List; detail: Node };    // 主从分栏：detail 绑定当前选中行

type Leaf =
  | { type: "text"; markdown: string }
  | { type: "metric"; label: string; value: string | number; tone?: Tone; hint?: string }
  | Table
  | List
  | { type: "fields"; items: { label: string; field: string; as?: Cell }[] } // 详情区键值列表
  | { type: "actions"; actions: Action[] };

type Linked = {
  id: string;
  data: string;
  search?: string[];
  filters?: { field: string; label: string; multi?: boolean }[];
  sort?: { field: string; dir: "asc" | "desc" };
  group_by?: string;
  select?: "none" | "one" | "many";
  actions?: Action[];                // 作用于已选中的行
};

type Table = Linked & {
  type: "table";
  columns: { field: string; title: string; as?: Cell; tones?: Record<string, Tone>; sortable?: boolean }[];
};

type List = Linked & {
  type: "list";
  title: string;
  subtitle?: string;
  badges?: { field: string; tones?: Record<string, Tone> }[];
};

type Cell = "text" | "number" | "date" | "datetime" | "duration" | "badge" | "path" | "url" | "code";
type Tone = "neutral" | "info" | "ok" | "warn" | "danger" | "accent";
type Action =
  | { do: "open_file"; path?: string; field?: string; label?: string }
  | { do: "open_url"; url?: string; field?: string; label?: string }   // 仅允许 http/https
  | { do: "copy"; text?: string; field?: string; label?: string }
  | { do: "quote_to_composer"; template: string; label?: string };     // {字段名} 替换后填入输入框，由用户发出
```

- **上限与安全**：原生活页文件 ≤ 256 KiB、隔离 HTML 活页文件 ≤ 1 MiB、单个数据文件 ≤ 4 MiB、数据集 ≤ 8、单表行数 ≤ 5000、列数 ≤ 16、节点数 ≤ 200、嵌套深度 ≤ 6。
- **路径边界**：`data.*.file` 与 `open_file` 仅接受相对活页所在目录的相对路径，禁止绝对路径和跳出工作区/项目根目录。
- **双端校验与容错**：`packages/protocol/src/live-pages.ts` 导出统一校验器，返回 `{ ok, problems: [{ at, code, message }], warnings, stats }`（`at` 为 JSON Pointer）。工具调用时与前端加载时各跑一次；前端每个节点包 `ErrorBoundary`，未知节点类型只降级该块，不整页崩溃。
- **动作原则**：禁止活页内按钮直接触发 Agent 动作或写文件；所有回流一律通过 `quote_to_composer` 填进当前会话输入框，用户可见、可改、确认后才成为用户的原话（`User quote`）。

### 4. 持久化、事件同步与工具面 / Persistence, sync, and tools

- **表与幂等**：守护进程新增 `live_pages (id, session_id, path, title, turn_id, run_id, shown_at, updated_at)`，建立 `UNIQUE(session_id, path)` 索引——同一会话对同一路径再次调用 `show_page` 原地更新记录，不堆叠重复条目；清空或删除会话时一并清除对应记录。
- **同步与兼容**：接入现有变更日志与 `ClientEvent`（`live_page.upsert` / `live_page.removed`），并随会话快照 `GET /v1/sessions/:id/snapshot` 的可选字段 `live_pages` 一并下发（远程白名单已放行该路由，无需单独列表路由）；前端读 `detail.live_pages ?? []` 兼容旧守护进程。
- **工具行为（`show_page({ path, title? })`）**：
  - 校验路径、文件与外部数据文件及 Schema；校验失败返回结构化问题清单且不写库；通过则 upsert 记录并**立刻返回**（不阻塞轮次，兼容 Antigravity 3 分钟 MCP 调用上限）。
  - **权限模式**：四种权限模式下均直接允许（写文件步骤本身已受权限模式管辖）。
  - **叫停（Hold）**：`show_page` 不列入 `NO_EFFECT_TOOLS`，因此在 Bot 侧经 `beforeEffect` 受叫停拦截（返回 `held`），同时允许在桌面段调用且不在 `noteWrittenPaths` 中误记为写入文件。
  - **项目会话**：挂载在 `project-consult.ts` 的同一 MCP 桥上（`readOnly: true`，参谋与子代理不挂载），同步更新 `instructions` 供 Grok 发现。
  - **Bot 与交付边界**：在跑事的引擎下，如果用户要的就是这份活页，Bot 写入任务目录照常走交付；若仅作过程辅助视图，写入 `scratch/` 并经 `show_page` 挂出，避免被隐式交付误收。
  - **HTML 逃生口开关**：`settings.live_page_html_enabled` 存在守护进程 `settings` 表（默认关闭），**不进入界面方案**（Bot 不能通过 `edit_interface` 打开），**不加入远程白名单**（手机不能打开），仅能在 Mac 本机「设置 › 行为」修改；调用 `show_page` 传入 `.html`（不含 `.htm`）时当场检查该开关与 1 MiB 体积上限，不解析页面 `<title>`。

### 5. 工作台、渲染与 HTML 逃生口 / Workbench, renderer, and HTML escape hatch

- **独立标签**：`PaneContent` 新增 `{ kind: "livepage"; sessionId: string; path: string }`，**不加入 `ONE_PER_SESSION`**——同一会话可同时并排打开多份活页，相同 `(sessionId, path)` 聚焦已有标签；打开位置借用 `preview` 偏好（不新加 `INTERFACE_OPEN_KINDS` 键）；标签标题走临时标题仓（加载前显示文件名，读完换 `title`；HTML 活页始终显示文件名）。
- **不抢焦点**：用户手动点击入口按常规打开方式切焦；Agent 触发的自动打开仅限桌面宽窗且仅限原生活页（`*.page.json`），在「设置 › 行为」可选「后台标签（默认）/ 右侧分栏 / 不自动打开」（存在本机存储，不入界面方案，Bot 不可修改），通过 `openContent(..., { keepFocus: true })` 保证不打断用户输入；窄屏、手机与 HTML 活页永不自动打开或切屏。
- **文件热更新**：复用 `artifact-loader` 轮询与 `getWorkspaceFileBlob` / `fileStat`（兼容工作区、项目目录绝对路径与手机远程加密通道）。
- **表格组件选型**：全量采用原生虚拟 `<List>` + `<View>` 实现宽屏表格与窄屏卡片响应式视图（实测跨端一致、无外部表格依赖）。
- **HTML 逃生口（`LivePageHtmlView.tsx` + `livepage-html.ts`）**：独立于普通 HTML 产物预览（`HtmlAnnotator`），绕开批注与源码编辑器回退；渲染时再次检查 `settings.live_page_html_enabled` 与 1 MiB 上限；仅在本地 macOS 桌面挂载 `<WebView incognito allowNavigation={[]} />`，并在文档字节 0 处（剥离前导 BOM 后）直接前置固定 `<!doctype html>` + 严格禁网 CSP（`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'`，不走 `<head>` 扫描以防前导文字绕过，不注入 nonce，不接 `onMessage` / `baseUrl` / `onDownload` / `injectedJavaScript*`）；标签头由应用自绘文件名与来源，不采信 `<title>`；手机、远程网页与非 macOS 平台不挂载 WebView，直接展示降级说明页。已在 macOS 真实 `WKWebView` 下实测 14 条联网通道（含前导 BOM + 文字绕过变体）：隔离容器 0 命中，未隔离对照组 14 命中。

### 6. 分期实施与验证计划 / Staged delivery and verification

所有代码与临时 story 在独立 `git worktree` 内开发与验证，不触碰运行中的 17890 开发/稳定实例：

1. **前置小验证（Spike）**：临时 story 实测 `DataTable` vs `List` 性能与手机端表现、200 节点筛选重画手感、`ErrorBoundary` 单块隔离。
2. **阶段 1（协议包，不碰 daemon）**：新增 `packages/protocol/src/live-pages.ts`（类型、校验器、上限、`.jsonl` 解析）及完整单测。
3. **阶段 2（前端核心，不碰 daemon）**：识别 `livepage` 文件种类、新增 `livepage` 标签种类与标题仓、实现 `m/pages/` 与 `ui/pages/` 渲染器及预览/独立标签路由。*此阶段完成即可直接打开任意 `*.page.json` 试用验证目录表达力。*
4. **阶段 3（Daemon）**：新增 `live_pages` 迁移与事件同步、列表路由与远程白名单、先接项目会话再接 Bot 的 `show_page` 工具与说明；合并前确认无活轮并避开整点。
5. **阶段 4（前端接入）**：接入记录仓、项目会话/Bot 回复下入口行、右键菜单、`INTERFACE_OPEN_KINDS` 独立打开方式与不抢焦点的自动打开开关。
6. **阶段 5（HTML 逃生口，独立提交）**：实测并加固现有 HTML 预览隔离策略，再在开关启用时允许 `show_page` 接收 `.html` 独立标签。
7. **阶段 6（收尾）**：补齐 `phone-web-e2e.ts`、全量 `pnpm test` / `nsh check`，并同步更新 `CONTEXT.md`、`CONTEXT.en.md`、`docs/behavior.md`、`docs/behavior.en.md`、ADR 0106 补记与 `CHANGELOG`。

## 补记一 2026-12-07：像终端一样接回、结束、再打开 / Addendum 1 2026-12-07: reattach, end, reopen and remove, like terminals

要求：Agent 推出的活页要能在「工具」里像终端一样打开、在每个窗格的 + 里接回，也能像终端一样「结束」；结束了的可以再打开；可以彻底从列表里移除，但原对话里的入口（回复下的活页入口）仍能把它再打开。

1. **四种处境、三个状态**：在不在标签里是窗口的事，不是状态。`live_pages` 新增 `state`（`open` / `closed` / `removed`，默认 `open`，由 store 校验、不加 CHECK）和 `state_at`（上次改状态的时间）：
   - **在标签里**：`open`，有标签显示它；
   - **可接回**：`open`，没有标签显示它——标签关了、没自动打开，或是在别的会话里推出的；
   - **已关闭**：`closed`，按了标签头的「结束」；不再列在「可接回」，列在「已关闭」里，可以再打开；
   - **已移除**：`removed`，哪个列表都没有；回复下的入口照样打开它。
   从任何地方打开一份活页（入口、接回、已关闭、+ 菜单）都把它记回 `open`；Agent 对同一路径再调 `show_page` 也记回 `open`，入口挪到最新的回复下。改状态只动 `state` / `state_at`：`shown_at` 决定入口的位置和列表顺序，`updated_at` 是 Agent 上次推出它的时间，都不动。
2. **全部会话的列表随运行时快照下发**：`GET /v1/snapshot` 新增可选字段 `livePageList`（`open` 与 `closed`，所有会话，按 `shown_at` 从新到旧，至多 500 条），之后由 `live_page.upsert` 保持最新；一条变成 `removed` 时窗口把它从列表拿掉（库里那行还在，留给入口，所以不发 `live_page.removed`）。旧运行时没有这个字段：窗口退回只列已打开会话里的活页、一律按 `open`，不显示「结束」和 ×。
3. **写状态只有一条路由**：`POST /v1/live-pages/state { ids, state }`（1–500 个 id，不认识的跳过，一个都不认识回 404），「清空已关闭」一次发完。不进远程白名单：手机没有这些列表，入口照常整屏打开。
4. **界面**：
   - **工具 › 活页**：和「终端」并列的二级菜单。「可接回」与「已关闭」各列最新 8 个，多出来的提示去窗格的 + 里搜。每行一个 ×（或按 Delete）移除，菜单不关，好接着移除下一个；「清空已关闭」一次移除所有已关闭的。
   - **窗格的 +（空窗格同样）**：终端的「可接回」之后一段「活页」，先列可接回的，再列已关闭的，跟着搜索框过滤（标题、会话名、路径），每行一个 ×。
   - **活页标签头**：像终端标签头。左边「来自「会话名」」，点了打开那段对话；右边「结束」。结束不需要按第二次确认：什么都不会丢。只有 Agent 推出过的页（有记录）才有这个头，单独打开的页面文件没有；HTML 活页的应用自绘头部这时不再重复会话名。
   - **标签和记录按路径对应**，和打开时去重一致：同一路径就是同一个文件。从 Bot↔Bot 弹窗打开的标签带的是下面那段会话，对不上时退到同路径的全部记录。
5. **自动打开只认「推出」**：结束、移除、再打开都会发 `live_page.upsert`。窗口只在记录是新的、或 `shown_at` 变了，并且状态是 `open` 时才自动打开，写状态不会把页面弹出来。

若以后要把「结束」并成「移除」（只留两种处境），让「结束」写 `removed`、去掉「已关闭」一段即可，库和路由不用改。
