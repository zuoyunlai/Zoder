# 外部后端、SSH 工作区与快捷键 — 交付计划

- 日期：2026-12-09
- 规格：`docs/specs/external-backend/`、`docs/specs/remote-workspace/`、`docs/specs/keyboard-shortcuts/`
- 决策：`docs/adr/0007-acp-backend-transport-modes.md`
- 状态：已在 `feat/external-backend` 分支实施（2026-12-15 更新；规格仍为「草稿」，收敛状态见 `docs/specs/README.md`；尚未合入主干）

## 目标

在不改变内置 goose 默认体验的前提下，交付三件事：

1. 外部 ACP 后端：本机 stdio、本机/远程 WebSocket、SSH 变体，核心对话可用、goose 专属能力安全降级。
2. SSH 远程工作区：远程会话、远程终端，阶段 B 增加只读远程文件浏览。
3. 统一键盘快捷键：注册表、作用域、冲突检测、自定义与命令面板提示。

## 依赖与顺序

```text
M0 external-backend 传输基础
      │
      ├── M1 SSH 阶段 A（会话 + 终端）
      │        │
      │        └── M3 SSH 阶段 B（只读远程文件，可选/后置）
      │
M2 keyboard-shortcuts（可立即并行；terminal scope 等 M1 落地后接线）
      │
      └── M4 收敛：兼容性文档、真机验证、presubmit
```

- **M2 可以立即开始**：它只改 UI 与命令面板，不依赖后端；唯一交叉点是终端标签快捷键，等 M1 的 SSH 标签落地后接入 terminal scope。
- **M1 依赖 M0**：SSH 复用 `BackendTransport`、回环桥、子进程管理与 profile 存储，避免维护第二套 SSH 参数、票据和生命周期。
- **M3 依赖 M1**：只在阶段 A 的真机验证通过后，才引入 `russh`/`russh-sftp` 与只读文件面板。
- 不推荐先做 SSH 再回头抽象后端：那会把桥、进程管理和能力门禁重写一遍，且切换/清理逻辑最容易留下孤儿进程。

## 里程碑

### M0：外部后端传输基础

- 对应任务：`external-backend/TASKS.md` T001–T017。
- 交付：`backend.rs` 配置与 `backends.json`；`acp_bridge.rs` 的 `Sidecar`/`ChildStdio`/`RemoteWs` 上游；stdio 子进程生命周期；`bootstrap`/`backend_select` 命令；`backendInfo` 与能力门禁；Goose、Claude Code、Codex、Gemini CLI 四个内置适配器预设。
- 完成门槛：
  - 设置页可添加并测试本机 `goose acp`；核心会话、提示、取消、权限可用。
  - 只实现核心方法的 fake agent 上，可选功能入口全部隐藏。
  - 切换 20 次无残留子进程；特性关闭时启动路径与现在一致。
  - `cargo test`、`npm --prefix ui test -- --run` 通过。

### M1：SSH 远程工作区阶段 A

- 对应任务：`remote-workspace/TASKS.md` T001–T014。
- 交付：SSH profile 校验；`ssh -T` stdio 启动；远程 `cwd` 与 workspace scope；本地专属功能门禁；远程终端多标签；四类错误诊断。
- 完成门槛：
  - 真实 Linux 主机 + `goose acp` 能完成新建会话、提示、远程工具调用与远程终端。
  - 本地工作区无写入；文件树/符号/快照/预览显示禁用原因。
  - 未知主机密钥、认证失败、远端命令缺失分别可见；断开无孤儿 `ssh`。
  - 切换配置与切回本地后会话/最近工作区不串线。

### M2：键盘快捷键

- 对应任务：`keyboard-shortcuts/TASKS.md` T001–T019。
- 交付：注册表、归一化/格式化、冲突检测、覆盖存储、单一分发器、设置页、命令面板提示、旧监听迁移。
- 完成门槛：
  - 现有 `App`/`ChatPane`/`TerminalPanel` 全局监听全部迁移，同一按键只触发一次。
  - 输入框、终端、弹层、只读状态行为符合作用域规则。
  - 自定义绑定跨重启保留；冲突检测与恢复默认可用。
  - WebView2 保留组合的真机矩阵有记录。

### M3：SSH 远程文件（阶段 B，可选）

- 对应任务：`remote-workspace/TASKS.md` T015–T018。
- 前置条件：M1 真机验证通过；确认 `russh`/`russh-sftp` 在 Windows 构建、体积和审计上可接受。
- 交付：只读目录列取、文本读取、图片元信息；根内路径校验、符号链接检查、大小/超时限制。
- 不交付：远程写入、删除、重命名、远程预览代理、远程索引。

