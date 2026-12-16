# 外部 ACP 后端 — Tasks

- 关联规格：`docs/specs/external-backend/PRODUCT.md`、`TECH.md`
- 说明：本规格先建立统一后端传输与能力门禁；SSH 变体由 `docs/specs/remote-workspace/` 扩展。

## Phase 1: 配置、传输与生命周期

- [x] T001 [FR-001] [NFR-007] 在 `apps/desktop/src-tauri/src/backend.rs` 增加 `BackendProfile`/`BackendTransport`、`backends.json` 读写、损坏回退与 64 KiB 上限；在 `apps/desktop/src-tauri/src/main.rs` 声明模块。
- [x] T002 [FR-003] [NFR-005] 将 `apps/desktop/src-tauri/src/acp_proxy.rs` 重构为 `acp_bridge.rs`，抽出 `Upstream` 枚举，保留 `Sidecar` 现有握手与票据逻辑。
- [x] T003 [FR-003] [NFR-001] [NFR-002] 在 `acp_bridge.rs`/`backend.rs` 实现 stdio 子进程启动、参数数组、环境白名单、Job Object、重试与取消；补充进程清理测试。
- [x] T004 [FR-003] 在 `acp_bridge.rs` 实现 NDJSON ↔ WebSocket 双向分帧、半包、超长行与上游退出处理。
- [x] T005 [FR-004] 在 `acp_bridge.rs` 实现 `RemoteWs` 上游、token 注入、TLS 与非回环明文拒绝；补充测试。
- [x] T006 [FR-005] 让 `BackendTransport::Ssh` 委托 `docs/specs/remote-workspace/` 的 profile 与启动逻辑，避免重复 SSH 实现。（收敛确认：实现方向以 `docs/specs/remote-workspace/TECH.md` 为准——SSH profile 只有 `backend::BackendTransport::Ssh` 一份，`remote_ssh.rs` 与 `remote_fs.rs` 均消费同一结构；启动由 `bootstrap.rs` 的 `BackendTransport::Ssh` 分支委托 `try_start_ssh_runtime` → `remote_ssh::SshSupervisor`；`BackendSettings.tsx:1445` 明确拒绝编辑 SSH 并将配置入口归远程工作区面板；无第二套 SSH 参数或密钥存储。）
- [x] T007 [FR-001] [FR-009] 在 `apps/desktop/src-tauri/src/bootstrap.rs` 增加 `backend_list/save/delete/select/status/test` 命令，在 `main.rs` 注册，并通过 `backend://changed` 事件通知 UI。

## Phase 2: 启动流程与切换

- [x] T008 [FR-002] [FR-015] [NFR-003] 修改 `apps/desktop/src-tauri/src/main.rs:80` 的启动流程：内置或特性关闭时保持原行为，外部后端失败只进入 `error` 状态、不阻止窗口创建。
- [x] T009 [FR-009] 在 `bootstrap.rs` 实现 `backend_select` 的安全切换：流式检测由 UI 确认，切换时停止旧上游、终止子进程、递增 `backendGeneration`，并让 UI 清空 `connection`/`bootstrap`/会话缓存/`currentId`/侧聊/待审批后重建。
- [x] T010 [FR-010] 在 `ui/src/state/store.ts` 与 `ui/src/workspace.ts` 增加后端命名空间，隔离会话、最近会话和工作区；补充切换测试。
- [x] T011 [FR-002] [FR-009] [FR-015] 回归 `apps/desktop/src-tauri/src/pairing.rs`、`local_control.rs`、`sidecar_events.rs`、`bootstrap.rs:50` 对单一 sidecar 的假设；`restart_backend`/`scheduleReconnect` 必须按活动后端分发，外部失败不得启动内置 sidecar。
- [x] T012 [FR-015] 在 `ui/src/components/ConnectionBanner.tsx` 或新状态组件展示外部后端错误、重试与“恢复内置后端”入口；自动重连只针对当前外部上游。

## Phase 3: 能力门禁

- [x] T013 [FR-006] 在 `ui/src/acp/connection.ts` 为 `initialize` 增加类型化返回（`protocolVersion`、`agentInfo`、`agentCapabilities`），并在 `ui/src/state/store.ts` 保存 `backendInfo`。
- [x] T014 [FR-007] 新增 `ui/src/backendCapabilities.ts` 与 `useCapability`，定义能力矩阵与 unknown 探测规则；补充单元测试。
- [x] T015 [FR-007] 在 `ui/src/acp/connection.ts` 增加 `safeRequest`，捕获 `-32601` 并返回 `{ supported: false }`，避免全局报错。
- [x] T016 [FR-007] 排查 `ui/src/state/store.ts`、`ui/src/components/` 中所有 `_goose/unstable/*` 调用点，改为能力判断或 `safeRequest`；命令面板过滤不可用命令。
- [x] T017 [FR-007] 在设置页与相关组件为不支持项增加“当前后端不支持”的禁用状态与说明。

## Phase 4: 测试、密钥与界面

