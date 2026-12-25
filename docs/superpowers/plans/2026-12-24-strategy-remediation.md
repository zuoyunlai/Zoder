# 产品战略反哺修订计划（2026-12-24）

- 状态：待执行（本文件只定义计划，不改变代码；执行时逐项勾选并在文末追加记录）
- 基线：v0.4.0（`fe15dac`）+ 2026-12-24 审计修订工作区（`docs/audit/remediation-ledger-2026-12-24.md`，未提交）
- 战略依据：[`docs/product-strategy.md`](../../product-strategy.md)
- 关联规格：[`docs/specs/differentiation-visibility/`](../../specs/differentiation-visibility/PRODUCT.md)（本次新建，草稿）
- 关联决策：[`docs/adr/0008-acp-bridge-security-baseline.md`](../../adr/0008-acp-bridge-security-baseline.md)（提议）
- 性质：实施计划（按宪法「计划与任务」约定放在 `docs/superpowers/plans/`）

## 执行约定

- 用户可见行为变更先改 `docs/specs/<id>/{PRODUCT,TECH}.md`，再写代码（宪法 I）。
- 每批结束 `scripts/presubmit.ps1` 全绿；不跳过 hook、不注释失败测试（宪法 II）。
- 安全边界只收紧不放宽；密钥不落盘、不导出、不进日志（宪法 III）。
- 不新增依赖、后台服务或抽象，必要时在对应 `TECH.md` 的「复杂度跟踪」记录更简单方案为何不够（宪法 IV）。
- 每项任务完成后勾选并写一行提交/验证摘要；无法在本机验证的项标注「未验证」与原因（宪法 II）。
- 规模估算：S ≤ 0.5 天；M 1–2 天；L 3–5 天（单人估算，供排期）。

## 批次总览

| 批次 | 主题 | 战略阶段 | 出口标准 |
|---|---|---|---|
| R0 | 安全收口与信任清单化 | 阶段 0 | 审计剩余项关闭；工作区信任入口全集有规格与结构测试 |
| R1 | 差异化可见与首次体验 | 阶段 0 | `differentiation-visibility` 实现；密钥免重启；引导与示例可用 |
| R2 | 分发可信与反馈闭环 | 阶段 0 | 签名安装包；本地指标/诊断包/反馈入口可用；种子访谈完成 |
| R3 | 保护桥层化与补丁减负 | 阶段 0–1 | ADR 0008 落地；首批桥层能力；补丁预算达标 |
| R4 | 差异化场景验证 | 阶段 1 | 协作模板与团队资产包可用并有使用指标 |
| R5 | 平台化与商业化准备 | 阶段 2 | 决策门评审通过后才启动 |

依赖：R0 需在 2026-12-24 审计修订工作区提交后开始；R1 与 R3 可部分并行，但不得同时改同一批规格。R5 未在本次排期。

## R0 · 安全收口与信任清单化（阶段 0，第 1 周）

| ID | 任务 | 规格 / 文件 | 验收 | 规模 |
|---|---|---|---|---|
| R0-1 | 收尾并提交 2026-12-24 审计修订台账（presubmit 全绿后再开新批次） | `docs/audit/remediation-ledger-2026-12-24.md`；`scripts/presubmit.ps1` | presubmit 全绿；台账未修项只剩「有意未做」 | S |
| R0-2 | 把工作区信任做成真正的执行边界：修订 `workspace-trust` 规格，新增「会执行工作区内容的入口全集」需求（git 面板/快照、LSP、终端托管、预览代理、技能投影、hooks/MCP 加载等）与每入口副作用前门禁；同时解决审计未修项 S11（活动工作区根约束） | `docs/specs/workspace-trust/PRODUCT.md`、`TECH.md`；新建 `docs/security/workspace-trust-entrypoints.md`（入口清单） | 规格 FR/AC 覆盖全部入口；结构测试锁定每个入口的守卫在副作用之前；未信任工作区下入口行为测试覆盖 | M |
| R0-3 | 命令策略定位澄清：把「前缀与结构化名单，不是沙箱；auto 模式靠审批与快照兜底」写入规格与 README，删除过度承诺 | `docs/specs/command-policy/PRODUCT.md`；`README.md` | 文档与实现一致；审计 §7.2 的定位建议落地 | S |
| R0-4 | 草稿规格处置：`remote-workspace`、`keyboard-shortcuts` 的未勾项逐条标注「需真机/环境」、验证步骤与阻塞说明，不再模糊挂起 | `docs/specs/{remote-workspace,keyboard-shortcuts}/TASKS.md`；`docs/specs/README.md` | 每项未勾任务有明确环境需求与归属 | S |
| R0-5 | 落实「功能预算与日落」轻量规则：新用户可见开关绑定战略支柱与成功指标；每版本复核开关默认值/去留并在计划追加记录 | `docs/specs/README.md`（本次已加规则）；本计划 | 规则可执行，不新增必填模板负担 | S |

