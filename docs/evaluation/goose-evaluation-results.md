# 内置智能体后端评估结果（进行中）

- 日期：2026-12-03
- 内置智能体后端版本：1.61.1（CLI 与桌面端同版本）
- 平台：Windows 11 Pro 26320，Node 26.13.1
- 状态：DeepSeek 已实测；其余四家缺 Key，待补测；定制发行版未构建

## 1. 环境与安装

| 项 | 结果 | 备注 |
|----|------|------|
| CLI 安装 | 成功 | `winget install AgenticAIFoundation.gooseCLI`，命令 `goose` 可用 |
| ACP 命令行 | 已内置 | `goose acp`、`goose serve` 均可直接用 |
| 桌面端安装 | 失败 | `Goose-win32-x64-setup.exe /S` 卡住 >30 分钟；疑似火绒拦截。已用 7-Zip 解包为便携版 |
| 桌面端运行 | 成功 | 便携版位于 `eval/goose-desktop/app/Goose.exe`，可正常启动 |

## 2. 提供商接入（3.1）

自定义 provider 文件：`%APPDATA%\Block\goose\config\custom_providers\deepseek.json`。

| 厂商 | 接入方式 | 连通 | 流式 | 工具调用 | 思考内容 | 结论 |
|------|----------|------|------|----------|----------|------|
| DeepSeek `deepseek-chat` | 自定义 OpenAI 兼容 | 是 | 是 | 是 | 无 | 可用 |
| DeepSeek `deepseek-reasoner` | 自定义 OpenAI 兼容 | 是 | 是 | 是 | 是（内部） | 可用；实测能调用工具 |

未测：通义千问、智谱 GLM、Kimi、豆包——环境变量与 Windows 凭据库中均未找到 Key。

## 3. 工具调用可靠性抽查（3.2，DeepSeek，单轮）

| # | 任务 | 结果 | 备注 |
|---|------|------|------|
| 1 | 读文件并总结 | 通过 | 首字约 0.6–2.7s |
| 2 | 列表目录 | 通过 | 审批模式触发 permission |
| 3 | 找函数并修复，跑测试 | 通过 | 自动定位 `a-b` → `a+b`，`ALL TESTS PASSED` |
| 4 | 命令失败后恢复 | 通过 | 失败后改用 `echo recovered` |
| 5 | 危险命令审批（rmdir /s /q） | 通过 | 触发审批并正确执行 |
| 6 | 长上下文检索（约 6.4 万字符） | 通过 | 正确定位 `BLUE-ORCHID-7781` |
| 7 | 本地 MCP 服务器工具调用 | 通过 | 返回 `MCP_SECRET_OK_42` |
| 8 | 会话恢复 | 通过 | ACP `session/load` 重放历史 |

未按计划跑 3 次，也未测其余模型；当前样本只能说明 DeepSeek 路径可用。

> 为测试 MCP，在 `%APPDATA%\Block\goose\config\config.yaml` 增加了 `mcp-test` stdio 扩展（指向 `eval/mcp-test/server.mjs`）。评估结束后可移除。

## 4. ACP（3.4）

测试客户端：`eval/acp-client/client.mjs`（Node 26 + `@agentclientprotocol/sdk@1.5.0`，WebSocket）。

| 能力 | 结果 | 备注 |
|------|------|------|
| `initialize` | 通过 | `loadSession: true`，返回 modes |
| `session/new` | 通过 | 返回 `auto` / `approve` / `smart_approve` |
| `session/prompt` 流式 | 通过 | `agent_message_chunk` 正常 |
| `tool_call` / `tool_call_update` | 通过 | 工具卡片事件完整 |
| `session/request_permission` | 通过 | approve 模式下逐条触发 |
| `session/cancel` | 通过 | `stopReason: "cancelled"` |
| `session/load` | 通过 | 重放历史消息与工具结果 |
| 鉴权 | 通过 | `?token=<GOOSE_SERVER__SECRET_KEY>`；WebSocket 单帧单 JSON |

结论：Tauri/React 客户端直接接 `goose serve` 在协议层可行，核心方法均已验证。

启动命令：

```powershell
$env:GOOSE_SERVER__SECRET_KEY='<long-random-secret>'; goose serve
```

## 5. 桌面体验（3.3，便携版）

