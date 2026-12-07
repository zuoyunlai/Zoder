# 工作区信任门设计

- 日期：2026-12-07
- 状态：待批准
- 范围：Zoder 桌面端 + 内置 goose sidecar
- 相关：`docs/freehand-borrowing-report.md` P0-2

## 1. 意图

Zoder 现在对任何工作区都会把 `AGENTS.md` / `CLAUDE.md` / `.goosehints` 交给模型，并且 goose 还会从工作区加载项目技能、`.claude/settings.json` 的 command hooks、`.agents/plugins` 的 hooks/MCP/skills。克隆或下载一个仓库，就可能把指令注入模型上下文，甚至让项目 hooks 执行命令。

本设计加一道**工作区信任门**：第一次打开工作区时询问是否信任；只有受信任的工作区才加载项目可控的指令、技能、hooks、插件与 MCP。信任记录在应用数据目录，仓库本身不能修改它。

信任在**会话创建时快照**：`session/new`、fork、定时任务、CLI 新会话读取当时的注册表；`session/load` 使用会话创建时保存的快照。之后修改信任只影响新会话，已打开的会话不回溯。

## 2. 目标

- 首次打开未设置的工作区时，明确询问并记住选择。
- 未受信任时：不加载项目 `AGENTS.md` / `CLAUDE.md` / `.goosehints`、项目技能、项目 hooks、项目插件及其 MCP/skills。
- 受信任时：行为与今天一致。
- 用户级内容（`~/.agents`、用户配置的全局 hooks/插件/MCP）不受影响。
- 信任状态可见、可撤销；错误可解释。
- 信任状态在会话创建时快照并持久化；已创建的会话不因后续信任变更而改变。
- 同一 sidecar 内不同工作区、不同会话可以有不同信任状态。

## 3. 非目标

- 不是沙箱。命令仍以用户权限运行；不阻止模型读取文件、访问网络。
- 不改变命令审批与工具权限系统。
- 不做仓库内容扫描或“恶意指令检测”。
- 不阻止用户在未信任工作区手动执行命令。
- 不改变上游 goose 在未设置环境变量时的行为（默认信任）。

## 4. 反目标

- 项目内文件能改变信任状态。
- 信任记录放 localStorage 或工作区内。
- 用全局开关让所有工作区一起信任/不信任。
- 每次修改信任都强制重启 sidecar。
- 未信任状态被静默隐藏。

## 5. 约束

