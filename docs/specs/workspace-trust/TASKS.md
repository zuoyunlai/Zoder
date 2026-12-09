# 工作区信任门 — Tasks

- 关联规格：`docs/specs/workspace-trust/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-07-workspace-trust.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/components/WorkspaceTrustDialog.tsx` 与 `ui/src/state/store.ts` 首次打开未登记工作区时提示“信任并打开 / 不加载并打开 / 取消”，取消不切换工作区。
- [x] T002 [P] [FR-002] 在 `patches/goose/0052-workspace-trust.patch` 让未信任工作区不加载项目指令、技能、hooks、插件与插件 MCP、agents、recipes 与 checks。
- [x] T003 [FR-003] 在补丁的加载器过滤中保证用户级内容（全局指令、技能、hooks、插件与 MCP）始终加载。
- [x] T004 [FR-004] 在补丁中于创建会话时计算信任快照并写入会话字段，恢复会话只读存储快照。
- [x] T005 [P] [FR-005] 在 `apps/desktop/src-tauri/src/workspace_trust.rs` 按组件前缀最长匹配，信任根覆盖自身与后代、不覆盖祖先。
- [x] T006 [FR-006] 在 `workspace_trust.rs` 规范化大小写、尾部分隔符、长路径前缀、junction 与映射盘，使路径别名得到同一决定。
- [x] T007 [FR-007] 注册表损坏或缺失时按未信任处理且不崩溃，信任操作备份损坏文件并原子重写注册表。
- [x] T008 [FR-008] 在 `ui/src/components/WorkspaceTrustBanner.tsx`、`WorkspaceTrustBannerGate.tsx` 为未信任工作区显示横幅，提供“信任此工作区”与“查看说明”。
- [x] T009 [P] [FR-009] 在 `ui/src/components/settings/WorkspaceTrustSettings.tsx` 与 `ui/src/workspaceTrust.ts` 列出信任条目并支持在信任与不信任之间切换，修改只对新会话生效。
- [x] T010 [FR-010] 信任对话框说明会加载哪些项目内容，并明确它不是沙箱。
- [x] T011 [NFR-001] 注册表位于工作区之外（由 `apps/desktop/src-tauri/src/goose.rs` 传入路径），工作区内文件不能改变信任。
- [x] T012 [P] [NFR-002] 未设置注册表环境变量时默认全部信任，保持上游行为。
- [x] T013 [NFR-003] 旧会话缺少信任字段时默认信任，行为不变。
