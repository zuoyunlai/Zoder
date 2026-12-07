---
name: compat-check
description: Use when Claude Code skill/hook/agent/settings formats or event names may have changed, or before editing docs/compatibility/claude-code-compat.md. Checks upstream facts and reports differences.
allowed-tools: Read, Grep, Glob, WebFetch, Bash(git:*)
argument-hint: "[可选：skills / hooks / agents / settings / all]"
---

# Compat Check

## 事实来源

- 官方文档：`https://code.claude.com/docs/en/skills`、`/hooks`、`/sub-agents`、`/settings`、`/memory`
- 变更日志：`https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md`
- 本仓库基线：`docs/compatibility/claude-code-compat.md`

## 步骤

1. 读现有基线，只关注本次要核实的章节。
2. 抓上游文档或 changelog，按字段 / 事件名逐项比对。
3. 输出差异表：字段或事件、基线写的、上游现在的、影响（Zoder 是否已实现）、建议动作。
4. 只改确认过的差异；不确定的写进“待核实”，不要猜。
5. 更新文档顶部日期和适用版本。

## 边界

- 不复制上游代码；只记录格式、字段名、语义和边界。
- Zoder 的实际行为以 `ui/src/skills.ts`、`apps/desktop/src-tauri/src/hooks_info.rs`、`.build/goose/crates/goose/src/skills/mod.rs` 为准，不要照文档假设已实现。
- 官方文档改版时，优先以 changelog 和实际行为交叉验证。