- Zoder 仅支持 Windows；路径需处理盘符、UNC、`\\?\` 前缀、大小写不敏感、尾部分隔符。
- goose 是单进程、多会话；`session/new` / `session/load` 每个会话带自己的 `cwd`。
- goose 的 `CONTEXT_FILE_NAMES` 是全局配置，不能按工作区切换；必须在加载时按 `working_dir` 判断。
- 项目 hooks 与插件 MCP 能执行命令，必须与指令文件一起挡。
- 不做协议大改：信任由 goose 在会话创建时读取注册表并写入 `Session`，不要求 ACP 客户端传标志。
- `session/load` 必须使用会话创建时的快照；老会话（补丁前创建）默认按“受信任”保留原行为。

## 6. 方案选择

### A. 信任注册表文件 + goose 补丁（采用）

Zoder 在应用数据目录维护 `workspace-trust.json`；启动 sidecar 时通过环境变量 `ZODER_WORKSPACE_TRUST_FILE` 告诉 goose。goose 打一个补丁：会话创建时读取注册表，把结果写进 `Session.workspace_trusted`；之后所有“从工作区加载项目内容”的入口都读会话快照，而不是实时查表。

- 覆盖所有会话创建路径，包括 ACP、fork、scheduler、CLI；`session/load` 读持久化快照。
- 同一 sidecar 内不同工作区、不同会话可不同。
- 不需要改 ACP 协议。
- 补丁集中在一个模块 + 若干个调用点，便于升级兼容。
- 代价：会话表加一列并迁移；旧会话默认 `true` 以保留原行为。

### B. ACP `session/new` 传信任标志（否决）

需要改协议与所有入口；`session/load`、scheduler、CLI 不会带标志；旧客户端/旧会话无法覆盖。

### C. 全局 config 开关 + 重启 sidecar（否决）

无法让同一 sidecar 内多个工作区不同信任；每次切换工作区都要重启，破坏后台会话。

## 7. 设计

### 7.1 信任注册表

位置：`<应用数据目录>/workspace-trust.json`（`data_root()/workspace-trust.json`，与 `goose-home/` 同级）。

格式：

```json
{
  "version": 1,
  "workspaces": {
    "G:\\Projects\\demo": "trusted",
    "G:\\Downloads\\unknown-repo": "untrusted"
  }
}
```

- 键：规范化后的工作区路径。
- 值：`"trusted"` / `"untrusted"`；没有条目 = 未设置 = 未信任。
- 只记录用户明确回答过的路径；不在启动时批量写入。
- 注册表是“当前策略”；会话快照是“创建时的策略”。`status` / `list` 读注册表；加载器读快照。
- 写入使用 `fsutil::atomic_write`；进程内用 `Mutex` 串行化读改写。
- 文件损坏或不可读：记录警告，按“全部未信任”处理；UI 提供“修复信任配置”（重写为空表）。

规范化：

1. `std::fs::canonicalize`（路径存在时）。
2. 去掉 Windows `\\?\` / `\\?\UNC\` 前缀。
3. 统一尾部分隔符（去掉末尾 `\` / `/`，根目录除外）。
4. 比较时在 Windows 上转小写。
5. `canonicalize` 失败（离线 UNC、已删除目录、`subst` 盘等）时退回词法规范化：绝对路径、去 verbatim 前缀、统一分隔符、Windows 小写；查询时同时尝试 canonical 与词法键。别名（junction/subst）解析到同一目标则共享信任；无法解析的别名可能需要重新信任。

信任范围：

- 一条 `trusted` 记录覆盖该路径及其所有子目录，**不覆盖父目录**。
- 读取每个 hints / skills / agents / checks 目录前单独判断：只有位于某个受信任根之下才允许。
- 因此信任 `C:\repo` 会让 `C:\repo\sub` 继承；只信任 `C:\repo\sub` 不会加载 `C:\repo\AGENTS.md`。
- git root 在 workspace 之上时，只加载受信任根覆盖的目录；父目录的 `AGENTS.md` 不因为 cwd 在子目录而放行。

### 7.2 goose 补丁

新增 `crates/goose/src/workspace_trust.rs`：

```rust
pub fn is_trusted(working_dir: &Path) -> bool   // 读注册表，供会话创建时快照
```

- `ZODER_WORKSPACE_TRUST_FILE` 未设置 → `true`（保持上游行为）。
- 已设置但文件不存在/损坏/无条目 → `false`。
- 条目为 `"trusted"` → `true`；`"untrusted"` → `false`。
- 按文件 `mtime + len` 缓存解析结果。
- 会话创建时调用一次，写入 `Session.workspace_trusted`；加载器不再查注册表。

补丁编号：`0051-workspace-trust.patch`。

加载点与处理（全部读会话快照，不实时查注册表）：

| 位置 | 处理 |
|---|---|
| `hints/load_hints.rs::load_hint_files` | 未信任时跳过 `local_directories` 循环；全局 hints 仍加载；按目录检查，父目录不在信任范围内则跳过 |
| `hints/load_hints.rs::SubdirectoryHintTracker::load_new_hints` | tracker 创建时带 `trusted`；未信任时直接返回空 |
| `skills/mod.rs::all_skill_dirs_with_config` | 未信任时跳过 `working_dir` 下的 `.agents/skills`、`.goose/skills`、`.claude/skills` 与 project-scope 插件目录；保留 global 目录 |
| `plugins/discovery.rs::discover_enabled_plugins_with_config` | 未信任时不扫描 `<root>/.agents/plugins`；`load_all_settings` 只读 user scope |
| `plugins/mcp_servers.rs::enabled_plugin_mcp_servers` | 未信任时只返回 user-scope 插件的 MCP（显式早退，双保险） |
| `hooks/mod.rs::HookManager::load_with_home` | `project_root` 未信任时传 `None` 给 `load_claude_hooks` / `discover_enabled_plugins`；全局 hooks 保留 |
| `hooks/mod.rs::HookManager::for_project` | 新增 `trusted` 参数；未信任时跳过 `load_project_claude_hooks` 与 `project_plugin_rules`；全局 hooks 仍按项目重绑 |
| `slash_commands/skill_slash_command.rs` | 经 `list_installed_skills(working_dir)` 自动受技能门控制 |
| `agents/state_machine/ops_skills.rs` | 经 `skills_for_session(working_dir)` 自动受技能门控制 |
| `agents/prompt_manager.rs` | 经 `load_hint_files` 自动受提示门控制 |
| `acp/server.rs::initial_session_extensions` | 传入 `session.workspace_trusted` 给 `enabled_plugin_mcp_servers` |
| `agents/platform_extensions/summon.rs::discover_filesystem_sources` | 未信任时跳过 `.goose/recipes`、`.agents/recipes`、`.goose/agents`、`.claude/agents`、`.agents/agents`；全局来源保留。summon 在 Zoder 默认关闭，仍设门 |
| `sources.rs::list_agent_dirs` | 未信任时不列出项目 agent 目录（只影响项目来源，全局来源保留） |
| `checks/mod.rs` 的发现函数 | 未信任时跳过 `.agents/checks/*.md` 与 `**/.agents/REVIEW.md` |

拿不到 `Session` 的深层函数，在会话创建/加载时把快照存进 tracker/manager 字段，或作为参数显式传入；不允许在这些函数里重新读注册表。

不改：用户级 `~/.claude/settings.json`、`~/.agents/skills`、用户安装的插件、用户配置的 MCP、`permission.yaml`、`command_rules.yaml`（均在用户配置目录）。

### 7.3 Zoder 后端

新增 `apps/desktop/src-tauri/src/workspace_trust.rs`：

- `TrustValue { Trusted, Untrusted }`
- `trust_path(goose_home: &Path) -> PathBuf`
- `status(goose_home, workspace) -> Result<Option<TrustValue>, String>`
- `set(goose_home, workspace, trusted) -> Result<(), String>`
- `list(goose_home) -> Result<Vec<TrustEntry>, String>`
- 单元测试：规范化、大小写、UNC、尾部斜杠、损坏文件、原子写、并发读写。

Tauri 命令：

- `workspace_trust_status(workspace: String) -> Result<Option<String>, String>`
- `set_workspace_trust(workspace: String, trusted: bool) -> Result<(), String>`
- `list_workspace_trust() -> Result<Vec<TrustEntry>, String>`

启动：

- `goose::spawn_goose` 增加环境变量 `ZODER_WORKSPACE_TRUST_FILE=<data_root>/workspace-trust.json`。
- 不因信任变化重启 sidecar；goose 在会话创建时读取注册表一次，之后用会话快照。

goose 会话快照：

- `Session` 新增 `#[serde(default = "default_trusted")] pub workspace_trusted: bool`。
- `sessions` 表新增 `workspace_trusted BOOLEAN` 列；迁移时旧行默认 `1`（保留原行为），新会话由 `create_session` 写入 `workspace_trust::is_trusted(&working_dir)`。
- `session/load` 不重读注册表；`fork` 作为新会话读当前注册表。
- 老会话默认 `true`：升级后行为不变；需要收紧时新建会话。

