# RustCode M1（编码体验）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 M0 骨架上补齐编码体验：选择工作区、浏览项目树、查看文件与工具产生的 diff、审批时看到完整命令，并打磨断线与空态。

**Architecture:** Tauri 侧新增只读工作区命令（路径校验、目录列表、文件读取、原生目录选择），全部限制在工作区内；前端新增工作区状态与项目树，扩展 ACP transcript 保存结构化 diff 并用自实现的 LCS 行差渲染；审批弹窗展示工具参数。

**Tech Stack:** 现有 Tauri 2 + React 19 + TypeScript + Vitest + Playwright；不新增 Rust/npm 依赖。

**Spec:** `docs/superpowers/specs/2026-12-03-rust-claude-desktop-design.md`

**计划系列：** 本计划只覆盖设计文档的 M1。M2 国产模型可靠性（内置智能体后端 fork 补丁）、M3 兼容层、M4 发布、M5 MCP 管理各自单独成计划。

## Global Constraints

- Windows 11 优先；界面文案简体中文。
- 不新增 Rust/npm 依赖；目录选择用 PowerShell 的 `FolderBrowserDialog`。
- 所有文件系统命令必须把路径限制在工作区内：拒绝绝对路径、`..`、越界符号链接；工作区根必须存在且是目录。
- 目录列表每次最多 500 条，目录在前、名称排序；不跟随符号链接目录。
- 文件预览最多读取 200 KB，非 UTF-8 内容返回错误。
- diff 渲染最多 2000 行；超过时降级为“文件过大，仅显示路径”。
- 工作区切换在生成中禁用；切换后清空当前会话并刷新会话列表。
- 测试用临时目录；不得读写真实项目文件。

## Review Focus

1. **路径穿越**：`../`、绝对路径、`C:\` 混入、符号链接逃逸都必须被拒绝。测试放在 Task 1。
2. **目录树循环**：符号链接目录不能被当作可展开目录，否则会无限递归。实现时跳过符号链接；Windows junction 手动验证。测试放在 Task 1、3。
3. **超大 diff**：超过 2000 行时不能卡死界面。测试放在 Task 4。
4. **生成中切换工作区**：不得把旧会话的流写进新工作区。测试放在 Task 2。
5. **二进制/超大文件预览**：返回可读错误，不把乱码塞进界面。测试放在 Task 4。

---

## File Structure

```
apps/desktop/src-tauri/src/
├── main.rs                 # 注册工作区命令
└── workspace.rs            # 路径校验、目录列表、文件读取、目录选择

ui/src/
├── workspace.ts            # localStorage 读写与路径展示
├── state/store.ts          # workspace 状态与切换
├── acp/transcript.ts       # tool item 增加 diffs
├── diff/lines.ts           # LCS 行差
├── components/
│   ├── WorkspaceBar.tsx    # 工作区选择栏
│   ├── WorkspaceTree.tsx   # 懒加载项目树
│   ├── FilePreview.tsx     # 只读文件预览
│   ├── DiffView.tsx        # 统一 diff 渲染
│   ├── ConnectionBanner.tsx# 断线/连接中提示
│   └── PermissionDialog.tsx# 增加参数详情
├── App.tsx                 # 工具栏、侧栏标签、预览面板
└── tests...
ui/e2e/
├── fake-agent.mjs          # tool update 增加 diff
└── m1.spec.ts              # 新增 M1 用例
```

---

### Task 1: 工作区文件系统命令

**Files:**
- Create: `apps/desktop/src-tauri/src/workspace.rs`
- Modify: `apps/desktop/src-tauri/src/main.rs`
- Test: `workspace.rs` 内联 `#[cfg(test)]`

**Interfaces:**
- Produces: `pub struct DirEntry { pub name: String, pub path: String, pub is_dir: bool }`（`#[serde(rename_all = "camelCase")]`）。
- Produces: `pub fn resolve_within(root: &Path, relative: &str) -> io::Result<PathBuf>`。
- Produces: `pub fn list_dir(root: &Path, relative: &str) -> io::Result<Vec<DirEntry>>`。
- Produces: `pub fn read_text_file(root: &Path, relative: &str) -> io::Result<String>`。
- Produces Tauri 命令：`validate_workspace(path: String) -> Result<String, String>`、`list_workspace_dir(workspace: String, relative: String) -> Result<Vec<DirEntry>, String>`、`read_workspace_file(workspace: String, relative: String) -> Result<String, String>`、`pick_workspace() -> Result<Option<String>, String>`。

- [ ] **Step 1: 写失败的路径与列表测试**

