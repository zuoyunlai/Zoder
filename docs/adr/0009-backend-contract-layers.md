# ADR 0009：多端总控采用后端契约分层，内置 goose 以深度契约提供进程内能力

- 状态：已采纳
- 日期：2026-12-24
- 相关 ADR：[0007](0007-acp-backend-transport-modes.md)、[0008](0008-acp-bridge-security-baseline.md)
- 相关规格：[`backend-contract`](../specs/backend-contract/PRODUCT.md)、[`multi-backend`](../specs/multi-backend/PRODUCT.md)、[`differentiation-visibility`](../specs/differentiation-visibility/PRODUCT.md)
- 相关代码：`apps/desktop/src-tauri/src/acp_bridge.rs`、`apps/desktop/src-tauri/src/bridge_policy.rs`、`ui/src/backendCapabilities.ts:34`、`ui/src/components/BackendProtectionNotice.tsx:5`、`patches/goose/LEDGER.md`

## 背景

Zoder 的定位是“多后端总控台”：外部 ACP 后端是一等公民；内置 goose 是集成度最高的随包 CLI，与 App 同一安装包分发。这决定了两件事：

1. 深度能力不能平摊到所有后端。外部 CLI 不可控，只能在 ACP 消息层提供桥基线；只有随包 goose 能被 Zoder 在进程内改造，提供信任门禁、命令策略、密钥清理、模型上下文脱敏、hooks/技能语义等保证。这是产品差异点，不是历史包袱。
2. 当前以 77 个补丁承载这些深度能力（+15,491 / −1,130 行，32/77 触达 oi-kit 或 goose 状态机内部；见 `patches/goose/LEDGER.md`），升级成本已可量化：v1.64.0 预检 37/77 可应用。ADR 0008 只解决了“安全与观测下沉到桥层”，没有回答深度能力如何组成稳定契约、如何避免补丁无限增长、如何在不牺牲深度集成的条件下减负。

## 决策

1. 采用四层结构，层与层之间不得越级冒充：
   - 产品层后端无关：UI、线程/会话模型、`.zoder/` 资产（命令规则、技能、代理、hooks、上下文）、MCP 注册表只维护一份，由各后端适配器投影。
   - 桥层是所有后端共享的保障基线：只做 ACP JSON-RPC 可观察、可可靠执行的能力（审批归属与路由、方法级审计、显示与落盘面脱敏、跨后端用量与指标）；文案如实标注“桥基线”，不宣称等价于进程内保证。
   - 深度能力层是仅随包 goose 提供的“Zoder 深度契约”：以带版本的**能力清单（capability ID + 层级 + 状态）**在启动/握手时声明，UI 与宿主按能力门控，不得按 `agentInfo.name` 或版本号硬编码。每个能力对外三态呈现：完整 / 桥层部分 / 不可用；缺能力必须优雅降级并说明原因，不得把外部后端标成完整。
   - 上游层：通用缺陷与兼容能力（Windows 兼容、EFS rename 回退、provider 可靠性、hooks 生命周期、技能/代理语义等）按主题提给 goose 上游，上游接受并进入固定版本后删除本地补丁。
