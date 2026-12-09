# 集成终端多标签 — Tech

- 关联规格：`PRODUCT.md`、`TASKS.md`

## 现状代码

- `apps/desktop/src-tauri/src/terminal.rs`：`TerminalState(Mutex<Option<Terminal>>)` 只容纳一个进程；命令（`terminal_start`、`terminal_input`、`terminal_resize`、`terminal_stop`、`terminal_restart`、`terminal_snapshot`、`terminal_status`）已经带 `id`，事件 `terminal://output`、`terminal://exit` 也带 `id`，但状态查找实际只有一个槽位。
- `ui/src/components/TerminalPanel.tsx`：单组件持有 `idRef`、一个 xterm 实例与两组监听；`terminal_snapshot` 负责重挂载后的 256 KB 回放。
- `ui/src/components/RightDock.tsx`：`terminal` 模式懒加载 `TerminalPanel`，由 `Terminal` 功能开关控制。
- `ui/src/App.tsx`：关闭功能开关时调用一次 `terminal_stop`。

## 方案要点

1. **状态**：`TerminalState(Mutex<HashMap<String, Terminal>>)`；`terminal_start` 生成唯一 id 并插入，`terminal_stop` 移除并结束进程，新增 `terminal_stop_all` 清理全部；`terminal_status`/`snapshot`/`input`/`resize` 按 id 查找，缺失返回明确错误。`terminal_restart` 用同一工作区替换同 id 的进程（保持标签身份），或由前端 stop + start 组合——实现时优先保留 id，避免标签与进程标识断裂。
2. **进程隔离**：每个 `Terminal` 拥有自己的 ConPTY、Job Object、读取线程、环形缓冲与 `running` 状态；一个进程退出只清理自己的槽位。
3. **事件路由**：沿用带 `id` 的 `terminal://output` 与 `terminal://exit`；前端只把当前激活标签的事件写入 xterm，其余标签丢弃事件、依赖 Rust 环形缓冲。
4. **前端标签模型**：`TerminalPanel` 维护 `tabs: Array<{ id, title, workspace, info, exitCode }>` 与 `activeId`；标题用单调计数器 `PowerShell N`，关闭不复用编号。
5. **切换语义**：单个 xterm 实例；切换标签时清屏并用 `terminal_snapshot(id)` 回放该标签最近 256 KB，再继续接收该标签事件。这样避免多 xterm 实例的内存与焦点管理，代价是切换时一次 IPC 往返。
6. **工作区记录**：每个标签保存创建时的 `workspace`；“重启”使用该记录；新标签使用当前工作区。工作区切换不结束任何标签。
7. **上限**：前端限制 8 个标签并禁用新建按钮；Rust 侧可在 `terminal_start` 复核上限，防止绕过 UI。
8. **清理**：关闭标签调用 `terminal_stop`；“停止”只结束当前标签进程；关闭功能开关或应用退出调用 `terminal_stop_all`；`Terminal` 的 `Drop` 继续兜底结束进程。
9. **键盘**：标签栏 `role="tablist"`，每个标签 `role="tab"` + `aria-selected`；方向键移动焦点；关闭按钮独立可聚焦。`Ctrl+Shift+T` 在桌面端新建标签，`Ctrl+J` 仍打开面板。

## 风险

- 多进程的生命周期与 Job Object 管理更复杂；一个读取线程泄漏会导致缓冲增长。需要按 id 测试 stop/stop_all。
- 状态映射的锁竞争：命令只做短临界区查找并克隆 `Arc<Terminal>`，不在锁内做 IO。
- 切换标签依赖快照，若快照读取与输出并发，可能丢失极短窗口内的字节；以“最近 256 KB”语义接受，并在测试中接受末尾一致性而非逐字节一致。
- 关闭标签后迟到的 `terminal://output` 事件必须被忽略（按 id 不存在处理），避免写入新标签。
- 单 xterm 实例在快速切换时可能显示上一标签的残留输出；切换流程必须先清屏再请求快照。
- 标签上限与进程数会放大应用退出清理失败的影响；`stop_all` 与测试必须覆盖。

## 测试

- Rust（`terminal.rs` 单测）：
  - 启动两个终端，分别执行输出命令，断言各自的缓冲只包含自己的输出（FR-009）。
  - 停止一个终端后另一个仍可输入与输出（FR-003、FR-006）。
  - `terminal_stop_all` 后两个进程都退出（FR-008）。
  - `terminal_start` 返回的 id 唯一；缺失 id 的操作返回错误（FR-001）。
  - 环境净化与工作区校验对每个新终端生效（FR-010）。