## R1 · 差异化可见与首次体验（阶段 0，第 2–3 周）

| ID | 任务 | 规格 / 文件 | 验收 | 规模 |
|---|---|---|---|---|
| R1-1 | 开关默认值与分组：`MultiBackend`、`SharedLibrary`、`ExternalBackend` 未显式设置时默认开启（显式 false 保留）；同步修订 `multi-backend` NFR-006/AC-023、`external-backend` 与相关测试 | `docs/specs/differentiation-visibility/*`；`multi-backend`；`external-backend`；`apps/desktop/src-tauri/src/features.rs`；`ui/src/features.ts` | 规格与测试同步；全新安装默认可见多后端/共享资产；显式关闭路径与旧版一致 | M |
| R1-2 | 功能开关页按「推荐 / 高级 / 实验」分组，每项说明价值、状态、安全影响与生效方式 | `ui/src/components/settings/FeatureSettings.tsx`；`ui/src/features.ts`；`ui/src/i18n.ts` | 组件测试覆盖分组、说明、键盘可达 | M |
| R1-3 | 能力发现引导：一次性、版本化已展示记录、可重开、可跳过；零进程、零网络、不写 `backends.json` | `ui/src/components/onboarding/`；`ui/src/settings/schema.ts`；`differentiation-visibility` FR-001 | 全新安装与升级首启各出现一次；跳过不写配置；进程数 0；e2e 覆盖 | M |
| R1-4 | Provider 密钥/配置热生效：保存后自动重启内置后端并重连，保留工作区/会话/草稿/待审批；忙碌时确认；失败回退旧配置 | `ui/src/components/settings/ModelSettings.tsx`；`apps/desktop/src-tauri/src/{provider_models.rs,bootstrap.rs,goose.rs}`；`docs/specs/provider-ui/` | 保存后不退出应用即可完成一次模型调用；失败显示原因且旧配置可用 | L |
| R1-5 | 首次配置引导（无可用模型来源时）：选 provider → 密钥 → 测试连接 → 默认模型 → 打开工作区，每步可跳过 | 新建规格 `first-run-onboarding`（草稿）→ 实现；`ui/src/components/onboarding/` | 按引导完成配置并开始会话；不要求重启；跳过可正常进入 | M |
| R1-6 | 3 分钟示例：随应用分发的示例工作区/任务与入口；README 快速上手与截图/动图 | `apps/desktop/src-tauri/resources/examples/`；`README.md`；帮助/引导入口 | 全新安装从引导打开示例并完成一次审批与 diff 查看 | M |
| R1-7 | 保护矩阵增强：把「所有后端桥基线 / 仅内置 goose 补丁 / 不保障」写清并在引导、后端页、线程页一致显示 | `ui/src/components/BackendProtectionNotice.tsx`；`ui/src/i18n.ts` | 三类后端矩阵缺项 0；引导中可见；既有 C1 测试通过 | S |

## R2 · 分发可信与反馈闭环（阶段 0，第 4–6 周）

