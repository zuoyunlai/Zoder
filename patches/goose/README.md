# 内置智能体后端 fork 补丁

本目录保存针对 `aaif-goose/goose` tag `v1.64.0`（commit `360f14ee`）的补丁。

0013–0015 于 2026-12-06 按 v1.62.0 的 `services.rs` 变更重做（扩展禁用字段与
`with_config` → `build` 重构）。

2026-12-24 基线由 v1.62.0 升至 v1.63.0：0052 的 workspace trust 过滤按 v1.63
重构后的子目录 hints 链路适配（`hint_files_for_tool_call_with_snapshot`），其余
补丁顺序应用通过；2026-12-26 基线由 v1.63.0 升至 v1.64.0：11 个补丁按 v1.64.0 上下文重生成，新增 `0079-v164-build-fixes.patch`（补 v1.64.0 新增的 `DeclarativeProviderConfig` 初始化字段），52/52 顺序应用通过；所有补丁文件统一为 LF（CRLF 补丁在 LF 检出上会被 `git apply` 拒绝）。

补丁分类、迁移/上游/回滚台账见 [`LEDGER.md`](LEDGER.md)（覆盖当前全部 52 个补丁）。

2026-12-25 减负（一）：新增 `0078-deep-contract-handshake.patch`，并外移 `0005-acp-tauri-origin.patch` 与
`0040-authenticated-ready-endpoint.patch`（详见 LEDGER 文末「外移 0040 与 0005」）。
就绪探测现走上游既有的鉴权路由 `/mcp-app-proxy?secret=<token>`；WebView 的 `Origin` 由 Zoder 桥在转发到
内置 sidecar 时丢弃，不再需要 goose 的 Tauri-origin 白名单。

2026-12-25 减负（二）：内容型内置技能外移——删除 `0054-builtin-skill-pack`、`0056-methodology-skills`、
`0058-sdd-ledger-skill`、`0059-plan-sdd-reference`、`0064-companion-skill` 五个补丁。7 个方法论技能
（brainstorm / debug / plan / tdd / verify / sdd / companion）改由 Zoder 投放：`prepare_goose_home` 把它们写入
`<goose 配置目录>/skills/<name>/SKILL.md`（goose 既有的全局技能目录），技能探测时再写入探测工作区
`.agents/skills`。

2026-12-25 减负（三）：删除 `0008-pending-approval-replay`。断线待审批改由 Zoder 桥处理：客户端断开时若仍有
未应答的 `session/request_permission`，`relay_sidecar` 不关闭 sidecar 连接、不下发/不透传 Close 帧，改为继续
读空服务端帧最多 `SIDECAR_LINGER_TIMEOUT`（600s）——goose 因此不会把待审批判为取消；重连后 UI 的
`session/load` 走上游既有的 `resend_pending_tool_permissions` 重发审批。宽限期结束或桥停止才关闭连接（届时
goose 才按上游行为取消）。补丁数降至 70 个；详见 LEDGER「外移 0008 断线待审批」。

2026-12-25 减负（四）：按子系统合并治理——把连续且同能力归属的 19 个补丁合并为 5 个：`0013-claude-hooks-core.patch`（0013–0024 共 12 个）、`0026-claude-hooks-compat-fixes.patch`（0026–0028）、`0030-claude-hooks-plugins.patch`（0030–0032）、`0041-secret-env-scrub.patch`（0041–0042）、`0057-skill-semantics.patch`（0057+0060–0062）。合并不改行为（合并后树的最终状态逐字节一致），补丁数 70 → **51**；下文仍按原子特性编号分节说明，实际文件以 `capability-map.json` 与本表为准。

## 补丁一览

| 编号 | 内容 |
|------|------|
| 0001 | Windows PowerShell/cmd UTF-8 编码预置 |
| 0002 | write/edit 工具向 ACP 回传结构化 diff |
| 0003 | 工具参数 JSON 修复（尾逗号、弯引号、外层引号） |
| 0004 | 按模型能力画像注入可靠性提示，连续解析失败升级为纯文本 |
| 0006 | 命令级审批策略（allow / prompt / forbidden）与审批学习 |
| 0007 | 声明式 provider 的超时、重试与退避参数 |
| 0009 | 加载 Claude Code `settings.json` 的 command hooks |
| 0010 | 配置保存遇到跨设备 rename 失败时回退为复制 |
| 0011 | 放宽定时任务名称校验，支持中文等文件名合法字符 |
| 0012 | 扩展列表同时返回未配置的官方可用扩展 |
| 0013 | `0013-claude-hooks-core.patch`：Claude Code hooks 核心兼容层（合并 0013–0024：mcp_tool/prompt/agent hooks、Windows 路径、statusMessage、PreCompact/SubagentStop/Notification/SessionEnd、显式 shell、hookSpecificOutput 与 additionalContext、matcher 上下文、async 语义等） |
| 0025 | Windows 测试兼容（路径分隔符、CRLF、feature 相关断言） |
| 0026 | `0026-claude-hooks-compat-fixes.patch`：Claude hooks 兼容修复与生命周期（合并 0026–0028：MCP matcher 别名、阻塞事件 async、tool_response/tool_use_id、技能与子代理 frontmatter hooks、跨重连保留、子代理事件顺序、SessionEnd 并发等） |
| 0029 | 重生成支持：删除最后一条用户消息及其回复后再重新发送 |
| 0030 | `0030-claude-hooks-plugins.patch`：Claude 插件 hooks 加载、项目级启用与安全缓存（合并 0030–0032） |
| 0033 | `permission.yaml` 保存遇到跨盘 rename 失败时回退为复制 |
| 0034 | 工具输出密钥脱敏：敏感环境变量的值在工具文本中替换为 `[redacted]` |
| 0035 | 用户级 `command_rules.yaml` 保存遇到跨盘 rename 失败时回退为复制 |
| 0036 | sources 目录与 provider registry 缓存写入的 EFS rename 回退 |
| 0037 | 工具结果的机器可读 outcome：拒绝/解析/不可用/执行失败写入 `_meta.goose.outcome` |
| 0038 | 插件安装/移动写入遇到跨盘 rename 失败时回退为复制 |
| 0039 | outcome 覆盖补全：权限取消、hook 拒绝、过期审批、过期工具的解析错误 |
| 0041 | `0041-secret-env-scrub.patch`：shell 与 MCP stdio 子进程启动前移除 `ZODER_SECRET_ENV_NAMES` 密钥（合并 0041–0042） |
| 0043 | Windows 图片路径检测：支持盘符、反斜杠与 shell 转义 |
| 0044 | rustfmt：两处长测试断言换行 |
| 0045 | 测试统一 `env_lock`，修复 `GOOSE_PATH_ROOT` 并行竞争 |
| 0046 | logging 测试使用临时根 + `env_lock` |
| 0047 | ACP session/fork：按 `keepThroughMessageId` 精确分支、写 `parent_session_id` 并清除定时/配方/扩展继承；prompt 响应返回 `promptMessageId` |
| 0048 | 工具输出补全脱敏：内置 token 模式 + 用户级 `redaction.yaml` 自定义规则（文本与 resource），等长掩码 |
| 0052 | 工作区信任门：会话创建时快照信任；按会话过滤 hints/技能/hooks/插件/MCP/agents/recipes/checks |
| 0057 | `0057-skill-semantics.patch`：技能语义包（合并 0057/0060/0061/0062：Markdown 分节读取 `read_section`、技能工具与模型覆盖、代理 frontmatter 执行、技能上下文 fork） |
| 0065 | 全局技能隔离：`GOOSE_DISABLE_GLOBAL_SKILLS=1` |
| 0068 | 超时测试改用 `ping`，避免 Windows `timeout.exe` 在 stdin 重定向下立即退出 |
| 0073 | `_goose/unstable/session/suggest`：每轮结束后生成下一个建议问题 |
| 0075 | 工具调用生成标题跟随客户端界面语言（`toolCallLabelLanguage`） |
| 0076 | 命令策略加固：包装命令全位置匹配、结构化 `git -c`/`find -exec`、内置规则补齐、项目规则主目录 `.zoder/` |
| 0077 | MCP stdio 清理保留条目显式声明的环境变量（用户配置优先于脱敏清理） |
| 0078 | `initialize` 握手在 `agentCapabilities._meta.zoder.deepContract` 声明深度契约版本与能力清单（与 `ui/src/backendContract.json` 同步） |

