# 键盘快捷键 — Tech

- 关联 `PRODUCT.md`：`docs/specs/keyboard-shortcuts/PRODUCT.md`

## 现状代码

- `ui/src/App.tsx:1246`：窗口级 `keydown` 处理 `Ctrl+,`（设置）、`Ctrl+N`（新会话）、`Ctrl+K`（命令面板）、`Ctrl+J`（终端）；组合判断直接写在组件里。
- `ui/src/components/ChatPane.tsx:186`：独立的 `Ctrl+F` 会话查找监听。
- `ui/src/components/TerminalPanel.tsx:311`：独立的 `Ctrl+Shift+T` 新建终端标签监听。
- `ui/src/components/AttentionCenter.tsx:139`、`ContextInspector.tsx:91`、`FilePreview.tsx:124`、`WorkspaceChip.tsx:60`、`WorkspaceTree.tsx:330`、`SessionBranchChip.tsx:29` 等各自处理 `Escape` 或局部按键。
- `ui/src/components/CommandPalette.tsx:4`：`Command` 只有 `id/title/keywords/section/handoffs/run`，没有快捷键字段；命令列表在 `ui/src/App.tsx:2071` 组装。
- `ui/src/components/SettingsDialog.tsx:120`：设置 section 列表；目前没有“快捷键”分页。
- `ui/src/i18n.ts`：全部文案入口；`i18n.test.ts` 扫描源码漏译。
- 现有快捷键没有注册表、冲突检测、自定义、提示或 `aria-keyshortcuts`；同一个组合键可能被多个监听同时处理。

## 方案要点

### 1. 数据类型与注册表（FR-001、NFR-005）

新增 `ui/src/shortcuts/`：

```ts
type ShortcutScope = "global" | "dialog" | "terminal" | "chat" | "input" | "fileTree";

interface ShortcutBinding {
  key: string;      // 规范化后的 event.key，例如 "n"、","、"ArrowUp"、"F2"
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

interface ShortcutCommandMeta {
  id: string;                 // 与命令面板 Command.id 相同
  labelKey: string;           // i18n 中文原文
  categoryKey: string;        // 分组
  defaultBindings: ShortcutBinding[];
  scope: ShortcutScope;
  allowInInput?: boolean;
  allowInTerminal?: boolean;
}

interface ShortcutCommand extends ShortcutCommandMeta {
  isEnabled?: () => boolean;
  run: () => void | Promise<void>;
}
```

- `ui/src/shortcuts/defaults.ts` 只放纯元数据（id、默认绑定、作用域、标签 key），可被测试与设置页直接导入。
- `ui/src/shortcuts/useAppCommands.ts` 把 `App` 的运行时动作（`newSession`、`setSettingsOpen`、`setRightMode` 等）绑定到 id，生成完整 `ShortcutCommand[]`。
- `CommandPalette` 与 `useAppCommands` 共用同一数组；不再维护第二份命令定义。
- 默认绑定表：

| id | 作用域 | 默认绑定 | allowInInput | allowInTerminal | 说明 |
| --- | --- | --- | --- | --- | --- |
| `app.settings` | global | `Ctrl+,` | 是 | 否 | 设置 |
| `session.new` | global | `Ctrl+N` | 是 | 否 | 新建会话 |
| `palette.open` | global | `Ctrl+K` | 是 | 否 | 命令面板 |
| `chat.find` | chat | `Ctrl+F` | 是 | 否 | 会话内查找 |
| `dock.terminal` | global | `Ctrl+J` | 是 | 否 | 终端 Dock（特性启用时） |
| `dock.files` | global | `Ctrl+Shift+E` | 是 | 否 | 文件 Dock |
| `sidebar.toggle` | global | `Ctrl+B` | 否 | 否 | 左侧栏；输入框内 Ctrl+B 仍是加粗 |
| `session.prev` | global | `Alt+ArrowUp` | 否 | 否 | 上一个会话；输入框内交给文本操作 |
| `session.next` | global | `Alt+ArrowDown` | 否 | 否 | 下一个会话 |
| `session.stop` | global | `Escape` | 否 | 否 | 停止生成（无弹层、非输入框、非终端） |
| `terminal.new-tab` | terminal | `Ctrl+Shift+T` | 否 | 是 | 新建终端标签 |
| `terminal.close-tab` | terminal | `Ctrl+Shift+W` | 否 | 是 | 关闭终端标签 |
| `session.rename` | global | `F2` | 否 | 否 | 重命名会话 |

