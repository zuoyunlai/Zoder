# 上下文与成本护栏 — Tasks

- 关联规格：`docs/specs/guardrails/PRODUCT.md`、`TECH.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/guardrails.ts` 的 `evaluateGuardrails` 于上下文达到 critical 时产生告警，并由 `ui/src/components/GuardrailBanner.tsx` 提供“压缩上下文”与“新建会话”。
- [x] T002 [P] [FR-002] 会话成本达到预算时产生告警，达到 1.5 倍升级为 critical 样式。
- [x] T003 [FR-003] 单轮成本达到预算时产生告警，达到 1.5 倍升级为 critical 样式。
- [x] T004 [FR-004] 在 `ui/src/preferences.ts` 与 `ui/src/components/settings/ChatSettings.tsx` 提供护栏开关、会话预算与单轮预算，空值或 0 表示不限制。
- [x] T005 [FR-005] 在 `ui/src/App.tsx` 维护关闭状态，切换会话或上下文跨过新的 10% 区间时重新出现。
- [x] T006 [P] [NFR-001] 护栏只在前端计算，不新增后端命令、依赖或持久化服务。
- [x] T007 [NFR-002] 在 `ui/src/guardrails.ts` 对 `costKnown=false` 或缺少 usage 时不触发预算提示，也不报错。
- [x] T008 [NFR-003] 在 `ui/src/App.tsx` 用 `appendCommand` 把 `/compact` 追加到当前草稿，不覆盖已输入内容、不自动发送。