## 使用

```powershell
powershell -File scripts/build-goose.ps1
```

脚本会：

1. 确保 `.build/goose` 存在并重置到 tag；
2. 按文件名顺序应用本目录的 `*.patch`；
3. 用 `RUSTUP_TOOLCHAIN=stable` 构建 `goose-cli`；
4. 原子替换桌面端 sidecar。

只应用补丁、不构建：

```powershell
powershell -File scripts/build-goose.ps1 -SkipBuild -SkipCopy
```

## 验证补丁集

先用 `-SkipBuild -SkipCopy` 从干净 tag 依次应用全部补丁，再运行定向测试：

```powershell
powershell -File scripts/build-goose.ps1 -SkipBuild -SkipCopy
powershell -File scripts/test-goose-patches.ps1
powershell -File scripts/test-goose-patches.ps1 -Full
```

测试脚本覆盖：JSON 修复、PowerShell UTF-8、edit diff、ACP diff 转换、能力画像、
解析失败升级、Tauri Origin、命令策略、provider 可靠性、审批重放与 Claude hooks。
`-Full` 额外运行 goose 完整 lib 套件（跳过 `gcpauth`、`command_auth`、
`claude_code` 三组认证测试）。

GitHub Actions 每周日运行一次完整测试（`.github/workflows/patch-tests.yml`），
也可手动触发。

## 兼容性校验（不构建）

`scripts/check-patch-compat.ps1` 默认取上游最新 semver tag，浅克隆到
`.build/patch-compat`，按文件名顺序执行 `git apply --check`；任一补丁失败即退出码 1。
它用于升级前的第一道门禁，不编译。

```powershell
powershell -File scripts/check-patch-compat.ps1
powershell -File scripts/check-patch-compat.ps1 -Pinned
powershell -File scripts/check-patch-compat.ps1 -Tag v1.62.0 -Keep
powershell -File scripts/check-patch-compat.ps1 -All
```

- `-Pinned`：读取 `scripts/build-goose.ps1` 的 tag，校验当前实际构建的版本；不能与 `-Tag` 同时使用；
- `-Tag`：指定版本，默认最新 tag；
- `-All`：首个失败后继续检查后续补丁（后面的失败可能是前面被跳过导致的）；
- `-Keep`：保留克隆目录，方便看冲突文件；
- 报告写入 `.build/patch-compat/report-<tag>.json`。

GitHub Actions 每天跑一次（`.github/workflows/patch-compat.yml`），补丁目录或脚本
变更时也会触发；失败会把每个补丁的状态和错误写进 job summary。

## EFS / 跨盘 rename 回退

Windows 在 EFS 加密或重定向目录下，`rename` / `NamedTempFile::persist` 可能返回
`ERROR_NOT_SAME_DEVICE`（CrossesDevices），即使源和目标在同一卷。涉及配置写入的
补丁统一采用“失败后复制”的回退：

| 补丁 | 写入点 |
|---|---|
| 0010 | `config/base.rs` 配置保存 |
| 0033 | `config/permission.rs` → `permission.yaml` |
| 0035 | `permission/command_policy_manager.rs` → `command_rules.yaml` |
| 0036 | `sources.rs` 源目录；provider registry 缓存 |
| 0038 | `plugins/*` 安装/移动目录 |

未做回退的路径：`private_file.rs` 的 Windows `MoveFileExW`（涉及 owner-only ACL，
不能简单复制）、`permission_store.rs`（当前无调用方）、gateway/roam/CLI update（未使用）。

## 添加补丁

