# 工作区符号索引（阶段 1） — Tasks

- 关联规格：`docs/specs/workspace-symbols/PRODUCT.md`、`TECH.md`
- 关联计划：无（实施记录见 `.superpowers/sdd/symbol-index/`）

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `apps/desktop/src-tauri/src/symbol_index.rs` 的 `language_for_path` 与 `symbols_from_source` 使用 tree-sitter 支持 Rust、TypeScript、TSX、JavaScript、Python、Go 六种语言的符号提取。
- [x] T002 [P] [FR-002] 在 `symbol_index.rs` 提供 `index_workspace(workspace)`、`search_symbols(workspace, query, limit)` 与 `file_outline(workspace, relative)` 三个命令，返回名称、类型、文件、行、签名。
- [x] T003 [FR-003, NFR-002] 在 `symbol_index.rs` 用 `ignore` crate 尊重 `.gitignore` / `.ignore`，`cache_path` / `load_cached` / `save_cached` 将缓存写入应用数据目录，失败或损坏时回退为重新解析。
- [x] T004 [P] [NFR-001] 大仓库首次索引目标 < 30 秒，单文件增量更新目标 < 200ms；二进制与超大文件被跳过且不崩溃。
- [x] T005 [FR-002] 在 `ui/src/symbols.ts` 提供 `indexWorkspaceSymbols`、`searchWorkspaceSymbols` 与文件大纲的 `invoke` 包装，浏览器模式返回空数组。

## Phase 2: 收敛

- [x] T006 [FR-002] 收敛：`@` 菜单符号结果按文件分组；文件大纲面板由 `ui/src/components/FileOutline.tsx` 接入右侧面板。
- [x] T007 [NFR-002] 收敛：`workspace_watch` 的 `workspace-changed` 事件在 UI 侧防抖后调用 `update_workspace_file`，只重解析变更文件（`ui/src/App.tsx`、`apps/desktop/src-tauri/src/symbol_index.rs`）。
- [x] T008 [NFR-002] 收敛：源文件变化时清理 LSP 缓存（`lsp_invalidate_cache`），文件大纲在任意同语言源文件变化后强制重查诊断（`ui/src/App.tsx`、`ui/src/components/FileOutline.tsx`）。
