# M1 编码体验 — Tasks

- 关联规格：`docs/specs/m1-coding-experience/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-03-tauri-acp-m1-coding-experience.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/state/store.ts` 的 `setWorkspace` 于生成中禁止切换，成功切换后清空当前会话并按新目录刷新列表。
- [x] T002 [P] [FR-002] 在 `ui/src/components/WorkspaceTree.tsx` 懒加载项目树，同一目录只请求一次，折叠后再展开不重复请求，失败可重试。
- [x] T003 [FR-003] 在 `ui/src/components/FilePreview.tsx` 显示只读预览，超过大小上限或非 UTF-8 内容返回可读错误。
- [x] T004 [FR-004] 在 `ui/src/diff/lines.ts` 与 `ui/src/components/DiffView.tsx` 渲染路径、旧/新行号与增删行，超过行数上限时降级提示。
- [x] T005 [FR-005] 在 `apps/desktop/src-tauri/src/workspace.rs` 的 `resolve_within` 拒绝绝对路径、`..` 与越界符号链接，`list_dir` 不跟随符号链接目录。
- [x] T006 [P] [FR-006] 在 `ui/src/components/PermissionDialog.tsx` 显示工具类型徽标与参数详情，第一个非拒绝按钮自动聚焦。
- [x] T007 [FR-007] 在 `ui/src/components/ConnectionBanner.tsx` 显示“正在连接”、断线错误与“重连”按钮，就绪时不渲染横幅。
- [x] T008 [FR-008] 在 `ui/src/components/WorkspaceChip.tsx` 提供桌面原生目录选择，浏览器端禁用并提示仅桌面端可用。
- [x] T009 [NFR-001] 在 `workspace.rs` 的 `list_dir` 限制每次最多 500 条，目录在前并按名称排序。
- [x] T010 [P] [NFR-002] 在 `workspace.rs` 的 `read_text_file` 限制预览最多 200 KB，`DiffView.tsx` 与 `diff/lines.ts` 限制 diff 最多 2000 行。
- [x] T011 [NFR-003] 不新增 Rust/npm 依赖，目录选择复用现有 PowerShell 文件夹对话框。
- [x] T012 [FR-002] 在 `apps/desktop/src-tauri/src/main.rs` 注册工作区命令，并由 `ui/src/workspace.ts` 持久化工作区路径。
