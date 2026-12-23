# 高风险命令门控清单

本文件是 Track B（高风险命令 capability 分组）的输入：先列需要显式授权的 46 条高风险命令（写盘 / 起进程 / 暴露网络 / 秘密 / 改仓库状态 / 越界读）。注册表里其余 103 条命令同样要显式授权，原因见文末「app ACL 是全有或全无」。

分组只影响本文件的可读性：`build.rs:168-173` 把整个 `GATED_COMMANDS` 扁平传给 `AppManifest::commands`，high 与 baseline 两组生成同样 11 行的 `allow-*`/`deny-*` TOML，`capabilities/default.json` 又把 149 条全授给 `main`。**把一条命令从 baseline 移到 high 不改任何运行期行为**（机械核实于 2026-12-14，见下节），改的是这张表作为 Track B 输入的准确性。

## 依据（已逐条核对）

- 命令注册表：`apps/desktop/src-tauri/src/main.rs:355-504` 的 `invoke_handler`（149 条）。下列 42 条本机高风险命令加 4 条跨主机只读命令（共 46 条，与 `build.rs` 的 high 组计数一致）全部在注册表中，无虚构命令。
- 命令定义（`#[tauri::command]` 下一行的 `pub fn`）：
  - `workspace.rs`：1001 `write_workspace_file`、1663 `create_workspace_entry`、1676 `rename_workspace_entry`、1689 `delete_workspace_entry`、2013 `workspace_git_checkout`、2143 `open_path`、2164 `reveal_path`
  - `terminal.rs`：806 `terminal_start`、1043 `terminal_input`、1113 `terminal_resize`、1175 `terminal_restart`、1145 `terminal_stop`、1159 `terminal_stop_all`
  - `engine_settings.rs`：208 `save_engine_setting`、243 `save_prompt`、257 `reset_prompt`、272 `has_typesafe_key`、277 `set_typesafe_key`
  - `bootstrap.rs`：70 `set_provider_key`、80 `clear_provider_key`
  - `pairing.rs`：328 `start_pairing`、425 `stop_pairing`、435 `revoke_pairing_client`
  - `local_control.rs`：839 `start_local_control`、902 `stop_local_control`
  - `preview_proxy.rs`：127 `preview_open`
  - `snapshots.rs`：1159 `snapshot_undo`、1216 `snapshot_restore_overwritten`
  - `bootstrap.rs`（A7 起新增的高风险组）：708 `backend_save`、752 `backend_delete`、819 `backend_env_set`、826 `backend_env_clear`、841 `backend_token_set`、850 `backend_token_clear`、1331 `backend_select`、1435 `backend_test`、1855 `remote_disconnect`、1912 `remote_connect`、2175 `remote_test`；180a003 移入 high 组：1582 `backend_probe_presets`、1594 `backend_resolve_preset`
  - `terminal.rs`（续）：955 `terminal_start_ssh`
  - `remote_fs.rs`：1698 `remote_fs_list`、1728 `remote_fs_read_text`、1749 `remote_fs_stat`、1771 `remote_fs_realpath`
- 调用方：在 `ui/src` 全量搜索 `invoke("<命令>"`；下表行号为实际 `invoke` 调用点。单元测试里的断言不算调用方，未列出。包了一层的模块（`preview.ts`、`snapshots.ts`）同时给出上层调用点。

## 门控清单