1. 先回答三问并记录在 PR/台账里：桥层能否只凭 ACP JSON-RPC 观察并确定性执行？上游是否会接受？是否必须进程内且挂在 `ui/src/backendContract.json` 的哪个能力 ID 下？（见 ADR 0009）
2. 在 `.build/goose` 中修改代码；
3. 生成只含本次改动的 diff（对当前补丁链基线做差，不要把之前 77 个补丁一起导出）并保存为 `patches/goose/000N-name.patch`；
4. 在 `patches/goose/capability-map.json` 登记该补丁的 `capabilityId` 或维护类别（`test-format` / `upstream-candidate` / `bridge-candidate`）与 `upstreamStatus`；
5. 在干净 tag 上验证脚本可重复应用；若新增/调整深度能力，同步 `ui/src/backendContract.json` 与 `0078-deep-contract-handshake.patch` 的版本与清单；
6. 提交补丁文件，不要提交 `.build/goose`。

补丁必须保持上游 Apache-2.0 许可与版权声明；不要引入与发行版品牌相关的内容。校验：`npm run check:backend-contract` 与 `scripts/check-patch-weight.ps1 -FailOnRegression`。

## 0012 可用扩展列表

`0012-available-extensions.patch` 在 `config/extensions/list` 响应中新增
`available` 字段，返回编译进二进制的官方扩展里尚未写入配置的那些。桌面端据此把扩展
分成“默认扩展”和“可用扩展”；可用扩展首次启用时通过 `config/extensions/add`
写入配置。

## 0048 工具输出 token 脱敏

`0048-redact-token-patterns.patch`：在 0034 的环境变量值替换之后，再扫描工具输出的
`Text` 与 `resource.text`，命中内置 token 模式（Anthropic、OpenAI、Google、AWS、
GitHub、Stripe、Slack、JWT）或用户级
`<GOOSE_PATH_ROOT>/config/redaction.yaml` 中 `patterns` 列表的正则时，替换为等长
`*`。无法解析的规则文件与非法正则会忽略并记录警告，不影响启动。

```yaml
patterns:
  - 'internal-[A-Za-z0-9]{12}'
```

## 0046 logging 测试环境隔离

`0046-logging-env-lock.patch`：logging 的四个目录测试在临时 `GOOSE_PATH_ROOT`
下持有 `env_lock`，避免并行时读到其他测试临时修改的根目录。

## 0045 测试 env_lock 统一

`0045-env-lock-tests.patch`：`acp/server/apps.rs`、`goose_apps/cache.rs`、
`hints/load_hints.rs` 的测试不再直接 `set_var`，统一用 `env_lock::lock_env`。

## 0043 Windows 图片路径检测

`0043-windows-image-path-detection.patch`：`detect_image_path` 原先只从 `/` 找路径
起点，Windows 的 `C:\...\image.png` 检测不到；现在识别盘符/UNC/反斜杠，并允许后续
扩展名延长同一候选；`clean_path` 保留 `\.` 作为路径分隔符（`.tmp` 目录）。

## 0042 MCP 密钥环境清理

`0041-secret-env-scrub.patch`：

- 启动 stdio MCP server 时同样移除 `ZODER_SECRET_ENV_NAMES` 列出的 provider Key 与 sidecar secret，避免 MCP 工具把环境变量回显给模型；
- Docker 容器路径通过显式 `-e` 只传用户配置的变量，不受影响。

## 0041 shell 密钥环境清理

`0041-secret-env-scrub.patch`：

- 桌面端启动 sidecar 时额外写入 `ZODER_SECRET_ENV_NAMES`（所有注入的 provider Key 名 + `GOOSE_SERVER__SECRET_KEY`）；
- shell 工具创建子进程前移除这些环境变量，避免模型通过 `env`/`printenv` 或子进程读到 API Key；sidecar 自身仍保留它们用于 provider 调用。

## 0039 outcome 覆盖补全

`0039-tool-outcome-coverage.patch`：

- 权限请求被取消时写入 `cancelled`（区分用户拒绝）；
- hook 拒绝写入 `policy_denied`（source `hook`）；
- 过期审批写入 `approval_expired`，过期工具的参数解析失败写入 `parse_error`；
- 工具卡新增“审批已过期”标签。

## 0037 工具结果 outcome

`0037-tool-outcome-meta.patch`：

- `add_error_response` 为审批拒绝、命令策略拒绝、参数解析失败、工具不可用/未处理写入 `CallToolResult.meta.__goose_tool_update_meta.outcome = {code, source, retryable}`；
- ACP 转换把 trusted meta 提升为 `_meta.goose.outcome`；失败的 MCP 工具结果若没有显式 outcome，补 `tool_error`；
- UI 在工具卡显示“已拒绝 / 策略拒绝 / 参数解析失败 / 工具不可用 / 未执行 / 执行失败”标签，并保留旧的文本回退。

## 0034 工具输出密钥脱敏

`0034-redact-tool-secrets.patch`：

- `ExtensionManager::sanitize_result` 在扩展返回 ToolResult 后扫描文本内容，把来自 `API_KEY`、`*_KEY`、`TOKEN`、`SECRET`、`PASSWORD` 环境变量且长度 ≥ 12、不含空白的值替换为 `[redacted]`；
- 密钥列表在 sidecar 生命周期内缓存；只替换完整值，避免影响正常输出；图片等非文本内容不变。

## 0032 Claude 插件安全与缓存失效

`0030-claude-hooks-plugins.patch`：

