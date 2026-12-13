# goose 补丁上游化分诊台账

范围与方法：本台账覆盖 `patches/goose/` 下全部 73 个 `.patch`，基线为
`scripts/build-goose.ps1` 固定的 goose 提交
`12226d47d49606fae384e3e212c68f08ef862454`（tag `v1.62.0`）。每个补丁都用
`grep '^+++ b/'` 提取触及文件全集、用 `grep -E '^\+(pub )?(async )?fn|^\+pub struct|^\+struct|^\+pub enum|^\+enum|^\+const|^\+impl'`
提取新增符号，并对 `ZODER_`、broker、worktree、trust、`skills/builtins/`、tauri、
localhost/端口、`X-Secret-Key`、`SECRET_ENV` 等关键词做逐补丁命中统计；分类只依据
这些事实与补丁正文，不依据文件名或 README 摘要。分类规则：**通用**＝只改上游既有
文件、修复跨平台/协议/工具调用的普适缺陷、可写上游测试、不含 Zoder 专属
env/端口/技能包/协议扩展；**灰色**＝上游或许有收益但属 feature 或依赖我方前置补丁，
接受度存疑；**私有**＝含 `ZODER_` 前缀、secret broker、技能内容包、worktree 隔离、
信任文件，或 ACP 协议扩展中承载 Zoder 产品流程的部分。表中路径缩写相对于 vendored
树 `crates/*/src/`；“上游 issue/PR”一列全为 `unknown`：仓库内没有任何指向
`aaif-goose/goose` issue 或 PR 的引用，检索也未找到可核对的条目，为避免编造编号
一律记 `unknown`。

## 逐补丁台账

