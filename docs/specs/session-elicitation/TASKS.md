# 会话结构化提问（Elicitation） — Tasks

- 关联规格：`docs/specs/session-elicitation/PRODUCT.md`、`TECH.md`
- 关联计划：无（实施记录见 `.superpowers/sdd/`）

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/components/ElicitationDialog.tsx` 按 `requestedSchema` 渲染 string（含 enum/oneOf）、boolean、number/integer、数组多选四类字段。
- [x] T002 [P] [FR-002] 在 `ElicitationDialog.tsx` 对必填字段未填写时禁用提交或拒绝提交。
- [x] T003 [FR-003, NFR-002] 在 `ui/src/state/store.ts` 用 `pendingElicitations` 队列排队，非当前会话请求保留，切换后按到达顺序展示。
- [x] T004 [FR-004] 在 `ui/src/state/store.ts` 的 `answerElicitation` / `declineElicitation` / `cancelElicitation` 分别回传 `accept` / `decline` / `cancel`。
- [x] T005 [P] [NFR-001] 在 `ui/src/acp/connection.ts` 让未注册处理器默认返回 `{ action: "cancel" }`，断线时所有待处理请求以 `cancel` 结束。
- [x] T006 [FR-001] 在 `ui/src/acp/connection.ts` 的 `initialize` 声明 `elicitation: { form: {} }`，并由 `ui/src/App.tsx` 渲染对话框接入 store 动作。
- [x] T007 [FR-004] 在 `ui/e2e/fake-agent.mjs` 与 `ui/e2e/elicitation.spec.ts` 覆盖 accept + content 与 decline 两条路径。

## Phase 2: 收敛

- [ ] T008 [FR-001] 收敛：补充多行文本与日期字段的渲染与校验提示（`ui/src/components/ElicitationDialog.tsx`）（剩余工作）。
- [ ] T009 [FR-003] 收敛：将非当前会话的请求接入注意力中心（`ui/src/state/store.ts`），当前只在切换后展示（剩余工作）。
