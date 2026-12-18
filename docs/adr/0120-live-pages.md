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

## 补记二 2026-12-07：有设计感、什么窗口都好用、常用控件都能用 / Addendum 2 2026-12-07: designed, every window size, the common controls

要求：活页要美观、有设计感；各种大小的窗口都能好好显示；常用的 NSH 原生控件都要能用；再想想怎样让人借着会话更快做出自己要的页面。

总的划线不变：**模型只写结构和数据，设计全在渲染器里**。协议只加有语义的封闭枚举，不加页面级的配色、密度或「变体」开关（[ADR 0117](0117-styles-without-a-stylesheet.md)）。协议留在 v1，只往上加；为此窗口先学会宽容地读。分三期做，本补记随每期补全。

### 已定 / Decided

1. **窗口宽容地读，`show_page` 照旧严格。** 校验器新增 `lenient`（应用用）：不认识的 tone、单元格种类、`select`、`sort`、列的 `priority` 退回默认并记一条警告；不认识的动作只丢掉那一个，整行都不认识就丢掉那一行；`grid` 的列数超出 2–4 取最近的；列、页内标签、动作超过上限只画前面的；块数或嵌套超限的地方画成一块「从这里往后画不出来」，页面其余部分照常。守护进程的 `show_page` 仍用严格模式，Agent 每处写错都会听到。这样以后加节点和枚举时，还没更新的窗口（尤其是部署在中继上的手机页）只少画一块，不会整页失败。
2. **模板 `{{字段}}` 与 `{字段}` 同样代入**，两层花括号一起去掉（模型常写成前者；之前会在输入框里留下 `{值}`）。
3. **每块按自己的宽度排**（`m/pages/livepage-layout.ts`，纯函数，渲染器与宽度矩阵测试共用）：宽度从页面往下算——`row` 均分、`split` 按比例、`section` 减内边距——不再用整页宽度和 460/560/720 三个常数。
   - `grid` 的 `columns` 当上限，实际列数是放得下几个最小格（200）；最后一行不满时，格子仍与上一行同宽。
   - `row` 放不下时按行换，而且尽量均匀：6 个指标一行放 5 个时排成 3+3，不是 5+1。全是指标的行和网格，每格最多 320 宽、靠左排。
   - **表格按列收起**：每种单元格有最小宽度，首列 160；放不下就从次要的列收起——先收 `priority: "low"` 的，再从后往前——收起的列以「标题: 值 · …」一行写在每行下面，计数旁写「另 N 列」。剩不到 3 列才转卡片。数字和时长右对齐。
   - **两种排法**：页面主体是一个表格、列表或分栏（根节点本身，或根 `stack` 的最后一块，前面只有指标、文字这类轻块）时是**铺满式**，主体占页头下剩下的高度；否则是**文档式**，整页滚动。20 项以内的表按自然高度全部展开，更多的才在固定高度里虚拟滚动：铺满式用页头下剩下的高度，文档式用窗口高度减 96。只有主体含表格的铺满式页面用满全宽，其余页面内容封顶 1120 居中。
   - 窄于 320 的 `section` 去掉边框和内边距；`split` 只有在详情能有 260 宽时才左右并排。
4. **卡片模式（手机、窄窗格）**：工具栏多一个「排序与筛选」，打开底部面板，按列排序（再按一次反向）、按值筛选；筛选标签放大到能用手指点。分栏的详情是叠在列表上的一页，手机的返回键先回到列表，不会一下退出整页。手机页上点开详情时先写下历史记录项再画详情，Android Chrome 侧滑返回时看到的就是列表，不是详情自己。
5. **`section` 与 `tabs` 可带 `id`**，展开/收起和当前标签按 `id` 记；没有 `id` 就按标题（同名的按第几个）记，不再按位置记，Agent 重写时挪动了块也不会串位。
6. **日期与时间单元格**按日期、时间显示（时间按本地时区），不再原样显示 ISO 文本。
7. **控件的值只在窗口里，经引用回流**（用户 2026-12-07 在三种做法里选定）：输入控件的值存在窗口的活页状态里，按控件 `id` 记，Agent 重写页面后同 `id` 的值保留；要交给 Agent，就按按钮经 `quote_to_composer` 模板（`{form.<id>}`）填进输入框，由用户发出。不写旁路文件，守护进程不存，页面仍不直接触发 Agent（§3 动作原则不变）。核对清单这类要长期记住的勾选，由 Agent 改数据文件。没选的两种做法：应用把值存进库、Agent 用只读工具读；值写进页面旁的 `*.state.json`。
8. **图表的数由 Agent 先算好**放进数据集，页面只画行，不在页面里做计算。
9. **四份参考页**（`@real-bot/protocol/live-page-examples`：盘点、对比矩阵、200 行 × 12 列的巡检台账、核对清单；数据都是编的，每次生成都一样）：渲染器的长相在这几页上定，它们同时是给 Agent 的写法示例和宽度测试的夹具。每份都过严格校验、没有警告。