| 编号 | 补丁 | 触及文件（缩写，最多 3 个） | 分类 | 上游 issue/PR | 上游已合并 | 回推价值 | 决策 |
|---|---|---|---|---|---|---|---|
| 0001 | `0001-windows-utf8-shell.patch` | `agents/platform_extensions/developer/shell.rs` | 通用 | unknown | unknown | 高 | 试点回推：PowerShell/cmd 预置 UTF-8，`cfg(windows)` + 单测 |
| 0002 | `0002-acp-diff-output.patch` | `acp/server/tool_calls/conversion.rs`、`agents/platform_extensions/developer/edit.rs` | 通用 | unknown | unknown | 高 | 试点回推：用 ACP 标准 `Diff` 与 MCP `structured_content`，无新增协议字段 |
| 0003 | `0003-tool-argument-repair.patch` | `agents/state_machine/ops_toolcalling.rs`、`json.rs` | 通用 | unknown | unknown | 高 | 试点回推：尾逗号/弯引号/外层引号修复 + 单测 |
| 0004 | `0004-capability-fallback.patch` | `agents/mod.rs`、`agents/reply_parts.rs`、`agents/state_machine/ops_toolcalling.rs`（+1） | 灰色 | unknown | unknown | 中 | 暂缓：引入 `capabilities.json` 文件约定与提示注入策略，需先与上游讨论形态 |
| 0005 | `0005-acp-tauri-origin.patch` | `acp/transport/mod.rs` | 灰色 | unknown | unknown | 中 | 改造成可配置 origin 白名单后再提；当前硬编码 `tauri.localhost` |
| 0006 | `0006-command-policy.patch` | `agents/services.rs`、`agents/state_machine/tool_approval.rs`、`permission/command_policy.rs`（+4） | 灰色 | unknown | unknown | 中 | 暂缓：1515 行新子系统（allow/prompt/forbidden + 审批学习），须拆成设计讨论后再动 |
| 0007 | `0007-provider-reliability.patch` | `config/declarative_providers.rs`、`declarative.rs`、`ollama.rs`（+6） | 灰色 | unknown | unknown | 中 | 可提：声明式 provider 的超时/重试/退避字段，属配置面小扩展 |
| 0008 | `0008-pending-approval-replay.patch` | `acp/server.rs` | 灰色 | unknown | unknown | 中 | 可提：客户端断线时保留待审批请求，体量小、语义通用 |
| 0009 | `0009-claude-settings-hooks.patch` | `agents/session_hooks.rs`、`agents/state_machine/ops_stop_hook.rs`、`hooks/mod.rs`（+2） | 灰色 | unknown | unknown | 中 | 与 0013–0032 打包后再提；单独提单体量与评审面过大 |
| 0010 | `0010-config-save-fallback.patch` | `config/base.rs` | 通用 | unknown | unknown | 中 | 与 0033/0035/0036/0038 合并为一个“跨设备 rename 回退”补丁后提 |
| 0011 | `0011-schedule-unicode-names.patch` | `acp/server/schedule.rs` | 通用 | unknown | unknown | 高 | 可提：放宽定时任务名的字符校验，保留 Windows 非法字符表 |
| 0012 | `0012-available-extensions.patch` | `acp/server/extensions.rs`、`custom_requests.rs` | 灰色 | unknown | unknown | 中 | 可提：响应新增可选 `available` 字段，纯增量、无 Zoder 语义 |
| 0013 | `0013-mcp-tool-lifecycle.patch` | `agents/services.rs`、`agents/session_hooks.rs`、`agents/state_machine/ops_stop_hook.rs`（+1） | 灰色 | unknown | unknown | 中 | 随 0009 打包（`mcp_tool` hook action） |
| 0014 | `0014-prompt-hooks.patch` | `agents/services.rs`、`agents/state_machine/tool_hooks.rs`、`hooks/mod.rs`（+1） | 灰色 | unknown | unknown | 中 | 随 0009 打包（`prompt` hook action） |
| 0015 | `0015-agent-hooks.patch` | `agents/services.rs`、`agents/subagent_handler.rs`、`hooks/mod.rs`（+1） | 灰色 | unknown | unknown | 中 | 随 0009 打包（`agent` hook action） |
| 0016 | `0016-windows-hook-paths.patch` | `hooks/mod.rs` | 通用 | unknown | unknown | 高 | 可提：Windows hook 路径改正斜杠，含 `cfg(windows)` 分支 |
| 0017 | `0017-hook-status-messages.patch` | `agents/state_machine/session.rs`、`agents/state_machine/tool_hooks.rs`、`hooks/mod.rs`（+1） | 灰色 | unknown | unknown | 中 | 随 0009 打包（`statusMessage` 展示） |
| 0018 | `0018-precompact-subagent-stop.patch` | `agents/state_machine/session.rs`、`agents/state_machine/tool_hooks.rs`、`hooks/mod.rs`（+3） | 灰色 | unknown | unknown | 中 | 随 0009 打包（PreCompact/SubagentStop 事件） |
| 0019 | `0019-notification-session-end.patch` | `acp/server.rs`、`acp/server/manage_sessions.rs`、`hooks/mod.rs`（+2） | 灰色 | unknown | unknown | 中 | 随 0009 打包（Notification/SessionEnd 事件） |
| 0020 | `0020-hook-shell-field.patch` | `hooks/mod.rs` | 灰色 | unknown | unknown | 中 | 随 0009 打包（command hook 显式 `shell`） |
| 0021 | `0021-hook-compat-batch.patch` | `agents/state_machine/ops_stop_hook.rs`、`agents/state_machine/tool_hooks.rs`、`hooks/mod.rs`（+4） | 灰色 | unknown | unknown | 低 | 不外提：多项兼容杂项聚在一补丁，且含我方命令策略测试耦合 |
| 0022 | `0022-hook-specific-output-timeouts.patch` | `hooks/mod.rs` | 灰色 | unknown | unknown | 中 | 随 0009 打包（`hookSpecificOutput`/`additionalContext`、超时预算） |
| 0023 | `0023-hook-matcher-contexts.patch` | `agents/session_hooks.rs`、`agents/state_machine/tests/agent_reply.rs`、`tests/hooks_lifecycle.rs` | 灰色 | unknown | unknown | 低 | 不外提：小改动，依附 0009 的事件面 |
| 0024 | `0024-hook-async-block-feedback.patch` | `agents/services.rs`、`agents/session_hooks.rs`、`hooks/mod.rs`（+2） | 灰色 | unknown | unknown | 中 | 随 0009 打包（async 语义、阻断反馈、`asyncRewake`） |
| 0025 | `0025-windows-test-compat.patch` | `agents/extension_manager/tests.rs`、`plugins/discovery.rs`、`sources.rs`（+3） | 通用 | unknown | unknown | 低 | 可提：Windows 测试断言兼容（分隔符/CRLF/feature 断言） |
| 0026 | `0026-hook-compat-fixes.patch` | `agents/services.rs`、`agents/session_hooks.rs`、`hooks/mod.rs`（+3） | 灰色 | unknown | unknown | 低 | 不外提：修复 0009–0024 自身引入的兼容缺陷，离开前置补丁无意义 |
| 0027 | `0027-frontmatter-hooks.patch` | `agents/platform_extensions/summon.rs`、`agents/services.rs`、`hooks/mod.rs`（+6） | 灰色 | unknown | unknown | 中 | 与 0053/0061 一起提（技能/子代理 frontmatter hooks） |
| 0028 | `0028-hook-lifecycle-fixes.patch` | `agents/services.rs`、`agents/session_hooks.rs`、`hooks/mod.rs`（+8） | 灰色 | unknown | unknown | 低 | 不外提：修复我方 hooks 补丁集群的生命周期缺陷 |
| 0029 | `0029-regenerate-truncate.patch` | `acp/server/custom_dispatch.rs`、`acp/server/manage_sessions.rs`、`custom_requests.rs` | 灰色 | unknown | unknown | 中 | 可提：新增 `truncate_last_user` custom request，删除最后一条可见用户消息及其后内容以便客户端重发；复用既有 `truncate_conversation_from_message` |
| 0030 | `0030-claude-plugin-hooks.patch` | `hooks/mod.rs` | 灰色 | unknown | unknown | 中 | 与 0031/0032 打包（Claude 插件 hooks 加载） |
| 0031 | `0031-claude-plugin-project-enable.patch` | `hooks/mod.rs` | 灰色 | unknown | unknown | 中 | 与 0030/0032 打包（项目级插件启用） |
| 0032 | `0032-claude-plugin-security-cache.patch` | `hooks/mod.rs` | 灰色 | unknown | unknown | 中 | 与 0030/0031 打包（插件键校验与缓存失效） |
| 0033 | `0033-permission-save-fallback.patch` | `config/permission.rs` | 通用 | unknown | unknown | 中 | 并入 0010 的 rename 回退补丁 |
| 0034 | `0034-redact-tool-secrets.patch` | `agents/extension_manager/mod.rs`、`agents/extension_manager/tests.rs` | 灰色 | unknown | unknown | 中 | 可提：按环境变量名模式脱敏工具输出；需上游接受“输出可能被改写”的策略 |
| 0035 | `0035-command-rule-save-fallback.patch` | `permission/command_policy_manager.rs` | 通用 | unknown | unknown | 中 | 并入 0010 的 rename 回退补丁（依赖 0006 引入的文件） |
| 0036 | `0036-efs-source-and-cache-fallbacks.patch` | `sources.rs`、`canonical/registry.rs` | 通用 | unknown | unknown | 中 | 并入 0010 的 rename 回退补丁 |
| 0037 | `0037-tool-outcome-meta.patch` | `acp/server/tool_calls/conversion.rs`、`inference.rs`、`tool_approval.rs`（+2） | 灰色 | unknown | unknown | 中 | 可提：`_meta.goose.outcome` 机器可读结果；跨 `oi-kit-agent` 改动需一并提 |
| 0038 | `0038-plugin-move-efs-fallback.patch` | `plugins/mod.rs`、`plugins/formats/gemini.rs`、`plugins/formats/open_plugins.rs` | 通用 | unknown | unknown | 中 | 并入 0010 的 rename 回退补丁 |
| 0039 | `0039-tool-outcome-coverage.patch` | `agents/state_machine/ops_toolcalling.rs`、`agents/state_machine/tool_hooks.rs`、`tool_approval.rs`（+1） | 灰色 | unknown | unknown | 中 | 随 0037 打包（outcome 覆盖补全，部分依赖 0006） |
| 0040 | `0040-authenticated-ready-endpoint.patch` | `acp/transport/mod.rs` | 灰色 | unknown | unknown | 中 | 可提：复用既有 ACP token 中间件的 `/ready` 探针，9 行改动 |
| 0041 | `0041-shell-secret-env-scrub.patch` | `agents/platform_extensions/developer/shell.rs` | 私有 | unknown | unknown | 低 | 不外提：依赖 `ZODER_SECRET_ENV_NAMES` 约定 |
| 0042 | `0042-mcp-secret-env-scrub.patch` | `mcp/stdio.rs` | 私有 | unknown | unknown | 低 | 不外提：同上，`ZODER_SECRET_ENV_NAMES` |
| 0043 | `0043-windows-image-path-detection.patch` | `images.rs` | 通用 | unknown | unknown | 高 | 可提：`detect_image_path` 识别盘符/UNC/反斜杠，并修正 `clean_path` 把 `\.` 当作转义、吞掉分隔符反斜杠（`\.tmp` 变 `.tmp`）的缺陷；补丁未新增测试，只给既有 Unix 专属字面反斜杠测试加 `#[cfg(unix)]`，上游提案需自带 Windows 平台测试 |
| 0044 | `0044-rustfmt-test-assertions.patch` | `plugins/mcp_servers.rs`、`sources.rs` | 通用 | unknown | unknown | 低 | 低优先：纯格式化；随相关补丁顺手提 |
| 0045 | `0045-env-lock-tests.patch` | `acp/server/apps.rs`、`goose_apps/cache.rs`、`hints/load_hints.rs` | 通用 | unknown | unknown | 低 | 低优先：测试环境变量加锁，消除并行竞争 |
| 0046 | `0046-logging-env-lock.patch` | `logging.rs` | 通用 | unknown | unknown | 低 | 低优先：logging 测试用临时根 + env_lock |
| 0047 | `0047-session-fork-branch.patch` | `acp/server.rs`、`acp/server/fork_session.rs`、`session/session_manager.rs`（+1） | 灰色 | unknown | unknown | 中 | 可提：fork 精确分支 + `promptMessageId`，含存储层改动与测试 |
| 0048 | `0048-redact-token-patterns.patch` | `agents/extension_manager/mod.rs`、`agents/extension_manager/tests.rs` | 灰色 | unknown | unknown | 中 | 随 0034 打包：内置 token 模式 + 用户级 `redaction.yaml` |
| 0049 | `0049-typesafe-decision-endpoint.patch` | `agents/services.rs` | 灰色 | unknown | unknown | 低 | 需先与上游对齐 `DecisionProvider` 抽象再提 |
| 0050 | `0050-auto-effort-custom-providers.patch` | `agents/services.rs` | 灰色 | unknown | unknown | 中 | 暂缓：把 `ThinkingEffortSupport::Unspecified` 从“无 effort”改为返回 `AUTO_EFFORTS` 全集，是对上游既有语义的变更（非缺陷修复），无上游认可证据 |
| 0051 | `0051-secret-broker.patch` | `config/base.rs` | 私有 | unknown | unknown | 低 | 不外提：`ZODER_SECRET_BROKER_URL/TOKEN` + HTTP 明文 broker 客户端 |
| 0052 | `0052-workspace-trust.patch` | `acp/server.rs`、`agents/services.rs`、`sources.rs` 等 32 个文件 | 私有 | unknown | unknown | 低 | 不外提：工作区信任门，含 `ZODER_WORKSPACE_TRUST_FILE` 与逐会话过滤 |
| 0053 | `0053-skill-frontmatter-execution.patch` | `agents/platform_extensions/summon.rs`、`skills/mod.rs`、`skills/operation.rs`（+2） | 灰色 | unknown | unknown | 中 | 与 0027/0061 一起提（frontmatter 执行语义） |
| 0054 | `0054-builtin-skill-pack.patch` | `skills/builtins/brainstorm.md`、`debug.md`、`plan.md` | 私有 | unknown | unknown | 低 | 不外提：内置技能内容包，属产品文案 |
| 0055 | `0055-auto-effort-test-expectations.patch` | `agents/state_machine/tests/mod.rs` | 灰色 | unknown | unknown | 低 | 不外提：整个补丁只是把上游既有断言 `available_auto_efforts(.., Unspecified).is_empty()` 改成 `.len() == 5`（0055:9–14 删 5 增 10），而 `Unspecified` 返回全集正是 0050 的改动（0050:11 `AUTO_EFFORTS.into_iter().collect()`）；无新增测试、无独立修复，脱离 0050 应用后必挂，故随 0050 提 |
| 0056 | `0056-methodology-skills.patch` | `skills/builtins/tdd.md`、`verify.md` | 私有 | unknown | unknown | 低 | 不外提：方法论技能内容 |
| 0057 | `0057-read-section-tool.patch` | `agents/platform_extensions/developer/mod.rs`、`agents/platform_extensions/developer/section.rs` | 灰色 | unknown | unknown | 中 | 可提：`read_section` 新工具 427 行；上游是否接受新内置工具待议 |
| 0058 | `0058-sdd-ledger-skill.patch` | `skills/builtins/sdd.md` | 私有 | unknown | unknown | 低 | 不外提：`.zoder/sdd/ledger.json` 约定 |
| 0059 | `0059-plan-sdd-reference.patch` | `skills/builtins/plan.md` | 私有 | unknown | unknown | 低 | 不外提：plan 技能引用 Zoder SDD 账本 |
| 0060 | `0060-skill-tool-and-model-overrides.patch` | `agents/mod.rs`、`agents/services.rs`、`agents/skill_settings.rs`（+6） | 灰色 | unknown | unknown | 中 | 可提：技能级工具/模型覆盖，新增两个模块需设计评审 |
| 0061 | `0061-agent-frontmatter-execution.patch` | `agents/platform_extensions/summon.rs` | 灰色 | unknown | unknown | 中 | 与 0027/0053 一起提（agent frontmatter 执行） |
| 0062 | `0062-skill-context-fork.patch` | `agents/state_machine/ops_skills.rs`、`agents/state_machine_builder.rs`、`skills/operation.rs` | 灰色 | unknown | unknown | 中 | 可提：技能上下文 fork，跨 `oi-kit-agent` 需一并提 |
| 0063 | `0063-hook-event-surface.patch` | `agents/state_machine/session.rs`、`agents/state_machine/tool_hooks.rs`、`hooks/mod.rs`（+3） | 灰色 | unknown | unknown | 中 | 可提：扩展 Claude 兼容 hook 事件面；`WorktreeCreate/Remove` 是 Claude 事件名，非我方 worktree 逻辑 |
| 0064 | `0064-companion-skill.patch` | `skills/builtins/companion.md` | 私有 | unknown | unknown | 低 | 不外提：`.zoder/companion/*` 约定 |
| 0065 | `0065-disable-global-skills.patch` | `skills/mod.rs` | 灰色 | unknown | unknown | 中 | 可提：`GOOSE_DISABLE_GLOBAL_SKILLS` 开关，goose 命名空间、无 Zoder 字样 |
| 0066 | `0066-global-lifecycle-hooks.patch` | `agents/services.rs`、`config/base.rs`、`hooks/mod.rs`（+2） | 灰色 | unknown | unknown | 中 | 可提：全局 hooks 生命周期（配置变更/工作目录切换） |
| 0067 | `0067-agent-worktree-isolation.patch` | `agents/mod.rs`、`agents/services.rs`、`agents/subagent_worktree.rs`（+1） | 私有 | unknown | unknown | 低 | 不外提：子代理 worktree 隔离；临时目录前缀 `zoder-worktree-{}`，测试用 git 身份 `zoder@local` |
| 0068 | `0068-timeout-test-command.patch` | `agents/retry.rs` | 通用 | unknown | unknown | 低 | 低优先：测试用 `ping` 替代 `timeout.exe`，修 Windows 立即退出 |
| 0069 | `0069-skill-fork-agent.patch` | `agents/platform_extensions/summon.rs`、`agents/state_machine/ops_skills.rs` | 灰色 | unknown | unknown | 中 | 可提：技能 fork 到子代理，依赖 0053/0062 的执行语义 |
| 0070 | `0070-project-source-containment.patch` | `sources.rs` | 通用 | unknown | unknown | 高 | 可提：项目级技能源路径逃逸校验，含符号链接测试 |
| 0071 | `0071-source-layers.patch` | `acp/server/sources.rs`、`custom_requests.rs`、`skills/mod.rs` | 灰色 | unknown | unknown | 低 | 暂缓：`include_shadowed` 层列表目前只服务我方 UI |
| 0072 | `0072-claude-hook-exit-zero-and-plain-context.patch` | `hooks/mod.rs` | 灰色 | unknown | unknown | 中 | 拆两半：仅“exit 0 一律 Allow”是独立普适语义，可单独上游化；“纯文本 stdout 进上下文”依赖 0022 引入的 `additional_context_from_run`，两半的 diff 上下文又都基于 0009 的 `HookRun` 重构，需改写为上游形态再提 |
| 0073 | `0073-session-suggest.patch` | `acp/server/custom_dispatch.rs`、`acp/server/manage_sessions.rs`、`custom_requests.rs` | 私有 | unknown | unknown | 低 | 不外提：会话标题/提问建议是 Zoder UI 产品流程 |