- `session.prev/next` 需要从 `sessions`/可见会话计算目标并调用 `openSession`；流式生成时若 `openSession` 会早退，则命令保持禁用。
- `dock.files` 需要新增 App 级命令，切换到 `RightDock` 的 `files` 模式。
- `session.rename` 需要“重命名当前会话”动作，而不是只打开 `SessionRenameDialog` 的 `renameTarget`。
- `terminal.new-tab/close-tab` 由 `TerminalPanel` 通过 `useShortcutScope("terminal", { commands })` 贡献 `createTab`/`closeTab` 行为；注册表保留命令元数据与默认绑定，分发器把组件贡献合并进 terminal 作用域，不新增 imperative handle 或上移到 store。

### 2. 归一化与格式化（FR-006、NFR-005）

- `ui/src/shortcuts/normalize.ts`：
  - `bindingFromEvent(event)`：`event.isComposing || event.altGraphKey` 返回 `null`；忽略 `event.repeat`；字母统一小写；`event.key` 为空时回退 `event.code`；`Ctrl` 与 `Meta` 分开处理，Windows 上只认 `ctrlKey`（现有测试里的 `metaKey` 改为 `ctrlKey`）。
  - `bindingKey(binding)`：稳定字符串，用于冲突检测与存储。
  - `bindingFromKeyEvent` 不读取输入内容，只读修饰键与键名。
- `ui/src/shortcuts/format.ts`：
  - `formatBinding` 输出 `Ctrl+Shift+T`、`Ctrl+,`、`F2`；
  - `ariaBinding` 输出 ARIA 语法 `Control+Shift+T`；
  - 平台标签只在 Windows 显示 `Ctrl`，不显示 `Meta`/`Cmd`。

### 3. 作用域与分发（FR-003、FR-009、FR-010、FR-011）

新增 `ui/src/shortcuts/ShortcutProvider.tsx`，在 `App` 根节点挂载一个窗口级 `keydown`：

```ts
interface ScopeEntry {
  scope: ShortcutScope;
  onEscape?: () => void;       // 组件自己的关闭/焦点恢复
  isEnabled?: () => boolean;
}
const scopeStack: ScopeEntry[] = []; // 由 useShortcutScope 压栈/出栈
```

- `useShortcutScope("dialog", { onEscape })` 在弹层挂载时压栈、卸载时出栈；多个弹层按挂载顺序取最上层，`Escape` 调用最上层的 `onEscape` 并恢复焦点。
- 目标判定：
  - `isEditableTarget(target)`：`input`、`textarea`、`contenteditable`、`select`；
  - `isTerminalTarget(target)`：`closest("[data-shortcut-scope='terminal']")` 或 `.xterm`；
  - `isFileTreeTarget(target)`：`closest("[data-shortcut-scope='fileTree']")`。
- 解析顺序：
  1. 最上层 `dialog` 作用域（`Escape`、`Enter` 等）；
  2. `terminal` 作用域（仅 `allowInTerminal` 的命令；命中或未命中都停止，不再进入其他作用域）；
  3. `chat` 作用域；
  4. `input` 作用域（仅 `allowInInput` 的命令）；
  5. `fileTree` 作用域；
  6. `global`。
- 入口先检查 `event.defaultPrevented`：已被组件处理的按键直接返回，不再分发（FR-009）。
- 每条命令执行前检查 `isEnabled()`；不可用则不匹配，继续查找同作用域的下一条。
- 只有真正匹配并执行时才 `preventDefault()`；未匹配不阻止默认行为（NFR-001、FR-009）。
- `Escape` 特殊处理：弹层栈非空时只调用最上层的 `onEscape` 并停止；否则若 `session.stop` 可用、且焦点不在输入框/终端，则停止生成。
- 终端焦点下，`Ctrl+C`、`Ctrl+V`、`Ctrl+D` 等不注册为命令，直接交给 xterm；`Ctrl+Shift+T/W` 注册在 terminal 作用域，只有在终端内才拦截；`Ctrl+K`、`Ctrl+B`、`Escape` 不会被全局命令抢占。

### 3.1 WebView2 浏览器加速键（FR-002）

- 在 `apps/desktop/src-tauri/tauri.conf.json` 的主窗口配置中设置 `"browserAcceleratorKeys": false`（Tauri 2，Windows only）；它映射到 WebView2 的 `ICoreWebView2Settings3::AreBrowserAcceleratorKeysEnabled`，关闭 `Ctrl+F`、`Ctrl+P`、`Ctrl+R`、缩放、DevTools 等浏览器加速键。
- 关闭浏览器加速键后，默认绑定中的 `Ctrl+F` 才能到达 WebView2；`Ctrl+N`、`Ctrl+J`、`Ctrl+Shift+T/W` 仍需逐项在真机确认。
- 如果某个组合仍被 WebView2/系统拦截，必须在本期更换默认绑定或使用 WebView2 的逐键覆盖；不能以“后续再验证”结束。测试要断言每个默认组合确实进入分发器（AC-002）。
- 该配置只影响 Tauri 桌面端；浏览器配对模式仍受浏览器自身快捷键限制，只保证核心子集。

