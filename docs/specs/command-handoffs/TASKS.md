# 命令 handoff — Tasks

- 关联规格：`docs/specs/command-handoffs/PRODUCT.md`、`TECH.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/components/CommandPalette.tsx` 的 `Command` 接口新增可选 `handoffs`，每项含 `label` 与 `commandId` 或 `prompt`。
- [x] T002 [P] [FR-002] 在 `ui/src/App.tsx` 于命令执行后按 `command.handoffs` 设置操作条，未声明时清除现有操作条。
- [x] T003 [FR-003] 在 `ui/src/App.tsx` 的 `runHandoff` 按 id 在当前 `paletteCommands` 中查找并执行目标命令，目标命令有 handoffs 时继续展示。
- [x] T004 [FR-004] 在 `ui/src/App.tsx` 通过 `setDrafts` 把 prompt handoff 写入当前会话草稿，`send: true` 时直接发送。
- [x] T005 [P] [FR-005] 在 `ui/src/components/HandoffBar.tsx` 提供关闭按钮，并在 `App.tsx` 用 `useEffect([currentId])` 切换会话时清除，只读或无会话时禁止写入。
- [x] T006 [NFR-001] 保持 `handoff` 状态只在 `ui/src/App.tsx` 内存中，不持久化、不新增运行时依赖。