## 汇总

| 分类 | 数量 | 编号 |
|---|---|---|
| 通用 | 17 | 0001, 0002, 0003, 0010, 0011, 0016, 0025, 0033, 0035, 0036, 0038, 0043, 0044, 0045, 0046, 0068, 0070 |
| 灰色 | 45 | 0004–0009, 0012–0015, 0017–0024, 0026–0032, 0034, 0037, 0039, 0040, 0047, 0048, 0049, 0050, 0053, 0055, 0057, 0060–0063, 0065, 0066, 0069, 0071, 0072 |
| 私有 | 11 | 0041, 0042, 0051, 0052, 0054, 0056, 0058, 0059, 0064, 0067, 0073 |
| 合计 | 73 | — |

按回推价值：高 7（0001、0002、0003、0011、0016、0043、0070）、中 43、低 23。

可合并成单个上游提案的簇：

- **EFS/跨设备 rename 回退**：0010 + 0033 + 0035 + 0036 + 0038（同一失败模式，同一
  复制回退实现）。
- **Claude Code hooks 兼容层**：0009 + 0013–0028 + 0030–0032 + 0063 + 0072（先立
  事件面与执行器，再叠兼容修复；0021/0023/0026/0028 是我方补丁自身的修补，不宜单独提）。
- **工具输出脱敏**：0034 + 0048（先是环境变量值，再是 token 模式与用户规则）。
- **工具结果 outcome**：0037 + 0039。

