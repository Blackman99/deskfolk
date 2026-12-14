# 项目会话里的 OpenCode 和 ZCode / OpenCode and ZCode in project sessions

Status: implemented 2026-12-14. Builds on [ADR 0095](0095-project-sessions.md) (project sessions), [ADR 0079](0079-local-agents.md) (local agents), [ADR 0111](0111-antigravity-in-project-sessions.md) (Antigravity), [ADR 0115](0115-grok-in-project-sessions.md) (Grok) and [ADR 0116](0116-consultants-in-project-sessions.md) (consultants).

2026-12-14 你说「项目会话也要支持 opencode 以及 zcode 对话，只要本机装了的就要支持」。Bot 早就能跑 OpenCode（`opencode acp`）和 ZCode（`zcode-acp`，ADR 0079），项目会话还只有 Claude Code、Codex、Antigravity 和 Grok。动手前确认了四条边界：ZCode 沿用 Bot 现有配置（`zcode-acp`，无参数，最小诚实能力集，本机未装仅用假 ACP 验证）；本轮只支持这两个内置 Agent，不动自定义 `custom` ACP；OpenCode 实测用本机已登录的 DeepSeek；OpenCode 报出的花费计入每日上限，且 Bot 侧 OpenCode 回合结束后也调 `session/delete` 清理临时会话。

On 2026-12-14 you asked for project sessions to support OpenCode and ZCode as well, offered whenever installed on the computer. Bots had run OpenCode (`opencode acp`) and ZCode (`zcode-acp`, ADR 0079); project sessions had Claude Code, Codex, Antigravity and Grok only. Four boundaries were agreed before building: ZCode follows the Bots' setup (`zcode-acp`, no extra arguments, minimal honest caps, tested against a fake ACP agent only since it is not installed here); only the two built-in agents, not custom ACP agents; live OpenCode checks on your signed-in DeepSeek model; OpenCode's reported spend counts toward the daily cap, and Bot turns on OpenCode also call `session/delete` when done.

## 实测（OpenCode 2.5.1，这台 Mac，`deepseek/deepseek-flash`）/ Measured (OpenCode 2.5.1, this Mac, `deepseek/deepseek-flash`)

- `initialize`：`loadSession: true`、`mcpCapabilities: { http: true, sse: false }`、`promptCapabilities: { embeddedContext: true, image: true }`、`sessionCapabilities` 有 `additionalDirectories`、`close`、`delete`、`fork`、`list`、`resume`；`_meta["opencode/child-session-updates"]: true`；`_meta.steering.supported: true`。
- **权限覆盖**：在项目 `opencode.json` 同时写 V1/V2 顶层 `allow` 及 `agent.build` `allow` 的情况下，启动时经 `OPENCODE_CONFIG_CONTENT` 同时注入 V1 `permission` 和 V2 `permissions`（顶层加 `build`/`plan`/`explore`/`general`）设为 `"ask"`，能 100% 覆盖项目配置，`write`、`shell`、`subagent` 与子会话调用全部先发 `session/request_permission`；`OPENCODE_PERMISSION` 在 2.5.1 上无效。
- **拒绝即取消**：选 `reject_once` 后整轮以 `stopReason: "cancelled"` 结束，即使注入 `experimental.continue_loop_on_deny: true` 也一样。
- **配置选项**：`session/set_model` 返回 `-32601 Method not found`；模型（`model`）、思考等级（`effort`，随模型变化，例如 `deepseek/deepseek-flash` 有 `none`/`low`/`high`/`max`/`default`）与模式（`mode`：`build`/`plan`）全部走 `session/set_config_option`。
- **MCP 挂载**：在 `OPENCODE_CONFIG_CONTENT` 的 `mcp.deskfolk` 中配置 `type: "local"`、`command`、`environment` 与 `codemode: false` 时，应用工具直接以 `deskfolk_consult`、`deskfolk_describe_page`、`deskfolk_show_page` 暴露并单独请求权限，不经 Code Mode `execute`。
- **计划模式**：切到 `mode: "plan"` 后，OpenCode 将计划写入 `~/.opencode/plan/<name>.md`。
- **子会话**：`subagent` 派生子会话后父轮即返回 `end_turn`，子会话继续在后台运行，其更新和权限请求挂在父 `sessionId` 下并带 `_meta["opencode/child-session"]`；子会话结束后 OpenCode 自动开启后续回复把结果流回父会话。`session/list` 中子会话带 `_meta["opencode/child-session"]`，且对父会话调用 `session/delete` 会连子会话一并删除（从 `homedir()` 调用亦生效）。
- **花费**：`usage_update.cost.amount` 跨新进程 `session/resume` 累计，但在 `session/fork` 后的新会话从 0 起算；`PromptResponse.usage` 提供单轮精确 token。
- **`/` 命令**：`available_commands_update` 返回约 50 条命令，其中 `goal` 与 `automation` 会安排跨轮次持续运行的任务。
- **隔离运行时实机验收**（真 OpenCode 2.5.1，`deepseek/deepseek-flash`）：探测、建会话、首轮回复 + 花费/上下文记录、第二轮新进程 `resume` 记住暗号并只记花费增量、先问模式下批准建文件与拒绝拦文件、`/` 列表含 `compact` 且藏掉 `goal`/`automation`、任务地图回放、删会话清理全部通过。

## 决定 / Decisions

