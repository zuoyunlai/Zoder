# 高风险命令门控清单

本文件是 Track B（高风险命令 capability 分组）的输入：只列需要显式授权的 28 条命令，其余约 90 条命令不在门控范围内。

## 依据（已逐条核对）

- 命令注册表：`apps/desktop/src-tauri/src/main.rs:245-369` 的 `invoke_handler`。下列 28 条全部在注册表中，无虚构命令。
- 命令定义（`#[tauri::command]` 下一行的 `pub fn`）：
  - `workspace.rs`：982 `write_workspace_file`、1642 `create_workspace_entry`、1653 `rename_workspace_entry`、1664 `delete_workspace_entry`、1963 `workspace_git_checkout`、2084 `open_path`、2101 `reveal_path`
  - `terminal.rs`：676 `terminal_start`、698 `terminal_input`、765 `terminal_resize`、824 `terminal_restart`、794 `terminal_stop`、808 `terminal_stop_all`
  - `engine_settings.rs`：208 `save_engine_setting`、243 `save_prompt`、257 `reset_prompt`、272 `has_typesafe_key`、277 `set_typesafe_key`
  - `bootstrap.rs`：28 `set_provider_key`、38 `clear_provider_key`
  - `pairing.rs`：311 `start_pairing`、407 `stop_pairing`、417 `revoke_pairing_client`
  - `local_control.rs`：839 `start_local_control`、902 `stop_local_control`
  - `preview_proxy.rs`：127 `preview_open`
  - `snapshots.rs`：1148 `snapshot_undo`、1204 `snapshot_restore_overwritten`
- 调用方：在 `ui/src` 全量搜索 `invoke("<命令>"`；下表行号为实际 `invoke` 调用点。单元测试里的断言不算调用方，未列出。包了一层的模块（`preview.ts`、`snapshots.ts`）同时给出上层调用点。

## 门控清单

