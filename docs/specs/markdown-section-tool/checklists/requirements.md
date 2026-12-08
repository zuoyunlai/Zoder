# 需求质量清单：Markdown 分节读取工具

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/markdown-section-tool/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001 明确 `read_section(path, heading)` 的返回内容（正文、标题行、行号范围、面包屑）？[Completeness]
- [x] CHK002 FR-002 覆盖标题文本、`A › B` 与 `A > B` 两种面包屑写法？[Completeness]
- [x] CHK003 FR-003 定义重复标题的 `occurrence`（1-based）与未指定时的歧义错误？[Completeness]
- [x] CHK004 FR-004 明确代码围栏内的 `#` 与 setext 下划线不得识别为标题；NFR-001 给出 64 KB 截断与提示？[Completeness]
- [x] CHK005 非目标排除全文搜索、不替代前端 chip、不解析 Markdown 之外的格式？[Completeness]

## 清晰性

- [x] CHK006 ATX / setext、面包屑、`occurrence`、`[section truncated]` 等术语在 PRODUCT 与 TECH 使用同一写法？[Clarity]
- [x] CHK007 “下一个同级或更高级标题决定节结束”在不变量与 TECH 解析方案中表述一致？[Clarity]
- [x] CHK008 路径语义明确为“相对会话工作目录解析，也接受绝对路径”，并与只读约束分开陈述？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-006 与 FR-001~FR-004、NFR-001/002 对应，没有孤儿需求？[Consistency]
- [x] CHK010 前端 `markdownSections.ts` 与后端补丁的语义一致性写入不变量，且两侧都有标题/围栏/重复标题测试？[Consistency]
- [x] CHK011 单节 64 KB 输出上限与 1 MB 文件读取上限在 TECH 中区分清楚，不互相混淆？[Consistency]

## 可测性

- [x] CHK012 SC-001 用“下一个同级标题出现次数为 0”、SC-002 用 100% 错误率表达？[Measurability]
- [x] CHK013 AC-004 给出可复现的围栏样例（`# not a heading`），AC-003 给出 `occurrence=1/2` 的断言？[Measurability]
- [x] CHK014 解析、面包屑、重复标题与文件读取的测试命令（`cargo test -p goose --lib -- developer::section::tests`）已列出？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量与 TECH：只读、不写文件、路径按会话工作目录解析、不开放网络？[Coverage]
- [x] CHK016 回滚路径明确（删除 `0057-read-section-tool.patch` 并重建 sidecar，旧会话不受影响）？[Coverage]
- [x] CHK017 非目标与假设写清 UTF-8 前提、超大文档需拆分、绝对路径沿用 developer 工具边界？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 非 UTF-8 文件返回错误只在“假设”中声明，没有单独的 AC 或测试命令覆盖。
