# read_section 工具评测（2026-12-08）

- 目的：验证模型在长 Markdown 文档中会优先调用 `read_section`，而不是读取整篇文件。
- 变更：`patches/goose/0057-read-section-tool.patch`（goose `developer` 扩展）。
- 状态：**真实模型评测未运行**。当前没有可用的 provider Key/额度，且本次改动主要是工具 schema 与只读实现；先完成工具级测试，保留真实模型复测入口。

## 工具级验证

```powershell
cargo test -p goose --lib -- developer::section::tests
powershell -File scripts/test-goose-patches.ps1 -Full
powershell -File scripts/check-patch-compat.ps1 -Pinned
```

覆盖：ATX/setext 标题、围栏代码跳过、面包屑、重复标题 `occurrence`、单节文件读取。

## 待跑的真实模型用例

| 用例 | 输入 | 期望 |
|---|---|---|
| long-readme | 200 KB README，要求“看安装步骤” | 调用 `read_section`，只读取 Install 节 |
| duplicate-heading | 两个 `## Notes` | 先传 `occurrence`，或根据歧义错误重试 |
| fenced-code | 围栏中含 `# not a heading` | 不把伪标题当作节 |
| missing-heading | 不存在的标题 | 返回明确错误，不读取整篇文件 |

指标：工具选择正确率、单次输出字节数、总 token/轮数、错误恢复率。
结论：工具级通过；真实模型结论待补，暂按可选工具保留。