### 7.4 前端流程

新增 `ui/src/workspaceTrust.ts` 包装三个命令；非 Tauri（纯浏览器）环境下返回 `null`/不可用，由桌面端管理。

`setWorkspace(path)`：

1. 查询 `workspace_trust_status(path)`。
2. `"trusted"` / `"untrusted"`：直接切换，记录状态。
3. `null`：显示 `WorkspaceTrustDialog` 并等待：
   - **信任并打开** → `set_workspace_trust(path, true)` → 切换。
   - **不加载并打开** → `set_workspace_trust(path, false)` → 切换。
   - **取消** → 不切换，保持当前工作区。
4. 切换后设置 `workspaceTrust` 状态。

启动恢复的已保存工作区不弹模态（避免阻塞连接）；如果状态不是受信任，显示 `WorkspaceTrustBanner`：

> 此工作区未被信任：`AGENTS.md`、项目技能、hooks、插件与 MCP 不会加载。

按钮：

- **信任此工作区** → 写入 trusted；提示“已信任；新建会话后生效”。
- **查看说明** → 打开同一个对话框的说明态。
- 不提供“永久隐藏”；可以折叠成一行。

说明态明确写出：

- 会加载：`AGENTS.md` / `CLAUDE.md` / `.goosehints`、项目技能、`.claude/settings.json` 的 hooks、`.agents/plugins` 的 hooks/MCP/skills。
- 不会做：不是沙箱；命令仍以你的权限运行；工具权限与审批仍然生效。
- 信任只影响新会话；已经打开的会话保留创建时的快照。`session/load` 也使用快照。