- `enabledPlugins` 按 Claude 优先级合并（用户 → 项目 `settings.json` → `settings.local.json`），高优先级的 `false` 会覆盖低优先级的 `true`；`disabledPlugins` 仍作为全局拒绝集合；
- 项目插件规则缓存改为对项目设置、用户设置、`installed_plugins.json`、已解析插件的根路径与 `hooks/hooks.json` 内容做哈希，用户启用/停用插件、切换版本目录或修改 hooks 后无需重启 sidecar；
- 校验插件键的 `name` / `marketplace` 只能是单一普通路径分量，缓存目录与版本目录 canonicalize 后必须仍在 `~/.claude/plugins/cache` 下，阻止 `..`、绝对路径、盘符和符号链接逃逸；返回给 hook 的插件根保持普通路径，避免 `\\?\` 进入 `PLUGIN_ROOT`/`CLAUDE_PLUGIN_ROOT`。

## 0031 项目级 Claude 插件启用

`0030-claude-hooks-plugins.patch`：

- `for_project` 按会话工作区重新计算 Claude 插件 hooks：项目 `.claude/settings*.json` 的 `enabledPlugins` 可以启用用户级未启用的插件，`disabledPlugins` 可以覆盖用户级启用；
- 项目插件规则按项目设置文件的 mtime 缓存，避免每次工具调用都读取插件目录；项目设置修改后自动失效，用户级插件变更仍建议重启应用。

## 0030 Claude 插件 hooks

`0030-claude-hooks-plugins.patch`：

- 读取 `~/.claude/settings.json`（及项目 `.claude/settings*.json`）的 `enabledPlugins`/`disabledPlugins`；
- 通过 `~/.claude/plugins/installed_plugins.json` 解析已安装插件目录，缺失时回退到 `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>`；
- 加载插件 `hooks/hooks.json`，展开 `${CLAUDE_PLUGIN_ROOT}` 并注入 `CLAUDE_PLUGIN_ROOT` 环境变量；
- `${CLAUDE_PROJECT_DIR}` 延迟到会话创建时按实际工作目录替换；
- 支持 command hook 的 `powershell` 字段（Windows 优先使用）。

## 0029 重生成支持

`0029-regenerate-truncate.patch`：

- 新增 ACP 自定义请求 `_goose/unstable/session/conversation/truncate_last_user`，删除最后一条可见用户消息及其之后的回复；
- UI 的“重新生成”先调用该请求，再重新发送原消息，避免在会话历史中重复同一条用户消息。

## 0028 hooks 生命周期修复

`0026-claude-hooks-compat-fixes.patch`：

- 会话级 hooks 不再在 `release`（断线重连、LRU 驱逐、归档）时清除，只在删除会话或子代理结束时清除，技能 guards 重新打开会话后仍然有效；
- `SubagentStart` 在代理 hooks 注册后触发；子代理的 `SessionEnd`/`SubagentStop` 在其规则清除前触发，同一结束流程不会重复发事件；
- 技能 hooks 改为在加载结果出现后注册，覆盖 `load_skill` 与斜杠命令两条路径，被拒绝的加载不会安装 hooks；
- 全局 `~/.claude/settings.json` 的 `${CLAUDE_PROJECT_DIR}` 按实际会话工作目录重绑定；
- 同一来源重新加载时替换旧规则（不再残留旧动作），规则指纹包含参数与提示词内容；
- `SessionEnd` hooks 并发执行，多个 1 秒上限的 hook 不再串行拖慢关闭；
- `SessionEnd`/`Notification`/`SubagentStart`/`SubagentStop` 负载包含 `cwd`；
- 加载会话时补发 `SessionStart`（matcher=`resume`）；
- 技能编辑器保存时保留顶层 `hooks` 字段。

## 0027 技能与子代理 frontmatter hooks

`0026-claude-hooks-compat-fixes.patch`：

- `SKILL.md` 与代理 `.md` 的 frontmatter 支持顶层 `hooks:`（技能也可写在 `metadata.hooks`），格式与 Claude `settings.json` 相同；
- 加载技能（`load_skill`）后，其 hooks 注册到当前会话并作用于后续工具调用；子代理在 `prepare_subagent` 时注册其代理文件的 hooks；
- hooks 规则按会话隔离，其他会话不可见；子代理结束（会话释放）时自动清除，重复加载会按规则指纹去重。

## 0026 Claude hooks 兼容修复

`0026-claude-hooks-compat-fixes.patch`：

- Claude 设置中的 MCP matcher（如 `mcp__github__.*`）同时匹配 goose 的 `server__tool` 名称，`if` 条件里的 `mcp__` 前缀也会被剥离，避免复制的 deny hook 静默失效；
- 阻塞事件（PreToolUse、Stop、UserPromptSubmit、PostToolUse 等）不再丢弃 `async`/`asyncRewake` command hook，而是在后台执行；
- PostToolUse/PostToolUseFailure 的 hook 负载包含 Claude 的 `tool_response` 与 `tool_use_id`，同时保留 `tool_output`/`tool_call_id`；
- `hookSpecificOutput.additionalContext` 不再当作 UI 状态提示，而是作为隐藏用户消息进入模型上下文（PreToolUse、PostToolUse、UserPromptSubmit、SessionStart、steer）；
- UserPromptSubmit 在保存用户消息前评估，被拒绝的提示词不再留在会话里；子代理任务只触发非阻塞 hook，不会因 deny 中止委派。

## 0025 Windows 测试兼容

`0025-windows-test-compat.patch` 仅修改上游测试，使其在 Windows 上通过：

- 插件 MCP 配置、插件发现、sources 的路径断言按分隔符归一化；
- git 检出的 CRLF 在插件内容断言前归一化；
- 绝对路径测试使用平台对应的绝对路径；
- 扩展变更测试改用始终编译的 `todo` 平台扩展（原 `analyze` 依赖 tree-sitter feature）。

效果：`cargo test -p goose --lib -- --skip gcpauth --skip command_auth --skip claude_code`
在 Windows 上 2129 项通过、0 失败（另有一个依赖 HOME 环境的提示测试在并行下偶发）。

## 0024 async 语义与阻断反馈

`0013-claude-hooks-core.patch`：

- 阻塞事件（PreToolUse/Stop）不再执行 `async` action（与 Claude 一致：async
  hook 不参与判定）；需要执行器的 async action 改为内联执行，不再因缺少 executor 失败；
- `UserPromptSubmit` 的拒绝会中止本轮提示，错误信息带 hook 原因；
- `PostToolUse` 的 `decision:"block"` 会作为隐藏反馈消息写入会话，模型下一轮可见；
- `asyncRewake`：异步 command hook 以退出码 2 结束时，把输出写入会话（隐藏用户
  消息），实现对模型的“唤醒”；
- matcher 的简单名允许空格，`mcp__server__tool` 会映射到 goose 的
  `server__tool`。

仍未支持：技能/子代理 frontmatter 中的 hooks（需要在技能激活的回合动态挂载，
超出当前静态加载范围）。

## 0023 matcher 上下文

`0013-claude-hooks-core.patch` 为带 matcher 的规则补上上下文：

- `SessionStart` 的 matcher 上下文为 `startup`（首个提示时触发）；
- `Notification` 的 matcher 上下文为 `permission_request`；
- `PreCompact` 已有 `manual`/`auto`。

此前这些事件未设置 matcher 上下文，`matcher: "startup"` 之类的规则会被静默跳过。

## 0022 hookSpecificOutput 与超时预算

`0013-claude-hooks-core.patch`：

- 解析 `hookSpecificOutput`：`permissionDecision` 的 `deny`（含
  `permissionDecisionReason`）、`allow`、`ask`；`ask` 在当前架构下以拒绝处理并在
  原因中说明，避免绕过审批模型；
- `additionalContext` 在 PreToolUse 链结束后作为状态提示（`statusMessage` 通道）
  展示，同时进入模型上下文；
- SessionEnd 的每个 hook 动作超时收敛到 1 秒，模拟 Claude 的共享 1.5 秒预算。

## 0021 hooks 兼容批次

`0013-claude-hooks-core.patch` 一次性修正多项 Claude 兼容性：

- `onFailure`（camelCase，同时兼容 `on_failure`）生效，枚举接受 `continue`/`block`；
- hook 输入负载同时输出 `hook_event_name`、`cwd`、`trigger`，与 `event`、`working_dir` 并存；
- 新增 `SubagentStart` 事件，在子代理开始运行时触发；
- `decision: "approve"` 与 `"allow"` 等价；
- Stop hook 的 `statusMessage` 现在会作为内联系统通知展示（此前被丢弃）；
- 项目 hooks 在 base 管理器已加载项目设置时不再重复追加（避免同一 hook 执行两次）；
- Auto 模式下命令策略拒绝优先于安全告警的既有测试改为断言策略拒绝（**行为不变**，仅修正测试期望）。

## 0020 Hook shell 字段

`0013-claude-hooks-core.patch` 支持 command hook 的 `shell` 字段：`bash`/`sh` 走
`sh -c`，`powershell`/`pwsh` 走 PowerShell（即使系统有 `sh`）；未知值忽略并回退到
默认行为（Windows 无 `sh` 时自动使用 PowerShell）。`args` 非空时仍走 exec 形式，
不受 `shell` 影响。

已验证：`shell: "powershell"` 的 hook 使用 PowerShell 语法（`if (1 -eq 1) {...}`）
写入标记文件；shell 名称归一化有单元测试。

## 0019 Notification 与普通会话 SessionEnd

`0013-claude-hooks-core.patch`：

- 新增 `Notification` 事件：工具有待审批请求时触发，`message` 为
  “需要审批：<工具名>”，可用于桌面通知等；
- 普通会话在 ACP `session/close` 与 `session/delete` 前触发 `SessionEnd`
  （此前只有子代理会触发）。

已验证：`Notification` hook 收到带工具名的 message；关闭/删除路径编译通过，
`SessionEnd` 子代理路径仍由既有测试覆盖。

## 0018 PreCompact 与 SubagentStop

`0013-claude-hooks-core.patch` 新增两个 Claude 事件：

- `PreCompact`：在应用压缩效果前触发，`matcher_context` 为 `manual`（当轮由
  `/compact` 或 `/summarize` 触发）或 `auto`；hooks 在压缩前运行，不可阻塞。
- `SubagentStop`：子代理结束时与 `SessionEnd` 一并触发。

已验证：`/compact` 与普通轮次的 `PreCompact` payload 分别报告 manual/auto；
取消父轮次时子代理同时收到 `SessionEnd` 与 `SubagentStop`。

## 0017 Hook statusMessage

`0013-claude-hooks-core.patch` 支持 Claude rule 级的 `statusMessage`：命中的规则
在 PreToolUse 链执行后把状态文本带回，轮次循环以 `InlineMessage` 系统通知发送；
ACP 客户端声明 customNotifications 时显示为 `status_message` 提示。

已验证：项目配置带 `statusMessage: "正在检查策略"` 的 PreToolUse hook，真实模型执行
shell 时客户端收到该状态提示，命令正常执行。

## 0016 Windows hook 路径

`0013-claude-hooks-core.patch` 在 Windows 上把 `PLUGIN_ROOT` / `CLAUDE_PROJECT_DIR`
展开为带正斜杠的路径。此前 `${PLUGIN_ROOT}/hook.sh` 展开成 `C:\...\hook.sh`，在
`sh -c` 中反斜杠被当作转义符吞掉，hook 以 127 退出且根本不执行。修复后
hooks_lifecycle、stop hook 等依赖 shell 的测试在 Windows 上恢复通过。

## 0015 Agent hooks

`0013-claude-hooks-core.patch` 支持 `type: "agent"` 的 hook：通过 summon 的 `delegate`
工具创建无工具子会话，再由 `ForegroundSubagentRunner::run_to_output` 等待最终输出；
子代理输出中的 `{"summary": "..."}` 会展开，随后按 command stdout 规则解析决策。
默认超时 60s，支持可选的 `agent` 名称（指定来源）与 `if` 条件。

已验证：项目配置 PreToolUse 的 agent hook，真实模型请求执行 shell 时，子代理返回
`agent policy`，命令被拒绝且未执行。子代理内部不会再执行 agent hook（防递归）。

## 0014 Prompt hooks

`0013-claude-hooks-core.patch` 支持 `type: "prompt"` 的 hook：把 hook 的 prompt 与事件
JSON 交给会话当前 provider/模型判定，模型输出按 command stdout 规则解析，可返回
`{"decision":"block","reason":"..."}`；默认超时 30s。工具事件通过 `ToolSnapshot`
持有的服务弱引用执行，生命周期事件直接使用服务执行器。

已验证：项目配置 PreToolUse 的 prompt hook，真实模型请求执行 shell 时，策略模型返回
`prompt policy`，命令被拒绝且未执行。`agent` 类型由 0015 实现。

## 0013 MCP 工具 hooks 的生命周期支持

`0013-claude-hooks-core.patch` 让 `SessionStart`、`UserPromptSubmit`、`Stop` 等
生命周期事件也能执行 `mcp_tool` hook：`StateMachineServices` 保存自身的弱引用，
按会话获取 `ToolSnapshot` 并调用 MCP 工具；Stop hook 的阻塞决策同样生效。

已验证：`UserPromptSubmit` 的 `mcp_tool` hook 在真实会话中调用到 MCP server，模型
正常回复；工具事件的拒绝路径（PreToolUse）此前已用真实 MCP server 验证。

## 0011 定时任务中文名称

`0011-schedule-unicode-names.patch` 放宽定时任务的名称校验：名称会直接用作调度
recipe 的文件名，因此只拒绝文件名非法字符（`< > : " / \ | ? *` 与控制字符）、
Windows 保留设备名（`CON`、`PRN`、`AUX`、`NUL`、`COM1`–`COM9`、`LPT1`–`LPT9`）
以及以句点或空格结尾的名称；中文、全角标点等均可使用。

