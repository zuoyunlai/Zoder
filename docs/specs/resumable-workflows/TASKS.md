# 可恢复工作流 — Tasks

- 关联规格：`docs/specs/resumable-workflows/PRODUCT.md`、`TECH.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/workflows.ts` 解析 JSON 或受限 YAML（含块标量与锚点），生成唯一 id、标题、输入与步骤列表，格式错误报错且不保存。
- [x] T002 [P] [FR-002] 在 `workflows.ts` 校验步骤类型只能是 `prompt`/`command`/`gate`，拒绝缺少 id、重复 id、缺少正文或未知类型。
- [x] T003 [FR-003] 在 `ui/src/components/settings/WorkflowSettings.tsx` 开始运行前由 `workflows.ts` 校验所有 `{{ inputs.x }}` 引用都有非空输入。
- [x] T004 [FR-004] 在 `workflows.ts` 的状态机支持前进、暂停、继续、取消，并在每一步保存状态。
- [x] T005 [P] [FR-005] gate 步骤只接受“批准”或“拒绝”，拒绝后运行状态为已取消。
- [x] T006 [FR-006, NFR-003] 在 `WorkflowSettings.tsx` 支持复制当前步骤正文，并通过现有 `store.send` 在当前会话发送非 gate 步骤，轮次结束后前进一步，失败时暂停。
- [x] T007 [FR-008] 在 `WorkflowSettings.tsx` 提供“自动运行到审批”，每轮结束后自动发送下一个非 gate 步骤，遇 gate 或完成时停止。
- [x] T008 [FR-007, NFR-002] 在 `ui/src/workflowStore.ts` 恢复最近一次运行及当前步骤，localStorage 不可用或内容损坏时降级为空列表。
- [x] T009 [NFR-001] 新增 `read_app_store` / `write_app_store` 两个 Tauri 命令，运行记录写应用数据 `workflow-runs.json` 并保留 localStorage 镜像；使用前端 `yaml` 解析依赖，不新增 sidecar 命令。
- [x] T010 [FR-001] 在 `ui/src/components/SettingsDialog.tsx` 新增“工作流”设置分区以承载 `WorkflowSettings.tsx`。
