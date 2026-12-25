# 会执行工作区内容的入口清单

- 日期：2026-12-24
- 依据：`docs/specs/workspace-trust/PRODUCT.md` FR-011、FR-012；`docs/audit/full-repo-audit-2026-12-24.md` §7.1
- 性质：事实基线。新增或修改会读取、执行工作区内容的宿主入口时必须同步本表，并在 `workspace_trust.rs` 的结构测试里加一行守卫顺序断言。

## 信任判定（唯一入口）

- `apps/desktop/src-tauri/src/workspace_trust.rs:123` `is_trusted`：注册表缺失、损坏或超大一律返回 `false`（fail-closed）。
- `apps/desktop/src-tauri/src/workspace_trust.rs:129` `require_trusted`：守卫失败时返回带动作说明的错误，调用方必须在副作用之前调用。
- 路径规范化复用 `normalize_key`（`workspace_trust.rs:59`）：绝对路径、去长路径前缀、去尾分隔符、Windows 折叠大小写。
- 活动工作区根：`workspace.rs:946` `workspace_set_active` 由界面在切换/加载工作区时同步；`workspace.rs:2348` `require_active_workspace` 比较渲染层传入的根，未激活或不一致时拒绝。

## 入口分类

### A. 受信任门禁（宿主侧执行工作区内容，副作用前必须调用 `require_trusted` / `is_trusted`）

| 入口 | 位置 | 守卫与理由 |
| --- | --- | --- |
| git checkout | `workspace.rs:2498` `workspace_git_checkout` | `require_trusted_workspace`（`workspace.rs:2333`，转调 `require_trusted`）；checkout 会触发仓库 hooks |
| git worktree 创建 | `workspace.rs:2439` `workspace_git_worktree_create` | `require_trusted_workspace`；worktree add 会检出仓库内容并触发 hooks |
| LSP 诊断 | `lsp.rs:879` `lsp_diagnostics` | `diagnostics_trusted`（`lsp.rs:874` → `is_trusted`）；语言服务器会加载仓库配置（如 `build.rs`、tsconfig 插件） |
| 技能投影计划/应用/移除与 stub 同步 | `library.rs:1087` `zoder_stub_sync`、`:1115` `library_plan`、`:1131` `library_apply`、`:1148` `library_remove` | `workspace_trusted`（`library.rs:1061` → `is_trusted`）或 `require_trusted_workspace`；写入仓库内的投影目录 |
| 仓库 MCP 配置导入 | `mcp_import.rs:626` `mcp_import_scan`、`:641` `mcp_import_apply` | `workspace_trusted`（`mcp_import.rs:621` → `is_trusted`）与 `verify_origin`（`mcp_import.rs:438`）；未信任仓库条目默认不可信并拒绝导入 |
| HTML 预览 | `html_preview.rs:95` `prepare_workspace_html` | `workspace_trust::require_trusted`（2026-12-24 新增）；沙箱 iframe 仍会执行工作区脚本，且读取同目录资源 |

### B. 读取/写入工作区文件（信任门按设计不拦截，但校验活动工作区根）

| 入口 | 位置 | 守卫 |
| --- | --- | --- |
| 目录/文件/图片读取与元数据 | `workspace.rs` `list_workspace_dir`、`read_workspace_file`、`read_workspace_image`、`read_workspace_file_meta`、`search_workspace_files`、`search_workspace_entries`、`search_workspace_contents` | `require_local_scope` + `require_active_workspace` |
| 文件写入与条目操作 | `workspace.rs` `write_workspace_file`、`create_workspace_entry`、`rename_workspace_entry`、`delete_workspace_entry` | 同上 |
| 媒体预览 | `media.rs:89` `prepare_workspace_media` | 同上（只读；信任门不拦截文件读取） |
| git 面板只读命令 | `workspace.rs` `workspace_git_status`、`workspace_git_diff`、`workspace_git_log`、`workspace_git_branch`、`workspace_git_branches`、`workspace_git_worktrees` | `require_local_scope` + `require_active_workspace`；git 调用统一走 `platform.rs:136` `git_command`（`-c core.fsmonitor=false` + `GIT_CONFIG_NOSYSTEM=1`），`git_diff` 另加 `--no-ext-diff --no-textconv` 防止仓库配置的 textconv 驱动执行命令 |

### C. 显式用户动作（不绑定工作区项目内容，不做信任门禁，如实说明）

| 入口 | 位置 | 说明 |
| --- | --- | --- |
| 终端 | `terminal.rs:1261` `terminal_start` | 用户在终端面板显式启动 PowerShell；不执行项目配置，信任门不是沙箱（`workspace-trust` 非目标） |
| 预览代理 | `preview_proxy.rs:109` `preview_open` | 用户显式输入本地端口，不读取工作区内容 |
| 工作区文件监听与符号索引 | `workspace_watch.rs`、`symbol_index.rs` | 只读解析/监听，不执行工作区内容 |
| hooks、agents、技能文件浏览 | `hooks_info.rs`、`claude_agents.rs`、`skill_files.rs` | 仅解析展示；真正加载仍由侧车按信任快照过滤 |

### D. 侧车内部项目内容加载

`patches/goose/0052-workspace-trust.patch` 在创建会话时写入信任快照，并过滤项目指令、技能、hooks、插件与插件 MCP、agents、recipes 与 checks。该项由侧车补丁测试覆盖，不在宿主入口清单内重复实现。

## 验证

- 结构测试：`workspace_trust.rs` 的 `trusted_entries_guard_before_side_effects` 锁定 A 类入口的守卫顺序；`workspace.rs` 的 `file_commands_check_the_active_root_before_touching_disk` 锁定 B 类文件命令的活动根守卫顺序。
- 行为测试：`require_active_workspace_must_match_the_renderer_root`（`workspace.rs` tests）、`require_trusted_fails_closed_for_missing_and_untrusted`（`workspace_trust.rs` tests）、`workspace_trust.rs` 既有注册表与路径别名测试。
- 已知边界：`workspace_set_active` 自身由界面调用；它防止渲染层个别文件命令传入任意根，但不构成对完全失控渲染层的隔离（CSP 与 Tauri ACL 仍是外层防线）。若要进一步收紧，需将活动工作区限制为原生文件夹选择器确认过的根。