1. **项目会话新增 `opencode` 与 `zcode` / `PROJECT_AGENTS` adds `opencode` and `zcode`.**
   - `opencode` caps：`plan: true`、`commands: true`、`accounts: false`、`importable: true`、`branches: true`、`replay: true`、`tasks: true`、`stopsTask: false`、`asksFirst: true`。
   - `zcode` caps：`commands: true`，其余八项皆为 `false`（`asksFirst: false`）。
   - 本机安装过滤：UI 与 `POST /v1/project-sessions` 沿用「只显示并允许本机已安装的 Agent」规则；ZCode 额外要求状态探测的 `error` 为空（`initialize` 握手成功），避免把不兼容或未响应的 `zcode-acp` 放进新建面板。
   - 未知 `project_agent` 防护：数据库里 `project_agent` 为 `NULL` 仍按历史 Claude Code 行处理，但非空且不认识的值不再静默回落到 `claude_code`（`projectOf` 返回 `null`）。

2. **profile 驱动的通用 ACP 项目会话 runner / Shared profile-driven ACP project runner.** 新建 `project-runner-acp.ts`，由 `OPENCODE_PROJECT_PROFILE` 与 `ZCODE_PROJECT_PROFILE` 驱动，复用 `project-acp.ts` 及 `drivers/acp.ts` 的辅助函数；不动既有的 `project-runner-agy.ts` 与 `project-runner-grok.ts`。OpenCode 的未问调用安全网在调用结束时检查（它先报 `in_progress` 再问权限），ZCode 在开始时检查。

3. **OpenCode 权限、MCP、计划与子会话 / OpenCode permissions, MCP, plan mode and subagents.**
   - 每次启动经 `OPENCODE_CONFIG_CONTENT` 注入 V1+V2 全量 `"ask"`（覆盖 `build`/`plan`/`explore`/`general` 及动态发现的自定义子代理名）；用户会话同时注入 `mcp.deskfolk`（`codemode: false`），参谋会话不挂 MCP 且拒 `execute`（关闭 Code Mode / `fetch`）。
   - `deskfolk_consult`、`deskfolk_describe_page`、`deskfolk_show_page` 仅在主用户会话放行，子会话与参谋均拒。
   - 权限被拒导致 `stopReason: "cancelled"` 时与用户按 Stop 区分：写出拦截原因并正常收尾；参谋开场白提示「改文件或跑命令会让这次请教停下」。
   - 计划模式下仅放行写入 `~/.opencode/plan/` 并捕获内容，轮末出计划审批卡；批准后关计划模式（切回 `build`）并继续执行。计划文件夹与 OpenCode 的非凭据子目录（`skills`/`agents`/`plugins`/`commands`/`tool-output`）列为 `openDirs`，登录与配置文件照旧关着。
   - 带 `_meta["opencode/child-session"]` 的更新与用量绝不混入主会话正文或覆盖主会话上下文；父轮结束时若有后台子会话，运行保持打开并标作空闲，继续处理子会话权限并在 OpenCode 后续摘要安静后贴出收尾。
   - `/` 列表过滤 `goal` 与 `automation`；直接输入时写出原因，不发送。

4. **花费增量记账与会话清理 / Cumulative spend delta and session cleanup.**
   - `sessions` 新增 `project_cost_baseline` 列（`{ session, ticks }`），`recordProjectCumulativeSpend` 在单事务内按 `max(0, totalTicks - baseline)` 写入 `spend.cost_usd_ticks`（计入每日上限）并推进基线；会话 id 变化（新开、fork、清空）自动归零。
   - 删除或清空 OpenCode 项目会话（非未分支的终端原会话）以及 Bot 的 OpenCode 回合结束后（`drivers/profiles.ts` 的 `discard`），经短命 `opencode acp` 在 `homedir()` 调 `session/delete` 一并清理父子会话。

5. **ZCode 最小诚实能力集 / ZCode minimal honest caps.** 握手不声明 `elicitation.form`（避免社区桥把工具批准变成表单绕过规则）；要求 `resume` 或 `load`；若 `promptCapabilities.image` 为假则将图片降级为附件提示；首次会话从 `configOptions` 发现模型后写回 `noteAgentModels`。凭据目录补上 `~/.config/zcode-acp`。

## 取舍与未做 / Trade-offs and deferred

- **ZCode 未实机验证**：本机未安装 `zcode-acp`，仅通过假 ACP 夹具测试。
- **OpenCode 思考等级（`effort`）暂未接入**：2.5.1 的 `configOptions` 按模型返回 `effort`（含 `none`），而当前 `AGENT_KINDS.opencode.efforts` 为空且全应用 `isAgentEffort` 共用静态档位表；本轮保持不动（可通过模型名传参或后续单独扩展动态思考档）。
- **OpenCode 后台子会话不能单独停**：`stopsTask: false`，需通过 Stop 结束整轮。

## 实现 / Implementation

协议：`packages/protocol/src/project-sessions.ts`（`PROJECT_AGENTS`、`PROJECT_AGENT_CAPS`）。守护进程：`project-runner-acp.ts`、`agents/opencode-acp.ts`、`agents/opencode-sessions.ts`、`agents/opencode-replay.ts`、`project-runners.ts`、`agents/agent-sessions.ts`、`store/project-sessions.ts`（`project_cost_baseline`、`recordProjectCumulativeSpend`、`AGENT_NAMES`、未知 agent 防护）、`store/sessions.ts`、`store/index.ts`、`local-api/types.ts`、`local-api.ts`、`local-api/routes/project-sessions.ts`、`project-consult.ts`、`engine/agent/drivers/profiles.ts`（Bot `discard`）、`engine/agent/credentials.ts`（`.config/zcode-acp`）、`fixtures/agents/fake-opencode.ts`、`project-sessions-opencode-zcode.test.ts`。界面：`apps/desktop-nsh/app/src/m/sidebar/project-groups.ts`、`project-groups.test.ts`、`apps/desktop-nsh/app/src/m/copy/project.ts`。
