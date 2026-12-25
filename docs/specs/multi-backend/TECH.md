# 多后端、共享资产与跨后端协作 — Tech

- 关联 `PRODUCT.md`：`docs/specs/multi-backend/PRODUCT.md`
- 关联设计叙述：`docs/superpowers/plans/2026-12-19-multi-backend-shared-assets-design.md`、`docs/superpowers/plans/2026-12-19-multi-backend-wizard-detail.md`
- 关联规格：`docs/specs/external-backend/`、`docs/specs/remote-workspace/`、`docs/specs/skill-layers/`

## 现状代码

- **单一运行时与单一桥**：`apps/desktop/src-tauri/src/bootstrap.rs:15` 的 `Bootstrap` 只返回一份 `acp_url`/`token`；`bootstrap.rs:356` 以 `state.set_proxy(Some(bridge))` 挂唯一 `AcpBridge`；`apps/desktop/src-tauri/src/acp_bridge.rs:52` 的 `Upstream` 已有 `Sidecar`/`ChildStdio`/`RemoteWs` 三种形态，`acp_bridge.rs:84` 的 `AcpBridge` 生命周期仍是全局唯一。`bootstrap.rs:95` 的 `RESTART_GATE` 让运行时命令全局一次只跑一个。
- **全局活动后端与全局 generation**：`ui/src/state/store.ts:1094` 的 `backendScope()` 取 `bootstrap.backendId`；`ui/src/state/store.ts:1103` 的 `resolveMcpServers` 依赖它；`ui/src/workspace.ts:28` 的 `scopedKey` 按后端分 localStorage 命名空间；`backend_select` 切换时清空连接、会话缓存、侧聊与待审批。
- **能力门禁**：`ui/src/backendCapabilities.ts` 以 `${backend_generation}:${id}` 记录探针（`probeKey` 约在 137 行），goose 专属能力按 `agentInfo.name === "goose"` 判定（见 `docs/compatibility/acp-backends.md` §3.1）。
- **MCP 存储与隔离**：`ui/src/mcp.ts:18` 的本地 MCP 配置存在版本化 localStorage `zoder.mcpServers`；`ui/src/mcp.ts:102` 的 `toAcpMcpServersForBackend` 只对 `bundled` 返回本地条目，其他后端返回空数组。`external-backend` FR-017 已要求“按后端显式确认”，缺数据模型、确认 UI、秘密注入与迁移。
- **技能与外部生态读取**：技能由 goose sidecar 发现（`docs/specs/skill-layers/PRODUCT.md`：项目 `.agents/skills`、插件、全局、内置四层）；`ui/src/skillLayers.ts:3` 只做来源分层。`apps/desktop/src-tauri/src/claude_agents.rs:170` 已读 `.claude/agents`，`apps/desktop/src-tauri/src/hooks_info.rs:45` 已读 `.claude/settings.json` 与插件 hooks。
- **预设与探测**：`ui/src/backendPresets.ts` 与 `apps/desktop/src-tauri/src/backend_presets.rs` 维护 4 个镜像预设（Goose、Claude Code、Codex、Gemini CLI）；`backend_probe_presets` 用 `%SystemRoot%\System32\where.exe` 查依赖（每 token 5 秒超时，OEM 代码页解码），`backend_resolve_preset` 把预设解析为可直接启动的命令。
- **桥与进程**：`acp_bridge.rs:520` 的 `relay_child_stdio` 承载 stdio 子进程转发；`backend.rs` 的 `StdioSupervisor` 管 Job Object、stderr 与清理；SSH 复用 `remote-workspace`。
- **依赖现状**：`apps/desktop/src-tauri/Cargo.toml` 目前没有 TOML 解析 crate，也没有浏览器打开插件；已有 `windows-sys`（用于 Windows API）与 `local_http.rs`（本机回环 HTTP）。
- **外部参照**：magpie、T3 Code、Orca（均为 MIT）的来源链接与核实日期见设计文档 §3.2 与本地参考报告；只借鉴设计不复制代码。

## 方案要点

整体按四个平面落地，详见设计文档第 5 节；本节只记录实现接口与迁移路径。跨规格引用带规格前缀（如 `external-backend FR-017`）。

### 1. 运行时平面（FR-001、FR-005、FR-006、FR-017、NFR-002）

