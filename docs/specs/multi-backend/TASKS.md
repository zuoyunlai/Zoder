# 多后端、共享资产与跨后端协作 — Tasks

- 关联规格：`docs/specs/multi-backend/PRODUCT.md`、`docs/specs/multi-backend/TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-19-multi-backend-shared-assets-design.md`、`docs/superpowers/plans/2026-12-19-multi-backend-wizard-detail.md`

## 格式

```text
- [ ] T### [P] [FR-###] 描述，包含精确文件路径
```

- T### 三位顺序编号，不重复、不回退；物理顺序与实施顺序一致。
- `[P]` 表示可并行（不同文件、无未完成依赖）。
- 每条任务必须引用 PRODUCT 中存在的 FR/NFR。

## Phase 0: 地基（无用户可见变化）

- [x] T001 [FR-001] 在 `apps/desktop/src-tauri/src/backend_runtime.rs` 新增 `BackendRuntime` 与 `RuntimeRegistry`，把 `apps/desktop/src-tauri/src/bootstrap.rs` 现有的单一 proxy/port 改为按 `backendId` 索引的运行时；内置 goose 作为唯一实例保持现有启动路径。
- [x] T002 [FR-001] 改造 `apps/desktop/src-tauri/src/acp_bridge.rs` 使每个运行时持有独立 `AcpBridge`、回环端口与一次性票据，并补多实例转发隔离的 Rust 测试。
- [x] T003 [FR-005] 把 `apps/desktop/src-tauri/src/bootstrap.rs` 与 `goose.rs` 的全局 `backend_generation` 改为 `HashMap<backendId, u64>`，同步 `ui/src/state/store.ts` 与 `ui/src/backendCapabilities.ts` 的探针键为 `${backendId}:${generation}:${id}`。
- [x] T004 [FR-005] 在 `apps/desktop/src-tauri/src/backend_runtime.rs`、`acp_bridge.rs`、`bootstrap.rs` 加入单调 `incarnation`/epoch 与旧连接/旧探针/旧回执 fencing，UI `ui/src/state/store.ts` 携带并校验 `incarnation`，补 Rust 与 store 测试。
- [x] T005 [NFR-002] 在 `apps/desktop/src-tauri/src/process_util.rs`、`backend_runtime.rs` 实现 `live/unverifiable/exited` 三态存续（`lost` 归入 `unverifiable`）与 `stop_unknown` 错误；定义“先持久化后唤醒”的写序接口（实际消息落地在 T040 的编排模型中接入）；补 Rust 测试。
- [x] T006 [FR-002] 新增 `apps/desktop/src-tauri/src/thread_store.rs`（`threads.json`，版本化、大小上限、损坏备份/降级）与 `ZoderThread { threadId, backendId, acpSessionId?, workspace, workspaceScope, hostId, title, relation, parentThreadId?, permissionMode?, isolation?, createdAt, updatedAt }`，在 `apps/desktop/src-tauri/src/main.rs` 注册读写命令并补 Rust 测试。
- [x] T007 [FR-002] 重构 `ui/src/state/store.ts`：以 `connections` 连接池与按 `threadId` 的 transcript 替换单一 `connection`/`currentId`，统一从线程解析后端；在 `ui/src/threads.ts` 增加线程索引类型与 Tauri 命令封装。
- [x] T008 [FR-004] 让 `ui/src/state/store.ts`、`ui/src/state/attention.ts` 的待审批、elicitation、错误与用量项携带 `backendId`/`threadId`，在 `ui/src/components/AttentionCenter.tsx` 渲染归属标签并补 `*.test.ts(x)`。
- [x] T009 [NFR-008] 新增 `apps/desktop/src-tauri/src/persist.rs` 共享存储（每文件互斥锁、单写者串行、临时文件+原子重命名、版本化、大小上限、损坏备份），供 `threads.json`/`orchestration.json`/`mcp-registry.json`/`mcp-grants.json` 使用；把 `bootstrap.rs:95` 的全局 `RESTART_GATE` 改为按 `backendId` 的 gate，并补并发/原子写/Rust 测试。
- [x] T010 [FR-003] 为 `MultiBackend` 关闭路径补回归测试（`ui/src/state/switching.test.ts`、`ui/src/state/store.test.ts`、Rust `bootstrap` 测试），断言启动参数、进程与清空语义与改造前一致。