### 4. 冲突与覆盖（FR-004、FR-005、NFR-004）

- `ui/src/shortcuts/conflicts.ts`：
  - `findConflicts(commands, overrides, scope)` 按 `scope + bindingKey` 分组；同组大于 1 即冲突。
  - 用户录制新绑定时，若与同作用域命令冲突，显示冲突命令名并要求“替换/取消”；跨作用域冲突只提示优先级。
- `ui/src/shortcuts/store.ts`：
  - 存储 key `zoder.keybindings`，版本 1，形状 `{ overrides: Record<string, ShortcutBinding[] | null> }`；`null` 表示解绑。
  - 读取时过滤未知 id、非法 key、非数组值；保留其余覆盖；损坏时回到空覆盖（NFR-004）。
  - 提供 `useShortcutBindings`、`setBinding`、`resetBinding`、`resetAll`；通过 `useSyncExternalStore` 订阅。
- 有效绑定 = 默认绑定 + 覆盖（覆盖为空数组或 null 时视为未绑定）；设置页显示“默认/已修改/未绑定”。

### 5. 命令面板与可发现性（FR-007、FR-008）

- `ui/src/components/CommandPalette.tsx` 的 `Command` 增加可选 `shortcut?: string` 与 `shortcutSearch?: string`；渲染 `<kbd>` 提示。
- `App.tsx:2071` 的 `paletteCommands` 改为从 `useAppCommands` 派生，自动带出快捷键；搜索 haystack 追加格式化后的快捷键文本。
- 按钮与菜单项在可行处加 `aria-keyshortcuts={ariaBinding(binding)}` 与 `title` 提示；未绑定命令不显示 `<kbd>`，设置页显示“未绑定”。
- 新增 `ui/src/components/settings/KeyboardSettings.tsx`：
  - 搜索框按命令名/分类过滤；
  - 每行显示命令、当前绑定、来源（默认/自定义/未绑定）、录制与恢复按钮；
  - 录制经 `useShortcutRecorder` 走统一分发器（不新增窗口级 `keydown` 监听），按 `Escape` 取消，按合法组合保存；冲突即时提示；
  - “恢复全部默认”需要二次确认；
  - 在 `SettingsDialog.tsx` 的 `SECTIONS` 增加 `keyboard`，图标可用 `Keyboard`，keywords 包含“快捷键/shortcut/keybinding”。

### 6. 迁移现有监听（FR-013）

- `App.tsx:1246` 的窗口监听删除，改为注册以下命令：设置、新建会话、命令面板、终端 Dock、文件 Dock、左侧栏、上下会话、停止生成。
- `ChatPane.tsx:186` 的 `Ctrl+F` 改为注册 `chat.find`（`scope: "chat"`），由 `ChatPane` 用 `useShortcutScope("chat")` 声明；查找框打开后焦点仍进入输入框。
- `TerminalPanel.tsx:311` 的 `Ctrl+Shift+T` 改为 `terminal.new-tab`；新增 `terminal.close-tab`；终端容器加 `data-shortcut-scope="terminal"`，并保证终端焦点下不再进入 chat/input/global 作用域。
- `AttentionCenter.tsx`、`ContextInspector.tsx`、`FilePreview.tsx`、`WorkspaceChip.tsx`、`WorkspaceTree.tsx`、`SessionBranchChip.tsx` 的 `Escape` 处理改为 `useShortcutScope("dialog", { onEscape })`：由组件提供关闭与焦点恢复，不注册新的全局监听；组件内部 `Enter` 等输入行为可保留。
- 迁移按命令逐步进行：每迁移一条，删除旧监听并补一条“只触发一次”的测试，避免中途双触发；迁移后全局分发器必须跳过 `event.defaultPrevented`。

### 7. 未选方案

- **继续在每个组件内监听**：无法统一冲突检测、提示和自定义，且已出现多个监听。
- **使用第三方快捷键库**：增加依赖，且作用域/输入法/终端行为仍需自己处理；项目约定优先复用现有能力（NFR-002）。
- **Tauri 原生菜单 accelerator**：只能覆盖菜单项，无法表达对话框、终端、输入框作用域，也无法与命令面板共享元数据。
- **系统级全局热键**：用户明确非目标，且会打扰其他应用。

## 宪法检查

- [x] I. 规格先行：默认绑定、作用域、冲突、自定义与降级均已写入 `PRODUCT.md`。
- [x] II. 验证门禁：纯函数单测、交互测试、终端测试与 e2e 按键序列均已列出。
- [x] III. 安全边界：配置只能引用注册命令；禁用命令不可绕过；不新增系统级监听。
- [x] IV. 补丁与依赖：不修改 goose 补丁；不新增运行时依赖。
- [x] V. 许可证与来源：未复制外部源码。
- [x] VI. 界面与文案：命令标签、分类、冲突错误走 `t()`；设置页键盘可达。
- [x] VII. 简单优先与可回滚：先注册表后迁移，逐条替换旧监听；无新后台服务；覆盖配置可清空恢复默认。

