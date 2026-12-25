# 后端契约分层与深度能力协商 — Tech

- 关联 `PRODUCT.md`：`docs/specs/backend-contract/PRODUCT.md`
- 关联 ADR：`docs/adr/0009-backend-contract-layers.md`

## 现状代码

- 能力判定：`ui/src/backendCapabilities.ts:34` 定义 `CapabilityId`，`:103` 的 `availability()` 计算握手声明与探测结果；`ui/src/state/store.ts:2102` 按 `(backendId, generation)` 记录能力探测。
- 桥基线：`apps/desktop/src-tauri/src/acp_bridge.rs` 承担审批路由、帧脱敏与方法级审计；`apps/desktop/src-tauri/src/bridge_policy.rs` 对审批请求附加桥策略提示。
- 保护矩阵：`ui/src/components/BackendProtectionNotice.tsx` 的 `protectionLines` 由 `ui/src/backendContract.json` 与当前后端握手生成三类保护态；`PROTECTION_MATRIX_KINDS` 只保留三个后端种类的显示标签。
- 深度能力载体：`patches/goose/*.patch` 共 52 个（v1.64.0；2026-12-25 外移与按子系统合并后，含 0078 深度契约握手），分类与重量基线在 `patches/goose/LEDGER.md` 与 `scripts/patch-weight-baseline.json`；`scripts/check-patch-weight.ps1` 统计补丁数、私有进程内增量与内部层触达；`scripts/build-goose.ps1` 按 tag 重置、顺序应用补丁并构建 sidecar。
- 契约清单与映射（2026-12-25 已落地）：`ui/src/backendContract.json`（契约版本 1.0.0、4 个桥基线能力、7 个深度能力）；`ui/src/backendContract.ts` 提供 `readDeepContract` / `deepProtectionState` / `contractSnapshot`；`apps/desktop/src-tauri/src/goose.rs:547` 的内置 sidecar 解析已不做 PATH 裸名回退；`patches/goose/capability-map.json` 覆盖当前 51 个补丁；`scripts/check-backend-contract.mjs` 校验清单、0078 握手与归属表一致并接入 presubmit。
- 交付：sidecar 由 `scripts/build-goose.ps1` 生成到 `apps/desktop/src-tauri/binaries/zoder-engine-*.exe`，由 Tauri 启动；握手未声明深度契约时由 UI 三态降级（不再展示“完整”），内置 sidecar 缺失时启动报错并给出修复路径。
- 状态（2026-12-25）：能力清单、0078 握手声明、三态保护矩阵（`BackendProtectionNotice` 与 `CapabilityGuide`）、补丁归属与私有增量预算已落地并有单测/门禁；设置页与“关于”页尚未单独展示契约版本（诊断导出已包含）；安全边界不提供用户关闭开关，能力缺失只做如实降级（FR-009 于 2026-12-25 收敛为宪法 III 兼容的降级语义）。

## 方案要点

1. **能力清单（单一事实来源）**
   - 在 `ui/src/backendCapabilities.ts` 的 `CapabilityId` 之上扩展 `DeepCapability` 结构：`{ id, layer, scope, guarantee, bridgeFallback, probe }`，并单独维护 `contractVersion`。
   - 清单以版本化清单文件维护（建议放 `ui/src/`，由脚本校验/生成 Rust 侧可读副本），避免两端手写漂移；Rust 桥只消费 capabilityId 与版本用于握手校验和诊断，不复制业务文案。
   - 保护矩阵 `BackendProtectionNotice.tsx` 改为从清单 + 当前后端握手/探测结果生成，删除静态文案列表（AC-001、AC-004）。
