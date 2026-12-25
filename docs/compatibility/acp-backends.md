# ACP 后端兼容性基线

- 代码核实日期：2026-12-09
- 手工核实：2026-12-10 在本机跑了一轮 `goose acp`（stdio）与 `goose serve`（WS）的 ACP 序列，被测版本 **goose 1.61.1**（PATH 安装的发行版，不是 `.build/goose` 的 v1.62.0，也不是 §5 的规划版本）；结论回填在 §1、§2、§4、§8、§9。同日 21:30–21:33（本机时间）又按 §5 的预设命令逐条跑了四个内置适配器：goose 与 Claude Code 跑通 `initialize` → `session/new` → `session/prompt`，Codex 只到 `initialize`（`session/new` 被拒），Gemini CLI 未安装、只记到启动失败；记录见 §5 与 §8.1
- 代码核实：`feat/external-backend` 分支，提交 `de9959d` 为止的 T001–T022 与 T028–T033（T032、T033 为文档提交）；T023（文档）、T024（e2e）见各节，T025–T027 为实测，T033 的四个预设手工运行见 §5 与 §8.1，T034–T035 未做；引用 Zoder 自身代码时只给文件与符号，不给行号（行号会漂移）。合并 `origin/main`（`0b53e27`）后，§3.1 与 §4 的分桶/读取方结论已逐条复验，无变化。
- 上游基线：goose `v1.64.0`（tag `v1.64.0`，commit `360f14ee`，2026-12-26 由 `v1.63.0` 升级，见 `patches/goose/README.md`；本地 `.build/goose` 不提交）。上文的 1.61.1 实测与 §5 的预设兼容记录保留为历史取证，本次升级未重新实测外部 PATH goose。
- ACP SDK：`@agentclientprotocol/sdk` 1.5.0（`ui/package.json`），其常量 `PROTOCOL_VERSION = 1`
- 许可证：Apache-2.0（见 `licenses/goose-LICENSE` 与 `THIRD_PARTY_NOTICES.md`）
- 适用规格：`docs/specs/external-backend/`、`docs/specs/remote-workspace/`

本文件记录 Zoder 依赖的 ACP 事实与各后端的支持状态。上游协议会变化；升级 goose 或接入新 agent 时先核对本文件，再改能力门禁。整个外部后端路径由特性开关 `ExternalBackend`（`ui/src/features.ts`，默认关闭）控制。

## 1. 传输形态