| 命令 | 风险类别（为什么危险） | 调用方（文件:行） | 是否门控 |
| --- | --- | --- | --- |
| `write_workspace_file` | 写盘：用前端给定的内容覆盖工作区内任意文件 | `ui/src/App.tsx:1419,1505,1557,1892`<br>`ui/src/components/CompanionPanel.tsx:36`<br>`ui/src/components/settings/AppSettings.tsx:107`<br>`ui/src/components/settings/RecipeSettings.tsx:551`<br>`ui/src/skillsLock.ts:280` | 否 |
| `create_workspace_entry` | 写盘：在工作区内新建文件或目录 | `ui/src/components/WorkspaceTree.tsx:310` | 否 |
| `rename_workspace_entry` | 写盘：重命名/移动条目，可覆盖既有路径 | `ui/src/components/WorkspaceTree.tsx:296` | 否 |
| `delete_workspace_entry` | 写盘：删除工作区文件，无回收站 | `ui/src/components/WorkspaceTree.tsx:380` | 否 |
| `open_path` | 起进程：以 `explorer` 拉起任意本地绝对路径（只挡 UNC，不限工作区） | `ui/src/components/FilePreview.tsx:358`<br>`ui/src/components/RightPanel.tsx:507`<br>`ui/src/components/WorkspaceTree.tsx:691` | 否 |
| `reveal_path` | 起进程：以 `explorer /select` 定位任意本地路径 | `ui/src/App.tsx:1645`<br>`ui/src/components/FilePreview.tsx:368`<br>`ui/src/components/RightPanel.tsx:635,693`<br>`ui/src/components/SettingsDialog.tsx:431`<br>`ui/src/components/WorkspaceChip.tsx:138`<br>`ui/src/components/WorkspaceTree.tsx:356`<br>`ui/src/components/settings/SnapshotSettings.tsx:53` | 否 |
| `terminal_start` | 起进程：在工作区根目录拉起 PowerShell | `ui/src/components/TerminalPanel.tsx:69` | 否 |
| `terminal_input` | 起进程：向 PTY 写入任意命令（等价于远程执行） | `ui/src/components/TerminalPanel.tsx:138` | 否 |
| `terminal_resize` | 起进程：改变 PTY 尺寸，属于同一条会话通道 | `ui/src/components/TerminalPanel.tsx:176,296` | 否 |
| `terminal_restart` | 起进程：重开 shell 会话，保留原工作区 | `ui/src/components/TerminalPanel.tsx:325` | 否 |
| `terminal_stop` | 起进程：终止指定终端进程树 | `ui/src/components/TerminalPanel.tsx:351,366` | 否 |
| `terminal_stop_all` | 起进程：终止全部终端进程 | `ui/src/App.tsx:1317` | 否 |
| `save_engine_setting` | 写盘：改写引擎配置（模型、运行参数），影响后续所有会话 | `ui/src/components/settings/AgentSettings.tsx:158,193` | 否 |
| `save_prompt` | 写盘：改写 goose 提示词文件 | `ui/src/components/settings/PromptSettings.tsx:66` | 否 |
| `reset_prompt` | 写盘：用内置模板覆盖用户提示词 | `ui/src/components/settings/PromptSettings.tsx:87,109` | 否 |
| `set_typesafe_key` | 秘密：写入/清除凭据库中的 typesafe key | `ui/src/components/settings/AgentSettings.tsx:127,142` | 否 |
| `has_typesafe_key` | 秘密：探测凭据库是否已存 key（只读） | `ui/src/components/settings/AgentSettings.tsx:62` | 否 |
| `set_provider_key` | 秘密：写入 provider key | 无（`ui/src` 无 `invoke` 调用点；现有界面走 `provider_models::set_model_provider_key`） | 否 |
| `clear_provider_key` | 秘密：删除 provider key | 无（同上，界面走 `clear_model_provider_key`） | 否 |
| `start_local_control` | 暴露网络：在 127.0.0.1 起本地控制 HTTP 端点并写发现文件 | `ui/src/components/settings/PairingSettings.tsx:155`（与 `stop_local_control` 按运行态二选一） | 否 |
| `stop_local_control` | 暴露网络：关闭本地控制端点 | `ui/src/components/settings/PairingSettings.tsx:155` | 否 |
| `start_pairing` | 暴露网络：在 LAN IP 上监听配对端口并签发令牌 | `ui/src/components/settings/PairingSettings.tsx:211,228` | 否 |
| `stop_pairing` | 暴露网络：关闭配对监听 | `ui/src/components/settings/PairingSettings.tsx:247` | 否 |
| `revoke_pairing_client` | 暴露网络：撤销已配对客户端的访问权 | `ui/src/components/settings/PairingSettings.tsx:175` | 否 |
| `preview_open` | 暴露网络：起本地预览代理端口并转发到任意本机端口 | `ui/src/preview.ts:24`（`ui/src/App.tsx:1800` 调用） | 否 |
| `snapshot_undo` | 写盘：把工作区文件回滚到检查点 | `ui/src/snapshots.ts:91`（`ui/src/App.tsx:912` 调用） | 否 |
| `snapshot_restore_overwritten` | 写盘：用快照内容覆盖被改写的文件 | `ui/src/snapshots.ts:103`（`ui/src/App.tsx:925` 调用） | 否 |
| `workspace_git_checkout` | 改仓库状态：切换工作区仓库分支 | `ui/src/components/BranchChip.tsx:77` | 否 |

## 现状与后续

- `apps/desktop/src-tauri/capabilities/default.json` 目前只声明插件权限（`core:default`、`window-state:default`、`notification:default`、`updater:default`），没有任何应用命令条目，所以上表 28 条的“是否门控”全部为“否”。
- 后续任务在 `build.rs` 用 `AppManifest::new().commands(&[...])` 声明命令，让构建生成 `allow-*` 权限，再在 `capabilities/default.json` 引用；接入后本表该列改为“是”。首个门控子集只挑 `open_path`，验证构建产物里 `gen/schemas/desktop-schema.json` 的真实权限名，不猜命名规则。
- `set_provider_key` / `clear_provider_key` 当前无界面调用点，但仍是可被任意 webview 调用的注册命令，且直接写凭据库，保留在清单里。
