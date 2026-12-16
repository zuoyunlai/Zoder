# SSH 远程工作区 — Tasks

- 关联规格：`docs/specs/remote-workspace/PRODUCT.md`、`TECH.md`
- 依赖：`docs/specs/external-backend/` 的 `BackendTransport` 与桥接基础
- 说明：阶段 A 交付“远程会话 + 远程终端”；阶段 B 交付只读远程文件浏览。

## Phase 1: 传输、配置与开关

- [x] T001 [FR-001] [NFR-001] [NFR-002] 在 `apps/desktop/src-tauri/src/backend.rs` 增加 SSH profile 结构、字段白名单校验与 `backends.json` 读写；在 `apps/desktop/src-tauri/src/remote_ssh.rs` 增加校验单元测试。
- [x] T002 [FR-003] [NFR-004] 在 `apps/desktop/src-tauri/src/remote_ssh.rs` 实现 `ssh.exe` 参数数组（含 `-F none`、`ClearAllForwardings=yes`、`PermitLocalCommand=no`、`ProxyCommand=none`、`ProxyJump=none`）、共享环境白名单、Job Object 生命周期与重试/取消；补充 argv、配置绕过与清理测试。
- [x] T003 [FR-003] [NFR-003] 在 `apps/desktop/src-tauri/src/acp_bridge.rs`（规划期旧名 `acp_proxy.rs`，T002 重构后不存在）增加 `ChildStdio` 上游与 NDJSON ↔ WebSocket 分帧泵；补充半包、超长行、子进程退出测试。
- [x] T004 [FR-002] 在 `apps/desktop/src-tauri/src/bootstrap.rs` 或 `backend.rs` 增加 `remote_test`、`remote_connect`、`remote_disconnect`、`remote_status` 命令，并在 `apps/desktop/src-tauri/src/main.rs` 注册；通过事件推送状态。
- [x] T005 [FR-009] [NFR-007] 在 `ui/src/features.ts`、`ui/src/components/settings/FeatureSettings.tsx` 与 `ui/src/App.tsx` 增加 `RemoteWorkspace` 开关，默认关闭并隐藏入口。

## Phase 2: 远程会话与工作区范围

- [x] T006 [FR-004] [FR-005] 扩展 `apps/desktop/src-tauri/src/bootstrap.rs` 的 `Bootstrap`（`backendId`、`backendKind`、`workspaceScope`），同步 `ui/src/bootstrap.ts` 与 `ui/src/state/store.ts`；连接时无论本地是否已有工作区都必须主动 `enterScope` 并使用远程 `cwd`。
- [x] T007 [FR-011] 在 `ui/src/workspace.ts` 增加 scope-aware 的 workspace/lastSession/archived map，远程路径不转小写/反斜杠；在 `ui/src/state/store.ts` 与 `ui/src/state/store.test.ts` 覆盖切换、取消运行与最近工作区恢复。
- [x] T008 [FR-005] 在 `ui/src/components/WorkspaceTree.tsx`、`RightDock.tsx`、`FilePreview.tsx`、`SymbolSearchList.tsx`、`GitPanel.tsx` 增加远程禁用状态与原因文案。
- [x] T009 [FR-005] 新增 `apps/desktop/src-tauri/src/workspace_scope.rs`，在 `workspace.rs`、`media.rs`、`html_preview.rs`、`workspace_watch.rs`、`symbol_index.rs`、`lsp.rs`、`snapshots.rs`、`preview_proxy.rs` 及 Git/搜索/打开/显示命令入口调用 `require_local_scope()`；补充远程 scope 拒绝测试。
- [x] T010 [FR-001] [FR-010] 新增 `ui/src/components/settings/RemoteWorkspaceSettings.tsx`，在 `ui/src/components/SettingsDialog.tsx` 注册 section，并在 `ui/src/i18n.ts` 成对补齐中英文。
- [x] T011 [FR-008] [NFR-005] 在 `apps/desktop/src-tauri/src/remote_ssh.rs` 收集/脱敏 stderr，在 `ui/src/components/ConnectionBanner.tsx` 或远程状态组件展示四类错误。

## Phase 3: 远程终端

- [x] T012 [FR-006] 在 `apps/desktop/src-tauri/src/terminal.rs` 增加 `terminal_start_ssh`、POSIX 工作目录引用和 `TerminalInfo.kind/profileId`，并在 `main.rs` 注册。
- [x] T013 [FR-006] [FR-010] 在 `ui/src/components/TerminalPanel.tsx` 显示 SSH 标签、复用现有标签栏与回放，并改用 `docs/specs/keyboard-shortcuts/` 的 terminal scope。（现状注记，2026-12-15：组件展示壳已就位，但 `ui/src` 仍无 `terminal_start_ssh` 调用点——远程终端目前没有用户入口，仅在评估脚本层可达，不得对用户宣传为「可用」。）
- [x] T014 [FR-006] [NFR-008] 补充 `apps/desktop/src-tauri/src/terminal.rs` 单元测试与 `ui/src/components/TerminalPanel.test.tsx` 交互测试，覆盖新标签、关闭、退出与首字节时间手工记录。

## Phase 4: 阶段 B 只读远程文件

