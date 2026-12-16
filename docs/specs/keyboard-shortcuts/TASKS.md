# 键盘快捷键 — Tasks

- 关联规格：`docs/specs/keyboard-shortcuts/PRODUCT.md`、`TECH.md`
- 说明：先建立注册表与分发器，再逐条迁移旧监听，避免同一组合键双触发。

## Phase 1: 注册表与纯函数

- [x] T001 [FR-001] [FR-002] 新增 `ui/src/shortcuts/types.ts` 与 `ui/src/shortcuts/defaults.ts`，定义 `ShortcutBinding`、`ShortcutCommand`、作用域和首版默认绑定表。
- [x] T002 [FR-006] [NFR-005] 新增 `ui/src/shortcuts/normalize.ts`、`format.ts`，实现事件归一化、`formatBinding`、`ariaBinding` 与 `bindingKey`；补纯函数测试。
- [x] T003 [FR-004] 新增 `ui/src/shortcuts/conflicts.ts`，实现同作用域冲突检测、跨作用域提示与替换逻辑；补测试。
- [x] T004 [FR-005] [NFR-004] 新增 `ui/src/shortcuts/store.ts`，实现 `zoder.keybindings` 版本化覆盖、未知 id 过滤、单条/全部恢复；补测试。

## Phase 2: 分发器与命令接入

- [x] T005 [FR-003] [FR-009] [FR-010] [FR-011] [NFR-001] [NFR-002] 新增 `ui/src/shortcuts/ShortcutProvider.tsx` 与 `useShortcutScope`，实现单一窗口监听、含 `chat` 的作用域栈、输入框/终端/文件树目标判定、终端焦点停止匹配、`Escape` 优先级、`event.defaultPrevented` 跳过与未匹配不拦截。
- [x] T006 [FR-001] [FR-007] 新增 `ui/src/shortcuts/useAppCommands.ts`，让 `ui/src/App.tsx:2071` 的 `paletteCommands` 与分发器共用命令定义；在 `ui/src/components/CommandPalette.tsx` 增加 `shortcut` 字段、`<kbd>` 提示与快捷键搜索。
- [x] T007 [FR-002] [FR-013] 删除 `ui/src/App.tsx:1246` 的旧窗口监听，改为注册设置、新会话、命令面板、终端/文件 Dock、左侧栏、上下会话与停止生成命令；补“只触发一次”测试；在 `apps/desktop/src-tauri/tauri.conf.json` 设置 `browserAcceleratorKeys: false`，并逐项验证默认组合到达分发器。
- [x] T008 [FR-013] 将 `ui/src/components/ChatPane.tsx:186` 的 `Ctrl+F` 迁移为 `chat.find`，由 `ChatPane` 声明 `chat` 作用域。
- [x] T009 [FR-011] [FR-013] 将 `ui/src/components/TerminalPanel.tsx:311` 的 `Ctrl+Shift+T` 迁移为 terminal 作用域命令，新增关闭标签命令，并给终端容器加 `data-shortcut-scope="terminal"`。
- [x] T010 [FR-003] [FR-009] [FR-013] 将 `AttentionCenter.tsx`、`ContextInspector.tsx`、`FilePreview.tsx`、`WorkspaceChip.tsx`、`WorkspaceTree.tsx`、`SessionBranchChip.tsx` 的 `Escape`/局部监听改为 `useShortcutScope(..., { onEscape })`，保留必要的输入行为但不新增全局监听；全局分发器跳过 `defaultPrevented`。
- [x] T011 [FR-012] 在 `ShortcutProvider`/`useAppCommands` 中接入 `isEnabled`，覆盖只读、无会话、特性关闭等状态；命令面板同步过滤。

## Phase 3: 设置、可发现性与无障碍

- [x] T012 [FR-005] [FR-008] [NFR-003] 新增 `ui/src/components/settings/KeyboardSettings.tsx`，在 `ui/src/components/SettingsDialog.tsx` 的 `SECTIONS` 注册 `keyboard`，实现搜索、录制、冲突提示、单条/全部恢复。
- [x] T013 [FR-006] [FR-008] 在按钮、菜单项与设置行补充 `aria-keyshortcuts`、`title` 与未绑定提示；确保 Windows 标签只显示 `Ctrl`。
- [x] T014 [NFR-003] 在 `ui/src/i18n.ts` 成对补齐命令标签、分类、快捷键分页、冲突与恢复文案；运行 i18n 测试。