| 命令 | 风险类别（为什么危险） | 调用方（文件:行） | 是否门控 |
| --- | --- | --- | --- |
| `write_workspace_file` | 写盘：用前端给定的内容覆盖工作区内任意文件 | `ui/src/App.tsx:1411,1500,1552,1917`<br>`ui/src/components/CompanionPanel.tsx:36`<br>`ui/src/components/settings/AppSettings.tsx:111`<br>`ui/src/components/settings/RecipeSettings.tsx:555`<br>`ui/src/skillsLock.ts:280` | 是 |
| `create_workspace_entry` | 写盘：在工作区内新建文件或目录 | `ui/src/components/WorkspaceTree.tsx:368` | 是 |
| `rename_workspace_entry` | 写盘：重命名/移动条目，可覆盖既有路径 | `ui/src/components/WorkspaceTree.tsx:354` | 是 |
| `delete_workspace_entry` | 写盘：删除工作区文件，无回收站 | `ui/src/components/WorkspaceTree.tsx:444` | 是 |
| `open_path` | 起进程：以 `explorer` 拉起任意本地绝对路径（只挡 UNC，不限工作区） | `ui/src/components/FilePreview.tsx:369`<br>`ui/src/components/RightPanel.tsx:517`<br>`ui/src/components/WorkspaceTree.tsx:810` | 是 |
| `reveal_path` | 起进程：以 `explorer /select` 定位任意本地路径 | `ui/src/App.tsx:1640`<br>`ui/src/components/FilePreview.tsx:381`<br>`ui/src/components/RightPanel.tsx:646,704`<br>`ui/src/components/SettingsDialog.tsx:486`<br>`ui/src/components/WorkspaceChip.tsx:141`<br>`ui/src/components/WorkspaceTree.tsx:420`<br>`ui/src/components/settings/SnapshotSettings.tsx:53` | 是 |
| `terminal_start` | 起进程：在工作区根目录拉起 PowerShell | `ui/src/components/TerminalPanel.tsx:111` | 是 |
| `terminal_input` | 起进程：向 PTY 写入任意命令（等价于远程执行） | `ui/src/components/TerminalPanel.tsx:177` | 是 |
| `terminal_resize` | 起进程：改变 PTY 尺寸，属于同一条会话通道 | `ui/src/components/TerminalPanel.tsx:217,377` | 是 |
| `terminal_restart` | 起进程：重开 shell 会话，保留原工作区 | `ui/src/components/TerminalPanel.tsx:424` | 是 |
| `terminal_stop` | 起进程：终止指定终端进程树 | `ui/src/components/TerminalPanel.tsx:447,464` | 是 |
| `terminal_stop_all` | 起进程：终止全部终端进程 | `ui/src/App.tsx:1275` | 是 |
| `save_engine_setting` | 写盘：改写引擎配置（模型、运行参数），影响后续所有会话 | `ui/src/components/settings/AgentSettings.tsx:158,193` | 是 |
| `save_prompt` | 写盘：改写 goose 提示词文件 | `ui/src/components/settings/PromptSettings.tsx:66` | 是 |
| `reset_prompt` | 写盘：用内置模板覆盖用户提示词 | `ui/src/components/settings/PromptSettings.tsx:87,109` | 是 |
| `set_typesafe_key` | 秘密：写入/清除凭据库中的 typesafe key | `ui/src/components/settings/AgentSettings.tsx:127,142` | 是 |
| `has_typesafe_key` | 秘密：探测凭据库是否已存 key（只读） | `ui/src/components/settings/AgentSettings.tsx:62` | 是 |
| `set_provider_key` | 秘密：写入 provider key | 无（`ui/src` 无 `invoke` 调用点；现有界面走 `provider_models::set_model_provider_key`） | 是 |
| `clear_provider_key` | 秘密：删除 provider key | 无（同上，界面走 `clear_model_provider_key`） | 是 |
| `start_local_control` | 暴露网络：在 127.0.0.1 起本地控制 HTTP 端点并写发现文件 | `ui/src/components/settings/PairingSettings.tsx:155`（与 `stop_local_control` 按运行态二选一） | 是 |
| `stop_local_control` | 暴露网络：关闭本地控制端点 | `ui/src/components/settings/PairingSettings.tsx:155` | 是 |
| `start_pairing` | 暴露网络：在 LAN IP 上监听配对端口并签发令牌 | `ui/src/components/settings/PairingSettings.tsx:211,228` | 是 |
| `stop_pairing` | 暴露网络：关闭配对监听 | `ui/src/components/settings/PairingSettings.tsx:247` | 是 |
| `revoke_pairing_client` | 暴露网络：撤销已配对客户端的访问权 | `ui/src/components/settings/PairingSettings.tsx:175` | 是 |
| `preview_open` | 暴露网络：起本地预览代理端口并转发到任意本机端口 | `ui/src/preview.ts:24`（`ui/src/App.tsx:1817` 调用） | 是 |
| `snapshot_undo` | 写盘：把工作区文件回滚到检查点 | `ui/src/snapshots.ts:91`（`ui/src/App.tsx:948` 调用） | 是 |
| `snapshot_restore_overwritten` | 写盘：用快照内容覆盖被改写的文件 | `ui/src/snapshots.ts:103`（`ui/src/App.tsx:961` 调用） | 是 |
| `workspace_git_checkout` | 改仓库状态：切换工作区仓库分支 | `ui/src/components/BranchChip.tsx:77` | 是 |
| `backend_save` | 写盘：把后端 profile 写进 `backends.json`，可改写命令、参数与工作目录 | `ui/src/backendAdmin.ts:27`<br>`ui/src/components/settings/BackendSettings.tsx:149` | 是 |
| `backend_delete` | 写盘：删除后端 profile | `ui/src/backendAdmin.ts:32` | 是 |
| `backend_env_set` | 秘密：把 profile 的环境变量值写进凭据库；值只进不出，不回读也不入日志 | `ui/src/backendAdmin.ts:53` | 是 |
| `backend_env_clear` | 秘密：删除凭据库里的该环境变量值 | `ui/src/backendAdmin.ts:60` | 是 |
| `backend_token_set` | 秘密：写入外部后端的 WebSocket token | `ui/src/backendAdmin.ts:74` | 是 |
| `backend_token_clear` | 秘密：删除该 token | `ui/src/backendAdmin.ts:78` | 是 |
| `backend_select` | 起进程：切换活动后端，持 `RESTART_GATE` 重启或拉起 sidecar，影响之后所有会话 | `ui/src/backendAdmin.ts:36`<br>`ui/src/state/store.ts:2255` | 是 |
| `backend_test` | 起进程 + 暴露网络：按前端给定的 profile 拉起后端并握手 | `ui/src/backendAdmin.ts:41`<br>`ui/src/components/settings/BackendSettings.tsx:126` | 是 |
| `backend_probe_presets` | 起进程：为预设依赖逐条调用 `where.exe` 探测（`backend.rs` 的 `spawn_where`），无用户确认 | `ui/src/backendAdmin.ts:90` | 是 |
| `backend_resolve_preset` | 起进程：解析预设命令时同样经 `where.exe` 探测（`spawn_where`） | `ui/src/backendAdmin.ts:102` | 是 |
| `remote_disconnect` | 起进程：终止 SSH 桥与其子进程 | `ui/src/remoteAdmin.ts:40` | 是 |
| `remote_connect` | 起进程 + 暴露网络：按 profile 用 `ssh.exe` 建立到远端主机的桥，并回传远程工作区路径 | `ui/src/remoteAdmin.ts:35` | 是 |
| `remote_test` | 起进程 + 暴露网络：用 `ssh -G` 这类只解析的方式校验 profile，不建立会话 | `ui/src/remoteAdmin.ts:44` | 是 |
| `terminal_start_ssh` | 起进程：经 `ssh.exe` 在远端拉起 PTY 会话 | 无（`ui/src` 无 `invoke` 调用点；SSH 终端入口未接，见 `ui/src/components/TerminalPanel.tsx:283` 的注释） | 是 |
| `remote_fs_list` | 越界读：列远端主机目录，路径由前端给定，靠服务端 realpath 约束 | `ui/src/remoteAdmin.ts:110` | 是 |
| `remote_fs_read_text` | 越界读：读取远端主机的文本文件 | `ui/src/remoteAdmin.ts:117` | 是 |
| `remote_fs_stat` | 越界读：取远端主机的条目元数据 | `ui/src/remoteAdmin.ts:124` | 是 |
| `remote_fs_realpath` | 越界读：让远端解析真实路径，是上面三条的约束原语 | 无（`ui/src` 无 `invoke` 调用点；由服务端内部使用） | 是 |