| 形态 | 命令/入口 | 认证 | 事实来源 |
| --- | --- | --- | --- |
| stdio ACP agent | `goose acp` | 由父进程的 stdin/stdout 通道承载，无独立 token | 本机 goose 1.61.1 实测（见 §1 注） |
| Claude Code ACP 适配器 | `npx -y @agentclientprotocol/claude-agent-acp` | Claude CLI / Agent SDK 登录 | npm `@agentclientprotocol/claude-agent-acp` 0.116.0（规划核对，见 §8） |
| Codex ACP 适配器 | `npx -y @agentclientprotocol/codex-acp` | Codex app-server 认证 | npm `@agentclientprotocol/codex-acp` 2.13.0（规划核对，见 §8） |
| Gemini CLI | `gemini --acp`（旧版 `--experimental-acp`） | Gemini CLI 自己的登录 | [Gemini CLI ACP Mode](https://geminicli.com/docs/cli/acp-mode)（未在本分支核实，见 §8） |
| HTTP/WebSocket ACP 服务 | `goose serve --host 127.0.0.1 --port 3284` | `GOOSE_SERVER__SECRET_KEY`；`--dangerously-unauthenticated` 仅限本地测试 | 本机 goose 1.61.1 实测（见 §1 注） |
| SSH stdio | `ssh -T host -- goose acp` | SSH 密钥/agent；远端无需监听 ACP 端口 | Zoder `remote-workspace` 规格 |
| 内置 sidecar | `zoder-engine.exe`（回退 `goose.exe`）`serve --host 127.0.0.1 --port 0 --enable-scheduler` | 一次性票据 + `GOOSE_SERVER__SECRET_KEY` | `apps/desktop/src-tauri/src/goose.rs`（`configure_goose_command`）、`acp_bridge.rs`（`Upstream::Sidecar`） |

goose 1.61.1 的入口行为（2026-12-10 本机实测）：

- `goose acp` 在 stdin/stdout 上收发按行分隔的 JSON-RPC，不需要任何凭据或 token。
- `goose serve` 的 `--help` 给出默认 `--host 127.0.0.1 --port 3284`；ACP 端点在 `ws://<host>:<port>/acp`，客户端握手后直接收发 JSON-RPC（本轮用 Node `ws` 连上就成功了，客户端没有请求任何子协议；除“我们没发、握手仍然成功”之外没有更直接的证据）。
- 不带 `--dangerously-unauthenticated`、且环境里没有 `GOOSE_SERVER__SECRET_KEY` 时，`goose serve` 立即以退出码 1 结束，并打印：`` GOOSE_SERVER__SECRET_KEY must be set to start `goose serve`; pass --dangerously-unauthenticated to run without ACP authentication ``；带该开关时匿名 WS 握手成功。
- 正常启动的 `goose serve` 不往 `stdout`/`stderr` 打印任何内容（本轮没有看到 token 或 URL 回显）。
- 两个入口对同一个 `initialize` 请求的应答逐字节相同：`serve` 只是把 `acp` 的 JSON-RPC 层挂到 WebSocket 上。
- `goose acp` 的断开行为：父进程关闭 stdin（EOF）时它自行退出，退出码 `0`、stdout 关闭；被强杀时（Windows 上是 `TerminateProcess`，Node 报 `SIGTERM`、`code` 为 `null`）stdout 同样关闭，没有额外输出。回合进行中被杀与空闲被杀的表现相同（没有残留进程、没有崩溃日志）。

Zoder 侧对这些形态的约束（读代码得出，与上面的 1.61.1 实测无关）：

- Zoder 的 `BackendProfile` 把这几种形态记录为 `bundled`、`stdio`、`webSocket`、`ssh`（`apps/desktop/src-tauri/src/backend.rs`）。`webSocket` 上游只接受 `wss://` 或回环 `ws://`；token 由桥以 `Authorization: Bearer` 注入，URL 中的 `token`/`access_token`/`secret` 查询键在保存时即被拒绝（`backend.rs` 的 `validate_profile`、`acp_bridge.rs` 的 URL 策略）。
- 所有形态最终都汇入本机桥的 `/acp`；桥不代理其他 HTTP 路由（因此 `/config.json` 对外部后端不可用）。

## 2. 初始化与能力

`initialize`（Zoder 发 `protocolVersion: 1`）返回的取值如下（2026-12-10 本机 goose 1.61.1 的实际应答，不是从源码推的）：

- `protocolVersion`：`1`，与请求一致。本文件只记录“请求 1 应答 1”；goose 对其它请求版本如何应答未测试。
- `agentInfo`：`{ "name": "goose", "version": "1.61.1" }`——`version` 取自 cargo 版本，随发行版变化。
- `agentCapabilities`：
  - `loadSession: true`；
  - `promptCapabilities: { "image": true, "audio": false, "embeddedContext": true }`；
  - `mcpCapabilities: { "http": true, "sse": false }`；
  - `sessionCapabilities: { "list": {}, "delete": {}, "close": {} }`，三项都是空对象。其中“关闭”（`session/close`）是 goose 自己声明的能力，Zoder 从不发送该方法（`ui/src` 里没有 `closeSession`），它不参与任何门禁；
  - `auth: {}`，`_meta.goose: { "recipeParameterScopes": {}, "localInference": {} }`；应答里没有 elicitation、plan 之类的其他能力字段。
  - （2026-12-25 增补，内置 goose v1.64.0 + `0078-deep-contract-handshake` 补丁）`_meta.zoder.deepContract = { "version": "1.0.0", "capabilities": ["workspace-trust", "command-policy", "secret-hygiene", "claude-hooks", "skill-agent-semantics", "acp-extensions", "model-reliability"] }`；清单以 `ui/src/backendContract.json` 为单一事实来源，`scripts/check-backend-contract.mjs` 校验握手补丁与清单一致。未声明该字段的后端在保护矩阵中最多显示“桥层部分 / 不可用”，不显示“完整”。
- `authMethods`：单条 `` { "id": "goose-provider", "name": "Configure Provider", "description": "Run `goose configure` to set up your AI provider and API key" } ``。它是说明性的，Zoder 不使用它做弹窗认证。

`session/new`（`{ cwd, mcpServers: [] }`）返回 `sessionId`、`modes` 与 `configOptions`：

- `modes`：`{ currentModeId: "smart_approve", availableModes: [auto, approve, smart_approve] }`，三项都带 `description`（自动批准 / 每次工具调用前询问 / 只对敏感工具询问）。
- `configOptions`：`provider`、`mode`、`model`、`thinking_effort` 四个 select，都带 `options` 与 `currentValue`。`provider` 的选项是 goose 内置的供应商目录（近百项，含 `goose`、`openai`、`anthropic`、`ollama` 等）；`model` 的选项由当前供应商决定；`mode` 的选项与 `modes` 重复；只有 `mode`/`model`/`thinking_effort` 带 `category`。

事实来源：2026-12-10 本机 goose 1.61.1 的 `goose acp`（stdio）与 `goose serve`（WS）两次运行，两者应答逐字节相同。

Zoder 自己发出的 `initialize`（`ui/src/acp/connection.ts`）：`protocolVersion: 1`；`clientCapabilities` 为 `fs.readTextFile = false`、`fs.writeTextFile = false`、`terminal = false`、`elicitation.form = {}`，并带 `_meta.goose.customNotifications = true`、`toolCallLabelEnrichment` 与 `toolCallLabelLanguage`（界面语言 `zh` / `en`，goose 据此选择生成标题的提示词）；`clientInfo` 为 `{ name: "Zoder", version: <应用版本> }`。外部 agent 不能指望 Zoder 提供文件读写或终端能力。

### 2.1 协议版本（FR-014 的最低版本）

- Zoder 唯一实现并发送的是 `protocolVersion: 1`（SDK `PROTOCOL_VERSION`）。
- 代码里没有显式的最低版本校验：`backend_test` 只把上游应答的 `protocolVersion` 原样记录并显示在“测试连接”里（`apps/desktop/src-tauri/src/backend.rs` 的 `response_outcome`），`store` 保存的 `backendInfo` 也不再比较版本。应答其他版本的后端不会被主动拒绝，但同样没有验证，风险由用户承担。
- 因此当前可接受基线就是 **1**：只有应答 `protocolVersion: 1`、且在 5 秒内完成 `initialize` 的后端属于受测目标（超时见 `backend::TEST_TIMEOUT`）。
- 受测的最小非 goose 外部 agent 是 `ui/e2e/fake-agent.mjs --stdio`，由同一文件的 `--bridge-stdio 4400` 中继以 WS `/acp` 形态暴露：`protocolVersion: 1`、`agentInfo.name` 为 `fake-stdio-agent`、只声明 `loadSession: false`（没有 `sessionCapabilities` 与 `promptCapabilities`），除核心方法外一律回 `-32601`。
- 同一个 fake 的默认模式（4399 端口）扮演 goose 替身，供需要 goose 专属入口的用例使用：`agentInfo.name` 为 `goose`、版本 `1.0.0`（替身版本号，不代表真实 goose 的 cargo 版本），`loadSession: true`、`sessionCapabilities.list`，`promptCapabilities` 全为 `false`，并实现 `_goose/unstable/*` 方法。

## 3. Zoder 调用的方法清单

来自 `ui/src/acp/connection.ts`；外部后端不一定实现全部。

| 方法/能力 | 类别 | 判定依据 | 降级行为 |
| --- | --- | --- | --- |
| `initialize` | 核心 | 协议必需 | 失败即后端不可用 |
| `session/new`、`session/load`、`session/prompt`、`session/cancel` | 核心 | 协议必需 | 缺失则不支持该后端；`session/cancel` 例外：没有任何门禁，实测与风险见 §8 |
| 权限请求回调（`session/request_permission`） | 核心 | 客户端回调，agent 发起 | 无请求时不展示审批 |
| 结构化提问回调（`createElicitation`） | 标准 | Zoder 声明 `clientCapabilities.elicitation.form`；agent 发起 | agent 不发请求时不展示表单 |
| `session/set_mode`、`session/set_config_option` | 标准 | 会话响应中的 `modes`/`configOptions`（能力桶恒 `unknown`，靠数据出现） | 没有 `availableModes`/`configOptions` 时不显示选择器 |
| 会话列表 | 标准 | `sessionCapabilities.list`（能力桶已定义，暂无读取方，见 §3.1） | 列表请求失败只显示错误，不隐藏入口 |
| 删除会话 | 标准 | `sessionCapabilities.delete`；该方法对删除功能实际必需 | 后端没有 `session/delete` 时请求以 JSON-RPC 错误失败，`store` 的 `deleteSession` 用 `errorMessage` 把错误显示到界面（`当前后端不支持删除会话` 那条守卫在 `connectAcp` 下不可达），不会静默跳过 |
| fork 会话 | 标准（unstable） | `sessionCapabilities.fork` + `session/fork`（SDK `unstable_forkSession`）；该方法对侧聊实际必需 | 后端没有 `session/fork` 时侧聊进入 `error` 状态，错误文本取自 `errorMessage(error)`（`当前后端不支持分叉会话` 那条守卫在 `connectAcp` 下不可达） |
| 截断最后一条用户消息 | goose 扩展 | `_goose/unstable/session/conversation/truncate_last_user` | 隐藏编辑/重发入口 |
| steer | goose 扩展 | `_goose/unstable/session/steer`（需要 `_meta.goose.activeRunId` 提供的 `expectedRunId`） | 隐藏插入消息入口 |
| 归档/取消归档/重命名/工作目录 | goose 扩展 | `_goose/unstable/session/archive`、`/unarchive`、`/rename`、`/working-dir/update` | 隐藏对应操作 |
| 导出、建议问题 | goose 扩展 | `_goose/unstable/session/export`、`/suggest` | 隐藏导出/建议 |
| 工具列表与工具权限 | goose 扩展 | `_goose/unstable/tools/list`、`/tools/permissions/set` | 隐藏工具面板与权限设置 |
| @ 提及 | goose 扩展 | `_goose/unstable/agent-mentions/list`；没有能力桶（`gooseOptional(null, …)`，不记录探针） | 每次调用遇到 `-32601` 都按本次回退为空列表（不缓存），agent 条目因此始终不出现（`@` 面板照旧列出文件与符号） |
| 斜杠命令 | goose 扩展 | `_goose/unstable/slash-commands/list`；没有能力桶（`gooseOptional(null, …)`，不记录探针）；`available_commands_update` 通知未被消费 | 同样每次调用回退为空列表，命令面板不显示后端命令 |
| 上下文报告 | goose 扩展 | `_goose/unstable/context/report` | 隐藏上下文检查器 |
| 技能/来源层 | goose 扩展 | `_goose/unstable/sources/*` | 隐藏技能管理 |
| 配方 | goose 扩展 | `_goose/unstable/recipes/*` | 隐藏配方 |
| 扩展/MCP | goose 扩展 | `_goose/unstable/config/extensions/*` | 隐藏扩展设置 |
| 应用 | goose 扩展 | `_goose/unstable/apps/*` | 隐藏应用 |
| 调度 | goose 扩展 | `_goose/unstable/schedules/*`（内置 sidecar 带 `--enable-scheduler`；`goose acp` 不带时首次调用即失败） | 非 goose agent 隐藏定时任务；未开调度器的 `goose acp` 该行仍为 `on`（见 §3.1），失败以错误提示呈现 |
| 诊断 | goose 扩展 | `_goose/unstable/diagnostics/get` | 隐藏诊断报告 |
| 听写 | goose 扩展 | `_goose/unstable/dictation/config`、`/transcribe` | 隐藏语音听写 |
| 运行时配置 | HTTP 可选 | 桌面桥只转发 `/acp`；`/config.json` 只由 `pairing.rs` 的 web 配对服务提供 | 忽略，使用本地设置 |

### 3.1 能力桶与门禁（`ui/src/backendCapabilities.ts`）

`CapabilityId` 共 18 个，每个对应 `CAPABILITY_MATRIX` 中的一条规则。“判定”列是 `availability()` 的答案，“读取方”列是本分支真正读这个 id 的位置；没有读取方的行只表达契约，不会隐藏任何入口。

| `CapabilityId` | 覆盖方法/能力 | 判定 | 读取方与降级 |
| --- | --- | --- | --- |
| `core` | `initialize`、`session/new`、`session/load`、`session/prompt`、`session/cancel`、权限回调 | 握手成功即 `on`，未握手 `unknown` | 暂无读取方；核心方法缺失表现为连接失败，不进入会话 |
| `listSessions` | `session/list` | `agentCapabilities.sessionCapabilities.list` 存在则 `on`，否则 `off` | 暂无读取方；`loadSessions` 失败只写 `error`，会话列表不隐藏 |
| `deleteSession` | `session/delete` | `sessionCapabilities.delete` 存在则 `on`，否则 `off` | 暂无读取方；`connectAcp` 恒定义 `conn.deleteSession`，缺失守卫不可达：上游没有该方法时删除请求以 JSON-RPC 错误失败 |
| `forkSession` | `session/fork` | `sessionCapabilities.fork` 存在则 `on`，否则 `off` | 暂无读取方；`connectAcp` 恒定义 `conn.forkSession`，缺失守卫不可达：侧聊失败由 `errorMessage(error)` 呈现 |
| `modes` | `session/set_mode` + 会话响应的 `modes` | 初始化无法判定，恒 `unknown` | 暂无读取方；模式选择器靠会话响应含 `availableModes` 才出现 |
| `configOptions` | `session/set_config_option` + 会话响应的 `configOptions` | 恒 `unknown` | 暂无读取方；模型/供应商选择器靠响应或 `config_option_update` 的数据出现 |
| `suggest` | `_goose/unstable/session/suggest` | 握手 `agentCapabilities._meta.goose` 声明（不按 agent 名称） | 建议问题按钮隐藏（`gooseOptional("suggest", …)`） |
| `tools` | `_goose/unstable/tools/*` | 同上 | 工具面板、自主性/Claude/MCP 设置页显示“当前后端不支持” |
| `contextReport` | `_goose/unstable/context/report` | 同上 | 上下文检查器隐藏 |
| `skills` | `_goose/unstable/sources/*`（`type: "skill"`） | 同上 | 技能设置与技能列表隐藏 |
| `recipes` | `_goose/unstable/recipes/*` | 同上 | 配方设置隐藏 |
| `extensions` | `_goose/unstable/config/extensions/*` | 同上 | 扩展设置隐藏 |
| `apps` | `_goose/unstable/apps/*` | 同上 | 应用设置隐藏 |
| `schedules` | `_goose/unstable/schedules/*` | 同上（goose 恒 `on`，非 goose `off`） | 非 goose 隐藏定时计划设置；未开调度器的 `goose acp` 首次调用失败并报错，但该行静态答案是 `on`，探针只细化 `unknown`，入口不会自动隐藏 |
| `diagnostics` | `_goose/unstable/diagnostics/*` | 同上 | 诊断页显示“当前后端不支持” |
| `dictation` | `_goose/unstable/dictation/*` | 同上 | 听写入口隐藏 |
| `sessionOps` | `_goose/unstable/session/{archive,unarchive,rename,working-dir/update,export}`、`session/conversation/truncate_last_user`、`session/steer` | 同上 | 重命名、移动、归档/恢复、导出、插话、重试上一条一起隐藏（会话列表、归档管理器、命令面板、输入框菜单） |
| `runtimeConfig` | HTTP `/config.json` | 恒 `off` | 忽略 `runtimeConfig`，使用本地设置 |

## 4. 后端支持矩阵

| 能力 | 内置 goose | `goose acp` | `goose serve` | Claude Code | Codex | Gemini CLI | 其他 ACP agent |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 核心对话 | 是 | 是（实测 `initialize`/`session/new`/`session/prompt` 方法与会话建立；成功回合见 §8） | 是（同左，WS 上实测） | 是（2026-12-10 本机实测三段全通，`stopReason: end_turn`） | 未验证（`initialize` 成功，`session/new` 返回 `-32000 Authentication required`，会话未建成） | 未验证（本机未安装，启动即 `ENOENT`） | 按实现 |
| 会话列表 | 是 | 是（`session/list` 实测返回会话与 `_meta`） | 是（`session/list` 实测） | 声明 `sessionCapabilities.list`（未调用 `session/list`） | 声明 `list`（未建会话） | 未验证（未安装） | 按能力 |
| 删除会话（`session/close` Zoder 不发送） | 是 | 是（`session/delete` 实测成功，删后不再出现在 `session/list`） | 是（`sessionCapabilities.delete` 声明；本轮在 WS 上只实测了 `session/list`） | 声明 `delete`（未调用；Zoder 不发 `session/close`） | 声明 `delete`（未建会话） | 未验证（未安装） | 按能力 |
| 图片/嵌入上下文 | 是 | 是（`promptCapabilities.image`/`embeddedContext` 声明为真；图片回合未实测） | 是（同 acp 的声明） | 声明 `image`/`embeddedContext` 为真（图片回合未实测） | 声明 `image`/`embeddedContext` 为真（回合未跑） | 未验证（未安装） | 按能力 |
| 权限请求 | 是 | 是（沿用 `.build/goose` 源码阅读；1.61.1 的权限回合未实测，见 §8） | 是（同左） | 未验证（本轮回合没有触发工具调用；适配器是以 `--permission-prompt-tool=stdio --permission-mode=auto` 启动 `claude.exe` 的） | 未验证（未建会话） | 未验证（未安装） | 按实现 |
| 结构化提问 | 是 | 是（沿用 `.build/goose` 源码阅读；1.61.1 的 `initialize` 未声明 elicitation，也未实测，见 §2、§8） | 是（同左） | 未验证（`initialize` 未声明 elicitation 能力，也没发过请求） | 未验证（`initialize` 同样未声明 elicitation） | 未验证（未安装） | 按能力 |
| 配方/技能/扩展/应用/调度 | 是 | 是（`_goose/unstable/*` 未实测；调度需 `--enable-scheduler`，未启用时首次调用报错，入口不会隐藏，见 §3.1） | 是（同左） | 否（非 goose agent，门禁按 `agentInfo.name`；`_goose/unstable/*` 一次都没调用） | 否（同上；未建会话） | 未验证（未安装） | 否 |
| 上下文报告/诊断/建议问题 | 是 | 是（`_goose/unstable/*` 未实测） | 是（同左） | 否（同上，未调用 `_goose/unstable/*`） | 否（同上；未建会话） | 未验证（未安装） | 否 |
| 运行时配置 | 否（桌面桥只转发 `/acp`） | 否 | 否 | 否 | 否 | 否 | 否 |

> goose 三列的证据强度不同，逐格说明依据：`goose acp`/`goose serve` 两列里标注“实测”的单元格来自 2026-12-10 本机 goose 1.61.1 的运行；图片/嵌入上下文两行来自 1.61.1 `initialize` 的 `promptCapabilities` 声明（真正带图片的回合仍未跑通）；权限请求、结构化提问，以及配方/技能/扩展/应用/调度、上下文报告/诊断/建议问题这些 `_goose/unstable/*` 行，来自 `.build/goose`（v1.62.0 基线）的源码阅读，1.61.1 上没有实测；内置 sidecar 列同样来自源码阅读（本轮没有启动 sidecar 二进制，只能按同一个 `serve` 入口类推）。
>
> Claude Code / Codex / Gemini CLI 三列的证据按 T033 的实测拆开（原始记录见 §8.1）：
>
> - Claude Code：核心对话来自一条跑通的 `initialize` → `session/new` → `session/prompt`（应答 `end_turn`）；会话列表、删除会话、图片/嵌入上下文三行只回填到“`initialize` 声明了对应能力”，对应的 `session/list`、`session/delete`、图片回合都没有调用；权限请求与结构化提问本轮没有证据，明确写“未验证”，不再用占位词盖住。
> - Codex：只有 `initialize` 是实测的（能力声明与两条 `authMethods`），`session/new` 被 `-32000 Authentication required` 拒绝，会话没建成，所以除 goose 专属行（`否`，按 `agentInfo.name` 门禁）与运行时配置（`否`）外，所有会话级单元格一律“未验证”。
> - Gemini CLI：本机没有安装，`initialize` 都没有跑到，整列“未验证”。
>
> 本文件不据此断言任何“未验证”单元格支持或不支持某项可选能力；逐条未验证项见 §8。

### 4.1 必需的 `session/update` 通知

核心聊天渲染不只依赖请求方法；以下通知缺失时会出现“请求成功但界面空白”。处理位置见 `ui/src/state/store.ts` 与 `ui/src/acp/transcript.ts` 的 `applyUpdate`。

| 通知 | 用途 | Zoder 的处理 | 缺失时 |
| --- | --- | --- | --- |
| `user_message_chunk` | 回显用户消息 | `applyUpdate` | 用户消息不显示 |
| `agent_message_chunk` | 流式回复 | `applyUpdate` | 回复不显示 |
| `tool_call` | 工具调用开始 | `applyUpdate` | 工具卡不出现 |
| `tool_call_update` | 工具状态/输出/审批 | `applyUpdate`；`completed`/`failed` 另发本地 `tool.end` 事件 | 工具卡不更新或无法审批 |
| `agent_thought_chunk` | 思考过程 | `applyUpdate` | 思考区为空 |
| `config_option_update` | 会话中途的模型/供应商选项 | `store` 覆盖 `configOptions` | 选择器停留在 `session/new` 时的值 |
| `usage_update` | 上下文用量 | `store` 写入 `usage` | 用量条不更新 |
| `session_info_update` | 会话标题/类型，goose 的 `_meta.goose.activeRunId` | `store` 更新会话信息与运行状态 | 标题不更新；steer 拿不到 `expectedRunId` |
| `plan`、`available_commands_update` | 计划、斜杠命令 | 未消费（命令面板走 `_goose/unstable/slash-commands/list`） | 不影响核心对话 |
| `_goose/unstable/session/update`（自定义通知，需 `clientCapabilities._meta.goose.customNotifications`） | `message_usage`、`subagent_task`、`status_message` | `store` 的自定义通知处理器 | 用量明细、子智能体事件、状态行不显示 |

1.61.1 实测（一次失败的回合）只到达这些通知：`session_info_update`（`_meta.goose.activeRunId` 先给 `run_<uuid>`，回合失败后置 `null`）、`usage_update`（`session/update` 一份，`_goose/unstable/session/update` 另一份，带 `contextLimit` 与 `accumulatedInputTokens`/`accumulatedOutputTokens`）和会话级 `available_commands_update`（goose 内置的斜杠命令清单）。`user_message_chunk`、`agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update` 一个都没有出现——回合在产出第一个 chunk 之前就以 `-32603` 结束，所以这几类通知的实际形状仍未核实（见 §8）。

外部后端必须在 `initialize` 后至少发送前四类通知（`user_message_chunk`、`agent_message_chunk`、`tool_call`、`tool_call_update`）；否则即使方法矩阵通过，也不能视为核心可用。

## 5. 内置适配器预设（FR-016；本分支已实现；四个预设已于 2026-12-10 在本机逐条尝试：goose 与 Claude Code 跑通 `initialize`/`session/new`/`session/prompt`，Codex 止于 `initialize`，Gemini 未安装）

预设表在本分支已经落地：数据表在 `ui/src/backendPresets.ts` 与 `apps/desktop/src-tauri/src/backend_presets.rs`（两张表逐值镜像，两侧测试断言同一组不变量），依赖探测是 `backend::probe_preset_dependencies`（Tauri 命令 `backend_probe_presets`，T029），`npx` 的 Windows 解析是 `backend::resolve_npx` 与 `backend::resolve_preset`（Tauri 命令 `backend_resolve_preset`，T030/T031），预设选择器在 `ui/src/components/settings/BackendSettings.tsx` 的后端表单里（只在新增 stdio 后端时出现，T031）。预设仍是**只读的表单模板**：选中它只填一份 `BackendProfile` 草稿，草稿照样要过 `backend::validate_profile` 与 FR-012 的命令确认；表里的命令名保持裸名（`goose`、`npx`、`gemini`），要能启动必须先经解析器换成真实路径。

下表的命令与版本来自 2026-12-09 的规划核对，版本号也钉在预设里（`npx` 参数里的 `@<版本>`）。2026-12-10 21:30–21:33（本机时间，13:30–13:33 UTC）按这四个命令各尝试了一轮 `initialize` → `session/new` → `session/prompt`（提示都是 `Reply with exactly: ok`）：goose 与 Claude Code 三段全通，两个回合都以 `stopReason: end_turn` 结束；Codex 只跑通 `initialize`，`session/new` 返回 `-32000 Authentication required`（没有登录、没有配密钥，回合未跑）；Gemini CLI 本机未安装，只记录到 `spawn gemini ENOENT`。所以“四个都跑通”不成立——Gemini 整条序列与 Codex 的会话级行为都没有验证。每个结论只以 §8.1 表格里指到的那份结果文件为依据。

| 预设 | 类型 | 命令 | 版本（规划核对） | 版本依据 | 来源 | 认证/注意 |
| --- | --- | --- | --- | --- | --- | --- |
| Goose | stdio | `goose acp` | goose v1.62.0 | 2026-12-09 规划核对，钉在 `ui/src/backendPresets.ts` 的 `v1.62.0` 未改动；2026-12-10 本机实际跑的是 PATH 上的 **1.61.1**（`goose --version` 与 `initialize.agentInfo.version` 都是 1.61.1），钉住的 v1.62.0 在本机没有跑过（`t033/goose.json`） | [goose v1.62.0](https://github.com/aaif-goose/goose/tree/v1.62.0)（上游基线见 §1） | 使用 goose 自己的 provider 配置 |
| Claude Code | stdio | `npx -y @agentclientprotocol/claude-agent-acp@0.116.0` | npm 0.116.0 | 2026-12-09 规划核对；2026-12-10 本机实测 `initialize.agentInfo.version` 为 `0.116.0`，与钉住的 `@0.116.0` 一致，同一轮 `session/prompt` 返回 `end_turn`（`t033/claude.json`） | [claude-agent-acp (npm)](https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp) | Claude CLI / Agent SDK 登录；订阅额度与 SDK 计费可能不同 |
| Codex | stdio | `npx -y @agentclientprotocol/codex-acp@2.13.0` | npm 2.13.0 | 2026-12-09 规划核对；2026-12-10 本机实测 `initialize.agentInfo.version` 为 `2.13.0`，与钉住值一致，但同一轮 `session/new` 被 `-32000 Authentication required` 拒绝、会话未建成（`t033/codex.json`） | [codex-acp (npm)](https://www.npmjs.com/package/@agentclientprotocol/codex-acp) | 适配器启动并固定自己的 `codex app-server` 版本 |
| Gemini CLI | stdio | `gemini --acp`（旧版 `--experimental-acp`） | 以用户安装版本为准（表里是 `user-installed`） | 2026-12-09 规划核对；本机未安装：`where.exe gemini` 退出码 1、无命中，任何 ACP 序列都没跑，保持未验证（`t033/where-decoded.json`、`t033/gemini.json`） | [Gemini CLI ACP Mode](https://geminicli.com/docs/cli/acp-mode) | 使用 Gemini CLI 自己的登录 |

各适配器的 Windows 运行条件（2026-12-10 本机实测与读代码结论混列，逐条已标注；脚本与结果在 `.superpowers/sdd/external-backend/t033/`，不入库）：

- **实际启动链路**：两个 npx 适配器确实是用 `D:\Program Files\nodejs\node.exe` + 同目录 `node_modules\npm\bin\npx-cli.js` 起的，Zoder 侧没有 shell（`t033/host-verify.txt`、`t033/npx-cache-installed.txt`；同一条 `node.exe npx-cli.js --version` 在 1445 ms 内打印出 `11.20.0`，见 `t033/shim-spawn-test.json` 的 `node-npx-cli`）。npm 自己随后用 `cmd.exe /d /s /c claude-agent-acp`（Codex 是 `codex-acp`）启动 `.bin` 入口，再起 `node …\dist\index.js`，最后起适配器自带的原生二进制：Claude Code 是 `@anthropic-ai/claude-agent-sdk-win32-x64\claude.exe`，Codex 是 `@openai/codex-win32-x64\vendor\x86_64-pc-windows-msvc\codex.exe`（`t033/claude.json`、`t033/codex.json` 的 `steps.processesAtInit`）。这一层 `cmd.exe` 是 npm 的选择，与 Zoder 的 `raw_arg` 决策无关。
- **起不来的形态（本机实测）**：无扩展名入口是 `#!/bin/sh`，`spawn` 得到 `ENOENT`；`.cmd` 得到 `EINVAL`；npm 的 `.bin` 目录里没有任何 `.exe`（`t033/shim-spawn-test.json`、`t033/where-decoded.json` 的 `binShapes`；对照组 `goose.exe` 首字节 `4d 5a`）。这正是选择器只认 `.exe` 的理由：`backend::resolve_npx` 带的 `cmd.exe /d /s /c` 兜底必须经 `raw_arg` 才不会被 Rust 的 argv 重引用破坏，而 stdio supervisor 不走这条路，所以 `backend::resolve_preset` 把这个兜底当错误返回（`CMD_SHIM_REJECTED`，读代码得出）。**两条拒绝分支本身只是间接确认**：本机 `npx` 同时解析出 `node.exe` + `npx-cli.js`，`CMD_SHIM_REJECTED` 那条路没有被真正触发；`where.exe gemini` 在本机什么都没返回，走的是“未找到”分支，`PRESET_SHIM_NOT_SPAWNABLE` 也没有被真正触发。
- **首条应答耗时（都含 npx 启动）**：npx 缓存命中时 `initialize` 是 2315 ms（Claude Code）与 28485 ms（Codex）；同一台机器更早一轮含 npm 下载时是 47298 ms 与 75993 ms（`.superpowers/sdd/external-backend/t033/attempt1/*-run1-download.json`）。所以 npx 适配器的启动要按分钟级估计、不能按 `.exe` 后端的秒级预期（探针自己的预算是 `.exe` 20 s、npx 240 s，见 `t033/config-*.json`；这是探针参数，不是 Zoder 的超时）。Codex 缓存命中仍要 28 s 的原因没有查清。
- **适配器会拉起用户自己的配置**：`claude.exe` 起了用户设置里配置的 MCP 服务器（进程树见 `t033/claude.json`）和一个 `powershell.exe` 的 SessionStart hook；hook 的第一条 `agent_message_chunk` 是一段 Git Bash 未找到的警告（逐字见 §8.1）。这些子进程都在探针进程树下，随 `taskkill /T /F` 一起回收：三个适配器的 `snapshotAfterKill` 都为空，`t033/leftover-check.txt` 里 `goose.exe`/`claude.exe`/`codex.exe`/`gemini.exe` 四个映像名都是 0。
- **Gemini CLI**：本机没有 `gemini.exe`、`gemini.cmd` 或无扩展名的 `gemini` 中的任何一个（`t033/where-decoded.json`），`spawn gemini` 直接 `ENOENT`。标准 npm 安装只提供上一段那三种非 PE shim，因此这类安装上选择器会以 `PRESET_SHIM_NOT_SPAWNABLE` 拒绝预填，直到 PATH 上出现 `.exe` 构建——后半句仍是读代码得出，本机没有这样的安装可测。
- **Goose**：要求 PATH 上一个 `.exe`（`.cmd`、`.bat`、`.ps1` 与无扩展名的 shim 都不算）；winget 安装满足这一条（`t033/host-verify.txt`：`goose` 命中 `…\WinGet\Links\goose.exe`；`initialize` 413 ms 见 `t033/goose.json`）。

依赖探测与预设解析的事实（读代码得出）：

- `backend_probe_presets` 不接受任何参数：要查的 token 只来自预设表的 `Dependency::ALL`（`goose`、`gemini`、`node`、`npx`，按表序），IPC 调用方选不了查什么。
- 每个 token 跑一次固定的 `%SystemRoot%\System32\where.exe`（不是 PATH 上的 `where`），单次最多等 5 秒（四个 token 各自计时，超时就杀子进程并判为未安装）；查的是裸 token，PATHEXT 由 `where.exe` 自己追加。stdout 先按控制台 OEM 代码页解码，失败再试严格 UTF-8，最后才退到有损 UTF-8——所以 CJK 用户名下的路径（`C:\Users\张三\...`）能正常解析出来，只按 UTF-8 解码会把它变成替换字符。
- 探测结果是**仅供参考**的：每个 token 只报 `token`、`available` 与解析出的路径列表，新增对话框只跑一次；探测失败只显示一行提示，不阻止手填，最终仍是 FR-012 的信任对话框把关。
- `backend_resolve_preset` 只返回 stdio supervisor 能直接启动的答案（`goose`/`gemini` 只接受 `.exe` 命中，`npx` 见上）。预填完成后保存下来的是普通 stdio profile：`trusted_hash` 与手工填写的 profile 没有区别。

预设表单的通用规则与参考来源（规格要求与规划资料，不是读代码得出的事实）：

- Claude Code 的替代适配器：`claude-code-acp`（Python）、`claudeacp`（Go）、`claude-pty-acp`（PTY/订阅计费变体）；三者均未在本分支核实（见 §8），不作为事实使用。首版只内置 ACP 项目维护的 `claude-agent-acp`。
- 预设只预填配置，不自动安装、不自动升级、不跳过命令确认；升级适配器版本后必须重新确认 `trusted_hash`。
- 预设不保证 goose 扩展能力；配方、技能、应用、调度等仍按能力门禁隐藏。
- 来源：[claude-agent-acp (npm)](https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp)、[codex-acp (npm)](https://www.npmjs.com/package/@agentclientprotocol/codex-acp)、[Gemini CLI ACP Mode](https://geminicli.com/docs/cli/acp-mode)、[claude-code-acp (PyPI)](https://pypi.org/project/claude-code-acp/)、[claude-pty-acp](https://socket.dev/npm/package/claude-pty-acp)。

## 6. 降级规则

- 核心方法缺失：该后端不可用，UI 显示连接错误，不进入会话。
- 标准 ACP 能力缺失：隐藏对应入口，核心对话继续。删除/fork 是例外：它们不是“缺失即隐藏”，而是请求失败即报错（见 §3、§3.1）。
- 能力探针按 runtime generation 生效（`backendCapabilities.ts`）：探针键是 `${backendId}:${generation}:${id}`（P0 起按后端与 generation 隔离）。切换后端或 bump 某后端的 generation 后旧探针失配，但只有由探针细化的行会重新回到 `unknown`（即 `modes`/`configOptions` 这类 `sessionAdvertised` 行）；`sessionCapability`/`gooseExtension`/`unsupported` 行以及 `core` 行每次都由 `availability()` 从握手重新确定性计算（`core` 只会是 `on` 或 `unknown`，其余是 `on`/`off`；未握手时一律 `unknown`）。`unknown` 照旧尝试，只有确定性 `off` 或失败探针会阻止请求。
- `safeRequest` 是 thunk：`safeRequest<T>(run: () => Promise<T>)`（`ui/src/acp/connection.ts`）。`-32601` 解析为 `{ supported: false }`，其他错误（含 `-32800` 取消与普通 throw）原样抛出；`safeRequest` 本身不记录探针——由调用点 `gooseAction`/`gooseOptional`（`ui/src/state/store.ts`）在 `{ supported: false }` 时调用 `recordCapabilityProbe`。探针只能细化 `unknown` 行，不会覆盖握手得出的 `on`/`off`。
- 测试连接覆盖（T018 裁定）：只有已确认 `trusted_hash` 的 stdio profile 会做一次真实 `initialize` 往返（`backend::TEST_TIMEOUT` 5 秒、可取消、失败不留进程）；未确认的 profile 只做不启动进程的静态校验；WebSocket 与 SSH 明确返回“测试连接暂不支持该传输”，内置后端显示无需测试。**未验证项**：WebSocket 的实时探测需要 Rust 侧 ACP WebSocket 客户端，SSH 的连通性探测随 `remote-workspace` 规格交付。
- 凭据存储（T019）：环境变量值与 WebSocket token 只存 Windows 凭据管理器，账户名为 `zoder.backend.<id>.env.<name>` 与 `zoder.backend.<id>.ws.token`（`apps/desktop/src-tauri/src/secrets.rs`）；`backends.json` 只存变量名与 `token_ref`；IPC 面只有 `backend_env_set/clear/present` 与 `backend_token_set/clear/present`，没有读取值的命令。凭据管理器写入失败直接报错，不降级到明文文件。
- 运行时配置缺失：忽略 `runtimeConfig`，不阻塞 bootstrap。
- 外部后端不继承 Zoder 的 goose 补丁行为（工作区信任、命令策略、脱敏、hooks）；UI 必须提示。
- 外部子进程使用白名单环境（`PATH`、`PATHEXT`、`SystemRoot`、`ComSpec`、`USERPROFILE`、`HOME`、`APPDATA`、`LOCALAPPDATA`、`TEMP`、`TMP`，加用户显式配置项），不继承 `ZODER_*`、`GOOSE_SERVER__SECRET_KEY` 与 provider key（`backend.rs` 的 `ENV_ALLOWLIST`）。
- **上面那份清单只作用于 stdio 传输**。`build_stdio_command` 对非 Stdio 传输直接返回错误，所以 **SSH 子进程走的是另一份常量** `remote_ssh.rs` 的 `SSH_ENV_WHITELIST`（成员数与 `ENV_ALLOWLIST` 不同，两份不共享、也不应合并——stdio 侧要的 `TEMP`/`APPDATA` 是 SSH 子进程刻意拿不到的）。两份清单里成员名**重叠但语义独立**：改一份不会让另一份跟着变，历史教训是 A8——`ENV_ALLOWLIST` 有 `SystemRoot` 而 SSH 那份没有，导致只有走 SSH 的路径静默 `exit 255`，而"后端能用"完全不能证明"ssh.exe 能用"。消费 `SSH_ENV_WHITELIST` 的四条现势路径按符号定位：`remote_ssh.rs` 的 `apply_env_whitelist` ← `build_ssh_command` ← `spawn_ssh` / `spawn_ssh_with_retry`，调用方为 `bootstrap.rs` 的 `apply_external_locked`、`run_remote_ssh_probe`、`terminal.rs` 的 `terminal_start_ssh`、`remote_fs.rs` 的 SFTP 通道构造。

## 7. 维护

- 升级 goose 或接入新 ACP agent 时，重新核对 `initialize` 能力与方法清单，并把结果回填到 §4。
- 新增 `_goose/unstable/*` 调用点必须同时更新本文件与 `ui/src/backendCapabilities.ts`；新增或拆分 `CapabilityId` 必须同步 §3.1。
- 修改 `safeRequest` 或探针语义（generation、`unknown` 仍尝试、只隐藏 `off`）必须同步 §6。
- T033 的四个适配器手工运行已落地（2026-12-10，记录见 §5 与 §8.1）：回填过的是 §4 的 Claude Code / Codex / Gemini CLI 三列、§5 表的版本与 Windows 运行条件、本节的对应条目。后续升级适配器、换机或补上 Codex / Gemini 的登录与安装后，重跑同一套脚本（`.superpowers/sdd/external-backend/t033/probe.mjs`）并把结果回填同一批位置。
- 本文件只记录事实与降级约定，不复制上游源码。

## 8. 未验证项

以下条目来自 `.build/goose`（本次核实环境里不存在该目录）、规划阶段的核对，或尚未完成的手工任务，保留原文，默认不作为已验证事实；只有条目自身写明了实测（时间、脚本与结果文件）的段落例外，条目里的其余部分仍按未验证对待。本节末尾的 §8.1 反过来记录 T033 已经跑出来的部分（三个预设的握手、两条提示回合），与上面的未验证条目互补：

- 回合级行为（goose 1.61.1）：本机 `session/prompt` 每次都返回 `-32603`，`message` 为 “Please check your account with your provider to add more credits, then resend your message to continue.”、`data.reason` 为 `credits_exhausted`。因此成功回合的 `stopReason`、各类 chunk 数据、`tool_call`/`tool_call_update`、`session/request_permission` 的请求与应答形状、`createElicitation` 的表单、图片/嵌入输入的回合全部未验证；没有可用的 provider 额度就无法推进，本轮没有换账号或密钥代跑。
- `session/cancel`（goose 1.61.1）：没有进行中的回合时，以请求形式发送 `{ sessionId }` 返回 `-32601 Method not found`，stdio 与 serve 都一样；以通知形式（不带 `id`）发送则既无应答也无错误帧（通知形式本来就不回错误），连接继续可用——两种结果都无法区分“被忽略”和“有处理器”。Zoder 发的是通知形式：停止按钮（`ui/src/state/store.ts` 的 `cancel()`）和超时看门狗（同一文件的 `PROMPT_INACTIVITY_MS` 那段）都调 `connection.cancel`，`ui/src/acp/connection.ts` 的 `cancel` 转成 SDK 的 `conn.cancel({ sessionId })`，而 `@agentclientprotocol/sdk` 的 `acp.js` 里 `cancel(params)` 走的是 `sendNotification`。所以上面那条请求形式的 `-32601` 不在 Zoder 的路径上，也不该被当成“goose 没实现取消”。真正的风险方向是反的：通知被 agent 忽略时不会产生任何错误，停止按钮会悄悄失效而回合继续流式输出。回合进行中的取消语义已由 T027 补测（2026-12-10 20:21:57 起跑，本机时间；同一个 PATH 发行版 goose 1.61.1，应答里的 `agentInfo.version` 也是 1.61.1）：在 `goose acp` 上建会话后发一条长提示（`Write a 700-word essay about the history of tea. No preamble.`），首条 `agent_message_chunk` 在提示发出后 8406 ms 到达（长提示的首 token 时延，与 §9 的短提示计时不是同一口径），再等 250 ms，以通知形式发 `session/cancel`（不带 `id`，与 Zoder 停止按钮同形）；取消后 24 ms 就收到 `session/prompt` 的应答 `{ stopReason: "cancelled" }`，整个回合一共 82 个 `agent_message_chunk`，取消之后 0 个（最后一个 chunk 在发出取消前 10 ms 到达），stderr 为空。同一脚本在 20:12 还跑过一次同形序列（那次只打印在控制台、没有落盘），应答同样是 `{ stopReason: "cancelled" }`。所以本机 1.61.1 会执行通知形式的取消，Zoder 的停止按钮在这条路径上不是空操作。仍未覆盖：回合卡在工具执行中时的取消（这条提示没有触发工具）、`goose serve`（WS）上的同一行为，以及取消后同名会话的后续回合是否仍可用；脚本是 `.superpowers/sdd/external-backend/t027/cancel-probe.mjs`，本轮结果写在同一目录的 `cancel-result.json`（两者都不入库）。
- 写操作的**生效**：`session/set_mode`（`approve` → 改回 `smart_approve`）两次都返回 `{}`，`session/set_config_option`（把 `provider` 设成它当前的值）返回更新后的完整 `configOptions`；这是本轮验证过的两个写操作，下一次回合是否真的按新模式/供应商执行没有验证。
- §1 与 §5 中 Claude Code / Codex / Gemini CLI 三个适配器的版本号与认证说明：Claude Code 与 Codex 的版本已由 2026-12-10 的本机运行确认（`initialize.agentInfo.version` 分别为 `0.116.0` 与 `2.13.0`，与钉住值一致，见 §8.1），仍属未核实的是它们的认证路径与回合级行为——Claude Code 那轮 `authMethods` 是空数组、会话直接建成，说明本机登录已经可用，但“未登录时按 `authMethods` 弹什么”没有测到；Codex 只拿到 `api-key`（`_meta` 里 `provider: "openai"`）与 `chat-gpt` 两条认证方式，以及 `session/new` 的 `-32000 Authentication required`，登录之后的会话行为完全未测。Gemini CLI 的版本与认证仍只有 2026-12-09 的规划核对（本机未安装，整条序列未跑）。§5 表里的 goose 规划版本 `v1.62.0` 同样没有在本机跑过（本机发行版是 1.61.1，钉住值未改）。§5 所述 shim-only / `.cmd`-only 条件下选择器是否真的拒绝预填，本机只做了间接确认：`.bin` 里确实没有 `.exe`、无扩展名入口 `ENOENT`、`.cmd` `EINVAL`，但本机 `npx` 走的是 `node.exe` + `npx-cli.js`、`gemini` 根本没出现，两条拒绝分支都没有被真正触发。
- §5 中列出的 Claude Code 替代适配器 `claude-code-acp`（Python）、`claudeacp`（Go）、`claude-pty-acp`（PTY/订阅计费变体）及其 PyPI/socket.dev 链接（本分支未核实，不作为事实使用）。
- §2 的取值只在 1.61.1 上核实：`patches/goose` 指向的 v1.62.0（`.build/goose` 不在本机）没有复核，两版之间 `initialize` 能力与 `_goose/unstable/*` 方法是否有差异未知。文中已不再引用 `.build/goose` 的源码行号。
- §4 里仍未实测的 goose 单元格：内置 sidecar 整列（本轮没有启动 sidecar 二进制，只有 §1 的 `goose serve` 入口实测可类推），`goose acp`/`goose serve` 两列的图片回合、权限请求、结构化提问，以及配方/技能/扩展/应用/调度与上下文报告/诊断/建议问题等 `_goose/unstable/*` 方法。T033 只跑了三个预设的握手与两条 `Reply with exactly: ok` 回合，没有覆盖这些单元格，仍留给后续手工任务。
- 外部后端的实时连接测试对 WebSocket/SSH 的覆盖（T018 已裁定延后）。本轮的 WS 验证是 Node 客户端直连 `goose serve`，不涉及 Zoder 的 Rust 桥，也不改变 T018 的裁定。
- §2.1 的 e2e 中继（`ui/e2e/fake-agent.mjs --bridge-stdio`）与桌面桥的子进程生命周期不同：中继每条 WS 连接都新起一个 `--stdio` 子进程、连接关闭即杀掉；Rust 桥（`acp_bridge.rs` 的 `relay_child_stdio` 及其归还管道的槽位）对一个桥只保留一个子进程，重连时重新挂上仍在运行的那个。因此 `external-backend.spec.ts` 的重连用例证明的是“断开后在一个新子进程上恢复”，不是“存活上游的重新初始化”；后者只由 Rust 侧测试覆盖。

### 8.1 四个预设的手工运行记录（T033，2026-12-10）

本节是 §4、§5 里 Claude Code / Codex / Gemini CLI 三列与 §5 表版本依据的唯一来源，只记录跑出来什么。脚本是 `.superpowers/sdd/external-backend/t033/probe.mjs`（不入库，只用 Node 内置模块）：

```bash
node probe.mjs config-goose.json    # 每个预设一份 config：command + args + 超时 + 残留映像名
```

`initialize` 的请求形状逐字照 `ui/src/acp/connection.ts`（`protocolVersion: 1`，`clientCapabilities` 里 `fs.*=false`、`terminal=false`、`elicitation.form={}`、`_meta.goose.*`，`clientInfo.name: "Zoder"`）；`session/new` 用每次新建的空目录与 `mcpServers: []`；提示是 `Reply with exactly: ok`。

- **条件**（2026-12-10 21:30:35–21:33:05 本机时间，13:30:35–13:33:05 UTC）：Windows 11 Pro 10.0.26320 x64，Node **v26.13.1**（`D:\Program Files\nodejs\node.exe`），`npx` 11.20.0，`where.exe` 用 `%SystemRoot%\System32\where.exe`。goose 是 winget 装的 **1.61.1**；两个 npx 包在本轮之前已装进 `_npx` 缓存（`3a1d2eddb26211ba`/0.116.0 于 13:19:22Z、`3ffa4a2c1859bbfd`/2.13.0 于 13:21:31Z），所以本轮没有联网下载；Gemini CLI 本机不存在。
- **逐适配器结果**：

| 适配器 | 实际起的命令 | 起了进程？ | `initialize` | `session/new` | `session/prompt` | 证据（结果文件） |
| --- | --- | --- | --- | --- | --- | --- |
| Goose | `goose.exe acp` | 是 | ok，413 ms，`goose 1.61.1`，`protocolVersion: 1` | ok，`sessionId 20261210_14`，`modes` 三项，`configOptions` 四项（provider/mode/model/thinking_effort） | ok，`stopReason: end_turn`，1 条 `agent_message_chunk`（文本就是 `ok`，@1289 ms） | `t033/goose.json`（13:30:59.619Z） |
| Claude Code | `node.exe` + `node_modules\npm\bin\npx-cli.js -y @agentclientprotocol/claude-agent-acp@0.116.0` | 是 | ok，2315 ms，`@agentclientprotocol/claude-agent-acp 0.116.0`，`authMethods: []` | ok，`sessionId 66a7e396-…`，`modes` 五项（当前 `auto`），`configOptions` 五项（model/effort/ultracode/mode/agent） | ok，`stopReason: end_turn`，2 条 `agent_message_chunk`：@0 ms 是 hook 警告，@3183 ms 是 `ok` | `t033/claude.json`（13:31:11.892Z） |
| Codex | `node.exe` + `npx-cli.js -y @agentclientprotocol/codex-acp@2.13.0` | 是 | ok，28485 ms，`@agentclientprotocol/codex-acp 2.13.0`，`authMethods` 为 `api-key`/`chat-gpt` | **error** `{ "code": -32000, "message": "Authentication required" }` | 未跑（没有会话） | `t033/codex.json`（13:32:12.020Z） |
| Gemini CLI | `gemini --acp` | **否**，`spawn gemini ENOENT` | — | — | — | `t033/gemini.json`、`t033/where-decoded.json` |

- **`initialize` 实际应答**（`t033/init-results.json.txt`）：goose 见 §2；Claude Code `loadSession: true`、`promptCapabilities {image: true, embeddedContext: true}`、`mcpCapabilities {http: true, sse: true, acp: true}`、`auth {logout:{}, status:{}}`、`providers: {}`、`sessionCapabilities` 含 list/delete/fork/resume/close/options/title/additionalDirectories/status/systemPrompt，`_meta.claudeCode.promptQueueing: true`；Codex `loadSession: true`、`promptCapabilities {embeddedContext: true, image: true}`、`mcpCapabilities {acp: true, http: true, sse: false}`、`sessionCapabilities` 含 resume/list/close/delete/fork/options/title/additionalDirectories/systemPrompt。两者都**没有**声明 elicitation 能力。
- **Codex 的失败逐字记录**：`session/new` 的应答是 `` {"code":-32000,"message":"Authentication required"} ``，stderr 为空；适配器此时已经起了自带的原生二进制 `codex.exe`（`@openai/codex-win32-x64\vendor\x86_64-pc-windows-msvc`）。没有登录、没有输入任何密钥或 token，也没有试 `authenticate`。
- **Claude Code 回合里的那条警告（逐字）**：`` > **Warning:** Git Bash wasn't found, so a SessionStart hook ran in PowerShell. Commands written for bash can fail there. Install Git for Windows (https://git-scm.com/downloads/win) and start a new session, or put the program in "command" and its arguments in "args", or set "shell" to "powershell" on a command written for PowerShell. ``——这是用户自己的 SessionStart hook 在本机没有 Git Bash 时的输出，经适配器变成第一条 `agent_message_chunk`，不是适配器故障。
- **子进程与回收**：Claude Code 链路是 `node(npx-cli)` → `cmd.exe /d /s /c claude-agent-acp` → `node(…\dist\index.js)` → `claude.exe`，`claude.exe` 又起了用户配置的 MCP 服务器与 hook；Codex 链路是 `node(npx-cli)` → `cmd.exe /d /s /c codex-acp` → `node` → `codex.exe`；goose 没有子进程（只有 `conhost.exe`）。每个适配器跑完都用 `taskkill /T /F` 杀整棵进程树，`snapshotAfterKill` 为空，`goose.exe`/`claude.exe`/`codex.exe`/`gemini.exe` 四个映像名的残留计数都是 0（`t033/leftover-check.txt`）。
- **本轮没有覆盖**：Codex 登录之后的 `session/new`/`session/prompt`；Gemini CLI 的任何一步；Claude Code 的图片回合、`session/list`/`session/delete`/`session/fork` 的实际调用、`session/request_permission` 与 `createElicitation` 的形状（那一轮提示没有触发工具调用）；`session/cancel` 在 Claude Code / Codex 上的行为；goose 的 `v1.62.0`（本机是 1.61.1）。

## 9. Windows x64 真机验证记录

本节是 NFR-008 / AC-015 / SC-001 的本机计时结果，只记录事实；脚本是 `.superpowers/sdd/external-backend/t026/`（不入库）的 `measure.mjs`，只用 Node 内置模块。

- **测量条件**（2026-12-10 19:53–19:57 本机时间，UTC 11:53–11:57）：Windows 11 Pro 10.0.26320（x64，AMD Ryzen AI MAX+ 395，32 逻辑核，103 GB 内存），PATH 上的 Node **v26.13.1**（`t026/result-run1.json`、`t026/result.json` 的 `node` 字段）；后端是同 §1 的 PATH 发行版 `goose acp` 1.61.1（`initialize` 应答的 `agentInfo.version` 也是 `1.61.1`）。两轮 20 次背靠背跑完，`goose.exe` 与它的配置在计时前已被加载过，所以下面的数字是热页缓存下的数字：机器重启后的首次启动、冷杀毒扫描这类情形没有被覆盖。
- **切换口径**：与 NFR-008 一致——先终止上一轮 `goose acp` 子进程并等它的 `exit` 事件，再起新进程，写一条 `initialize`（`ui/src/acp/connection.ts` 的形状，含 `protocolVersion: 1` 与 `_meta.goose.customNotifications`），读到应答行即停表。第 1 次没有旧进程可停，所以那一格的数字只含起进程 + 握手。
- **20 次切换耗时（ms，首轮，含停止）**：1: 377.3、2: 352、3: 378、4: 355.6、5: 362.6、6: 381.5、7: 363、8: 375.7、9: 355.2、10: 377.4、11: 578、12: 690.7、13: 365.8、14: 375.7、15: 375.8、16: 373.9、17: 370.5、18: 388.3、19: 373.2、20: 368.8。区间 352–690.7 ms；18 次在 352–388.3 ms，第 11、12 次为 578 / 690.7 ms，没有查清原因（多出来的时间都在“起进程 → `initialize` 应答”那一段，570.6 / 672.2 ms；这两次的停止耗时是 7.4 / 18.5 ms，与其余各次的 7.3–8.6 ms 同一量级）。
- **p95（最近秩法，升序第 `ceil(0.95 × 20) = 19` 个）**：578 ms，**≤ 5 s 成立**；最大值 690.7 ms 也远低于阈值。拆开看：只算“起进程 → `initialize` 应答”的一段，首轮 p95 是 570.6 ms（区间 344.4–672.2）；停止旧进程本身 7.3–18.5 ms。首轮一共停了 20 次：循环内的 19 次（第 1 次没有旧进程可停，那一格是 `alreadyGone`、0 ms）加循环结束后收尾杀的 1 次（7.3 ms）；20 次都以 `SIGTERM`、`code: null` 结束、stderr 为空，与 §1 的断开行为一致（`t026/result-run1.json` 的 `cycles[].previous` 与 `finalStop`）。这个 ≤ 5 s 只覆盖 stdio 上游这一段（停止子进程 + 起进程 + `initialize` 握手）：它不含 Rust 桥的 WS 跳转与会话槽重挂，也不覆盖 `webSocket`/`ssh` 两种 profile 的远端启动。
- **复跑一轮**（同日紧接着，同样 20 次）：292.5–392.9 ms，p95 = 381 ms，没有出现首轮那种离群点。两轮的 p95 都远低于 5 s。
- **残留进程（SC-001）**：起跑前 `tasklist /FI "IMAGENAME eq goose.exe"` 为空；20 轮结束、提示往返结束各查一次，两次都是 0 个残留。脚本在正常结束、异常和信号路径上都会杀子进程，并在进程退出前兜一层 `taskkill /T /F`。这个计数只认映像名 `goose.exe`：正常停止是对那个直接子进程调 `child.kill()`（Windows 上是 `TerminateProcess`，属于硬终止，不是优雅关闭），带 `/T` 的 `taskkill` 只出现在兜底路径上：`stopChild` 等 `exit` 15 秒超时之后，以及 `killAll`——后者不只在正常收尾时跑，脚本在 `SIGINT`/`SIGTERM`/`SIGHUP`、未捕获异常、`process.exit` 与正常结束这些退出路径上都会调它，每条路径都先 `child.kill()` 再补一次带 `/T` 的 `taskkill`（本轮 20 次停止没有一次走到超时兜底）。所以如果 goose 起了改了名的孙进程，它会逃过这次残留计数。
- **核心提示往返（NFR-008 第二条“相对内置后端 ≤ 20%”对比里点名的那一步；本节的 ≤ 5 s 结论只针对第一条的切换预算，不是这一步）**：同一个会话连发 3 条固定提示 `Reply with exactly: ok`，3 次都返回 `stopReason: end_turn`；首条 `agent_message_chunk` 分别在 753.5 / 1122.6 / 896 ms，到 `stopReason` 分别是 784.3 / 1150.5 / 930.5 ms。复跑一轮：首条 chunk 943.6 / 386.5 / 501.6 ms，到 `stopReason` 974.8 / 414 / 529 ms。这类计时回合在结果文件里只记录了 `stopReason` 和两个耗时，没有记录 `usage`/`cost`。另有 1 个不计时的单独回合（`probe-turn.mjs`）用来核对内容：应答文本是 `ok`、`stopReason: end_turn`，并带非空的 `usage` 与 `cost`——说明是真实供应商回合而不是替身；但这两类字段只由该脚本打印到控制台，从未写进 `t026/` 的任何结果文件，所以这里只记“存在且非空”这一定性观察，不引用具体数值。延迟主要随供应商侧波动（同一提示两次可差 3 倍），6 个样本只够判断量级（都在 1.2 s 内），不足以下统计结论。
- **与 §8 第一条的差异，以及 §8 各条现在的位置**：§8 记的是 T025 在 2026-12-10 19:43–19:45 观察到每次 `session/prompt` 都返回 `-32603 credits_exhausted`；本节在约 8 分钟后、同一台机器同一版本上，同一 provider 的 7 个回合（6 个计时回合在结果文件里，另有 1 个只在控制台观察到的内容核对回合）都以 `stopReason: end_turn` 结束。所以“prompt 一律失败”只对该时段成立，原因（供应商补了额度还是别的）无法从本机判断。就 §8 第一条列的那些回合级单元格而言，本节只推进了一部分：`stopReason` 已实测（`end_turn`），`agent_message_chunk` 已实测（两轮的 `prompt.notifications` 里都有它，另有 `session_info_update`、`usage_update`、`available_commands_update`、`_goose/unstable/session/update`），`usage_update` 的 `cost` 只在上面那个控制台回合里见过非空值。提示只是一句 `Reply with exactly: ok`，没有触发任何工具，所以 `tool_call` 与 `tool_call_update` 在这两轮里一次都没出现，`agent_thought_chunk` 也没有——它们的形状仍未核实；`session/request_permission`、`createElicitation`、图片/嵌入输入的回合本节都没有重测，状态不变；§8 的其余条目本节也没有重测，唯一的例外是 `session/cancel` 的回合中语义——它由 T027 在本节之后单独补测（见 §8 对应条目）：已经测到的是 `goose acp`（stdio）上单条提示、回合里没有工具调用时的通知形式取消（应答 `{ stopReason: "cancelled" }`）；仍未测的是回合卡在工具执行中时的取消、`goose serve`（WS）上的取消，以及取消后同一会话的后续回合。
- **对比阈值未验证（NFR-008 第二条“相对内置后端增幅 ≤ 20%”）**：本轮没有跑这个对照。规格要的基线是经桌面应用的内置后端路径（sidecar + `goose serve` + Rust 桥 + UI），本脚本只能起 `goose acp` 子进程；把 `goose serve` 与 `goose acp` 直接相比只是传输层差异（§1 已记两者对同一请求的应答逐字节相同），不含桥与 UI，按规格不能算“相对内置后端”的对照，因此不拿它替代。另外上面看到的供应商侧波动（同一提示 386–1123 ms）本身已经超过 20% 阈值，单轮对比无法分辨“传输差异”与“供应商噪声”，要判这个阈值需要固定基线的多次采样。

## 10. 多后端能力事实基线（multi-backend）

本节记录 `docs/specs/multi-backend/` 落地时核对/依赖的事实；上游变化时与 §1–§9 一并更新。

- **能力门禁（修订 §3.1）**：goose 扩展能力包按 `initialize` 应答的 `_meta.goose` 标记判定，不再按 `agentInfo.name === "goose"`；未握手保持 `unknown`，显式握手且无 marker 则 `off`。标准 ACP 能力仍由握手声明与 `-32601` 探针决定，探针键为 `${backendId}:${generation}:${id}`。
- **技能投影目录（已核实启用）**：`library.rs` 的投影目标表只包含 `.agents/skills`（共享目录，无原生开关，对应 `goose` 预设）与 `.claude/skills`（Claude Code 原生目录，原生开关优先，对应 `claude-code` 预设）；目标由 profile 声明的 `preset` 解析（内置后端视为 `goose`），不按后端实例 id 匹配；其他后端目录未核实，不写入并在 Library 矩阵中如实标注“不支持（未核实目录）”。仓库目录投影受工作区信任门禁约束。
- **MCP 接受情况**：`initialize` 的 `mcpCapabilities`：Claude Code `{http: true, sse: true, acp: true}`；Codex `{acp: true, http: true, sse: false}`；goose 见 §2。Zoder 自身通过回环 HTTP MCP（`zoder_mcp.rs`）向显式授予 `zoder` 条目的后端提供工具面，未授予时不注入任何条目；其他 MCP 条目经 host 注册表 + 逐后端 grant 由 Rust 桥在 `session/new`/`session/load` 中解析 `${secret:<name>}` 与 OAuth bearer，host 不匹配即拒绝。
- **能力层级**：结构化 ACP 为最高层级；Phase 5 的终端托管适配器为降级层级，界面必须标注不带结构化审批卡/能力探测/工具卡；不支持原生续接时“继续”入口禁用。
- **凭据与审计边界**：秘密/OAuth 令牌只存 Windows 凭据管理器并绑定 `hostId`；桥审计只记录 `backendId`、方法名与时间，不含 params/秘密。

### 10.1 终端托管状态（Phase 5）

- 能力层级：`terminal-hosted`（降级），`terminal_backend_capabilities` 明确返回 `structuredAcp: false`、`approvalCards: false`、`capabilityProbe: false`、`toolCards: false`、`rawTerminal: true`、`cleansedTranscript: true`。
- 已落地：`terminal_backend.rs` 配置校验/确认哈希/argv 数组（拒绝控制字符）与 `clean_terminal_output` 清洗；复用 `terminal.rs` 的 ConPTY + Job Object 启动受管终端；UI `TerminalBackendView` 在 `TerminalBackend` 关闭时隐藏，开启时同时显示清洗后转录与原始终端输入；`fake-agent.mjs --terminal` 提供终端托管替身。
- 未完成：ACP 运行时 `transportKind: "terminal"` 的完整桥接、终端/对话“继续”复制流程（T054）以及桌面端真实夹具 e2e；结构化审批永不在终端托管中伪装为卡片，用户直接在原始终端回答 CLI 提示。

## 11. 桥层安全与观测基线（ADR 0008，2026-12-24）

- **定位**：`acp_bridge` 统一处理票据鉴权、方法级审计（`audit.rs`：仅 backendId/方法名/时间）、审批按连接归属、MCP `${secret}`/OAuth 注入与按 host 校验；所有外部/远程/内置后端共享这些保障。
- **桥层脱敏（显示/转录面）**：`acp_bridge/ws_protocol.rs::redact_server_payload` 对上游文本帧里的 token 模式做等长掩码；覆盖内置 sidecar（`relay_server_frames`）、stdio 子进程（`pump_child_lines`）、远端明文 WebSocket（`pump_server_frames_redacted`）与 TLS WebSocket（`pump_tls_downstream` 的 `ServerFrameRedactor`，保留控制帧与拆帧边界）。该脱敏只保护进入 UI/转录的内容，**不能**撤回外部后端已发送到模型上下文的内容；模型上下文内的脱敏仍由 goose 补丁 0034/0048 负责。
- **保护矩阵事实**：三类分类为「桥基线（所有后端）/ 仅内置 goose 补丁提供 / 不保障」，与 `ui/src/components/BackendProtectionNotice.tsx` 和 `docs/specs/differentiation-visibility/` 一致；外部后端不继承工作区信任、命令策略、工具输出模型侧脱敏与密钥代理（`patches/goose/LEDGER.md` 记录 77 个补丁的去向）。
- **桥层审批策略提示（R3-3）**：上游 `session/request_permission` 的 shell 类工具调用命中保守高危模式（`bridge_policy.rs`：rm/format/msiexec/cscript、`git push --force`、`git reset --hard`、`git clean -f`、`find -exec` 等）时，桥在响应请求前向 `params._meta.zoder.bridgePolicy` 注入 `{level, reason, matched}`，UI 审批框显示非阻断提示；**不阻断**请求（外部后端没有等价策略确认路径，误伤会剥夺用户批准合法命令的能力）。其余桥层审批阻断、跨后端命令策略与信任注入仍无等价实现，`workspace-trust` 与命令策略在外部后端按「不保障」如实展示。
