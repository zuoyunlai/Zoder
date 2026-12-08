# 本地控制事件流 — Tech

- 关联 `PRODUCT.md`：`docs/specs/local-control-events/PRODUCT.md`

## 现状代码

- `apps/desktop/src-tauri/src/local_control.rs`：`EventLog` 环形缓冲、`events.poll`、`prepare_event_data`、`redact_value`、`local_control_publish`。
- `apps/desktop/src-tauri/src/main.rs`：注册 `local_control_publish` 命令。
- `ui/src/localEvents.ts`：`publishLocalEvent` 通过 Tauri 调用发布命令，失败静默。
- `ui/src/state/store.ts`：在工具开始/结束、回合开始/结束与流式中断时发布事件。
- `scripts/zoderctl.ps1`：`events` 子命令轮询 `events.poll` 并输出 JSON 行。

## 方案要点

- `EventLog` 使用 `VecDeque` 保存最近 2000 条事件，`next_seq` 单调递增；溢出时淘汰最旧事件。
- `poll` 根据 `after` 计算是否发生溢出：请求序号早于最旧事件时返回 `resync: true`，客户端从当前 `seq` 重新同步。
- 事件数据在入队前递归脱敏并检查 4096 字节上限；超过上限直接拒绝。
- `local_control_publish` 是 Tauri 命令，前端通过 `publishLocalEvent` 调用；失败不抛出到聊天。
- `events.poll` 走本地控制方法表，因此自动继承只读模式与 group 过滤。
- `zoderctl events` 持续轮询，收到 `resync` 时在 stderr 提示并从当前 `seq` 继续。

## 宪法检查

- [x] I. 规格先行：本规格记录事件流 API 与发布行为。
- [x] II. 验证门禁：Rust 单测、前端单测、`zoderctl` 解析与完整 presubmit 覆盖。
- [x] III. 安全边界：事件数据递归脱敏；不写 token；本地控制仅监听回环。
- [x] IV. 补丁与依赖：无 goose 补丁、无新增依赖。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：事件流不新增用户可见 UI；错误与提示走现有日志/CLI。
- [x] VII. 简单优先与可回滚：内存环形缓冲 + 尽力发布；移除 `events.poll` 与发布调用即可回滚。

**结论**：无违反。

## 风险

- 事件在断线或溢出后可能丢失，客户端必须处理 `resync`。
- 发布频率高时会产生额外 Tauri IPC；发布失败静默，不影响聊天。
- 脱敏只覆盖已知规则；新增敏感字段需要同步 `redaction.rs`。
- 事件只存在内存，应用重启后 `seq` 从 0 开始。

## 测试

- Rust：`events_poll_*`、`rejects_unknown_event_kinds_and_oversized_data`、只读/group 过滤。
- 前端：`ui/src/localEvents.test.ts`；store 中的发布调用由现有会话测试覆盖。
- CLI：`scripts/zoderctl.ps1` 的事件轮询与 `resync` 提示。
- 完整 presubmit：Rust 265、前端 907、e2e 24、patch 兼容 53 项通过。

## 回滚

- 从 `METHODS` 移除 `events.poll`，并移除前端 `publishLocalEvent` 调用；其他本地控制方法不受影响。
- 事件日志仅存在内存，无需清理持久化数据。

## 复杂度跟踪

无。