- 新增 `apps/desktop/src-tauri/src/backend_runtime.rs`：`BackendRuntime` 持有 profile、supervisor、独立 `AcpBridge`、`status`、`generation`、单调 `incarnation`、driver 与握手结果；`RuntimeRegistry` 以 `backendId` 索引并替换 `BackendState` 里的单一 proxy/port。内置 sidecar 作为 `bundled` 运行时保留原启动路径（FR-003）。
- 每个运行时启动独立回环桥与一次性票据；新增 Tauri 命令 `runtime_ensure`、`runtime_stop`、`runtime_list`，`bootstrap` 保留返回默认运行时端点以兼容现有启动流程。外部运行时按需启动并保持常驻，**不做空闲自动回收**，只提供显式 `runtime_stop`。
- `bootstrap.rs:95` 的全局 `RESTART_GATE` 改为 `HashMap<backendId, RestartGate>` 的按后端串行化：启动/重启/停止某个外部后端不得阻塞内置或其他后端。
- `backend_generation` 改为 `HashMap<backendId, u64>`；`ui/src/backendCapabilities.ts` 的探针键改为 `${backendId}:${generation}:${id}`；`backend://changed` 事件携带 `backendId` 与 `incarnation`。桥与运行时记录 `(backendId, incarnation, generation)`；重连/重启后旧连接、旧探针与旧回执按 incarnation/epoch fencing 拒绝（FR-005）。
- 存续与停止：`process_util.rs`/`backend_runtime.rs` 把进程状态报告为 `live | unverifiable | exited`，只有拿到 Job Object/子进程退出证据才是 `exited`；超时、静默、断连保持 `unverifiable`（`lost` 是停止/丢失原因，归入 `unverifiable`，不新增第四种 liveness）。停止失败返回结构化 `stop_unknown` 并显示在 UI，不得清状态或伪报成功。`status` 是运行时生命周期，`liveness` 描述进程/会话证据：`stopped` 只有在有退出证据时为 `exited`，否则 `unverifiable`；`error` 保留最后一次 `liveness`；`transportKind = "terminal"` 时 `acpUrl`/`ticket` 为空并使用 `terminalSessionId`。
- 桥内窄钩子（P2 引入，不做通用框架）：出站 `session/new`/`session/load` 中 `${secret:<name>}` 引用由 Rust 从凭据管理器解析替换；OAuth 型 HTTP MCP 的 Authorization header 在此按 grant 注入。解析/授权失败直接回错误响应，不记录秘密（FR-011、FR-017）。**凭据按 `hostId` 校验**：注入前比对 grant 的 `hostId` 与目标运行时 host，本机凭据不得注入远端 host（remote-workspace/SSH）——需要远端凭据时必须存在用户确认的 `credentialDelivery: { hostId, scopes }` 或在远端独立持有（NFR-001）。方法级审计记录 `backendId`、`method`、时间，不记 params（FR-017）；用量转发给既有 usage 视图（FR-019）。
- 能力门禁移除 `agentInfo.name === "goose"`：能力矩阵改为（a）标准 ACP 握手声明与 `-32601` 探测、（b）goose 扩展包按方法名探测、（c）Zoder 通用能力（Library、Zoder MCP、桥审计）恒可用。

### 2. 对话平面（FR-002、FR-004、FR-006、FR-007、FR-016、FR-018）

- 新增 `apps/desktop/src-tauri/src/thread_store.rs`：`threads.json` 位于应用数据目录，带版本号、大小上限与损坏备份/降级，经第 3 节的共享存储写入。记录 `ZoderThread { threadId, backendId, acpSessionId?, workspace, workspaceScope, hostId, title, relation, parentThreadId?, permissionMode?, isolation?, createdAt, updatedAt }`。
- `ui/src/state/store.ts` 从单一 `connection`/`currentId` 改为 `connections: Map<backendId, AcpConnection>` + 按 `threadId` 的 transcript；选择器统一由线程解析后端；`backendScope()` 废弃。审批、elicitation、错误、用量项都带 `backendId`/`threadId`；`ui/src/state/attention.ts` 的条目增加归属字段。审批通过连接路由回发起方，不依赖当前线程。
- 默认后端仍存 `backends.json` 的 `activeId`，新增独立命令 `backend_set_default(id)` 只改默认后端、不触发旧 `backend_select` 的清空语义；`MultiBackend` 关闭时行为等价今日单后端。
- FR-019（2026-12-24 修订）：输入框「后端」下拉接 `backend_select`（真切换）。多后端并发开启时 `backend_select` 走 `switch_runtime_preserving_runtimes`，不再有旧清空语义，规格对“不得触发 backend_select”的顾虑只适用于单后端模式；同值选择由 UI 短路（`backend_select` 对相同 id 仍会重启运行时）。`backend_set_default` 保留在设置页，只写 `activeId` 不切运行时——启动路径按 `activeId` 决定启动哪个后端，因此重启应用后默认后端生效。
- 停止语义：线程停止只发 `session/cancel`；父线程停止沿 `parentThreadId` 级联取消委派子线程。多后端并行扇出默认按后端各建线程并为每条线程创建独立 worktree（复用现有 worktree/会话分支能力，`docs/specs/session-branching/`），仅用户显式选择共享工作区时共用并提示并发修改风险（FR-016）。

