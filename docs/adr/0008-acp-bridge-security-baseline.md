# ADR 0008：安全与观测基线下沉到 ACP 桥层，goose 补丁只保留进程内能力

- 状态：已采纳
- 日期：2026-12-24
- 相关 ADR：[0009](0009-backend-contract-layers.md)
- 相关规格：[`multi-backend`](../specs/multi-backend/PRODUCT.md)、[`command-policy`](../specs/command-policy/PRODUCT.md)、[`workspace-trust`](../specs/workspace-trust/PRODUCT.md)、[`differentiation-visibility`](../specs/differentiation-visibility/PRODUCT.md)
- 相关代码：`apps/desktop/src-tauri/src/acp_bridge.rs`、`apps/desktop/src-tauri/src/acp_proxy.rs`、`ui/src/components/BackendProtectionNotice.tsx`、`patches/goose/`（77 个 `.patch`，截至 2026-12-24）

## 背景

Zoder 的差异化保护（工作区信任、命令策略、工具输出脱敏、密钥代理、hooks 兼容等）目前以 goose 补丁实现，只作用于内置 goose v1.64.0（见 `patches/goose/README.md`）。外部 ACP 后端与远程工作区不继承这些保护；界面的后端保障矩阵已如实说明（`ui/src/components/BackendProtectionNotice.tsx`），但这也意味着：

- 差异化安全价值随多后端推广被削弱：用户启用更多后端后，受保护的范围反而变小。
- 每个补丁都增加升级 goose 的成本。2026-12-24 审计记录为 75 个补丁、新增 15,214 行；修订轮新增 0076/0077 后为 77 个 `.patch`。

同时，所有后端流量都经过 Zoder 的本机回环桥（见 [ADR 0007](0007-acp-backend-transport-modes.md)）。桥已经承担票据鉴权、方法级转发、审批路由、MCP 凭据解析与授权注入；在桥层做跨后端的统一观测与安全基线不需要新进程或新拓扑。

约束：桥只能看到和修改 ACP JSON-RPC 消息，无法替代外部后端进程内部、在模型请求构造前发生的拦截（例如 goose 提示注入或模型上下文内的工具结果改写）。因此本 ADR 不承诺桥层等价于 goose 进程内保护，只把桥层可观察、可可靠执行的部分做成所有后端共享的基线。

## 决策

1. 把可在 ACP 消息层统一实现的安全与观测能力放进 Zoder 桥层，作为所有后端的基线，至少包含：审批与提问的归属与路由、方法级审计、转录与落盘面脱敏（工具输出在 UI 与会话记录中保持 `[redacted]`；明确这不能撤回已进入外部模型上下文的内容）、跨后端用量与本地指标采集。第二批候选：在桥层对 permission 请求做策略提示或阻断（仅在 fail-closed 且不误伤既有路径时合入）。
2. 只能存在于 goose 进程内的能力（模型上下文注入前拦截、hooks 加载、trust 快照过滤、能力画像、工具参数修复等）保留为补丁；每个补丁在 `patches/goose/README.md` 标注「桥层可统一 / 只能 goose 内 / 可提上游」、上游状态与迁移目标。
3. 补丁预算：v0.6 前补丁数或新增行数较 2026-12-24 基线下降 ≥30%，v0.8 前下降 ≥50%；通过迁移到桥层、把通用能力提给上游 goose、删除被取代补丁达成，不通过删测试或降低安全边界达成。
4. 保护矩阵的事实基线固定为三类：所有后端桥基线 / 仅内置 goose 补丁 / 不保障；界面与线程页按此标注（关联 `differentiation-visibility` FR-004）。
5. 未信任工作区与命令策略在外部后端的覆盖只能依赖桥层可观察的部分；界面与文档不得宣称与内置 goose 等价。

## 备选方案

- **给每个后端重复实现补丁**：外部后端闭源或不可控，无法对每个后端维护补丁分支；上游变化会带来多份维护成本，否决。
- **保持现状，只在文档与矩阵如实说明**：已在做，但不能把安全差异化扩展到多后端，且补丁成本随时间上升，只适用于短期。
- **把 Zoder 做成强制网关或沙箱**：超出多后端规格的非目标，本机执行模型下也无法完整拦截；否决。
- **停止支持外部后端**：放弃「多后端统一」主定位，否决。

## 影响

- 正面：所有后端获得一致的审批归属、审计、落盘脱敏与用量基线；保护矩阵的差异化更容易解释；补丁升级成本下降。
- 负面：桥层逻辑增加，需要复杂度跟踪与回归测试；部分保护承诺比 goose 进程内更窄，文案必须如实表达；桥层策略可能误伤外部后端，需要独立回退开关。
- 需要同步更新：`docs/specs/multi-backend/TECH.md` 的保护矩阵章节、`docs/compatibility/acp-backends.md` 的事实基线、`ui/src/components/BackendProtectionNotice.tsx` 的文案、`README.md` 的已知限制。

## 回滚

- 桥层能力各自带内部开关或配置项；回退时关闭对应能力即恢复 ADR 0007 的纯透传转发，不改变消息内容。
- 补丁迁移只增删对应补丁条目；回退时恢复补丁并重建 sidecar（`scripts/build-goose.ps1`）。
- 不修改持久化格式；审计与指标数据可删除重建。

## 验证

- 桥层脱敏/审计/审批路由的 fixture 测试：外部后端与内置后端各一份 ACP 消息样本（`ui/e2e/fake-agent.mjs`、Rust 集成测试）。
- 保护矩阵测试覆盖三类后端的文案与分类（`ui/src/components/BackendProtectionNotice.test.tsx`）。
- 补丁预算以 `patches/goose/*.patch` 计数与 `git diff --stat` 比对记录在 `patches/goose/README.md`。
