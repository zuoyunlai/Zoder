# 内置 goose 特权盘点

- 日期：2026-12-23
- 方向：按 `docs/specs/multi-backend/PRODUCT.md` FR-005（门禁按能力，不按 agent 名称）与 FR-007（已确认后端在控制面权利对等）清理剩余 bundled 特例。
- 方法：只读检索 `ui/src/**` 与 `apps/desktop/src-tauri/src/**` 中的 `bundled` / `BUNDLED_ID` / `agentInfo.name` 分支并逐处阅读；未改代码。
- 已确认完成的部分：能力门禁已改为握手 `_meta.goose` 标记，不再按 `agentInfo.name === "goose"` 判定（`ui/src/backendCapabilities.ts:113-124`）；15 个组件/入口（16 处调用）使用 `useCapability` 按能力而非后端 id 显示。

## 分类

| 类别 | 含义 | 处理 |
| --- | --- | --- |
| A 合理默认 | Zoder 拥有内置二进制、存储默认命名空间、出厂默认值 | 保留 |
| B 应按能力或配置判定 | 用 `bundled` id 决定“给不给”权限或功能 | 改成能力/授权/配置字段 |
| C 展示不对等 | 文案、提示、排序让其他后端显得次等 | 对全部后端一致展示 |

## A 合理默认（保留）

| 项 | 位置 | 说明 |
| --- | --- | --- |
| 出厂默认与保留 id | `apps/desktop/src-tauri/src/backend_profile.rs:78`、`:314`、`:572-580` | 初始 `active_id = "bundled"`；`bundled` 不能作自定义 id、不能删除；删除活动 profile 时回到 bundled。 |
| 内置 sidecar 生命周期 | `apps/desktop/src-tauri/src/bootstrap.rs:116-124`、`:903-921`；`apps/desktop/src-tauri/src/main.rs:384-392` | 二进制随 Zoder 分发，就绪探测、pid 文件、死亡监控由 Zoder 负责；外部后端走 `acp_bridge` 的 stdio/websocket/ssh 上游。 |
| 指纹无需外部命令 | `ui/src/components/settings/BackendSettings.tsx:175-178`、`:235-241` | bundled 不启动外部命令，确认页跳过命令确认合理。 |
| 存储默认命名空间 | `ui/src/workspace.ts:22-32`；`ui/src/sessionKeys.ts:12`；`ui/src/state/store.ts:1347`、`:1392-1404`；`apps/desktop/src-tauri/src/drafts.rs:119`；`apps/desktop/src-tauri/src/transcript_archive.rs:34` | `bundled` 作为无后缀的默认 scope，本地 host；属于存储约定，改名成本高、收益低。 |
| 外部 goose 预设 | `apps/desktop/src-tauri/src/backend_presets.rs:120-132` | `goose acp` 作为普通 stdio 预设已存在，与内部 `bundled` 是两条路径。 |

## B 应按能力或配置判定

