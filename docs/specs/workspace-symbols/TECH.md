# 工作区符号索引（阶段 1）— 技术说明

## 现状代码

- `apps/desktop/src-tauri/src/symbol_index.rs`
  - `language_for_path`：按扩展名选择 `SourceLanguage`。
  - `symbols_from_source`：tree-sitter 解析并提取名称、类型、行、签名。
  - 命令：`index_workspace(workspace)`、`search_symbols(workspace, query, limit)`、`file_outline(workspace, relative)`。
  - 缓存：`cache_path(root)` 写入应用数据目录；`load_cached` / `save_cached` 负责读写，失败回退为重新解析。
  - 遍历使用 `ignore` crate，遵循 `.gitignore` / `.ignore`，跳过常见无关目录。
- `ui/src/symbols.ts`：`indexWorkspaceSymbols`、`searchWorkspaceSymbols`、全文/文件大纲的 `invoke` 包装；浏览器模式下返回空数组。

## 方案要点

- 内存 `HashMap<workspace, Vec<Symbol>>`，首次搜索时按需构建，结果持久化。
- 符号是扁平列表：`{ name, kind, file, line, signature }`；排序按名称与位置。
- 变更文件的重解析留给 `workspace_watch` 集成（阶段 1 的后续任务）。

## 风险

- tree-sitter 语法版本与语言覆盖维护成本。
- 大仓库索引的内存与耗时；需要限制文件大小与扩展名。
- 缓存文件包含源码符号名与路径，属于敏感信息的一部分，仅存放在应用数据目录。

## 测试

- Rust 单测覆盖语言识别、符号提取（六种语言）、缓存读写与损坏回退。
- UI 侧 `symbols.ts` 由 `symbols.test.ts` 覆盖命令包装与非 Tauri 回退；接入 `@` 菜单与大纲时补组件测试。

## 回滚

前端不调用三个命令即退回纯文件搜索；索引文件可删除，下次搜索会重建。

## 宪法检查

- [x] I. 规格先行：PRODUCT 已记录六语言、三个能力与索引边界。
- [x] II. 验证门禁：Rust 单测覆盖语言识别、符号提取、缓存与损坏回退；`symbols.test.ts` 覆盖 UI 包装。
- [x] III. 安全边界：索引只读工作区；缓存仅写应用数据目录；结果使用相对路径。
- [x] IV. 补丁与依赖：复用现有 tree-sitter 依赖；未新增后台进程。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：结果展示遵循现有组件；`symbolKindLabel` 走统一标签。
- [x] VII. 简单优先与可回滚：前端不调用命令即退回纯文件搜索；缓存可删除重建。

**结论**：无违反。

## 复杂度跟踪

无。

## 剩余工作

- `@` 菜单的符号分组与文件大纲面板（待上下文 chips 落定）。
- `workspace_watch` 增量重解析（防抖后只更新变更文件）。
- 阶段 2：诊断注入或本地 LSP。
