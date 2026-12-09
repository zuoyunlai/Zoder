# 集成终端 — Tech

- 关联 `PRODUCT.md`：`docs/specs/integrated-terminal/PRODUCT.md`

## 现状代码

- `ui/src/components/RightDock.tsx`：dock 模式联合类型、模式按钮、面板渲染与模式持久化。
- `ui/src/features.ts`：版本化特性开关；新增 `Terminal`（默认关闭）。
- `ui/src/App.tsx`：向 dock 传入各面板数据与回调；全局键盘处理入口。
- `apps/desktop/src-tauri/src/main.rs`：Tauri 命令注册与全局状态管理；sidecar 已使用 Windows Job Object。
- `apps/desktop/src-tauri/src/goose.rs`：子进程启动与环境变量处理方式可复用。
- `apps/desktop/src-tauri/Cargo.toml`：已有 `windows-sys` 依赖，本功能只补充 `Win32_System_Console` 与 `Win32_System_Pipes` 两个 feature。
- `ui/src/i18n.ts`：全部界面文案。
- 当前没有终端相关 Rust 模块；xterm.js 为新增前端依赖。

## 方案要点

### 依赖

- `windows-sys`（MIT/Apache-2.0，已在依赖中）：直接使用 `CreatePseudoConsole`、`ResizePseudoConsole`、`CreateProcessW` 与 Job Object，不新增 Rust crate。
- `@xterm/xterm` 与 `@xterm/addon-fit`（MIT）：前端终端渲染与尺寸适配。
- 依赖变更同步 `licenses/THIRD_PARTY_NOTICES.generated.md`（`python -I scripts/generate-notices.py`）。

### Rust 模块 `apps/desktop/src-tauri/src/terminal.rs`

- 状态：`TerminalState { Mutex<Option<Terminal>> }`，在 `main.rs` 用 `.manage(...)` 注册。
- `Terminal` 持有：`id`、`master`（读写与 resize）、`child`、`writer`、`ring: Arc<Mutex<VecDeque<u8>>>`、启动 `cwd`、`cols/rows`、退出状态。
- 命令：
  - `terminal_start(workspace: String) -> TerminalInfo`：若已有进程则返回现状；否则校验工作区、净化环境、打开 PTY、启动 shell、启动读取线程。
  - `terminal_input(id: String, data: String)`：把原始字节写入 master；不解释转义序列。
  - `terminal_resize(id: String, cols: u16, rows: u16)`：夹紧到 `cols 2..500`、`rows 1..300`。
  - `terminal_restart(workspace: String)`：停止旧进程后按 `terminal_start` 启动。
  - `terminal_stop(id: String)`：kill 子进程并清空状态。
  - `terminal_status(id?) -> TerminalInfo`：`{ id, running, exitCode, cwd, shell, cols, rows }`。
  - `terminal_snapshot(id) -> String`：环形缓冲按 UTF-8（lossy）转为字符串，供重挂载回放。
- 事件：
  - `terminal://output`：`{ id, data }`，读取线程按 16 KB 或 16 ms 合并后发送。
  - `terminal://exit`：`{ id, code }`。
- 读取线程：用 `PeekNamedPipe` 每 10 ms 轮询输出，读取到数据后追加环形缓冲（上限 262144 字节，超出丢弃最旧字节）；子进程退出后再等待 300 ms 排空尾部输出。数据通过有界通道交给合并线程，按 16 KB 或 16 ms 合并后 `app.emit`。
- 启动参数：`powershell.exe -NoLogo -NoExit -Command "[Console]::InputEncoding=…;[Console]::OutputEncoding=…"`；合并用户环境，移除 `GOOSE_SERVER__SECRET_KEY` 与所有 `ZODER_*`。
- 关键 FFI 细节：`STARTF_USESTDHANDLES` 的三个标准句柄设为 `INVALID_HANDLE_VALUE`（否则子进程会继承父进程的 stdout）；`UpdateProcThreadAttribute` 的 pseudoconsole 值直接传 HPCON 值，而不是它的地址。
- 安全：工作区路径经 `workspace::validate_workspace`（或等价校验）限制为存在目录；shell 固定，不接受前端参数；不读取或转发终端输出到任何模型路径。

### 前端

- `ui/src/components/TerminalPanel.tsx`：仅在桌面端动态导入 `@xterm/xterm` 与 `@xterm/addon-fit`。
- 挂载：`terminal_start(workspace)` → `terminal_snapshot(id)` 写入 → 监听 `terminal://output` 与 `terminal://exit`。
- 输入：`term.onData` → `terminal_input`；粘贴走 xterm 默认处理。
- 尺寸：`FitAddon.fit()` + `ResizeObserver` → `terminal_resize`；dock 折叠时暂停 fit。
- 卸载：销毁 xterm 实例与事件监听；不调用 `terminal_stop`，进程保留。
- 退出：显示退出码与“重启”；“停止”调用 `terminal_stop`；“清屏”调用 `term.clear()`。
- 主题：从现有 CSS 变量读取前景/背景/光标颜色，亮色与暗色都可用。
- 浏览器模式：`isTauri()` 为 false 时显示不可用说明，不动态导入 xterm。
- 设置：`features.ts` 的 `Terminal` 开关（默认 false，设置 → 功能）；关闭时 dock 不显示模式，也不启动进程。
- 快捷键：`Ctrl+J` 在 App 的键盘处理中切换到终端模式；输入框聚焦时仍生效，且不拦截浏览器默认行为之外的功能键。

### 数据流

