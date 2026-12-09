# 集成终端多标签 — Tasks

- 关联规格：`docs/specs/integrated-terminal-tabs/PRODUCT.md`、`TECH.md`

## Phase 1: 后台多实例

- [ ] T001 [FR-001] [FR-009] 把 `apps/desktop/src-tauri/src/terminal.rs` 的 `TerminalState` 从单槽位改为 `Mutex<HashMap<String, Arc<Terminal>>>`，`terminal_start` 插入新实例，`terminal_status`/`terminal_snapshot`/`terminal_input`/`terminal_resize` 按 id 查找，缺失返回明确错误。
- [ ] T002 [FR-003] [FR-008] 在 `apps/desktop/src-tauri/src/terminal.rs` 新增 `terminal_stop_all` 并让 `terminal_stop` 只结束并移除指定 id；在 `apps/desktop/src-tauri/src/main.rs` 注册新命令。
- [ ] T003 [FR-004] 在 `apps/desktop/src-tauri/src/terminal.rs` 让 `terminal_restart` 保留标签 id 与创建时工作区，替换进程但不更换标识。

## Phase 2: 前端标签栏

- [ ] T004 [P] [FR-001] [FR-005] 在 `ui/src/components/TerminalPanel.tsx` 增加 `tabs` 与 `activeId` 状态、标签栏（`tablist`/`tab`）、新建/关闭按钮与单调编号标题。
- [ ] T005 [FR-002] 在 `ui/src/components/TerminalPanel.tsx` 实现切换标签：清空 xterm、调用 `terminal_snapshot(id)` 回放、按 id 过滤 `terminal://output` 与 `terminal://exit`。
- [ ] T006 [FR-003] [FR-006] 在 `ui/src/components/TerminalPanel.tsx` 实现关闭当前标签后激活相邻标签、最后一个标签的空状态，以及每个标签独立的退出码状态。
- [ ] T007 [FR-004] 在 `ui/src/components/TerminalPanel.tsx` 为每个标签保存创建时工作区，“重启”使用该记录，新标签使用当前工作区。
- [ ] T008 [FR-007] 在 `ui/src/components/TerminalPanel.tsx` 把标签上限设为 8，达到上限时禁用新建并显示说明。
- [ ] T009 [FR-008] 在 `ui/src/App.tsx` 把关闭功能开关时的清理改为 `terminal_stop_all`，并确认应用退出路径覆盖所有标签。
- [ ] T010 [FR-011] [FR-012] 在 `ui/src/components/TerminalPanel.tsx` 与 `ui/src/App.tsx` 增加标签栏方向键导航、`Ctrl+Shift+T` 新建标签，保留 `Ctrl+J` 聚焦。
- [ ] T011 [P] [NFR-004] 在 `ui/src/i18n.ts` 为中英文补充标签栏、上限、空状态与快捷键提示文案。

## Phase 3: 验证与文档

- [ ] T012 [FR-001] [FR-009] 在 `apps/desktop/src-tauri/src/terminal.rs` 补多实例单测：两个终端输出隔离、停止其一不影响另一个、`terminal_stop_all` 全部退出、id 唯一与缺失 id 报错。
- [ ] T013 [FR-002] [FR-003] [FR-005] [FR-006] 在 `ui/src/components/TerminalPanel.test.tsx` 补标签新建/切换/关闭/空状态/编号/退出码/上限/键盘测试。
- [ ] T014 [NFR-006] 运行 `npm --prefix ui run build`，确认入口 chunk 不含 xterm 且增量在阈值内。
- [ ] T015 [NFR-001] [NFR-002] 用真实窗口做 4 标签冒烟，记录切换与输入延迟、内存增量、退出后子进程数到 `TECH.md`。