### 已做（第 0 期：把现有的画对）/ Done (phase 0)

上面第 1–6、9 条。另外修了一个旧问题：页内标签切换后内容不跟着换，原因是 `If` 只在真假变化时重画。验证：

- 宽度矩阵单测：240–2000 每 20 一档，断言显示的列放得下、首列一直在、宽一些的表不会少列，网格不超过声明列数，行里每一行的个数相差不超过 1；
- `.ui`：四份参考页在 360 / 560 / 840 / 1200 / 1920 下的结构，以及 1440×900 下 200 行的台账至少显示 15 行，而且仍是虚拟列表；
- 手机 e2e：卡片的排序面板、详情返回到列表；
- 四页 × 五种宽度 × 明暗的实际截图，在后台主机上拍，不碰用户的屏幕。

### 已做（第 0 期剩下的、第 1 期、第 2 期）/ Done (rest of phase 0, phases 1 and 2)

1. **节点目录**（`packages/protocol/src/live-page-catalog.ts`）：每种块的字段、含义和最小例子都写在一份表里。新块按表通用校验（不认识的字段给警告；宽容读法下不认识的枚举值退回默认）。同一份表生成说明书里的块列表，也是测试用例：每个例子都要过严格校验、没有警告。旧块仍是手写校验，表里只写说明。所有封闭取值（配色、单元格、图标、筛选方式、表单控件、步骤状态、图表种类）放在 `live-page-enums.ts`，没有循环引用。
2. **页头**：`subtitle`、`icon`（约 40 个应用自己的图标）、`status`、`meta`、`updated_at`（页头显示「更新于 x 分钟前」，每分钟更新）、页级 `actions` 和 `refresh`（「刷新」只把这句话填进输入框）。
3. **新块**：
   - 文字与数字：`callout`、`metrics`（自动换行的指标条）、`kv`、`progress`、`steps`（宽屏横排，6 步以上或窄屏竖排）、`divider`；`metric` 加 `unit`、`delta`（好坏方向决定红绿）和 `spark`（迷你走势）。
   - 图表与媒体：`chart`（柱，可堆叠；线；环。数据由 Agent 算好，60 项封顶）、`image`、`gallery`、`media`（本地音视频，桌面按文件路径播放，手机读字节）、`code`、`diff`（逐行比较，借代码高亮画出来）。
   - 数据视图：`board`（看板，窄屏一次一列）、`calendar`（周一开头的月历，窄屏是按天的列表）、`tree`（按父项字段成树，环会被断开）。
   - 交互：`form`、容器 `accordion`（一次只展开一项）。
   - 单元格新增 `check`、`percent`、`progress`、`tags`、`avatar`、`relative_time`、`currency`、`bytes`；列可带 `unit`、`hint`，`section` 可带 `hint`。
4. **控件**：`form` 的 13 种输入（单行、多行、数字、滑杆、开关、勾选、单选、下拉、多选、分段、日期、时间、取色）都用应用现成的组件。值按 `表单 id + 字段 id` 存在窗口里，Agent 重写后类型没变就保留，变了就回到默认值。必填项没填时按钮不可用；按钮把 `{form.字段 id}` 代进模板，填进输入框，由用户发出。筛选条按 `filters[].as` 画成标签、下拉、分段、开关（只留值为真的行）、日期范围或数值范围；范围也只存在窗口里。
5. **设计层**：页头 20 号字、区块标题 14 号、正文 13 号、说明 11–12 号；区块是带一层浅阴影（跟着「扁平」选项走）的卡片；数字类单元格右对齐、等宽；区块标题旁自动写出它那张表的条数；文字块限 760 宽的阅读宽度；没有图片可读时只画一条细占位，不画整块。
6. **分栏**：中间的分隔条可以拖，详情栏 260–560 宽，列表至少留 320；拖到的宽度只存在窗口里。修了一个连带的问题：页面上任何一处状态变化（选中一行、拖一下）都会让页内标签、手风琴和分栏的内容整个重建；现在只有切换本身才重建。
7. **会话里做页面的回路**：
   - `show_page` 的警告多了引用检查（列、筛选、排序、分组、徽标、图表、看板、日历、树、详情里的字段，以及动作模板里的字段在数据里有没有）、配色键对不上的值、`{{x}}` 写法提示，和版式提示（8 列以上没标次要列、指标值太长、一排 5 个以上 metric、文字太长、图表类别太多）。校验失败时附上出错那种块的正确例子。警告最多 30 条。
   - 新的只读工具 `describe_page({ topic? })`：Bot 和项目会话（Claude Code、Codex、Antigravity、Grok）都能用。内容在 `@real-bot/protocol/live-page-guide`，有总览、版式规则、数据、按钮与回流、全部块、四份参考页（数据只留两行）几个主题，也可以直接按块名查。`show_page` 的说明改成先读它。
   - 每块、每行都能「引用到输入框」：桌面右键、手机长按，填进去的是「活页路径的『块名』（JSON Pointer）：」，行还带它的 key。引用后桌面上那段对话的输入框拿到焦点（会话视图新增 `askComposerFocus`）；手机上活页收起，露出输入框。
   - 活页可以切到「看源文件」，用现成的编辑器看、改、保存 JSON。