### 3. 资产平面（FR-011、FR-012、FR-013）

- **并发持久化**：在 `apps/desktop/src-tauri/src/persist.rs` 提供共享存储辅助：每文件一把进程内互斥锁 + 单写者串行 + 临时文件写完再原子重命名 + 版本化 + 大小上限 + 损坏备份；`threads.json`、`orchestration.json`、`mcp-registry.json`、`mcp-grants.json` 与 manifest 都经它写入。消息先落盘再唤醒的写序在该层保证（NFR-008）。
- **MCP 注册表与 grant**：新增 `apps/desktop/src-tauri/src/mcp_registry.rs`（`mcp-registry.json`，按 host 存服务器定义、稀疏工作区覆盖与状态诊断）与 `mcp-grants.json`（`McpGrant { grantId, hostId, backendId, workspaceId?, serverId, trustedHash, credentialDelivery?, state }`；秘密与 OAuth 令牌只存 Windows 凭据管理器）。`trustedHash` 覆盖 `hostId + backendId + serverId + command/args + url + header 名称 + env 名称` 等非秘密目标，不含秘密值；秘密轮换不触发重新确认，目标变化触发。UI 侧 `ui/src/mcp.ts` 增加 `toAcpMcpServersForGrant(hostId, backendId, workspaceId?)`，秘密字段输出 `${secret:<name>}` 引用；工作区开关为稀疏覆盖（只存显式差异）。
- **旧数据迁移**：P2 首次启用时把 `zoder.mcpServers`（localStorage）一次性复制到 `mcp-registry.json` 的 `local` host，写迁移标记并保留 localStorage 原值作为回滚副本；同时为 `bundled` 写入对应的自动授予条目（等价保留现有“继承本地集合”行为，可显式撤销）。UI 之后以 Rust 注册表与 `toAcpMcpServersForGrant` 为唯一事实源，迁移失败不删除旧数据；迁移完成前 bundled 维持旧路径。
- **原生配置导入**：`mcp_registry.rs` 只读扫描 `~/.claude.json`、Codex `config.toml`、仓库 `.mcp.json`/`.cursor/mcp.json`。TOML 解析新增 `toml` crate（记为依赖变更并更新 `THIRD_PARTY_NOTICES.md`，见复杂度跟踪）；所有文件读取有 `MAX_JSON_BYTES` 类大小上限并按现有脱敏规则生成摘要；**仓库来源条目受 `workspace-trust` 门禁约束**：未信任工作区不自动扫描，只能用户显式触发，导入前要求逐条确认命令，默认标记不可信。Copy/Move 前备份被改文件到 `mcp-import-backups/`，Move 只删确认条目；Zoder 私密值永不写回 agent 配置文件。
- **OAuth**：新增 `apps/desktop/src-tauri/src/mcp_oauth.rs`：按 MCP 授权规范读取受保护资源/授权服务器元数据，使用 PKCE 与随机 `state`，在 `127.0.0.1` 随机端口回环回调（复用 `local_http` 能力，仅单次、限定路径、超时关闭），必要时动态客户端注册；服务器不允许回环回调时提供粘贴回调地址回退；令牌与刷新令牌存 Windows 凭据管理器，按过期时间提前刷新，长会话无法刷新时提示重新授权并在 UI 显示；打开系统浏览器通过已有 `windows-sys` 调 `ShellExecuteW`，不新增 opener 插件依赖。撤销即删除令牌并使新会话不再携带。确认页明确“注入后后端进程会在内存中收到令牌，Zoder 无法保证适配器不持久化”。
- **Library**：新增 `apps/desktop/src-tauri/src/library.rs` 与 UI `ui/src/library.ts`：规范技能存 `~/.zoder/library/skills/<name>/SKILL.md` 与项目 `.zoder/library/skills/`；投影目录表只启用已在 `docs/compatibility/acp-backends.md` 核实的后端目录（共享根与各后端自有目录）；绑定结构 `{ hostId, backendId, workspaceId?, delivery, state }`，复制到远端只带结构不带秘密。默认只复制；开启链接时在 Windows 使用目录 junction（`mklink /J` 等价 API），不可用回退复制，链接记录在 manifest 并经 containment 校验，与逃逸符号链接区分。更新执行第 3 节共享存储与计划流程：`plan_update` 生成 `No change/Will update/Will link/Left alone` + 原因 + 计划摘要；执行前复核哈希，不符报 `Changed since you reviewed it` 并中止该项；替换前备份到 `library-backups/`；只有“仅含 Zoder 写入且哈希匹配已发布版本”的副本才可更新；不删除非 Zoder 创建文件夹；共享根/仓库目录投影受工作区信任门禁约束。
- 技能开关：有原生开关的后端（如 Claude `skillOverrides`、Codex `skills.config`）走原生配置；没有的只在 Zoder 技能菜单隐藏并标注。矩阵展示“来源 × 后端（可用/被覆盖/不支持/冲突/Left alone）”。现有 `skillLayers.ts` 复用来源分层。
- **Zoder MCP server**：新增 `apps/desktop/src-tauri/src/zoder_mcp.rs`（回环 HTTP + 本机票据）。工具：`list_backends`、`orchestrator_capabilities`、`delegate_task`、`task_status`、`task_cancel`、`task_ask`、`task_gate_create`、`task_gate_resolve`、`worker_done`、`thread_list`、`thread_read`、`thread_send`、`thread_interrupt`、`zoder_guide`。每个注入条目携带绑定 `(backendId, incarnation)` 的短期令牌；服务端按令牌解析调用者，只能读取/操作自身线程子树（沿 `parentThreadId`）；跨后端线程操作为单独授权位（默认关）或逐次 UI 确认，未授权线程不出现在任何列表/搜索结果。`list_backends` 与 `delegate_task` 的可选目标必须是已信任、启用且在资产页开启“允许被委派”（默认关闭）的后端与声明模型。权限审批（ACP `session/request_permission`）只由用户在 UI 回答，Zoder MCP 没有代答工具。`zoder_guide` 返回 Rust 侧版本化指南；stub 技能只投影给已授予 Zoder MCP 的后端。

