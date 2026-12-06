# 会话分支设计

- 日期：2026-12-06
- 状态：设计待批准
- 范围：Zoder 桌面端 + 内置智能体后端（goose fork，补丁 0047）

## 意图

让用户从任意一条消息分叉出一段新会话，保留原来的对话，在分支里尝试不同的问法、
模型或工具路径。分支之间可以切换，原会话不受影响。参考 atomr-agents 的
checkpoint fork：状态可复制、可分叉、可回放。

## 目标

- 从任意 **用户或助手消息** 分叉；分支包含所选消息及其之前的全部消息。
- 新会话继承源会话的工作区、provider、模型、模式、项目归属。
- 新会话写入 `parent_session_id`，能看出「分支自哪个会话」。
- 聊天头部显示分支关系与同父分支，可一键切换。
- 分叉不触发模型调用、不重放工具；只复制已持久化的消息。
- 源会话完全不变。

## 非目标（首版）

- 并排对比两个分支（第二阶段）。
- 合并分支、跨分支 diff。
- 在流式生成中分叉（UI 禁用；只复制已落库消息）。
- 复制 usage ledger、扩展私有数据、定时任务或配方关联。
- 删除父会话时级联删除子分支。

## 约束

- 会话由 goose 的 SQLite 管理，UI 只通过 ACP 操作；Tauri 端不直接写库。
- `sessions` 表已有 `parent_session_id`，`messages` 表有稳定的 `message_id`。
- 已有 `truncate_conversation_from_message` 可参考；没有 fork/复制 API。
- 分叉必须在一个事务里完成，避免半成品会话。
- 分支名要稳定，不能被自动命名覆盖。

## 方案对比

1. **Sidecar 原生 fork（选用）**：新增 ACP 自定义请求，在 sidecar 事务里复制会话
   前缀并写父关系。可靠、跨设备一致，代价是一个新补丁。
2. **Tauri 直接复制 SQLite 行**：不改 sidecar，但与运行中的 goose 抢库、绕过内存
   缓存，schema 变更即坏。否决。
3. **UI 重放前缀消息**：新会话里逐条重发，会触发模型调用和工具执行，语义与成本
   都不对。否决。

## 设计

### 1. Sidecar fork RPC（补丁 0047）

请求：

```
_goose/unstable/session/conversation/fork
{ "sessionId": "...", "messageId": "..." }
```

响应：

```json
{ "sessionId": "...", "name": "...", "parentSessionId": "..." }
```

实现位置：

- `goose-acp-types/src/custom_requests.rs`：`ForkSessionRequest` / `ForkSessionResponse`。
- `acp/server/custom_dispatch.rs`：注册并分发。
- `acp/server/manage_sessions.rs`：`on_fork_session`，校验参数、调用 session manager。
- `session/session_manager.rs`：`fork_conversation(source_id, message_id) -> Session`，
  在一个 SQLite 事务里：
  1. 读取源会话（含消息）；按 `message_id` 找到目标消息；找不到返回
     `resource_not_found`。
  2. 生成新会话 ID；复制 `working_dir`、`session_type=User`、`goose_mode`、
     `provider_name`、`model_config`、`project_id`。
  3. 写入 `parent_session_id = source_id`；`user_set_name = true`；
     名称 = `"{源名称} · 分支 {N}"`，N 为已有同父子会话数 + 1。
  4. 按顺序复制从第一条到目标消息（含）的 `messages` 行，保留 `message_id`、
     `role`、`content_json`、`created_timestamp`、`metadata_json`。
  5. 不复制 usage ledger、schedule/recipe 关联、扩展私有数据。
- 校验：空 `sessionId`/`messageId` 返回 `invalid_params`；源会话或消息不存在返回
  `resource_not_found`。
- 并发：RPC 只读已落库的消息；UI 在生成中禁用分叉。首版 sidecar 不额外做运行中
  检测。

### 2. 会话列表暴露父关系

`session/list` 的每个 `SessionInfo` 增加 `_meta.parentSessionId`（有值时）。
UI 的会话模型读取该字段，客户端计算父/子/兄弟关系，不新增数据库表。

### 3. UI

- `ui/src/acp/connection.ts`：`forkSession(sessionId, messageId)`，调用上面的自定义
  请求。
- `ui/src/state/store.ts`：
  - `forkFromMessage(messageId)`：当前会话流式/忙碌时直接返回；
  - 调用 fork，随后 `loadSessions` 并打开新会话；
  - 失败显示 toast。
- 消息操作：用户消息和助手消息增加「分支」按钮（工具/思考消息不显示）；生成中禁用。
- 聊天头部：新增 `SessionBranchChip`（与 git `BranchChip` 区分）：
  - 显示「分支自 {父名称}」；
  - 同父分支下拉，点击切换；
  - 父会话已删除时只显示「分支」标签。
- 会话列表：有子分支的会话行显示分支图标/数量（由 `parentSessionId` 计算）。
- i18n：新增「分支」「分支自 {name}」「已创建分支」「当前会话正在生成，暂不能分支」
  等中英文文案。

### 4. 命名与删除

- 分支名在创建时固定，`user_set_name=true`，避免自动命名改写。
- 删除父会话不删除子分支；子分支保留 `parent_session_id`，头部退化为「分支」标签。
- 删除分支即普通会话删除。

### 5. 错误与边界

- 会话不存在 / 消息不存在 / 参数为空：ACP 错误，UI toast。
- 生成中：UI 禁用，不发起 RPC。
- 分支源消息是助手回复：包含该回复，可继续追问；是用户消息：包含该提示，可继续
  或后续做「编辑并重发」。
- 复制工具调用/附件消息时按原 `content_json` 原样复制。

### 6. 测试

Sidecar：

- 从首条、中间、末条消息分叉；消息数量与 `message_id` 一致；
- `parent_session_id`、名称、provider/model/mode/working_dir 正确；
- 源会话消息数和内容不变；
- 空参数、未知会话、未知消息返回预期错误；
- 事务失败不留下半成品会话（可用无效消息 id 触发）。

UI：

- store 的单测：fork 调用参数、成功后刷新并切换、失败 toast、生成中拒绝；
- 消息操作单测：用户/助手消息有「分支」，工具/思考没有，生成中禁用；
- `SessionBranchChip` 单测：父/兄弟渲染与切换；
- e2e（fake-agent 增加 fork 方法与带 `_meta.parentSessionId` 的列表）：
  从一条用户消息分叉，新会话显示前缀消息，分支 chip 能切回原会话。

### 7. 分期

- 第一阶段（本次）：sidecar fork RPC + 列表父字段 + UI 分叉/切换 + 测试。
- 第二阶段：并排对比（双 transcript、独立滚动/同步）、分支删除确认、分支树视图。

## 留给实现者的决定

- 分支名里的 N 用同父计数还是时间戳（若并发创建，计数可能重复；可在事务内计算）。
- 是否把 `extension_data` 复制到新会话（首版不复制，按会话隔离）。
- e2e fake-agent 的 fork 返回数据细节。