> 「是否门控=是」表示已声明并在 main 窗口 capability 中授权（表末 4 条 `remote_fs_*` 在 `build.rs` 的 high 组里归入「跨主机只读」段，列入本表是因为它们跨主机读取）；主窗口的可达面不变，实际约束是未声明命令会被拒绝。

## 现状

- 上表 46 条（42 条本机高风险 + 4 条跨主机只读）已在 `apps/desktop/src-tauri/build.rs` 的 `GATED_COMMANDS` 中声明，构建生成 `permissions/autogenerated/<command>.toml`，并在 `capabilities/default.json` 以 `allow-<kebab>` 显式授权（例如 `open_path` → `allow-open-path`）。标识符取自构建产物 `gen/schemas/desktop-schema.json`，不是猜的命名规则。
- A7（合并 `origin/main` 后）为外部后端与远程工作区补了 16 行声明：`backend_*` 8 条、`remote_connect` / `remote_disconnect` / `remote_test` 3 条、`terminal_start_ssh` 1 条、`remote_fs_*` 4 条。此后 `GATED_COMMANDS`、`capabilities/default.json`、`permissions/autogenerated/`、`main.rs` 注册表四处同为 148 条；180a003 又把 6 条从基线组移入高风险组（`backend_probe_presets` / `backend_resolve_preset` 与 4 条 `remote_fs_*`），当前分组为 46 高风险 + 102 基线，由 `scripts/check-capabilities.mjs` 守住。此后新增 `fetch_provider_models`（baseline，拉取模型列表）后为 149 条：46 高风险 + 103 基线。
- `set_provider_key` / `clear_provider_key` 当前无界面调用点，但仍是可被任意 webview 调用的注册命令，且直接写凭据库，保留在清单里。