### 4. 协作平面（FR-013、FR-014、FR-015）

- **持久化编排（借鉴 Orca Orchestration）**：新增 `apps/desktop/src-tauri/src/orchestration.rs`（`orchestration.json`，经共享存储写入）。首期模型：`Task { taskId, spec, status: pending|ready|dispatched|completed|failed|blocked, result?, blockedReason? }`（不含 Run 与依赖 DAG，后续再议）、`Dispatch { dispatchId, taskId, backendId, threadId, attempt, idempotencyKey, requested?, effective?, outcome? }`、`Message { messageId, dispatchId?, taskId?, kind, body, answeredBy? }`、`Gate { gateId, taskId, question, options, resolution? }`。完成权威来自当前 dispatch：`worker_done` 必须带匹配的 `taskId + dispatchId`，陈旧/重复回报返回错误；`outcome` 仅 `succeeded|failed`；回合结束仍无 `worker_done` 记 `failed (missing_worker_done)`，`unverifiable`（含 `lost`）不判失败而是 `blocked`；连续失败默认 3 次熔断为 `blocked`。`task_ask` 默认投递父线程（父线程不活跃或策略需人工时进 UI 待答卡片）；gate 由 coordinator 通过 `task_gate_create/task_gate_resolve` 管理，首答为准、重复不同答案报 `answer_conflict`；权限审批永不经过 Zoder MCP。
- **委派与唤醒**：`delegate_task` 校验目标后端已信任、启用、允许被委派、模型在声明列表、`permissionMode` 不宽于父线程；默认上限 8 子线程 / 2 层深度 / 4 并发。默认 `mode: "async"`：落盘 Task/Dispatch 后立即返回；子线程完成后结果先持久化，再按父线程状态投递——父线程空闲时由 Zoder 经其连接发一条 system 包装的 `session/prompt` 唤醒；父线程忙碌时排队到当前回合结束（与现有排队消息机制一致）；父线程已删除/归档时只保留可查询结果。同步模式必须带等待预算（默认 ≤ 30 秒），超时返回 pending 并继续后台；不得让 MCP 调用无限阻塞。启动回执区分 `requested`/`effective`。
- **权限与停止**：子线程审批以带子线程名的条目冒泡到父线程并在父连接回传；子线程对用户只读，消息通过 `thread_send` 发给父线程；停止父线程级联；停止结果按 `live/unverifiable/exited` 报告，无法证明退出返回 `stop_unknown` 而不清状态。
- 接力：新增 `ui/src/handoffSeed.ts`（纯函数，输入 Zoder transcript，输出预算裁剪种子），由 UI 预览确认后通过 `session/new` + 首条 prompt 播种；任何自动错误/配额路径不得调用它。
- 血缘与并行扇出 UI 复用现有线程列表与侧聊组件；线程卡片显示后端徽标与 Task/Dispatch 状态。

