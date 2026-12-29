// Every word in the 0.11.0 release film and its covers, in both languages. Where the film draws an app surface the
// words are the native app's own (apps/desktop-nsh/app/src, its copy in app/src/m/copy):
// - Mail workbench, actions, S/MIME, notifications, Bot & Project Access, pending approvals from copy/mail.ts
// - Phone Live pages list from copy/livepage.ts (ADR 0120 addendum 4)
// - Sidebar from copy/sidebar.ts
// Every platform word lives in `platforms` (one entry per language).
export const STR = {
  zh: {
    word: 'Deskfolk', from: '0.10.0', version: '0.11.0', count: '14 项更新',
    platforms: {
      chips: [
        { icon: 'check', text: 'macOS', tail: '已签名、已公证' },
        { icon: 'check', text: 'Windows' },
        { icon: 'check', text: 'Linux', tail: '预览版' }
      ],
      fine: '需要 macOS 14 或更新 · macOS 已签名、已公证 · Windows 与 Linux 安装包未签名',
      cover: 'macOS · Windows · Linux（预览） · macOS 已签名、已公证 · MIT 开源',
      coverHead: '内置邮箱客户端、Bot 邮件审批与 NSH 0.11',
      coverChips: ['本地优先内置邮箱（桌面 + 手机 E2EE）', 'Bot 邮箱权限与发信审批防注入']
    },
    h: {
      mail: '本地优先内置邮箱，一键引用到对话',
      agent: 'Bot 也能用邮箱：每封发信经你批准',
      phone: '手机 E2EE 完整收发，活页列表随手管',
      guard: '隐私隔离、按账号提醒与 NSH 0.11.0',
      more: '还有这些'
    },
    sub: {
      mail: '直连 IMAP/SMTP 与 Google 一键 OAuth2；统一收件箱、S/MIME、7 色旗标与 FTS5 搜索',
      agent: '默认关闭、按账号授权；读过外部邮件后命令与改文件先问你，防隐藏指令注入',
      phone: '远程端到端加密浏览收件箱与多账号文件夹；手机端补齐活页接回与关闭管理',
      guard: '应用数据守卫护住令牌与邮件缓存；桌面下拉自适应变宽，Windows 支持拼写纠正'
    },
    bots: [
      { name: '架构', prev: '邮件工具审批链已就绪', time: '11:02', unread: 2 },
      { name: '文案', prev: '0.11.0 更新日志已定稿', time: '10:48' },
      { name: '审查', prev: 'S/MIME 与污点追踪通过', time: '10:31' }
    ],
    search: '搜索', botsTab: 'Bot', section: '项目', workspace: '工作区', tools: '工具', settings: '设置',
    liveStrip: '进行中', liveCount: '2', toolsUnread: 3,
    // 4–10: Integrated Mail Client (copy/mail.ts)
    mail: {
      tabChat: '架构',
      tabMail: '邮箱',
      composeBtn: '写邮件',
      allInboxes: '所有收件箱',
      accounts: [
        { name: 'Gmail · 工作', count: 2, color: '#ea4335', letter: 'G' },
        { name: 'iCloud · 个人', count: 1, color: '#0284c7', letter: 'i' }
      ],
      views: [
        { icon: 'star', name: 'VIP', count: 1 },
        { icon: 'flag', name: '旗标邮件', count: 2 },
        { icon: 'clock', name: '稍后提醒', count: 1 },
        { icon: 'send', name: '定时发送', count: 0 }
      ],
      threads: [
        {
          from: '林知秋 · 合作方',
          time: '10:54',
          subj: 'Re: 0.11.0 发布清单与合作合同终稿',
          snip: '附件已更新 S/MIME 签名版，请确认第二页交付时间…',
          unread: true,
          flag: '#dc2626',
          vip: true
        },
        {
          from: 'GitHub',
          time: '10:18',
          subj: '[deskfolk] Release workflow checks passed',
          snip: 'macOS notarization & Linux AppImage smoke passed.',
          unread: true,
          flag: '#2563eb'
        },
        {
          from: '周明远',
          time: '昨天',
          subj: '下周三产品评审议程',
          snip: '把内置邮箱和手机活页列表排在前半小时讨论。',
          unread: false,
          flag: null
        }
      ],
      readerFrom: '林知秋 <lin@partner.io>',
      readerTo: '收件人：我（Gmail · 工作）',
      readerSubj: 'Re: 0.11.0 发布清单与合作合同终稿',
      smimeBadge: 'S/MIME 签名有效',
      privacyText: '已屏蔽远程图片以保护隐私并防止追踪。',
      privacyAction: '加载远程图片',
      readerBody: '附件已附上最新终稿，重点调整了第二页的里程碑验收标准与支持窗口。确认无误的话我们按 12 月 29 日同步对外发布。',
      attachName: 'Deskfolk-0.11-Partner-Agreement.pdf',
      attachSize: '428 KB',
      replyBtn: '回复',
      flagBtn: '旗标',
      remindBtn: '稍后提醒',
      quoteBtn: '引用到对话',
      quotedToast: '已插入到当前对话输入框',
      quoteChip: '已引用邮件：Re: 0.11.0 发布清单与合作合同终稿 · 将触发外部邮件防护',
      projTitle: '内置邮箱客户端',
      projGit: 'main · +2 0 ↑24'
    },
    // 10–14: Bot & Project Mail Access + Approval Card (ADR 0126, copy/mail.ts)
    agent: {
      tabTitle: 'Bot 与项目权限 · 审批',
      accessTitle: 'Bot 与项目会话权限',
      accessAccount: 'Gmail · 工作（默认关闭）',
      grants: [
        { name: '读取与搜索邮件', desc: '读过外部邮件后，跑命令与改文件都会先问你', on: true },
        { name: '草稿与发信', desc: '起草、回复、带附件；发出前要你批准', on: true },
        { name: '整理与导出附件', desc: '标已读、旗标、归档、稍后提醒', on: true },
        { name: '删除与规则', desc: '永久删除、规则、VIP；每次都要你批准', on: false }
      ],
      scopeLine: '范围：仅限「文案」「架构」 · 参谋与子代理不可访问',
      pendingTitle: '等你批准的邮件操作',
      pendingBadgeWait: '哈希校验 · 待批准',
      pendingBadgeDone: '已批准 · 留 30 秒可撤销',
      cardMeta: [
        { k: '发件方', v: 'Bot「文案」 · 回复草稿' },
        { k: '收件人', v: 'lin@partner.io' },
        { k: '附件', v: 'release-notes-0.11.pdf（无额外隐藏链接）' },
        { k: '正文摘要', v: '已确认第二页交付条款，0.11.0 按计划今日发布。' }
      ],
      approveBtn: '批准',
      rejectBtn: '拒绝',
      taintTitle: '外部邮件防护已生效（防提示词注入）',
      taintDesc: '读过或引用外部邮件后，命令、改文件与联网都会先问你——「自动」和「全部放行」也一样；交给别的 Bot 同样生效'
    },
    // 14–19: Phone E2EE Mail + Phone Live Pages list
    phone: {
      clock: '11:08',
      mailTitle: '所有收件箱',
      mailSub: '远程 E2EE · 3 封未读',
      mailboxesBtn: '邮箱列表',
      mailSearch: '搜索邮件（from: is:unread）',
      threads: [
        { from: '林知秋', time: '10:54', subj: 'Re: 0.11.0 发布清单与合作合同终稿', badge: 'VIP · S/MIME', unread: true },
        { from: 'GitHub', time: '10:18', subj: '[deskfolk] Release checks passed', badge: 'Gmail', unread: true },
        { from: 'Apple Developer', time: '09:40', subj: 'Notarization succeeded for Deskfolk', badge: 'iCloud', unread: true }
      ],
      sheetTitle: '邮箱列表',
      doneBtn: '完成',
      sheetPrimary: ['所有收件箱（3）', 'VIP（1）', '旗标邮件（2）', '稍后提醒（1）'],
      sheetAccounts: ['Gmail · 工作（2）', 'iCloud · 个人（1）'],
      lpTitle: '活页',
      lpSub: '可接回与已关闭（ADR 0120）',
      lpReattachHead: '可接回（2）',
      lpItems: [
        { title: '0.11.0 发布核对看板', from: '来自「架构」', st: '运行中', live: true },
        { title: '本周邮件与待办总览', from: '来自「文案」', st: '更新于 3 分钟前', live: true }
      ],
      lpClosedHead: '已关闭（1）',
      lpClosed: { title: 'IMAP 延迟基准报告', from: '来自「审查」', st: '可再次打开' },
      nav: ['Bot', '项目', '邮箱', '活页']
    },
    // 19–24: Privacy, notifications, app-data guard & NSH 0.11.0
    guard: {
      tabSec: '隐私、通知与安全',
      tabNsh: 'NSH 0.11.0 与打磨',
      cards: [
        {
          title: '按账号控制新邮件与到期提醒',
          badge: 'Gotify 直达',
          badgeCls: 'brand',
          desc: '每个邮箱单独选「全部新邮件 / 仅 VIP / 不提醒」，支持免打扰时段；点通知直开邮件会话，读后清除，不计 Dock 角标'
        },
        {
          title: '应用数据守卫：不让 Agent 碰令牌与邮件库',
          badge: '全权限模式生效',
          badgeCls: 'ok',
          desc: 'Bot 与项目会话不能打开 Deskfolk 接口令牌、本机邮件缓存、附件与 S/MIME 文件；写明路径的命令同样拒绝'
        },
        {
          title: '独立同步进程 + 零脚本离线 CSP + 系统默认邮箱',
          badge: '本地优先',
          badgeCls: 'muted',
          desc: '独立 --mail-sync 与可重建 mail.sqlite；HTML 邮件离线渲染与深色适配；macOS 原生接管 mailto: 与 .eml'
        }
      ],
      nshTitle: '升级至 NSH 0.11.0 正式版（自 0.10.0）',
      nshBadge: 'NSH 0.11.0',
      nshPoints: [
        '桌面下拉列表按最长选项自动加宽，长模型名与路径不再截断',
        'Windows 输入框自动纠正拼写（搜索、名称与命令框除外）'
      ],
      chipTitle: '表格窄列路径从目录端省略，不再压到下一列',
      chipBadge: '对话优化',
      chipSample: '…_neighbors.go:33',
      chipMeta: '保留文件名与行号、悬停看完整路径；窄桌面窗口按 Esc 关掉底部菜单',
      polishTitle: '侧栏 Git 暂存数、输入框快捷键与原生视频全屏',
      polishBadge: '工作台打磨',
      polishMeta: '项目行显示 Git 暂存数；输入框支持撤销/重做与发信键；macOS AVPlayerView 原生全屏；本机请求不再 10 秒掐断'
    },
    more: [
      'Google OAuth2 一键连接与主流邮箱预设',
      '撤销发送、定时发送、规则与 S/MIME',
      '手机端活页列表与来源窗格打开',
      '窄列路径防溢出与窄窗 Esc 关菜单',
      '侧栏 Git 暂存数与 macOS 视频原生全屏',
      '本机运行时长请求不再 10 秒超时'
    ],
    cover: { chips: ['按账号通知与本地数据守卫', '全端升级 NSH 0.11.0 正式版'] },
    tagline: '交出去，离开，回来看结果。',
    cta: '下载 0.11.0', url: 'blackman99.github.io/deskfolk',
    fineRest: 'MIT 开源 · 用你自己的模型端点和 agent',
    finer: '界面按真实功能重绘'
  },
  en: {
    word: 'Deskfolk', from: '0.10.0', version: '0.11.0', count: '14 updates',
    platforms: {
      chips: [
        { icon: 'check', text: 'macOS', tail: 'signed and notarized' },
        { icon: 'check', text: 'Windows' },
        { icon: 'check', text: 'Linux', tail: 'preview' }
      ],
      fine: 'macOS 14 or later, signed and notarized · Windows and Linux packages unsigned',
      cover: 'macOS · Windows · Linux (preview) · signed and notarized on macOS · MIT',
      coverHead: 'Integrated Mail, Agent Mail Approvals & NSH 0.11',
      coverChips: ['Local-first Mail (Desktop + Phone E2EE)', 'Bot mail grants & send approval cards']
    },
    h: {
      mail: 'Local-first integrated mail, one click into chat',
      agent: 'Bots can use mail — every send waits for you',
      phone: 'Full E2EE mail on phone & live pages list',
      guard: 'Privacy guards, mail alerts & NSH 0.11.0',
      more: 'And more'
    },
    sub: {
      mail: 'Direct IMAP/SMTP & one-click Google OAuth2; unified inbox, S/MIME, 7 flags & FTS5 search',
      agent: 'Off by default, per-account grants; reading external mail gates commands & edits against injection',
      phone: 'Browse, search & reply over remote E2EE; reattach or close live pages right from your phone',
      guard: 'App-data guard shields tokens & mail cache; widening desktop dropdowns & Windows spellcheck'
    },
    bots: [
      { name: 'Arch', prev: 'Mail approval flow ready', time: '11:02', unread: 2 },
      { name: 'Copy', prev: '0.11.0 changelog finalized', time: '10:48' },
      { name: 'Review', prev: 'S/MIME & taint checks pass', time: '10:31' }
    ],
    search: 'Search', botsTab: 'Bots', section: 'Projects', workspace: 'Workspace', tools: 'Tools', settings: 'Settings',
    liveStrip: 'In progress', liveCount: '2', toolsUnread: 3,
    mail: {
      tabChat: 'Arch',
      tabMail: 'Mail',
      composeBtn: 'Compose',
      allInboxes: 'All Inboxes',
      accounts: [
        { name: 'Gmail · Work', count: 2, color: '#ea4335', letter: 'G' },
        { name: 'iCloud · Personal', count: 1, color: '#0284c7', letter: 'i' }
      ],
      views: [
        { icon: 'star', name: 'VIP', count: 1 },
        { icon: 'flag', name: 'Flagged', count: 2 },
        { icon: 'clock', name: 'Remind Me', count: 1 },
        { icon: 'send', name: 'Send Later', count: 0 }
      ],
      threads: [
        {
          from: 'Claire Lin · Partner',
          time: '10:54',
          subj: 'Re: 0.11.0 launch checklist & final agreement',
          snip: 'Attached the S/MIME signed copy — please confirm page 2 timeline…',
          unread: true,
          flag: '#dc2626',
          vip: true
        },
        {
          from: 'GitHub',
          time: '10:18',
          subj: '[deskfolk] Release workflow checks passed',
          snip: 'macOS notarization & Linux AppImage smoke passed.',
          unread: true,
          flag: '#2563eb'
        },
        {
          from: 'Marcus Zhou',
          time: 'Yesterday',
          subj: 'Wednesday product review agenda',
          snip: 'Put integrated mail and mobile live pages first on the docket.',
          unread: false,
          flag: null
        }
      ],
      readerFrom: 'Claire Lin <lin@partner.io>',
      readerTo: 'To: Me (Gmail · Work)',
      readerSubj: 'Re: 0.11.0 launch checklist & final agreement',
      smimeBadge: 'Valid S/MIME signature',
      privacyText: 'Remote images were blocked to protect your privacy.',
      privacyAction: 'Load Remote Images',
      readerBody: 'Attached is the signed final draft with the updated page 2 milestone dates and support window. If everything looks good, we are aligned for the Dec 29 release.',
      attachName: 'Deskfolk-0.11-Partner-Agreement.pdf',
      attachSize: '428 KB',
      replyBtn: 'Reply',
      flagBtn: 'Flag',
      remindBtn: 'Remind Me',
      quoteBtn: 'Quote in Chat',
      quotedToast: 'Inserted into active composer',
      quoteChip: 'Quoted mail: Re: 0.11.0 launch checklist & final agreement · External-mail guard active',
      projTitle: 'Integrated Mail Client',
      projGit: 'main · +2 0 ↑24'
    },
    agent: {
      tabTitle: 'Bot & Project Access · Approvals',
      accessTitle: 'Bot & Project Session Access',
      accessAccount: 'Gmail · Work (off by default)',
      grants: [
        { name: 'Read & search mail', desc: 'After external mail, commands & edits ask you first', on: true },
        { name: 'Draft & send mail', desc: 'Drafts, replies & attachments wait for your approval', on: true },
        { name: 'Organize & export attachments', desc: 'Read state, flags, archive, reminders', on: true },
        { name: 'Deletion & rules', desc: 'Permanent delete, rules, VIPs; asks every time', on: false }
      ],
      scopeLine: 'Scope: Copy & Arch only · Consultants & subagents excluded',
      pendingTitle: 'Mail actions waiting for you',
      pendingBadgeWait: 'Hash-checked · Pending',
      pendingBadgeDone: 'Approved · 30 s to undo',
      cardMeta: [
        { k: 'Requested by', v: 'Bot "Copy" · Reply draft' },
        { k: 'To', v: 'lin@partner.io' },
        { k: 'Attachment', v: 'release-notes-0.11.pdf (no hidden links)' },
        { k: 'Preview', v: 'Confirmed page 2 milestones — 0.11.0 ships today on schedule.' }
      ],
      approveBtn: 'Approve',
      rejectBtn: 'Reject',
      taintTitle: 'External-mail tainting active (anti-injection)',
      taintDesc: 'After reading or quoting outside mail, commands, file edits & fetches ask even under Auto / Allow all — including delegated Bots'
    },
    phone: {
      clock: '11:08',
      mailTitle: 'All Inboxes',
      mailSub: 'Remote E2EE · 3 unread',
      mailboxesBtn: 'Mailboxes',
      mailSearch: 'Search mail (from: is:unread)',
      threads: [
        { from: 'Claire Lin', time: '10:54', subj: 'Re: 0.11.0 launch checklist & agreement', badge: 'VIP · S/MIME', unread: true },
        { from: 'GitHub', time: '10:18', subj: '[deskfolk] Release checks passed', badge: 'Gmail', unread: true },
        { from: 'Apple Developer', time: '09:40', subj: 'Notarization succeeded for Deskfolk', badge: 'iCloud', unread: true }
      ],
      sheetTitle: 'Mailboxes',
      doneBtn: 'Done',
      sheetPrimary: ['All Inboxes (3)', 'VIP (1)', 'Flagged (2)', 'Remind Me (1)'],
      sheetAccounts: ['Gmail · Work (2)', 'iCloud · Personal (1)'],
      lpTitle: 'Live pages',
      lpSub: 'Reattach & closed (ADR 0120)',
      lpReattachHead: 'Reattach (2)',
      lpItems: [
        { title: '0.11.0 Release Checklist', from: 'From Arch', st: 'Live', live: true },
        { title: 'Weekly Mail & Tasks', from: 'From Copy', st: 'Updated 3m ago', live: true }
      ],
      lpClosedHead: 'Closed (1)',
      lpClosed: { title: 'IMAP Latency Benchmark', from: 'From Review', st: 'Reopen' },
      nav: ['Bots', 'Projects', 'Mail', 'Pages']
    },
    guard: {
      tabSec: 'Privacy, alerts & guards',
      tabNsh: 'NSH 0.11.0 & polish',
      cards: [
        {
          title: 'Per-account mail alerts & Gotify deep-links',
          badge: 'Quiet hours',
          badgeCls: 'brand',
          desc: 'Choose All new mail, VIP only, or Off per account; clicks jump straight to the thread, clear on read, and stay off the Dock badge'
        },
        {
          title: 'App-data guard protects API token & mail files',
          badge: 'All modes',
          badgeCls: 'ok',
          desc: 'Bots and project sessions cannot open Deskfolk’s API token, local mail cache, attachments, or S/MIME files — named commands refused'
        },
        {
          title: 'Isolated sync worker, offline CSP & mailto: handler',
          badge: 'Local-first',
          badgeCls: 'muted',
          desc: 'Dedicated --mail-sync worker & rebuildable mail.sqlite; zero-script HTML with dark view; macOS default handler for mailto: & .eml'
        }
      ],
      nshTitle: 'Upgraded to NSH 0.11.0 (from 0.10.0)',
      nshBadge: 'NSH 0.11.0',
      nshPoints: [
        'Desktop dropdowns now widen to fit their widest option without clipping',
        'Windows text fields gain spell correction (except search, name & command)'
      ],
      chipTitle: 'Narrow table chips trim folders, never overlap columns',
      chipBadge: 'Conversations',
      chipSample: '…_neighbors.go:33',
      chipMeta: 'Filename & line stay readable with full-path tooltips; Escape closes narrow-window bottom sheets',
      polishTitle: 'Staged Git count, composer shortcuts & native fullscreen',
      polishBadge: 'Workbench',
      polishMeta: 'Sidebar shows staged Git count; composer undo/redo & send_key; macOS AVPlayerView fullscreen; >10 s local API requests fixed'
    },
    more: [
      'One-click Google OAuth2 & major mail presets',
      'Undo send, Send later, rules & S/MIME',
      'Phone live pages list & source-pane open',
      'Narrow-column chips & Esc bottom-sheet close',
      'Staged Git count & macOS video fullscreen',
      'Local runtime requests past 10 s never cut off'
    ],
    cover: { chips: ['Mail alerts & app-data guard', 'Upgraded to NSH 0.11.0 release'] },
    tagline: 'Hand it off. Walk away. Return to results.',
    cta: 'Download 0.11.0', url: 'blackman99.github.io/deskfolk',
    fineRest: 'MIT open source · your own model endpoints and agents',
    finer: 'Screens redrawn from the real app'
  }
};
