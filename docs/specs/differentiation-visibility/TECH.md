# 差异化可见与首次体验 — Tech

- 关联 `PRODUCT.md`：`docs/specs/differentiation-visibility/PRODUCT.md`

## 现状代码

- 功能开关默认值：`apps/desktop/src-tauri/src/features.rs:42` 的 `DEFAULTS` 与 `ui/src/features.ts` 的 `FEATURE_DEFINITIONS`；Rust 侧 `features.json` 是界面开关的服务端镜像，缺失或损坏时回退已文档化的默认值（风险与新开关关闭）。
- 功能设置页：`ui/src/components/settings/FeatureSettings.tsx`（单项开关列表，无分组与影响说明）。
- 发现向导：`ui/src/components/onboarding/BackendDiscoveryWizard.tsx`（已有版本化「已展示」状态；只检测候选、不启动进程）。
- 保护矩阵：`ui/src/components/BackendProtectionNotice.tsx`（内置、外部、终端三类文案，含桥保障行 `BRIDGE_LINE`）。
- Provider 保存：`ui/src/components/settings/ModelSettings.tsx:416` 保存后提示「已保存，重启应用后生效」；Rust 侧为 `provider_models.rs`、`engine_settings.rs` 与凭据管理器写入。
- 启动与重连：`apps/desktop/src-tauri/src/bootstrap.rs` 的 sidecar 重启路径；`goose.rs` 启动时注入 provider 环境变量。
- 设置与引导存储：`ui/src/settings/schema.ts` 的版本化设置模式；`ui/src/onboarding.ts` 已扩展 `guideShownVersion`、`setupShownVersion` 版本化记录。
- 已实现（2026-12-24）：`ui/src/components/onboarding/CapabilityGuide.tsx`、`FirstRunSetup.tsx`、`ui/src/examples.ts`、`apps/desktop/src-tauri/src/example_workspace.rs`（`prepare_example_workspace`，只创建缺失文件）、`ui/src/providerReload.ts` 与 `state/store.ts::reloadAfterProviderChange`（含 `softReconnectAfterRestart` 与忙碌延后）；`BackendProtectionNotice.tsx` 导出三类保障分类；`features.ts` / `features.rs` 版本 2 迁移。
- 已实现（2026-12-24，R2）：`ui/src/metrics.ts`（`zoder.metrics` 版本 1 本地指标，store 在回合完成/失败、新会话、审批回答与并行扇出处记录）、`ui/src/components/settings/MetricsPanel.tsx`（设置 → 本地指标）、`ui/src/diagnosticsExport.ts` + `DiagnosticsSettings` 的「导出诊断包」（复用 `save_file_as`，已扩展可选 `extension` 参数并保存 `.json`）；`.github/ISSUE_TEMPLATE/` 与关于页「反馈问题」链接；`docs/evaluation/strategy-metrics.md` 指标定义与访谈提纲。

## 方案要点