## Phase 1: 并发、能力驱动与发现向导

- [x] T011 [NFR-006] 在 `ui/src/features.ts` 与 `ui/src/components/settings/FeatureSettings.tsx` 增加 `MultiBackend`、`SharedLibrary`、`ZoderMcp`、`TerminalBackend` 四个默认关闭的特性开关及中英文文案（`ui/src/i18n.ts`）。
- [x] T012 [FR-002] 在 `ui/src/components/Composer.tsx`/线程新建入口加入后端选择器；在 `apps/desktop/src-tauri/src/bootstrap.rs` 新增独立 `backend_set_default(id)` 命令（只改 `activeId`、不清空状态）并在 `ui/src/components/settings/BackendSettings.tsx` 使用，补 Rust/UI 测试。
- [x] T013 [FR-005] 移除 `ui/src/backendCapabilities.ts` 的 `agentInfo.name === "goose"` 判定，改为握手声明 + 方法探测驱动的 goose 扩展包与 Zoder 通用能力矩阵；更新 `ui/src/backendCapabilities.test.ts`、`ui/src/state/capabilityGating.test.ts` 与 `docs/compatibility/acp-backends.md` §3.1。
- [x] T014 [FR-006] 在 `apps/desktop/src-tauri/src/backend_runtime.rs` 实现外部运行时失败隔离与 `backend://changed` 事件携带 `backendId`/`incarnation`；前端 `ui/src/state/store.ts` 只把对应线程置 `error`，禁止自动启动/切换内置 sidecar，补测试。
- [x] T015 [FR-007] 核对并在 `ui/src/state/store.ts` 中开放对称权利：外部后端可作为委派目标与来源、可被授予资产/Zoder MCP，流程与 bundled 共用同一校验；补 `ui/src/state/nativeSubagent.test.ts` 同类用例。
- [x] T016 [FR-008] 扩展 `apps/desktop/src-tauri/src/backend_presets.rs` 与 `ui/src/backendPresets.ts` 为发现目录（含 `minVersion` 最低要求版本、`surface` 形态建议、结构化 `verified {status, verifiedAt?}`、认证提示、来源链接、核实日期），新增 `apps/desktop/src-tauri/src/backend_discovery.rs` 与 `backend_discover` 命令（无参数，返回扁平候选列表含 `group`，并行探测、单项 5 秒超时、`where.exe`/固定目录/`.exe` 形态/`resolve_npx`，不启动进程、不读配置、不联网），在 `main.rs` 注册。
- [x] T017 [NFR-002] 为 `backend_discovery.rs` 补 Rust 测试：固定目录夹具、超时、缺依赖、`.cmd`/shim 拒绝、进程启动数为 0、不写 `backends.json`。
- [x] T018 [FR-009] 新增 `ui/src/onboarding.ts`（`createVersionedStorage` 存 `{ shown, shownAtVersion? }`，每设备只自动展示一次）与 `ui/src/state/store.ts` 的 `openDiscoveryWizard`/`closeDiscoveryWizard`/`markDiscoveryWizardSeen`；在 `ui/src/App.tsx` 窗口就绪且 `MultiBackend` 开启、`shown !== true` 时打开向导，关窗也记已展示。
- [x] T019 [FR-010] 新增 `ui/src/components/onboarding/BackendDiscoveryWizard.tsx` 与 `StepDetect.tsx`、`StepSelect.tsx`、`StepConfirm.tsx`、`StepDone.tsx`，实现四步状态机、分组、确认卡片与摘要（交互细则见 `docs/superpowers/plans/2026-12-19-multi-backend-wizard-detail.md`）；确认保存复用现有 `backend_save`/哈希确认，默认后端使用 `backend_set_default`。
- [x] T020 [FR-010] 为向导补 Testing Library 交互测试（`ui/src/components/onboarding/BackendDiscoveryWizard.test.tsx`）：分组与计数、禁用态、超时灰显、确认后写入、失败重试/跳过、已确认不可撤销、跳过/关闭/关窗都记录已展示、升级重启不再弹。
- [x] T021 [NFR-005] 补齐向导与资产页中英文文案（`ui/src/i18n.ts`），加入焦点陷阱、Tab/Enter/Esc、`aria-live` 播报与主题变量样式，并在向导测试中断言。
- [x] T022 [FR-009] 在 `ui/src/components/settings/BackendSettings.tsx` 增加“运行发现向导”手动入口并复用同一向导组件（关闭不改已展示状态）。
- [x] T023 [FR-010] 在 `StepSelect.tsx`/`StepConfirm.tsx`/`StepDone.tsx` 展示最低要求版本、形态建议、登录提示，并增加显式“测试连接（需确认后启动）/查看登录安装指引”动作（不自动安装或登录），补交互测试。
- [x] T024 [NFR-003] 在 `backend_discovery.rs` 与 `ui/src/App.tsx` 验证发现/运行时启动不阻塞窗口创建与内置 sidecar 启动路径，补模拟超时用例。

