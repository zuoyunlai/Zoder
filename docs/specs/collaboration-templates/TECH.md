# 多后端协作模板 — Tech

- 关联 `PRODUCT.md`：`docs/specs/collaboration-templates/PRODUCT.md`

## 现状代码

- 多后端线程绑定、隔离工作树与并行扇出：`ui/src/state/store.ts` 的 `submitFanout` / `workspace_git_worktree_create`、`docs/specs/multi-backend/`。
- 委派任务与唤醒：`apps/desktop/src-tauri/src/orchestration.rs`、`apps/desktop/src-tauri/src/zoder_mcp.rs`、`docs/specs/multi-backend/` 的委派任务与唤醒规格。
- 审查包：`docs/specs/task-review-package/`、`apps/desktop/src-tauri/src/review_package.rs`。
- 已实现（2026-12-24，R4-1）：`ui/src/collaboration.ts`（模板/运行记录模型、内置三阶段模板、2000 字引用块与 `{task}`/`{previous}` 构建、版本化存储与上限/损坏降级）；`ui/src/state/store.ts` 的 `runCollaborationTemplate` / `cancelCollaboration` / `openCollaborationStage`（顺序阶段执行、每阶段独立 worktree 或共享工作区、按阶段切后端、父/子线程 upsert、阶段状态与 token 持久化、取消级联）；`ui/src/components/CollaborationDialog.tsx`（新建线程入口、显式后端选择、模板另存/删除）、`ui/src/components/settings/CollaborationSettings.tsx`（阶段结果与打开线程）与设置 → 协作模板分页；Composer 可选「协作模板」入口仅在多后端开启且 ≥2 个已信任非 SSH ACP 后端时显示。
- 未实现：自动生成审查包（首期仅保存审查摘要与阶段结果，规格 FR-006 已按此修订）；逐阶段重试按钮（可重新发起整次运行）；真实 fake-agent 三阶段端到端用例。

## 方案要点

- **模板模型**：模板记录 `{id, name, stages: [{role, backendId?, model?, prompt}], isolation}`；内置一条只读「计划→执行→审查」模板；自定义模板存版本化本地存储（只存后端 id/模型名/提示，不含凭据）。
- **创建流程**：新建线程 UI 增加模板选项；选择后按阶段显式选后端（列表来自现有 `backend_list` 过滤已信任/启用/允许被委派）；创建时复用 `submitFanout` 的 worktree 创建与线程 upsert，再写入协作任务记录（复用 `orchestration.rs` 的 Task/Dispatch 结构或新增独立加锁存储）。
- **阶段执行**：按顺序推进；上一阶段输出生成带来源的引用块（复用 `[system]` 注入修复后的引用块格式与 2000 字截断）；每阶段启动独立线程并按阶段绑定后端/模型；失败状态与重试入口持久化。
- **审批与停止**：复用现有审批冒泡与按连接路由；停止父任务复用 `cancelThreadSessions` 级联；取消单阶段只停止对应线程与 Dispatch。
- **审查包**：审查阶段提示要求调用既有审查包能力；结果视图读取审查包与阶段状态，展示耗时与 token（来自既有用量聚合）。
- **未选方案**：新增独立常驻编排服务（违反简单优先与不新增后台服务）；自动选择最便宜/最强后端（违反「不替用户选后端」与非目标）；把阶段输出写入系统提示（违反 FR-003 与安全边界）。

## 宪法检查

- [x] I. 规格先行：模板、创建、传递、审批、存储与结果已写入 `PRODUCT.md`（FR-001 至 FR-006）。
- [x] II. 验证门禁：组件/Rust/端到端测试与 presubmit 覆盖（实现时补全）。
- [x] III. 安全边界：子阶段权限不放大、审批由用户回答、不传密钥、阶段输出不可信。
- [x] IV. 补丁与依赖：不新增 goose 补丁与依赖；未选独立编排服务。
- [x] V. 许可证与来源：无外部源码复制。
- [x] VI. 界面与文案：文案走 `t()` 中英文成对，键盘与焦点可达。
- [x] VII. 简单优先与可回滚：复用既有线程/worktree/审查包；功能开关关闭即隐藏入口并回退。

**结论**：无违反。

## 复杂度跟踪

无。模板与执行复用既有线程、worktree、委派与存储模式，不新增依赖或后台服务；若实现时需要独立持久化文件，沿用 `persist::with_locked_file` 与版本化格式并记录在实现提交中。

## 风险

- 多阶段串行创建可能放大 worktree 与子进程数量：需要并发上限复用现有委派额度并测试清理。
- 阶段输出截断可能丢失关键上下文：需要在提示中说明可引用审查包/文件而不是无限粘贴。
- 与既有扇出的 worktree 清理交互：失败重试必须避免残留工作树。

## 测试

- UI：模板选择器后端过滤、未选禁用、共享工作区风险确认、阶段状态与结果视图、无障碍与 i18n（FR-001、FR-002、FR-006、NFR-003）。
- Rust/状态：模板存储版本化/大小上限/损坏与并发（FR-005、NFR-004）；阶段级联停止/单阶段取消（FR-004）；引用块与 2000 字符截断（FR-003、NFR-001）。
- 端到端：fake agent 三阶段模板跑通并产出审查包（FR-002、FR-006、SC-001）。

## 回滚

- 关闭多后端或本功能开关隐藏入口，既有新建会话路径不变。
- 删除模板存储文件与协作结果文件即可清除状态；不加 goose 补丁、无需重建 sidecar。