| # | 项 | 位置 | 现状 | 建议 |
| --- | --- | --- | --- | --- |
| B1 | 本地 MCP 只继承给 bundled | `ui/src/mcp.ts:97-110`、`:401-408`；`ui/src/state/store.ts:1611-1635` | `toAcpMcpServersForBackend` 仅 `bundled` 返回本地条目；迁移时自动授予 `bundled`；`SharedLibrary` 关闭时仍是 bundled-only。**2026-12-23 已完成**：`SharedLibrary` 开启时所有后端（含 bundled）统一走注册表 + grant，解析失败改为 fail-closed；迁移对已存在条目也显式授予 bundled，注册表页标注该授权可见可撤销；本地 MCP 页在共享库关闭/开启时分别标注继承方式与迁移回滚说明。 | 统一走 host 注册表 + 逐后端 grant（FR-011）；`bundled` 的迁移自动授予与其他后端授予同页可见、可撤销；关闭 `SharedLibrary` 时至少标注“仅内置 goose 自动继承”。 |
| B2 | 模型/provider 设置无后端门禁 | `ui/src/components/settings/ModelSettings.tsx`；`apps/desktop/src-tauri/src/provider_models.rs:102-112`；`ui/src/components/SettingsDialog.tsx:425` | 默认“模型”页直接读写 `goose-home/.../custom_providers`，不检查当前活动后端；外部后端活动时仍显示且可编辑，没有任何“只影响 goose”的说明。**2026-12-23 已完成**：`backend_list` 条目新增 `providerConfig` 字段（仅 Zoder 管理 provider 配置的后端为 true，当前为 bundled）；模型页按该字段列出作用域，并在活动后端不管理 provider 配置时提示“由该后端自行配置”。 | 把 provider 配置建模为 goose 后端的配置能力（能力或 profile 配置字段），而不是 bundled 的身份证；外部后端显示“provider 由该后端自行配置”，模型页标明作用范围。 |
| B3 | bundled 未进入 `backend_list`，前端各处手写 | `apps/desktop/src-tauri/src/bootstrap.rs:582-588`；`ui/src/App.tsx:267`、`:292`、`:310`；`ui/src/components/onboarding/BackendDiscoveryWizard.tsx:543`；`ui/src/components/settings/McpRegistrySettings.tsx:501`；`ui/src/components/settings/DiagnosticsSettings.tsx:41-62`；`ui/src/components/TerminalBackendPanel.tsx:62`；`ui/src/components/settings/OrchestrationPolicySettings.tsx:23-47`；`ui/src/components/settings/FeatureSettings.tsx:78` | `backend_list` 不返回 bundled；6 个组件共 12 处手写 bundled 条目/选项（`ui/src/App.tsx` 3、发现向导 1、MCP 注册 1、诊断 2、终端面板 3、编排策略 2）；`OrchestrationPolicySettings` 用 `id === "bundled"` 判定 trusted。 **2026-12-23 已完成**：`backend_list` 返回的 `profiles` 首项为 `builtin: true, trusted: true` 的 bundled 条目；UI 通过 `isBuiltinBackend` / `isTrustedBackend` / `backendLabel` 消费，6 个组件不再自行拼造 bundled 条目。 | `backend_list`（或共享 selector）返回 bundled 条目并带 `builtin: true` / `trusted: true` 字段；UI 不再拼造 profile、不再按 id 判信任。这是“bundled 只是一个预装 profile”的落地点。 |
| B4 | 技能投影按 id 硬编码目录 | `apps/desktop/src-tauri/src/library.rs:399`、`:894`、`:909` | `"bundled" \| "goose" => ".agents/skills"`，`"claude" => ".claude/skills"`；同时存在 id `bundled` 与预设 id `goose` 两种写法。**2026-12-23 已完成**：`BackendProfile` 持久化声明 `preset`（向导创建时写入、编辑时保留），`backend_list` 透出；`library.rs` 用事实基线表把预设映射到目录，binding 按稳定 scope（`shared`/预设 id）匹配，stub 授权按 profile 声明的预设解析，不再匹配实例 id；旧 profile 无 `preset` 时按 argv 保守推断（精确参数或同一 npm 包任意版本），编辑表单在命令改动后清除过期预设。 | 投影目标由后端声明/事实基线（`docs/compatibility/acp-backends.md`）按类型或预设查表，不按实例 id 字符串匹配。 |
| B5 | 待复核：MCP 配置页挂在 `tools` 能力 | `ui/src/components/settings/McpSettings.tsx:32` | 禁用逻辑用 `useCapability("tools")`；若该页管理的是可被任意后端消费的本地 MCP 注册表，则门禁对象不对。 | 复核该页数据来源后决定：属于 goose 扩展则改名为 goose MCP 扩展能力；属于共享注册表则改挂 `SharedLibrary`/注册表可用性。 **2026-12-23 复核并修复**：该页混合两种来源——本地旧列表属于内置 goose 回退配置（仅“测试连接”依赖 goose `tools` 扩展），共享注册表属于 `SharedLibrary`。已移除整页 `tools` 门禁：共享注册表面板按 `SharedLibrary` 显示、不受活动后端能力限制，本地列表始终可编辑；仅测试连接按钮在 `tools=off` 时禁用并显示 `UnsupportedNotice capability="tools"`。 |

