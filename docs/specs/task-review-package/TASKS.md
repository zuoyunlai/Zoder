# 任务简报与审查包 — Tasks

- 关联规格：`docs/specs/task-review-package/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-08-task-brief-review-package.md`

## Phase 1: 已实现

- [x] T001 [FR-001, FR-007] 在 `ui/src/components/TaskLedger.tsx` 提供“查看简报”，经现有工作区文件读取校验后显示文本并可收起，读取失败显示错误。
- [x] T002 [P] [FR-002] 在 `apps/desktop/src-tauri/src/review_package.rs` 为含 base/head 的任务生成含提交、变更统计与差异的 Markdown，写入 `.zoder/sdd/reviews/`。
- [x] T003 [FR-003] 生成完成后返回相对路径，diff 超过上限时截断并显示已截断提示。
- [x] T004 [P] [FR-004] 在 `review_package.rs` 将任务 id 中非 `[A-Za-z0-9._-]` 字符替换为 `-`，空 id 变为 `task`，不得逃逸审查目录。
- [x] T005 [FR-005] 在 `review_package.rs` 校验 base/head 为 4 到 40 位十六进制，以 `-` 开头或含 `..` 的引用在运行 git 前拒绝。
- [x] T006 [FR-006] 工作区不存在或不是 git 仓库时返回清晰错误，不 panic。
- [x] T007 [FR-008] 在 `ui/src/useLedger.ts` 与 `ui/src/components/SubagentPanel.tsx` 显示账本任务摘要，包括标题、状态与审查结论。
- [x] T008 [NFR-001] 在 `review_package.rs` 将 diff 上限设为 256 KiB，按字符边界截断并追加标记。
- [x] T009 [P] [NFR-002] 应用只读 `ledger.json`，不在生成审查包前后改写账本；`ui/src/ledger.ts` 保留可选的简报路径与 base/head。
- [x] T010 [FR-002] 在 `apps/desktop/src-tauri/src/main.rs` 注册审查包命令，并由 Zoder 托管技能 `apps/desktop/src-tauri/skills/sdd.md`、`apps/desktop/src-tauri/skills/plan.md` 记录简报与审查包约定（2026-12-25 前由 goose 内容补丁 0058/0059 承载）。
