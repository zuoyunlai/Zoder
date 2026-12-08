# 工作区信任门 — Tech

- 关联 `PRODUCT.md`：`docs/specs/workspace-trust/PRODUCT.md`

## 现状代码

- `apps/desktop/src-tauri/src/workspace_trust.rs`：注册表读写、路径规范化、状态查询、最长父条目匹配与 Tauri 命令。
- `apps/desktop/src-tauri/src/goose.rs`：启动 sidecar 时传入信任注册表路径。
- `patches/goose/0052-workspace-trust.patch`：信任快照类型、会话字段、schema 迁移，以及 hints、技能、hooks、插件、MCP、agents、recipes、checks 的按快照过滤。
- `ui/src/workspaceTrust.ts`：信任查询与写入的界面封装。
- `ui/src/state/store.ts`：工作区切换时的信任提示流程与快照状态。
- `ui/src/components/WorkspaceTrustDialog.tsx`、`WorkspaceTrustBanner.tsx`、`WorkspaceTrustBannerGate.tsx`：首次提示、横幅与说明。
- `ui/src/components/settings/WorkspaceTrustSettings.tsx`：信任列表与切换。

## 方案要点

- 注册表为 JSON，键为规范化路径，值为信任或不信任；写入使用模块级锁与原子写（FR-007、NFR-001）。
- 路径规范化：可 canonicalize 时优先，否则绝对路径；去掉长路径前缀与尾部分隔符；Windows 下折叠大小写；按组件前缀比较（FR-005、FR-006）。
- 状态查询先精确匹配，再取最长覆盖条目；最长条目为不信任时返回不信任（FR-005）。
- 侧车在创建会话时计算快照并写入会话字段；加载器只读会话快照（FR-004、NFR-003）。
- 项目内容加载器在快照不允许时跳过项目目录，全局目录不受影响（FR-002、FR-003）。
- 界面仅在 Tauri 环境查询信任；浏览器模式不提示，侧车仍按注册表执行（FR-001、FR-009）。
- 未选方案：每次加载实时读注册表；这会让已创建会话在注册表变化后改变行为，违背快照语义。

## 宪法检查

- [x] I. 规格先行：提示、门禁范围、快照与设置管理已写入 PRODUCT。
- [x] II. 验证门禁：Rust 内联测试、侧车补丁测试、前端组件测试与手工冒烟覆盖。
- [x] III. 安全边界：项目内容默认不加载，用户级内容不受影响，注册表位于工作区之外。
- [x] IV. 补丁与依赖：以单个补丁交付，不新增依赖。
- [x] V. 许可证与来源：未复制外部源码。
- [x] VI. 界面与文案：新增文案走 `t()`，中英文成对，对话框含明确说明。
- [x] VII. 简单优先与可回滚：不做沙箱与文件级拦截；移除提示与补丁即回到全信任。

**结论**：无违反。

## 风险

- 路径别名与 junction 在 Windows 上组合复杂，规范化不完整会导致误判。
- 会话快照写入涉及 schema 迁移，旧库升级需要回归。
- 部分加载器调用点可能拿不到会话，需要统一在会话激活时解析快照。

## 测试

- `workspace_trust.rs` 内联测试：缺失、损坏、继承、最长前缀、路径规范化（FR-005 至 FR-007）。
- 侧车补丁测试：快照创建、恢复使用快照、旧会话默认信任、各加载器过滤（FR-002 至 FR-004、NFR-003）。
- `ui/src/workspaceTrust.test.ts`、`state/workspace.test.ts`：提示流程、取消、已知状态不提示（FR-001、FR-009）。
- `WorkspaceTrustDialog.test.tsx`、`WorkspaceTrustBanner.test.tsx`、`WorkspaceTrustSettings.test.tsx`：说明、横幅与列表切换（FR-008 至 FR-010）。
- 手工冒烟：6 步流程与路径别名（SC-002）。

## 回滚

- 移除信任提示与横幅即可回到自动信任；侧车补丁可保留但注册表不再写入。
- 未设置注册表环境变量时侧车默认全部信任，可作为一键回退开关。
- 注册表文件可删除重建，不影响工作区文件。

## 复杂度跟踪

无。
