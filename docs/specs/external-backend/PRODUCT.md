# 外部 ACP 后端

- ID：`external-backend`
- 状态：已实现
- 关联任务：`docs/specs/external-backend/TASKS.md`
- 关联决策：`docs/adr/0007-acp-backend-transport-modes.md`

## 意图

Zoder 目前把界面绑定在内置 goose sidecar 上。本功能让用户在不改变界面与核心对话体验的前提下，连接外部 ACP 智能体：本机以 stdio 运行的外部进程、本机或局域网内的 ACP WebSocket 服务，以及通过 SSH 运行的远程智能体（细节见 `docs/specs/remote-workspace/`）。

## 目标

- 用户可以在设置里管理多个后端配置，测试连通性，选择当前后端。
- 内置后端仍是默认值，现有用户升级后行为不变。
- 核心流程（初始化、新建/加载会话、发送提示、取消、权限请求、结构化提问）在标准 ACP 后端上可用。
- goose 专属能力（配方、调度、技能层、应用、上下文报告、诊断等）在外部后端不支持时安全降级：隐藏或禁用入口，不抛错、不崩溃。
- 外部进程与 WebSocket 连接的生命周期、密钥和诊断由 Zoder 统一管理。
- 设置页内置常见 ACP 适配器预设（Claude Code、Codex、Gemini CLI，以及已有的 `goose acp`），减少手填命令与参数。
- 用户明确知道外部后端不会继承 Zoder 对内置 goose 的补丁行为（工作区信任、命令策略、脱敏等）。

## 非目标

- 实现一个新的 ACP 智能体或模型 provider。
- 保证外部后端具备与内置 goose 完全相同的功能集。
- 自动安装、升级或配置外部/远程智能体。
- 允许网页、模型输出或会话内容提供可执行命令；外部命令只能来自用户确认的配置。
- 允许明文非回环 WebSocket，或把后端端口暴露到局域网。
- 为外部智能体提供沙箱、权限隔离或资源配额。

## 功能需求

