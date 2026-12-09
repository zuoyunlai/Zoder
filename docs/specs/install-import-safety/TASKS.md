# 技能与配方导入安全 — Tasks

- 关联规格：`docs/specs/install-import-safety/PRODUCT.md`、`TECH.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/components/settings/SkillSettings.tsx` 编辑前用 `lockStatus` 比较哈希，状态为 `changed` 时 `window.confirm` 说明将覆盖外部改动。
- [x] T002 [P] [FR-002] 在 `SkillSettings.tsx` 的冲突界面提供“另存为副本”，复用 `SessionRenameDialog`，不覆盖原技能。
- [x] T003 [FR-003] 在 `SkillSettings.tsx` 对已变化项目技能使用更强删除确认，删除成功后调用 `removeSkillLock`。
- [x] T004 [FR-004] 在 `ui/src/skillsLock.ts` 的 `recordSkillLock(s)` 记录新建 `create`、复制 `duplicate`，编辑只更新哈希并保留来源与版本。
- [x] T005 [P] [FR-005] 在 `SkillSettings.tsx` 改名时用旧名称调用 `removeSkillLock`，并以新名称记录。
- [x] T006 [FR-006, NFR-003] 在 `SkillSettings.tsx` 校验导入作用域与工作区 containment，路径比较统一斜杠并忽略大小写，越界报错且不写锁。
- [x] T007 [FR-007] 在 `SkillSettings.tsx` 导入成功后调用 `recordSkillLocks(workspace, imported, collectionUrl || "import")`。
- [x] T008 [FR-008] 在 `ui/src/components/settings/RecipeSettings.tsx` 的 `runImport` 于 `saveRecipe` 前确认非内置 stdio/远程扩展，列出 `cmd` 或扩展名，取消则不保存。
- [x] T009 [FR-009] 在 `RecipeSettings.tsx` 保存前重新读取 `last_modified` 并确认外部修改，读取失败阻止保存，并提供“另存为副本”。
- [x] T010 [FR-010] 在 `RecipeSettings.tsx` 删除前重新读取 `last_modified`，变化时警告，读取失败阻止删除。
- [x] T011 [P] [FR-011] 在 `SkillSettings.tsx` 缓存合集下载到 `zoder.skillCollection.<url>`，失败时询问使用缓存，并由 `ui/src/builtinSkillCollection.ts` 提供离线内置示例。
- [x] T012 [FR-012] 在 `ui/src/recipeSources.ts` 与 `apps/desktop/src-tauri/src/recipe_sources.rs` 记录原始哈希、最近保存哈希与来源到应用数据目录。
- [x] T013 [FR-013] 在 `RecipeSettings.tsx` 删除导入配方前比较当前哈希与 `savedHash`，不一致时拒绝删除。
- [x] T014 [FR-014] 在 `ui/src/components/settings/ExtensionSettings.tsx` 添加自定义扩展前确认 stdio 命令或远程地址。
- [x] T015 [P] [FR-015] 在 `ui/src/components/settings/AppSettings.tsx` 导入应用 HTML 前提示沙箱中运行脚本并可能访问网络。
- [x] T016 [FR-016] 在 `patches/goose/0070-project-source-containment.patch` 对项目技能目标路径 canonicalize，拒绝符号链接或 junction 逃逸。
- [x] T017 [FR-017] 在 `RecipeSettings.tsx` 为链接来源配方提供“检查链接更新”，内容变化时确认后覆盖同一配方并更新 `savedHash`。
- [x] T018 [FR-018, FR-019] 在 `ui/src/installSources.ts` 记录扩展与应用来源及配置哈希，列表显示来源标记，移除或删除时清理。
- [x] T019 [NFR-001] 在 `SkillSettings.tsx` 将锁写入放入独立 `try/catch`，失败只显示“技能锁更新失败”，不回滚已完成的技能操作。
- [x] T020 [P] [NFR-002] 保证全局技能不写入锁文件，也不触发冲突确认。
- [x] T021 [NFR-004] 只新增 `read_recipe_sources` / `write_recipe_sources` 与 `read_app_store` / `write_app_store` 四个本地 Tauri 命令，不新增 sidecar 命令或 npm 依赖。
- [x] T022 [NFR-001] 在 `apps/desktop/src-tauri/src/skill_files.rs` 用 `skill_supporting_digests` 计算附属文件内容 SHA-256（跳过 `SKILL.md`、嵌套技能与符号链接，限 500 文件 / 64 MB），并由 `ui/src/skillsLock.ts` 纳入 `skillHash`。