已验证：用 ACP 请求创建「每日巡检」「巡检（每日）」均成功；「a/b」「CON」
「巡检.」被拒绝并返回 `Invalid params`。

## 0010 配置保存回退

`0010-config-save-fallback.patch` 修复 Windows 上保存偏好（`autoCompactThreshold`
等）时报 `ERROR_NOT_SAME_DEVICE` 的问题：配置目录被重定向或启用 EFS 时，
`rename` 临时文件会跨设备失败。现在 rename 失败后退回 `copy` 覆盖目标文件并删除
临时文件；正常路径仍是原子 rename。

已验证：把 `autoCompactThreshold` 设为 0.01 后触发自动压缩，客户端依次收到
“Exceeded auto-compact threshold”“Compacting the conversation”“Compaction
complete”“Context compacted — earlier messages archived”；随后恢复原配置。

## 0009 Claude 设置 hooks

`0009-claude-settings-hooks.patch` 让 goose 同时加载 Claude Code 的 command hooks：

- 来源：`~/.claude/settings.json`、`<workspace>/.claude/settings.json`、
  `<workspace>/.claude/settings.local.json`；项目级设置按会话工作目录加载，
  不同工作区的会话互不影响；
- 决策支持顶层 `decision`/`reason` 与 Claude `hookSpecificOutput.permissionDecision`
  （allow/deny/ask）；`additionalContext` 作为状态提示展示并进入模型上下文；
