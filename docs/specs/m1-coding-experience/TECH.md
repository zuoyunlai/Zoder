# M1 编码体验 — Tech

- 关联 `PRODUCT.md`：`docs/specs/m1-coding-experience/PRODUCT.md`

## 现状代码

- `apps/desktop/src-tauri/src/workspace.rs`：`resolve_within`、`list_dir`、`read_text_file` 与四个工作区命令；路径规范化与工作区内校验。
- `apps/desktop/src-tauri/src/main.rs`：注册工作区命令。
- `ui/src/workspace.ts`：工作区路径的本地持久化与展示。
- `ui/src/state/store.ts`：`workspace` 状态、`setWorkspace` 与会话作用域。
- `ui/src/diff/lines.ts`：基于最长公共子序列的行差，含截断标记。
- `ui/src/acp/transcript.ts`：工具项的 `diffs` 收集。
- `ui/src/components/WorkspaceTree.tsx`：懒加载项目树。
- `ui/src/components/FilePreview.tsx`、`DiffView.tsx`、`ConnectionBanner.tsx`、`PermissionDialog.tsx`：预览、diff、断线横幅与审批详情。
- 当前工具栏工作区入口对应 `ui/src/components/WorkspaceChip.tsx`。

## 方案要点

- 所有路径先 canonicalize 根目录，再拒绝 `..` 与绝对路径，拼接后再次 canonicalize 并用组件级前缀判断仍在根内（FR-005）。
- 目录列表跳过符号链接条目，限制 500 条并按目录优先排序（NFR-001）。
- 文件读取先检查大小再按 UTF-8 解码，失败返回可读错误（FR-003、NFR-002）。
- 行差用二维动态规划，相同行合并，新旧行号分别递增；超过 2000 行置截断标记（FR-004、NFR-002）。
- transcript 把 `type: "diff"` 内容块收集为结构化 diff，不再拼成文本（FR-004）。
- 工作区切换在生成中直接返回；成功时清空会话相关状态并按新目录刷新列表（FR-001）。
- 未选方案：客户端直接读写磁盘；这会把路径校验分散到界面层，无法统一保证工作区约束。

## 宪法检查

- [x] I. 规格先行：工作区、项目树、预览、diff 与审批详情已写入 PRODUCT。
- [x] II. 验证门禁：Rust 内联测试与组件测试覆盖路径穿越、截断与断线。
- [x] III. 安全边界：路径限制在工作区内，拒绝穿越与符号链接逃逸。
- [x] IV. 补丁与依赖：无新增依赖，无 goose 补丁。
- [x] V. 许可证与来源：未复制外部源码。
- [x] VI. 界面与文案：新增文案走 `t()`，中英文成对。
- [x] VII. 简单优先与可回滚：复用现有组件；移除文件标签与 diff 渲染即可回退。

**结论**：无违反。

## 风险

- Windows junction 与符号链接的行为需要真机验证。
- 行差在超大文件上耗时，必须靠行数上限兜底。
- 工作区切换与流式回合的竞态要由禁用规则兜住。

## 测试

- `workspace.rs` 内联测试：排序、截断、路径拒绝、UTF-8 错误（FR-003、FR-005、NFR-001）。
- `ui/src/workspace.test.ts`、`state/workspace.test.ts`：持久化、会话按工作区创建与切换（FR-001）。
- `ui/src/components/WorkspaceTree.test.tsx`：懒加载与重试（FR-002）。
- `ui/src/diff/lines.test.ts`、`acp/transcript.test.ts`、`DiffView.test.tsx`、`FilePreview.test.tsx`：行差、diff 收集与渲染（FR-004、NFR-002）。
- `PermissionDialog.test.tsx`、`ConnectionBanner.test.tsx`：审批详情与断线横幅（FR-006、FR-007）。
- `ui/e2e/m1.spec.ts`：diff 路径与工作区栏（SC-001）。

## 回滚

- 移除文件标签与预览面板即可回到仅会话列表。
- diff 渲染可退回纯文本输出；不影响聊天主流程。
- 工作区选择可退回 bootstrap 默认目录。

## 复杂度跟踪

无。