- 前端（`TerminalPanel.test.tsx`）：
  - 新建标签、切换标签、关闭标签、关闭最后一个标签后的空状态（FR-001–FR-003）。
  - 切换后触发快照并清屏（FR-002）。
  - 标签标题编号不复用（FR-005）。
  - 退出码只更新对应标签（FR-006）。
  - 达到 8 个标签后新建禁用（FR-007）。
  - `Ctrl+J`/`Ctrl+Shift+T` 行为（FR-012）。
  - 标签栏键盘与 `aria-selected`（NFR-003）。
- 构建检查：入口 chunk 不含 xterm；总增量 < 5 KB（SC-004）。
- 手工冒烟：4 标签并行输出、切换、关闭、退出应用后子进程数为 0（AC-010、SC-001、SC-003）。

## 回滚

- 保留功能开关：关闭 `Terminal` 后 dock 隐藏终端模式并停止所有标签。
- 移除标签栏与多实例状态，恢复单 `Option<Terminal>` 路径；Rust 命令签名与事件 id 可保持不变。
- 无持久化数据需要迁移；标签状态只存在内存。

## 实现状态（2026-12-09）

- 已实现：Rust `TerminalState` 多实例（按 id 查找）、`terminal_stop_all`、`terminal_list`、保留 id 的重启；前端标签栏（新建/切换/关闭/空状态）、按 id 事件路由、切换时快照回放、每标签工作区、8 个上限、方向键导航与 `Ctrl+Shift+T`；关闭功能开关调用 `terminal_stop_all` 并清空标签。
- 测试：Rust 终端 11 项（新增两终端输出隔离、移除其一不影响另一个）；前端 TerminalPanel 10 项；全量前端 172 个文件 1215 项与构建通过。
- 真机冒烟：应用内新建/切换/关闭标签，应用子进程 `powershell.exe` 数量 1→2→1→0；关闭最后一个标签显示“还没有终端。”；应用保持响应。
- 4 标签实测（UIA 选择→`aria-selected`，20 次）：平均 71.8 ms、p95 94.4 ms、最大 99 ms；4 个 PowerShell 子进程工作集合计约 312 MB（每进程约 78 MB 的 shell 基线，按 NFR-002 不计入）。
- Zoder 自身内存（应用 + 其 WebView2 子进程，含测量噪声）：0 标签 856.6 MB、4 标签 858.4 MB，增量约 1.8 MB（WebView2 +1.5 MB），低于 80 MB 阈值；实现为单 xterm 实例 + 每标签 256 KB Rust 缓冲。
- 真实键盘冒烟：终端面板聚焦后按 `Ctrl+Shift+T`，标签数 2→3（新增 PowerShell 12），对应 PowerShell 子进程 +1。
- 需求清单已于 2026-12-09 评审勾选，PRODUCT 状态改为已实现。

## 宪法检查

- [x] I. 规格先行：多标签的边界、生命周期、隔离与验收标准已写入 PRODUCT。
- [x] II. 验证门禁：Rust 多实例测试、前端标签交互测试、构建与 presubmit 覆盖。
- [x] III. 安全边界：每个标签独立净化环境、校验工作区、输出不进模型或磁盘。
- [x] IV. 补丁与依赖：不新增依赖、不改 goose 补丁；只扩展 `terminal.rs` 与前端组件。
- [x] V. 许可证与来源：继续使用 MIT 的 xterm.js；无新第三方代码。
- [x] VI. 界面与文案：标签栏使用 tablist 语义；新增文案走 `t()`；中英成对。
- [x] VII. 简单优先与可回滚：单 xterm + 快照切换；移除标签栏即可回退。

**结论**：无违反。

## 复杂度跟踪

- 多进程状态映射是有意引入的复杂度：并行任务是该功能的核心价值，单槽位无法满足；通过 `Arc<Terminal>` 与短临界区控制。
- 被拒方案：每个标签保留一个 xterm 实例——内存与焦点管理成本高，且切换本来就需要快照路径。
- 被拒方案：在 Rust 侧合并多标签输出为单流——会破坏隔离与按标签清理。
- 被拒方案：分屏同时显示多个终端——需要布局系统与焦点模型，超出本期目标。
