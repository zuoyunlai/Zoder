# 内置智能体后端评估计划

- 日期：2026-12-03
- 目的：在继续自研 M0 之前，用实测判断 aaif-goose/goose 能否作为底座，以及我们的差异化还剩下什么。
- 结论产出：一份评分和四条路线中的一条——定制发行版、Tauri 客户端接 ACP、上游贡献、独立自研。

## 1. 已知事实（文档与仓库）

- 项目：`aaif-goose/goose`，原名 `block/goose`，2026 年捐给 Linux Foundation 下的 Agentic AI Foundation，Apache-2.0。
- 规模：约 5.7 万星、6.7 千 fork；Rust workspace 约 9 个 crate，核心是 `goose`，另有 `goose-cli`、`goose-server`（Axum）、`goose-mcp`、`goose-acp`、`goose-sdk`、`goose-test`。
- 桌面端：TypeScript/Electron，支持 macOS、Linux、Windows；另有 CLI。
- 提供商：85+，包括 Anthropic、OpenAI、Gemini、OpenRouter、Bedrock，以及大量 OpenAI 兼容聚合商；支持自定义 OpenAI / Anthropic / Ollama 兼容提供商。
- 扩展：基于 MCP，内置 Developer、Computer Controller、Memory、Summon、Todo、Skills 等；支持任意 MCP 服务器。
- 权限：默认自主执行，可配置 permission mode 和工具权限。
- ACP：`goose serve` 在 `127.0.0.1:3284/acp` 暴露 HTTP/WebSocket，浏览器可用 `?token=`；也可用 stdio 的 `goose acp`。
- 定制发行版：可换品牌、预置提供商、打包扩展、改系统提示词、做自定义 UI；Apache-2.0 要求保留版权与修改声明，不能暗示官方背书。
- 官方文档自己写明：内置智能体后端重度依赖工具调用，目前与 Claude 4 配合最好，BFCL 可作为选模型参考。

## 2. 要回答的问题

1. 国产模型在内置智能体后端里的工具调用是否稳定？DeepSeek、通义、GLM、Kimi、豆包各自能到什么程度？
2. 内置智能体后端的桌面体验、中文输入、会话与 diff、权限审批是否满足目标用户？
3. ACP 是否稳定到可以让 Tauri/React 客户端直接复用内置智能体后端？
4. 定制发行版能改到什么程度，成本多大？
5. Claude 的技能、插件、hooks、命令格式，内置智能体后端能接多少？
6. 如果自研，我们的差异点是否足以抵消内置智能体后端的成熟度优势？

## 3. 测试矩阵

### 3.1 提供商接入

每家至少测两种接入方式中可用的一种：

| 厂商 | 接入方式 | 建议 base URL | 备注 |
|------|----------|---------------|------|
| DeepSeek | 自定义 OpenAI 兼容 | `https://api.deepseek.com/v1/chat/completions` | `deepseek-chat` 与 `deepseek-reasoner` 分开测；后者可能不支持工具 |
| 通义千问 | 自定义 OpenAI 兼容 | `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | `qwen-max` / `qwen-plus` |
| 智谱 GLM | 自定义 OpenAI 兼容，或 Z.AI Coding Plan | `https://open.bigmodel.cn/api/paas/v4/chat/completions` | Z.AI 的 Coding Plan 用 Anthropic 兼容端点，内置智能体后端有专门 provider |
| Kimi | 自定义 OpenAI 兼容 | `https://api.moonshot.cn/v1/chat/completions` | 测长上下文与工具调用 |
| 豆包 | 自定义 OpenAI 兼容 | `https://ark.cn-beijing.volces.com/api/v3/chat/completions` | 模型名是接入点 ID，不是模型名 |

