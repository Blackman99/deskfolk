# Bot 与项目会话接入完整邮件工具（分端授权、读信安全优先与白名单免确认发信） / Full mail tools for Bots and project sessions (per-surface grants, read-first security, and allowlisted auto-send)

Status: accepted 2026-12-25. Amends Decision 5 of [ADR 0125](0125-integrated-mail-client.md) (lifts the blanket ban on exposing mail tools over Deskfolk's internal project-session MCP bridge and permits explicit per-account opt-in auto-send with allowlist/quota/taint guardrails). Builds on [ADR 0092](0092-permission-modes.md) (permission modes), [ADR 0116](0116-consultants-in-project-sessions.md) (project-session `deskfolk` bridge), and [ADR 0120](0120-live-pages.md) (shared Bot + project-session tool core).

## 背景 / Context

2026-12-25 用户提出希望 Bot 和项目会话（含本机 Agent 与纯 API 模型端点）接入内置邮箱子系统的完整邮件管理与发送能力，同时明确三项核心原则：
1. **允许开启免逐封确认发信，但读邮件安全第一**；
2. **按账号分端授权（默认关闭）**，在「设置 › 邮箱」里分别管理 Bot 与项目会话的权限与范围；
3. **凭据级操作保持 UI 独占**（增删账号、OAuth 登录、导入 `.p12` 私钥/口令、加载远程图片、信任证书仍仅在设置页操作），其余完整邮件管理与发送全部开放给授权会话。

## 决定 / Decisions

1. **前置安全加固（Phase 0，先于工具开放） / Pre-tool security hardening.**
   - 保护 Deskfolk 自身数据目录敏感条目（`local-api.json`、`mail.sqlite*`、`mail-cache/`、`mail-smime/`、`dev-remote/`），在 `app-data-guard.ts`、`credentials.ts`、`workspace-tools.ts` 中硬拒绝文件/软链/shell 读取，同时保留 `<dataDir>/inbox/`（用户附件）与开发者只读检查 `state.sqlite`。
   - `mime.ts` 与 `smtp-client.ts` 严格拒绝收件地址及协议头中的 `\r`/`\n`/`\0`/`<`/`>`，杜绝 SMTP 与 RFC 5322 头注入；`stripHtmlToText` 剥离隐藏 CSS（`display:none`、`visibility:hidden`、`opacity:0`、`font-size:0`、`hidden`）、HTML 注释与零宽/双向控制字符。
   - `mail-outbox.ts` 禁止 `reschedule` 接受 `draft` 态、禁止 `retry` 盲目重试 `ambiguous_verify`；`worker.ts` 发信时任何声明附件缺失或 SHA-256 不匹配一律永久失败（绝不静默丢弃）；`cache-db.ts` 重拉正文幂等替换附件并清理孤儿文件；`tool-results.ts` 对 `mail_*` 启用 `noSpillover: true`，杜绝原始邮件落盘进共享工作区 `tool-results/`。

2. **独立分端授权表 `mail_agent_grants` 与手机端只紧不松 / Separate `mail_agent_grants` table and tighten-only mobile E2EE.**
   - 新建 `mail_agent_grants(account_id, surface)`（不重建 `mail_accounts`，避免 `ON DELETE CASCADE` 误伤子表），一次性幂等回填旧 `bot_access` 列。
   - 每个账号分别配置 `bot` 与 `project` 两端的能力位（`can_read` / `can_compose` / `can_organize` / `can_manage`）、作用域（`scope_mode = 'selected' | 'all'` + `scope_ids`：指定 Bot ID 或项目目录规范路径，**默认关闭且空列表等于无权限**）、免确认开关与收件人白名单/每小时额度、以及 `allow_ungated_agents`。
   - 手机端（Remote E2EE）仅允许**收紧或撤销**授权，禁止通过手机端放宽权限、扩大范围、向白名单新增地址或开启免确认/无前置拦截 Agent 读信。

3. **8 个按风险分级的共享工具 / Eight risk-stratified shared tools.**
   - 由 `apps/daemon/src/mail-tools/` 与 `apps/daemon/src/mail/service.ts` 提供统一内核，同时接进 Bot（API 端点与本机 Agent 驱动的 Bot）和全部 6 类项目会话 Runner（通过 `project-consult.ts` 的 `deskfolk` 桥与 `project-api-tools.ts`）；**参谋（consultant）与 Claude Code 子代理永不获得邮件工具**；无授权账号时整组工具不出现（零上下文开销）。
   - 只读：`mail_overview`（不触发污染）、`mail_search`（触发污染）、`mail_read`（触发污染）；可逆写：`mail_draft`、`mail_organize`、`mail_save_attachment`（触发污染）；高危：`mail_send`、`mail_manage`（一律每次弹卡，且跨账号全局项如 VIP/屏蔽/智能邮箱在卡片中显式标明全局影响）。

4. **读信安全第一（动态污染降权 + 无前置拦截 Agent 默认禁读） / Read-first prompt-injection defense.**
   - 读外部邮件、搜索邮件、导出附件、读取隔离附件目录、或手动「引用邮件到对话」均立即触发污染标记：Bot 按轮次生效并向其唤醒的下游 Bot 消息传播；项目会话按 `sessionId` 持久生效直到清空/删除。
   - 一旦污染，所有项目会话 Runner 与 Bot 动态读取有效权限模式，将 `auto` **与 `allow_all`** 均降级为 `ask_first`，同时对跨轮持久化写入（`remember`/技能/日程/提示词）与非只读外部 MCP 弹卡把关。
   - Antigravity 与 ZCode 因无法在自身命令执行前拦截，**默认禁止读信**（仅可按授权使用概览/草稿/发信），须由用户在对应账号显式勾选 `allow_ungated_agents`（附风险提示）后放开。

5. **双向附件隔离 / Bidirectional attachment isolation.**
   - **发出（`attach_file`）**：仅收工作区/项目目录内真实普通文件（拒绝出逃软链、`.env*`/私钥/`.ssh`/Agent 凭据/数据目录），挂载时即复制不可变快照并记 SHA-256；发送前强制核对快照哈希。
   - **存下（`mail_save_attachment`）**：固定落盘至 `<workDir>/mail-attachments/<msgId>/` 或 `<projectDir>/.deskfolk/mail/<msgId>/`（自动写 `*` 到 `.gitignore`），清洗文件名并强制加序号前缀防覆盖 `AGENTS.md`/`CLAUDE.md`，权限 `0600` 并附 macOS quarantine 属性。

6. **内容哈希持久化审批 + 白名单免确认发信 / Content-hashed durable approvals & allowlisted auto-send.**
   - 需审批的 `mail_send` / `mail_manage` 写入 `mail_action_requests` 并绑定 `content_sha256`。审批期间草稿一旦被修改或删除，所有待决请求自动标为 `invalidated`（防 TOCTOU）。项目会话工具在守护进程内短等审批卡（90 秒），超时后平滑返回 `pending_approval` 与 `request_id`，留在「设置 › 邮箱」待用户随时确认。项目审批接口支持 `approval_id` 校验防多端误批，ACP Runner 升级为 FIFO 审批队列。
   - 免逐封确认发信取最严规则：仅当未处只读/计划模式/停住、权限非 `ask_first`、账号已开 `send_without_card`、**全部收件人**命中白名单（禁止公共邮箱域整域通配）、未超每小时额度、非回复自动/邮件列表邮件、且「未污染或（无附件且非转发）」时才免卡直发，并**强制保留 ≥ 30 秒撤销发送窗口**。
