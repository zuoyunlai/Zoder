# Hook 上下文与工具调用配对保护 — Tasks

- 关联规格：`docs/specs/hook-context-ordering/PRODUCT.md`、`TECH.md`

## Phase 1: 已实现

- [x] T001 [FR-001, FR-003] 在 `patches/goose/0074-hook-context-tool-pairing.patch` 让 `emit_session_resume` 在存在待处理工具确认时跳过 hook 上下文注入，并补回归测试。
- [x] T002 [P] [FR-002, FR-003] 在同一补丁的 OpenAI 格式化器中把夹在 `tool_calls` 与工具结果之间的用户消息移到结果之后，并补单元测试。
- [x] T003 [NFR-001] 不新增运行时依赖或配置项，保持 hook 安全边界不变。
