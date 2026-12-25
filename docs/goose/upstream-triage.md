# goose 补丁上游化分诊台账

范围与方法：本台账覆盖当前 `patches/goose/` 下全部 52 个 `.patch`（已外移的 8 个保留历史行），基线为
`scripts/build-goose.ps1` 固定的 goose 提交
`360f14ee4502bc815f57a632632dd516c983e816`（tag `v1.64.0`，2026-12-26 由 v1.63.0 升级；
0005、0008、0040、0054、0056、0058、0059、0064 已于 2026-12-25 外移删除，0078 为新增的深度契约握手声明；2026-12-26 升级 v1.64.0 时 11 个补丁按新上下文重生成并新增 0079-v164-build-fixes.patch）。每个补丁都用
`grep '^+++ b/'` 提取触及文件全集、用 `grep -E '^\+(pub )?(async )?fn|^\+pub struct|^\+struct|^\+pub enum|^\+enum|^\+const|^\+impl'`
提取新增符号，并对 `ZODER_`、broker、worktree、trust、`skills/builtins/`、tauri、
localhost/端口、`X-Secret-Key`、`SECRET_ENV` 等关键词做逐补丁命中统计；分类只依据
这些事实与补丁正文，不依据文件名或 README 摘要。分类规则：**通用**＝只改上游既有
文件、修复跨平台/协议/工具调用的普适缺陷、可写上游测试、不含 Zoder 专属
env/端口/技能包/协议扩展；**灰色**＝上游或许有收益但属 feature 或依赖我方前置补丁，
接受度存疑；**私有**＝含 `ZODER_` 前缀、secret broker、技能内容包、worktree 隔离、
信任文件，或 ACP 协议扩展中承载 Zoder 产品流程的部分。表中路径缩写相对于 vendored
树 `crates/*/src/`。

“上游 issue/PR”一列在 2026-12-25 前全为 `unknown`（当时仓库内没有任何指向
`aaif-goose/goose` 的引用，也未做外部检索）。2026-12-25 用 `gh` 对 `aaif-goose/goose`
做了 issue/PR 检索并逐条回读正文，核对到的编号见下表；未检索到对应线程的仍记
`unknown`，不做推测。

### 2026-12-25 上游吸收核查

- **上游未吸收我方任何能力**：在 `v1.64.0` 与 `main` 上检索 `read_section`、
  `toolCallLabelLanguage`、`truncate_last_user`、`GOOSE_DISABLE_GLOBAL_SKILLS`、
  `deepContract`、`include_shadowed`，全部 0 命中；`POWERSHELL_UTF8_PRELUDE`、
  `chcp 65001`、`windows_command_line` 同样 0 命中。即当前 61 个私有进程内补丁
  在上游没有对应实现，**没有“上游已吸收、可直接删除”的补丁**。
- **升级成本已量化**：`scripts/check-patch-compat.ps1 -Tag v1.64.0 -All` 实测
  36/76 可应用、40 个失败（`.build/patch-compat/report-v1.64.0.json`，2026-12-25）。
  失败按首个冲突文件归组：`agents/state_machine/tool_hooks.rs`（0009/0017/0018/0039）、
  `agents/session_hooks.rs`（0013/0019/0023/0026/0027/0074）、`agents/services.rs`
  （0014/0015/0024/0028/0060/0066）、`hooks/mod.rs`（0016/0020/0022/0030/0031/0032/0072）、
  `state_machine/ops_stop_hook.rs`（0021/0063）——即 **hooks 兼容层 23 个补丁整体撞上上游
  重构**；其余 17 个分散在 `summon.rs`（0053/0061/0067/0069）、`oi-kit-agent/mcp/stdio.rs`
  （0042/0077）、`skills/mod.rs`（0065/0071）、`acp/server.rs`（0047/0052）、
  `developer/shell.rs`（0001）、`oi-kit-providers/openai.rs`（0007）、
  `acp/server/tool_calls/conversion.rs`（0037）、`developer/mod.rs`（0057）、
  `oi-kit-agent/skills/operation.rs`（0062）。
  **EFS/rename 回退簇（0010/0033/0035/0036/0038）全部可应用**，是当前升级影响最小的候选。
- **0040 的外移在上游侧同样成立**：`v1.64.0` 的 `acp/mcp_app_proxy.rs:388` 仍提供
  `/mcp-app-proxy` 路由且仍用 `token_matches` 校验 `?secret=`，模板标题仍是
  `MCP App Sandbox`；就绪探测走该路由不需要任何上游改动。