- 支持 `type: "command"` 与 `type: "http"`：http hook 以 JSON POST 事件负载，
  响应体按 command 的 stdout 规则解析（`{"decision":"block","reason":...}` 可拒绝）；
  headers 支持 `${ENV}` 与 `${CLAUDE_PROJECT_DIR}` 展开；本机地址不走系统代理，
  响应体上限 1 MB；
- command hook 支持 `shell`（`bash`/`sh`、`powershell`/`pwsh`）、`args`（有 args 时
  走 exec 形式，不经 shell）与 `async`
  （仅非阻塞事件后台执行；PreToolUse 仍同步执行以保证决策生效）；
- `if` 支持常用子集：`Bash(前缀:*)`、`Bash(精确命令)`、含 `*` 的命令 glob，
  以及 `Edit`/`Write` 等文件工具的路径 glob（`*`、`**`，相对路径按任意深度匹配）；
  无法解析或无法判断的规则按“继续运行”处理，避免漏掉拒绝型 hook；
- `mcp_tool` 在工具事件（PreToolUse/PostToolUse/Before* /After*）中调用会话已配置的
  MCP 工具，结果文本按 command stdout 规则解析；工具事件使用快照执行器，生命周期事件
  由 0013 的服务执行器调用；
- `prompt` 使用会话 provider 执行模型判定，响应按 command stdout 规则解析，默认超时
  30s；`agent` 通过子代理执行判定（0015），默认超时 60s；
- 事件名与 goose 相同的（`PreToolUse`、`PostToolUse`、`UserPromptSubmit`、
  `SessionStart`、`SessionEnd`、`Stop`、`PreCompact`、`SubagentStop`、`Notification` 等）生效，其余事件忽略；
- 简单 matcher（字母数字、`_`、`-`、`|`、`,`）按 Claude 语义锚定为精确匹配，
  并映射常用工具名：`Bash`→`developer__shell`/`shell`、`Edit`/`Write`→
  `developer__edit`/`edit`、`developer__write`/`write`、`Glob`/`Grep`→
  `developer__tree`/`tree`；含正则元字符的 matcher 原样使用；
- 命令中的 `${CLAUDE_PROJECT_DIR}`/`$CLAUDE_PROJECT_DIR` 在加载时替换为项目目录，
  同时作为环境变量传给 hook；Claude hooks 在会话项目目录下运行；command hooks
  默认超时 600s；
