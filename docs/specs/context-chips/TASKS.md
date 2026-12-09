# 上下文 chips — Tasks

- 关联规格：`docs/specs/context-chips/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-07-attention-queue.md`（同一轮实施）

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/App.tsx` 的 `searchMentions` 并行合并 `search_workspace_entries`、符号搜索与 `listAgentMentions` 四类来源。
- [x] T002 [P] [FR-002] 在 `ui/src/components/Composer.tsx` 渲染可点击打开、可删除并显示粗略 token 估算的附件 chip。
- [x] T003 [FR-003, NFR-001] 在 `ui/src/contextChips.ts` 实现 `directoryListing` 200 项上限与 `truncateMentionText` 512 KB 截断，并在 `Composer.tsx` 显示提示。
- [x] T004 [FR-004] 在 `ui/src/components/FilePreview.tsx` 捕获阅读视图/编辑器选区，经 `ui/src/components/RightPanel.tsx` 回调生成 `path:line` 或 `path:start-end` chip。
- [x] T005 [P] [FR-005] 在 `ui/src/attachments.ts` 的 `promptContent` 保留图片与文本附件既有选择、粘贴与拖入行为。
- [x] T006 [NFR-002] 文件引用统一使用工作区相对路径，拒绝工作区外文件，不生成附件。
- [x] T007 [FR-002] 在 `ui/src/App.tsx` 的 `attachMention` 与 `attachFileSelection` 按 chip 名称去重并保持附件顺序。

## Phase 2: 收敛

- [x] T008 [FR-002] 收敛：目录 chip 支持展开/收起预览文件数（`ui/src/components/Composer.tsx`、`ui/src/contextChips.ts`）。
- [x] T009 [FR-004] 收敛：补齐 Markdown 预览模式下的选区行号映射（`ui/src/components/MarkdownMessage.tsx`、`ui/src/components/FilePreview.tsx`）。