## Phase 2: 共享资产

- [x] T025 [FR-011] 新增 `apps/desktop/src-tauri/src/mcp_registry.rs`：`mcp-registry.json`（按 host、稀疏工作区覆盖、状态诊断）与 `mcp-grants.json`（`McpGrant` 含 `hostId/backendId/workspaceId?/serverId/trustedHash/credentialDelivery?/state`；`trustedHash` 只覆盖非秘密目标，秘密轮换不重确认），经 `persist.rs` 写入；在 `main.rs` 注册读写命令并补 Rust 测试。
- [x] T026 [FR-011] 扩展 `ui/src/mcp.ts` 增加 `toAcpMcpServersForGrant(hostId, backendId, workspaceId?)` 输出 `${secret:<name>}` 引用；实现从 localStorage `zoder.mcpServers` 一次性迁移到 `local` host 注册表（保留回滚副本）并补测试。
- [x] T027 [FR-011] 新增 `ui/src/components/settings/McpSettings.tsx`：host 切换、添加/编辑服务器、后端与稀疏工作区开关、授予/撤销确认摘要与状态诊断，补 UI 测试。
- [x] T028 [FR-011] 在 `apps/desktop/src-tauri/src/mcp_registry.rs` 实现原生配置只读扫描（`~/.claude.json`、Codex `config.toml`、仓库 `.mcp.json`/`.cursor/mcp.json`）：`MAX_JSON_BYTES` 大小上限、脱敏摘要、仓库来源受 `workspace-trust` 门禁且默认不可信、逐条命令确认、Copy/Move 写前备份到 `mcp-import-backups/`、私密值不回写；引入 `toml` crate 并更新 `THIRD_PARTY_NOTICES.md` 与锁文件，补 Rust 测试。
- [x] T029 [FR-017] 在 `apps/desktop/src-tauri/src/acp_bridge.rs` 实现出站 `session/new`/`session/load` 的 `${secret:<name>}` 解析与 OAuth header 注入，并在注入前校验 grant 的 `hostId`（本机凭据不得注入远端 host，远端需 `credentialDelivery` 确认）；失败拒绝转发；补转发/拒绝/不记录秘密/host 边界测试。
- [x] T030 [FR-011] 新增 `apps/desktop/src-tauri/src/mcp_oauth.rs`：读取受保护资源/授权服务器元数据、PKCE + `state`、随机回环端口单次回调（复用 `local_http.rs`）、必要时动态客户端注册、粘贴回调回退、用 `windows-sys` `ShellExecuteW` 打开浏览器、令牌与刷新令牌存凭据管理器并刷新、过期提示重新授权、撤销删除令牌；补 Rust 测试。
- [x] T031 [FR-011] 为 `mcp_oauth.rs` 与 `mcp_registry.rs` 补生命周期测试：长会话过期优先刷新、无法刷新提示重新授权、粘贴回调成功、`state` 不匹配拒绝、撤销后新会话不带令牌、确认页说明令牌进入后端进程内存、日志/文件扫描不到令牌。
- [x] T032 [FR-012] 新增 `apps/desktop/src-tauri/src/library.rs` 与 `ui/src/library.ts`：规范技能存储、投影目录表（只启用 `docs/compatibility/acp-backends.md` 已核实的目录）、默认复制与默认关闭的 junction 选项（不可用回退复制，链接记录 manifest 并做 containment 校验）、仓库目录投影受工作区信任门禁约束、`hostId/workspaceId?` 绑定且复制到远端不带秘密。
- [x] T033 [FR-012] 在 `library.rs` 实现更新计划（No change/Will update/Will link/Left alone + 原因 + 计划摘要）、写前复核 `Changed since you reviewed it`、`library-backups/` 备份、严格“未改动副本”判定与“不删除非 Zoder 创建文件夹”，补 Rust 测试。
- [x] T034 [FR-012] 新增 `ui/src/components/settings/LibrarySettings.tsx`：技能矩阵（来源 × 后端、冲突/Left alone/不支持）、计划预览与复核、junction 开关与说明、原生开关优先与无原生开关的如实标注，补 UI 测试。
- [x] T035 [FR-012] [FR-013] 在 `apps/desktop/src-tauri/src/zoder_mcp.rs` 创建基础服务骨架（回环 HTTP + 本机票据 + `zoder_guide` 工具）并实现版本化指南；在 `library.rs` 生成 Zoder 能力 stub 技能（仅投影给已授予 Zoder MCP 的后端），补内容版本一致与取消授权后移除 stub 的测试。
- [x] T036 [NFR-001] 为 `library.rs` 与 `persist.rs` 补安全测试：`..` 穿越/符号链接逃逸/junction 逃逸拒绝、用户同名文件不被覆盖、撤销后仅删自有未改文件、manifest 损坏降级、超大外部 JSON 拒绝。
- [x] T037 [NFR-008] 为 `threads.json`、`mcp-registry.json`、`mcp-grants.json` 补 host/工作区稀疏维度、版本化、大小上限、损坏备份与双后端/双 host 同名不串号测试。