### 5. 发现与向导（FR-008、FR-009、FR-010）

- 发现目录扩展 `backend_presets.rs`/`backendPresets.ts` 为 `DiscoveryCatalog`（镜像并有跨端一致性测试）：每项含 `minVersion`（最低要求版本，不是已安装版本）、`surface`、依赖、来源、认证提示与结构化核实信息 `verified: { status: "verified"|"user-installed"|"unverified", verifiedAt?: string }`。新增 `apps/desktop/src-tauri/src/backend_discovery.rs` 与命令 `backend_discover`（无参数，返回**扁平候选列表**，UI 按四组展示；每项含 `resolved`/`available`/`dependencies`/`minVersion`/`surface`/`authHint`/`sourceUrl`/`verified`/`group`）。探测只做 `where.exe`、固定目录文件存在性与 `.exe` 形态检查、以及现有 `resolve_npx`；并行执行、单候选 5 秒超时、不启动进程、不读配置内容、不访问网络。
- 向导组件：`ui/src/components/onboarding/BackendDiscoveryWizard.tsx` 与四步子组件、同目录测试；交互细则见 `docs/superpowers/plans/2026-12-19-multi-backend-wizard-detail.md`。状态机 `idle → scanning → results → confirming → done`，卡片子状态 `pending/submitting/confirmed/failed/skipped`；确认保存复用现有 `backend_save`/哈希确认逻辑。选择/确认卡片展示最低要求版本、形态建议与登录提示；完成步提供显式“测试连接（需确认后启动程序，复用 `backend_test`/`external-backend` FR-008 逻辑）”与“查看登录/安装指引”。
- 向导状态：`ui/src/onboarding.ts` 用 `createVersionedStorage` 存 `{ shown: boolean, shownAtVersion?: string }`；`App.tsx` 在窗口就绪、`MultiBackend` 开启且 `shown !== true` 时打开向导，**每台设备只自动展示一次**，升级版本不重复弹；跳过/关闭/关窗都写入 `shown: true`；设置页手动入口复用同一组件且关闭不改该状态。`ui/src/state/store.ts` 提供 `openDiscoveryWizard`/`closeDiscoveryWizard`/`markDiscoveryWizardSeen` action。
- 默认后端选择在完成步使用独立 `backend_set_default` 命令，不走旧的 `backend_select`。

### 6. 终端托管后端（FR-018，P5，可选）

- 新增 `apps/desktop/src-tauri/src/terminal_backend.rs` 与前端 `ui/src/backends/terminalAdapter.ts`：复用 `terminal.rs` 的 ConPTY，在 `BackendRuntime` 中提供 `transportKind: "terminal"` 的终端上游；每进程入 Job Object，遵守 NFR-002 三态存续与 `stop_unknown`。
- 界面同时提供清洗后的 transcript 与可见的原始终端视图；CLI 的权限/交互提示由用户在该终端视图输入回答，Zoder 不提供结构化审批卡也不代答；写入 PTY 时做换行保护，不断言能解析所有 CLI 的块边界。
- “在终端/对话中继续”只在目标后端与宿主支持原生续接或可导入时启用：复制为裁剪后的新会话并明确标注有损，原会话保留；不支持时禁用并说明原因。e2e 用 `ui/e2e/fake-agent.mjs --terminal` 模拟交互式 CLI。

### 7. 未选方案

