# 技能触发矩阵：DeepSeek / MiniMax / GLM（2026-12-09）

- 评测器：`scripts/skill-trigger-eval.mjs`
- 引导：bootstrap v4（工作区 `AGENTS.md`）
- 用例：默认 15 个（10 个期望触发 + 5 个小改动/解释对照）
- 单次超时：60 秒
- 技能包：测试包，技能正文含 `ZODER_SKILL_LOADED` 标记
- 结果 JSON：`eval/skill-trigger-results/`（已忽略，不入库）

## 结果

| Provider / 模型 | 重复 | 触发 | 误触发 | 错误 | 备注 |
|---|---|---|---|---|---|
| DeepSeek / deepseek-chat | 5 | **49/50 (98%)** | 0/25 | 0 | 唯一 miss：`multi-task-plan` 1/5 |
| MiniMax / MiniMax-M4 | 5 | **50/50 (100%)** | 2/25 (8%) | 0 | `small-change` 1 次、`small-typo` 1 次 |
| GLM Coding / glm-5.4（Anthropic 端点） | 1 | **10/10 (100%)** | 0/5 | 0 | 5 次重复未跑完，见下 |

所有触发的用例 marker 均确认（加载的是测试包内容，不是同名外部技能）。

### DeepSeek 分用例

10 个期望用例：9 个 5/5，`multi-task-plan` 4/5；5 个对照全部 clean 5/5。

### MiniMax 分用例

10 个期望用例全部 5/5；对照中 `small-change` 4/5、`small-typo` 4/5，其余 3 个 5/5。

### GLM 分用例

10 个期望用例 1/1，5 个对照 1/1 clean，无错误。

## GLM 说明

GLM Coding 的 Anthropic 兼容端点在真实引擎里可用，但 5 次重复的长跑没有完成：

- 第一次长跑在会话重启时被终止，只留下一次 `session/new` 超时后的自动重连。
- 单独 1 次重复的跑批约 10 分钟完成并生成报告（10/10 触发，0/5 误触发）。
- `glm-5.4` 补跑 4 次：约 55 分钟内持续出现 `session/new` 30 秒超时并重连，没有报告，手动停止。
- 更换 key 后用 `glm-5.3-flash` 跑 5 次：约 40 分钟内仍反复 `session/new` 超时，没有报告，手动停止。
- 换 key 后的单用例连通性检查正常（会话建立、模型响应，60 秒内完成），说明认证本身可用；问题集中在连续 `session/new` 的稳定性。

结论：认证与触发链路正常，长跑稳定性需要单独环境验证；建议在不受会话生命周期影响的环境里补跑，或先调查 GLM Coding 端点的会话创建限流。

## 未测 provider

以下 provider 缺少 API key，未纳入本次矩阵：

- Qwen（`DASHSCOPE_API_KEY`）
- Kimi（`MOONSHOT_API_KEY`）
- Doubao（`ARK_API_KEY`；模型名必须是方舟接入点 `ep-...`）

## 结论

1. v4 引导在 DeepSeek、MiniMax、GLM 上都能稳定触发（98%–100%），且 marker 全部确认。
2. MiniMax 仍会有少量小改动误触发（颜色/错字各 1 次），与之前 v3 的观察一致；没有扩大到文案、间距、解释。
3. `multi-task-plan` 是 DeepSeek 唯一不稳定的期望用例，后续可以单独加测。
4. GLM 需要补跑剩余 4 次重复，才能和其他 provider 的 5 次口径对齐。