设置：新增“工作区”分区（`WorkspaceTrustSettings`），列出注册表中的路径与状态，提供“信任 / 不信任”。修改后提示“新会话生效”。

### 7.5 默认与迁移

- 未设置 = 未信任。
- 升级后已有工作区没有条目：显示横幅，不静默信任。用户点一次即可。
- 不自动把已有项目写成 trusted；避免把升级前已打开的恶意仓库自动放行。
- 已创建的会话保留创建时的快照（老会话默认 `true`）；新会话读取当前注册表。
- `session/load` 使用快照；如果要让现有会话采用新信任，新建会话或 fork。
- fork 复制的是历史，不会移除父会话已加载的项目内容；信任撤销只影响 fork 之后的新加载。

### 7.6 错误与日志

- 信任文件损坏：`log_warn!("workspace-trust", ...)`；按全部未信任处理；UI 横幅说明并提供“修复”。
- `set` 遇到损坏文件或未知 `version`：先把原文件备份为 `workspace-trust.json.corrupt-<timestamp>`，再写入新表，保证“信任”按钮可用；`status` / `list` 返回未信任并带错误说明，UI 提供“修复”提示。
- 写入失败：对话框保留并显示错误，允许重试。
- 路径不存在：沿用 `validate_workspace` 的错误。
- 浏览器模式：不能改信任；显示只读状态；由桌面端管理。
- 所有错误不得把信任文件路径之外的内容写日志。

## 8. 测试

### goose 补丁

- `workspace_trust`：env 未设置 = trusted；env 设置但文件缺失/损坏/无条目 = untrusted；trusted/untrusted 条目；Windows 大小写；尾部分隔符；缓存随 mtime 失效。
- `load_hint_files`：trusted 加载项目 `AGENTS.md`；untrusted 跳过项目但保留全局 hints。
- `SubdirectoryHintTracker`：untrusted 返回空。
- `all_skill_dirs_with_config`：untrusted 排除项目技能与 project-scope 插件技能，保留 global。
- `discover_enabled_plugins` / `enabled_plugin_mcp_servers`：untrusted 不扫描 `.agents/plugins`，不应用项目插件设置；user 插件仍在。
- `HookManager::for_project`：untrusted 不加载项目 `.claude` hooks 与项目插件 hooks；全局 hooks 仍在。
- `slash_commands`：untrusted 不出现项目技能命令。
- 会话快照：`create_session` 写入当前注册表；`session/load` 不重读；老会话默认 true；fork 读当前注册表。
- 额外通道：untrusted 时 `.agents/recipes` / `.agents/agents` / `.agents/checks` / `REVIEW.md` 不出现；trusted 时出现。

### Zoder 后端

- 注册表读写、原子写、损坏恢复、路径规范化、列表排序。
- `spawn_goose` 设置环境变量（抽成可测的 `trust_env()`）。
- 命令参数校验（空路径、非目录）。

### 前端

- `setWorkspace`：null 弹窗；trusted/untrusted 不弹；取消不切换。
- 横幅显示与“信任”按钮。
- 设置列表读取、切换、错误提示。
- i18n 英文条目。
- 非 Tauri 环境不崩溃。

### 端到端

- 临时工作区放 `AGENTS.md` + `.claude/settings.json` hook + `.agents/plugins/...`：
  - 未信任：新会话首条消息不含 `AGENTS.md` 内容；hook 不执行；插件 MCP 不启动；项目技能不列出。
  - 信任：上述内容出现/执行。
  - 全局 `~/.agents/AGENTS.md` 在两种情况下都加载。

## 9. 验收

