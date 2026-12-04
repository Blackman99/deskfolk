// Every word in the 0.8.0 release film and its covers, in both languages. Where the film draws an app surface the
// words are the native app's own (apps/desktop-nsh/app/src, its copy in app/src/m/copy):
// - WebView pane from copy/pane.ts (web, webAddressPlaceholder, webFindPlaceholder, webOpenBrowser)
// - File drop Browse from copy/filedrop.ts (title, modeChat, modeArchive, sidePaneTitle, categories, originAll,
//   originDesktop, originRemote, originFromRemote, originFromDesktop, handToBot, handToBotTitle, quickPhotos, quickFiles)
// - Engines from copy/playbooks.ts (title, builtin.coding, undo, revision, history, turn.append, turn.appendOwn,
//   own.moments.before_effect, own.moments.turn_end)
// - Phone Git & Files & HEVC screen from copy/git.ts, copy/filedrop.ts, copy/screen.ts (title, direct, actualSize)
// - Style presets & Usage from copy/ui.ts (sections.style, style.radius/elevation/chat_width/font) and copy/usage.ts
//   (title, widget, refresh, loading, usedLabel, resetsIn)
// Every platform word lives in `platforms` (one entry per language).
export const STR = {
  zh: {
    word: 'Deskfolk', from: '0.7.0', version: '0.8.0', count: '25 项更新',
    platforms: {
      chips: [
        { icon: 'check', text: 'macOS', tail: '已签名、已公证' },
        { icon: 'check', text: 'Windows' },
        { icon: 'check', text: 'Linux', tail: '预览版' }
      ],
      fine: '需要 macOS 14 或更新 · macOS 已签名、已公证 · Windows 与 Linux 安装包未签名',
      cover: 'macOS · Windows · Linux（预览） · macOS 已签名、已公证 · MIT 开源',
      coverHead: '内置网页窗格、文件归类、引擎进化与手机端全面升级',
      coverChips: ['内置网页窗格与文件归类', '引擎自定义与一键撤销']
    },
    h: {
      work: '内置网页窗格，与文件投送归类视图',
      engine: '引擎自定义更细，支持追加守则与一键撤销',
      phone: '手机看 Git 与文件底栏，Mac 屏幕升至 HEVC',
      style: '整体样式随心换，用量按卡片逐个加载',
      more: '还有这些'
    },
    sub: {
      work: '外链直接窗格内打开；跨设备图片、文件与链接自动归类，一键「交给 Bot…」',
      engine: '命令正则匹配、自动修复与单步重试；Bot 提议修改走批准卡，随时一键回退',
      phone: '手机读 Diff、看 PR 截图与树形工作树；「文件」进底栏；远程屏幕硬件编码与实时 HUD',
      style: '圆角、阴影、对话宽度与字体即刻生效；全应用统一动效开关，用量页不再白屏等待'
    },
    bots: [
      { name: '剪辑', prev: '片头配乐对齐了', time: '10:58' },
      { name: '文案', prev: '更新说明润色好了', time: '10:41' },
      { name: '美术', prev: '封面比例校好了', time: '10:20' }
    ],
    search: '搜索', botsTab: 'Bot', section: '项目', workspace: '工作区', tools: '工具', settings: '设置',
    stThinking: '思考中', stIdle: '空闲',
    // 4–10: Built-in WebView pane & File drop Browse (copy/pane.ts, copy/filedrop.ts)
    work: {
      webTab: '网页',
      webTitle: 'Deskfolk 文档 · 远程访问与文件投送',
      webUrl: 'https://blackman99.github.io/deskfolk/docs/remote',
      webFind: '文件投送',
      webFindCount: '2 / 5',
      webOpenBrowser: '在系统默认浏览器中打开',
      webCardTitle: '跨设备文件投送与工作区直达',
      webCardBody: '在手机或电脑上拖入图片、文件、链接与文字，自动按类型与来源设备归类并落盘到工作区 inbox/，随时「交给 Bot…」继续处理。',
      webCardTags: ['原生 WKWebView', '页内查找 ⌘F', '缩放与下载'],
      fdTab: '文件投送',
      fdModeChat: '会话',
      fdModeArchive: '归类',
      fdCats: ['全部', '图片', '文件', '链接', '文字'],
      fdOrigins: ['全部设备', '电脑', '手机'],
      fdFromPhone: '来自手机',
      fdFromDesktop: '来自电脑',
      fdHandToBot: '交给 Bot…',
      fdPickerTitle: '选择要发给哪个 Bot 会话',
      fdPickerHint: '文件会以工作区原路径暂存在输入框中，不会复制，也不会自动发出。',
      fdFileName: 'release-0.8-storyboard.pdf',
      fdFileMeta: '2.4 MB · 2 分钟前',
      fdLinkTitle: 'github.com/Blackman99/deskfolk/pull/142',
      fdLinkMeta: '链接 · 8 分钟前',
      projTitle: '文件归类视图',
      projGit: 'feat/filedrop · 3 ↑1'
    },
    // 10–14: Finer engine steps, system_append, Bot edit proposal & undo (copy/playbooks.ts)
    engine: {
      tabTitle: '分工 · 引擎',
      name: '代码',
      revBefore: '第 3 版',
      revAfter: '第 4 版',
      undo: '撤销上一版',
      appendTitle: '追加引擎守则（推荐）',
      appendOwn: '已设置本引擎的追加系统守则（随内置指令一起生效）。',
      appendCode: '改完代码必须跑 pnpm test 并在回复里给出实测命令与结果。',
      stepsHead: '自定义环节',
      steps: [
        { name: '命令正则守卫', meta: '调用前 · ask_approval', expr: 'command_regex: ^git push --force' },
        { name: '收尾自动修复', meta: '一轮结束时 · autofix · max_retries: 3', expr: 'pnpm typecheck && pnpm test' }
      ],
      propHead: 'Bot 提议修改引擎',
      propSub: 'propose_playbook_edit · 等待批准',
      propDiff: [
        ['add', '+ system_append: "改完代码必须跑 pnpm test 并附实测结果"'],
        ['add', '+ step[autofix].max_retries: 2 → 3'],
        ['ctx', '  command 环节按 ADR 0105 仅由你本人编辑']
      ],
      approve: '批准并生效',
      reject: '拒绝',
      approvedTag: '已生效 · 第 4 版',
      histHead: '修改记录',
      histRow: '第 4 版 · Bot 修改 · 追加引擎守则、max_retries → 3'
    },
    // 14–19: Phone Git & GitHub, bottom-bar Files tab, HEVC Mac screen
    phone: {
      clock: '11:08',
      gitTitle: 'Git · deskfolk',
      gitSub: 'deskfolk › feat/filedrop · 3 ↑1',
      gitTabs: ['改动', '历史', 'GitHub'],
      prBadge: '当前分支 PR',
      prOpen: '打开',
      prTitle: '#142 文件归类视图与旁窗支持',
      prImgCap: 'image-gallery-preview.png · 由运行时代取显示',
      quote: '引用到输入框',
      treeTitle: '选择仓库与工作树',
      treeRepos: [
        { repo: 'deskfolk', count: '2 个工作树', wts: [{ br: 'main', meta: '工作树干净' }, { br: 'feat/filedrop', meta: '3 处改动 · 领先 1', cur: true }] },
        { repo: 'deskfolk-docs', count: '1 个工作树', folded: true }
      ],
      nav: ['Bot', '项目', '文件', '设置'],
      filesTitle: '文件投送',
      quickPhotos: '发送照片',
      quickFiles: '发送文件',
      fdNote: '已从电脑收到 3 项，可按图片、文件、链接筛选',
      screenTitle: 'Mac 屏幕',
      hud: ['HEVC', '60 fps', '14 ms', '直连'],
      actualSize: '1:1 像素',
      screenCaption: '硬件视频流 v2 · 1:1 物理像素画布'
    },
    // 19–24: Settings › Interface › Style & Card-by-card Usage
    style: {
      settingsTab: '设置 › 界面',
      usageTab: '用量',
      styleTitle: '样式',
      styleIntro: '几个固定选项，整体改应用的样子：每个都马上看得到，和令牌一起暂停。',
      groups: [
        { name: '圆角', opts: ['默认', '更方', '更圆'], pick: 2 },
        { name: '阴影', opts: ['默认', '扁平'], pick: 1 },
        { name: '对话宽度', opts: ['默认', '窄', '宽', '铺满'], pick: 2 },
        { name: '字体', opts: ['系统', '圆体', '衬线'], pick: 1 }
      ],
      previewTitle: '实时预览',
      previewMsg: '圆角、阴影、对话宽度与字体在所有窗口即刻生效。',
      usageTitle: '用量',
      usageWidget: '用量挂件',
      usageRefresh: '刷新',
      usageChecked: '刚刚查的',
      usageLoading: '正在查用量…',
      cards: [
        { cls: 'a-agy', letter: 'A', name: 'Antigravity', tier: 'Google AI Ultra', pct: 32, sub: 'Gemini Models · 4 小时后重置' },
        { cls: 'a-claude', letter: 'C', name: 'Claude Code', tier: 'Max 20x', pct: 48, sub: '5 小时窗口 · 2 小时后重置' },
        { cls: 'a-codex', letter: 'O', name: 'Codex', tier: 'Pro', pct: 21, sub: '周额度 · 3 天后重置' }
      ]
    },
    more: [
      '自托管 Gotify 推送与项目会话通知',
      '侧栏拖拽排序与常驻 Git 状态',
      'GitHub Issue 与 PR 图片直接显示',
      'Antigravity 按需拉取 / 命令菜单',
      '共享内存 Rust 终端与单连接 DaemonHub',
      '升级 NSH 0.8.0 正式版与弹窗背景模糊'
    ],
    cover: { chips: ['手机 Git 视图与 HEVC 远程屏幕', '整体样式选项与卡片逐个加载'] },
    tagline: '交出去，离开，回来看结果。',
    cta: '下载 0.8.0', url: 'blackman99.github.io/deskfolk',
    fineRest: 'MIT 开源 · 用你自己的模型端点和 agent',
    finer: '界面按真实功能重绘'
  },
  en: {
    word: 'Deskfolk', from: '0.7.0', version: '0.8.0', count: '25 updates',
    platforms: {
      chips: [
        { icon: 'check', text: 'macOS', tail: 'signed and notarized' },
        { icon: 'check', text: 'Windows' },
        { icon: 'check', text: 'Linux', tail: 'preview' }
      ],
      fine: 'macOS 14 or later, signed and notarized · Windows and Linux packages unsigned',
      cover: 'macOS · Windows · Linux (preview) · signed and notarized on macOS · MIT',
      coverHead: 'Built-in web panes, File drop Browse, finer engines & HEVC screen',
      coverChips: ['In-app WebView & File drop Browse', 'Finer engines & one-click undo']
    },
    h: {
      work: 'Built-in web panes & File drop Browse',
      engine: 'Finer engine steps, append rules & undo',
      phone: 'Mobile Git, Files tab & HEVC Mac screen',
      style: 'Global Style presets & card-by-card Usage',
      more: 'And more'
    },
    sub: {
      work: 'Open links in a native WebView tab; browse drops by type or device and send straight to a Bot',
      engine: 'Regex command guards, autofix & per-step retries; Bots propose edits behind an approval card',
      phone: 'Read diffs, PR images & tree worktrees on phone; Files in the bottom bar; hardware HEVC stream',
      style: 'Corners, shadows, width & font apply live; one animated switch and progressive Usage cards'
    },
    bots: [
      { name: 'Editor', prev: 'Intro music aligned', time: '10:58' },
      { name: 'Copy', prev: 'Release notes ready', time: '10:41' },
      { name: 'Design', prev: 'Covers checked', time: '10:20' }
    ],
    search: 'Search', botsTab: 'Bots', section: 'Projects', workspace: 'Workspace', tools: 'Tools', settings: 'Settings',
    stThinking: 'Thinking', stIdle: 'Idle',
    work: {
      webTab: 'Web page',
      webTitle: 'Deskfolk Docs · Remote access & File drop',
      webUrl: 'https://blackman99.github.io/deskfolk/docs/remote',
      webFind: 'File drop',
      webFindCount: '2 / 5',
      webOpenBrowser: 'Open in system browser',
      webCardTitle: 'Cross-device File drop straight into your workspace',
      webCardBody: 'Drop photos, files, links or notes from phone or desktop — grouped by kind and device inside workspace inbox/, ready to stage into any Bot.',
      webCardTags: ['Native WKWebView', 'Find in page ⌘F', 'Zoom & downloads'],
      fdTab: 'File drop',
      fdModeChat: 'Chat',
      fdModeArchive: 'Browse',
      fdCats: ['All', 'Images', 'Files', 'Links', 'Text'],
      fdOrigins: ['All devices', 'Computer', 'Phone'],
      fdFromPhone: 'From phone',
      fdFromDesktop: 'From computer',
      fdHandToBot: 'Send to Bot…',
      fdPickerTitle: 'Choose a Bot conversation',
      fdPickerHint: 'Files are staged by workspace path without copying, and are not sent automatically.',
      fdFileName: 'release-0.8-storyboard.pdf',
      fdFileMeta: '2.4 MB · 2m ago',
      fdLinkTitle: 'github.com/Blackman99/deskfolk/pull/142',
      fdLinkMeta: 'Link · 8m ago',
      projTitle: 'FileDrop browse view',
      projGit: 'feat/filedrop · 3 ↑1'
    },
    engine: {
      tabTitle: 'Roles · Engine',
      name: 'Coding',
      revBefore: 'revision 3',
      revAfter: 'revision 4',
      undo: 'Undo latest',
      appendTitle: 'Appended engine rules (recommended)',
      appendOwn: 'Appended System rules are active for this engine.',
      appendCode: 'Always run pnpm test after edits and include the exact command output.',
      stepsHead: 'Custom steps',
      steps: [
        { name: 'Command regex guard', meta: 'Before a call · ask_approval', expr: 'command_regex: ^git push --force' },
        { name: 'Turn-end autofix', meta: 'As a turn ends · autofix · max_retries: 3', expr: 'pnpm typecheck && pnpm test' }
      ],
      propHead: 'Bot proposes engine edit',
      propSub: 'propose_playbook_edit · awaiting approval',
      propDiff: [
        ['add', '+ system_append: "Always run pnpm test after edits"'],
        ['add', '+ step[autofix].max_retries: 2 → 3'],
        ['ctx', '  command steps remain human-only per ADR 0105']
      ],
      approve: 'Approve & apply',
      reject: 'Reject',
      approvedTag: 'Applied · revision 4',
      histHead: 'History',
      histRow: 'revision 4 · Changed by A Bot · system_append, max_retries → 3'
    },
    phone: {
      clock: '11:08',
      gitTitle: 'Git · deskfolk',
      gitSub: 'deskfolk › feat/filedrop · 3 ↑1',
      gitTabs: ['Changes', 'History', 'GitHub'],
      prBadge: 'Current branch PR',
      prOpen: 'Open',
      prTitle: '#142 FileDrop Browse view & side pane',
      prImgCap: 'image-gallery-preview.png · fetched by runtime',
      quote: 'Quote to composer',
      treeTitle: 'Choose repository & worktree',
      treeRepos: [
        { repo: 'deskfolk', count: '2 worktrees', wts: [{ br: 'main', meta: 'Working tree clean' }, { br: 'feat/filedrop', meta: '3 changes · 1 ahead', cur: true }] },
        { repo: 'deskfolk-docs', count: '1 worktree', folded: true }
      ],
      nav: ['Bots', 'Projects', 'Files', 'Settings'],
      filesTitle: 'File drop',
      quickPhotos: 'Send photos',
      quickFiles: 'Send files',
      fdNote: '3 items received from computer — filter by images, files or links',
      screenTitle: 'Mac screen',
      hud: ['HEVC', '60 fps', '14 ms', 'Direct'],
      actualSize: '1:1 pixels',
      screenCaption: 'Hardware video v2 · 1:1 physical-pixel canvas'
    },
    style: {
      settingsTab: 'Settings › Interface',
      usageTab: 'Usage',
      styleTitle: 'Style',
      styleIntro: 'A few fixed choices that change the look as a whole: each shows at once, and pauses with the tokens.',
      groups: [
        { name: 'Corners', opts: ['Default', 'Sharper', 'Rounder'], pick: 2 },
        { name: 'Shadows', opts: ['Default', 'Flat'], pick: 1 },
        { name: 'Conversation width', opts: ['Default', 'Narrow', 'Wide', 'Full'], pick: 2 },
        { name: 'Font', opts: ['System', 'Rounded', 'Serif'], pick: 1 }
      ],
      previewTitle: 'Live preview',
      previewMsg: 'Corners, shadows, width and font update at once in every window.',
      usageTitle: 'Usage',
      usageWidget: 'Usage widget',
      usageRefresh: 'Refresh',
      usageChecked: 'Checked just now',
      usageLoading: 'Checking usage…',
      cards: [
        { cls: 'a-agy', letter: 'A', name: 'Antigravity', tier: 'Google AI Ultra', pct: 32, sub: 'Gemini Models · Resets in 4h' },
        { cls: 'a-claude', letter: 'C', name: 'Claude Code', tier: 'Max 20x', pct: 48, sub: '5-hour · Resets in 2h' },
        { cls: 'a-codex', letter: 'O', name: 'Codex', tier: 'Pro', pct: 21, sub: 'Weekly · Resets in 3d' }
      ]
    },
    more: [
      'Self-hosted Gotify & project notifications',
      'Drag-reorder sidebar & persistent Git badges',
      'GitHub issue & PR images render inline',
      'Antigravity / commands load on demand',
      'Shared-memory Rust terminal & DaemonHub',
      'Built on NSH 0.8.0 & blurred dialog scrims'
    ],
    cover: { chips: ['Mobile Git & HEVC remote screen', 'Global Style & card-by-card Usage'] },
    tagline: 'Hand it off. Walk away. Return to results.',
    cta: 'Download 0.8.0', url: 'blackman99.github.io/deskfolk',
    fineRest: 'MIT open source · your own model endpoints and agents',
    finer: 'Screens redrawn from the real app'
  }
};