## Phase 4: 验证与回归

- [x] T015 [NFR-001] [NFR-002] [NFR-005] 增加分发器基准/计时测试，断言 1000 次分发 p95 < 50ms、窗口监听数量为 1、纯函数测试覆盖归一化/冲突/作用域/格式化。
- [x] T016 [FR-002] [FR-011] [FR-013] 在 `ui/src/components/ChatPane.test.tsx`、`TerminalPanel.test.tsx`、`App` 相关测试中覆盖默认绑定、终端 `Ctrl+C`/`Ctrl+K`/`Escape` 行为、`chat` scope、`Ctrl+F` 查找、`defaultPrevented` 与无重复触发；增加参数化默认绑定表测试。
- [x] T017 [FR-005] [NFR-004] 在 `KeyboardSettings.test.tsx` 覆盖搜索、录制、冲突、重启持久化、未知 id 忽略与恢复默认。
- [x] T018 [FR-007] 在 `ui/e2e/` 增加快捷键序列用例，覆盖设置、命令面板、新会话、终端标签；浏览器模式只跑核心子集。
- [ ] T019 [FR-001] [FR-002] 在交付说明记录 `browserAcceleratorKeys: false`、WebView2 保留组合与输入法/键盘布局手工矩阵结果；运行 `npm --prefix ui test -- --run`、`npm --prefix ui run build` 与 `scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`，提交前跑完整 presubmit。（未勾原因：`docs/specs/keyboard-shortcuts/DELIVERY.md` 已如实记录配置位置、保留组合、自动测试覆盖与未验证项，UI 单测与构建已通过；但真机 WebView2 默认绑定逐项验证与输入法/键盘布局手工矩阵需要真实桌面 WebView2 和系统输入法/布局，当前自动化环境无法验证，不能伪造结果。补齐真机记录后再勾。）
- [x] T020 [FR-002] 为默认表补齐缺失动作：上下会话（基于可见会话计算并处理流式禁用）、文件 Dock 切换、重命名当前会话、终端标签由 `TerminalPanel` 以 terminal scope contribution（`useShortcutScope("terminal", { commands })`）贡献创建/关闭动作；每条补启用/禁用测试。

## Phase 5: 收敛

- [x] T021 [NFR-002] 消除录制快捷键时的第二个窗口级 `keydown` 监听：让 `KeyboardSettings` 录制改走统一分发器（或等效单监听模式），保证任意时刻窗口级 `keydown` 监听数为 1，并补监听计数测试。per PRODUCT.md NFR-002 与验收标准、TECH.md:142 (contradicts)
- [x] T022 [FR-003] 统一剩余弹层（`SettingsDialog`、`BackendTrustDialog`、`BackendSettings` 表单、`PermissionDialog`、`SessionRenameDialog`、`NewProjectDialog`、`WorkspaceTrustDialog`、`ArchiveManager` 等）的 Escape 关闭路径到 `useShortcutScope("dialog")`，保存打开前焦点并在关闭后恢复到触发元素，补组件与叠层测试。per PRODUCT.md FR-003 与验收标准、TECH.md:87-98,151 (partial)
- [x] T023 [FR-006] 使常用动作按钮的可访问名称包含快捷键说明（当前 `title`/`aria-keyshortcuts` 不进入 accessible name），同时保留 `aria-keyshortcuts` 与可读提示，补可访问性测试。per PRODUCT.md FR-006 与验收标准 (partial)
- [x] T024 [FR-013] 同步 `docs/specs/keyboard-shortcuts/TECH.md:72` 与 `TASKS.md` T020 中终端标签“imperative handle 或上移到 store”的过时描述到已实现的 terminal scope contribution 机制。per TECH.md:72 / TASKS.md:36 与 TerminalPanel.tsx:393 (contradicts)