## Phase 3: 跨后端协作

- [x] T038 [FR-013] 在 T035 的 `apps/desktop/src-tauri/src/zoder_mcp.rs` 骨架基础上接入后端注入与调用者作用域令牌：默认不注入任何后端，按 grant 注入 `session/new`，每个注入条目绑定 `(backendId, incarnation)` 短期令牌并在 `runtime_ensure` 校验 `trusted_hash`；在 `main.rs` 注册，补 grant 门控与令牌校验测试。
- [x] T039 [FR-013] 在 `zoder_mcp.rs` 实现 `list_backends`、`orchestrator_capabilities`、`thread_list/read/send/interrupt`、`zoder_guide`：按调用者令牌限定自身线程子树，跨后端线程操作默认拒绝（可单独授予或逐次 UI 确认），`list_backends`/委派目标只含已信任、启用且开启“允许被委派”的后端与声明模型。
- [x] T040 [FR-014] 新增 `apps/desktop/src-tauri/src/orchestration.rs` 与 `orchestration.json`：Task/Dispatch/Message/Gate 持久化、状态机、`taskId+dispatchId` 幂等拒绝、`outcome` 语义、`missing_worker_done`、`unverifiable`（含 `lost`）→ `blocked`、连续 3 次失败熔断、gate 首答为准与 `answer_conflict`，并接入 T005 的持久化写序，补 Rust 状态机与恢复测试。
- [x] T041 [FR-013] [FR-014] 在 `zoder_mcp.rs` 基于 T040 的编排模型实现 worker 侧工具 `worker_done`、`task_ask`、`task_gate_create`、`task_gate_resolve`：权限审批无对应工具、永不由 MCP 代答；`task_ask` 按父线程活跃度投递或在 UI 生成待答卡片；补越权与代答拒绝测试。
- [x] T042 [FR-014] 在 `zoder_mcp.rs` 让 `delegate_task`/`task_status`/`task_cancel` 接入持久化模型：默认异步立即返回、完成后先落盘再投递（父线程空闲合成 `session/prompt` 唤醒、忙碌排队、已删仅可查询）、同步等待预算 ≤ 30 秒超时返回 pending、`requested/effective` 回执、权限不放大与 8/2/4 上限，补 Rust 测试。
- [x] T043 [FR-014] 在 `ui/src/state/store.ts` 与 `ui/src/components/` 实现子线程审批冒泡（带子线程名）、只读子线程视图、待答/决策门卡片、血缘视图显示 Task/Dispatch 状态与父子级联停止，补 UI 测试。
- [x] T044 [FR-015] 新增 `ui/src/handoffSeed.ts`（transcript → 预算裁剪种子纯函数，不含 reasoning/附件）与接力预览/确认流程（`ui/src/components/`、`ui/src/state/store.ts`），断言错误/配额/断开路径不触发自动接力。
- [x] T045 [FR-016] 在新建线程入口支持多选后端并行扇出（`ui/src/components/Composer.tsx`、`ui/src/state/store.ts`），默认每条线程独立 worktree，共享工作区需显式选择并提示并发修改风险，补测试。
- [x] T046 [FR-013] [FR-014] [FR-016] 扩展 `ui/e2e/fake-agent.mjs` 与新增 `ui/e2e/multi-backend.spec.ts`（mocked desktop IPC）：并行双后端与默认 worktree、委派往返（幂等/熔断/ask/gate/worker_done/唤醒排队/missing_worker_done）、权限冒泡、级联停止、接力不自动触发；真实 Rust Zoder MCP 与桥接装配由 T056 覆盖。

