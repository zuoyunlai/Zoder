# Hook 上下文与工具调用配对保护

- ID：`hook-context-ordering`
- 状态：已实现
- 关联计划：无
- 关联任务：`docs/specs/hook-context-ordering/TASKS.md`

## 意图

恢复等待工具确认的会话时，SessionStart hook 注入的附加上下文不得破坏工具调用与结果的配对，避免严格 OpenAI 兼容 provider 返回 400。

## 目标

- 恢复会话触发 SessionStart hook 时，若该会话仍有未完成的工具确认，不向会话注入 hook 上下文。
- OpenAI 兼容格式化输出中，工具调用与其结果保持相邻；历史中已夹入的非工具用户消息被移到对应工具结果之后。
- 正常会话恢复与已配对历史的输出顺序不变。

## 非目标

- 不改变 hook 的 matcher、事件或权限语义。
- 不修改工具审批状态机与持久化 schema。
- 不重排非 OpenAI 兼容 provider 的原生消息格式。
- 不主动改写数据库中的历史会话记录。

## 功能需求

- **FR-001**：客户端加载既有会话触发 SessionStart resume hook 时，若会话存在未完成的工具确认（待回答确认请求或已保存但未应用的确认响应），不得向会话注入 hook 上下文消息。
- **FR-002**：OpenAI 兼容消息格式化必须保证 assistant 的 `tool_calls` 与其对应 `tool` 结果消息之间不夹带用户消息；若历史中已有夹在工具调用与结果之间的用户消息，格式化输出必须把该消息移到对应工具结果之后。
- **FR-003**：上述保护不得影响正常会话恢复时的 hook 上下文注入，也不得改变已完整配对的工具调用与结果顺序。
- **NFR-001**：不新增运行时依赖，不改变 hook 安全边界或工具审批行为。

## 验收标准

- **AC-001**（FR-001）：存在待确认工具调用时调用 `emit_session_resume`，会话不新增 `Hook additional context` 消息且不执行 resume hook；确认完成后再恢复会话，hook 上下文正常注入。
- **AC-002**（FR-002）：构造 `assistant(tool_calls a,b) → user(hook) → tool(a) → tool(b)` 历史，OpenAI 格式化输出顺序为 `assistant → tool(a) → tool(b) → user`。
- **AC-003**（FR-003）：已配对的工具调用/结果历史与正常恢复路径输出不变，hooks 仍按原 matcher 触发。
- **AC-004**（NFR-001）：变更未新增运行时依赖，既有 hook 与工具审批测试保持通过。

## 成功标准

- **SC-001**：新增自动化测试不少于 3 条（恢复保护、格式化重排、正常路径），全部通过。
- **SC-002**：新增运行时依赖 0 个。

## 不变量

- hook 上下文消息仍仅对 agent 可见。
- 会话历史不在格式化阶段被持久化改写。
- provider 配置文件格式不变。

## 假设

- 待确认状态以会话当前 turn 中的 `ToolConfirmation` 请求与确认响应判断。
- 修复覆盖使用 OpenAI 兼容消息格式的 provider。