## 首批试点候选

按 brief 指定的三个试点补丁逐一核对“通用”判定条件（只改上游既有文件、修普适缺陷、
可带上游测试、无 Zoder 专属 env/端口/协议/技能/worktree 逻辑），三者均成立：

1. **0001 `0001-windows-utf8-shell.patch`** — 只触及
   `crates/goose/src/agents/platform_extensions/developer/shell.rs`；新增
   `#[cfg(windows)]` 的 PowerShell UTF-8 前置与 `chcp 65001`，并为两个函数补了单测。
   `ZODER`/broker/端口命中 0。普适缺陷：Windows 非 UTF-8 代码页导致工具输出乱码。
   需在上游提案里说明“前置串会出现在每条命令前”的副作用。
2. **0002 `0002-acp-diff-output.patch`** — 触及 `acp/server/tool_calls/conversion.rs`
   与 `developer/edit.rs`；用 ACP schema 里既有的 `ToolCallContent::Diff` 和 MCP 标准
   `structured_content`（`path`/`oldText`/`newText`）回传差异，未新增协议字段、未引入
   自定义 meta 键，附转换与 edit 工具单测。普适性：任何 ACP 客户端都能渲染该 Diff。
   需在上游提案里说明大文件 `oldText` 的体积影响。
3. **0003 `0003-tool-argument-repair.patch`** — 触及
   `agents/state_machine/ops_toolcalling.rs` 与 `oi-kit-provider-types/src/json.rs`；
   在 `safely_parse_json` 的既有修复链上增加尾逗号、弯引号、外层引号归一化，并改写
   解析失败的错误文案，附 3 个单测。普适缺陷：模型产出的 JSON 变体。需注意两点：
   弯引号归一化会改写字符串内容（上游可能要求只作用于结构性字符）；错误文案属提示
   工程，可能被上游改写。