| ID | 任务 | 规格 / 文件 | 验收 | 规模 |
|---|---|---|---|---|
| R2-1 | 安装包代码签名：CI 注入签名 Secrets，验证 SmartScreen 与 updater 验签链路 | `.github/workflows/release.yml`；`docs/runbook.md` | 签名安装包不出现「未知发布者」；更新验签通过 | M |
| R2-2 | 品牌化与名称检索：关于页/安装器/窗口标题/包名一致；名称与商标冲突检索（报告只本地留存，不入库） | `apps/desktop/src-tauri/tauri.conf.json`；`README.md` | 品牌占位全部替换；检索结论记录在本地报告并在计划注明 | M |
| R2-3 | 本地使用指标存储与只读面板（任务数、首次成功耗时、后端分布、审批分布、token 估算）；本机、可清除 | `differentiation-visibility` FR-008/NFR-004；新增 `ui/src/metrics.ts`；设置页面板 | 面板显示正确；清除生效；版本化、有上限、损坏不崩溃；网络请求 0 | M |
| R2-4 | 诊断包导出（用户显式触发、复用现有脱敏）：版本、开关状态、后端配置摘要（不含秘密）、有上限的日志尾部 | 新 Tauri 命令 + 设置入口；redaction 测试 | 扫描不到密钥/文件/prompt 明文；大小有上限 | M |
| R2-5 | 应用内反馈入口与 GitHub issue 模板（可选复制脱敏诊断摘要；不自动上报） | 帮助菜单/关于页；`.github/ISSUE_TEMPLATE/` | 入口可用；无自动网络请求 | S |
| R2-6 | 北极星指标定义与基线记录；5–10 个种子用户访谈（原始数据只本地保存，汇总去标识化） | `docs/evaluation/strategy-metrics.md` | 指标基线与访谈汇总落盘 | M |

## R3 · 保护桥层化与补丁减负（阶段 0–1）

| ID | 任务 | 规格 / 文件 | 验收 | 规模 |
|---|---|---|---|---|
| R3-1 | 补丁台账：77 个补丁逐条标注「桥层可统一 / 只能 goose 内 / 可提上游」、上游状态、回滚方式、迁移目标 | `patches/goose/README.md`；ADR 0008 | 77/77 有分类与去向；首批迁移清单排序完成 | M |
| R3-2 | 桥层基线第一批：审批归属与路由、方法级审计、转录与落盘面脱敏（不承诺撤回已进入外部模型上下文的内容）、跨后端用量与本地指标采集 | `apps/desktop/src-tauri/src/{acp_bridge.rs,acp_proxy.rs}`；`multi-backend` 规格；安全测试 | 外部后端获得与内置一致的桥基线；矩阵文案区分「桥基线」与「补丁保护」；脱敏测试覆盖 | L |
| R3-3 | 桥层第二批候选：对 permission 请求做策略提示/阻断（仅 fail-closed 且不误伤既有路径时合入） | `command-policy` 规格；`acp_bridge.rs` | 高风险请求在桥层可见并受控；既有策略不降级 | L |
| R3-4 | 补丁预算与上游贡献：选 3–5 个通用补丁向 goose 提 PR/issue；达成 v0.6 前补丁数或新增行数 -30% | `patches/goose/README.md`；上游链接；计划记录 | 目标有量化证据；上游 PR/issue 已建 | M |
| R3-5 | 保护矩阵事实基线同步：桥保障 vs 补丁保障写入兼容基线 | `docs/compatibility/acp-backends.md`；`docs/specs/multi-backend/TECH.md` | 与实现一致；测试引用 | S |

## R4 · 差异化场景验证（阶段 1）

| ID | 任务 | 规格 / 文件 | 验收 | 规模 |
|---|---|---|---|---|
| R4-1 | 协作模板：计划（强推理后端）→ 执行（低成本后端）→ 审查（另一后端），worktree 隔离、审查包、一键新建；默认不替用户选后端 | 新建规格 `collaboration-templates`（草稿）；复用 `multi-backend` FR-014/FR-016、`task-review-package` | 三后端模板 e2e 跑通（fake agent）；失败只影响子线程 | L |
| R4-2 | 团队资产包：`.zoder/` 清单（命令规则/技能/配方/上下文）+ host MCP 注册表导出（只保留 `${secret:...}` 引用）；导入走信任与冲突规则 | 新建规格 `team-assets`（草稿）；复用 `install-import-safety`、`bundles-catalog` | 导出/导入往返一致；无秘密泄漏；未信任工作区不可导入；冲突不覆盖用户文件 | L |
| R4-3 | 协作与共享资产指标接入本地面板，用使用率决定是否扩大投入 | `ui/src/metrics.ts`；`docs/evaluation/strategy-metrics.md` | 面板可见协作任务占比、≥2 后端用户占比 | S |
| R4-4 | 阶段 1 决策评审（建议 2–3 个月后）：对照 `docs/product-strategy.md` 度量决定阶段 2 取舍 | 本计划「执行记录」 | 评审结论与依据落盘 | S |

