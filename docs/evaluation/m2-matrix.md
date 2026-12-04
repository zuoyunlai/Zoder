# M2 Phase B 评测记录

- 日期：2026-12-04
- Fork：内置智能体后端 `v1.61.1` + `patches/goose/0001..0009`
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
| MiniMax | MiniMax-M4 | ✅ | ✅ | ✅ | 3/3；桌面端 approve 模式手动批准 `node`；会话 `20261204_52` |
| 通义千问 | qwen-max | — | — | — | SKIP：缺 `DASHSCOPE_API_KEY` |
| 智谱 GLM | glm-4.5 | ⚠️ | ⚠️ | ⚠️ | Key 有效（bigmodel 与 Z.AI 均识别），但账户余额/资源包为 0（code 1113，重试仍 429） |
| Kimi | kimi-k2-0711-preview | — | — | — | SKIP：缺 `MOONSHOT_API_KEY` |
| 豆包 | ep-xxxxxxxx | — | — | — | SKIP：缺 `ARK_API_KEY`，且需替换接入点 ID |

DeepSeek 三项均一次通过：read 正确总结中文 README；edit 将 `a - b` 改为 `a + b` 并跑出 `ALL TESTS PASSED`；recover 失败后改用 `echo recovered`。日志中未出现工具解析错误。

### MiniMax 桌面端验收（2026-12-04）

- 方式：RustCode release 应用，`rustcode-minimax` / `MiniMax-M4`，工作区 `.build/eval-tasks`；
- 会话：`20261204_52`；
- read：`Get-Content README.md -TotalCount 10` 读取成功，总结覆盖 README 主要内容；
- edit：`node calc.test.js` 先被命令策略以 `rule: node` 拒绝（`auto` 模式无法弹审批）；切到 `approve` 模式批准后输出 `ALL TESTS PASSED`，`calc.js` 的 `add` 由 `a - b` 修复为 `a + b`，diff 正常展示；
- recover：`not-a-real-command-xyz` 退出码 1，随后 `echo recovered` 输出 `recovered`；
- 说明：`auto` 模式遇到 `prompt` 级规则会直接拒绝，shell 类任务需使用 `approve` 模式。

## 指标说明

- **任务成功率**：按上表通过标准人工判定。
- **工具调用合法率**：日志中 `▸` 工具卡片数量与失败/解析错误次数之比；Phase B 修复杂 JSON 由 `0003` 补丁覆盖。
- 完整 10 任务 × 3 轮的矩阵需要四家 Key 与更长时间，本次未执行。

## 补丁与可靠性改动

- `0003-tool-argument-repair.patch`：
  - `parse_tool_arguments` 增加 trailing comma、弯引号、外层引号包装的修复；
  - 工具解析失败的错误提示改为要求单个严格 JSON 对象，并允许改用纯文本回答。
- 新增单元测试：`oi-kit-provider-types` 的 `json::tests` 20 个通过（含 trailing comma、字符串内逗号保留、弯引号）。
- `0004-capability-fallback.patch`：能力画像与连续解析失败升级，见 `m2-capability.md`。
- `0005-acp-tauri-origin.patch`：允许 Tauri WebView 的 `http://tauri.localhost` Origin 连接 ACP WebSocket（standalone release 必需）。
- 后续补丁：`0006` 命令策略、`0007` provider 可靠性、`0008` 审批重放、`0009` Claude hooks，详见 `patches/goose/README.md`。
- 能力画像（原生/并行工具、思考字段、严格 JSON）与按模型降级已在 `0004` 实现；真实模型行为对比目前覆盖 DeepSeek 与 MiniMax-M4。