- Windows 上没有 `sh` 时改用 PowerShell 执行，避免 GUI 启动的 sidecar 无法运行
  hooks；传给 hook 的 Windows 路径会去掉 `\\?\` 前缀。

桌面端同时把 `CLAUDE.md` 补进已有配置的 `CONTEXT_FILE_NAMES`，与 `AGENTS.md`
一起加载；UI 通过 `_goose/unstable/session/update` 的 `status_message` 显示
“上下文已压缩”等提示。

## 0008 已外移到桥层（原待审批请求重放）

`0008-pending-approval-replay.patch` 已删除（2026-12-25）。现在由 Zoder 桥的
`relay_sidecar` 处理：客户端断开时若有未应答的 `session/request_permission`，桥不关闭
sidecar 连接、不透传 Close 帧，继续读空服务端帧直至重连或宽限期（600s）结束；客户端重连后
UI 的 `session/load` 触发上游既有的待审批重发。若无人重连，宽限期结束关闭连接后由 goose
按上游行为取消。行为细节见 `docs/specs/attention-queue/PRODUCT.md` 与 `LEDGER.md`。

## 0007 Provider 可靠性与降级

`0007-provider-reliability.patch` 让声明式（OpenAI 兼容）provider 支持可靠性参数：

- `timeout_seconds`：请求超时，默认 600s；
- `max_retries`：瞬时错误重试次数（上限 100）；
- `initial_retry_interval_ms` / `max_retry_interval_ms`：指数退避区间。

重试仍走 goose 现有链路：`RateLimitExceeded`（429）优先使用 `Retry-After`，其次
指数退避；流式请求在首个 token 前失败也会重试。桌面端预设统一写入 600s / 3 次 /
1s→30s，并在启动时为旧预设补齐缺失字段（不覆盖用户已设置的值）。设置界面展示可靠性
参数与降级阶梯；会话中检测到工具参数解析失败时显示降级提示。

## 0006 命令级审批

`0006-command-policy.patch` 在 `PermissionInspector` 之前执行命令前缀策略。

工具权限与命令规则的优先级（`permission_inspector.rs` 实测）：命令规则的
`forbidden` 始终拒绝，即使该工具被设为 `always_allow`；工具权限的 `never_allow`
高于命令规则的 `allow`/`prompt`；没有匹配命令规则时按工具权限
`always_allow`/`ask_before`/`never_allow` 决定，未配置则回落到模式的默认行为。

规则文件：
- 用户级：`%APPDATA%\Block\goose\config\command_rules.yaml`
- 项目级：`<workspace>\.zoder\command_rules.yaml`

项目级规则只能收紧（`prompt`/`forbidden`），不能放行；`allow` 请写在用户级规则。

决策：`allow` / `prompt` / `forbidden`；最严格者优先。内置规则覆盖破坏性命令、shell/解释器，以及会直接执行任意代码的入口（`iex`、`Start-Process`、`git -c`、`npx` 等），是用户 `allow` 不能覆盖的硬底线。`auto` 模式下 `prompt` 规则转为拒绝（该模式没有审批界面）。

“始终允许”不学习 shell/解释器前缀；对受内置 `prompt` 覆盖的命令也不学习 `allow` 前缀。显式 `prompt`/`forbidden` 规则优先于学习到的 `allow`。“始终拒绝”会记住命令的前 3 个 token（含参数）。`2>&1`/`1>&2` 等流合并不会让 `allow` 降级；写入文件的重定向仍会要求审批。

## 0049 TypeSafe 决策端点可配置

`0049-typesafe-decision-endpoint.patch` 让“自动思考强度”读取以下配置：

- `TYPESAFE_BASE_URL`：官方 TypeSafe 主机或 OpenAI 兼容中转地址；
- `TYPESAFE_API_STYLE`：`typesafe`（默认）或 `openai`；
- `TYPESAFE_MODEL`：决策模型，默认 `jev-latest`。

`openai` 模式把 effort 选项拼成提示词，POST 到 `/v1/chat/completions` 并解析
`{choice, confidence, probabilities}`，适用于国内可访问的兼容端点（例如蚂蚁数科 MaaS）。

## 0050 自定义 Provider 的自动思考强度

`0050-auto-effort-custom-providers.patch` 让未声明 thinking-effort 的 provider 也参与自动思考强度：
`available_auto_efforts` 对 `ThinkingEffortSupport::Unspecified` 返回全部档位。是否真正把档位传给
模型仍由 provider 决定；支持 `reasoning_effort` 的兼容端点会生效，不支持的模型会忽略该值。

## 0051 按需密钥代理

`0051-secret-broker.patch` 让 `Config::get_secret` 在环境变量与 goose 自身 keyring 都未命中时，
向 `ZODER_SECRET_BROKER_URL`（只允许 loopback HTTP）请求密钥，并用 `ZODER_SECRET_BROKER_TOKEN`
校验；成功结果在当前进程内缓存，失败结果不缓存。桌面端据此不再把全部 provider Key 注入
sidecar 环境，而是在 provider 真正需要时按名称取用。





## 0053 技能 frontmatter 执行与子代理记忆

`0053-skill-frontmatter-execution.patch`：

- `SKILL.md` 顶层字段（`user-invocable`、`disable-model-invocation`、`allowed-tools`、`paths`、`model` 等）不再丢弃，进入 `SourceEntry.properties`；嵌套 `metadata` 仍保留，顶层字段优先；
- 注入给模型的技能列表跳过 `disable-model-invocation: true`；`paths` 非空时，只在会话已出现的文件路径匹配 glob 时才注入；
- 斜杠命令列表跳过 `user-invocable: false` 的技能；
- 代理 `.md` 的 `memory: user|project|local` 生效：委派时读取 `MEMORY.md` 前 200 行注入指令，文件缺失时创建，并要求子代理完成后更新；
- 技能编辑保存时，已知顶层字段写回顶层而不是塞进 `metadata`；
- `allowed-tools` / `disallowed-tools` / 技能级 `model` / `context: fork` 仍未执行，只保留字段供 UI 展示。

## 0055 自动思考强度测试期望

`0055-auto-effort-test-expectations.patch` 更新上游 `auto_effort_is_scoped_to_each_turn_and_reused_across_inferences` 测试：
0050 已让 `ThinkingEffortSupport::Unspecified` 的 provider 返回全部档位，测试仍断言结果为空；
改为断言返回全部 5 个档位，使 `-Full` 补丁测试与实现一致。

## 0060 技能工具与模型覆盖

`0057-skill-semantics.patch`：

- 技能加载后注册会话级工具策略：`allowed-tools` / `disallowed-tools`（含 `Bash(...)`、`mcp__server__tool` 与通配）同时过滤提示里的工具列表和执行入口，多个技能取并集、deny 优先；会话结束或子代理结束时清除；
- 技能级 `model` 覆盖后续推理使用的模型（按 provider 重算上下文上限），`effort` 覆盖思考强度；
- 两者都沿用技能 hooks 的生命周期。

## 0061 代理 frontmatter 执行

`0057-skill-semantics.patch`：

- `skills:` 预加载：委派时把技能正文注入代理指令；
- `maxTurns` 作为默认最大轮数（`delegate` 参数仍可覆盖）；
- `tools` / `disallowedTools` 转成子代理会话的工具策略；
- `permissionMode` 映射到子代理的 `GooseMode`（auto/acceptEdits/bypassPermissions/dontAsk → Auto，default/plan/manual → Approve）；
- `background` 与 `isolation: worktree` 仍未执行。

## 0062 技能 context: fork

`0057-skill-semantics.patch`：

- `context: fork` 的技能不再把正文注入主上下文，而是创建子代理会话并等待其最终输出；
- `load_skill` 与 `/技能名` 两条入口都走同样逻辑；
- 子代理复用父会话的 provider、模型、扩展选择与工作目录，技能级 `model` / `maxTurns` 可覆盖；`agent` 字段仍未用于选择子代理类型。

## 0063 Hook 事件面扩展

`0063-hook-event-surface.patch`：

- 后端注册 Claude Code 的其余事件名（权限、压缩、任务、工作树、引导等），配置里写这些事件不再被当作未知；
- 新增 `PostToolBatch`、`PostCompact`、`MessageDisplay`、`FileChanged`、`InstructionsLoaded`、`StopFailure`、`UserPromptExpansion`、`PermissionRequest/Denied`、`Elicitation/Result` 的实际触发；
- 剩下 9 个事件（`Setup`、`ConfigChange`、`CwdChanged`、`DirectoryAdded`、`Worktree*`、`TaskCreated/Completed`、`TeammateIdle`）仍只做分类标注。

## 0066 全局生命周期 hook

`0066-global-lifecycle-hooks.patch`：

- 安装进程级 `HookManager`，`Setup` 在 sidecar 启动时触发；
- `ConfigChange` 在配置原子写入完成后触发；
- `CwdChanged` 在会话工作目录实际变更后触发；
- `TaskCreated` / `TaskCompleted` 由 `todo__todo_write` 映射：写入非空内容视为创建，清空视为完成；
- `DirectoryAdded`、`WorktreeCreate/Remove`、`TeammateIdle` 在当前架构没有对应生命周期，UI 标记为“不适用”。

## 0067 子代理 worktree 隔离

`0067-agent-worktree-isolation.patch`：

- 代理 frontmatter 的 `isolation: worktree` 会在父工作区的 git 仓库中创建临时 detached worktree，子代理在其中运行；
- 子代理结束释放会话时，worktree 无改动则自动删除；有改动则保留并在日志中给出路径；
- 非 git 工作区或 git 不可用时返回明确错误，不再静默回退。

## 0068 超时测试命令

`0068-timeout-test-command.patch`：

- 上游 `test_shell_command_timeout` 使用 `timeout /t 1`；Windows 的 `timeout.exe` 在 stdin 被重定向时立即退出，测试在 CI 上随机失败；
- 改为 `ping -n 2 127.0.0.1 >NUL`，系统与 Git 两套实现都能稳定超过 100 ms 超时。

## 0069 fork 技能的 agent 选择

`0069-skill-fork-agent.patch`：

- `context: fork` 的技能可通过 `agent: <name>` 选择 `.claude/agents`、`.agents/agents`、`.goose/agents`（项目或用户级）中的代理定义；
- 继承该代理的指令、`model`、`maxTurns`、`tools`/`disallowedTools`、`permissionMode`、`skills` 预加载和 `memory`；
- 技能自身的 `allowed-tools` / `model` / `effort` 仍叠加到子代理作用域；
- 代理名做路径穿越校验，找不到代理时明确报错而不是静默降级。

## 0070 项目技能导入 containment

`0070-project-source-containment.patch`：

- 项目技能创建/导入前解析目标路径的真实位置，拒绝 `.agents/skills` 等父目录经符号链接或 junction 逃逸出项目根；
- 创建目录后再次校验，避免检查与写入之间路径被替换。

## 0071 技能分层查询

`0071-source-layers.patch`：

- `sources/list` 支持 `includeShadowed`，按项目 → 插件 → 全局 → 内置顺序返回全部技能层；
- 被同名高优先级技能覆盖的条目带 `shadowed: true`，供 UI 展示完整来源与覆盖关系。

## 0072 Claude hook 退出码与纯文本上下文

`0072-claude-hook-exit-zero-and-plain-context.patch`：

- 退出码 0 但 stdout 不是合法 UTF-8 时视为允许，不再按 hook 失败处理；
- `UserPromptSubmit` / `SessionStart` 的纯文本 stdout 作为附加上下文注入；
- 其他事件仍只接受 JSON `additionalContext`，避免把任意日志写进模型上下文。

## 0074 hook 上下文与工具调用配对保护

`0074-hook-context-tool-pairing.patch`：

- 恢复会话触发 `SessionStart` resume hook 时，若会话仍有未完成的工具确认，则跳过 hook 上下文注入；
- OpenAI 兼容格式化将夹在 assistant `tool_calls` 与其 `tool` 结果之间的用户消息移到工具结果之后；
- 已配对历史与正常 hook 触发路径保持不变。

## 0076 命令策略加固

`0076-command-policy-hardening.patch`：

- prompt 与 forbidden 规则在整条命令的任意 token 位置匹配，allow 规则只锚定首 token（`find . -exec rm {} +` 不再漏判，学习到的 allow 不会因包装命令放行）；
- `evaluate` 增加结构化检查：`git` 后任意位置的 `-c` 配置覆盖（含 `-c<键>=<值>` 连写）与 `find` 的 `-exec`/`-execdir` 一律 prompt；
- 内置规则补齐：`ri`、`clc`、`cipher`、`cscript`、`wscript`、`msiexec`、`installutil`、`csc`、`robocopy`、`git restore`、`git checkout --`、`git stash drop/clear`、`git push -f/--force/--force-with-lease`、`git branch -d/-D`；
- 项目规则优先读取工作区 `.zoder/command_rules.yaml`，缺失时兼容读取 `.rustcode/command_rules.yaml`（README 历史上写 `.zoder` 而引擎读 `.rustcode`）。

## 0077 MCP stdio 清理保留显式声明

`0077-mcp-env-user-declared.patch`：

- 0042 的清理按 `ZODER_SECRET_ENV_NAMES` 移除注入的密钥变量，但也移除了 MCP 条目里用户显式声明的同名变量，导致这类 MCP 服务器静默收不到凭据；
- 现在凡是被启动条目 `envs` 显式声明的名字不再清理（用户配置优先），仅清理 Zoder 注入的其余密钥变量；
- 人工验收：在 MCP 条目声明 `OPENAI_API_KEY=<值>`，启动该 stdio 服务器后其子进程应能读到该值；未声明条目的进程仍然读不到注入值。
