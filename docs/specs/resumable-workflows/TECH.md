# 可恢复工作流 — Tech

- 关联 `PRODUCT.md`：`docs/specs/resumable-workflows/PRODUCT.md`

## 现状代码

- `ui/src/workflows.ts`：受限 YAML/JSON 解析、插值、运行状态机。
- `ui/src/workflowStore.ts`：localStorage 定义与运行记录。
- `ui/src/components/settings/WorkflowSettings.tsx`：导入、选择、输入、运行、暂停/继续/取消、复制步骤。
- `ui/src/components/SettingsDialog.tsx`：新增“工作流”设置分区。

## 方案要点

- 解析：JSON 直接 `JSON.parse`；YAML 使用前端 `yaml` 包完整解析（含块标量与锚点），再统一校验 schema（FR-001、FR-002）。
- 校验：id/title/steps 必填，步骤 id 唯一，类型枚举，正文非空；错误统一抛出可显示消息（FR-002、NFR-002）。
- 插值：只匹配 `{{ inputs.x }}`，缺失输入在 `startRun` 前阻止（FR-003）。
- 状态机：`running → paused → running`，`running → completed`，任意未结束状态 → `cancelled`；gate 拒绝直接取消（FR-004、FR-005）。
- 执行边界：步骤正文可复制；非 gate 步骤可调用 `store.send` 发送到当前会话，等待 `status` 从 streaming 回到空闲后前进；自动模式继续发送下一个非 gate 步骤，遇 gate 停止（FR-006、FR-008、NFR-003）。
- 持久化：定义存 localStorage；运行记录写应用数据 `workflow-runs.json`（`read_app_store` / `write_app_store`），localStorage 作为镜像与迁移来源（FR-007、NFR-002）。

## 宪法检查

- [x] I. 规格先行：用户可见行为与边界已写入 PRODUCT。
- [x] II. 验证门禁：引擎、存储、组件测试；UI 测试与构建通过。
- [x] III. 安全边界：不自动执行命令、不直接调用 ACP/后端发送消息、不绕过审批。
- [x] IV. 补丁与依赖：无 sidecar 补丁、无新增依赖。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：所有文案走 `t()`，中英文同时补齐。
- [x] VII. 简单优先与可回滚：纯函数 + localStorage；移除设置分区即可回滚。

**结论**：无违反。

## 风险

- 受限 YAML 由 `yaml` 包解析；不支持表达式求值，只做输入插值。
- 运行记录写应用数据 JSON，并在 localStorage 保留镜像；清理站点数据不会丢失运行历史。
- 默认手动推进：发送后只前进一步；仅显式开启自动模式时才继续发送下一个非 gate 步骤，gate 仍需人工批准。
- 复制到剪贴板依赖 WebView 权限；失败时显示错误，不自动回退到发送。

## 测试

- `ui/src/workflows.test.ts`：YAML/JSON 解析、错误、插值、开始、前进、gate、暂停/继续/取消（FR-001 至 FR-005）。
- `ui/src/workflowStore.test.ts`：定义 upsert/删除、运行保存、最近运行、损坏存储（FR-007、NFR-002）。
- `ui/src/components/settings/WorkflowSettings.test.tsx`：导入、分步运行、暂停/继续、复制、发送到聊天、解析错误（FR-001、FR-004 至 FR-007）。
- `ui/src/i18n.test.ts`：新增文案有英文翻译。

## 回滚

- 移除 `SettingsDialog` 中的工作流分区与 `WorkflowSettings` 即可；localStorage 数据保留但不读取，无迁移。

## 复杂度跟踪

- 引入 `yaml` 解析依赖以支持完整 YAML；未引入表达式引擎，减少行为面。
