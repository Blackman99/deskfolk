# 项目会话里的模型端点（DeepSeek 等纯 API 模型） / Model endpoints in project sessions (DeepSeek and API-only models)

Status: implemented 2026-12-14. Builds on [ADR 0095](0095-project-sessions.md) (project sessions), [ADR 0066](0066-anthropic-format-endpoints.md) (Anthropic-format endpoints), [ADR 0068](0068-compacting-a-long-turn.md) (compaction), [ADR 0072](0072-built-in-connectors.md) (built-in connectors), [ADR 0088](0088-a-daily-spend-cap.md) (daily spend cap), [ADR 0092](0092-permission-modes.md) (permission modes), and [ADR 0116](0116-consultants-in-project-sessions.md) (consultants).

2026-12-14 你问「项目会话要怎么支持接入 deepseek 这种只有 API 的工具」，并批准了方案 1：直接在项目会话与参谋中新增内置的「模型端点（`endpoint`）」Runner，复用应用现有的模型端点体系（`providers` + `completions.ts`）、权限策略（`decideAction`）与运行时外壳（`agent_runs`、`ToolFrame`、`QuestionDesk`、`ConsultDesk`、花费账本），使 DeepSeek 及所有已配置端点无需额外安装第三方 CLI 即可运行项目会话与只读参谋。

On 2026-12-14 you asked how project sessions should support API-only models such as DeepSeek, and approved Option 1: adding a built-in Model Endpoint (`endpoint`) runner for project sessions and consultants, reusing Deskfolk's existing endpoints (`providers` + `completions.ts`), permission policy (`decideAction`), and runtime shell (`agent_runs`, `ToolFrame`, `QuestionDesk`, `ConsultDesk`, spend ledger) so DeepSeek and any configured API endpoint can run project sessions and read-only consultants with no third-party agent CLI.

## 决定 / Decisions

1. **协议与数据模型 / Protocol and schema.**
   - `PROJECT_AGENTS` 新增 `"endpoint"`（排在 `opencode` / `zcode` 之后），并拆出 `LocalProjectAgent = Exclude<ProjectAgent, "endpoint">`，把本机 CLI 耦合收敛在类型边界内；同时新增 `isProjectEffort`（本机 Agent 校验 `isAgentEffort`，`endpoint` 校验 `isThinkingLevel`）与 `projectAgentCaps`（对未知未来 `ProjectAgent` 做安全兜底，避免旧客户端/手机端崩溃）。
   - `PROJECT_AGENT_CAPS.endpoint`：`{ plan: true, commands: true, accounts: false, importable: false, branches: false, replay: true, tasks: false, stopsTask: false, asksFirst: true }`。
   - `sessions` 表新增 `project_provider_id TEXT`（不复用 `project_config_dir`）；新建 `project_api_messages` 表（独立迁移 `store/project-api-migration.ts`，并列入 `data-query/guard.ts` 的 `DENIED_TABLES`，对 Bot 数据查询不可见），按 `epoch` 与 `seq` 持久化每跳的 `user`/`assistant`/`tool`/`summary` 记录、reasoning carry、地点与权限决定。清空历史与删除会话在事务中同步清理。

2. **补全层 DeepSeek / 纯 API 兼容增强 / Completion-layer compatibility for DeepSeek and OpenAI-format reasoning.**
   - 扩展 `ReplyCarry` 支持 `{ kind: "openai_reasoning", key, reasoning }`：`completions/sse.ts` 累积 `delta.reasoning_content` 并写入 `carry`，`completions/wire.ts` 的 `toApiMessages` 在 `baseUrl + model` 一致时把 `reasoning_content` 原样带回 assistant 消息，防止 DeepSeek thinking + tool-call 返回 400；切换模型时自动丢弃。
   - `mapUsage` 的 `cached_tokens` 增加对 DeepSeek 顶层 `prompt_cache_hit_tokens` 的兜底读取。
   - OpenAI 兼容端点增加 `openaiThinkingFields` / `refitOpenAiThinking`（仿 Anthropic 的 `forms.think`）：DeepSeek 关闭思考发 `{ thinking: { type: "disabled" } }`，收到 `reasoning_effort` 的 400 时自动降级并记忆端点形态。这些补全层能力同样惠及所有 OpenAI 兼容端点上的 Bot。