- **FR-001**：用户必须能够新增、编辑、删除、复制和启用后端配置。每个配置至少包含名称、类型（内置、stdio、WebSocket、SSH）、命令/参数/工作目录或 URL、以及可选的环境变量；同一时间只有一个活动后端。stdio 的工作目录可留空，留空时子进程继承 Zoder 进程当前工作目录；填写时必须存在且是目录。
- **FR-002**：内置 goose 后端必须保持默认；未启用外部后端时，启动路径、sidecar 参数、密钥代理、ACP 票据代理和现有设置不得改变。
- **FR-003**：stdio 后端必须由 Rust 启动用户配置的进程，通过标准输入/输出承载 ACP JSON-RPC（逐行 NDJSON），并把协议桥接为 UI 可连接的本机回环 WebSocket。
- **FR-004**：WebSocket 后端必须支持连接外部 ACP 服务（例如 `goose serve` 的 `/acp`），支持可选 token；只允许回环 `ws://127.0.0.1` 与 `wss://`，非回环明文 `ws://` 一律拒绝，不提供确认或覆盖入口。WebSocket 配置不经 FR-012 的命令确认；其风险由本条的允许列表（回环 `ws://127.0.0.1` / `wss://`）与 FR-011 的凭据管理承担。
- **FR-005**：SSH 后端必须复用 `docs/specs/remote-workspace/` 的 SSH 配置与 stdio 桥，不在本规格重复定义远程工作区语义。
- **FR-006**：连接成功后必须完成 ACP `initialize`，记录协议版本、agent 名称/版本、agent 能力与认证方式；能力信息必须可用于 UI 门禁。
- **FR-007**：UI 必须按能力与 agent 类型启用功能。标准 ACP 核心方法必须始终可用；goose 自定义方法（`_goose/unstable/*`）只有在后端声明或探测成功时才能调用，失败时自动隐藏对应入口并提示一次。
- **FR-008**：用户必须能够在保存前“测试连接”，看到成功/失败、agent 名称、协议版本、可用能力和耗时；测试不得保存半成品配置或遗留进程。测试会启动进程或建立连接，因此必须先经过 FR-012 的同一套命令确认，不得用“测试”绕过信任确认。
- **FR-009**：用户必须能够切换活动后端。切换时若正在流式生成，必须先确认；确认后停止当前连接、终止 Zoder 拥有的子进程、清空当前后端相关 UI 状态并重新初始化。重连与重启必须按当前活动后端分发：活动后端是外部/SSH 时不得启动或重启内置 sidecar；UI 必须丢弃旧连接、旧 bootstrap、会话缓存、`currentId`、侧聊与待处理审批，不能继续使用旧桥。
- **FR-010**：不同后端必须使用独立的会话与工作区命名空间；切换后端不得把 A 后端的会话、最近会话或工作区路径显示在 B 后端下。
- **FR-011**：WebSocket token 必须存放在 Windows 凭据管理器；stdio/SSH 的环境变量与命令不得写入日志或 WebView。凭据不得出现在 `backends.json`、localStorage 或会话记录中。
- **FR-012**：保存或首次连接 stdio/SSH 配置前，必须显示可执行文件路径、参数和网络目标，要求用户确认；命令变更后必须重新确认。
- **FR-013**：设置页必须提供后端列表、活动标记、添加/编辑对话框、测试结果、错误详情与“恢复内置后端”入口；所有新增文案中英文成对。Agent 设置页不得再显示“外部后端（ACP）暂不支持”的旧占位入口，后端管理只在特性开关开启后的“后端”设置页提供。
- **FR-014**：必须提供一份兼容性矩阵文档，列出 Zoder 依赖的 ACP 方法与能力、最低协议版本、各后端的支持情况，以及不可用功能的降级行为。
- **FR-015**：外部后端崩溃、握手失败或断开时，状态必须变为 `error` 并给出原因；用户可以选择重试或显式切回内置后端，不得静默重启或静默降级。自动重连只能重连当前外部上游；不得在外部后端失败时启动内置 sidecar 或把会话切到内置后端。
- **FR-016**：设置页必须提供内置适配器预设，至少包含 Claude Code、Codex、Gemini CLI 与 `goose acp`。每个预设必须预填命令、参数、依赖探测方式、核实版本、认证方式与官方/项目来源说明；预设不得自动安装、自动升级或绕过 FR-012 的命令确认，用户确认后仍保存为普通 stdio 配置。
- **FR-017**：MCP 配置必须按后端隔离。外部或远程后端不得自动继承本地 stdio MCP 服务器、`env`、HTTP headers、本地路径或本地凭据；只有用户为该后端显式确认的 MCP 条目才能发送到 `session/new` 与 `session/load`。内置后端的现有行为保持不变。
- **NFR-001**：外部命令必须用参数数组启动，禁止 shell 拼接；命令路径必须存在且由用户确认。URL 与命令中的控制字符必须拒绝。
- **NFR-002**：Zoder 拥有的子进程必须有单实例约束、Job Object 生命周期、退出清理与重试上限；切换或退出后不得残留进程。
- **NFR-003**：测试连接、握手与启动不得阻塞窗口创建；测试超时默认 5 秒（远程 SSH 为 10 秒），失败必须可取消。
- **NFR-004**：token、provider key、环境变量、MCP 的 `env`/HTTP headers 和 stderr 必须按现有脱敏规则处理；子进程不得继承 `ZODER_*`、`GOOSE_SERVER__SECRET_KEY` 或 provider key，除非配置显式要求。MCP 配置中的本地路径、命令和秘密与 token 同等对待，不得发送到未确认的外部/远程后端。
- **NFR-005**：UI 始终连接本机回环桥；不得为外部后端放宽 CSP 的 `connect-src`，也不得把远程 token 暴露给 WebView。
- **NFR-006**：只支持 Windows x64；外部进程与 WebSocket 实现不得引入跨平台分支。
- **NFR-007**：特性开关 `ExternalBackend` 在用户未显式设置时默认开启（2026-12-24 修订，见 `differentiation-visibility`）；显式关闭时只显示并启动内置后端，外部配置保留但惰性。
- **NFR-008**：本机 stdio 后端切换耗时（停止旧上游与子进程 + 启动新进程 + 完成 ACP `initialize` 握手）p95 不超过 5 秒；核心提示往返延迟相对内置后端不增加超过 20%（同模型、同网络条件下）。

