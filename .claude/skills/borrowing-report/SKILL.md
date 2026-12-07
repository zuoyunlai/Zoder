---
name: borrowing-report
description: Use when asked to research an external project and extract what Zoder can borrow. Produces a local-only report with baseline, license, and evidence.
allowed-tools: Read, Write, Grep, Glob, WebFetch, Bash(git:*), Bash(curl:*)
argument-hint: "[仓库或项目标识]"
---

# Borrowing Report

## 报告头（固定）

```markdown
# <项目> 借鉴报告：<主题>

- 日期：<YYYY-MM-DD>
- 核实基线：<repo> <ref> @ <sha>
- 对照基线：Zoder <branch>（含未提交改动）
- 后端基线：goose v1.62.0（.build/goose）
- 许可证：<license>。本报告不复制源码
- 存放说明：研究/借鉴报告，仅本地保留，不提交、不推送
```

## 结构

0. 结论摘要（按 P0/P1/P2 排优先级，每条一句话）
1. 核实范围与方法（读了哪些文件，没读哪些）
2. 对方架构拆解
3. 值得借鉴（分：仓库配置 / 产品能力 / 工程流程）
4. 不建议照搬（附原因）
5. 落地建议（按依赖排序，写清改哪些文件）
6. 证据索引（结论 → 文件路径）

## 规则

- 每条结论都要能指到具体文件或代码位置；二手转述要回到原始来源。
- 明确区分“对方有”和“Zoder 已有”；核实 Zoder 侧代码，不要凭印象。
- 不复制对方代码；设计可以借鉴，正文重写。
- 写到 `参考/<project>-borrowing-report.md`；该目录已 gitignore。