在临时目录创建 `src/main.rs`、`README.md`、`src/lib` 目录；断言 `list_dir(root, "")` 返回目录在前且名称排序；`list_dir(root, "src")` 只返回该目录内容；`read_text_file(root, "README.md")` 返回内容；`resolve_within(root, "../outside")`、`resolve_within(root, "C:\\Windows")`、`resolve_within(root, "/etc")` 均报错；50 KB 文本读取通过，300 KB 文本报错。

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --offline`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `workspace.rs`**

`resolve_within` 先 `canonicalize` 根目录，拒绝非目录；`relative` 为空返回根；拒绝包含 `..` 的组件与绝对路径；拼接后 `canonicalize`，再用 `starts_with` 检查仍在根内。`list_dir` 用 `read_dir`，跳过符号链接条目，`file_type().is_dir()` 判断目录，最多 500 条。`read_text_file` 先检查文件长度 ≤ 200 KB，再 `read_to_string`，失败返回“不是 UTF-8 文本”。`pick_workspace` 在 Windows 上执行 `powershell -NoProfile -STA -Command` 调用 `FolderBrowserDialog`，取 stdout 首行；非 Windows 返回 `Err("目录选择仅支持 Windows")`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --offline`
Expected: PASS，输出无警告。

- [ ] **Step 5: 注册命令**

`main.rs` 增加 `mod workspace;`，在 `generate_handler!` 中加入四个命令。

- [ ] **Step 6: 编译并提交**

Run: `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml --offline`
Expected: 通过。

```bash
git add apps/desktop/src-tauri
git commit -m "feat: add sandboxed workspace file commands"
```

---

### Task 2: 工作区状态与选择栏

**Files:**
- Create: `ui/src/workspace.ts`、`ui/src/components/WorkspaceBar.tsx`
- Modify: `ui/src/state/store.ts`、`ui/src/App.tsx`
- Test: `ui/src/workspace.test.ts`、`ui/src/state/workspace.test.ts`、`ui/src/components/WorkspaceBar.test.tsx`

**Interfaces:**
- Produces: `loadWorkspace(fallback: string): string`、`saveWorkspace(path: string): void`（localStorage `rustcode.workspace`）。
- Produces: `export interface DirEntry { name: string; path: string; isDir: boolean }`，供项目树复用。
- store 增加 `workspace: string`、`setWorkspace(path: string): Promise<void>`；`init/newSession/openSession` 全部使用 `get().workspace`。
- `setWorkspace`：生成中直接返回；保存路径、清空 `currentId`/`items`/`usage`/`permission`，调用 `listSessions(path)` 刷新列表。
- `WorkspaceBar` props `{ workspace: string; disabled: boolean; onPick: () => void }`，显示目录名与完整路径。

- [ ] **Step 1: 写失败的工作区状态测试**

`loadWorkspace` 无存储时返回 fallback；`saveWorkspace` 后可读回。store 测试：注入假连接记录 `listSessions/newSession/loadSession` 收到的 cwd；在 `workspace = "C:\\proj"` 下调用 `newSession` 与 `openSession("s1")`，断言 cwd 都是 `C:\\proj`；`setWorkspace("D:\\other")` 后 `currentId` 为空且列表按 `D:\\other` 重新拉取；`status === "streaming"` 时 `setWorkspace` 不改变状态与列表。WorkspaceBar 测试：显示目录名与完整路径，点击触发 `onPick`，`disabled` 时不触发。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/workspace.test.ts src/state/workspace.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现工作区状态**

`createState` 初始化 `workspace: ""`；`ensureConnection` 拿到 bootstrap 后把 `workspace` 设为 `loadWorkspace(bootstrap.cwd)`。`init` 用 `get().workspace`。`send` 前若没有工作区则设置错误“请先选择项目”。

- [ ] **Step 4: 实现选择栏与接入 App**

`WorkspaceBar` 放在顶部工具栏最左；桌面端点击调用 `invoke<string | null>("pick_workspace")`，有返回值时执行 `setWorkspace`；浏览器端按钮禁用并提示“仅桌面端可选目录”。`App.tsx` 在 `status === "streaming"` 时传 `disabled`。