## R5 · 平台化与商业化准备（阶段 2，决策门之后）

- 仅在阶段 1 决策评审通过后启动；本次不排期。
- 候选：本地控制 API 集成面（IDE/CLI/CI）；团队资产包生态；企业治理版（策略下发/审计导出/SSO/合规报表）；macOS 前置盘点（只做 `platform.rs` 差异清单）。
- 决策门：阶段 1 的协作/共享资产使用率与留存达到战略文档目标；否则不投入。

## 风险与回滚

- **默认值变更（R1-1）**：显式关闭值保留；回归锁定关闭路径与单后端无退化（`multi-backend` NFR-003/AC-023）；回滚=恢复默认值。
- **密钥热重连（R1-4）**：只在无活动回合时自动重启，否则显示确认；失败回退旧配置并保留会话。
- **桥层安全能力（R3-2/R3-3）**：不得放宽既有边界；fixture 与安全测试回归；失败时关闭对应桥能力或回退为纯透传。
- **指标与诊断包隐私**：只存本机摘要、显式导出、复用脱敏；扫描测试保证无密钥明文。
- **补丁减负未达标**：明确记录差距与原因，不通过删测试或降低安全边界达成。

## 执行记录

### 2026-12-24 · R0 与 R1（工作区未提交；未推送）

- **R0-1**：基于 2026-12-24 审计修订工作区继续；`cargo test` 924 通过 / 7 忽略、UI 测试 2102 通过、`check:specs` 0 findings；**未运行完整 `scripts/presubmit.ps1`**，未提交。
- **R0-2**：完成。`workspace_trust.rs` 统一 `is_trusted` / `require_trusted`（fail-closed）；`html_preview` 增加信任门禁；`workspace.rs` 新增 `workspace_set_active` + `require_active_workspace`（文件/搜索/git 命令校验活动根，解决 S11），`git_diff` 加 `--no-ext-diff --no-textconv`；入口清单 `docs/security/workspace-trust-entrypoints.md`；`workspace-trust` 规格新增 FR-011/FR-012/NFR-004 与 AC-014~016；新增 `trusted_entries_guard_before_side_effects`、`active_workspace_root_must_match_the_renderer_root`、`file_commands_check_the_active_root_before_touching_disk` 测试；前端在切换/加载工作区与重连后同步活动根。新增命令已同步 `build.rs`、capabilities 与生成权限（207/207/207/207）。
- **R0-3 / R0-4**：核对既有 `command-policy` 规格与 README 已写明「前缀名单不是沙箱」；两个草稿规格未勾任务已有真机/环境阻塞说明，无需改动。
- **R0-5**：规则已写入 `docs/specs/README.md`。
- **R1-1**：完成。`features.ts` / `features.rs` 版本 2：`ExternalBackend`、`MultiBackend`、`SharedLibrary` 默认开启，版本 1 存储迁移为开启，版本 2 显式关闭保留；同步修订 `multi-backend` NFR-006/AC-023、`external-backend` NFR-007 等与测试。
- **R1-2**：完成。`FeatureSettings` 按推荐/高级/实验分组，每项含价值、状态与生效/边界说明。
- **R1-3**：完成。新增 `CapabilityGuide`（一次性版本化记录、可重开、零进程/零网络/不写 `backends.json`、保护矩阵、聚焦与 Esc），并与发现向导串行化。
- **R1-4**：完成主体。保存/清除/删除 provider 配置或密钥后由 `reloadAfterProviderChange` 自动 `restart_backend` 并软重连（保留工作区、当前会话与草稿）；流式回合/待审批时延后到空闲；外部后端活动时跳过并提示。**未验证**：真机真实 provider 下重启后凭据生效（仅单测与 mock）；重启失败回滚旧配置未实现，按 FR-005 修订为保留已保存配置并显示原因（与计划中「回滚旧配置」有出入，见下）。
- **R1-5**：完成。新增 `FirstRunSetup` 三步向导（供应商 → 密钥/测试连接 → 默认模型 → 打开工作区/示例），每步可跳过；接入 `App.tsx` 顺序引导。
- **R1-6**：完成主体。新增 `prepare_example_workspace`（只创建缺失文件、保留用户修改）与 `examples.ts`/按钮入口；README 已更新首次使用与示例说明；**未验证**：真机完整 3 分钟流程与截图。
- **R1-7**：完成。`BackendProtectionNotice` 与引导统一展示三类保障分类（桥基线 / 仅内置 goose 补丁 / 不保障）。
- **规格**：`differentiation-visibility` 保持草稿（R2 的本地指标与诊断包导出未实现）；TECH 已记录已实现部分与未选方案。
- **未开始**：R4（协作模板与团队资产包）、R5（决策门后）；R2-1（签名证书）、R2-2（品牌/商标检索）与访谈需要外部条件或人工决策；R3-3/R3-4 见下。