### 2026-12-25 上游 issue 对应关系

| 我方补丁 | 上游线程 | 上游状态 | 判定 |
|---|---|---|---|
| 0006、0076（命令策略） | [aaif-goose/goose#11399](https://github.com/aaif-goose/goose/issues/11399) | OPEN，维护者已给出方向；**2026-12-25 已发表测试向量评论**（[issuecomment-8057529472](https://github.com/aaif-goose/goose/issues/11399#issuecomment-8057529472)） | **上游正在实现同构能力**，我方补丁是该能力的先行实现；上游维护者评论同时点出三个我方也存在的缺口：策略文件缺失时 fail-open（`PermissionManager::new` 回退空表）、策略文件与运行时状态同文件、复合命令按整串匹配 |
| 0008（断线审批重放，已外移到桥层） | [aaif-goose/goose#11684](https://github.com/aaif-goose/goose/issues/11684) | OPEN；关联 PR [#11668](https://github.com/aaif-goose/goose/pull/11668) 已关闭未合并；**2026-12-25 已发表最小行为评论**（[issuecomment-8057530538](https://github.com/aaif-goose/goose/issues/11684#issuecomment-8057530538)） | 上游要求“传输断开后保留在途回合与待审批”；我方不再打补丁，改由桥在待审批未答复时保持 sidecar 连接，重连后走上游 `session/load` 重发 |
| 0047（会话分支） | [aaif-goose/goose#14464](https://github.com/aaif-goose/goose/issues/14464) | OPEN | 上游桌面端 `/breakout` 需要带当前上下文开新会话，与我方按消息 fork 同一能力域 |
| 0010、0033、0036、0038（EFS rename 回退） | [aaif-goose/goose#14534](https://github.com/aaif-goose/goose/issues/14534) | OPEN（2026-12-25 由我方提交） | 上游此前无对应线程；按 bug report 模板提交了 4 个可直接应用的写入点，0035 依赖 0006 新增的文件、未随簇提交。按上游规则需等 issue 进入 Ready 后才能提 PR |
| 0035（命令规则保存回退） | 无 | unknown | 依赖 0006 新增的 `command_policy_manager.rs`，上游没有该文件，无法单独提 |
| 0011（定时任务中文名） | 无 | unknown | 上游检索不到对应线程，仍是干净的普适候选 |

相关但不同题的闭档：#9407（命令级权限原始请求，已被 #11399 取代）、#11017
（`smart_approve` 绕过用户 `ask` 规则）、#14227（权限模式在定时任务与 Gemini
provider 路径丢失、项目设置可关闭用户 hook 插件）。

## 逐补丁台账

| 编号 | 补丁 | 触及文件（缩写，最多 3 个） | 分类 | 上游 issue/PR | 上游已合并 | 回推价值 | 决策 |
|---|---|---|---|---|---|---|---|
| 0001 | `0001-windows-utf8-shell.patch` | `agents/platform_extensions/developer/shell.rs` | 通用 | [#14540](https://github.com/aaif-goose/goose/issues/14540) | unknown | 高 | 试点回推：PowerShell/cmd 预置 UTF-8，`cfg(windows)` + 单测；2026-12-25 已提交 issue |
| 0002 | `0002-acp-diff-output.patch` | `acp/server/tool_calls/conversion.rs`、`agents/platform_extensions/developer/edit.rs` | 通用 | [#14541](https://github.com/aaif-goose/goose/issues/14541) | unknown | 高 | 试点回推：用 ACP 标准 `Diff` 与 MCP `structured_content`，无新增协议字段；2026-12-25 已提交 issue |
| 0003 | `0003-tool-argument-repair.patch` | `agents/state_machine/ops_toolcalling.rs`、`json.rs` | 通用 | [#14542](https://github.com/aaif-goose/goose/issues/14542) | unknown | 高 | 试点回推：尾逗号/弯引号/外层引号修复 + 单测；2026-12-25 已提交 issue |
| 0004 | `0004-capability-fallback.patch` | `agents/mod.rs`、`agents/reply_parts.rs`、`agents/state_machine/ops_toolcalling.rs`（+1） | 灰色 | unknown | unknown | 中 | 暂缓：引入 `capabilities.json` 文件约定与提示注入策略，需先与上游讨论形态 |
| 0005 | ~~`0005-acp-tauri-origin.patch`~~（已删） | `acp/transport/mod.rs` | 已外移 | — | — | — | 2026-12-25 外移到 Zoder 桥：`acp_bridge/ws_protocol.rs::rewrite_head` 在转发内置 sidecar 握手时丢弃 `Origin`；原补丁硬编码 `tauri.localhost` 白名单已不存在 |
| 0006 | `0006-command-policy.patch` | `agents/services.rs`、`agents/state_machine/tool_approval.rs`、`permission/command_policy.rs`（+4） | 灰色 | #11399 | unknown | 高 | **上游正在实现同构能力**（#11399 OPEN，维护者已定“原生规则 + 每会话固定快照 + 缺策略即阻断”）；我方补丁是该能力的先行实现，按上游讨论对齐后提交价值最高 |
| 0007 | `0007-provider-reliability.patch` | `config/declarative_providers.rs`、`declarative.rs`、`ollama.rs`（+6） | 灰色 | unknown | unknown | 中 | 可提：声明式 provider 的超时/重试/退避字段，属配置面小扩展 |
| 0008 | ~~`0008-pending-approval-replay.patch`~~（已删） | `acp/server.rs` | 已外移 | #11684 | — | — | 2026-12-25 外移到 Zoder 桥：`relay_sidecar` 在有待应答 `session/request_permission` 时不再向 sidecar 关闭/透传 Close，保持连接读空最多 600s，由重连后的 `session/load` 重发待审批；上游 #11684 评论仍保留（只作外部证据） |
| 0009 | `0009-claude-settings-hooks.patch` | `agents/session_hooks.rs`、`agents/state_machine/ops_stop_hook.rs`、`hooks/mod.rs`（+2） | 灰色 | unknown | unknown | 中 | 与 0013–0032 打包后再提；单独提单体量与评审面过大 |
| 0010 | `0010-config-save-fallback.patch` | `config/base.rs` | 通用 | #14534 | unknown | 中 | 与 0033/0035/0036/0038 合并为一个“跨设备 rename 回退”补丁后提；2026-12-25 上游检索无对应线程，仍是干净候选 |
| 0011 | `0011-schedule-unicode-names.patch` | `acp/server/schedule.rs` | 通用 | unknown | unknown | 高 | 可提：放宽定时任务名的字符校验，保留 Windows 非法字符表；2026-12-25 上游检索无对应线程，仍是干净候选 |
| 0012 | `0012-available-extensions.patch` | `acp/server/extensions.rs`、`custom_requests.rs` | 灰色 | unknown | unknown | 中 | 可提：响应新增可选 `available` 字段，纯增量、无 Zoder 语义 |
| 0013 | `0013-claude-hooks-core.patch`（合并 0013–0024，12 个原补丁） | `agents/services.rs`、`agents/session_hooks.rs`、`agents/state_machine/ops_stop_hook.rs`（+1） | 灰色 | unknown | unknown | 高 | 合并 12 个私有/兼容补丁为单文件（0013、0014、0015、0016、0017、0018、0019、0020、0021、0022、0023、0024）；随 0009 打包（`mcp_tool` hook action） |
| 0025 | `0025-windows-test-compat.patch` | `agents/extension_manager/tests.rs`、`plugins/discovery.rs`、`sources.rs`（+3） | 通用 | unknown | unknown | 低 | 可提：Windows 测试断言兼容（分隔符/CRLF/feature 断言） |
| 0026 | `0026-claude-hooks-compat-fixes.patch`（合并 0026–0028，3 个原补丁） | `agents/services.rs`、`agents/session_hooks.rs`、`hooks/mod.rs`（+3） | 灰色 | unknown | unknown | 中 | 合并 3 个私有/兼容补丁为单文件（0026、0027、0028）；不外提：修复 0009–0024 自身引入的兼容缺陷，离开前置补丁无意义 |
| 0029 | `0029-regenerate-truncate.patch` | `acp/server/custom_dispatch.rs`、`acp/server/manage_sessions.rs`、`custom_requests.rs` | 灰色 | unknown | unknown | 中 | 可提：新增 `truncate_last_user` custom request，删除最后一条可见用户消息及其后内容以便客户端重发；复用既有 `truncate_conversation_from_message` |
| 0030 | `0030-claude-hooks-plugins.patch`（合并 0030–0032，3 个原补丁） | `hooks/mod.rs` | 灰色 | unknown | unknown | 中 | 合并 3 个私有/兼容补丁为单文件（0030、0031、0032）；与 0031/0032 打包（Claude 插件 hooks 加载） |
| 0033 | `0033-permission-save-fallback.patch` | `config/permission.rs` | 通用 | #14534 | unknown | 中 | 并入 0010 的 rename 回退补丁（上游无对应线程） |
| 0034 | `0034-redact-tool-secrets.patch` | `agents/extension_manager/mod.rs`、`agents/extension_manager/tests.rs` | 灰色 | unknown | unknown | 中 | 可提：按环境变量名模式脱敏工具输出；需上游接受“输出可能被改写”的策略 |
| 0035 | `0035-command-rule-save-fallback.patch` | `permission/command_policy_manager.rs` | 通用 | unknown | unknown | 中 | 并入 0010 的 rename 回退补丁（依赖 0006 引入的文件；上游无对应线程） |
| 0036 | `0036-efs-source-and-cache-fallbacks.patch` | `sources.rs`、`canonical/registry.rs` | 通用 | #14534 | unknown | 中 | 并入 0010 的 rename 回退补丁（上游无对应线程） |
| 0037 | `0037-tool-outcome-meta.patch` | `acp/server/tool_calls/conversion.rs`、`inference.rs`、`tool_approval.rs`（+2） | 灰色 | unknown | unknown | 中 | 可提：`_meta.goose.outcome` 机器可读结果；跨 `oi-kit-agent` 改动需一并提 |
| 0038 | `0038-plugin-move-efs-fallback.patch` | `plugins/mod.rs`、`plugins/formats/gemini.rs`、`plugins/formats/open_plugins.rs` | 通用 | #14534 | unknown | 中 | 并入 0010 的 rename 回退补丁（上游无对应线程） |
| 0039 | `0039-tool-outcome-coverage.patch` | `agents/state_machine/ops_toolcalling.rs`、`agents/state_machine/tool_hooks.rs`、`tool_approval.rs`（+1） | 灰色 | unknown | unknown | 中 | 随 0037 打包（outcome 覆盖补全，部分依赖 0006） |
| 0040 | ~~`0040-authenticated-ready-endpoint.patch`~~（已删） | `acp/transport/mod.rs` | 已外移 | — | — | — | 2026-12-25 外移到 Zoder 侧：就绪探测改走上游既有 `/mcp-app-proxy?secret=` 鉴权路由（v1.63.0 与 v1.64.0 均存在），原 `/ready` 路由已不存在 |
| 0041 | `0041-secret-env-scrub.patch`（合并 0041–0042，2 个原补丁） | `agents/platform_extensions/developer/shell.rs` | 私有 | unknown | unknown | 低 | 合并 2 个私有/兼容补丁为单文件（0041、0042）；不外提：依赖 `ZODER_SECRET_ENV_NAMES` 约定 |
| 0043 | `0043-windows-image-path-detection.patch` | `images.rs` | 通用 | unknown | unknown | 高 | 可提：`detect_image_path` 识别盘符/UNC/反斜杠，并修正 `clean_path` 把 `\.` 当作转义、吞掉分隔符反斜杠（`\.tmp` 变 `.tmp`）的缺陷；补丁未新增测试，只给既有 Unix 专属字面反斜杠测试加 `#[cfg(unix)]`，上游提案需自带 Windows 平台测试 |
| 0044 | `0044-rustfmt-test-assertions.patch` | `plugins/mcp_servers.rs`、`sources.rs` | 通用 | unknown | unknown | 低 | 低优先：纯格式化；随相关补丁顺手提 |
| 0045 | `0045-env-lock-tests.patch` | `acp/server/apps.rs`、`goose_apps/cache.rs`、`hints/load_hints.rs` | 通用 | unknown | unknown | 低 | 低优先：测试环境变量加锁，消除并行竞争 |
| 0046 | `0046-logging-env-lock.patch` | `logging.rs` | 通用 | unknown | unknown | 低 | 低优先：logging 测试用临时根 + env_lock |
| 0047 | `0047-session-fork-branch.patch` | `acp/server.rs`、`acp/server/fork_session.rs`、`session/session_manager.rs`（+1） | 灰色 | #14464 | unknown | 中 | 可提：fork 精确分支 + `promptMessageId`，含存储层改动与测试；上游桌面端 /breakout（#14464 OPEN）需要同一能力域 |
| 0048 | `0048-redact-token-patterns.patch` | `agents/extension_manager/mod.rs`、`agents/extension_manager/tests.rs` | 灰色 | unknown | unknown | 中 | 随 0034 打包：内置 token 模式 + 用户级 `redaction.yaml` |
| 0049 | `0049-typesafe-decision-endpoint.patch` | `agents/services.rs` | 灰色 | unknown | unknown | 低 | 需先与上游对齐 `DecisionProvider` 抽象再提 |
| 0050 | `0050-auto-effort-custom-providers.patch` | `agents/services.rs` | 灰色 | unknown | unknown | 中 | 暂缓：把 `ThinkingEffortSupport::Unspecified` 从“无 effort”改为返回 `AUTO_EFFORTS` 全集，是对上游既有语义的变更（非缺陷修复），无上游认可证据 |
| 0051 | `0051-secret-broker.patch` | `config/base.rs` | 私有 | unknown | unknown | 低 | 不外提：`ZODER_SECRET_BROKER_URL/TOKEN` + HTTP 明文 broker 客户端 |
| 0052 | `0052-workspace-trust.patch` | `acp/server.rs`、`agents/services.rs`、`sources.rs` 等 32 个文件 | 私有 | unknown | unknown | 低 | 不外提：工作区信任门，含 `ZODER_WORKSPACE_TRUST_FILE` 与逐会话过滤 |
| 0053 | `0053-skill-frontmatter-execution.patch` | `agents/platform_extensions/summon.rs`、`skills/mod.rs`、`skills/operation.rs`（+2） | 灰色 | unknown | unknown | 中 | 与 0027/0061 一起提（frontmatter 执行语义） |
| 0054 | ~~`0054-builtin-skill-pack.patch`~~（已删） | `skills/builtins/brainstorm.md`、`debug.md`、`plan.md` | 已外移 | — | — | — | 2026-12-25 外移到 Zoder：7 个方法论技能由 `apps/desktop/src-tauri/skills/*.md` 投放为 goose 配置目录 `skills/` 的应用托管全局技能 |
| 0055 | `0055-auto-effort-test-expectations.patch` | `agents/state_machine/tests/mod.rs` | 灰色 | unknown | unknown | 低 | 不外提：整个补丁只是把上游既有断言 `available_auto_efforts(.., Unspecified).is_empty()` 改成 `.len() == 5`（0055:9–14 删 5 增 10），而 `Unspecified` 返回全集正是 0050 的改动（0050:11 `AUTO_EFFORTS.into_iter().collect()`）；无新增测试、无独立修复，脱离 0050 应用后必挂，故随 0050 提 |
| 0056 | ~~`0056-methodology-skills.patch`~~（已删） | `skills/builtins/tdd.md`、`verify.md` | 已外移 | — | — | — | 2026-12-25 外移到 Zoder（同上），不再是 goose 内置技能 |
| 0057 | `0057-skill-semantics.patch`（合并 0057–0062，4 个原补丁） | `agents/platform_extensions/developer/mod.rs`、`agents/platform_extensions/developer/section.rs` | 灰色 | unknown | unknown | 中 | 合并 4 个私有/兼容补丁为单文件（0057、0060、0061、0062）；可提：`read_section` 新工具 427 行；上游是否接受新内置工具待议 |
| 0058 | ~~`0058-sdd-ledger-skill.patch`~~（已删） | `skills/builtins/sdd.md` | 已外移 | — | — | — | 2026-12-25 外移到 Zoder（同上），不再是 goose 内置技能 |
| 0059 | ~~`0059-plan-sdd-reference.patch`~~（已删） | `skills/builtins/plan.md` | 已外移 | — | — | — | 2026-12-25 外移：SDD 引用并入 Zoder 的 `plan.md` |
| 0063 | `0063-hook-event-surface.patch` | `agents/state_machine/session.rs`、`agents/state_machine/tool_hooks.rs`、`hooks/mod.rs`（+3） | 灰色 | unknown | unknown | 中 | 可提：扩展 Claude 兼容 hook 事件面；`WorktreeCreate/Remove` 是 Claude 事件名，非我方 worktree 逻辑 |
| 0064 | ~~`0064-companion-skill.patch`~~（已删） | `skills/builtins/companion.md` | 已外移 | — | — | — | 2026-12-25 外移到 Zoder（同上） |
| 0065 | `0065-disable-global-skills.patch` | `skills/mod.rs` | 灰色 | unknown | unknown | 中 | 可提：`GOOSE_DISABLE_GLOBAL_SKILLS` 开关，goose 命名空间、无 Zoder 字样 |
| 0066 | `0066-global-lifecycle-hooks.patch` | `agents/services.rs`、`config/base.rs`、`hooks/mod.rs`（+2） | 灰色 | unknown | unknown | 中 | 可提：全局 hooks 生命周期（配置变更/工作目录切换） |
| 0067 | `0067-agent-worktree-isolation.patch` | `agents/mod.rs`、`agents/services.rs`、`agents/subagent_worktree.rs`（+1） | 私有 | unknown | unknown | 低 | 不外提：子代理 worktree 隔离；临时目录前缀 `zoder-worktree-{}`，测试用 git 身份 `zoder@local` |
| 0068 | `0068-timeout-test-command.patch` | `agents/retry.rs` | 通用 | unknown | unknown | 低 | 低优先：测试用 `ping` 替代 `timeout.exe`，修 Windows 立即退出 |
| 0069 | `0069-skill-fork-agent.patch` | `agents/platform_extensions/summon.rs`、`agents/state_machine/ops_skills.rs` | 灰色 | unknown | unknown | 中 | 可提：技能 fork 到子代理，依赖 0053/0062 的执行语义 |
| 0070 | `0070-project-source-containment.patch` | `sources.rs` | 通用 | unknown | unknown | 高 | 可提：项目级技能源路径逃逸校验，含符号链接测试 |
| 0071 | `0071-source-layers.patch` | `acp/server/sources.rs`、`custom_requests.rs`、`skills/mod.rs` | 灰色 | unknown | unknown | 低 | 暂缓：`include_shadowed` 层列表目前只服务我方 UI |
| 0072 | `0072-claude-hook-exit-zero-and-plain-context.patch` | `hooks/mod.rs` | 灰色 | unknown | unknown | 中 | 拆两半：仅“exit 0 一律 Allow”是独立普适语义，可单独上游化；“纯文本 stdout 进上下文”依赖 0022 引入的 `additional_context_from_run`，两半的 diff 上下文又都基于 0009 的 `HookRun` 重构，需改写为上游形态再提 |
| 0073 | `0073-session-suggest.patch` | `acp/server/custom_dispatch.rs`、`acp/server/manage_sessions.rs`、`custom_requests.rs` | 私有 | unknown | unknown | 低 | 不外提：会话标题/提问建议是 Zoder UI 产品流程 |
| 0074 | `0074-hook-context-tool-pairing.patch` | `agents/session_hooks.rs`、`agents/state_machine/hooks_lifecycle.rs`、`oi-kit-provider-types/src/formats/openai.rs` | 灰色 | unknown | unknown | 中 | 与 hooks 兼容层同簇，依赖 0009 的 `HookRun` 上下文；单独提没有意义 |
| 0075 | `0075-tool-call-label-language.patch` | `acp/server.rs`、`acp/server/tool_calls/enrichment.rs`、`tool_call_labels.rs`（新增） | 灰色 | unknown | unknown | 中 | 可提：工具调用标签的语言选择是通用 ACP 展示能力，不绑定 Zoder UI |
| 0076 | `0076-command-policy-hardening.patch` | `permission/command_policy.rs`、`permission/command_policy_manager.rs` | 灰色 | #11399 | unknown | 高 | 与 0006 同簇（上游 #11399）；我方已实现整串全位置匹配与 `git -c` / `find -exec` 结构化检查，对应上游讨论里的复合命令与包装命令绕过风险 |
| 0077 | `0077-mcp-env-user-declared.patch` | `oi-kit-agent/src/mcp/stdio.rs` | 灰色 | unknown | unknown | 低 | 与 0042 同簇（secret 传递），依赖我方 secret broker 的约定 |
| 0078 | `0078-deep-contract-handshake.patch` | `acp/server.rs` | 私有 | unknown | unknown | 低 | 不外提：`_meta.zoder.deepContract` 是 Zoder 深度契约的握手载体，与 `ui/src/backendContract.json` 强绑定 |

## 汇总

| 分类 | 数量 | 编号 |
|---|---|---|
| 通用 | 16 | 0001, 0002, 0003, 0010, 0011, 0025, 0033, 0035, 0036, 0038, 0043, 0044, 0045, 0046, 0068, 0070 |
| 灰色 | 29 | 0004, 0006, 0007, 0009, 0012, 0013, 0026, 0029, 0030, 0034, 0037, 0039, 0047, 0048, 0049, 0050, 0053, 0055, 0057, 0063, 0065, 0066, 0069, 0071, 0072, 0074, 0075, 0076, 0077 |
| 私有 | 6 | 0041, 0051, 0052, 0067, 0073, 0078 |
| 已外移（不再有补丁） | 8 | 0005、0040（2026-12-25 分别由桥层丢弃 Origin、就绪探测改走上游 `/mcp-app-proxy` 替代）；0054、0056、0058、0059、0064（2026-12-25 内容型内置技能改由 Zoder 投放，见 `skill-layers` 规格修订）；0008（2026-12-25 断线待审批改由桥层保持 sidecar 连接实现） |
| 合计 | 51 | — |

按回推价值：高 9（0001、0002、0003、0006、0011、0013、0043、0070、0076）、中 27、低 15。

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
- **0005/0040**（已于 2026-12-25 外移删除，不再是补丁）：两者都改
  `acp/transport/mod.rs`。0005 加入 Tauri WebView 专用 origin，0040 复用既有 token
  中间件加 `/ready`。外移路径：0005 由 Zoder 桥在转发内置 sidecar 握手时丢弃
  `Origin` 头（`acp_bridge/ws_protocol.rs::rewrite_head`），桥本身即回环客户端；
  0040 由就绪探测改走上游既有 `/mcp-app-proxy?secret=` 鉴权路由。两条都不再需要
  上游为桌面壳放宽默认策略。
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

“上游已合并”列当前全为 `unknown`：仓库内没有任何补丁已合入上游的证据，取得证据前
不得填“是”。“上游 issue/PR”列在 2026-12-25 已从 `unknown` 补入检索到的真实编号，
只代表该主题在上游有对应线程，不等于上游接受了我方实现。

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
   `360f14ee4502bc815f57a632632dd516c983e816`（tag `v1.64.0`），以及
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
- 2026-12-25 三份上游对接材料**已获 owner 明确批准后发布**：
  - `0006-0076-command-policy.md`：对应上游 #11399（OPEN，维护者已定方向）。结论是**不能按现状
    提 PR**（与上游已定设计有四处冲突），可贡献的是 19 条单测覆盖的负面向量与一项 fail-open
    缺陷确认；**已以评论形式发布测试向量**：[#11399 issuecomment-8057529472](https://github.com/aaif-goose/goose/issues/11399#issuecomment-8057529472)。
  - `0008-pending-approval-replay.md`：对应上游 #11684（OPEN）与已关闭未合并的 PR #11668。
    结论是**不另开 PR**，**已在 #11684 下发布**“审批等待在传输终止时的最小可验证行为”与两个回归用例：[#11684 issuecomment-8057530538](https://github.com/aaif-goose/goose/issues/11684#issuecomment-8057530538)。
  - `efs-rename-fallback-cluster.md`：0010/0033/0035/0036/0038 五补丁合并提案，上游无对应线程；
    0010/0033/0036/0038 可直接应用（含 v1.64.0），0035 依赖 0006 不能随簇提。**已作为新 issue 提交**：[aaif-goose/goose#14534](https://github.com/aaif-goose/goose/issues/14534)。
- 2026-12-25 已把三个试点候选按 goose issue 模板提交为 issue（问题导向、不含代码级实现细节）：
  [#14540](https://github.com/aaif-goose/goose/issues/14540)（0001 Windows UTF-8 外壳，bug report）、
  [#14541](https://github.com/aaif-goose/goose/issues/14541)（0002 ACP Diff 输出，feature request）、
  [#14542](https://github.com/aaif-goose/goose/issues/14542)（0003 工具参数修复，feature request）。
  按上游贡献指南先建 issue、进入 Ready 前不提 PR；证据与发布正文见各自 `backport-candidates` 文档。
- 候选被上游拒收时，回到“灰色”并写明拒收理由与上游链接，同时把该候选说明标注为已撤回。

### 归属与触发

向上游提 issue/PR 是独立动作，需要 owner 明确批准；本文件与 `docs/goose/backport-candidates/`
只记录“已就绪 / 待讨论”的结论与证据，不代表已外发，也不代表上游接受。