- **保持单活动后端 + 仅后台委派**：无法并行查看与审批两个后端，切换仍清空，否决。
- **照搬 T3 做 provider-neutral 控制面**：放弃 Zoder 自有 transcript、快照与 goose 补丁安全策略，否决。
- **内置模型网关（magpie 式）**：与多后端/共享资产无直接关系，且用户可用 goose 指外部网关，否决。
- **UI 直接连接各后端桥并持有远程 token**：违反现有 CSP 与密钥规则，维持 UI 只连本机桥；每运行时独立本机票据。
- **发现阶段直接调用候选 `--version` 或读认证文件**：违反命令确认边界，版本与登录状态留给确认后的测试连接。
- **照搬 Orca 的终端抓屏作为一等后端**：终端输出解析有损且无法提供结构化审批/脱敏，只作为 FR-018 的降级适配器并明确标注。
- **在 Zoder 内做自动账号切换或第三方自动登录**：超出同意边界；只提供 OAuth 授权与显式“查看登录指引”。

### 8. 分期与依赖

- P0 地基（无用户可见变化）：runtime 抽象与按后端 gate、generation/incarnation、存续三态基础、共享持久化存储、线程索引与 store 绑定。
- P1：并发连接池、归属、`MultiBackend` 开关、能力驱动门禁、`backend_discover`（扁平列表含最低要求版本/形态建议/结构化核实）、`backend_set_default`、四步向导（每设备一次）。
- P2：`SharedLibrary` 开关、MCP host 注册表/旧数据迁移/原生配置导入（信任门禁+备份）/OAuth（含依赖变更）/秘密解析钩子、Library 投影计划/摘要/备份/junction 选项与矩阵、stub 技能与 `zoder_guide`。
- P3：`ZoderMcp` 开关、Zoder MCP server（调用者作用域令牌）、持久化 Task/Dispatch/Message/Gate 委派、worker 工具与异步唤醒、接力、并行扇出默认 worktree。
- P4：方法级审计与跨后端用量汇总。
- P5（可选、独立开关 `TerminalBackend`）：终端托管适配器与“在终端/对话中继续”。
- 各阶段开关默认关闭；关闭即回退到上一阶段行为，不删除数据。

## 宪法检查

- [x] I. 规格先行：用户可见行为（多后端、发现向导、共享资产、MCP 注册/OAuth、持久化编排、终端托管、用量汇总）已写入 `PRODUCT.md`。
- [x] II. 验证门禁：各 FR/NFR 有对应 AC；UI/Rust/e2e/真机验证列入测试节与 TASKS。
- [x] III. 安全边界：密钥与 OAuth 令牌只进凭据管理器并由 Rust 解析/注入；凭据绑定 host，本机秘密不注入远端；仓库配置导入/投影受工作区信任门禁与大小上限约束；Zoder MCP 按调用者作用域令牌授权；委派权限不放大；发现不执行进程、不读认证内容。
- [x] IV. 补丁与依赖：不改 goose 补丁；不引入数据库与通用中间件框架；新增 `toml` crate 仅用于解析 Codex `config.toml`（许可证 MIT/Apache-2.0，已记入复杂度跟踪并更新 `THIRD_PARTY_NOTICES.md`）；打开浏览器复用已有 `windows-sys` 的 `ShellExecuteW`，OAuth 回调复用 `local_http.rs`，不新增 opener 插件依赖。
- [x] V. 许可证与来源：设计借鉴 magpie、T3 Code 与 Orca（均为 MIT），只借鉴设计未复制代码；详细对比保存在本地 `参考/`，规格与 TECH 中外部事实带来源链接与核实日期（2026-12-19）。
- [x] VI. 界面与文案：向导（含最低要求版本/形态/登录提示与显式测试/指引动作）、资产矩阵（计划/摘要/冲突/诊断）、终端视图、审批归属文案走 `t()` 中英文成对；交互状态、键盘与焦点管理、主题变量纳入验收。
- [x] VII. 简单优先与可回滚：四个独立开关默认关闭；不做通用中间件框架、不新增数据库、不做可视化 DAG 与自动回收；回滚路径见下。

## 风险

