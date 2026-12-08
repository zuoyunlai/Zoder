# 本地控制事件流

- ID：`local-control-events`
- 状态：已实现
- 关联计划：无
- 关联任务：`docs/specs/local-control-events/TASKS.md`（可选）

## 目标

让本机自动化客户端通过本地控制轮询智能体的回合与工具事件，而不需要读取 UI 或会话文件。

- `events.poll` 按序号返回回合、工具与错误事件。
- 事件带 schema、序号、会话、时间与脱敏后的数据。
- 支持按会话过滤、限制返回数量，并在缓冲溢出时要求重新同步。
- UI 在回合开始/结束、工具开始/结束与流式中断时发布事件。
- `zoderctl.ps1 events` 可轮询并按行输出 JSON。

## 非目标

- 不向浏览器 UI 回放事件来修补消息。
- 不做跨设备同步或事件持久化；只保留内存中的最近事件。
- 不保证断线期间事件不丢失；客户端需要处理 `resync`。
- 不把 goose token、配对 token 或其他密钥写入事件。

## 功能需求

- **FR-001**：`events.poll` 必须接受可选的 `after`、`session`、`limit`，返回 `schema`、当前 `seq`、`events` 与 `resync`。
- **FR-002**：每条事件必须包含 `seq`、`schema`、`type`、`sessionId`、`at` 与 `data`；空数据可省略。
- **FR-003**：事件类型必须限定为 `turn.start`、`turn.end`、`tool.start`、`tool.end`、`error`；未知类型必须拒绝。
- **FR-004**：事件日志必须是有界环形缓冲（默认 2000 条）；客户端请求已被淘汰的序号时必须返回 `resync: true`。
- **FR-005**：事件 `data` 必须按现有脱敏规则递归脱敏，且序列化后不超过 4096 字节；超限必须拒绝发布。
- **FR-006**：UI 必须在回合开始/结束、工具开始/结束与流式中断时发布对应事件。
- **FR-007**：只读模式必须允许 `events.poll`；按 group 过滤时，未启用的 group 必须返回 `-32002`。
- **FR-008**：`zoderctl.ps1 events [--session <id>] [--after <seq>]` 必须持续轮询并按行输出 JSON；收到 `resync` 时提示并从当前 `seq` 继续。
- **NFR-001**：事件发布必须异步且失败静默，不得阻塞或打断聊天。
- **NFR-002**：事件数据不得包含密钥、token 或未脱敏的用户输入；脱敏必须复用 `redaction.rs`。

## 验收标准

- **AC-001**（FR-001, FR-002）：不带 `after` 时返回 hello（空事件、当前 seq、`resync: false`）；带 `after` 时返回后续事件。
- **AC-002**（FR-003）：`turn.start` / `tool.start` / `turn.end` 可按序号回放；未知类型返回错误。
- **AC-003**（FR-004）：容量为 2 时写入 3 条，`after: 0` 返回 `resync: true`；`after: 2` 返回第 3 条。
- **AC-004**（FR-005, NFR-002）：含测试密钥的 data 被脱敏；4096 字节的 data 被拒绝。
- **AC-005**（FR-006）：store 在工具开始/结束、回合开始/结束与流式中断时调用发布函数。
- **AC-006**（FR-007）：只读模式可轮询事件；group 不含 `events` 时返回 `-32002`。
- **AC-007**（FR-008）：`zoderctl events` 能按会话与 after 轮询并输出 JSON 行。
- **AC-008**（NFR-001）：发布失败不改变聊天状态或抛出到 UI。

## 成功标准

- **SC-001**：5 类事件全部可发布、回放与过滤；未知类型拒绝率 100%。
- **SC-002**：环形缓冲溢出时 100% 返回 `resync: true`，不返回已淘汰序号的事件。
- **SC-003**：事件数据序列化上限 4096 字节；超限写入失败率为 100%。
- **SC-004**：Rust、前端、`zoderctl` 与完整 presubmit 共 4 类验证覆盖上述路径。

## 不变量

- 事件只在内存中保留，不落盘、不进入会话记录。
- 发布是尽力而为；本地控制关闭或调用失败不影响聊天。
- 事件数据必须经过脱敏；不得包含 goose token、配对 token 或密钥。
- `events.poll` 在只读模式可用，但仍受 group 过滤。

## 假设

- 自动化客户端按 `seq` 轮询；断线或溢出后接受 `resync` 并从当前 `seq` 继续。
- 事件 schema 为 1；新增字段不改变 schema，删除或改义才升级。
- 事件时间使用 Unix 毫秒。