## C 展示不对等

| # | 项 | 位置 | 现状 | 建议 |
| --- | --- | --- | --- | --- |
| C1 | 保护说明只给外部后端 | `ui/src/components/BackendProtectionNotice.tsx:11` | `bundled` 与 `terminal` 直接返回 `null`；外部后端显示“不继承补丁”的警告。**2026-12-23 已完成**：所有后端都显示“后端保障范围”矩阵——bundled 列出 Zoder 补丁提供的项与桥保障，外部列出不保障项与桥保障，terminal 列出结构化能力降级。 | 改为每个后端都显示的“保障范围”状态行：bundled 列出 Zoder 补丁提供的项（工作区信任、命令策略、输出脱敏、secret broker）；外部列出桥保障项与不保障项；terminal 列出降级项。差异从“警告”变成“能力/保障矩阵”。 |
| C2 | “恢复内置后端”措辞 | `ui/src/components/settings/BackendSettings.tsx:1441-1458`；`ui/src/components/BackendStatusBanner.tsx`（`onRestoreBundled`） | 外部后端活动时按钮文案是“恢复内置后端”，把 bundled 定位成兜底/复位。**2026-12-23 已完成**：设置页按钮与错误横幅统一改为“切换到内置 goose”，横幅回调改为 `onSwitchToBundled`，store 动作改为 `switchToBundledBackend`，只描述动作。 | 改为“切换到内置 goose”；错误横幅的兜底按钮只描述动作，不暗示其他后端是临时状态。 |
| C3 | 名称与排序 | `ui/src/App.tsx:267`、`:292`、`:310`；`ui/src/components/settings/McpRegistrySettings.tsx:501`；`ui/src/components/settings/BackendSettings.tsx:1425-1436` | 统一称“内置 goose”，且在所有选择器中固定排第一。**2026-12-23 已完成**：名称统一为“goose（内置）”，设置页内置卡片加“预装”徽标；`backend_list` 改为默认后端优先、其余按名称排序（不按内置身份置顶），选择器按列表顺序展示。 | 统一为“goose（内置）”或 profile 名 + “预装”徽标；排序按默认后端或名称，不按内置身份置顶。 |

## 建议顺序

1. **B3**：让 bundled 进入后端列表并带 `builtin`/`trusted` 字段，消除 6 个组件里的 12 处手写与按 id 判信任（机械改动，收益最大）。**2026-12-23 已完成**：`backend_list` 返回的 `profiles` 首项为 `builtin: true, trusted: true` 的 bundled 条目；UI 通过 `isBuiltinBackend` / `isTrustedBackend` / `backendLabel` 消费，6 个组件不再自行拼造 bundled 条目。
2. **C1**：保护说明对所有后端展示为保障矩阵。 **2026-12-23 已完成**。
3. **B2**：模型/provider 设置标注作用范围并纳为 goose 配置能力。 **2026-12-23 已完成**。
4. **B1**：本地 MCP 继承收口到 grant 模型，bundled 自动授予显式可见。 **2026-12-23 已完成**。
5. **B4**：library 投影目录查表化。 **2026-12-23 已完成**。
6. **C2/C3**：措辞与排序统一。 **2026-12-23 已完成**。

## 验证

盘点阶段为只读；B1–B5、C1–C3 的修订已于 2026-12-23 在 `feat/b3-bundled-backend-list` 分支逐项完成并提交。各项初始位置为盘点时 `main` 工作区源码行号，修订后行号可能偏移。
