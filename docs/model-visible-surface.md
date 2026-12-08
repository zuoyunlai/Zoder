# 模型可见面与 eval 门禁

模型可见的任何改动都会改变行为，但不会改变类型或测试断言。本文件列出这些面，并要求改动附上评测证据。

## 模型可见面

| 面 | 路径 | 说明 |
| --- | --- | --- |
| goose prompt / tool schema | `patches/goose/*`（文件名含 prompt/hint/context/tool/schema/skill/subagent/compact） | 系统提示、工具描述、上下文装配、技能注入 |
| 引擎设置 | `ui/src/settings/engine.json`、`apps/desktop/src-tauri/src/engine_settings.rs` | 会进入模型请求的参数与默认值 |
| 供应商预设 | `apps/desktop/src-tauri/src/provider_models.rs` | 内置供应商、模型名与请求参数 |
| 上下文注入格式 | `ui/src/markdownMentions.ts`、`ui/src/contextChips*`、`ui/src/attachments.ts`、`ui/src/harnessStatus.ts` | chip、选区、附件与 `[harness]` 状态行如何变成模型输入 |

不在列表里的 UI 展示、日志、状态栏不在此列。

## 要求

改动以上任一文件时：

1. 在 `docs/evaluation/` 新增或更新一份评测记录，包含：
   - 命令与 provider / 模型；
   - 指标：成功率、工具失败率、轮数、成本；
   - 结论：是否保留、是否只在交互式开启。
2. 如果评测不可行（缺 provider、纯机械改动），在 PR / 提交说明里写清原因。
3. 运行：`node scripts/check-model-surface.mjs`。默认只警告；`--strict` 在没有评测证据时失败。

现有 `scripts/skill-trigger-eval.mjs` 是技能触发评测的参考实现；新评测可以复用它或另建脚本，但结果必须落在 `docs/evaluation/`。

## 为什么

模型可见面的回归通常不表现为测试失败，而是“模型不再按预期调用工具/加载技能/遵守格式”。没有评测证据时，这类改动只能靠事后发现。
