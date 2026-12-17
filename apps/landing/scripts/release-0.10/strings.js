// Every word in the 0.10.0 release film and its covers, in both languages. Where the film draws an app surface the
// words are the native app's own (apps/desktop-nsh/app/src, its copy in app/src/m/copy):
// - Model Endpoint & Plan Mode from copy/project.ts (agentNames, planMode, planHead, planApprove, planKeep, effortLabel)
// - OpenCode & ZCode from copy/project.ts & copy/routes.ts
// - Sidebar from copy/sidebar.ts
// Every platform word lives in `platforms` (one entry per language).
export const STR = {
  zh: {
    word: 'Deskfolk', from: '0.9.1', version: '0.10.0', count: '12 项更新',
    platforms: {
      chips: [
        { icon: 'check', text: 'macOS', tail: '已签名、已公证' },
        { icon: 'check', text: 'Windows' },
        { icon: 'check', text: 'Linux', tail: '预览版' }
      ],
      fine: '需要 macOS 14 或更新 · macOS 已签名、已公证 · Windows 与 Linux 安装包未签名',
      cover: 'macOS · Windows · Linux（预览） · macOS 已签名、已公证 · MIT 开源',
      coverHead: '内置模型端点与计划模式、性能大提速与 NSH 0.10',
      coverChips: ['模型端点直跑项目会话与计划模式', 'OpenCode & ZCode 接入 (ACP)']
    },
    h: {
      ep: '任意 API 端点直跑项目会话，支持计划模式',
      acp: '接入 OpenCode 与 ZCode，补全兼容再升级',
      phone: '手机级联选模型，全局 FTS5 分页秒搜',
      perf: '启动提速 3.5 倍，升级 NSH 0.10.0 引擎',
      more: '还有这些'
    },
    sub: {
      ep: '无需安装外部 CLI：内置编程工具集、只读调研出计划、批准后再动手，花费按跳受日上限约束',
      acp: '共享 ACP 运行器接入 OpenCode / ZCode；支持 reasoning_content 回传、DeepSeek 缓存与 Gemini 签名',
      phone: '端点 → 模型 → 思考等级一步选好；FTS5 trigram 全文索引按 200 条分页，滚到底续载更早记录',
      perf: '650 MB 库重开 96 ms → 27 ms、快照剔除技能正文、120 ms 流式合并，全端升级至 NSH 0.10.0'
    },
    bots: [
      { name: '架构', prev: '数据库重开压到 27 ms', time: '11:02', unread: 2 },
      { name: '文案', prev: '0.10.0 更新日志已就绪', time: '10:48' },
      { name: '审查', prev: '计划审批单已通过', time: '10:31' }
    ],
    search: '搜索', botsTab: 'Bot', section: '项目', workspace: '工作区', tools: '工具', settings: '设置',
    liveStrip: '进行中', liveCount: '2',
    // 4–10: Built-in Model Endpoint runner & Plan Mode (copy/project.ts)
    ep: {
      tabTitle: '模型端点 · 检索优化',
      chatTab: '架构',
      agentLabel: '模型端点',
      tunePath: 'DeepSeek › deepseek-reasoner › 高思考',
      planPill: '计划模式 · Shift+Tab',
      readBadge: '只读调研',
      tools: [
        { name: 'read_file', arg: 'apps/daemon/src/store/search.ts', stat: '已读 240 行' },
        { name: 'grep', arg: 'fts5_messages · packages/protocol', stat: '命中 14 处' }
      ],
      planHead: '计划等你批准',
      planBadgeWait: '只看不改',
      planBadgeGo: '已批准 · 执行中',
      planSteps: [
        '1. 为消息表建立外部内容 FTS5 trigram 虚拟表与增量触发器',
        '2. 全局搜索改为 200 条分页返回，1–2 字查询设 10,000 行上限与游标',
        '3. 补齐非 ASCII 大小写折叠与漂移自愈单元测试'
      ],
      approveBtn: '批准，开始做',
      keepBtn: '接着改',
      editRun: 'edit_file · apps/daemon/src/store/search.ts (+68 / -12)',
      spendPill: '花费 $0.014 · prompt_cache 命中 82% · 遵循每日上限',
      projTitle: '检索与缓存优化',
      projGit: 'main · 0 ↑18'
    },
    // 10–14: OpenCode, ZCode & Completions
    acp: {
      tabTitle: '新建项目会话',
      headTitle: '选择项目会话运行器',
      headSub: '本地 CLI 与纯 API 模型端点自由混搭，同一个工作台管理',
      runners: [
        { cls: 'a-ep', letter: 'E', name: '模型端点', tag: '内置 · 免 CLI', desc: 'DeepSeek · 千问 · OpenAI · Anthropic · Ollama / LM Studio', active: false },
        { cls: 'a-oc', letter: 'O', name: 'OpenCode', tag: '新增 · ACP', desc: '读取项目 AGENTS.md、OpenCode 设置与 skill', active: true },
        { cls: 'a-zc', letter: 'Z', name: 'ZCode', tag: '新增 · ACP', desc: '经本机 ACP 桥在项目目录工作，沿用本机配置', active: false }
      ],
      compTitle: 'OpenAI / DeepSeek / Gemini 补全层统一增强',
      compItems: [
        { k: 'reasoning_content', v: '工具多跳间按端点 + 模型自动回传' },
        { k: 'DeepSeek 缓存与思考', v: '读取 prompt_cache_hit_tokens · 关闭思考传 disabled' },
        { k: 'Gemini 兼容', v: '保留 thought_signature · 兼容省略 index/id 与 4xx 详情' },
        { k: 'reasoning_effort', v: '遇 400 自动降级并记忆端点形态' }
      ]
    },
    // 14–19: Phone Endpoint picker & FTS5 paginated search
    phone: {
      clock: '11:08',
      sessTitle: '检索与缓存优化',
      sessSub: '模型端点 · DeepSeek',
      tuneBtn: 'DeepSeek › reasoner › 高',
      planRow: '计划模式：批准前只看不改',
      botMsg: '已按 AGENTS.md 完成只读调研，点下方可随时切换端点、模型与思考等级。',
      sheetTitle: '端点 · 模型 · 思考等级',
      doneBtn: '完成',
      epHead: '模型端点',
      epOpts: ['DeepSeek API', '本地 Ollama'],
      modelHead: '模型与思考等级',
      modelOpts: ['deepseek-reasoner · 高思考', 'deepseek-chat · 关闭思考'],
      searchTitle: '全局搜索',
      searchQuery: 'trigram',
      searchMeta: 'FTS5 trigram · 本页 200 条（最新优先）',
      hits: [
        { who: '架构', time: '11:02', text: '外部内容 FTS5 trigram 索引让 650 MB 库搜索毫秒返回' },
        { who: '检索优化', time: '10:49', text: '1–2 字短查询限 10,000 行/页，返回续载游标不扫全库' },
        { who: '审查', time: '10:15', text: '非 ASCII 大小写不敏感匹配与漂移自愈已过单测' }
      ],
      loadMore: '继续加载更早结果（200 条/页）',
      nav: ['Bot', '项目', '文件', '设置']
    },
    // 19–24: Faster daemon, leaner snapshots & NSH 0.10.0
    perf: {
      tabMem: '性能与内存',
      tabNsh: 'NSH 0.10.0 与体验',
      memTitle: '0.10.0 真实数据实测（5.3 万消息 · 650 MB 库）',
      memSub: 'SQLite 索引 · 增量事件 · 快照瘦身',
      bars: [
        { name: 'daemon 重开数据库', before: '96 ms', after: '27 ms', save: '-72%', beforeW: 94, afterW: 26 },
        { name: '桌面消息事件索引（3 万条）', before: '188 µs', after: '57 µs', save: '-70%', beforeW: 88, afterW: 27 },
        { name: '每次快照下发技能数据', before: '211 KB', after: '仅摘要', save: '按需读正文', beforeW: 78, afterW: 12 }
      ],
      pills: ['120 ms 流式合并写库', 'SQLite 页缓存 16 MiB', 'mimalloc + 缓存封顶', '零依赖 Claude 探测'],
      nshTitle: '升级至 NSH 0.10.0 正式版（自 0.8.0）',
      nshBadge: 'NSH 0.10.0',
      nshPoints: [
        '提示气泡不再吃掉第一下 Esc，直接交还输入框、菜单或对话框',
        '分栏缩放列表行重叠已由 NSH 上游修复，移除自带补丁副本'
      ],
      lpTitle: '活页默认当前窗格新开聚焦标签页',
      lpBadge: '体验优化',
      lpMeta: '「设置 › 行为」新增独立活页打开方式；点击活页内图片直接灯箱查看大图',
      fastTitle: '新项目会话即开即用 & Markdown 直开路径',
      fastBadge: '即时响应',
      fastMeta: '新建会话立即打开并展示加载状态；file:// 链接与带行号路径可直接点开产物'
    },
    more: [
      'OpenCode 与 ZCode 项目会话（共享 ACP）',
      '活页默认当前窗格新开标签与图片灯箱',
      'Markdown 支持 file:// 与带行号路径直开',
      '新项目会话即开即用与加载指示',
      'Grok 换号 0% 用量与过期窗口修复',
      'Windows 全屏图片高清重解码'
    ],
    cover: { chips: ['启动提速 3.5 倍与 FTS5 分页搜索', '全端升级 NSH 0.10.0 正式版'] },
    tagline: '交出去，离开，回来看结果。',
    cta: '下载 0.10.0', url: 'blackman99.github.io/deskfolk',
    fineRest: 'MIT 开源 · 用你自己的模型端点和 agent',
    finer: '界面按真实功能重绘'
  },
  en: {
    word: 'Deskfolk', from: '0.9.1', version: '0.10.0', count: '12 updates',
    platforms: {
      chips: [
        { icon: 'check', text: 'macOS', tail: 'signed and notarized' },
        { icon: 'check', text: 'Windows' },
        { icon: 'check', text: 'Linux', tail: 'preview' }
      ],
      fine: 'macOS 14 or later, signed and notarized · Windows and Linux packages unsigned',
      cover: 'macOS · Windows · Linux (preview) · signed and notarized on macOS · MIT',
      coverHead: 'Built-in Model Endpoint & Plan Mode, 3.5× faster start & NSH 0.10',
      coverChips: ['Model Endpoint runner & Plan mode', 'OpenCode & ZCode via ACP']
    },
    h: {
      ep: 'Run project sessions on any API endpoint with Plan mode',
      acp: 'OpenCode & ZCode via ACP, sharper completions',
      phone: 'Cascading endpoint picker & paginated FTS5 search',
      perf: '3.5× faster startup, leaner snapshots & NSH 0.10.0',
      more: 'And more'
    },
    sub: {
      ep: 'No external CLI needed: project coding tools, read-only planning before edits, spend capped per hop',
      acp: 'OpenCode and ZCode join the shared ACP runner; reasoning_content carry, DeepSeek cache & Gemini signatures',
      phone: 'Pick Endpoint → Model → Thinking level on phone; FTS5 trigram search loads 200 matches per page',
      perf: '650 MB DB reopens 96 ms → 27 ms, summary-only skills, 120 ms stream coalescing & NSH 0.10.0'
    },
    bots: [
      { name: 'Arch', prev: 'DB reopen down to 27 ms', time: '11:02', unread: 2 },
      { name: 'Copy', prev: '0.10.0 release notes ready', time: '10:48' },
      { name: 'Review', prev: 'Plan approved & running', time: '10:31' }
    ],
    search: 'Search', botsTab: 'Bots', section: 'Projects', workspace: 'Workspace', tools: 'Tools', settings: 'Settings',
    liveStrip: 'In progress', liveCount: '2',
    ep: {
      tabTitle: 'Model Endpoint · Search',
      chatTab: 'Arch',
      agentLabel: 'Model Endpoint',
      tunePath: 'DeepSeek › deepseek-reasoner › High',
      planPill: 'Plan mode · Shift+Tab',
      readBadge: 'Read-only research',
      tools: [
        { name: 'read_file', arg: 'apps/daemon/src/store/search.ts', stat: '240 lines read' },
        { name: 'grep', arg: 'fts5_messages · packages/protocol', stat: '14 matches' }
      ],
      planHead: 'A plan for you to approve',
      planBadgeWait: 'Read-only until approved',
      planBadgeGo: 'Approved · Running',
      planSteps: [
        '1. Add external-content FTS5 trigram index and sync triggers for messages',
        '2. Paginate global search (200/page) and cap 1–2 char scans with cursor',
        '3. Cover Unicode case-folding and FTS5 drift self-healing in tests'
      ],
      approveBtn: 'Approve and start',
      keepBtn: 'Keep planning',
      editRun: 'edit_file · apps/daemon/src/store/search.ts (+68 / -12)',
      spendPill: 'Spend $0.014 · 82% prompt cache hit · daily cap enforced',
      projTitle: 'Search & cache tuning',
      projGit: 'main · 0 ↑18'
    },
    acp: {
      tabTitle: 'New project session',
      headTitle: 'Choose a project session runner',
      headSub: 'Mix local agent CLIs and API-only model endpoints in one workspace',
      runners: [
        { cls: 'a-ep', letter: 'E', name: 'Model Endpoint', tag: 'Built-in · No CLI', desc: 'DeepSeek · Qwen · OpenAI · Anthropic · Ollama / LM Studio', active: false },
        { cls: 'a-oc', letter: 'O', name: 'OpenCode', tag: 'New · ACP', desc: 'Reads project AGENTS.md, OpenCode config & skills', active: true },
        { cls: 'a-zc', letter: 'Z', name: 'ZCode', tag: 'New · ACP', desc: 'Runs in your project folder via the local ACP bridge', active: false }
      ],
      compTitle: 'OpenAI / DeepSeek / Gemini completion upgrades',
      compItems: [
        { k: 'reasoning_content', v: 'Carried across tool-call hops per endpoint + model' },
        { k: 'DeepSeek cache & thinking', v: 'Tracks prompt_cache_hit_tokens · sends thinking disabled' },
        { k: 'Gemini compatibility', v: 'Preserves thought_signature · handles omitted ids & 4xx details' },
        { k: 'reasoning_effort', v: 'Auto-downgrades on HTTP 400 and remembers shape' }
      ]
    },
    phone: {
      clock: '11:08',
      sessTitle: 'Search & cache tuning',
      sessSub: 'Model Endpoint · DeepSeek',
      tuneBtn: 'DeepSeek › reasoner › High',
      planRow: 'Plan mode: read-only until approved',
      botMsg: 'Read AGENTS.md and mapped the store. Switch endpoint, model, or thinking level any time below.',
      sheetTitle: 'Endpoint · Model · Thinking',
      doneBtn: 'Done',
      epHead: 'Model endpoint',
      epOpts: ['DeepSeek API', 'Local Ollama'],
      modelHead: 'Model & thinking level',
      modelOpts: ['deepseek-reasoner · High', 'deepseek-chat · Thinking off'],
      searchTitle: 'Global search',
      searchQuery: 'trigram',
      searchMeta: 'FTS5 trigram · 200 matches per page (newest first)',
      hits: [
        { who: 'Arch', time: '11:02', text: 'External-content FTS5 trigram index searches 650 MB DB instantly' },
        { who: 'Search', time: '10:49', text: '1–2 char queries cap at 10,000 rows/page with continuation cursor' },
        { who: 'Review', time: '10:15', text: 'Unicode case-folding & FTS5 auto-heal verified across tests' }
      ],
      loadMore: 'Load older matches (200 per page)',
      nav: ['Bots', 'Projects', 'Files', 'Settings']
    },
    perf: {
      tabMem: 'Speed & memory',
      tabNsh: 'NSH 0.10.0 & polish',
      memTitle: '0.10.0 Real-data benchmarks (53k msgs · 650 MB)',
      memSub: 'SQLite indexes · delta · snapshots',
      bars: [
        { name: 'Daemon database reopen', before: '96 ms', after: '27 ms', save: '-72%', beforeW: 94, afterW: 26 },
        { name: 'Desktop event index (30k msgs)', before: '188 µs', after: '57 µs', save: '-70%', beforeW: 88, afterW: 27 },
        { name: 'Skill payload per snapshot', before: '211 KB', after: 'Summary', save: 'Fetch on open', beforeW: 78, afterW: 12 }
      ],
      pills: ['120 ms coalescing', '16 MiB SQLite cache', 'mimalloc + capped caches', 'Zero-dep probe'],
      nshTitle: 'Upgraded to NSH 0.10.0 (from 0.8.0)',
      nshBadge: 'NSH 0.10.0',
      nshPoints: [
        'Tooltips no longer eat Escape — it goes straight to inputs, menus, and dialogs',
        'Virtual list resize overlap fix now ships directly from upstream NSH'
      ],
      lpTitle: 'Live pages open in a focused new tab by default',
      lpBadge: 'Live pages',
      lpMeta: 'Dedicated placement in Settings › Behavior; clicking live-page images opens lightbox',
      fastTitle: 'Instant session opening & clickable file:// links',
      fastBadge: 'Snappier UX',
      fastMeta: 'New project sessions open immediately with spinners; file:// and line-anchored paths open artifacts'
    },
    more: [
      'OpenCode & ZCode project sessions (ACP)',
      'Live pages default to focused new tab & lightbox',
      'Clickable file:// & line-anchored paths in Markdown',
      'Instant project-session opening with loading states',
      'Grok account-switch 0% usage & expired window fix',
      'Windows hi-res full-screen image decoding'
    ],
    cover: { chips: ['3.5× faster DB start & FTS5 search', 'Upgraded to NSH 0.10.0 release'] },
    tagline: 'Hand it off. Walk away. Return to results.',
    cta: 'Download 0.10.0', url: 'blackman99.github.io/deskfolk',
    fineRest: 'MIT open source · your own model endpoints and agents',
    finer: 'Screens redrawn from the real app'
  }
};