## 验收标准

- **AC-001**（FR-001）：新增、编辑、复制、删除配置后重启仍存在；活动后端唯一；非法类型或空名称被拒绝。
- **AC-002**（FR-002、NFR-007）：特性关闭时启动日志与进程列表只出现内置 sidecar；关闭再开启外部功能后，内置路径仍可正常使用。
- **AC-003**（FR-003、NFR-001、NFR-002）：stdio 配置启动后，抓取参数确认是数组而非 shell；切换或退出后子进程被终止；不存在的命令路径被拒绝。
- **AC-004**（FR-004、NFR-005）：连接本机 `goose serve` 成功；非回环 `ws://` 地址一律被拒绝（无确认入口）；CSP 未新增远程 `connect-src`。
- **AC-005**（FR-005）：配置 SSH 后端后，实际使用 `remote-workspace` 的 profile 与桥；本规格不出现第二套 SSH 参数或密钥存储。
- **AC-006**（FR-006）：连接后设置页显示 agent 名称、版本、协议版本与能力列表；握手失败时状态为 `error` 并保留原因。
- **AC-007**（FR-007）：连接一个只实现核心 ACP 的 fake agent 时，核心对话可用；配方、调度、技能、应用、上下文报告等入口隐藏或禁用；调用不支持的方法不会让应用崩溃。
- **AC-008**（FR-008、NFR-003）：测试连接成功与失败均有结果和耗时；测试中途取消后不遗留进程；窗口在测试期间可正常交互；未经过 FR-012 确认时，测试不会启动任何进程或建立外部连接。
- **AC-009**（FR-009、FR-010）：流式生成中切换后端会先确认；确认后旧连接关闭，旧 bootstrap/会话缓存/`currentId`/侧聊/待审批被清空，会话列表与工作区切换为 B 后端，切回 A 时恢复 A 的最近会话；外部后端切换不会启动内置 sidecar。
- **AC-010**（FR-011、NFR-004）：`backends.json`、localStorage、日志与 UI 状态中扫描不到 token；凭据管理器中存在对应条目。
- **AC-011**（FR-012、NFR-001）：首次连接 stdio/SSH 配置必须经过确认对话框；修改命令后再次要求确认；取消后不启动进程。
- **AC-012**（FR-013）：设置页可完成后端管理全流程；中英文均可用；错误详情可展开与复制。
- **AC-013**（FR-014）：兼容性文档列出每个依赖方法与能力，并标注内置 goose、`goose acp`、`goose serve`、其他 ACP agent 的支持状态。
- **AC-014**（FR-015）：杀死外部子进程或断开 WebSocket 后，UI 显示 `error` 与原因；用户可重试或切回内置；自动重连只针对当前外部上游，不会启动内置 sidecar；没有自动重启循环。
- **AC-015**（NFR-006、NFR-008）：本机 stdio 切换 20 次（每次含停止旧进程、启动与 `initialize` 握手），p95 ≤ 5 秒；同模型同网络下核心提示延迟增幅 ≤ 20%。
- **AC-016**（NFR-003）：后端启动失败不会阻止窗口创建；应用显示错误状态并可打开设置修正。
- **AC-017**（FR-016）：选择 Claude Code / Codex / Gemini CLI / `goose acp` 预设后，表单预填命令、参数与核实版本；缺少 `npx`、Node、`gemini` 或 `goose` 时显示安装提示且不启动进程；确认后保存为普通 stdio 配置并能通过测试连接；预设不会自动安装、自动升级或跳过确认对话框。
- **AC-018**（FR-017）：外部/远程后端执行 `session/new` 或 `session/load` 时，请求中的 `mcpServers` 只包含用户为该后端显式确认的条目；本地 stdio MCP 的命令、`env`、HTTP headers 与本地路径不会出现在请求中；内置后端行为不变。

## 成功标准