### 2026-12-24 · R2（部分完成）

- **R2-3**：完成。新增 `ui/src/metrics.ts`（版本 1 本地指标，最多 32 后端、阈值校验、损坏回退）、store 记录点（回合完成/失败、新会话、审批允许/拒绝、并行扇出协作任务）、设置 → 本地指标只读面板与确认清除；`metrics.test.ts`、`MetricsPanel.test.tsx` 通过。
- **R2-4**：完成主体。新增 `ui/src/diagnosticsExport.ts`（包含版本/开关/指标/诊断报告，`redactText` 脱敏，512 KiB 上限依次截断日志与诊断体）、DiagnosticsSettings「导出诊断包」按钮、`save_file_as` 支持可选 `extension` 并保留默认 html；`diagnosticsExport.test.ts` 与 `save_dialog.rs` 测试通过。**未验证**：真机保存对话框与超大报告截断 e2e。
- **R2-5**：完成文档与入口。新增 `.github/ISSUE_TEMPLATE/bug_report.md`、`feature_request.md`；关于页增加「反馈问题」链接；无自动网络请求。未创建 GitHub 远程配置，需仓库托管后生效。
- **R2-6**：完成指标定义/采集映射/访谈提纲 `docs/evaluation/strategy-metrics.md` 与阶段 0 基线表（真实样本待采集；访谈未进行）。
- **R2-1（未做）**：代码签名需要证书与仓库 Secrets，且本机无法验证 SmartScreen；release.yml 已接入环境变量与更新签名检查，保留给有证书环境执行。
- **R2-2（未做）**：品牌化占位替换与名称/商标检索属于产品命名决策，需人工确认；本轮仅修复关于页过时的「重启生效」文案。

### 2026-12-24 · R3（部分完成）

- **R3-1**：完成。新增 `patches/goose/LEDGER.md`，77 个补丁全覆盖（A 5 / D 5 / C 6 / H 21 / K 15 / P 9 / M 5 / S 11 = 77），包含分类口径、去向、候选迁移顺序、上游候选（0001/0011/0047/0072/0074）与回滚方式；`patches/goose/README.md` 已链接。
- **R3-2**：完成（显示/转录面）。新增 `redaction::redact_if_secret`（低成本预筛 + 正则）与 `acp_bridge/ws_protocol.rs::{redact_server_payload, ServerFrameRedactor, pump_server_frames_redacted}`，覆盖内置 sidecar（`relay_server_frames`）、stdio 子进程（`pump_child_lines`）、远端明文 WebSocket（`pump_server_frames_redacted`）与 TLS WebSocket（`pump_tls_downstream` 的 `ServerFrameRedactor`，保留控制帧与拆帧边界），并补单测。**未完成**：桥内审批策略提示/阻断（R3-3）、跨后端命令策略/信任注入无等价实现；脱敏仅覆盖进入 UI/转录的内容，不撤回已进入外部模型上下文的内容。
- **R3-3**：完成非阻断提示。新增 `apps/desktop/src-tauri/src/bridge_policy.rs`，对上游 `session/request_permission` 的 shell 类工具调用做保守高危模式识别（rm/format/msiexec/cscript 等、`git push --force`、`git reset --hard`、`git clean -f`、`find -exec` 等），向 `params._meta.zoder.bridgePolicy` 注入 `{level:"warning", reason:"destructive-command", matched}`（保留既有 `_meta.zoder` 字段）；`transform_server_payload` 统一做脱敏+策略标注，覆盖全部上游路径。UI 解析并在 PermissionDialog 显示非阻断提示（`bridgePolicyNotice.ts` + 测试）。**不做阻断**：外部后端没有等价的策略确认路径，误伤会剥夺用户批准合法命令的能力；阻断式策略留待后续评估。规格/台账/兼容基线已同步。
- **R3-4（部分完成）**：2026-12-25 已把 0001/0002/0003 按 goose issue 模板提交为 #14540 / #14541 / #14542（问题导向，无代码细节）；其余候选记录在 `docs/goose/upstream-triage.md`，尚未提交。
- **R3-5**：完成。`docs/compatibility/acp-backends.md` 新增 §11「桥层安全与观测基线」，记录桥保障、显示面脱敏范围与未覆盖项、三类保护矩阵事实与尚未桥层化项。

