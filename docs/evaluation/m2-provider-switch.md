# M2 provider 切换与多 Key 验收记录

- 日期：2026-12-04
- 分支：`feat/m2d-provider-ui`
- 应用：RustCode（patched goose sidecar，含 0001–0003 补丁）
- 平台：Windows 11 Pro 26320

## 验收步骤与结果

1. **设置界面**：打开“设置”，Provider 下拉列出 DeepSeek、通义千问、智谱 GLM、Kimi、豆包；DeepSeek 显示“已配置”（沿用旧凭据 `deepseek.rustcode`），能力画像显示“原生工具：支持 / 并行工具：待验证 / 思考内容：支持 / 严格 JSON：待验证”。
2. **按厂商保存 Key**：选择“智谱 GLM”，输入 Key 并保存，Windows 凭据库出现 `glm.rustcode`；重启应用后 sidecar 注入 `ZHIPU_API_KEY`。
3. **会话内切换 provider**：新建会话，顶部厂商下拉从 DeepSeek 切到“智谱 GLM”，模型下拉与状态栏同步变为 `GLM-4.5`；再切回 DeepSeek，模型恢复 `deepseek-chat`。
4. **错误提示**：未配置 GLM Key 时切换返回 `Internal error`，错误横幅可见（先前只在 `status=error` 时显示，已修复为任何错误都展示）。
5. **E2E**：Playwright 7 个用例通过，其中新增“provider 切换后模型选项刷新”用例。

## 说明与限制

- GLM 账户余额为 0（code 1113），本次只验证切换与配置回填，没有发起 GLM 模型请求。
- Key 变更仍需重启应用（sidecar 启动时注入环境变量）。
- 能力画像目前只展示，不改变请求行为；按模型降级待四家模型实测后再设计。
- 日志与响应中未出现 Key；凭据按 provider 独立存储，互不复用。