2. 深度能力的边界固定为“进程内且 Zoder 私有”的一格：工作区信任快照与过滤、命令策略、密钥环境清理与密钥代理、进入模型上下文前的工具输出脱敏、Claude hooks 兼容、技能/代理 frontmatter 语义、为 Zoder UI 定制的 ACP 扩展（结构化 diff、outcome、fork/regenerate、suggest、工具标题本地化等）。凡桥层可观察、可可靠执行的，不得新增进程内补丁。
3. 深度能力的最终实现形态：上游 goose（固定 tag）+ 少量“缝隙补丁”（只暴露进程内拦截点/扩展点）+ Zoder 第一方扩展（策略、信任、脱敏、密钥、hooks 兼容等私有逻辑）。向上游争取稳定的拦截口；在上游提供前，补丁即长期维护税，按子系统治理而非按数量堆叠。每个补丁必须能追溯到一个能力 ID 或维护类别（测试/格式、上游候选），并在台账记录上游状态。
4. 补丁预算只考核“Zoder 私有进程内增量”（补丁数或新增行数，v0.6 前较 2026-12-24 基线下降 ≥30%，v0.8 前 ≥50%）；纯测试/格式维护补丁（C 类）单独记账，不算产品补丁。预算只能通过迁桥层、上游化、删除被取代补丁达成，不得删测试或降低安全边界。
5. 交付与版本：内置 sidecar 与 App 同安装包、同版本、同签名，构建可复现、哈希锁定、不依赖运行时下载；契约版本独立于 goose 版本（goose 升级只要契约不变，UI 不改）；sidecar 缺失或握手失败必须报错并给出修复路径，不得静默回退到 PATH 中的未打补丁 goose；升级是发布事件（补丁兼容门、全量补丁测试、e2e 一起走），节奏跟随产品，不追每个上游 tag。
6. 新能力准入先回答三问并记录：桥层能否观察/可靠执行？上游是否会接受？是否必须进程内、挂在哪份能力 ID 下？三者答清才决定落层。每个深度能力须可单独关闭并回退到桥基线，回退后 UI 三态如实降级、不丢数据。

## 备选方案

- **追求零补丁**：等于把 goose 降格为又一个外部 ACP 后端，放弃进程内信任、策略与上下文脱敏，削弱“集成度最高”的定位；否决。
- **转为长期 fork 分支**：与补丁一样依赖 goose 内部 API，冲突成本不降，反而增加 rebase/合并与发布负担；否决。
- **给每个外部后端重复实现补丁/私有协议**：外部后端闭源或不可控，无法维护多份分支；否决。
- **把深度能力全部下沉到桥层**：桥只能看到 ACP JSON-RPC，无法在模型请求构造前拦截，也无法替代 trust 过滤与 hooks 执行；只能覆盖可观察部分，否决。

## 影响

- 正面：用户只看到一个 Zoder；外部后端获得统一桥基线，内置 goose 以可协商、可降级、版本化的深度契约拉开差距；补丁增长有预算与去向，通用能力回馈上游后维护成本随版本下降。
- 负面：新增能力清单与三态呈现需要维护（约一份版本化清单 + UI 映射）；“深度契约”早期仍由补丁实现，上游未提供拦截口前维护成本不会自动下降；三态文案与矩阵需要与实现同步，否则会出现“声称完整”的一致性问题。
- 需要同步：`docs/specs/backend-contract/`、`docs/specs/multi-backend/TECH.md`、`docs/specs/differentiation-visibility/PRODUCT.md`（保护矩阵口径）、`docs/compatibility/acp-backends.md`、`ui/src/components/BackendProtectionNotice.tsx`、`patches/goose/LEDGER.md`、`docs/product-strategy.md`。

## 回滚

- 决策级：退回 ADR 0008 + 现有补丁台账，停止新增契约层，不改现有功能。
- 能力级：每个深度能力保留关闭开关/配置项，关闭后回退为桥基线并如实显示三态降级；关闭不影响已存在的用户数据与资产。
- 补丁级：迁移或上游化只增删对应补丁条目；回退时恢复补丁并执行 `scripts/build-goose.ps1` 重建 sidecar。
- 不修改持久化格式；能力清单本身版本化，可回滚到上一版本清单。

## 验证

- 能力清单与三态呈现：`backend-contract` AC-001～AC-004 对应测试（清单解析、按能力门控、三态渲染、缺能力降级）。
- 内置 sidecar 交付与防静默回退：启动路径测试覆盖 sidecar 缺失/握手失败时拒绝静默使用 PATH goose。
- 补丁↔能力映射与预算：`scripts/check-patch-weight.ps1` 与 `patches/goose/LEDGER.md` 覆盖 77/77 补丁归属，预算只统计私有进程内增量。
- 升级兼容：`scripts/check-patch-compat.ps1 -Pinned` 与 `scripts/test-goose-patches.ps1 -Full` 在每次 goose 升级时通过。
- 保护矩阵一致性：`ui/src/components/BackendProtectionNotice.test.tsx` 与 `differentiation-visibility` AC-004。