## Phase 4: 可观测与收敛

- [x] T047 [FR-017] 在 `apps/desktop/src-tauri/src/acp_bridge.rs` 增加方法级审计（`backendId`、方法名、时间，不含参数与秘密）并写入 `logging.rs` 通道，补测试断言不含 params/秘密。
- [x] T048 [FR-019] 在 `apps/desktop/src-tauri/src/acp_bridge.rs` 转发 `usage_update` 与自定义用量通知到 `ui/src/usage.ts`/用量组件，按后端汇总 token/成本；缺数据显示不可用而非估算；提供方法级审计统计视图，补 Rust/UI 测试。
- [x] T049 [FR-007] 在 `docs/compatibility/acp-backends.md` 更新能力事实基线（能力包、技能目录核实、MCP 接受情况、能力层级），并在 `docs/specs/external-backend/PRODUCT.md`、`docs/specs/skill-layers/` 补齐与 `multi-backend` 的修订/替代映射。
- [x] T050 [NFR-007] 建立单后端延迟基准测试与对照记录（同模型同网络、改造前后各采样），确认增幅 ≤ 20%，把结果写入 `docs/evaluation/`。
- [x] T051 [NFR-004] 审计新增代码无跨平台分支、命令以参数数组启动并拒绝控制字符，补对应 Rust 测试。
- [x] T052 [NFR-006] 补开关关闭后的回退测试（四个开关默认关闭、不删配置与线程），同步 `THIRD_PARTY_NOTICES.md`（`toml`）并运行 `scripts/presubmit.ps1`。

## Phase 5: 终端托管（可选）

- [x] T053 [FR-018] 新增 `apps/desktop/src-tauri/src/terminal_backend.rs` 与 `BackendRuntime` 的 `transportKind: "terminal"` 上游（复用 `terminal.rs` ConPTY、Job Object、三态存续）；界面同时提供清洗后 transcript 与可见原始终端视图、用户在该视图回答 CLI 提示、如实标注不支持结构化能力；用 `ui/e2e/fake-agent.mjs --terminal` 补 e2e。
- [x] T054 [FR-018] 实现“在终端/对话中继续”复制流程（`ui/src/components/`、`ui/src/state/store.ts`）：仅在支持原生续接/可导入时启用，裁剪并标注有损、原会话保留，不支持禁用并说明，补 UI/e2e 测试。
- [x] T055 [FR-018] [NFR-006] 在 `docs/compatibility/acp-backends.md` 增加终端托管能力层级与支持状态，验证 `TerminalBackend` 关闭时隐藏入口、停止新建 PTY 且不影响前四期行为。
- [x] T056 [FR-013] [FR-017] 为 Zoder MCP 与服务上下文补真实装配集成测试：生产 `global_server()` 通过桥接注入的绑定令牌使用其 data root 逐请求加载线程与 `orchestration-policy.json`，覆盖策略文件热更新与真实回环 HTTP 工具调用（`apps/desktop/src-tauri/src/zoder_mcp.rs`）。