8. **四份参考页**用上了页头和新块（结论提示、指标条、图表、手风琴、进度和步骤），仍然是说明书的例子和测试夹具。另加两份只给测试用的夹具（所有块放一页、表格嵌在 row/grid/详情里）。

验证：

- 协议单测：目录里每个例子、页头、宽容读法、表单规则、路径边界、说明书各主题、引用检查。
- 布局与纯函数 spec：宽度矩阵，以及分栏拖动的边界、图表几何、看板/日历/树、表单取值、日期与数字范围、逐行比较。
- `.ui`：参考页五种宽度；所有块、13 种表单输入和 5 种筛选控件在 1200 和手机网页上都画得出；开关和数值范围筛选能收窄表格，「清空筛选」连范围一起清；Agent 重写页面后同 id 的表单值保留、换了输入类型的回到默认；表单填好后引用；右键和长按引用；嵌套表格按自己的宽度收列；真实活页标签里「看源文件」能切过去再切回来。
- 手机 e2e：新块在真实手机网页包里能画出来，图片经中继读到；在活页表单里按按钮后，活页收起、输入框里有那句话，返回仍在应用里。
- 真模型试写：只给 `describe_page` 的全文，让 Sonnet 和 Haiku 各写盘点、对比、台账、清单四页，8 页第一次就全部通过严格校验、没有警告，并用上了页头、提示、指标条、图表、表单等新块。
- 四种宽度的实际截图，明暗两套。

### 接下来 / Next

- 手机页部署（要用户说「部署」）之后：把 `maxDepth` 改为 8、`maxNodes` 改为 300。
- 不在计划步骤里、没有做的可选项：每次 `show_page` 留一版的版本记录；窗口把渲染时的问题回报给下一次 `show_page`；「我的页面」与「照这个样式再做一份」。
- 排除的控件及原因不变：Pagination（虚拟列表用不上）；Terminal、Editor、RichEditor（页面会成了写文件的入口）；OtpInput（页面不该收验证码）；窗口、菜单栏、托盘、全局快捷键、通知（属于应用外壳）；WebView（那是 HTML 逃生口）；Shader（纯装饰）；EmojiPicker（输入框本来就能打）。提示、浮层、底部面板、右键菜单、可拖分隔条由渲染器自己用，不交给 Agent。

## 补记三 2026-12-13：默认在当前窗格新开标签页并聚焦 / Addendum 3 2026-12-13: open in a focused new tab by default

- **独立窗口打开方式**：`livepage` 加入 `INTERFACE_OPEN_KINDS` 与 `OPEN_KINDS`，不再借用 `preview` 的 `side-right`，默认值为 `tab`（在当前窗格新开标签页并聚焦），可在「设置 › 行为 › 窗口打开方式」单独调整。
- **自动打开默认聚焦**：桌面收到原生 `*.page.json` 活页的自动打开模式新增 `"tab"`（新标签页，当前窗格新开并聚焦，`keepFocus: false`）并设为默认值；`"background"`（后台标签）、`"side"`（右侧分栏）继续保留 `keepFocus: true`，`"off"` 与 HTML 活页永不自动打开的规则不变。

## 补记四 2026-12-17：手机与无工作台视图的活页列表 / Addendum 4 2026-12-17: live pages list on phones and non-workbench views

补记一曾将「工具 › 活页」与 `POST /v1/live-pages/state` 限定在桌面工作台，导致手机端只能回到原回复点入口芯片才能打开活页。

- **工具 › 活页列表页（`LivePagesPage`）**：手机、窄屏与无工作台的远程平板在「工具」菜单中同样提供「活页」入口，以 `listPage = "livepages"`（地址 `?o=livepages`）打开列表页，展示所有会话的「当前」与「已关闭」活页，支持搜索、单条移除（×）与「清空已关闭」。
- **远程白名单**：`POST /v1/live-pages/state` 加入 `apps/daemon/src/remote/routes.ts`（校验 1–500 个 ULID 与 `LIVE_PAGE_STATES`），使手机端也能结束、重新打开和移除活页；`live_page_html_enabled` 仍严格禁止远程修改。
- **整屏活页归属与页头**：非工作台路径记录 `previewSessionId`，从活页列表打开某会话的活页（含 `.html` 降级页）时正确保留来源会话并在整屏页头下展示 `LivePagePaneHead`（「来自「会话名」」跳转该对话、「结束」移至已关闭）；在活页内「引用到输入框」时关闭整屏页并切到对应会话。从列表打开活页压入 `?o=livepages&a=file`，返回键先回到活页列表、再回到名册。