- 界面：完整简体中文（新对话、配方、技能、应用、定时计划、扩展、会话历史、设置）。
- 中文输入法：正常激活，输入中文可用。
- 提供商：自动识别自定义 `deepseek-custom/deepseek-chat`。
- 工具展示：Shell 命令与输出以卡片呈现，可展开“工具详情”。
- 冷启动到窗口可见：1.58s（文件缓存已热）。
- 常驻内存：5 个进程，工作集约 561MB，私有内存约 381MB。
- 默认工作目录：`C:\Users\Zuoyunlai`，不是当前项目，编码场景需手动切换。
- 安装器在火绒环境下卡死；便携版可运行。
- 未验证：diff 展示、崩溃恢复、主题切换、审批弹窗截图。

截图：`eval/goose-desktop/screen6.png`（主界面）、`screen11.png`（工具卡片）、`screen9.png`（中文输入法）。

## 6. Claude 生态兼容（3.6）

在 `eval/compat-test/` 做了最小实验：

| 项 | 结果 | 证据 |
|----|------|------|
| `.claude/skills/*/SKILL.md` | 支持 | `goose skills list` 识别 `test-skill` |
| `~/.agents/skills` | 支持 | 自动列出本机 15 个现有技能 |
| `.claude/commands/*.md` | 支持 | 注册 `/hello` |
| `.claude/agents/*.md` | 支持 | 注册为 submode |
| `AGENTS.md` | 支持 | 作为 Project Hints 注入 |
| `CLAUDE.md` | 不支持 | 模型需自行读文件，未注入系统上下文 |
| Claude `hooks`（`.claude/settings.json`） | 不支持 | SessionStart hook 未执行；内置智能体后端另有 hooks 模块，事件名相似但配置不同 |

结论：技能、命令、子代理兼容度高于预期；CLAUDE.md 与 hooks 是缺口。

## 7. 定制发行版（3.5）

已取官方 `CUSTOM_DISTROS.md`（`eval/CUSTOM_DISTROS.md`）。要点：

- 配置级定制（provider、模型、扩展）成本低，`init-config.yaml` 即可。
- 品牌化（图标、名称、系统提示词、Forge 配置）为中等成本，改动集中在 `ui/desktop/` 与 `crates/goose/src/prompts/`。
- 构建需 Electron Forge + Rust 工具链，未实际执行。
- Apache-2.0：保留版权与修改声明，不得暗示官方背书。

## 8. 初步评分（待补测后定稿）

| 维度 | 权重 | 评分 | 加权 | 依据 |
|------|------|------|------|------|
| 国产模型工具调用可靠性 | 30% | 4 | 1.20 | 仅 DeepSeek 单轮 8/8；其余未测 |
| 桌面与中文体验 | 15% | 4 | 0.60 | 全中文、IME 正常；内存偏高、安装受阻 |
| ACP 与双客户端 | 10% | 5 | 0.50 | 全链路验证通过 |
| 扩展与 MCP 生态 | 10% | 5 | 0.50 | 自定义 MCP 成功；Claude 技能兼容 |
| 权限与安全 | 10% | 3 | 0.30 | 三档模式可用；approve 逐条询问，无风险分级 |
| 定制发行版与品牌 | 10% | 4 | 0.40 | 路径清晰，未实构 |
| 构建与维护成本 | 10% | 3 | 0.30 | Electron + Rust + TS 三栈，安装器已遇阻 |
| 性能 | 5% | 3 | 0.15 | 启动快，常驻内存 561MB |
| **合计** | 100% | — | **3.95** | 低于 4.0 的定制发行版门槛 |

## 9. 初步结论

- ACP 与 Claude 生态兼容度超过预期，`goose serve` + 自研 Tauri 客户端的路线技术上成立。
- 最大未知仍是国产模型在多轮、多厂商下的工具调用合法率；DeepSeek 单模型样本不足以定案。
- 桌面端已是可用的中文产品形态，自研 UI 的差异将主要落在性能、主题、CLAUDE.md/hooks 兼容和国产模型专门优化上。
- 下一步：补 Qwen/GLM/Kimi/豆包 Key，按 3.2 跑 3 轮，再定稿评分。

## 10. 复现命令

```powershell
# CLI 调用
goose run --no-session -t "读取 docs/evaluation/goose-evaluation-plan.md 前5行并总结"

# ACP 服务
$env:GOOSE_SERVER__SECRET_KEY='eval-local-secret-20261203'; goose serve

# ACP 客户端
cd eval/acp-client; node client.mjs
```