- **开关默认值与迁移（FR-002）**：仅当用户没有显式值时采用新默认值；`ui/src/features.ts` 的读取逻辑区分「未设置」与「显式 false」，`features.rs` 同步默认值并让 `is_enabled` 读取显式值。同步修订 `multi-backend` 的开关默认值需求与验收、`external-backend` 的开关断言及界面与 Rust 测试；关闭路径回归旧行为。
- **功能开关分组（FR-003）**：在 `ui/src/features.ts` 的开关定义增加分组元数据（推荐 / 高级 / 实验）与说明键，在 `FeatureSettings.tsx` 渲染；文案进入 `ui/src/i18n.ts`；不新增存储格式。
- **能力发现引导（FR-001）**：复用 `ui/src/settings/schema.ts` 的版本化存储新增一个「已展示版本」键；组件放在 `ui/src/components/onboarding/`；不调用启动或配置类命令；只在窗口可交互后渲染（NFR-002）；引导页内嵌保护矩阵摘要与前往配置动作。
- **保护矩阵分类（FR-004）**：把 `BackendProtectionNotice.tsx` 的文案结构化为「桥基线 / 仅内置 goose 补丁 / 不保障」三组，供引导、设置页与线程页复用；与 `docs/compatibility/acp-backends.md` 事实基线同步。
- **Provider 热生效（FR-005）**：保存成功后，若无活动生成回合，自动调用现有侧车重启或重连路径并显示重连状态；若存在活动回合，先提示并等待用户确认或回合结束；重连失败时恢复保存前的配置备份并显示错误。不新增常驻服务；依赖现有会话恢复（`session/load`）保留界面状态，草稿与待审批沿用现有持久化。
- **首次配置引导（FR-006）**：只在本机检查是否存在可用模型来源（内置配置或凭据存在性）；无则展示分步对话框，复用现有 provider 保存命令；每步可跳过；不自动创建会话。
- **示例（FR-007）**：随应用打包只读示例目录（Tauri resources），首次「打开示例」时复制到应用数据目录的版本化路径并按现有工作区打开流程加载；包含一个小文件、可触发工具调用的任务提示与预期 diff 说明；不网络加载。
- **本地指标（FR-008）**：新增轻量本地指标模块，复用版本化存储（版本、大小上限、原子写）；事件来源复用现有会话、审批与用量状态；成本按 provider 已有价格与用量估算，缺少价格时只显示 token 数并标注未估算；设置页只读面板与清除动作；诊断包导出复用现有脱敏（工具输出与密钥规则），打包版本、开关状态、后端配置摘要（不含秘密）与有上限的日志尾部。
- **引导顺序**：`App.tsx` 串行化三个一次性界面——能力发现引导（`CapabilityGuide`）→ 无可用模型来源时的首次配置引导（`FirstRunSetup`）→ 后端发现向导；后两者在前一个关闭后才评估，避免模态叠层。首次配置引导保存密钥后复用 `reloadAfterProviderChange` 热重连；工作区步骤调用 `pick_workspace_folder` 后经 `setWorkspace` 打开（触发既有信任提示）。
- **热重连实现**：`store.ts` 的 `reloadAfterProviderChange` 仅在活动后端为 `bundled` 时调用现有 `restart_backend`；`applyBackendStatus` 在受控重连期间跳过 `resetBackend` 硬重置，由 `softReconnectAfterRestart` 重新建立连接、刷新会话列表并调用 `openSession(currentId)` 重放当前会话；忙碌（流式生成、待审批或结构化提问）时用 500ms UI 定时器延后到空闲再执行，不新增后台服务。重连失败置 `status=error` 并返回错误原因；已保存的配置不回退。
- **示例工作区**：`prepare_example_workspace` 在 `%LOCALAPPDATA%\\Zoder\\examples\\hello-3min` 写入 README、`package.json`、`src/greeting.js`、`test.js`，只创建缺失文件，保留用户修改；命令加入 `build.rs` 基线组、capabilities 与生成权限。
- **本地指标（FR-008）**：`ui/src/metrics.ts` 用 `createVersionedStorage`（`zoder.metrics`，version 1）保存固定字段与最多 32 个后端 ID（每个 ≤64 字符）；解析时把负值/非有限数重置、数值上限 1e12/1e15，损坏回退空快照。记录点：`promptNow`/`regenerate` 的响应（`stopReason` 非 `cancelled` 记完成并取回合 token/成本，异常记失败）、`newSession` 成功、`answerPermissionForSession`（允许/拒绝选项计数）、`submitFanout` 创建的线程数。面板订阅模块级 listener，清除需 `window.confirm`。
- **诊断包（FR-008 / R2-4）**：`buildDiagnosticsExport` 输出 `{version, exportedAt, metrics, features, diagnostics}`，始终经 `redactText`；超过 512 KiB 时先丢弃 `diagnostics.logs`，仍超限则丢弃 `diagnostics` 并置 `truncated`。`save_file_as` 增加可选 `extension` 参数（仅接受 ASCII 字母数字，默认 `html`），诊断导出保存为 `.json`。
- **反馈入口（R2-5）**：`.github/ISSUE_TEMPLATE/{bug_report,feature_request}.md` 要求不粘贴密钥；关于页新增 GitHub Issues 链接，应用不发起自动上报。
- **未选方案**：把能力发现引导做成不可关闭的模态（打扰用户，否决）；把开关默认变更交给后端发现向导统一携带（向导需要探测与确认，启动路径更长，否决）；在 goose 进程内热加载环境变量（broker 缓存无失效通道、补丁面更大，否决）；为示例工作区引入 Tauri resource 打包（增加打包面，按需生成更简单，否决）；把指标放 Rust 侧持久化（需要新增命令与权限，UI localStorage 版本化信封已满足本机、有上限与可清除要求，否决）。