- **SC-001**：本机 stdio 后端切换（停止 + 启动 + `initialize` 握手）p95 ≤ 5 秒；20 次连接/切换后残留子进程数为 0。
- **SC-002**：核心流程（新建会话、提示、取消、权限请求、结构化提问）在 fake agent 与 `goose acp` 上通过率 100%。
- **SC-003**：不支持的能力在 UI 中可见数量为 0；由方法缺失导致的崩溃数为 0。
- **SC-004**：配置、日志、localStorage 与 WebView 状态中的 token 泄漏数为 0；发送到外部/远程后端的未确认 MCP 命令、env 或 header 数为 0。
- **SC-005**：兼容性矩阵覆盖 Zoder 当前调用的 100% ACP 方法；该项需要人工对照 `ui/src/acp/connection.ts`，标注 `[非构建型]`。

## 不变量

- 核心对话只依赖标准 ACP 方法与 `initialize` 返回的能力；`_goose/unstable/*` 永远是可选增强。
- 任何不受支持的能力必须隐藏或禁用，不能以抛错、空白页或崩溃呈现。
- 同一时间只有一个活动后端连接；Zoder 拥有的子进程必须在切换、退出和特性关闭时被终止。
- 外部后端失败、断开或重连时，永远不得自动启动或切换到内置 sidecar；切回内置必须由用户显式操作。
- 本地 MCP 配置（命令、env、headers、路径、凭据）默认不离开本机；外部/远程后端只能收到用户显式确认的 MCP 条目。
- token、provider key 和环境秘密不得进入 `backends.json`、localStorage、日志、会话记录或 WebView。
- 内置后端路径在特性关闭时保持原样；不得为了外部后端改写 sidecar 启动参数。
- 外部命令只能来自用户确认的配置；不得从模型输出、网页或会话内容生成命令。
- 外部后端不继承 Zoder 的 goose 补丁行为；UI 必须明确提示工作区信任、命令策略和脱敏可能不生效。

## 假设

- 目标外部智能体实现 ACP 协议 v1，至少支持 `initialize`、`session/new`、`session/load`、`session/prompt`、`session/cancel` 与权限请求。
- 首版验证目标包括 goose 官方 `goose acp`（stdio）与 `goose serve`（HTTP/WebSocket），事实基线见 `.build/goose/crates/goose-cli/src/cli.rs:850` 与 `:874`（本地构建源，不提交）。
- Claude Code、Codex、Gemini CLI 的 ACP 适配器由用户自行安装与认证；Zoder 不打包 Node、Claude CLI、Codex 或 Gemini CLI，也不代管它们的登录与计费。
- 用户理解：连接外部智能体等同于允许该程序以当前用户权限运行；Zoder 不提供沙箱。
- 外部后端的模型 provider 与密钥由外部程序自行配置；Zoder 只负责传输连接。
- 目标平台为 Windows x64；WebSocket 外部服务可能与 Zoder 不在同一台机器，但默认仍通过回环或 TLS 访问。

## 修订映射（multi-backend）

`docs/specs/multi-backend/` 落地后，本规格中以下事项由 multi-backend 规格扩展或替代；两者冲突时以 multi-backend 的新行为为准：

- FR-007 能力门禁：goose 扩展包改为按握手 `_meta.goose` 判定，不按 `agentInfo.name`；探针键按后端与 generation 隔离（multi-backend FR-006 / P1）。
- FR-009 / FR-010 单活动后端：P0/P1 起支持线程级后端绑定与多后端连接池，但仍保留用户显式切换的清理语义；线程身份与命名空间见 multi-backend FR-002。
- FR-017 MCP 隔离：由 host 级 MCP 注册表、逐后端/工作区 grant 与 Rust 桥 `${secret}`/OAuth 注入替代 localStorage 配置；跨 host 凭据默认拒绝（multi-backend FR-011 / FR-017）。
- 新增特性开关 `MultiBackend`、`SharedLibrary`、`ZoderMcp`、`TerminalBackend` 中，`MultiBackend` 与 `SharedLibrary` 未显式设置时默认开启，`ZoderMcp` 与 `TerminalBackend` 默认关闭；关闭时保留已有配置并回到既有单后端路径（multi-backend NFR-006；2026-12-24 修订见 `differentiation-visibility`）。
- 终端托管适配器（FR-018）与按后端用量/审计（FR-019）属于 multi-backend Phase 4/5，不改变外部 ACP 后端的既有降级约定。
