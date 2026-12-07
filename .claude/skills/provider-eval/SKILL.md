---
name: provider-eval
description: Use when validating a provider, model, or capability profile — runs the provider matrix and records results under docs/evaluation.
allowed-tools: Read, Grep, Glob, Bash(powershell:*), Bash(npm:*), Bash(node:*)
argument-hint: "[可选：provider 名称，如 deepseek / glm / minimax]"
---

# Provider Eval

## 步骤

1. 读 `docs/evaluation/m2-matrix.md` 和 `docs/evaluation/m2-provider-switch.md`，确认当前验收项。
2. 确认对应的 API Key 环境变量已设置（见 `README.md` 的 provider 表）。
3. 跑矩阵：`powershell -File scripts/run-provider-matrix.ps1`；只测单个 provider 时加对应参数。
4. 结果写入 `docs/evaluation/m2-runs/<provider>-<场景>.log`，不要提交 `eval/`。
5. 能力差异更新到 `capabilities.json`（与 `config.yaml` 同目录），说明依据。

## Gotchas

- 豆包模型名必须是方舟接入点 ID（`ep-...`），占位值会直接失败。
- MiniMax 用编程套餐 Key（`sk-cp-...`），和按量付费 Key 不通用。
- `one_tool_per_turn` / `strict_arguments` 打开后，失败样本要在日志里标出，不要只记成功。
- 评测日志可能含密钥；提交前确认脱敏，`eval/` 已被 gitignore。
