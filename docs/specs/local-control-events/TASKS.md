# 本地控制事件流 — Tasks

- 关联规格：`docs/specs/local-control-events/PRODUCT.md`、`TECH.md`

## Phase 1: 已实现

- [x] T001 [FR-001, FR-002] 在 `apps/desktop/src-tauri/src/local_control.rs` 实现 `events.poll`，接受 `after`/`session`/`limit` 并返回 `schema`、`seq`、`events`、`resync`；每条事件含 `seq`、`schema`、`type`、`sessionId`、`at`、`data`。
- [x] T002 [FR-003] 在 `local_control.rs` 将事件类型限定为 `turn.start`/`turn.end`/`tool.start`/`tool.end`/`error`，未知类型拒绝。
- [x] T003 [P] [FR-004] 用 `VecDeque` 维护默认 2000 条环形缓冲，请求已被淘汰的序号时返回 `resync: true`。
- [x] T004 [FR-005] 在 `local_control.rs` 的 `prepare_event_data` / `redact_value` 递归脱敏并限制序列化后不超过 4096 字节，超限拒绝发布。
- [x] T005 [FR-006] 在 `ui/src/state/store.ts` 于回合开始/结束、工具开始/结束与流式中断时调用发布函数。
- [x] T006 [P] [FR-007] 让 `events.poll` 走本地控制方法表，只读模式可用，并按 group 过滤在未启用时返回 `-32002`。
- [x] T007 [FR-008] 在 `scripts/zoderctl.ps1` 的 `events` 子命令按 `--session`/`--after` 持续轮询并逐行输出 JSON，收到 `resync` 时提示并从当前 `seq` 继续。
- [x] T008 [NFR-001] 在 `ui/src/localEvents.ts` 的 `publishLocalEvent` 异步发布且失败静默，不阻塞或打断聊天。
- [x] T009 [P] [NFR-002] 事件数据复用 `redaction.rs`，不写入 goose token、配对 token 或未脱敏用户输入；`apps/desktop/src-tauri/src/main.rs` 注册发布命令。
