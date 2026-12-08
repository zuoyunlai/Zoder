# 技能编辑器“测试触发”（2026-12-08）

## 背景与意图

技能编辑器目前只有静态校验：描述是否有触发条件、正文预算、工具名是否具体。这些规则能挡住明显问题，但回答不了“模型真的会在写代码前加载这个技能吗”。评测脚本已经证明：技能列表不足以让弱模型稳定加载，必须实测。

本功能在编辑器里增加“测试触发”：用当前草稿技能跑一次真实会话，显示技能是否加载、加载时机。

## 目标

- 不保存草稿也能测试当前内容。
- 使用应用当前的 provider / 模型与真实引擎，而不是另起一套推测。
- 隔离运行：禁用用户全局技能，不写入用户会话列表，不污染工作区。
- 结果给出三档结论：写代码前加载、写代码后加载、未加载；超时或错误单独显示。
- 测试提示词可在发起前编辑，默认给一个通用任务。

## 非目标

- 不做批量矩阵或跨模型对比（那是评测脚本的职责）。
- 不自动修改技能描述或给出“优化后”的文本。
- 不测试已保存技能的历史版本；只测试编辑器当前草稿。

## 方案

采用独立探测引擎：

1. Rust 用现有 secret broker 和临时 home 启动第二个 sidecar，设置 `GOOSE_DISABLE_GLOBAL_SKILLS=1`。
2. 临时工作区写入草稿技能 `.agents/skills/<name>/SKILL.md`；配置复制当前应用的 `config.yaml`、`custom_providers/`、`capabilities.json` 和 `AGENTS.md`。
3. 探测引擎通过单独的 `AcpProxy` 暴露 ticket，UI 用现有 `AcpClient` 连接。
4. UI 创建一次性会话、发送提示词，监听 `session/update` 中的 `load_skill` 与首个代码工具调用，得出 verdict。
5. 结束或取消时停止进程、关闭代理并删除临时目录。

不采用“主引擎隐藏会话”：goose 没有临时会话概念，测试会永久留在会话列表里；也不做纯静态判断，因为它无法验证真实触发。

## 设计

### Rust

新增 `apps/desktop/src-tauri/src/skill_probe.rs`，命令注册在 `main.rs`：

- `start_skill_probe(request) -> ProbeSession`
  - `request`: `{ name, description, content, prompt }`
  - 生成 `probe_id`；在 `home/probes/<id>` 下创建 `goose-home` 与 `workspace`。
  - `prepare_goose_home(temp_root)` 后覆盖应用配置：`config.yaml`、`custom_providers/`、`capabilities.json`、`AGENTS.md`（若应用禁用了 bootstrap，则删除）。
  - 写入草稿技能；名称过滤为安全目录名。
  - 启动引擎：复用 `configure_goose_command`，额外设置 `GOOSE_DISABLE_GLOBAL_SKILLS=1`，port 0；用 `find_listening_ports` + `/ready` 找端口。
  - 为探测引擎启动独立 `AcpProxy`，返回 `{ probeId, acpUrl: ws://127.0.0.1:<proxyPort>/acp?token=<ticket>, cwd, timeoutSecs }`。
  - 最多同时 2 个探测；超出返回明确错误。
- `stop_skill_probe(probeId)`
  - 终止子进程、丢弃代理、删除临时目录；未知 id 不报错。
- 应用退出时停止所有探测。
- 临时目录在启动时清理超过 24 小时的残留。

### UI

`SkillSettings` 编辑器增加“测试触发”区域：

- 一个可编辑的“测试提示词”输入，默认：`帮我实现一个新功能：给设置页增加一个导出按钮，直接开始写。`
- “开始测试”按钮：调用 `start_skill_probe`，用返回的 `acpUrl` 建立 `AcpClient`，`initialize` → `newSession(cwd)` → `onSessionUpdate` 监听 → `prompt(sessionId, prompt)`。
- 判定：
  - 见到 `load_skill` 且 name 等于草稿名，且此前没有写文件/编辑类工具 → **写代码前加载**。
  - 见到 `load_skill` 但之前已有写文件/编辑 → **写代码后加载**。
  - 没有 `load_skill` → **未加载**。
  - 超过 `timeoutSecs` 或 ACP 错误 → **超时 / 失败**，显示错误摘要。
- 运行中显示进度并禁用按钮；可取消，取消后调用 `stop_skill_probe`。
- 组件卸载或草稿切换时停止探测。
- 用户可见文案全部走 i18n，中英文成对。

### 安全与边界

- 探测引擎只绑定 `127.0.0.1`，UI 只拿到代理 ticket，不拿 sidecar secret。
- 草稿内容只写入应用数据目录下的临时目录，测试结束删除。
- 不使用用户工作区，不写 `.agents/skills`，不修改真实账本或会话。
- 探测引擎不加载用户 MCP、hooks、全局技能；只保留 provider 配置与技能 bootstrap。

## 验证

- Rust：`skill_probe` 的纯函数测试（目录布局、技能文件、bootstrap 复制/删除、名称过滤、24 小时清理）；`cargo fmt` + clippy + 全量测试。
- UI：`SkillSettings.test.tsx` 覆盖开始测试、三种 verdict、超时/错误、取消与卸载清理；全量 UI 测试与构建。
- 端到端：手动用内置 `brainstorm` 草稿与默认提示词跑一次，确认返回“写代码前加载”。
- 收尾：`scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`。

## 留给实现者的决定

- verdict 的具体文案和颜色。
- 默认提示词可按产品语气微调，不改变调用协议。
- 探测超时默认 60 秒；可在协议里调整。