结论：三个候选都符合通用规则，可按 0003 → 0001 → 0002 的顺序（依赖面从小到大）逐个
向上游提。若上游拒收 0002 的 `structured_content` 约定，退路是只在 `conversion.rs`
侧从既有文本解析 diff。

## 不确定项

- **0004**：`capabilities.json` 的路径与字段是我方约定，还是上游可接受的通用画像文件，
  补丁内看不出上游既有约定，故记灰色而非通用。
- **0005/0040**：都改 `acp/transport/mod.rs`。0005 加入的是 Tauri WebView 专用 origin，
  0040 复用既有 token 中间件；两者对“上游是否愿意为桌面壳放宽默认策略”敏感，故记灰色。
- **0012/0029/0047/0071/0073**：都触碰 `goose-acp-types/src/custom_requests.rs`，落在
  “ACP 协议扩展”与“通用客户端能力”的边界上。判据取“是否只服务 Zoder 产品流程”：
  0012/0029/0047 为增量且客户端无关，记灰色；0071 的 `include_shadowed` 与 0073 的
  提问建议绑定我方 UI，分别记灰色与私有。
- **0050**：补丁把 `ThinkingEffortSupport::Unspecified` 从返回空列表改为返回 `AUTO_EFFORTS`
  全集（3 删 2 增），属语义变更；上游是否认可无任何证据，且 0055 必须改上游既有断言才能
  配合，故记灰色。若日后取得上游立场，可连同 0055 一起重判。0055 自身只是这条语义变更的
  测试面（把上游既有 `is_empty()` 断言改为 `len() == 5`），同样记灰色。
