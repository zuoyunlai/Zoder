---
name: spec-converge
description: 实现后对照 PRODUCT/TECH/TASKS 检查当前代码，把剩余差距只追加为 TASKS.md 任务，不改写规格或代码。用于功能交付前的收尾。
argument-hint: "<spec-id>"
---

# 规格收敛

目标：找出“规格要求了、代码还没做到”的差距，并把差距变成可执行任务。

## 输入

- 参数：`<spec-id>`（必填）。
- 读取：`docs/specs/<id>/PRODUCT.md`、`TECH.md`、`TASKS.md`（如果存在）、`docs/specs/CONSTITUTION.md`、关联计划（`TECH.md` 或 `TASKS.md` 中链接的 `docs/superpowers/plans/`）。
- 先用 `TECH.md` 的“现状代码”和 `TASKS.md` 中出现的文件路径限定代码范围。

## 步骤

1. 建立意图清单：每条 `FR-###` / `NFR-###` / `AC-###` / `SC-###`、计划中的关键决定、宪法 MUST。
2. 检查当前代码，不依赖 git diff 或历史；只评估现在的事实。
3. 对每个未满足项归类：
   - `missing`：代码完全没有。
   - `partial`：有但不完整。
   - `contradicts`：代码与规格或宪法冲突。
   - `unrequested`：代码做了规格未要求的事（只提示，不删除）。
4. 严重度：
   - CRITICAL：宪法冲突，或阻塞 P1 核心功能。
   - HIGH：核心 FR/AC 缺失或部分实现。
   - MEDIUM：次要需求部分实现，或无法解释的额外行为。
   - LOW：润色、低风险缺口。
5. 先输出发现表，不写文件：

   ```markdown
   | ID | Gap Type | Severity | Source | Evidence | Remaining Work |
   | --- | --- | --- | --- | --- | --- |
   ```

6. 有差距时，**只追加**到 `docs/specs/<id>/TASKS.md`：
   - 找到现有最大任务号 `M` 和最大阶段号 `N`。
   - 追加 `## Phase N+1: 收敛`。
   - 每条差距生成 `- [ ] T{M+1} [FR-###] <可执行描述> per <source> (<gap-type>)`。
   - 不重排、不改写、不删除已有任务；不改 PRODUCT/TECH/代码。
   - 如果 `TASKS.md` 不存在，按 `docs/specs/_template/TASKS.md` 创建。
7. 没有差距时，报告 `✅ Converged — 实现满足当前规格`，**不要写任何文件**。
8. 运行 `npm run check:specs`，确认 TASKS 引用合法。
9. 报告追加了多少任务、下一轮建议（继续 `/spec-converge` 或开 PR）。

## 约束

- 不修改代码；实现是后续任务。
- 不把“代码行为”反写成需求；规格是唯一意图来源。
- 不删除 `unrequested` 代码，只追加“确认/移除”的任务。
