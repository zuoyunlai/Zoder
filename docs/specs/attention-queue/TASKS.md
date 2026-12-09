# 注意力队列 — Tasks

- 关联规格：`docs/specs/attention-queue/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-07-attention-queue.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/state/store.ts` 维护 `pendingPermissions` 跨会话队列，切换或打开其他会话不取消审批请求。
- [x] T002 [P] [FR-002] 在 `ui/src/components/AttentionCenter.tsx` 为后台审批请求生成可跳转条目，跳转后完成批准或拒绝。
- [x] T003 [FR-003] 在 `ui/src/App.tsx` 为后台完成/失败生成条目，并仅在窗口失焦时调用 `invoke("notify_turn_done")`。
- [x] T004 [P] [FR-004] 在 `ui/src/components/SessionList.tsx` 显示会话未读标记与数量；`AttentionCenter.tsx` 支持标记已读、全部已读、清理已读。
- [x] T005 [FR-005] 在 `ui/src/state/attention.ts` 用 `localStorage` 键 `zoder.attention` 持久化历史条目，重载后显示且不补发系统通知。
- [x] T006 [NFR-001] 在 `ui/src/state/attention.ts` 的 `pruneAttentionItems` 保留上限 100 条非权限条目，待审批条目不计入也不被裁剪。
- [x] T007 [NFR-002] 在 `ui/src/App.tsx` 用 `notifiedAttention` 与 `attentionBootAt` 保证每个条目最多通知一次、聚焦时不补发。

## Phase 2: 收敛

- [x] T008 [FR-002] 收敛：将 elicitation 请求接入注意力中心（`ui/src/state/store.ts`、`ui/src/components/AttentionCenter.tsx`），非当前会话也可跳转处理。
- [x] T009 [FR-004] 收敛：支持注意力条目按会话折叠分组（`ui/src/components/AttentionCenter.tsx`），键盘导航保持可用。