- [ ] 首次打开新工作区弹窗；三种选择行为正确。
- [ ] 未信任时 `AGENTS.md` / `CLAUDE.md` / `.goosehints` 不进入模型上下文。
- [ ] 未信任时项目技能、项目 hooks、项目插件 MCP 均不加载/不执行。
- [ ] 受信任时行为与今天一致。
- [ ] 全局指令、全局技能、用户 hooks/插件/MCP 不受影响。
- [ ] 同一 sidecar 内两个工作区可一个 trusted、一个 untrusted。
- [ ] 信任文件损坏时按未信任处理，UI 可解释、可修复。
- [ ] 项目内任何文件都不能改变信任状态。
- [ ] 修改信任后新会话生效；旧会话（含 `session/load`）保留创建时快照，不被回溯修改（有提示）。
- [ ] 项目 recipes/agents/checks/REVIEW.md 在未信任时不可达。
- [ ] `scripts/check-patch-compat.ps1` 与补丁测试通过。

## 10. 风险与回滚

| 风险 | 处理 |
|---|---|
| Windows 路径规范化边界（UNC、junction、大小写） | 统一 `canonicalize + strip verbatim + lowercase`，单测覆盖 |
| 升级后用户觉得“AGENTS.md 不生效” | 横幅明确说明 + 一键信任；发布说明提示 |
| goose 上游变化导致补丁冲突 | 新增 `0051`，用 `check-patch-compat.ps1` 校验 |
| 项目 hooks 被挡导致用户工作流变化 | 信任后恢复；设置页可查看状态 |
| 信任文件并发写 | 进程内 Mutex + 原子写 |
| `sessions` 表迁移失败/旧行默认值 | 迁移前备份；旧行默认 `1`；新增列可空并有应用层 fallback |
| 浏览器模式无法改信任 | 桌面端管理；浏览器只读展示 |

回滚：删除 `0051` 补丁并不再设置环境变量；goose 回到默认信任；Zoder 的注册表与 UI 可保留但不再生效。

## 11. 留给实施者

- 选择 lucide 图标与具体设置分区文案。
- 决定横幅是否允许折叠，以及折叠状态是否持久化。
- 决定 `TrustEntry` 的排序（最近使用优先或路径字典序）。
- 评估是否需要把信任状态同步到配对/浏览器端只读展示。
- 如果 goose 上游后续提供 per-session 配置，评估替换本补丁的可行性。

## 12. 证据索引

- 强制上下文文件：`apps/desktop/src-tauri/src/goose.rs:366-367,416-418`
- 项目 hints 加载：`.build/goose/crates/goose/src/hints/load_hints.rs:232-292`
- 子目录 hints：同文件 `72-102`
- 项目技能目录：`.build/goose/crates/goose/src/skills/mod.rs:340-390`
- 技能发现：同文件 `472-486`
- 项目插件发现：`.build/goose/crates/goose/src/plugins/discovery.rs:52-110,203-240`
- 插件 MCP：`.build/goose/crates/goose/src/plugins/mcp_servers.rs:32-46`
- 项目 hooks：`.build/goose/crates/goose/src/hooks/mod.rs:867-960,2699-2706`
- 项目扩展装配：`.build/goose/crates/goose/src/acp/server.rs:634-670`
- 斜杠命令：`.build/goose/crates/goose/src/slash_commands/skill_slash_command.rs:10-20`
- 每回合重读 hints：`.build/goose/crates/goose/src/agents/prompt_manager.rs:207-231`
- 每回合重读技能：`.build/goose/crates/goose/src/agents/state_machine/ops_skills.rs:18-22`
- Session 结构：`.build/goose/crates/goose/src/session/session_manager.rs:82-125`
- 会话表迁移：同文件 `1208,1444-1815`
- 项目 agents/recipes：`.build/goose/crates/goose/src/agents/platform_extensions/summon.rs:255-295`
- 项目 checks：`.build/goose/crates/goose/src/checks/mod.rs:1-2,283-360`
- 项目 agent 来源：`.build/goose/crates/goose/src/sources.rs:509-560`
- Zoder 工作区命令：`apps/desktop/src-tauri/src/workspace.rs:644-663`
- Zoder 原子写：`apps/desktop/src-tauri/src/fsutil.rs`
- Zoder sidecar 启动：`apps/desktop/src-tauri/src/goose.rs:311-364`
- Zoder 工作区切换：`ui/src/state/store.ts:1862-1900`
- Zoder 启动恢复：`ui/src/state/store.ts:719-727`
- 设置分区：`ui/src/components/SettingsDialog.tsx:45-63`
- 对话框样式：`ui/src/components/NewProjectDialog.tsx:92-107`
- i18n：`ui/src/i18n.ts:7+`