2. **绑定与握手（FR-002、FR-003、FR-005）**
   - 随包 goose 在 ACP `initialize` 的 `_meta.zoder.deepContract` 中返回 `{ version, capabilities: [{ id, level }] }`；桥记录最近一次握手并按 `(backendId, generation)` fencing（复用 `multi-backend` 的 generation 规则）。
   - 三态计算：`完整` = 当前是随包 sidecar ∧ 握手声明包含该能力 ∧ 探测通过；`部分` = 桥层有对应基线能力且已启用；`不可用` = 其余。外部/远程/终端后端跳过进程内分支，最多为 `部分`。
   - 契约版本与 goose 版本分别记录在诊断信息；goose 版本升级不改门控，只有契约版本或能力 ID 变化才改。
3. **交付校验（FR-004）**
   - `scripts/build-goose.ps1` 构建时写入契约版本戳（随二进制元数据或握手字段）；app 启动记录 sidecar 路径、版本与哈希。
   - Tauri 启动路径：sidecar 缺失、哈希不符或握手未返回 `deepContract` 时返回错误与修复指引（重装/修复安装包），禁止静默回退 PATH goose（消除审计 S5）。
4. **补丁台账与预算（FR-006、FR-007、FR-008）**
   - 机器可读归属表为 `patches/goose/capability-map.json`（`capabilityId` 或维护类别 `test-format` / `upstream-candidate` / `bridge-candidate`，以及 `upstreamStatus`）；`scripts/check-patch-weight.ps1` 校验：无归属 => 失败；`LEDGER.md` 只做摘要。
   - 新增预算字段：`privateInProcessAdded`（排除测试/格式与上游已接受补丁）；v0.6/v0.8 预算只看该字段；C 类单独清单输出。
   - 新补丁评审模板加三问：桥层可观察？上游会要？能力 ID？缺一不得进补丁目录。
5. **减负路径（与 ADR 0009 一致）**
   - 先外移：已外移 0040（就绪探测改走上游 `/mcp-app-proxy` 鉴权路由）与 0005（桥转发内置 sidecar 时丢弃 `Origin`，不再放宽 goose 默认策略）；已外移内容型内置技能 0054/0056/0058/0059/0064（7 个方法论技能改由 Zoder `skill_pack` 投放到 goose 配置目录 `skills/`，语义与回滚见 `docs/specs/skill-layers/TECH.md` 修订）；已外移 0008 断线待审批重放（`acp_bridge.rs::relay_sidecar` 在存在未应答 `session/request_permission` 时保持 sidecar 连接并读空服务端帧，最多 600s；重连后 UI 的 `session/load` 走上游 `resend_pending_tool_permissions`，规格见 `attention-queue` 修订）。
   - 再上游化：Windows/持久化修复（0001、0010、0033、0035、0036、0038、0043、0011）、provider 可靠性 0007、hooks/技能通用修复按主题提 PR。
   - 剩下的私有进程内补丁按子系统合并治理（hooks、skills、policy/trust、acp-ui、windows-persist），目标减补丁数而不动安全边界。已完成第一轮（2026-12-25）：把连续且同能力归属的 19 个私有补丁合并为 5 个文件（claude-hooks 18→3、secret-hygiene 2→1、skill-agent-semantics 4→1），补丁文件 70→51、私有进程内 56→37，行为不变；映射见 `patches/goose/LEDGER.md`「按子系统合并治理」。
   - 终极形态：上游 tag + 少量缝隙补丁 + Zoder 第一方扩展（向上游争取拦截口后迁移私有逻辑）。

## 宪法检查

- [x] I. 规格先行：本规格与 ADR 0009 先于实现落盘；用户可见的三态呈现与降级路径已写入 PRODUCT。
- [x] II. 验证门禁：AC-001～AC-013 对应测试计划见下节，实现时接入 presubmit。
- [x] III. 安全边界：FR-007/NFR-001 明确不得以契约分层或补丁预算名义降低保护。
- [x] IV. 补丁与依赖：本规格不新增依赖或后台服务；补丁治理规则反而收紧补丁准入。
- [x] V. 许可证与来源：不复制第三方代码，仅引用路径与既有台账。
- [x] VI. 界面与文案：NFR-004 要求三态文案走 `t()` 且中英文成对。
- [x] VII. 简单优先与可回滚：能力清单复用现有 `backendCapabilities.ts`；每能力可关闭回退，清单版本可回滚。复杂度见“复杂度跟踪”。

