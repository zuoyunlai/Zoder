---
paths:
  - "docs/**"
  - "参考/**"
  - "*.md"
---

# 文档规则

## 分层

| 目录 | 放什么 |
| --- | --- |
| `docs/specs/` | 结构化规格：`PRODUCT.md` / `TECH.md` / `TASKS.md`，章节由 `check-specs.mjs` 校验 |
| `docs/adr/` | 架构决策记录：背景、决策、替代方案、影响、回滚 |
| `docs/runbook.md` | 构建、验证、补丁、发布与故障恢复的可重复步骤 |
| `docs/superpowers/plans/` | 实施计划，按日期命名 |
| `docs/compatibility/` | 上游格式与事件的事实基线（Claude Code、ACP） |
| `docs/evaluation/` | 评测方案、结果、运行日志 |
| `docs/audit/` | 审计报告 |
| `docs/product-strategy.md` | 产品定位、支柱、阶段路线、指标与取舍（不是规格，不定义行为） |
| `参考/` | 研究 / 借鉴 / 反哺报告，已 gitignore |

## 写作

- 一份文档只讲一件事；超过 200 行先考虑拆分。
- 引用代码位置用 `path:line`，不要只写文件名。
- 外部事实必须带来源链接和核实日期；上游会变。
- 相对链接优先，不要写绝对 GitHub URL 指向本仓库。
- 研究 / 借鉴 / 反哺报告：写明核实基线 commit、对照版本、许可证、结论性质（不复制代码），并声明仅本地保留。

## 更新时机

- 改 ACP 行为、技能格式、hook 事件 → 同步 `docs/compatibility/claude-code-compat.md`。
- 改引擎设置清单 → 重新生成 `docs/engine-settings.md`，不手改生成物。
- 新增 docs 子目录 → 在本文件的分层表里补一行。