1. 用户打开终端 → `terminal_start` 返回 `{id, cwd, running}`。
2. 读取线程持续发出 `terminal://output`；前端写入 xterm。
3. 键盘输入 → `terminal_input` → PTY。
4. dock 切换 → React 卸载组件、监听注销；Rust 进程与环形缓冲保留。
5. 再次打开 → `terminal_snapshot` 回放最近 256 KB，然后重新监听。
6. shell 退出 → `terminal://exit` → 面板显示退出码。

## 宪法检查

- [x] I. 规格先行：终端模式、生命周期、安全边界与验收标准已写入 PRODUCT。
- [x] II. 验证门禁：Rust PTY 集成测试、前端组件测试、i18n 与完整 presubmit 覆盖。
- [x] III. 安全边界：固定 shell、工作区校验、内部令牌移除、输出不进模型或磁盘。
- [x] IV. 补丁与依赖：新增 npm 依赖 @xterm/xterm、@xterm/addon-fit（MIT）；Rust 复用已缓存的 `windows-sys`，只补 feature；复杂度跟踪记录被拒方案；不改 goose 补丁。
- [x] V. 许可证与来源：xterm.js 为 MIT；第三方声明已重新生成。
- [x] VI. 界面与文案：新增文案走 `t()`；设置使用现有偏好 schema；键盘可达性与焦点管理纳入验收。
- [x] VII. 简单优先与可回滚：默认关闭的开关；移除 dock 模式即可回退；单终端首版，多标签后置。

**结论**：无违反。

## 风险

- ConPTY 在旧版 Windows 或受限终端环境下可能启动失败；需要明确的错误提示与降级为“外部终端”建议。
- PowerShell 5.1 的输出编码可能与 ConPTY 的 UTF-8 期望不一致；启动参数设置 `[Console]::OutputEncoding`，并用手工用例覆盖中文输出。
- 高频输出可能造成 IPC 背压；合并上报并依赖有界队列，必要时降低读取频率但不得丢当前输出。
- 应用崩溃或强制结束时子进程可能遗留；`Drop` 只覆盖正常退出路径，TECH 记录该限制，测试覆盖正常退出。
- xterm.js 无法被屏幕阅读器完整读取；面板提供 `aria-label` 与键盘操作，限制记录在文档中。
- 工作区切换语义可能与用户预期不同；头部明确显示启动目录，并提供“在当前工作区重启”。
- 初始包体积增加；终端组件懒加载，构建检查确认 xterm 不在主 chunk。

## 测试

- Rust 集成测试（`terminal.rs`）：
  - 启动 `cmd.exe /C "echo hello"` 读取输出并退出（输入、输出、退出）。
  - 运行 PowerShell 打印 `$Host.UI.RawUI.WindowSize`，resize 后断言 120×40（尺寸）。
  - 环境变量断言：`GOOSE_SERVER__SECRET_KEY`、`ZODER_*` 不存在（环境净化）。
  - `terminal_stop` 后进程结束（清理）。
  - 环形缓冲超过 256 KB 时只保留末尾（缓冲上限）。
  - 非法工作区被拒绝（路径校验）。
- 前端组件测试：mock `@tauri-apps/api/core` 与 `@tauri-apps/api/event`，mock xterm 模块：
  - 启动、快照回放、输入转发、resize、退出码、重启、停止、清屏、浏览器不可用态、默认关闭态（FR-001、FR-002、FR-005、FR-007、FR-011、NFR-006）。
  - `i18n.test.ts` 覆盖新增文案（NFR-004）。
- 构建检查：`npm run build` 的入口 chunk 不含 xterm；xterm 位于独立懒加载 chunk（约 323 KB）（NFR-008）。
- 实施结果：Rust 全量 329 项通过（终端 9 项）；前端 1143 项通过；e2e 29 项通过；`npm run build` 通过。
- 手工冒烟（2026-12-09，debug + Vite dev）：设置 → 功能开关开启 Terminal 后 `Ctrl+J` 打开终端；PowerShell 在工作区启动；`echo SMOKE_OK` 输出 `SMOKE_OK`；点击“停止”后 PowerShell 子进程数 0，点击“重启”后恢复 1 个；中文错误信息正常显示。未在真实窗口自动验证：拖拽 resize 的换行效果、应用退出时的子进程清理（Rust 测试覆盖后者）。

## 回滚

- 关闭设置 → 功能 → “集成终端” 开关：dock 隐藏“终端”模式，快捷键不生效，不启动进程。
- 移除 dock 模式与 `TerminalPanel` 动态导入即可回到无终端版本；不影响其它 dock 模式。
- 删除 `terminal.rs` 与命令注册；无数据迁移、无持久化输出需要清理。
- 卸载依赖：从 `package.json` 移除 `@xterm/xterm`、`@xterm/addon-fit`，并同步第三方声明。

## 复杂度跟踪

- 新增原生 ConPTY 调用与 xterm.js 是有意引入的复杂度：浏览器无法直接创建本地进程，纯前端方案不可行；`windows-sys` 已在依赖中，直接调用避免了额外 crate。
- 被拒方案：引入 `portable-pty`——需要新增 crate 与传递依赖；当前环境无法访问 crates.io，且 ConPTY 的最小调用面可控。
- 被拒方案：内置一个 WebSocket shell 服务——攻击面更大、生命周期更复杂，且与本地控制/配对入口重叠。
- 被拒方案：调用系统外部终端——不满足“应用内工作台”，也无法保持 dock 模式与主题一致。
- 首版单终端、无多标签：降低进程管理与 UI 状态复杂度；多标签在后续规格中评估。
- 依赖体积由懒加载隔离；构建检查确认 xterm 位于独立 chunk（323 KB），入口包不包含。