### M4：收敛

- 对应任务：三份 `TASKS.md` 的验证任务；`external-backend/TASKS.md` T023 的兼容性文档。
- 交付：`docs/compatibility/acp-backends.md`；`docs/runbook.md` 的 SSH 排障；真机验证记录；完整 `scripts/presubmit.ps1`。
- 完成门槛：规格状态可从“草稿”转为“待批准”或“已实现”；所有未验证项在交付说明中明确标注。

## 文件地图

| 区域 | 主要文件 | 规格 |
| --- | --- | --- |
| 后端配置与进程 | `apps/desktop/src-tauri/src/backend.rs`、`acp_bridge.rs`、`bootstrap.rs`、`main.rs`、`platform.rs` | external-backend |
| SSH | `apps/desktop/src-tauri/src/remote_ssh.rs`、`remote_fs.rs`（阶段 B） | remote-workspace |
| 前端连接 | `ui/src/bootstrap.ts`、`ui/src/acp/connection.ts`、`ui/src/backendCapabilities.ts`、`ui/src/state/store.ts` | external-backend |
| 工作区门禁 | `ui/src/workspace.ts`、`ui/src/components/WorkspaceTree.tsx`、`RightDock.tsx`、`FilePreview.tsx` | remote-workspace |
| 终端 | `apps/desktop/src-tauri/src/terminal.rs`、`ui/src/components/TerminalPanel.tsx` | remote-workspace |
| 快捷键 | `ui/src/shortcuts/`、`ui/src/components/settings/KeyboardSettings.tsx`、`CommandPalette.tsx`、`App.tsx` | keyboard-shortcuts |
| 文档 | `docs/compatibility/acp-backends.md`、`docs/runbook.md` | external-backend / remote-workspace |

## 风险门禁

- **真实 SSH 主机**：M1 合并前必须有至少一台 Linux/macOS 主机完成 known_hosts、密钥认证、`goose acp` 与远程终端的端到端验证；没有主机时只能标注“未验证”，不能声称完成。
- **goose 双形态**：M0 合并前用 `goose acp`（stdio）与 `goose serve`（WebSocket）各跑一遍核心流程，记录版本与能力差异。
- **外部后端失败**：自动重连只能针对当前外部上游；杀死外部子进程后不得启动内置 sidecar，也不能静默切换后端。测试必须覆盖 `scheduleReconnect`、`backend_restart` 与 UI 状态重置。
- **MCP 外发**：外部/远程后端的 `session/new`/`session/load` 默认不携带本地 stdio MCP、env、headers 或本地路径；需要用户逐后端确认。
- **SSH 配置边界**：启动参数必须包含 `-F none` 与禁用 `LocalCommand`/`ProxyCommand`/`ProxyJump`/转发的选项；用一份带 `LocalCommand`/`LocalForward` 的测试配置验证不会生效。
- **WebView2 组合键**：M2 必须在 `tauri.conf.json` 设置 `browserAcceleratorKeys: false`，并逐项验证 `Ctrl+N/J/Shift+T/W/F` 确实到达分发器；若仍被拦截，立即更换默认绑定或逐键覆盖，不要用 `preventDefault` 硬抢。
- **外部后端安全预期**：外部 agent 不继承 Zoder 的 goose 补丁；确认页与设置页必须明确警告，测试要覆盖“用户取消确认后不启动”。
- **工作区串线**：远程 POSIX 路径与本地 Windows 路径必须使用不同 scope key；任何 lower-case/反斜杠规范化都要有回归测试。
- **当前工作树**：实施前先确认现有未提交改动归属；每个任务只 stage 自己列出的文件，不要把无关改动带进提交。

## 验证矩阵

| 改动 | 至少运行 |
| --- | --- |
| `ui/src/**` | `npm --prefix ui test -- --run` + `npm --prefix ui run build` |
| `apps/desktop/src-tauri/src/**` | `cargo fmt --check` + `cargo clippy -D warnings` + `cargo test` |
| 跨前后端 / 后端启动 | `scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`，提交前完整 presubmit |
| 仅在真实 SSH 主机可用 | 手工验证并在交付说明标注“已验证/未验证” |
| 仅文档 | `npm run check:specs`；引用路径必须存在 |

## 明确不做

- 不自动安装远端 agent、不自动配置远端模型密钥。
- 不实现 SSH 密码认证、`ProxyCommand`、多跳、端口转发。
- 不保证外部后端具备 goose 全部功能。
- 不做系统级全局热键、原生菜单 accelerator 或宏。
- 不在本轮引入远程写入、远程预览代理、远程 LSP/符号索引。