## app ACL 是全有或全无（实测结论）

在 `AppManifest::commands` 里声明任意一条应用命令后，Tauri 会把应用 ACL 切成“应用命令一律拒绝、只放行 capability 里有的条目”（tauri 2.13.0 `webview/mod.rs` 的 `has_app_acl_manifest` 分支；`tauri-utils` 的 `has_app_manifest` 只看 ACL 清单里是否存在应用清单条目）。也就是说“只门控 28 条、其余命令保持现状”在机制上做不到：只声明 28 条时，其余注册命令会以 `Command X not allowed by ACL` 被拒。

因此本批提交同时做了两件事：

- 当时（A7 之前）`GATED_COMMANDS` 与 `capabilities/default.json` 覆盖 `main.rs` 注册表里的全部 124 条命令，其中当时上表 28 条高风险命令排在最前，其余 96 条作为基线授权（注释里标明），保证本批提交不改变任何既有行为；A7 与 180a003 之后为 148 条（46 高风险 + 102 基线）。
- 应用命令从此是 fail-closed 白名单：新增命令若不在 `GATED_COMMANDS` 与 capability 里，会在运行期被拒绝，而不是默认放行。

真正的“少授权”要改界面流程：高风险命令背后的功能得先有替代实现（例如终端会话改由后端服务承载），才能把对应 `allow-*` 从 capability 里去掉；只删授权会直接打断对应界面。基线授权清单与 `GATED_COMMANDS` 的漂移由 Task 6 的 `scripts/check-capabilities.mjs` 守住。

## 人工负向验证

本节是每个 release candidate 跑一次的操作清单；2026-12-10 已首次执行，记录见文末。

- 为什么只能人工：仓库里没有可自动化的 Tauri IPC 测试台。`npm --prefix ui run test:e2e`（Playwright）跑在普通浏览器里，`isTauri()` 为 false（`ui/src/bootstrap.ts:79`），走的是配对 / 浏览器后备路径，从不经过真实 IPC，因此观察不到 ACL 判定。
- 能自动化的那部分已在门禁里：`scripts/check-capabilities.mjs` 比较 `main.rs` 注册表、`build.rs` 的 `GATED_COMMANDS`、capability 的 `allow-*` 与生成的 TOML 四方一致，且（R5b F6 起）逐个解析 `permissions/autogenerated/<x>.toml` 的内容断言 `identifier = "allow-<kebab(x)>"` 与 `commands.allow` 恰为 `["<x>"]`。它证明“清单一致”，不证明“运行期真的拒绝”；后者只能靠本节。
- 脚本的三类已知缺口（R5b 核过代码，明确**不修**，此处即为人工兜底范围）：
  1. **不解析分组**：`GATED_COMMANDS` 被扁平读取，high 与 baseline 的分组边界完全不在脚本视野里——把命令在两节之间挪动，`check-capabilities.mjs` 无感，只有本表的复核（Track B 输入）能发现错组。
  2. **`parseAllowed` 忽略 capability 的 `windows` 数组**：脚本把所有 capability 文件的 `allow-*` 求并集，不看该 permission 绑定到哪些窗口——某命令只授权给辅助窗口时，脚本仍按“main 可用”记账；窗口级面差异需人工对照 `capabilities/*.json` 的 `windows` 字段。
  3. **丢弃 `deny-*` 条目**：`parseAllowed` 只保留 `allow-` 前缀，capability 里显式写的 `deny-*`（与 allow 并存时以 deny 为准）不参与比对，也永远不会进 `extraInCapability`；清单上的“已拒绝”状态需人工读 JSON 确认。
