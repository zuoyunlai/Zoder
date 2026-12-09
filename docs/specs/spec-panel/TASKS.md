# 规格面板 — Tasks

- 关联规格：`docs/specs/spec-panel/PRODUCT.md`、`TECH.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/specs.ts` 的 `specIdFromPath` 识别 `docs/specs/<id>/{PRODUCT,TECH,TASKS}.md`，`ui/src/components/RightPanel.tsx` 据此显示“规格 / 文件”切换。
- [x] T002 [P] [FR-002] 默认显示规格视图；切到文件视图时保留现有 `ui/src/components/FilePreview.tsx`、Markdown 大纲与文件大纲。
- [x] T003 [FR-003] 在 `ui/src/components/SpecPanel.tsx` 的 PRODUCT 页展示状态、目标、非目标、功能需求（含 AC 覆盖）、验收标准、成功标准、不变量、假设与待澄清数量。
- [x] T004 [FR-004] 在 `SpecPanel.tsx` 的 TECH 页展示宪法检查通过数、未通过项与复杂度跟踪。
- [x] T005 [P] [FR-005] 在 `SpecPanel.tsx` 的 TASKS 页展示完成进度、阶段分组与每条任务的需求引用，TASKS 缺失时显示空状态。
- [x] T006 [FR-006] 点击规格条目时调用 `RightPanel.tsx` 的 `openFile(path, line)` 打开对应文件并定位到行。
- [x] T007 [NFR-001] 通过现有 `invoke("read_workspace_file", { workspace, relative })` 读取兄弟文件，不新增后端命令或依赖。
- [x] T008 [P] [NFR-002] 文件缺失、读取失败或 TASKS 未创建时降级为空状态，不崩溃。
- [x] T009 [NFR-003] 面板状态不持久化，切换文件时回到规格视图并按文件类型选择默认页；新增文案在 `ui/src/i18n.ts` 中英文成对。
