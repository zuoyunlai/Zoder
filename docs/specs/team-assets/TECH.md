# 团队资产包 — Tech

- 关联 `PRODUCT.md`：`docs/specs/team-assets/PRODUCT.md`

## 现状代码

- 工作区共享技能根：`apps/desktop/src-tauri/src/library.rs`（`.zoder/library/skills`）与 `docs/specs/multi-backend/` 的技能投影规格。
- MCP 注册表与授予：`apps/desktop/src-tauri/src/mcp_registry.rs`（host 级注册表、`${secret:name}` 引用、grant 确认哈希）。
- 导入安全基线：`docs/specs/install-import-safety/`、`apps/desktop/src-tauri/src/skill_files.rs`、`mcp_import.rs`（冲突/哈希/备份/路径 containment）。
- 已实现（2026-12-24，R4-2）：`apps/desktop/src-tauri/src/team_assets.rs`（导出、计划、应用；支持 `.zoder/command_rules.yaml`、`.zoder/library/skills/**`、`.zoder/recipes/**`、`.zoder/context/**` 的普通 UTF-8 文件并经 `redaction::redact` 脱敏；本地 host MCP 条目只导出命令/参数/URL/环境变量名/header 名称；版本/大小/文件数/校验和/路径穿越/符号链接校验；冲突默认跳过、逐项确认后先备份到 `.zoder/.team-assets-backup/<时间戳>/` 再替换；MCP 只追加缺失 serverId，不写凭据、不建 grant）；三条新命令已同步 `build.rs`/capabilities/权限文件（210/210/210/210）。UI：`ui/src/teamAssets.ts`、`ui/src/components/settings/TeamAssetsSettings.tsx` 与设置 → 团队资产分页（导出走 `save_file_as`，导入先预览计划、冲突逐项勾选覆盖后确认）。
- 未实现/未验证：真实 fake-agent/真实工作区端到端与 Windows junction 逃逸专项测试（当前单测覆盖路径穿越/绝对路径/不支持路径/版本/校验和/超大文件，未在单测构造 junction）；导入时的技能/配方授权仍由用户在既有页面显式操作（按规格不自动授权）。

## 方案要点

- **包格式**：单一 JSON：`{version: 1, exportedAt, appVersion, assets: [{path, content, sha256}], mcp: [{hostId, serverId, transport, command, args, url, headerNames, secretRefs}]}`；不包含 `env`/header 值或 OAuth 令牌；`secretRefs` 仅名称。
- **Rust 命令**：新增 `team_assets_export(workspace) -> String` 与 `team_assets_import_plan/apply(workspace, bundle, ...)`；导出读取受支持路径并校验大小/UTF-8/信任门禁；导入先 `plan` 逐项判定 `added/replaced/conflict/skipped`，`apply` 写前复核、备份替换、原子写，路径经 `resolve_within` 式 containment 与符号链接检查。实现时将两个命令加入 `build.rs`/capabilities/permissions 并补文档（四条同步链）。
- **MCP 部分**：从 `mcp_registry` 读取本机 host 注册表条目，去掉值只保留名称与 `${secret:name}` 引用；导入时仅合并注册表条目（不自动创建 grant，不写凭据）；重复 serverId 冲突跳过并报告。
- **信任与冲突**：复用 `workspace_trust::require_trusted` 与 `library`/`skill_files` 的备份与未改动副本判定；用户自有或哈希不匹配文件默认冲突。
- **UI**：设置 → 团队资产（或库页面入口）提供导出（生成 JSON 后经既有 `save_file_as` 保存）与导入（选择文件/粘贴 JSON → 计划预览 → 确认），状态与错误完整反馈。
- **未选方案**：zip/tar 归档（引入依赖且压缩包更容易路径穿越，首期 JSON 足够）；云端同步/账号体系（超出范围）；自动向所有后端授予导入的 MCP（违反 FR-002 与授权模型）。

## 宪法检查

- [x] I. 规格先行：导出、导入计划、秘密与非秘密边界、拒绝条件已写入 `PRODUCT.md`。
- [x] II. 验证门禁：Rust 单测、UI 组件测试与 presubmit 覆盖（实现时补全）。
- [x] III. 安全边界：不导出/读取/写入秘密，信任门禁与路径 containment，冲突不覆盖用户文件。
- [x] IV. 补丁与依赖：不新增依赖与 goose 补丁；不新增后台服务。
- [x] V. 许可证与来源：无外部源码复制。
- [x] VI. 界面与文案：文案走 `t()` 中英文成对，键盘与焦点可达。
- [x] VII. 简单优先与可回滚：单 JSON 与既有备份/原子写复用；关闭/删除资产包文件即回退。

**结论**：无违反。

## 复杂度跟踪

无。首期使用单 JSON 与既有存储/备份/containment 工具，不引入压缩依赖或后台服务；新增的导入导出命令沿用现有库与 MCP 注册表的数据模型。

## 风险

- `.zoder/` 内可能存在用户自有文件或未核实目录：实现前用事实基线限定受支持路径集合，未核实不导出。
- 包体积与恶意超大 JSON：导出/导入都需在读取时用 `read_capped` 与上限（2 MiB/文件、16 MiB/包、500 文件）。
- 符号链接/junction 逃逸：复用 `resolve_within` 与写前复核，测试覆盖 Windows junction。

## 测试

- Rust：导出筛选与秘密扫描、信任门禁、计划分类、冲突/备份/原子写、路径穿越/junction/超限/损坏 JSON（FR-001 至 FR-004、NFR-003）。
- UI：导出/导入对话框、计划展示、错误与待配置凭据状态、键盘与 i18n（FR-002、NFR-002）。
- 端到端：导出→导入往返往返一致且无秘密（SC-001）。

## 回滚

- 隐藏 UI 入口并移除新命令即可回到旧行为；不修改 MCP 注册表或技能投影既有格式。
- 导入产生备份目录，可手动恢复；删除团队资产包不删除项目文件。
