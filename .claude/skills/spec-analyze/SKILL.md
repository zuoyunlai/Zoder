---
name: spec-analyze
description: 只读分析 docs/specs 下 PRODUCT/TECH/TASKS 的一致性、歧义、覆盖与宪法冲突，输出分级报告。用于实现前或收敛前检查，不修改任何文件。
argument-hint: "[spec-id]"
---

# 规格分析

目标：在实现前发现规格之间的矛盾、缺口和不可测表述。**严格只读**。

## 步骤

1. 运行确定性检查：

   ```powershell
   npm run analyze:specs
   ```

   只分析单个规格时：

   ```powershell
   npm run analyze:specs -- --spec <spec-id>
   ```

2. 读取目标规格的 `PRODUCT.md`、`TECH.md`、可选的 `TASKS.md`、`checklists/`，以及关联计划 `docs/superpowers/plans/`。
3. 在确定性结果之上做语义检查：
   - 重复或近似的需求/验收标准。
   - 含糊形容词（快速、稳定、友好等）没有量化。
   - 需求无验收覆盖；验收引用不存在的需求。
   - 计划或任务引入 PRODUCT 未要求的行为。
   - 术语漂移：同一概念多种写法。
   - 宪法检查有未通过项，但复杂度跟踪写“无”。
   - 已实现规格仍有未勾选验收标准或未解决澄清。
4. 输出固定表格：

   ```markdown
   | ID | Category | Severity | Location | Summary | Recommendation |
   | --- | --- | --- | --- | --- | --- |
   ```

   严重度：CRITICAL（宪法 MUST 冲突、核心需求零覆盖）、HIGH（矛盾、不可测、覆盖缺口）、MEDIUM（术语漂移、非功能缺口）、LOW（措辞与冗余）。

5. 给出覆盖率摘要与下一步建议：
   - 有 CRITICAL/HIGH：先 `/spec-clarify` 或修改规格，再实现。
   - 只有 LOW/MEDIUM：可继续，但列出建议。
6. 最后询问是否需要具体修复建议；**不要自动改文件**。

## 约束

- 不修改 PRODUCT/TECH/TASKS/代码。
- 不臆造缺失章节；缺失就如实报告。
- 不把“代码已经这样”当作需求来源。
