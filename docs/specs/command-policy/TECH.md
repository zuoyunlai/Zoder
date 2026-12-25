# 命令级审批策略 — Tech

- 关联 `PRODUCT.md`：`docs/specs/command-policy/PRODUCT.md`

## 现状代码

- `patches/goose/0006-command-policy.patch`：命令解析、规则匹配、规则文件管理、审批检查器接入与“始终允许/拒绝”学习路径。
- 历史实现位置：`.build/goose/crates/goose/src/permission/command_policy.rs` 与 `command_policy_manager.rs`，以及 `permission_inspector.rs`、`tool_inspection.rs`、`tool_approval.rs`。
- `ui/src/state/store.ts`：审批状态增加策略说明字段。
- `ui/src/components/PermissionDialog.tsx`：在标题与原始参数之间显示策略原因。
- `patches/goose/README.md`：规则文件位置与决策说明。

## 方案要点

- 纯函数层解析命令并按段匹配：干净命令从前缀匹配，复合命令在 token 序列中寻找连续子序列（FR-003）。
- 首 token 取 basename 并在 Windows 下折叠大小写（FR-004）。
- prompt 与 forbidden 规则在整条命令的任意 token 位置匹配；allow 规则在干净命令下只锚定首 token（FR-011）。复合命令的 allow 仍由“复杂命令不自动放行”守卫转为 prompt。
- 结构化检查在 `evaluate` 内实现：`git` 后任意位置的 `-c` 配置覆盖、`find` 的 `-exec`/`-execdir`，返回带固定说明的 prompt（FR-012）。
- 规则合并顺序为内置规则、用户规则、用户学习规则、项目规则、项目学习规则；求值取最严格决策（FR-002）。
- 项目规则优先 `.zoder/command_rules.yaml`，缺失时回退 `.rustcode/command_rules.yaml`，每次求值读取（FR-013、NFR-001）。
- 审批检查器在工具级权限之前求值；forbidden 直接拒绝，prompt 在 Auto 模式转拒绝，否则要求审批；allow 仍受工具级拒绝约束（FR-005 至 FR-007）。
- 学习路径只接受非解释器、非复合命令的前缀，且始终允许时若命中内置 prompt 则不写文件（FR-008）。
- 规则文件超过上限或读取失败时返回空规则并记录警告，逐条解析失败也跳过（FR-009、NFR-001）。
- 未选方案：只做整工具权限或只匹配干净前缀；两者都会留下复合命令绕过。

## 宪法检查

- [x] I. 规格先行：命令决策、审批原因与学习行为已写入 PRODUCT。
- [x] II. 验证门禁：补丁内测试覆盖复合命令、显式拒绝、学习与坏规则；补丁兼容检查属门禁。
- [x] III. 安全边界：决策只能收紧不能放宽，显式拒绝不被覆盖。
- [x] IV. 补丁与依赖：以单个补丁交付，不新增依赖。
- [x] V. 许可证与来源：设计参考仅借鉴思路，未复制外部代码。
- [x] VI. 界面与文案：策略原因在界面用本地化标签包裹，新增文案走 `t()`。
- [x] VII. 简单优先与可回滚：无规则编辑器与沙箱；移除补丁即回到整工具权限。

**结论**：无违反。

## 风险

- shell 语法复杂，复合命令解析可能出现未覆盖的绕过形式。
- 规则文件由用户手写，坏规则需要容错而不是中断。
- 学习前缀仍有被误用的可能，因此解释器与复合命令一律不学习。

## 测试

- `command_policy` 内联测试：前缀匹配、最严格决策、复合命令、引号、非 shell 工具、Windows 路径、全位置匹配、allow 锚定、结构化 `git -c` 与 `find -exec`（FR-002 至 FR-004、FR-010 至 FR-012）。
- `command_policy_manager` 内联测试：项目规则收紧、坏规则跳过、超限忽略、学习去重、前缀提取、`.zoder` 主目录与 `.rustcode` 回退（FR-001、FR-008、FR-009、FR-013）。
- `permission_inspector` 与 `tool_approval` 内联测试：prompt 转审批、forbidden 拒绝、显式拒绝不被覆盖、Auto 模式拒绝、拒绝原因透传（FR-005 至 FR-007）。
- `PermissionDialog.test.tsx`、`permission.test.ts`：策略说明渲染与状态保存（FR-005）。
- `scripts/check-patch-compat.ps1 -Pinned` 与 `scripts/test-goose-patches.ps1`（SC-002）。

## 回滚

- 移除 `0076-command-policy-hardening.patch` 并重建 sidecar，即回到 0006 的行为；移除 0006 即回到整工具权限。
- 用户与项目规则文件保留但不被读取，可随时删除。
- 界面策略说明在无原因时自然不渲染，无需数据迁移。

## 复杂度跟踪

无。