- [ ] **Step 5: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/workspace.ts ui/src/state/store.ts ui/src/components/WorkspaceBar.tsx ui/src/App.tsx ui/src/workspace.test.ts ui/src/state/workspace.test.ts ui/src/components/WorkspaceBar.test.tsx
git commit -m "feat: add workspace selection and session scoping"
```

---

### Task 3: 懒加载项目树

**Files:**
- Create: `ui/src/components/WorkspaceTree.tsx`
- Modify: `ui/src/App.tsx`
- Test: `ui/src/components/WorkspaceTree.test.tsx`

**Interfaces:**
- Produces: `WorkspaceTreeProps { root: string; listDir: (relative: string) => Promise<DirEntry[]>; onOpenFile: (relative: string) => void }`，`DirEntry` 与 Rust 侧同构。
- 节点状态：未展开、加载中、已加载、错误；同一目录只请求一次；目录点击展开/折叠，文件点击触发 `onOpenFile`。

- [ ] **Step 1: 写失败的树测试**

假 `listDir`：根返回 `src/` 与 `README.md`；展开 `src` 返回 `main.rs`。断言初始只调用一次根；点击 `src` 后出现 `main.rs`；再点击折叠不重复请求；点击 `README.md` 触发 `onOpenFile("README.md")`；`listDir` 抛错时显示“加载失败”并可重试。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/components/WorkspaceTree.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现树组件**

左侧标签“会话 / 文件”。文件标签在桌面端用 `invoke("list_workspace_dir", { workspace: root, relative })` 作为 loader；浏览器端显示“项目树仅桌面端可用”。目录名后显示展开箭头，文件显示图标占位；缩进按层级。

- [ ] **Step 4: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/components/WorkspaceTree.tsx ui/src/components/WorkspaceTree.test.tsx ui/src/App.tsx
git commit -m "feat: add lazy workspace tree"
```

---

### Task 4: 文件预览与 diff 渲染

**Files:**
- Create: `ui/src/diff/lines.ts`、`ui/src/components/DiffView.tsx`、`ui/src/components/FilePreview.tsx`
- Modify: `ui/src/acp/transcript.ts`、`ui/src/components/ToolCallCard.tsx`、`ui/src/App.tsx`
- Test: `ui/src/diff/lines.test.ts`、`ui/src/acp/transcript.test.ts`、`ui/src/components/DiffView.test.tsx`、`ui/src/components/FilePreview.test.tsx`

**Interfaces:**
- `DiffLine = { kind: "same" | "add" | "remove"; text: string; oldLine?: number; newLine?: number }`。
- `computeLineDiff(oldText: string, newText: string): { lines: DiffLine[]; truncated: boolean }`，LCS；超过 2000 行 `truncated: true`。
- `TranscriptItem` 的 tool 变体增加 `diffs?: Array<{ path: string; oldText?: string; newText: string }>`；`tool_call(_update).content` 中的 `type: "diff"` 收集到 `diffs`，不再拼成 `diff: path` 文本。
- `ToolCallCard` 在输出下方渲染每个 diff 的 `DiffView`。
- `FilePreview` props `{ path: string; content: string; onClose: () => void }`。
- App 的 `onOpenFile(relative)` 调用 `invoke<string>("read_workspace_file", { workspace, relative })`，成功打开预览面板，失败显示错误。

- [ ] **Step 1: 写失败的行差测试**

`computeLineDiff("a\nb\nc", "a\nx\nc")` 产生 same/remove/add/same 顺序；新增行、删除行、完全相同、空旧文件都覆盖；2001 行输入 `truncated === true`。

- [ ] **Step 2: 写失败的 transcript 测试**

工具更新带 `content: [{ type: "diff", path: "src/a.ts", oldText: "a", newText: "b" }]`；断言 tool item 的 `diffs` 为一条且不再包含 `diff: src/a.ts` 文本。

- [ ] **Step 3: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/diff/lines.test.ts src/acp/transcript.test.ts`
Expected: FAIL。

- [ ] **Step 4: 实现行差与 transcript 扩展**

LCS 用二维 DP；相同行合并；行号分别按旧/新递增。`textFromContent` 跳过 `diff` 类型；新增 `diffsFromContent`。

- [ ] **Step 5: 实现 DiffView、ToolCallCard 与 FilePreview**

DiffView 顶部显示路径，正文用等宽字体，`+`/`-` 前缀与行号；`truncated` 时显示“文件过大，仅显示前 2000 行差异”。FilePreview 显示最多 500 行的只读内容与关闭按钮；组件测试断言路径、内容与关闭回调。

- [ ] **Step 6: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/diff ui/src/components/DiffView.tsx ui/src/components/FilePreview.tsx ui/src/components/ToolCallCard.tsx ui/src/acp/transcript.ts ui/src/App.tsx ui/src/diff/lines.test.ts ui/src/components/DiffView.test.tsx ui/src/components/FilePreview.test.tsx ui/src/acp/transcript.test.ts
git commit -m "feat: render tool diffs and workspace file preview"
```

---

### Task 5: 审批详情与连接状态