**结论**：无违反。

## 风险

- WebView2/Tauri 会拦截 `Ctrl+F`、`Ctrl+P`、`Ctrl+R`、缩放与 DevTools；必须设置 `browserAcceleratorKeys: false`。`Ctrl+N`、`Ctrl+J`、`Ctrl+Shift+T/W` 是否仍被拦截必须在本期逐项实测，若仍拦截则更换默认绑定或添加逐键覆盖，不能留待以后。
- 键盘布局与输入法差异：`event.key` 在非拉丁布局下可能不是字母；字母命令统一小写，必要时用 `event.code` 回退，但需避免与字符输入冲突。
- xterm 的焦点在内部 textarea，`isEditableTarget` 会把它当输入框；必须先检测 terminal 作用域，再判断输入框，否则终端快捷键失效。
- 多个弹层/Portal 的作用域栈顺序可能与视觉层级不一致；需要以挂载顺序为准并补测试。
- 现有测试使用 `metaKey` 模拟 `Ctrl`；迁移时要同步更新，否则会出现测试通过但 Windows 实际不触发。
- 命令处理器闭包可能捕获过期状态；统一从 store 读取或使用稳定 ref，避免 `isEnabled` 与 `run` 使用旧会话。
- 浏览器配对模式没有 Tauri 特性；部分命令需要按 `isTauri()`/特性开关禁用。

## 测试

- 纯函数测试：
  - `ui/src/shortcuts/normalize.test.ts`：字母大小写、逗号、方向键、`F2`、`isComposing`、`altGraph`、`repeat`、`metaKey`（FR-006、FR-009、NFR-005）。
  - `ui/src/shortcuts/conflicts.test.ts`：同作用域冲突、跨作用域允许、替换、解绑（FR-004）。
  - `ui/src/shortcuts/format.test.ts`：显示与 `aria-keyshortcuts` 格式（FR-006）。
  - `ui/src/shortcuts/store.test.ts`：版本化、未知 id、非法值、恢复默认（FR-005、NFR-004）。
- 分发器测试：
  - `ShortcutProvider.test.tsx`：作用域优先级（dialog > terminal > chat > input > fileTree > global）、`Escape` 只关最上层、`defaultPrevented` 不再分发、输入框/终端/文件树目标、未匹配不 `preventDefault`（FR-003、FR-009、FR-010、FR-011）。
  - 终端焦点下 `Ctrl+K`/`Ctrl+B`/`Escape` 不触发全局命令，`Ctrl+Shift+T/W` 只触发 terminal 命令。
  - 1000 次分发基准或计时断言（NFR-001）。
- 组件/交互测试：
  - `App.test.tsx`/`ChatPane.test.tsx`/`TerminalPanel.test.tsx`：默认绑定只触发一次；终端 `Ctrl+C` 不被拦截；`Ctrl+F` 打开查找；`chat` scope 在 `ChatPane` 挂载时生效（FR-002、FR-011、FR-013）。
  - 参数化默认绑定表：每一条默认组合在模拟 WebView2 环境中进入分发器并只执行一次（AC-002）。
  - `CommandPalette.test.tsx`：快捷键提示与搜索（FR-007、FR-008）。
  - `KeyboardSettings.test.tsx`：搜索、录制、冲突、恢复、中英文（FR-005、FR-008、NFR-003）。
- e2e/真机：在 `ui/e2e/` 增加键盘序列用例，覆盖设置/面板/新会话/终端标签；确认 `tauri.conf.json` 的 `browserAcceleratorKeys: false` 生效，并逐项验证默认组合（SC-001 至 SC-003）。

## 回滚

- 删除 `ShortcutProvider` 并恢复各组件原有监听即可回到旧行为；注册表与设置页可保留但不挂载。
- 清空 `zoder.keybindings` 或调用“恢复全部默认”回到默认绑定；默认表始终可用。
- 迁移按命令分批提交，任何一批出问题可单独回退该命令，不影响其他快捷键。
- 不涉及后端、数据或补丁；无迁移脚本，无持久化破坏性变更。

## 复杂度跟踪

| 违反项 | 为什么需要 | 更简单方案为何不够 |
| --- | --- | --- |
| 新增注册表、作用域栈与覆盖存储 | 需要统一默认值、冲突检测、命令面板提示和用户自定义 | 继续在各组件写 `keydown` 无法避免重复触发，也无法给出可发现性和可配置性 |
| 在设置页增加录制交互 | 用户要求可自定义；录制需要即时冲突反馈 | 只提供 JSON/文本配置会让普通用户无法使用，且容易写入非法组合 |