### 2026-12-24 · R4（实现完成主体；规格保持草稿）

- **R4-1 协作模板**：实现 `ui/src/collaboration.ts`（模板/运行模型、内置三阶段、2000 字不可信引用、版本化存储与上限）、[CollaborationDialog.tsx](G:/Zoder/ui/src/components/CollaborationDialog.tsx)（新建线程入口、显式后端选择、隔离方式、模板保存/删除）、[CollaborationSettings.tsx](G:/Zoder/ui/src/components/settings/CollaborationSettings.tsx)（设置 → 协作模板：阶段状态/耗时/token/打开线程）、Composer 入口（多后端开启且 ≥2 个已信任非 SSH ACP 后端时显示）与 store `runCollaborationTemplate` / `cancelCollaboration` / `openCollaborationStage`；阶段失败保留已完成结果与后续未开始状态。**未做**：自动生成审查包（首期仅保存审查摘要；规格 FR-006 已按此修订）、逐阶段重试、真实 fake-agent 端到端。
- **R4-2 团队资产包**：实现 `apps/desktop/src-tauri/src/team_assets.rs`（`team_assets_export` / `team_assets_import_plan` / `team_assets_import_apply`，四条同步链已更新为 210/210/210/210）、[TeamAssetsSettings.tsx](G:/Zoder/ui/src/components/settings/TeamAssetsSettings.tsx)（设置 → 团队资产：导出经 `save_file_as`、导入预览计划、冲突逐项确认覆盖、备份与摘要）与 `ui/src/teamAssets.ts`；单测覆盖导出脱敏、冲突保留/确认替换备份、版本/路径/大小/校验和拒绝。**未做/未验证**：真实 e2e、Windows junction 逃逸专项测试。
- **R4-3/R4-4**：协作模板启动计入本地指标 `collaborationTasks`（并行扇出与模板各计数一次），阶段回合的 token/后端使用由既有指标记录覆盖；阶段 1 决策评审未到时间。
- **R3-2 补齐**：远端明文/TLS WebSocket 也已接入帧级脱敏（`pump_server_frames_redacted` / `ServerFrameRedactor`）；`docs/compatibility/acp-backends.md` §11 与 `patches/goose/LEDGER.md` 已同步。

### 2026-12-24 · 收尾验证

- 完整步骤核对：`check-versions`、`check-redaction-parity`、`check-engine-settings`、`check-specs`、`analyze-specs --strict`（3 条既有 LOW，0 CRITICAL/HIGH）、`check-model-surface --strict`、`check-capabilities`（210/210）、脚本单测（72 passed）、Rust（933 passed / 7 ignored，fmt/clippy 通过）、UI（2125 passed，build 通过）、e2e（54 passed）。
- e2e 修复：多后端 mock 种子补上能力发现/首次配置引导的已展示版本；browser preview 用例在点击「新建会话」后等待新会话标题就绪再输入，消除并发下的发送竞态。
- 完整 `scripts/presubmit.ps1` 已通过（Zoder 关闭后运行；补丁兼容使用本地 `.build/goose` 源：`-GooseRepoUrl "G:/Zoder/.build/goose"`，77/77 补丁 `apply --check` 通过，`presubmit passed`）。
