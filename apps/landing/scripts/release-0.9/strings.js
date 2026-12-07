// Every word in the 0.9.0 release film and its covers, in both languages. Where the film draws an app surface the
// words are the native app's own (apps/desktop-nsh/app/src, its copy in app/src/m/copy):
// - Live pages from copy/livepage.ts (title, listsTitle, fromSession, end, updatedAgo, refresh, quoteBlock,
//   quotedToast, sortAndFilter, sortHeading, filterHeading, done, backToList, closedHeading, clearClosed,
//   stepState, sinceLast, actionQuote)
// - Right-click Translate from copy/translate.ts & copy/builtin-models.ts (action, copy, copied, fullscreen, on,
//   section, unset)
// - Sidebar from copy/sidebar.ts (working/live strip, resizeSections, unread)
// Every platform word lives in `platforms` (one entry per language).
export const STR = {
  zh: {
    word: 'Deskfolk', from: '0.8.0', version: '0.9.0', count: '17 项更新',
    platforms: {
      chips: [
        { icon: 'check', text: 'macOS', tail: '已签名、已公证' },
        { icon: 'check', text: 'Windows' },
        { icon: 'check', text: 'Linux', tail: '预览版' }
      ],
      fine: '需要 macOS 14 或更新 · macOS 已签名、已公证 · Windows 与 Linux 安装包未签名',
      cover: 'macOS · Windows · Linux（预览） · macOS 已签名、已公证 · MIT 开源',
      coverHead: '原生活页、右键翻译与桌面内存大减负',
      coverChips: ['Agent 原生活页与全套控件', '选中文字右键翻译卡片']
    },
    h: {
      live: 'Agent 推出原生活页，图表控件一应俱全',
      trans: '选中文字右键即译，译文卡片自由缩放',
      phone: '活页适配任意窗宽，手机卡片流畅筛选',
      perf: '底层内存大减负，后台多 Bot 照样流畅',
      more: '还有这些'
    },
    sub: {
      live: 'show_page 与 describe_page 动态呈现；右键任意块「引用到输入框」，像终端一样接回或结束',
      trans: '自选翻译模型与提示词，可拖动、调大小与全屏，译文不进对话且单独计费',
      phone: '宽屏大表铺满视口、窄窗自动折叠次要列；手机卡片带「排序与筛选」抽屉与长按引用',
      perf: '合并事件批处理、修复切会话泄漏、逐行渲染长回复；侧栏分区独立滚动与项目会话消息编辑'
    },
    bots: [
      { name: '剪辑', prev: '发布看板已推送活页', time: '11:02', unread: 2 },
      { name: '文案', prev: '更新说明校对完毕', time: '10:48' },
      { name: '架构', prev: '内存采样压到了 190 MB', time: '10:31' }
    ],
    search: '搜索', botsTab: 'Bot', section: '项目', workspace: '工作区', tools: '工具', settings: '设置',
    liveStrip: '进行中', liveCount: '2',
    // 4–10: Live pages on desktop (copy/livepage.ts)
    live: {
      tabTitle: '活页 · 发布看板',
      chatTab: '剪辑',
      fromSession: '来自「剪辑」',
      endBtn: '结束',
      pageTitle: '0.9.0 发布看板',
      pageStatus: '进行中',
      pageSub: 'show_page · release.page.json · 更新于 1 分钟前',
      refreshBtn: '刷新',
      sourceBtn: '看源文件',
      metrics: [
        { label: '本版更新', val: '17 项', delta: '+4 较上次', tone: 'brand' },
        { label: '长回复内存', val: '190 MB', delta: '-60% 较上次', tone: 'ok' },
        { label: '验收通过率', val: '100%', delta: '24 / 24 项', tone: 'ok' }
      ],
      chartTitle: '分项交付进度',
      chartBars: [
        { name: '原生活页', pct: 100 },
        { name: '右键翻译', pct: 100 },
        { name: '内存治理', pct: 100 },
        { name: '手机适配', pct: 92 }
      ],
      tableTitle: '发布清单',
      tableCount: '共 4 条',
      cols: ['模块', '状态', '进度'],
      rows: [
        { name: '活页目录与 20+ 块', tag: '已完成', tone: 'ok', pct: 100 },
        { name: '右键翻译浮动卡片', tag: '已完成', tone: 'ok', pct: 100 },
        { name: '手机排序与筛选抽屉', tag: '进行中', tone: 'brand', pct: 86 },
        { name: '项目会话编辑消息', tag: '已完成', tone: 'ok', pct: 100 }
      ],
      menuQuote: '引用到输入框',
      menuCopy: '复制',
      quoteToast: '已填入输入框 · release.page.json#table',
      popTitle: '活页',
      popReattach: '可接回',
      popClosed: '已关闭',
      popClear: '清空已关闭',
      popRows: [
        { name: '0.9.0 发布看板', meta: '来自「剪辑」 · 刚刚', open: true },
        { name: '内存压测对比', meta: '已关闭 · 架构', open: false }
      ],
      projTitle: '活页引擎与目录',
      projGit: 'main · 0 ↑15'
    },
    // 10–14: Right-click Translate (copy/translate.ts, copy/builtin-models.ts)
    trans: {
      tabTitle: '架构',
      sessionMeta: '项目会话 · Claude Code',
      msgLead: 'Coalescing bursts in ',
      msgSel: 'background windows keeps frame commits steady and memory flat',
      msgTail: ' even when several Bots stream concurrently.',
      menuCopy: '复制',
      menuTranslate: '翻译',
      menuEdit: '编辑消息',
      cardTitle: '翻译',
      cardBody: '在后台窗口合并突发事件批处理，即使多个 Bot 同时流式输出，也能保持帧提交稳定且内存不涨。',
      cardBy: '由 Gemini Flash 翻译',
      copyBtn: '复制译文',
      copiedBtn: '已复制',
      fullscreenTip: '全屏查看',
      settingsPill: '设置 › 模型 › 翻译 · 单独计入「翻译」花费'
    },
    // 14–19: Phone responsive live pages (copy/livepage.ts)
    phone: {
      clock: '11:08',
      pageTitle: '0.9.0 发布看板',
      pageSub: '原生活页 · 卡片视图',
      chips: ['全部', '进行中', '已完成'],
      sortBtn: '排序与筛选',
      cards: [
        { title: '活页目录与 20+ 块', badge: '已完成', tone: 'ok', meta: '表格自动折叠次要列 · 100%' },
        { title: '手机排序与筛选抽屉', badge: '进行中', tone: 'brand', meta: '长按任意块引用到输入框 · 86%' },
        { title: '右键翻译浮动卡片', badge: '已完成', tone: 'ok', meta: '可拖动、调大小与全屏 · 100%' }
      ],
      sheetTitle: '排序与筛选',
      sortHead: '排序',
      sortOpts: ['默认顺序', '进度：从大到小'],
      filterHead: '筛选：状态',
      doneBtn: '完成',
      backBtn: '返回列表',
      detailTitle: '手机排序与筛选抽屉',
      detailMeta: '桌面窄窗自动折叠次要列，手机转为触控卡片与抽屉。',
      formLabel1: '自动折叠次要列',
      formLabel2: '显示优先级阈值',
      quoteBtn: '引用到输入框',
      chatTitle: '剪辑',
      chatBotMsg: '已推送「0.9.0 发布看板」活页，可以随时在卡片上长按引用回来修改。',
      composerDraft: '活页 release.page.json 的「发布清单」里「手机排序与筛选抽屉」这一行：把进度更新为 100%',
      nav: ['Bot', '项目', '文件', '设置']
    },
    // 19–24: Leaner memory & project/sidebar upgrades
    perf: {
      tabMem: '内存与流畅度',
      tabMore: '项目会话与控件',
      memTitle: '0.9.0 桌面端内存实测对比',
      memSub: '真实历史副本压测 · Footprint 实测值',
      bars: [
        { name: '连续切换 80 次对话', before: '1.6 GB', after: '420 MB', save: '-74%', beforeW: 96, afterW: 25 },
        { name: 'Bot 单轮 800 条连发回复', before: '480 MB', after: '190 MB', save: '-60%', beforeW: 78, afterW: 31 },
        { name: 'macOS 文字缓存 + 语法包', before: '89 MB', after: '19 MB', save: '-79%', beforeW: 62, afterW: 13 }
      ],
      pills: ['合并事件批处理（后台不卡顿）', '未显示会话保留最新 100 条', 'pnpm dev --lean 精简构建'],
      editTitle: '项目会话就地编辑已发消息',
      editOld: '把活页测试跑完再合入',
      editNew: '把活页和翻译测试都跑完再合入',
      editBadge: '已编辑 · 已通知 Agent 更正',
      tuneTitle: '级联模型选择器 TunePicker',
      tunePath: 'Claude Code › Max 账号 › Opus › 高思考',
      agyTitle: 'Antigravity 自动清理临时会话',
      agyMeta: '轮次结束自动执行 agy conversations clean，不再堆积数百段历史'
    },
    more: [
      '离线隔离 HTML 活页逃生口（Mac 可选）',
      '项目会话支持编辑已发送的用户消息',
      '侧栏「进行中」可折叠与分区独立滚动',
      '全应用统一级联模型选择器 TunePicker',
      'Antigravity 自动清理应用开出的临时会话',
      'pnpm dev --lean 精简开发构建'
    ],
    cover: { chips: ['手机活页自适应与筛选抽屉', '桌面内存治理与侧栏分卷'] },
    tagline: '交出去，离开，回来看结果。',
    cta: '下载 0.9.0', url: 'blackman99.github.io/deskfolk',
    fineRest: 'MIT 开源 · 用你自己的模型端点和 agent',
    finer: '界面按真实功能重绘'
  },
  en: {
    word: 'Deskfolk', from: '0.8.0', version: '0.9.0', count: '17 updates',
    platforms: {
      chips: [
        { icon: 'check', text: 'macOS', tail: 'signed and notarized' },
        { icon: 'check', text: 'Windows' },
        { icon: 'check', text: 'Linux', tail: 'preview' }
      ],
      fine: 'macOS 14 or later, signed and notarized · Windows and Linux packages unsigned',
      cover: 'macOS · Windows · Linux (preview) · signed and notarized on macOS · MIT',
      coverHead: 'Native Live pages, right-click Translate & leaner memory',
      coverChips: ['Agent-driven native Live pages', 'Right-click Translate card']
    },
    h: {
      live: 'Agent-driven Live pages, rich native controls',
      trans: 'Right-click any selection to translate',
      phone: 'Live pages fit every screen, desktop to phone',
      perf: 'Leaner memory, smooth even under heavy load',
      more: 'And more'
    },
    sub: {
      live: 'Presented via show_page & describe_page; quote any block to composer, reattach or end like terminals',
      trans: 'Choose your model & prompt; drag, resize or expand full-screen without cluttering the chat',
      phone: 'Tables fold columns before turning into cards; phone gets Sort & filter sheet and long-press quote',
      perf: 'Coalesced updates, fixed switch leak, per-line replies, split-scroll sidebar & project message editing'
    },
    bots: [
      { name: 'Editor', prev: 'Pushed Release board page', time: '11:02', unread: 2 },
      { name: 'Copy', prev: 'Release notes proofread', time: '10:48' },
      { name: 'Arch', prev: 'Footprint down to 190 MB', time: '10:31' }
    ],
    search: 'Search', botsTab: 'Bots', section: 'Projects', workspace: 'Workspace', tools: 'Tools', settings: 'Settings',
    liveStrip: 'In progress', liveCount: '2',
    live: {
      tabTitle: 'Live page · Release board',
      chatTab: 'Editor',
      fromSession: 'From “Editor”',
      endBtn: 'End',
      pageTitle: '0.9.0 Release board',
      pageStatus: 'In progress',
      pageSub: 'show_page · release.page.json · Updated 1m ago',
      refreshBtn: 'Refresh',
      sourceBtn: 'Source',
      metrics: [
        { label: 'Updates', val: '17', delta: '+4 vs last time', tone: 'brand' },
        { label: 'Long-run RAM', val: '190 MB', delta: '-60% vs last time', tone: 'ok' },
        { label: 'Checks passing', val: '100%', delta: '24 / 24 passed', tone: 'ok' }
      ],
      chartTitle: 'Delivery breakdown',
      chartBars: [
        { name: 'Live pages', pct: 100 },
        { name: 'Translate', pct: 100 },
        { name: 'Memory fix', pct: 100 },
        { name: 'Phone UI', pct: 92 }
      ],
      tableTitle: 'Release checklist',
      tableCount: '4 items',
      cols: ['Module', 'Status', 'Progress'],
      rows: [
        { name: 'Live page catalog & 20+ blocks', tag: 'Done', tone: 'ok', pct: 100 },
        { name: 'Right-click Translate card', tag: 'Done', tone: 'ok', pct: 100 },
        { name: 'Mobile Sort & filter sheet', tag: 'In progress', tone: 'brand', pct: 86 },
        { name: 'Project message editing', tag: 'Done', tone: 'ok', pct: 100 }
      ],
      menuQuote: 'Quote in the composer',
      menuCopy: 'Copy',
      quoteToast: 'Added to composer · release.page.json#table',
      popTitle: 'Live pages',
      popReattach: 'Reattach',
      popClosed: 'Closed',
      popClear: 'Clear closed',
      popRows: [
        { name: '0.9.0 Release board', meta: 'From “Editor” · just now', open: true },
        { name: 'Memory benchmark', meta: 'Closed · Arch', open: false }
      ],
      projTitle: 'Live page engine',
      projGit: 'main · 0 ↑15'
    },
    trans: {
      tabTitle: 'Arch',
      sessionMeta: 'Project session · Claude Code',
      msgLead: '在后台窗口',
      msgSel: '合并突发事件批处理，能保持帧提交稳定且内存不涨',
      msgTail: '，即使多个 Bot 同时流式输出。',
      menuCopy: 'Copy',
      menuTranslate: 'Translate',
      menuEdit: 'Edit message',
      cardTitle: 'Translate',
      cardBody: 'Coalescing bursts in background windows keeps frame commits steady and memory flat even when several Bots stream at once.',
      cardBy: 'Translated by Gemini Flash',
      copyBtn: 'Copy translation',
      copiedBtn: 'Copied',
      fullscreenTip: 'View full screen',
      settingsPill: 'Settings › Models › Translation · billed as Translation'
    },
    phone: {
      clock: '11:08',
      pageTitle: '0.9.0 Release board',
      pageSub: 'Native live page · Cards',
      chips: ['All', 'In progress', 'Done'],
      sortBtn: 'Sort and filter',
      cards: [
        { title: 'Live page catalog & 20+ blocks', badge: 'Done', tone: 'ok', meta: 'Folds minor columns first · 100%' },
        { title: 'Mobile Sort & filter sheet', badge: 'In progress', tone: 'brand', meta: 'Long-press any block to quote · 86%' },
        { title: 'Right-click Translate card', badge: 'Done', tone: 'ok', meta: 'Move, resize & full screen · 100%' }
      ],
      sheetTitle: 'Sort and filter',
      sortHead: 'Sort',
      sortOpts: ['Default order', 'Progress: high to low'],
      filterHead: 'Filter: Status',
      doneBtn: 'Done',
      backBtn: 'Back to list',
      detailTitle: 'Mobile Sort & filter sheet',
      detailMeta: 'Narrow panes fold minor columns first; phones adapt to cards and a filter sheet.',
      formLabel1: 'Fold minor columns',
      formLabel2: 'Priority threshold',
      quoteBtn: 'Quote to composer',
      chatTitle: 'Editor',
      chatBotMsg: 'Presented the “0.9.0 Release board” live page. Long-press any block or row to quote back changes.',
      composerDraft: 'Live page release.page.json, row "Mobile Sort & filter sheet": mark progress as 100%',
      nav: ['Bots', 'Projects', 'Files', 'Settings']
    },
    perf: {
      tabMem: 'Memory & speed',
      tabMore: 'Projects & controls',
      memTitle: '0.9.0 Desktop footprint benchmarks',
      memSub: 'Measured on real history copy · macOS Footprint',
      bars: [
        { name: '80 conversation switches', before: '1.6 GB', after: '420 MB', save: '-74%', beforeW: 96, afterW: 25 },
        { name: '800-line Bot reply run', before: '480 MB', after: '190 MB', save: '-60%', beforeW: 78, afterW: 31 },
        { name: 'Text raster pool + grammars', before: '89 MB', after: '19 MB', save: '-79%', beforeW: 62, afterW: 13 }
      ],
      pills: ['Coalesced background batching', '100-line cap off-screen', 'pnpm dev --lean builds'],
      editTitle: 'Edit sent messages in project sessions',
      editOld: 'Run live page tests before merge',
      editNew: 'Run live page & translate tests before merge',
      editBadge: 'Edited · Agent notified of correction',
      tuneTitle: 'Unified cascading TunePicker',
      tunePath: 'Claude Code › Max › Opus › High effort',
      agyTitle: 'Auto-clean Antigravity sessions',
      agyMeta: 'Runs agy conversations clean on exit so app-opened sessions never pile up'
    },
    more: [
      'Opt-in offline isolated HTML live pages (Mac)',
      'Edit sent user messages in project sessions',
      'Collapsible live strip & split-scroll sidebar',
      'Unified cascading TunePicker everywhere',
      'Auto-clean app-opened Antigravity sessions',
      'pnpm dev --lean lean development builds'
    ],
    cover: { chips: ['Adaptive mobile Live pages', 'Major memory cuts & split sidebar'] },
    tagline: 'Hand it off. Walk away. Return to results.',
    cta: 'Download 0.9.0', url: 'blackman99.github.io/deskfolk',
    fineRest: 'MIT open source · your own model endpoints and agents',
    finer: 'Screens redrawn from the real app'
  }
};