- 多运行时带来进程、端口与恢复复杂度：外部运行时按需启动、每运行时独立 Job Object、显式停止、统一回收并断言残留为 0（AC-001、AC-019）。
- 多后端审批与错误归属混淆：所有待办项强制携带 `backendId`/`threadId`，审批按连接路由（AC-004）。
- 技能投影与其他工具（magpie、Orca、用户手工）互相覆盖：manifest 哈希所有权、冲突不覆盖、只删未改动自有文件、计划摘要与写前复核、备份目录（AC-012、AC-018）。
- 外部后端不继承 goose 补丁：桥内审计/秘密边界可补偿，但不假装沙箱；界面持续声明差异（AC-007、AC-018）。
- Zoder MCP 越权：调用者作用域令牌 + 自身子树限制 + 跨后端单独授权/逐次确认 + 审计；未授权线程不出现在结果（AC-013）。
- 凭据跨主机泄漏：凭据绑定 hostId，本机秘密与令牌默认不离开本机，远端需显式 `credentialDelivery` 确认；确认页说明令牌会在后端进程内存中出现（AC-011、AC-018）。
- OAuth 流程失败或令牌过期：PKCE/state/随机端口/单次回调/超时关闭/粘贴回退/刷新与重新授权提示；令牌撤销即时生效；不记录令牌（AC-011、AC-017）。
- 不可信仓库配置与超大文件：工作区信任门禁、显式触发、逐条确认、`MAX_JSON_BYTES` 上限、脱敏摘要（AC-011、AC-018）。
- 并发写 JSON 损坏或乱序：共享存储单写者锁 + 原子重命名 + 写前落盘；按后端 RestartGate 避免跨后端阻塞（AC-019、AC-025）。
- 存续状态误判与残留：三态、`stop_unknown` 不清状态、消息只重放一次、`unverifiable`（含 `lost`）不判失败（AC-014、AC-019）。
- 委派失控与协议卡死：目标限制为已信任且显式允许被委派的后端与声明模型、权限不放大、上限、默认异步 + 有界同步等待 + 排队唤醒 + `missing_worker_done` 兜底；权限审批永不由 MCP 代答（AC-013、AC-014）。
- 终端托管有损：可见终端让用户回答提示、如实标注降级、`TerminalBackend` 默认关闭、排在 P5（AC-026）。
- 并行扇出冲突：多后端默认各自 worktree 隔离，共享工作区需显式选择并提示（AC-016）。
- 发现目录过期或探测超时：目录带核实日期与结构化核实信息，未核实不纳入或标 `unverified`；最低要求版本与已安装版本在 UI 上区分；单项超时不阻塞（AC-008、AC-020）。
- 单后端回归：P0 等价重构 + 每阶段开关默认关闭 + 延迟基准（AC-003、AC-023、AC-024）。

## 测试

