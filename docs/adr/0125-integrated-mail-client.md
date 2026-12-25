# 内置邮箱子系统（直连协议、系统默认接管与渐进安全协作） / Integrated mail client (direct protocols, default mail handler, and staged Bot access)

Status: accepted 2026-12-23 (Phase 0 verified; implementation live; Decision 5 Bot/project-session access amended by [ADR 0126](0126-mail-tools-for-bots-and-project-sessions.md)). Builds on [ADR 0034](0034-one-keychain-entry.md) (bundled Keychain credentials), [ADR 0065](0065-bots-read-this-machines-records.md) (isolated `--query-data` child and table deny-list), [ADR 0072](0072-built-in-connectors.md) (built-in provider presets), [ADR 0092](0092-permission-modes.md) (permission modes), and [ADR 0120](0120-live-pages.md) (strict offline CSP isolated HTML rendering).

2026-12-23 你提出在 Deskfolk 内接管系统邮箱的全部功能、同步在应用内显示，并支持单独连接使用者自己的邮箱。本 ADR 确定该子系统的架构边界、安全模型与分期实现方案。

On 2026-12-23 you asked Deskfolk to take over all features of the system email client, display synced mail in-app, and allow standalone connection to personal email accounts. This ADR fixes the architecture, security model, and phased rollout.

## 决定 / Decisions

1. **直连邮件服务器 + 默认邮件程序，不操控 Apple Mail / Direct server protocols + default mail app, never bridging Apple Mail.**
   - 所有在线邮箱通过 IMAP / SMTP（支持密码/授权码与 OAuth 2.0 XOAUTH2，传输层抽象预留 JMAP）直接与服务器双向同步；Deskfolk 注册为系统默认邮件程序，接管 `mailto:` 与 `.eml` 打开，并修正应用内已有 `mailto:` 链接调用以避免回环。
   - **不桥接 AppleScript / JXA，不读取 `~/Library/Mail`，不申请 macOS Full Disk Access 或 Apple Events 权限**：macOS 隐私授权可被子进程继承，而 Bot 的 shell 与本机 Agent 均在守护进程子进程树内，申请此类权限会导致隐私授权外溢。原 Apple Mail 中的本地邮件通过用户主动导入 `.mbox` / `.eml` 承接。

2. **统一账号模型与认证 / One account model, password and OAuth2.**
   - 协议包内置主流服务商预设（iCloud、QQ、163/126 含 RFC 2971 `ID` 握手、企业邮、Gmail、Outlook.com / Microsoft 365、Fastmail、自定义 IMAP/SMTP）。
   - Outlook / Microsoft 365 与 Gmail 支持系统浏览器 + 本机回环 + PKCE 的 OAuth 2.0 登录（同时保留用户自定义 Client ID 高级项与 Gmail 2FA 应用密码）。
   - 密码、OAuth Refresh Token、S/MIME 私钥口令均经 [secrets.ts](../../apps/daemon/src/secrets.ts) 存入钥匙串（命名空间 `mail-auth:<accountId>`、`mail-smime:<certId>`，同步登记至 `credentials.ts`、`events.ts` 与 `local-api.ts`）；Access Token 仅驻留内存。

3. **独立同步子进程与双库隔离 / Dedicated `--mail-sync` worker and split SQLite stores.**
   - 参照 `--query-data`，守护进程以 `process.execPath --mail-sync` 启动独立子进程执行网络 I/O、MIME 解析、HTML 清洗、S/MIME 密码学处理、规则执行与索引更新；凭据仅通过 `stdin` IPC 下发，不进 argv 或环境变量。
   - **主库**仅存不可丢失的状态：账号、签名、VIP、智能邮箱、规则、稍后提醒、屏蔽名单、S/MIME 证书元数据、发件箱（含撤销发送与定时发送）及离线写操作队列 `mail_pending_ops`（保证 HTTP 写接口同步返回与请求回执事务一致）。主库所有 `mail_*` 表加入 `data-query/guard.ts` 拒绝前缀。
   - **`mail.sqlite`** 独立存放可重建缓存（文件夹、邮件头、线程、清洗后正文、附件元数据、FTS5 trigram 索引），附件按需落盘数据目录 `mail-cache/`，不自动进 Bot 共享工作区。
   - 发送状态机引入 `undo_wait`、`scheduled`、`ambiguous_verify`：提交后断网绝不自动重发，而是按稳定 `Message-ID` 核对已发送目录。

