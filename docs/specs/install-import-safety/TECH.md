# 技能与配方导入安全 — Tech

- 关联 `PRODUCT.md`：`docs/specs/install-import-safety/PRODUCT.md`

## 现状代码

- `ui/src/skillsLock.ts`：`skillHash`、`buildSkillsLock`、`compareSkillsLock`、`loadSkillsLock`、`saveSkillsLock`，以及新增的 `recordSkillLock(s)` 与 `removeSkillLock`。
- `ui/src/components/settings/SkillSettings.tsx`：技能列表、编辑、复制、导入、删除与锁状态展示。
- `ui/src/state/store.ts`：`createSkill` / `updateSkill` / `deleteSkill` / `importSkill`；`importSkill` 返回 `SkillEntry[]`。
- `ui/src/acp/connection.ts:634`：`importSkill` 调用 `_goose/unstable/sources/import`，返回 `response.sources`。
- `ui/src/components/settings/RecipeSettings.tsx:626`：`runImport` 解析链接或文本后直接 `saveRecipe`。
- `ui/src/recipeSources.ts`：配方来源、原始哈希与最近保存哈希。
- `ui/src/components/settings/ExtensionSettings.tsx`、`AppSettings.tsx`：自定义扩展与应用导入确认。
- `patches/goose/0070-project-source-containment.patch`：项目技能路径 canonicalize 与外部逃逸拒绝。
- 锁文件格式：`.agents/skills/skills-lock.json`，`{ version: 1, skills: { [name]: { hash, version?, source? } } }`。

## 方案要点

- 编辑保存前用 `lockStatus` 查找同名项目技能；状态为 `changed` 时 `window.confirm`，取消即中止（FR-001）。
- 编辑页在 `changed` 时显示提示条与「另存为副本」；副本复用 `SessionRenameDialog`，用当前草稿内容打开，原技能不变（FR-002）。
- 删除已变化项目技能使用更强确认；删除成功后调用 `removeSkillLock`（FR-003）。
- 技能写入成功后重新 `listSkills`，用返回的项目技能调用 `recordSkillLock`；新建来源为 `create`，复制为 `duplicate`，编辑保留锁中已有的来源与版本（FR-004）。
- 「更新技能锁」重建清单时用现有锁补齐缺失的 `source` / `version`，避免手动更新丢失导入来源。
- 改名时比较 `draft.entry.name` 与新名称，调用 `removeSkillLock` 清理旧条目（FR-005）。
- 导入后逐个校验：全局导入要求 `entry.global`，项目导入要求路径在 `workspace` 内；路径比较统一斜杠并忽略大小写（FR-006、NFR-003）。
- 导入成功后调用 `recordSkillLocks(workspace, imported, collectionUrl || "import")`（FR-007）。
- 配方导入在 `saveRecipe` 前检查非内置 `extensions`（排除 `builtin` / `platform`）；stdio 扩展列出 `cmd`，其他扩展列出名称，确认取消即中止（FR-008）。
- 配方编辑在 `Draft` 中保存打开时的 `last_modified`；保存前重新 `listRecipes` 并比较，变化时确认，读取失败则阻止保存（FR-009）。
- 编辑页提供「另存为副本」：清空 `id`、清空 `lastModified` 并给标题加“副本”，保存时创建新配方（FR-009）。
- 删除配方前重新读取 `last_modified`；变化时使用更强确认，读取失败则阻止删除（FR-010）。
- 技能合集下载成功后写入 `zoder.skillCollection.<url>` 缓存；失败时读取同一 URL 的缓存并询问是否使用（FR-011）。内置示例来自 `ui/src/builtinSkillCollection.ts`，不依赖网络。后端 `skill_collection.rs` 已提供 20 秒超时、1 MB 上限与内网/回环地址拦截。
- 配方来源存应用数据目录的 `recipe-sources.json`（Tauri `read_recipe_sources` / `write_recipe_sources`）：导入记录 `originalHash` / `savedHash` / `source` / `sourceKind`，编辑保存更新 `savedHash`，保留 `originalHash`（FR-012）。
- 删除导入配方前比较当前哈希与 `savedHash`；不一致时拒绝删除（FR-013）。
- 链接来源配方在编辑页提供「检查链接更新」：重新解码链接、比较哈希、确认后覆盖同一 id 并更新 `savedHash`（FR-017）。
- `ui/src/installSources.ts` 记录扩展与应用来源与配置哈希，写应用数据 `install-sources.json`（`read_app_store` / `write_app_store`）；列表显示来源标记，移除时清理（FR-018、FR-019）。
- 添加自定义扩展前确认 stdio 命令或远程地址；导入应用 HTML 前确认沙箱脚本与网络访问（FR-014、FR-015）。
- goose 补丁 `0070-project-source-containment.patch` 在创建项目技能前后 canonicalize 目标路径，拒绝符号链接/junction 逃逸（FR-016）。
- 锁操作放在独立 `try/catch` 中；失败只设置错误信息，不影响已完成的技能操作（NFR-001）。
- 不新增 npm 依赖或 sidecar 命令；新增四个本地 Tauri 命令读写应用数据中的配方来源与安装来源（NFR-004）。