## 风险

- 上游 goose 不提供拦截口：缝隙补丁与现有补丁的维护税长期存在；按子系统治理、逐主题上游化的路线不依赖上游接受。
- 契约版本与实现漂移：能力声明与实际行为不一致会导致 UI 误报“完整”；需要握手表单与探针测试（AC-002、AC-003）以及升版本 checklist。
- 启动校验误伤：开发构建或用户显式选择的外部后端可能被误拒；校验必须区分“随包 sidecar”与“用户显式选择的外部后端”，错误信息给出修复路径。
- 补丁归属校验的一次性成本：当前 51 个补丁（外移与合并前 76 个）需逐条补 capabilityId 或维护类别，已在 `capability-map.json` 一次性完成并由脚本门禁防止回退。
- 性能：三态计算与清单读取只发生在握手/状态变更时，不进入每轮推理热路径。

## 测试

- 清单与三态：`ui/src/backendCapabilities.test.ts`（清单 schema、重复 ID、三态计算、按能力门控）；`ui/src/components/BackendProtectionNotice.test.tsx` 增加矩阵来自清单的用例（AC-001、AC-002、AC-003）。
- 握手：Rust 桥测试覆盖 `_meta.zoder.deepContract` 解析、缺失/畸形时的降级与 `(backendId, generation)` fencing；fake backend 不声明契约时不得完整（AC-002、AC-005）。
- 交付校验：启动路径测试覆盖 sidecar 缺失/损坏/握手失败三种情形，断言没有 PATH goose 启动（AC-004）。
- 台账与预算：`scripts/check-patch-weight.ps1` 与 `scripts/check-backend-contract.mjs` 覆盖当前全部补丁（51/51）归属校验、预算口径（`privateInProcessAdded`）与维护类别单独清单（AC-006、AC-007、AC-008）。
- 降级回退：部分声明/缺失契约测试断言只降级缺项、其余保持完整、会话可用、数据保留（AC-009）。
- 安全与回归：既有工作区信任、命令策略与脱敏测试全绿；`npm --prefix ui test -- --run`、Rust 测试与 e2e（AC-010、AC-011）。
- 诊断与 i18n：诊断导出快照测试与 `ui/src/i18n.test.ts`（AC-012、AC-013）。

## 回滚

- 决策级回滚：把 ADR 0009 状态改为 `已取代`/`废弃` 并回到 ADR 0008 现状；能力清单保留但 UI 回退到静态保护矩阵，不迁移数据。
- 能力级：每个深度能力在清单中有开关，关闭即回退到 `bridgeFallback` 描述的行为；清单版本号可回滚到上一版本。
- 交付级：恢复 `scripts/build-goose.ps1` 的旧 sidecar 与旧启动校验；sidecar 二进制可原子替换。
- 补丁级：只增删 `patches/goose/*.patch` 条目并重建 sidecar；不涉及持久化格式。

## 复杂度跟踪

| 违反项 | 为什么需要 | 更简单方案为何不够 |
| --- | --- | --- |
| 新增版本化能力清单与三态计算（跨 UI/Rust/文档的单一事实来源） | 外部与内置后端的保障差异需要可协商、可测试、可回滚，不能靠静态文案 | 继续在 UI 硬编码保护矩阵：无法随握手与能力探测变化，容易出现“外部后端被标完整”的不一致（AC-003/SC-004），也无法沉淀契约版本（FR-005） |
| 补丁台账新增归属/预算字段与校验 | 当前 51 个补丁必须可追溯到能力，预算只考核私有进程内增量 | 只靠人工台账：无法在 presubmit 阻止无归属补丁与预算口径漂移（AC-006/SC-003） |
