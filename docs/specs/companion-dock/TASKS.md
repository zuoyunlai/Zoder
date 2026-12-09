# 伴随预览 Dock — Tasks

- 关联规格：`docs/specs/companion-dock/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-09-companion-preview-dock.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/components/RightDock.tsx` 的 dock 模式联合类型新增“可视化”模式，并全尺寸渲染现有 `CompanionPanel`。
- [x] T002 [P] [FR-002] 在 `ui/src/components/CompanionPanel.tsx` 未加载到屏幕时返回空状态，说明 `.zoder/companion/screen.html` 的触发方式。
- [x] T003 [FR-003] 在 `ui/src/components/CompanionPanel.tsx` 保持屏幕选项点击追加交互事件，并提供“发送给智能体”入口。
- [x] T004 [FR-004] 在 `ui/src/App.tsx` 让首页“从这里开始”的“可视化”入口调用模式切换而非关闭 dock。
- [x] T005 [P] [FR-005] 在 `ui/src/components/RightDock.tsx` 复用现有模式持久化键保存“可视化”模式，切换模式不异常卸载面板，屏幕按对话修订号重新加载。
- [x] T006 [FR-006] 出现屏幕时不自动切换 dock 模式，模式只由用户操作改变。
- [x] T007 [NFR-001] 复用 `ui/src/components/CompanionPanel.tsx` 与既有事件写入路径，无 Rust 变更。
- [x] T008 [P] [NFR-002] 在 `ui/src/i18n.ts` 为新增“可视化”与空状态文案同时提供中英文。