- **默认值变更的兼容性**：对 `features.rs` 与 `ui/src/features.ts` 的读取逻辑做同构修改，确保已写入的显式 `false` 不会被新默认值覆盖；界面与 Rust 侧默认值必须一致（`ui/src/features.test.ts` 与 `features.rs` 测试互相对照）。

## 宪法检查

- [x] I. 规格先行：用户可见行为已写入 PRODUCT（FR-001 至 FR-009），实现时同步修订受影响规格。
- [x] II. 验证门禁：组件测试、Rust 测试、e2e 与 presubmit 覆盖；见「测试」。
- [x] III. 安全边界：不降低信任、命令策略与密钥规则；指标与诊断包复用脱敏且不自动上报。
- [x] IV. 补丁与依赖：不新增补丁与依赖；热生效复用现有重启与重连路径。
- [x] V. 许可证与来源：无外部源码复制。
- [x] VI. 界面与文案：文案走 `t()` 且中英文成对，键盘与焦点可达，沿用主题变量。
- [x] VII. 简单优先与可回滚：复用现有存储与组件模式；默认值可一键回退，引导与指标可删除文件回到旧行为。

**结论**：无违反。

## 风险

- 默认开启开关可能改变老用户体验：显式值保留；关闭路径测试覆盖；如出现问题可把默认值改回 `false` 并保留引导作为唯一入口。
- Provider 热重启与正在进行的回合竞态：只在空闲时自动执行，忙碌时显式确认；重启失败回退旧配置。
- 指标与诊断包可能泄露隐私：只存摘要计数与脱敏日志；测试扫描断言；不自动上传。
- 示例资源随包分发增加安装包体积：限制为小文本与脚本文件，测试检查大小。

## 测试

- 界面组件测试：`FeatureSettings` 分组与说明、`CapabilityGuide` 显示/跳过/启用推荐/焦点恢复、`FirstRunSetup` 三步与跳过/连接测试、保护矩阵三类后端、`onboarding.ts` 两类一次性记录（FR-001、FR-003、FR-004、FR-006、FR-009、NFR-004）。
- 状态测试：`src/state/providerReload.test.ts` 覆盖热重连保留工作区/当前会话、忙碌延后与外部后端跳过（FR-005）；`features.test.ts` 覆盖默认值、版本 2 信封（FR-002）；`metrics.test.ts`、`MetricsPanel.test.tsx` 覆盖记录、持久化、清除、损坏/越界字段与面板渲染（FR-008）；`diagnosticsExport.test.ts` 覆盖脱敏与 512 KiB 截断（FR-008、NFR-003）。
- Rust 测试：`features.rs` 默认值、版本 1→2 迁移与显式关闭读取（FR-002）；`example_workspace.rs` 只创建缺失文件并保留用户修改（FR-007）；`save_dialog.rs` 扩展名清洗与过滤器（NFR-004）。
- e2e：全新安装或无已展示记录首启引导零进程且 `backends.json` 未变更；保存 provider 后自动重连可用；示例任务完成审批与 diff；诊断包经系统保存对话框导出（FR-001、FR-005、FR-007、FR-008）待 e2e 补齐。
- 手工与真机：真实 provider 下热重连与成本估算；签名与升级路径（SC-001 样本访谈记录在 `docs/evaluation/`）。

## 回滚

- 关闭能力发现引导：发布时可把引导默认开启改为版本化开关关闭，或回退组件；删除已展示记录不会恢复自动展示。
- 恢复开关默认值：把 `features.rs` 与 `features.ts` 默认值改回 `false`；显式用户值无需迁移。
- Provider 热重启出问题：恢复保存后的「重启后生效」提示与手动重启入口，保留原有配置写入流程。
- 指标与诊断包：删除对应存储文件并隐藏面板即可，不影响会话与其他设置。

## 复杂度跟踪

无。新增引导、面板与指标模块复用现有设置存储与组件模式，不新增依赖、补丁或后台服务；示例资源为随包静态文件。