- **0072**：整包记灰色，无法整体上游化：`additional_context_from_run` 是 0022 新增的函数
  （`0022-...patch:29`），故“纯文本 stdout 进上下文”那半段脱离 0022 无法应用或测试；同时
  两半的 diff 上下文（`output.exit_code`、`classify_output(output: &HookRun)`）都建立在
  0009 的 `HookRun` 重构之上，需按上游 `classify_output(&std::process::Output)` 形态改写
  后再提。补丁内可独立上游化的只有“exit 0 一律 Allow”这条语义。
- **0063**：补丁里的 `WorktreeCreate`/`WorktreeRemove` 是 Claude Code 的 hook 事件名，
  与本仓的 worktree 隔离（0067）无关，已据正文判定为灰色而非私有。

## 维护节奏

台账是快照，不是一次性产物。本节只定义“什么时候做什么”，不新增脚本、工作流或后台任务。

“上游已合并”列当前全为 `unknown`，与“上游 issue/PR”列同源：仓库内没有任何补丁已合入上游的
证据，取得证据前不得填“是”。

### 每次升级 goose（固定提交变更）

1. 先改 `scripts/build-goose.ps1` 的 `$Tag`/`$Commit`，再跑
   `powershell -File scripts/check-patch-compat.ps1 -Pinned`：脚本把 `patches/goose/*.patch`
   按文件名顺序 `git apply --check` 后再实际应用到一个干净检出，结果落在
   `.build/patch-compat/report-<tag>.json`。加 `-All` 可以看到首个失败之后的补丁（后面的
   失败可能只是前面被跳过导致）。