4. **全功能对齐与零追踪隔离渲染 / Apple Mail feature parity and zero-tracking HTML isolation.**
   - 涵盖多账号统一视图、会话线程、7 色旗标（兼容 Apple Mail IMAP `$MailFlagBit0..2` 位）、VIP、声明式 AST 智能邮箱与规则引擎（防环日志）、撤销发送、定时发送、稍后提醒、静音线程、阻止发件人、S/MIME 签名与加密（通过 `openssl cms` 实现零额外 npm 依赖的真 CMS 互通）、`.mbox`/`.eml` 导入导出，以及中文友好混合搜索（3 码点以上走 FTS5 trigram，1–2 字走有界游标扫描）。
   - HTML 邮件绝不使用共享 Cookie 的通用 `native/web`，而是复用收紧版隔离 WebView（`incognito` + `javaScriptEnabled={false}` + 第 0 字节注入无 `script-src` 的严格离线 CSP + `allowNavigation={[]}` + 剥离 `meta refresh`）；默认屏蔽全部远程图片，用户显式允许后由子进程经防 SSRF 代理去 Cookie 代取。

5. **桌面工作台、手机端与 Bot 渐进安全边界 / Workbench panes, remote PWA, and staged Bot safety.**
   - 桌面工作台新增单例 `mail` 窗格与可多开的 `mail-compose` 窗格（标签参数只存 ID，不落盘主题或地址），入口在「工具」菜单与窗格 `+` 菜单；设置新增「邮箱」页；Dock 角标默认不计邮件未读。
   - 手机端按 Remote E2EE 白名单提供完整邮件功能（统一视图/多文件夹/智能邮箱、搜索筛选、沙箱无脚本 HTML 阅读、附件下载与 `.eml` 导出、写信/回复/转发/定时发送/撤销发送、7 色旗标、VIP、稍后提醒、规则、S/MIME、引用进对话及邮箱设置管理；桌面本机回环浏览器 OAuth 与系统默认程序注册仍保留桌面端）；Web Push 严守无明文发件人/主题。
   - Bot 协作按风险渐进开放：先支持用户手动「引用邮件到输入框」；按账号显式授权后方开放只读与写草稿工具；新增 `external_send` 权限类别（`read_only` 拒绝，其余含 `allow_all` 一律弹一次性批准卡且无「以后都直接干」）；一轮读过邮件正文后对后续 `shell`/写文件自动降权为先问，防 Prompt Injection；不通过 MCP 暴露邮件工具。

## 补记 / Addendum (2026-12-28)

- **应用自己的令牌和邮件，Agent 打不开 / The app's own token and mail are shut to agents.** `local-api.json`、`mail.sqlite*`、`mail-cache/`、`mail-smime/`、`dev-remote/`，以及整个数据目录本身，三处决策点（`claude-code/policy.ts`、`engine/agent/policy.ts`、`workspace-tools.ts`）在任何权限模式下都拒绝；规则在 `engine/agent/app-data-guard.ts`。同目录的日志、`state.sqlite` 和 `inbox/` 要写出完整路径才能读。
  - 命令按文本里写出的路径判断，和 Agent 凭据的规则一样：`cd` 到上一层、更高处的通配、程序自己拼的路径认不出来。它提高门槛，不是沙箱。
  - 主库的 `mail_*` 表（草稿和发件箱的正文）在 `state.sqlite` 里，`query_data` 拒绝这些表，直接用 `sqlite3` 仍读得到。
- **HTML 转文字宁可多留 / HTML to text keeps what it is unsure of.** 只有 HTML 的邮件，列表摘要、搜索和给 Agent 的正文都来自 `mail/html-text.ts`：发件人藏起来的文字去掉，`overflow:hidden`、排版表格的 `font-size:0`、没有闭合的元素不算藏。一遍扫完，不随嵌套变慢。
- **发不发得出去说清楚 / A send never quietly loses a file.** 附件不在了或内容变了，这封信停在失败，不会少着附件发出去；结果不明的信只有你自己按「发送」才会重发。

## Phase 0 实测记录 / Phase 0 spike verification (2026-12-23)

- **`mail.sqlite` FTS5 trigram 基准（Bun 1.4.2）**：写入并索引 50,000 封含中文内容邮件耗时 **1.31 s**；3+ 字中文 FTS5 查询耗时 **0.51 ms**；2 字中文短词扫描耗时 **6.16 ms**。
- **零依赖 S/MIME（OpenSSL CMS）**：实测 PKCS#12 (`.p12`) 生成与读取、`multipart/signed` SHA-256 签名与验签、`application/pkcs7-mime` AES-256 加密与解密往返完整通过，支持 UTF-8 中文正文，无需引入第三方 JS 加密依赖。
- **零依赖网络与编码**：Bun 1.4.2 原生提供 `node:tls`、`node:net` 及 `TextDecoder("gb18030")`，支持自研精简 IMAP4rev1 / SMTP / MIME 引擎并兼容 `bun build --compile` 单文件打包，规避第三方库（如 `imapflow` / `pino`）在单文件编译下的兼容性风险。