- 频率：每个 release candidate 由人跑一次。

### 步骤

1. 临时从 `apps/desktop/src-tauri/capabilities/default.json` 删掉 `"allow-open-path"`（第 15 行），其余内容不动，尤其不要改 `build.rs` 的 `GATED_COMMANDS`。
2. 重新构建并启动（改了 capability 必须重新编译，仅热重载 UI 不会重新生成 ACL）：

   ```powershell
   cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml
   ```

   终端 A：`npm --prefix ui run dev`（Vite 起在 `http://localhost:5199`，即 `tauri.conf.json` 的 `devUrl`）；终端 B：`cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml`。仓库没有 `npm --prefix ui run tauri dev` 这个脚本；上面两条就是 `docs/runbook.md` §1 记录的启动方式，根目录的 `npm run tauri:dev` 与终端 B 等价。
3. 从界面触发 open path，任一入口均可：
   - 工作区文件树里右键一个文件 →「用系统默认程序打开」（`ui/src/components/WorkspaceTree.tsx:691`）；
   - 文件预览工具栏的同名按钮（`ui/src/components/FilePreview.tsx:358`）；
   - 文件面板里的「用系统默认程序打开」（`ui/src/components/RightPanel.tsx:507`）。
4. 预期结果：invoke 被拒（错误信息形如 `open_path not allowed by ACL`），资源管理器**不**被拉起；应用不崩溃。错误可见性因入口而异，判定时按入口区分：
   - 右键菜单：错误显示在文件树的 `actionError` 文本里；
   - 预览工具栏：该 `invoke` 没有 `catch`，以 unhandled rejection 出现在 webview 控制台；
   - 文件面板：`.catch(() => {})` 静默吞掉，界面上看不到任何提示；这一入口只算“没有崩溃”，不算“错误可见”。
   同时确认其它命令仍可用（例如「在文件夹显示」走 `reveal_path`，应照常打开资源管理器）。若出现所有命令一律被拒或窗口白屏，那是 ACL / capability 解析异常，不是本步骤的预期结果，应停下来排查。
5. 恢复 `"allow-open-path"`，重新 `cargo build`，重新启动，确认同一入口能拉起资源管理器。
6. 在本节下面的记录表里补一行：日期、构建版本（`git rev-parse --short HEAD`，并注明工作区是否 dirty）、执行人、结果、备注。

> 第 1–4 步期间 `node scripts/check-capabilities.mjs` 会报 `open_path` 落在 `missingInCapability`，`scripts/presubmit.ps1` 也会红；这是预期，不要为此改 `build.rs` 或 capability 之外的任何东西。第 5 步恢复后应重新变绿。这段删除不得提交。

### 记录

| 日期 | 构建版本 | 执行人 | 结果 | 备注 |
| --- | --- | --- | --- | --- |
| 2026-12-10 | `7216b08`（工作区 dirty：按第 1 步临时移除 `allow-open-path`） | Qoder（WebView2 远程调试端口直调 IPC，未经界面点击） | 通过 | 拒绝阶段：`open_path` 返回 `open_path not allowed. Permissions associated with this command: allow-open-path`，资源管理器未启动；正对照 `terminal_list` 正常返回。恢复授权并重建后，同一调用返回「路径不存在」——已过 ACL、进入参数校验。实际拒绝文案与本节预期措辞（`not allowed by ACL`）略有差异，以本记录为准。 |

> 免点击执行方式（本次所用）：启动应用时设 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`，用 CDP 对 `http://127.0.0.1:9222/json/list` 中的页面执行 `Runtime.evaluate` 调用 `window.__TAURI_INTERNALS__.invoke(...)`；判定标准与第 4 步相同。capability 改动仍需重新 `cargo build`，`check-capabilities.mjs` 在临时删除期间报红属预期。