**Files:**
- Modify: `ui/src/components/PermissionDialog.tsx`、`ui/src/state/store.ts`、`ui/src/App.tsx`
- Create: `ui/src/components/ConnectionBanner.tsx`
- Test: `ui/src/components/PermissionDialog.test.tsx`、`ui/src/components/ConnectionBanner.test.tsx`

**Interfaces:**
- permission 状态增加 `kind?: string`、`details?: string`；store 从 `toolCall.kind` 与 `toolCall.rawInput` 取值，`details` 为 JSON 字符串（最多 2000 字符）。
- `PermissionDialog` 展示类型徽标与参数详情，第一个非拒绝按钮自动聚焦。
- `ConnectionBanner` props `{ status; error; onReconnect }`：连接中显示“正在连接”，error 显示错误与“重连”按钮，其余不渲染。

- [ ] **Step 1: 写失败的审批与横幅测试**

审批请求带 `kind: "execute"` 与 `rawInput: { command: "rm -rf temp" }`；断言弹窗显示 `execute` 与命令文本，且焦点落在第一个非拒绝按钮。ConnectionBanner 在 error 时点击重连触发回调；ready 时不渲染。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/components/PermissionDialog.test.tsx src/components/ConnectionBanner.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现审批详情与横幅**

`App.tsx` 用 `ConnectionBanner` 替换现有错误条；审批弹窗布局为标题、类型、参数 `<pre>`、按钮。

- [ ] **Step 4: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/components/PermissionDialog.tsx ui/src/components/ConnectionBanner.tsx ui/src/state/store.ts ui/src/App.tsx ui/src/components/PermissionDialog.test.tsx ui/src/components/ConnectionBanner.test.tsx
git commit -m "feat: show tool approval details and connection banner"
```

---

### Task 6: M1 端到端与真实验收

**Files:**
- Modify: `ui/e2e/fake-agent.mjs`、`ui/e2e/m0.spec.ts`、`README.md`
- Create: `ui/e2e/m1.spec.ts`

**Interfaces:**
- 假 agent 的 `tool_call_update` 增加 `content: [{ type: "diff", path: "src/a.ts", oldText: "a", newText: "b" }]`。
- M1 E2E：发送消息后出现 diff 路径与 `b` 行；工作区栏显示 `cwd` 的目录名。

- [ ] **Step 1: 写失败的 E2E**

新增用例：新建会话发送消息，断言 `src/a.ts` 与新增行 `b` 可见；断言顶部工作区栏显示 bootstrap `cwd` 的 basename。

- [ ] **Step 2: 运行确认失败**

Run: `npm --prefix ui run build && npm --prefix ui run test:e2e`
Expected: FAIL。

- [ ] **Step 3: 扩展假 agent 与通过测试**

在工具更新中加入 diff 内容；补齐选择器至 PASS。

- [ ] **Step 4: 真实项目手动验收**

启动应用，选择 `G:\rustcode`，新建会话，让内置智能体后端读取一个文件、修改并运行测试；确认出现工具卡片、diff 与审批弹窗，工作区切换后会话列表按新目录刷新。验收记录写入 `docs/evaluation/m1-acceptance.md`。

- [ ] **Step 5: 更新 README 并提交**

README 增加工作区、项目树、文件预览、diff、审批详情的说明与已知限制。

```bash
git add ui/e2e README.md docs/evaluation/m1-acceptance.md
git commit -m "test: cover M1 workspace and diff experience"
```

---

## Self-Review

**Spec coverage：** 工作区选择与项目树（Task 1–3）、diff 预览（Task 4）、审批详情（Task 5）、断线/空态（Task 5）、真实验收（Task 6）。M1 的“运行测试”由内置智能体后端工具完成，客户端负责展示。

**类型一致性：** `DirEntry` 在 Rust 与 TS 同构（camelCase）；`TranscriptItem.tool.diffs` 与 `DiffView` props 一致；store 的 `workspace` 在 Task 2/3/4/6 中同名。

**审查重点对应：** 路径穿越（Task 1）、符号链接循环（Task 1、3）、超大 diff（Task 4）、生成中切换工作区（Task 2）、二进制/超大文件（Task 1、4）均有测试。

**未覆盖：** 真实 diff 由内置智能体后端的编辑工具产生，若内置智能体后端只回文本不回 diff，界面按无 diff 处理；文件编辑仍由内置智能体后端完成，客户端不做写入。

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- 选择工作区并浏览懒加载项目树（Task 1–3）。
- 文件预览与结构化 diff 渲染，审批弹窗展示完整命令（Task 4–5）。