2. 逐个处理失败行：
   - 上游只是挪了代码 → 改写补丁，重跑兼容检查与 `scripts/test-goose-patches.ps1 -Full`，
     台账该行不变；
   - 补丁已被上游吸收 → 该行“上游已合并”改填对应上游提交或 PR，“决策”写明删除该补丁的版本；
   - 上游改的是语义而非吸收（行为冲突） → 该行“决策”改为重新设计，并按事实重判分类。
3. 刷新基线引用：本文件开头写明的固定提交
   `12226d47d49606fae384e3e212c68f08ef862454`（tag `v1.62.0`），以及
   `docs/goose/backport-candidates/` 各说明里的基线提交。两处与 `scripts/build-goose.ps1`
   不一致时，视为台账过期，先补齐再改补丁。

### 每周

不新建检查。现有两道早期预警就是这一层的全部投入：

- workflow `goose patch tests`（`.github/workflows/patch-tests.yml`，cron `37 3 * * 0`，
  周日 03:37 UTC）在固定的 goose 树上跑全量补丁测试；
- workflow `goose patch compatibility`（`.github/workflows/patch-compat.yml`，cron
  `17 4 * * *`，每日 04:17 UTC）先用 `-Pinned` 再用最新 release tag 各跑一次
  `scripts/check-patch-compat.ps1`；本地同名校验是 `scripts/presubmit.ps1` 的
  `patch compatibility` 步骤。