自定义提供商 JSON 模板（Windows 路径：`%APPDATA%\Block\goose\config\custom_providers\`）：

```json
{
  "name": "deepseek",
  "engine": "openai",
  "display_name": "DeepSeek",
  "api_key_env": "DEEPSEEK_API_KEY",
  "base_url": "https://api.deepseek.com/v1/chat/completions",
  "models": [
    { "name": "deepseek-chat", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true
}
```

每家记录：是否连上、流式是否正常、工具调用是否出现、并行工具、思考内容、报错信息、首字延迟。

### 3.2 工具调用可靠性

用同一组 10 个任务，在每家模型上各跑 3 次：

1. 读一个文件并总结。
2. 用 grep 找到函数并修改。
3. 运行测试，修一个失败。
4. 跨文件重构。
5. 新增一个测试。
6. 命令失败后重试并恢复。
7. 挂一个本地 MCP 服务器并调用其工具。
8. 危险命令触发审批（`rm -rf` 临时目录）。
9. 恢复上次会话。
10. 长上下文（约 5 万字符）后继续任务。

记录指标：工具调用合法率、工具名正确率、任务成功率、平均轮数、人工干预次数、首字延迟、总耗时。

判定线：如果某家模型的工具调用合法率低于 90%，或 10 个任务成功率低于 6 个，就不适合作为编码模式默认模型。

### 3.3 桌面体验

安装桌面端后检查：首次配置、模型切换、项目目录选择、会话列表与恢复、流式输出、工具调用展示、diff 展示、审批弹窗、主题、中文输入法、启动时间、内存占用、崩溃恢复、日志位置。

重点看它是否已经解决了我们要做的“图形化 Claude Code”体验；如果已经足够好，自研 UI 的价值就只剩下 Tauri 性能和 Ztheme。

### 3.4 ACP 与双客户端

命令：

```bash
GOOSE_SERVER__SECRET_KEY='replace-with-a-long-random-secret' goose serve
```

端点：`http://127.0.0.1:3284/acp`；浏览器 WebSocket 用 `ws://127.0.0.1:3284/acp?token=<secret>`。

用 Node 22 + `@agentclientprotocol/sdk@1.5.0` 做一个最小客户端，验证：`initialize`、`session/new`、`session/prompt`、流式 `agent_message_chunk`、`tool_call`、`requestPermission`、`session/cancel`、`session/load`。

如果这些都能稳定工作，我们的 Tauri/React 客户端可以直接接 ACP，省掉整个 agent 内核和 provider 层。

### 3.5 定制发行版

按 `CUSTOM_DISTROS.md` 做一次最小定制：

1. fork 仓库。
2. 写 `init-config.yaml` 预置 provider 和 model。
3. 放一个自定义 provider JSON。
4. 打包一个本地 MCP 扩展。
5. 改桌面端品牌名、图标、系统提示词。
6. 在 Windows 上构建一次 Electron 安装包。
7. 记录构建时间、失败点、需要改的文件、许可证与商标注意事项。

### 3.6 Claude 生态兼容

检查内置智能体后端的 Skills 扩展是否能读取 `SKILL.md`、是否支持 Claude 的插件目录、hooks、`.claude/commands`、`CLAUDE.md`、`.mcp.json`。如果兼容度低，这正是我们做兼容层的差异点；如果兼容度高，我们在这块的投入要缩减。

### 3.7 性能与合规

记录冷启动、空闲内存、首字延迟、会话切换；确认遥测开关 `GOOSE_DISABLE_TELEMETRY=1`、密钥存储方式、许可证义务。

## 4. 评分表

| 维度 | 权重 | 评分 1–5 | 加权分 | 说明 |
|------|------|----------|--------|------|
| 国产模型工具调用可靠性 | 30% | | | 来自 3.2 |
| 桌面与中文体验 | 15% | | | 来自 3.3 |
| ACP 与双客户端 | 10% | | | 来自 3.4 |
| 扩展与 MCP 生态 | 10% | | | 来自 3.3、3.5 |
| 权限与安全 | 10% | | | 审批、权限模式、密钥 |
| 定制发行版与品牌 | 10% | | | 来自 3.5 |
| 构建与维护成本 | 10% | | | fork 同步、Electron 构建 |
| 性能 | 5% | | | 启动、内存 |

## 5. 路线判定

- **定制发行版**：总分 ≥ 4.0，且国产模型工具调用 ≥ 4。最快出产品，接受 Electron。
- **Tauri 客户端 + 内置智能体后端 ACP**：ACP ≥ 4，国产模型 ≥ 4，但桌面体验或品牌需要重做。保留我们的 Tauri、双客户端和主题。
- **上游贡献**：差距集中在 provider 适配和工具调用，而桌面与 ACP 都够用。把国产模型适配提给内置智能体后端，自己不做完整产品。
- **独立自研**：国产模型工具调用 < 3，或内置智能体后端的扩展/权限模型无法满足 Claude 兼容需求，或 Tauri + Ztheme + 中文体验是必须的差异点。

## 6. 执行顺序

1. 安装内置智能体后端 CLI 与桌面端。
2. 按 3.1 配好五家 provider，先跑通 DeepSeek。
3. 按 3.2 跑 10 个任务，先跑 DeepSeek 和 GLM，再补其余。
4. 按 3.3 做桌面体验检查。
5. 按 3.4 跑 ACP 最小客户端。
6. 按 3.5 做一次定制发行版构建。
7. 按 3.6 测 Claude 生态兼容。
8. 填评分表，开决策会。

## 7. 结果记录模板

每项记录：日期、内置智能体后端版本、操作系统、模型与接入方式、命令或步骤、结果、截图或日志路径、结论。

最终结论只写一句：选哪条路线，为什么，最大的风险是什么。

## 8. 对现有计划的影响

- M0 暂停，等评估结论。
- 如果选定制发行版或 ACP 路线，现有 M0 计划大部分作废，设计文档要改“架构”和“里程碑”。
- 如果选独立自研，M0 计划继续，但设计文档要补“与内置智能体后端的差异”一节，明确哪些能力不复刻。
- 无论哪条路线，`docs/compatibility/claude-code-compat.md` 仍然有效。