- **Rust**（`cargo test`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`）：`backend_runtime` 多实例启停隔离、按后端 RestartGate、generation/incarnation 分桶与 fencing、三态存续与 `stop_unknown`、共享存储锁/原子写/损坏降级/大小上限、`threads.json`/`orchestration.json` 版本化与恢复、MCP 注册表/grant `trustedHash` 不含秘密与秘密轮换、`mcp_import` 信任门禁/大小上限/写前备份、`mcp_oauth` 授权/刷新/撤销/粘贴回退/失败拒绝、桥内 `${secret:…}` 与 OAuth 注入失败拒绝、凭据 host 校验拒绝本机凭据注入远端、`backend_discovery` 不启动进程/超时/最低要求版本与形态字段/扁平列表、`library` 计划摘要/写前复核/备份/未改动副本判断/junction 回退/只删自有未改文件与 containment、`orchestration` Task/Dispatch/Message/Gate 状态机/幂等/熔断/missing_worker_done/首答为准、Zoder MCP 调用者作用域令牌与跨后端拒绝、`zoder_guide`（AC-002、AC-005、AC-011、AC-012、AC-013、AC-014、AC-017、AC-019、AC-025）。
- **UI**（`npm --prefix ui test -- --run`、`npm --prefix ui run build`）：store 多连接与审批归属、能力驱动门禁、`backend_set_default` 不清空状态、向导四步（含每设备一次展示、关闭/关窗计为已展示、最低要求版本/形态/登录提示、显式测试与指引）与键盘/无障碍、资产矩阵与计划摘要/冲突/诊断、委派状态/待答卡片/血缘、用量汇总 UI、i18n 扫描（AC-002、AC-004、AC-005、AC-009、AC-010、AC-014、AC-016、AC-022、AC-027）。
- **e2e**（`ui/e2e/`，扩展 `ui/e2e/fake-agent.mjs` 支持两个后端实例、固定发现探测表与 `--terminal` 模拟）：并行双后端与默认 worktree、委派工具往返（幂等/熔断/ask/gate/worker_done/异步唤醒排队/missing_worker_done）、权限冒泡、停止级联与存续三态、首次启动向导与跳过后升级/重启不再弹、发现阶段不启动进程、MCP 导入/OAuth 注入与 host 边界、技能更新计划/写前复核/junction 回退、终端托管可见终端与“继续”复制（AC-001、AC-008、AC-009、AC-010、AC-011、AC-012、AC-013、AC-014、AC-015、AC-016、AC-019、AC-020、AC-026）。
- **人工/真机**：Windows x64 上实测内置 goose + 一个外部 ACP（Claude Code 或 `goose acp`），记录切换/启动耗时与残留进程；走查首次启动与设置重开向导；走查 MCP OAuth 授权/刷新/撤销与技能更新计划（AC-007、AC-011、AC-012、AC-024）。
- **规格与一致性**：`npm run check:specs`、`scripts/check-redaction-parity.ps1`、`scripts/check-versions.ps1`、`THIRD_PARTY_NOTICES.md` 同步 `toml`；改 ACP 行为同步 `docs/compatibility/acp-backends.md`。

## 回滚

- 特性开关 `MultiBackend`、`SharedLibrary`、`ZoderMcp`、`TerminalBackend` 默认关闭；关闭任一开关回到上一阶段行为，保留已有 `backends.json`、线程索引、grant、注册表、编排状态、计划/备份与投影记录，不自动删除。
- 向导：已展示记录可在本地存储清除后重试；关闭只在每台设备首次自动弹出，不影响启动路径与设置；测试连接与登录指引不会自动执行。
- 技能投影：可“一键撤销全部投影”，按 manifest 只删 Zoder 创建且未改动的文件/文件夹；用户改过的副本保持 Left alone；冲突文件从未被写入；替换前备份保留在 `library-backups/` 可手工恢复。
- MCP 注册表/grant/OAuth：撤销后新会话不再发送条目或注入令牌，条目与令牌随撤销清理；导入前的备份可恢复；旧 `zoder.mcpServers` localStorage 在迁移后保留作回滚副本；私密值从未写回 agent 配置文件；`toml` 依赖可随 P2 一起移除并还原锁文件。
- 持久化编排：关闭 `ZoderMcp` 后不再注入工具；已创建线程与 Task/Dispatch 记录保留可读；状态机文件版本化可忽略重建；三态与 `stop_unknown` 为只读报告，关开关不影响进程清理逻辑。
- 终端托管：关闭 `TerminalBackend` 后隐藏入口并停止拉起新 PTY；已运行的终端会话按普通终端处理。
- P0/P1 内部重构无数据格式变更；版本化文件在降级时可忽略并重建映射。

## 复杂度跟踪

| 违反项 | 为什么需要 | 更简单方案为何不够 |
| --- | --- | --- |
| 新增每后端独立运行时/桥与按后端 gate（多进程与多回环端口） | 支持多个后端同时在线、独立故障隔离与启动不互相阻塞（FR-001、FR-006） | 单全局桥 + 全局 gate 会让所有后端串行、一个失败或重启拖垮全部，也无法满足线程级绑定（FR-002） |
| 新增 `persist.rs` 共享存储与多份版本化文件（threads/orchestration/mcp-registry/grants） | 线程身份、编排状态、MCP 注册与授权需要稳定记录并要求并发安全（FR-002、FR-011、FR-014、NFR-008） | 复用 `backends.json` 会混入不相关状态；localStorage 无法被 Rust 侧 Zoder MCP 读写，也无法保证锁与原子写；不引入数据库 |
| 新增本机 Zoder MCP server 与调用者作用域令牌 | 跨后端协作需要所有后端都能接入的协议面且必须防越权（FR-013、FR-014） | UI 直接拼装委派无法处理权限、审批冒泡、唤醒与级联停止；无作用域令牌会让任意外部后端读取所有线程 |
| 新增 `mcp_oauth.rs` 与 `toml` 依赖 | 用户登录一次 MCP、所有后端共用且不写进各家配置；读取 Codex `config.toml` 需要 TOML 解析（FR-011） | 让每个后端各自 OAuth 会分散写入令牌且难以撤销；手写 TOML 解析器比成熟小 crate 更易错；浏览器打开复用 `windows-sys` 避免新增插件 |
| 发现目录 + 固定候选目录扫描 | 降低添加外部后端的门槛（FR-008） | 仅靠 PATH `where.exe` 会漏掉 npm/nvm 等常见安装位置；让用户手填命令与路径违背目标 |
| 新增终端托管适配器（`terminal_backend.rs`，P5） | 让没有 ACP 实现的 CLI agent 也能以降级形态接入（FR-018） | 只服务有 ACP 适配器的 agent 会把多数 CLI 挡在门外；把 PTY 抓屏当一等能力又损失审批与脱敏，因此独立开关与明确降级 |