## 宪法检查

- [x] I. 规格先行：用户可见的冲突确认、导入校验与锁更新已写入 PRODUCT。
- [x] II. 验证门禁：`SkillSettings.test.tsx` 与 `skillsLock.test.ts` 覆盖冲突、删除、导入、锁失败路径；UI 测试与构建通过。
- [x] III. 安全边界：导入路径必须位于工作区；不读取密钥、不执行导入内容。
- [x] IV. 补丁与依赖：无新增 sidecar 命令、无 goose 补丁；新增两个本地 Tauri 命令（`skill_supporting_digests`、`lsp_invalidate_cache`）与 `sha2` 直接依赖（锁文件中已有）。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：新增文案走 `t()`，中英文同时补齐。
- [x] VII. 简单优先与可回滚：复用现有锁格式与对话框，无新抽象；移除相关调用即可回滚。

**结论**：无违反。

## 风险

- 锁哈希覆盖名称、描述、正文、附属文件路径与内容 SHA-256；文件权限或时间戳变化不会触发冲突。附属文件超过 500 个或 64 MB 时命令返回错误，前端回退为只哈希路径列表。
- `window.confirm` 是现有设置页的统一确认方式；它不提供差异预览。
- 配方确认只负责知情，不检查扩展命令是否可信；扩展仍由后端在运行配方时启动。
- 配方没有重装或更新流程，因此不建立可重装清单；来源与哈希记录在本地，仅用于删除保护。
- 配方来源存应用数据 JSON，不在 localStorage；文件损坏时按空记录处理。
- 导入路径依赖后端返回绝对路径；若后端改为相对路径，校验会拒绝导入并给出错误。
- 锁写入与技能写入不是原子操作；极端情况下技能已落盘但锁未更新，界面会提示失败，用户可点「更新技能锁」修复。
- 大小写不敏感比较仅适用于 Windows；当前产品只支持 Windows x64。

## 测试

- `ui/src/skillsLock.test.ts`：哈希稳定性、项目过滤、版本/来源、锁解析、状态比较、记录/单条记录/重建保留来源/移除（FR-004、FR-005、FR-007）。
- `ui/src/components/settings/SkillSettings.test.tsx`：列表与锁展示、更新锁、冲突取消、编辑后记录、删除后移除、导入记录、越界导入拒绝、复制、URL 下载缓存与失败回退、内置示例（FR-001 至 FR-007、FR-011、NFR-001）。
- `ui/src/components/settings/RecipeSettings.test.tsx`：含 stdio 扩展的配方导入确认与取消（FR-008）、外部修改后的覆盖确认（FR-009）、另存为副本（FR-009）、删除外部修改配方（FR-010）、导入来源与修改后删除拒绝（FR-012、FR-013）。
- `ui/src/recipeSources.test.ts`：配方哈希、来源记录、保存后哈希更新、移除与损坏存储（FR-012）。
- `apps/desktop/src-tauri/src/recipe_sources.rs`：应用数据目录读写、缺失回退、非对象/超限拒绝（FR-012）。
- `ui/src/components/settings/ExtensionSettings.test.tsx`、`AppSettings.test.tsx`：自定义扩展与应用导入确认（FR-014、FR-015）；`installSources.test.ts` 覆盖来源记录（FR-018、FR-019）。
- `patches/goose/0070-project-source-containment.patch` 测试：`project_skill_sources_reject_symlinked_base`（FR-016，AC-020）。
- `ui/src/i18n.test.ts`：新增文案均有英文翻译（NFR-003 的界面部分）。
- 手工验证：在临时工作区创建技能、更新锁、手动改文件后编辑/删除/导入，确认提示与锁状态。

## 回滚

- 移除 `SkillSettings.tsx` 中对 `recordSkillLock(s)` / `removeSkillLock` 的调用与冲突提示，即可回到“只展示锁状态、不自动写入”的行为。
- 已生成的 `skills-lock.json` 保持兼容，可继续由「更新技能锁」重建；无需数据迁移。

## 复杂度跟踪

无。
