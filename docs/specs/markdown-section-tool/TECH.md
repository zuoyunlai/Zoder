# Markdown 分节读取工具 — Tech

- 关联 `PRODUCT.md`：`docs/specs/markdown-section-tool/PRODUCT.md`

## 现状代码

- `patches/goose/0057-read-section-tool.patch`：在 goose `developer` 扩展中新增 `read_section`。
- `crates/goose/src/agents/platform_extensions/developer/section.rs`（补丁新增）：Markdown 解析、标题选择与输出上限。
- `crates/goose/src/agents/platform_extensions/developer/mod.rs`：工具目录、`call_tool` 分派与测试。
- `ui/src/markdownSections.ts`：前端已有的同语义分节解析，用于 chip 和大纲。

## 方案要点

- 工具参数为 `path`、`heading`、可选 `occurrence`；`path` 为绝对路径或相对会话工作目录。
- 解析器逐行扫描：
  - ATX 标题：最多 3 个前导空格、1-6 个 `#`、后接空白；
  - setext 标题：上一行非空，下一行为全 `=` 或至少 3 个 `-`；
  - 进入 ``` 或 ~~~ 围栏后跳过其中的伪标题，匹配相同字符且不短于开启围栏时退出。
- 标题栈计算面包屑；下一个同级或更高级标题决定节的结束行，尾部空行裁掉。
- `heading` 先匹配标题文本，再匹配 ` › ` 或 ` > ` 连接的面包屑；重复标题用 `occurrence` 选择，未指定时返回包含所有候选 label 的错误。
- 文件读取上限 1 MB；单节输出按字符截断到 64 KB 并追加 `[section truncated]`。
- 工具注解为只读、幂等，不开放网络访问。

## 宪法检查

- [x] I. 规格先行：PRODUCT 记录标题、重复标题、围栏与上限。
- [x] II. 验证门禁：补丁内单元测试覆盖解析、面包屑、重复标题与文件读取；`test-goose-patches.ps1` 增加对应测试命令。
- [x] III. 安全边界：只读工具，不写文件；路径按现有 developer 工具语义解析。
- [x] IV. 补丁与依赖：只新增一个 goose 补丁，未新增依赖。
- [x] V. 许可证与来源：未复制外部代码；实现为 Zoder 自有。
- [x] VI. 界面与文案：模型可见的工具描述为英文；无新增 UI 文案。
- [x] VII. 简单优先与可回滚：独立工具，移除补丁即可回退；不与 ACP 协议耦合。

**结论**：无违反。

## 风险

- Rust 解析器与前端 `markdownSections.ts` 可能出现语义漂移；两边都有标题/围栏/重复标题测试。
- 1 MB 文件上限与 64 KB 节上限是静态值；超大文档需要先定位标题或拆分文件。
- 绝对路径行为沿用 developer 工具；工作区信任与命令策略仍由现有边界负责。

## 测试

- `cargo test -p goose --lib -- developer::section::tests`：ATX/setext、围栏跳过、面包屑、重复标题、单节文件读取。
- `powershell -File scripts/test-goose-patches.ps1 -Full`：补丁应用与完整 goose 回归。
- `powershell -File scripts/check-patch-compat.ps1 -Pinned`：补丁与固定 tag 兼容。

## 回滚

- 删除 `0057-read-section-tool.patch` 并重建 sidecar；旧会话不受影响，模型不再看到该工具。
- 若只需要前端 chip，可保留 `ui/src/markdownSections.ts`，移除后端工具。

## 复杂度跟踪

无。
