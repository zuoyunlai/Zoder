# 0008 断线后保留待审批（pending-approval-replay）上游对接草案

> 后续（2026-12-25）：本仓已删除 `0008-pending-approval-replay.patch`，断线待审批改由 Zoder 桥在 `acp_bridge.rs::relay_sidecar` 中保持 sidecar 连接实现（见 `patches/goose/LEDGER.md`「外移 0008 断线待审批」与 `docs/specs/attention-queue/PRODUCT.md` 修订）。上游 #11684 的评论仍保留，只作外部证据；本文件以下内容保留为当时记录。


- 补丁：`patches/goose/0008-pending-approval-replay.patch`（+55/-9，1 个文件）
- 上游提交（本仓固定基线）：`b36eb94b2627949b741a07834646bb6b41717061`（tag `v1.63.0`）
- 对应上游线程：[aaif-goose/goose#11684](https://github.com/aaif-goose/goose/issues/11684) "Keep ACP prompt runs executing after transport disconnects"（OPEN，2026-08-30）
- 关联（已关闭未合并）：[PR #11668](https://github.com/aaif-goose/goose/pull/11668) "acp: keep prompt runs executing when the transport drops"
- 结论：**可作为 #11684 的补充证据与设计输入，但不宜按现状提 PR**。#11684 的目标范围比本补丁大（整个回合的存续），本补丁只覆盖其中「待审批请求」的一半；上游线程已有 PR，形态应是对该 PR 的补充，而不是并列的新实现。

## 上游线程的目标（2026-12-25 回读）

#11684 的结论段：

> Ordinary transport loss should not cancel an in-flight ACP prompt. The turn should continue running and persist its messages so a reconnecting client can load the completed session. Explicit cancellation and peer revocation must still stop the affected run, and **disconnected interactive permission or elicitation waits must resolve without hanging**.

其中「disconnected interactive permission or elicitation waits must resolve without hanging」正是本补丁所在的位置。#11684 还写明：

> An implementation and verification details are already available in PR #11668. The remaining review feedback concerns preserving the transport-termination fallback until permission or elicitation resolution has completed.

即上游已有一份实现（PR #11668，触及 `crates/goose/src/acp/server.rs`、`acp/server/dispatch.rs`、`acp/server/elicitation.rs`、`acp/server/load_session.rs`、`acp/server_factory.rs`），该 PR 于 2026-08 后关闭未合并，线程仍在推进（维护者 `alexhancock` 提到 ACP v2 传输规范里的 durability/reliability 期望，`legeZZZ` 申请把 issue 推到 Ready）。

## 本补丁做了什么

`crates/goose/src/acp/server.rs` 的 `handle_tool_permission_request`：ACP 客户端在审批请求发出后断开时，`cx.send_request(permission_request)` 的结果是 `Err`。上游代码把 `Err` 一律映射成 `Permission::Cancel` 并提交给会话的审批状态机——待审批记录被当作「已拒绝」，重连后无法继续。

本补丁把错误分支改为：记录 warn 日志后**不提交任何判定**（`permission_from_result` 返回 `None`），使该待审批请求保持 pending。随后客户端重连并 `session/load` 时，由上游既有的 `acp/server/load_session.rs::resend_pending_tool_permissions` 重新发出该请求。

补丁自带的两个单测：

- `disconnected_permission_request_is_left_pending`：`Err` 时 `permission_from_result` 返回 `None`；
- `answered_permission_maps_to_permission`：`Ok` 时仍正确映射为 `Permission::AllowOnce`。

## 与上游 PR #11668 的关系

| 维度 | 本补丁 0008 | 上游 PR #11668 |
|---|---|---|
| 范围 | 只处理「审批请求已发出、客户端断开」这一条路径 | 把 prompt 执行整体从连接作用域任务中解耦（`dispatch.rs` 改用 `tokio::spawn`），并处理通知发送在断开后 fail-soft、显式取消与 peer 撤销的 fencing |
| 待审批等待 | 断开时不提交判定，留 pending 供 `session/load` 重发 | 属于其「independently resolve pending interactive requests when the transport terminates」的一部分 |
| 依赖 | 仅用上游既有 `resend_pending_tool_permissions` | 引入共享 active-run 注册表与运行所有权 |
| 状态 | 本仓在用 | 已关闭未合并，线程继续推进中 |

结论：#11684 的实现方向已由 PR #11668 覆盖，本补丁的价值变成**独立验证 + 边界说明**，而不是新增实现。

## 触及文件

`crates/goose/src/acp/server.rs`（仅 `handle_tool_permission_request` 错误分支与两个单测）。

## Zoder 专属依赖

无。补丁不含 `ZODER_` 前缀、端口、协议扩展或技能包，命中 0 次；不依赖任何前置 Zoder 补丁。

## 已发布的上游评论（2026-12-25）

发布地址：[#11684 issuecomment-8057530538](https://github.com/aaif-goose/goose/issues/11684#issuecomment-8057530538)。按草稿以评论形式补充“传输终止时审批等待的最小可验证行为”与两个回归用例，未另开 PR。以下为发布前的草稿原文，保留作记录。

> **建议形式：在 #11684 追加一条评论，给出「审批等待在传输终止时的最小可验证行为」与两个回归用例，不另开 PR。**
>
> Title: Minimal verifiable behaviour for a permission wait when the transport terminates
>
> We hit this exact case in a desktop ACP client: when the client disconnects while a permission request is in flight, the upstream path maps the failed send to `Permission::Cancel` and commits it, so the pending request can no longer be resumed — the tool call is effectively denied even though the user never answered.
>
> The minimal behaviour that made the difference for us is narrow: on a transport failure, do not commit any decision for that request; leave it pending so the existing `resend_pending_tool_permissions` path in `session/load` can re-issue it to the reconnecting client. Explicit cancellation and peer revocation stay unchanged.
>
> Two regression cases we found useful:
>
> 1. a permission request whose send fails with a transport error results in **no** decision being submitted — not `Cancel`;
> 2. a permission request answered normally still maps to the selected outcome (e.g. `allow_once`), i.e. the failure path does not swallow the success path.
>
> This is deliberately smaller than PR #11668 and is meant as a check on the permission-specific part of "disconnected interactive permission or elicitation waits must resolve without hanging". Happy to adapt it to whatever shape the ready PR takes.

## 风险

- **与 PR #11668 重复**：若上游最终合入 #11668 的形态，本补丁在升级到含该改动的 goose 后即可删除；在那之前必须保留，否则断线审批会退回“静默拒绝”。
- **等待 vs 悬挂的取舍**：本补丁让请求保持 pending，语义上是“等重连重发”。若客户端永不重连，该请求会一直挂着；上游 #11684 要求的是“resolve without hanging”，这暗示需要一个兜底超时或降级判定（例如降级为 ask/deny）。本补丁没有兜底，只解决“不会被误判为已拒绝”。若上游采纳，需要补上兜底。
- **重连路径依赖上游 `session/load` 重发**：本补丁假定上游的 `resend_pending_tool_permissions` 会重发未答复的请求（v1.63.0 与 v1.64.0 均存在该函数）。若上游改写该路径，本补丁需重新适配。
- **本仓侧的实际收益有限**：Zoder 的桌面端在重连后本就会 `session/load` 重载会话，0008 让被断线打断的审批得以重放；这是桌面端体验的真实修复，但不是补丁数量上的减负（0008 已在 capability-map 中记为 `bridge-candidate`）。