- [x] T015 [FR-007] 新增 `apps/desktop/src-tauri/src/remote_fs.rs`，通过系统 `ssh -T -F none ... -s <user>@<host> sftp` 建立 SFTP 通道；只引入 SFTP v3 协议层，不引入读取私钥或自行认证的 SSH 库。
- [x] T016 [FR-007] 在 `remote_fs.rs` 实现 `list`、`read_text`、`stat`、`realpath` 命令并在 `main.rs` 注册；路径规范化、根内校验、500 条/200 KB/20 MB 限额与 5 秒超时；补“Zoder 不打开 identityFile”的测试。
- [x] T017 [FR-007] 在 `ui/src/components/WorkspaceTree.tsx` 与 `FilePreview.tsx` 接入只读远程文件，禁用写入/删除/重命名入口；补充越界与超限测试。
- [x] T017b [FR-001] [FR-002] [FR-005] [FR-008] [FR-009] [FR-010] [FR-011] 补齐远程连接面板：替换 `RemoteWorkspaceSettings.tsx` 占位、补 SSH profile 增删改复制表单（`BackendSettings.tsx:1428` 明确拒绝编辑 SSH）、订阅 `remote://changed`、store 保存 `remoteState`/`remoteProfileId`、把 `errorType`/`errorDetails` 回灌 `ConnectionBanner`、连接成功后成为 `enterScope` 的唯一调用方。（控制器新增：原计划无任务覆盖 AC-001/002/009/010 的驱动界面。）
- [ ] T018 [NFR-008] 在局域网测试主机上记录 500 条目目录列取与文件读取耗时，写入 `docs/evaluation/` 或测试说明。（未勾原因：当前环境没有可用的局域网物理测试主机；已有测量仅为 WSL2 NAT 回环，记录在 `docs/evaluation/remote-workspace-sftp-timing-2026-12-12.md`，该文档明确不得据此宣布 NFR-008 达标。本任务保持未勾，待真实局域网测试主机复测后补记录。）
- [x] T017c [FR-002] [AC-002] 让「连接中可取消」真的可取消：为 SSH 的 `remote_test` 与 `remote_connect` 提供可被外部举起的共享 cancel slot（现状 `bootstrap.rs:1782` 的 `AtomicBool` 是闭包局部，除该线程外无人能置位，`is_cancelled` 分支为死代码；`remote_connect` 完全没有取消通道），并在 `RemoteWorkspaceSettings.tsx` 的 connecting 态提供「取消」入口，取消后状态回到 `idle` 且本机不留 `ssh.exe` 子进程。（控制器复审 T017b 时发现：原计划把取消放在 T002/T020，但两者都只覆盖 stdio 探测与手工验证，没有任务负责 SSH 侧通道与按钮。执行位置在 T019 之后、T020 之前——T020 要手工验证「取消」，没有本任务就无从验证。）

## Phase 5: 验证与文档

- [x] T019 [NFR-006] 在 `apps/desktop/src-tauri/src/platform.rs` 或 `remote_ssh.rs` 增加 `ssh.exe` 探测与“未找到 OpenSSH”错误；补充缺失场景测试。
- [x] T020 [FR-002] [FR-008] 用真实 Linux 主机 + `goose acp` 手工验证密钥认证、未知主机密钥、认证失败、远端命令缺失、取消与断开，并在交付说明标注“已验证/未验证”。
- [x] T021 [FR-001] 更新 `docs/runbook.md` 的 SSH 远程工作区排障步骤，并运行 `scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`；提交前跑完整 presubmit。

## Phase 6: 收敛

- [x] T022 [FR-006] 按 TECH.md §6 实现真正交互式 SSH 终端：`terminal_start_ssh` 校验 POSIX 绝对工作目录后用 ConPTY 启动 `ssh.exe -t ... <固定 cd + shell 命令>`（POSIX 单引号转义），并让 `terminal_input`、`terminal_resize`、`terminal_restart`、关闭与清理对 SSH 终端可用；补参数、引号、输入、尺寸、重启与退出测试。per PRODUCT.md FR-006 与验收标准、TECH.md:118-123 (contradicts)
- [x] T023 [FR-006] 在 UI 接入 SSH 终端用户入口：已连接远程工作区时可从终端面板/远程面板新建、重启、关闭 SSH 标签，标签显示 `SSH: <name>` 且输出不进入会话记录；补交互测试。per PRODUCT.md FR-006 与验收标准 (missing)
- [x] T024 [FR-010] 将 SSH 相关用户可见文案（`backend.rs::validate_profile` 的 SSH 校验、`terminal.rs` 的拒绝文案、`RemoteWorkspaceSettings.tsx` 直接展示的后端消息）接入中英文成对翻译，禁止界面直接展示仅中文的 Rust 字符串；补中英文测试。per PRODUCT.md FR-010 与验收标准、RemoteWorkspaceSettings.tsx:593,687 (partial)
- [x] T025 [FR-010] 让远程保存流程复用的 `BackendTrustDialog` 记录打开前焦点并在关闭或确认后恢复到触发元素，满足远程配置对话框焦点返回要求；补键盘测试（与 keyboard-shortcuts T022 共用同一修复）。per PRODUCT.md FR-010 与验收标准、BackendSettings.tsx:88-183 (partial)
