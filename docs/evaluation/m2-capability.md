# M2 能力画像与降级验收记录

- 日期：2026-12-04
- 分支：`feat/m2e-capability`
- 应用：RustCode（patched goose sidecar，含 0001–0004 补丁）
- 平台：Windows 11 Pro 26320

## 目标

不同国产模型对工具调用的稳定性差异明显。本阶段让 sidecar 按模型读取能力画像，向系统提示注入可靠性约束；并在连续解析失败时主动降级为纯文本回答，避免模型反复输出坏 JSON。

## 实现

### 1. 能力画像文件

`apps/desktop/src-tauri/src/goose.rs` 在隔离配置目录 `%LOCALAPPDATA%\RustCode\goose-home\Block\goose\config\capabilities.json` 写入默认画像（仅在文件不存在时写入，用户可自行修改）：

| 模型 | 严格 JSON | 每轮单工具 | 纯文本兜底 |
|------|-----------|------------|------------|
| deepseek-chat / deepseek-reasoner | 是 | 否 | 是 |
| qwen-max / qwen-plus | 是 | 是 | 是 |
| glm-4.5 / glm-4-plus | 是 | 是 | 是 |
| kimi-k2-0711-preview / moonshot-v1-128k | 是 | 是 | 是 |
| ep-xxxxxxxx（豆包接入点） | 是 | 是 | 是 |

画像结构支持 `*` 通配项；未命中且无通配项的模型不注入任何提示。

### 2. 注入系统提示（patch 0004）

`tool_capabilities.rs` 读取画像并拼接约束文本，`reply_parts.rs::prepare_tools_for_provider` 在原生工具与 toolshim 两条路径都把约束追加到系统提示：

- 严格 JSON：参数必须是单个符合 schema 的 JSON 对象，禁止 markdown 围栏、注释、尾随逗号；
- 每轮单工具：一次只调用一个工具，拿到结果后再继续；
- 纯文本兜底：工具连续失败两次后停止调用工具，改用纯文本说明结果。

### 3. 解析失败升级

`ops_toolcalling.rs` 统计最近连续的参数解析失败（遇到非解析错误结果或新的用户文本即停止计数）。第 1–2 次返回可修复提示；第 3 次起返回升级提示，要求模型停止调用工具、用纯文本说明剩余工作并询问用户如何继续。

## 验证

- `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`：10 passed，含 `capabilities.json` 内容与幂等写入断言；
- `scripts/test-goose-patches.ps1`：95 个用例全部通过，其中新增 `tool_capabilities::tests` 3 个、`ops_toolcalling::tests` 2 个；
- `scripts/build-goose.ps1`：0001–0004 顺序应用，release sidecar 构建成功并输出 `1.61.1`。

## 限制

- 能力画像目前是**提示级约束**，不是协议级强制；模型仍可能违反。
- GLM 账户余额为 0，Kimi / 通义 / 豆包尚无 Key，因此本轮只做了单元与构建验证，未对真实模型做行为对比。
- 画像变更需重启 sidecar（启动时读取）；应用不会覆盖用户修改过的 `capabilities.json`。