每周只需看这两条告警：失败就回到上一节处理，并按结果更新台账。不复制它们已覆盖的检查，
也不再写第三个兼容脚本。

### 每季度

- 重判 45 个“灰色”行与 11 个“私有”行（合计 56），逐个确认是否仍符合开头的分类规则；
- 目标是把“私有”集合随产品演进压到最小可维护集：不再承载 Zoder 专属语义的补丁重判为灰色或
  通用，仍承载的就明确保留理由。不做一次性大清理，避免为了减少数字而误判；
- 只改“分类”与“决策”两列并注明依据；没有新事实就不动，不用推测改写台账。

### 通用候选的回推状态

- 17 个“通用”行的回推进度只记在本文件：上游编号落实后填入“上游 issue/PR”列（替换
  `unknown`），合入后再改“上游已合并”列；
- 已按 Task 9 在固定提交上验证的三个候选 0001/0002/0003，材料在
  `docs/goose/backport-candidates/`，各含 diff 摘要与测试记录；后续新增候选沿用同一目录与
  同一结构；
- 候选被上游拒收时，回到“灰色”并写明拒收理由与上游链接，同时把该候选说明标注为已撤回。

### 归属与触发

向上游提 issue/PR 是独立动作，需要 owner 明确批准；本文件与 `docs/goose/backport-candidates/`
只记录“已就绪 / 待讨论”的结论与证据，不代表已外发，也不代表上游接受。
