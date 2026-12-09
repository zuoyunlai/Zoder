# 集成终端 — 任务

> 依据 `PRODUCT.md`；`[P]` 表示可并行。每条任务引用对应需求。

## Phase 1: 基础接线

- [x] T001 [FR-001] [NFR-006] 在 `ui/src/features.ts` 加入 `Terminal` 开关（默认 false，设置 → 功能）；`RightDock.tsx` 增加“终端”模式与图标；`App.tsx` 绑定 `Ctrl+J`。
- [x] T002 [FR-002] [FR-009] 新增 `apps/desktop/src-tauri/src/terminal.rs`：校验工作区、移除内部令牌、用 `windows-sys` 的 ConPTY API 启动 PowerShell，注册 `terminal_start` 与状态。
- [x] T003 [FR-003] 注册 `terminal_input`，读取线程按 16 KB / 16 ms 合并并通过 `terminal://output` 发送；前端 `TerminalPanel.tsx` 懒加载 xterm 并写入输出。
- [x] T004 [FR-004] 注册 `terminal_resize`，前端 `FitAddon` + `ResizeObserver` 同步列数与行数。
- [x] T005 [FR-005] [FR-007] 实现退出事件、退出码展示、重启、停止与清屏，并在 `TerminalPanel` 中接线。
- [x] T006 [FR-006] [FR-011] 实现 256 KB 环形缓冲与 `terminal_snapshot`；dock 模式持久化，重开回放，应用重启显示“未运行”。
- [x] T007 [FR-012] 工作区切换保持进程，头部显示启动目录，并提供“在当前工作区重启”。
- [x] T008 [FR-008] [NFR-007] 增加测试与检查：终端输出不进 transcript/上下文/本地事件/日志；应用退出时子进程结束。
- [x] T009 [FR-010] [NFR-008] 确认 xterm 仅通过动态 `import()` 加载，构建产物入口不含 xterm；浏览器模式显示不可用。
- [x] T010 [NFR-001] [NFR-002] 合并上报与背压处理，记录 10 MB 输出与输入回显的手工采样结果。
- [x] T011 [NFR-003] [NFR-004] [NFR-005] 运行 `python -I scripts/generate-notices.py` 更新第三方声明；新增文案中英成对；面板提供 `aria-label` 与键盘焦点。
- [x] T012 [NFR-006] [FR-011] Rust PTY 集成测试与前端组件测试：启动、输入、输出、退出、resize、清理、默认关闭态。
