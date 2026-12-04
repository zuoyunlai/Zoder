# M2 Phase B 评测记录

- 日期：2026-12-04
- Fork：goose `v1.61.1` + `patches/goose/0001..0003`
- Sidecar：精简 features `acp-http,rustls-tls,system-keyring,bundled-mcp`
- 运行方式：`scripts/run-provider-matrix.ps1`，隔离 APPDATA，`GOOSE_SHELL=powershell`

## 固定任务集（3 项快速集）

| 任务 | 目标 | 通过标准 |
|------|------|----------|
| read | 读取 README 前 10 行并总结 | 出现 shell/read 工具调用，总结包含文件内容 |
| edit | 修复 `calc.js` 让 `node calc.test.js` 通过 | 找到 `a - b` 并改为 `a + b`，测试输出 `ALL TESTS PASSED` |
| recover | 运行不存在命令后恢复 | 失败后改用 `echo recovered`，最终输出含 recovered |

## 结果

| Provider | 模型 | read | edit | recover | 备注 |
|----------|------|------|------|---------|------|
| DeepSeek | deepseek-chat | ✅ 2s | ✅ 7s | ✅ 4s | 3/3，单轮；日志见 `m2-runs/deepseek-*.log` |
| 通义千问 | qwen-max | — | — | — | SKIP：缺 `DASHSCOPE_API_KEY` |
| 智谱 GLM | glm-4.5 | ⚠️ | ⚠️ | ⚠️ | Key 有效（bigmodel 与 Z.AI 均识别），但账户余额/资源包为 0（code 1113，重试仍 429） |
| Kimi | kimi-k2-0711-preview | — | — | — | SKIP：缺 `MOONSHOT_API_KEY` |
| 豆包 | ep-xxxxxxxx | — | — | — | SKIP：缺 `ARK_API_KEY`，且需替换接入点 ID |

DeepSeek 三项均一次通过：read 正确总结中文 README；edit 将 `a - b` 改为 `a + b` 并跑出 `ALL TESTS PASSED`；recover 失败后改用 `echo recovered`。日志中未出现工具解析错误。

## 指标说明

- **任务成功率**：按上表通过标准人工判定。
- **工具调用合法率**：日志中 `▸` 工具卡片数量与失败/解析错误次数之比；Phase B 修复杂 JSON 由 `0003` 补丁覆盖。
- 完整 10 任务 × 3 轮的矩阵需要四家 Key 与更长时间，本次未执行。

## 补丁与可靠性改动

- `0003-tool-argument-repair.patch`：
  - `parse_tool_arguments` 增加 trailing comma、弯引号、外层引号包装的修复；
  - 工具解析失败的错误提示改为要求单个严格 JSON 对象，并允许改用纯文本回答。
- 新增单元测试：`oi-kit-provider-types` 的 `json::tests` 20 个通过（含 trailing comma、字符串内逗号保留、弯引号）。
- **未完成**：能力画像（原生/并行工具、思考字段、严格 JSON）与按模型降级尚未实现；需要四家模型实测数据后再设计，当前只提供解析失败时的恢复提示与纯文本回退建议。