3. **项目目录工具集、循环健壮性与权限 / Project toolset, loop resilience, and permissions.**
   - `project-api-tools.ts` 提供以 `project_dir` 为根的精简编程工具集：`read_file`（支持 `offset`/`limit` 行切片）、`edit_file`（唯一匹配 + `fileEtag` 乐观并发 `atomicWrite`）、`write_file`、`delete_file`、`list_dir`、`glob`、`grep`、`shell`（前台进程组 + 超时 + 输出流 + `recordLiveProc`）、`ask_user`（接入 `QuestionDesk`）、`consult` / `describe_page` / `show_page`（进程内直调 `ConsultMount.bridge`）。
   - 每次调用经 `decideAction` 按应用权限模式判定（只读/改动先问/自动/全部允许），叠加 `asksKeychainForSecret` 保护本机凭据目录与应用钥匙串。参谋会话强制只暴露只读工具（不含 `shell`、写工具与 `consult`）。
   - 对齐 Bot 循环：不设每轮硬跳数上限；每跳通过 `hopLimits` 发送 `max_tokens`（目录未填时默认 32,768）与流式时间上限；处理输出截断（`finish_reason: "length"` 含工具参数截断，续写一次，连续两次截断则失败）、空回复（提示一次，仍空则失败）及 `replyFailure` 复读/拒答重试；未选思考等级时按 `pickThinkingLevel("coding", supported)` 选用编程默认档位（不会默认关闭思考）。

4. **系统提示词、中断修补、压缩与花费上限 / System prompt, interruption recovery, compaction, and daily spend cap.**
   - 系统提示词自动读取项目根目录 `AGENTS.md`（存在时注入，32 KiB 截断上限；不存在时回退尝试 `CLAUDE.md`）。
   - Stop 或守护进程重启后，下一轮开始前通过 `patchDanglingProjectToolCalls` 自动给悬空的 `tool_calls` 补写中断结果，并保留已吐出的半截正文，避免后续请求因悬空 `tool_call_id` 报错。
   - 内置 `/compact`（复用 `compaction.ts` 纯函数把早期消息压缩到新 `epoch`，旧 `epoch` 留给回放）与 `/clear`（推进 `epoch` 并重置 `project_context`），并在接近模型 `context_window` 或遇到 `context_full` 时自动压缩。
   - 每跳按真实 `providerId` 记入花费账本（`purpose: "project"`），不传 `estimatedCostUsdTicks: null` 以启用单价估算；并在每跳边界检查每日花费上限，超限时停下本轮（注意：仅模型端点项目会话受每日上限拦截，本机 Agent 项目会话只计入账本、不受上限阻断）。

5. **任务地图回放、参谋、与 OpenCode 并存及远程手机端 / Task-map replay, consultants, coexistence with OpenCode, and phone relay.**
   - 实时经 `frameOf` + `placeOfCall` 发送 `ToolFrame`，回放 `GET /v1/project-sessions/:id/replay` 经 `readEndpointReplay` 从 `project_api_messages` 重建，保证实时与回放一致。
   - `CONSULT_TOOL_SPEC`、`ConsultMember` 与 `consultBrief` 新增 `provider_id` 支持；桌面端与手机端级联选择器复用 `endpointProjectTuneTree`（`端点 → 模型 → 思考等级`），侧栏/顶栏/标签/参谋徽章自动展示内置连接器厂商 logo（如 DeepSeek）与端点名。
   - 与 [ADR 0123](0123-opencode-and-zcode-in-project-sessions.md) 并存说明：用户既可通过 OpenCode 接 DeepSeek（复用 OpenCode 自己的 CLI、计划模式、子代理与终端导入），也可通过内置模型端点直接接 DeepSeek（零外部 CLI 依赖、复用 Deskfolk 设置里的端点/Key/花费上限与原生只读参谋）。
   - `apps/daemon/src/remote/routes.ts` 白名单放行 `provider_id` 及端点思考等级（`none`/`minimal` 等）。

## 一期取舍与验证边界 / Phase 1 trade-offs and verification

- **计划模式（`plan: true`）**：计划模式下只开放只读工具与 `submit_plan`（并硬拦截任何写文件和 `shell` 调用）；调用 `submit_plan` 或计划轮次直接给出 Markdown 方案时弹出标准计划审批卡（`PLAN_APPROVAL_KIND`），批准后关闭计划模式并原地开始实现，卡等待时发话直接进入修订，「接着改」保持计划模式。
- **不做后台 shell/子代理（`tasks: false`, `stopsTask: false`）**：聚焦单线稳定闭环，留作二期扩展。
- **不做终端导入与多账号（`importable: false`, `branches: false`, `accounts: false`）**：由「端点」取代「账号」维度。
- **视觉能力按目录项判定**：`input_image === false` 的模型自动把图片附件降级为路径文本；未标 `false` 的模型（含支持视觉的新型号）正常发图。
- **验证边界**：当前自动化测试覆盖本地假 SSE 服务端与无头桌面 UI 流程（含多跳 `reasoning_content` 回传、估算花费触发每日上限、截断续写、空回复提示、审批与 Stop 修补、`/compact`、`/clear` 与只读参谋）；真实 DeepSeek 在线 API 探测（如中途切换思考开关对历史无 `reasoning_content` 工具行的行为）留待有真实 Key 预算时单独验证。