- [x] T018 [FR-008] [FR-012] 在 `bootstrap.rs`/`backend.rs` 实现“测试连接”：先经过与首次连接相同的命令确认，再启动临时上游、完成 initialize、返回 agent 信息/能力/耗时，失败清理；补充超时、取消与“未确认不启动”测试。
- [x] T019 [FR-011] [NFR-004] 在 `apps/desktop/src-tauri/src/secrets.rs` 或 `backend.rs` 增加后端 token/env 的凭据管理器读写；确保 `backends.json` 只存引用名。
- [x] T020 [FR-011] [NFR-004] 在子进程启动时使用 `env_clear()` + 白名单，补充“不继承 provider key/ZODER_*”的测试。
- [x] T021 [FR-012] [NFR-001] 新增后端确认对话框（可放在 `ui/src/components/settings/BackendSettings.tsx`），显示解析路径、参数、cwd/URL，并保存 `trusted_hash`；变更后重新确认。
- [x] T022 [FR-013] 新增 `ui/src/components/settings/BackendSettings.tsx`，在 `ui/src/components/SettingsDialog.tsx` 注册 section，并在 `ui/src/i18n.ts` 成对补齐中英文。
- [x] T023 [FR-014] 新增 `docs/compatibility/acp-backends.md`，记录来源版本、能力矩阵、Zoder 依赖方法与降级行为。

## Phase 5: 验证与收敛

- [x] T024 [FR-015] 在 `ui/e2e/fake-agent.mjs` 上扩展最小 stdio ACP 服务，覆盖核心可用、可选功能隐藏、断开与重连。
- [x] T025 [FR-006] [FR-014] 用本机 `goose acp` 与 `goose serve` 手工验证 initialize、会话、提示、取消、权限、断开；记录实际能力与本机测试版本。
- [x] T026 [NFR-006] [NFR-008] 记录 20 次本机切换耗时（停止旧进程 + 启动 + `initialize` 握手，p95 ≤ 5 秒）与核心提示延迟，确认阈值；在交付说明标注 Windows x64 真机验证结果。
- [x] T027 [FR-002] 运行 `cargo fmt --check`、`cargo clippy -D warnings`、`cargo test`、`npm --prefix ui test -- --run`、`npm --prefix ui run build`，再跑 `scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`；提交前跑完整 presubmit。

## Phase 6: 内置适配器预设

- [x] T028 [FR-016] 新增 `ui/src/backendPresets.ts` 与 `apps/desktop/src-tauri/src/backend_presets.rs`，定义 Goose、Claude Code、Codex、Gemini CLI 四个预设的 id、命令/参数、核实版本、来源链接、依赖探测与认证提示；补单元测试。
- [x] T029 [FR-016] 在 `apps/desktop/src-tauri/src/backend.rs` 增加预设探测命令（`where.exe`、Node/npx、`gemini`、`goose`），返回可用状态与解析后的命令；在 `main.rs` 注册。
- [x] T030 [FR-016] 在 `apps/desktop/src-tauri/src/backend.rs` 实现 Windows `npx.cmd` 解析：优先 `node.exe` + `npx-cli.js`，回退到固定 `cmd.exe /d /s /c` 包装；补参数转义与回归测试。
- [x] T031 [FR-016] 在 `ui/src/components/settings/BackendSettings.tsx` 增加预设选择器、预填表单、缺失依赖提示与版本/认证说明；确保仍走 FR-012 确认对话框。
- [x] T032 [FR-016] 在 `docs/compatibility/acp-backends.md` 增加 Claude Code、Codex、Gemini CLI 适配器行，并记录核实版本与来源链接。
- [x] T033 [FR-016] 用已安装的四个后端手工验证预设：`goose acp`、Claude Code 适配器、`codex-acp`、`gemini --acp`；记录成功/失败、实际能力与 Windows 运行条件。
- [x] T034 [FR-017] 在 `ui/src/state/store.ts` 增加 `resolveMcpServers(backendId)`，外部/SSH 后端默认不发送本地 stdio MCP 条目；在 `ui/src/mcp.ts` 与 `session/new`/`session/load` 调用点接入并补测试。
- [x] T035 [FR-015] 增加“杀死外部子进程后不启动内置 sidecar”的测试，覆盖 `scheduleReconnect`、`backend_restart` 与 UI 状态重置。证据：`ui/src/state/reconnect.test.ts:546`（`never starts the bundled sidecar when an external child is killed (scheduleReconnect, restart_backend, UI reset)`）；`apps/desktop/src-tauri/src/bootstrap.rs:4049`、`:4122`、`:4187`、`:4224` 的 `restart_external_*` 测试分别覆盖重启外部 stdio/SSH、缺失 profile 与 profile 变为 bundled，均断言不启动内置 sidecar。

## Phase 7: 收敛

- [x] T036 [FR-013] 将后端配置校验与操作错误（`backend.rs` 的 `validate_profile`/保存删除选择错误、`BackendSettings.tsx` 直接渲染的 `problems`/`error`）接入中英文成对文案或本地化键映射，确保中英文界面都可用；补 i18n 与组件测试。per PRODUCT.md FR-013 与验收标准、BackendSettings.tsx:256,271,982,993,1315 (partial)
