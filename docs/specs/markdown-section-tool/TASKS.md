# Markdown 分节读取工具 — Tasks

- 关联规格：`docs/specs/markdown-section-tool/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-07-attention-queue.md`（相关上下文能力）

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `patches/goose/0057-read-section-tool.patch` 新增 `crates/goose/src/agents/platform_extensions/developer/section.rs`，返回标题正文、行号范围与面包屑。
- [x] T002 [P] [FR-002] 在 `section.rs` 先匹配标题文本，再匹配 `A › B` 或 `A > B` 形式的面包屑。
- [x] T003 [FR-003] 在 `section.rs` 用 1-based `occurrence` 选择重复标题，未指定且存在多个匹配时返回歧义错误。
- [x] T004 [FR-004] 在 `section.rs` 进入 ``` 或 ~~~ 围栏后跳过其中的伪标题，匹配相同字符且不短于开启围栏时退出。
- [x] T005 [NFR-001] 在 `section.rs` 将单节输出按字符截断到 64 KB 并追加 `[section truncated]`，文件读取上限 1 MB。
- [x] T006 [P] [NFR-002] 保持工具只读、幂等，路径相对于会话工作目录解析，不写入文件。
- [x] T007 [FR-001] 在 `crates/goose/src/agents/platform_extensions/developer/mod.rs` 注册 `read_section` 到工具目录并接入 `call_tool` 分派。
- [x] T008 [FR-002] 保持 `ui/src/markdownSections.ts` 的 ATX/setext、跳过围栏、面包屑与重复标题语义与工具一致。
