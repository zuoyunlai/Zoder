# goose 补丁台账（2026-12-24）

> 2026-12-25：新增 `0078-deep-contract-handshake.patch`；外移 `0005`、`0008`、`0040` 与内容型内置技能 `0054`、`0056`、`0058`、`0059`、`0064`；并按子系统把 19 个私有补丁合并为 5 个（见文末「按子系统合并治理」）。当前共 **51 个**补丁文件；能力归属与私有增量预算以文末「能力归属与私有增量预算（2026-12-25）」与 `capability-map.json` 为准。下文「77/77 分类」表与逐补丁行是 2026-12-24 基线记录，保留旧编号供追溯。

- 基线：2026-12-24 基线为 `patches/goose/*.patch` 共 **77 个**（0001–0077）；2026-12-25 三批外移并合并后为 **51 个**；2026-12-26 适配 v1.64.0 并新增 0079 后为 **52 个**。当前全部作用于内置 goose v1.64.0（commit `360f14ee`，2026-12-26 由 v1.63.0 升级）。
- 依据：[ADR 0008](../../docs/adr/0008-acp-bridge-security-baseline.md)、[`docs/product-strategy.md`](../../docs/product-strategy.md)、2026-12-24 审计 §7.3。
- 分类口径：
  - **A 桥层可统一**：可在 Zoder ACP 桥的消息层为所有后端提供等价或更窄的保护，迁走后补丁可收窄/删除。
  - **D 可提上游**：通用能力强于 Zoder 私有需求，适合向 goose 上游提交 PR/issue。
  - **C 测试/格式维护**：只修上游测试环境或格式化，上游更新后删除。
  - **H 只能 goose 内（hooks 兼容）**、**K 技能/代理**、**P ACP/会话/界面适配**、**M 模型/供应商/工具修复**、**S 安全/Windows/持久化/策略（进程内）**。
- 回滚：任一补丁回滚均删除对应 `.patch` 后执行 `scripts/build-goose.ps1` 重建 sidecar；不涉及数据迁移。每个补丁的详细内容与人工验收见 [`README.md`](README.md)。

## 77/77 分类

| 类别 | 补丁编号 | 去向 / 说明 |
|---|---|---|
| A 桥层可统一 | 0006、0076（命令策略/审批强化）、0034、0048（工具输出脱敏） | 0006/0076：桥在 permission 请求处可观察，先做策略提示原型再决定是否收窄补丁（R3-3）；0008 已于 2026-12-25 外移到桥层（见文末）；0034/0048：桥层已对上游帧做显示/转录脱敏（`acp_bridge/ws_protocol.rs::redact_server_payload`），goose 补丁保留模型上下文侧脱敏，补丁不删，标注「双轨」 |
| D 可提上游 | 0001（Windows UTF-8 shell）、0011（定时任务中文名）、0047（session/fork 分支）、0072（hook 退出码与纯文本上下文）、0074（hook 上下文与工具配对） | 先提 issue/PR；未合并前保留 |
| C 测试/格式维护 | 0025、0044、0045、0046、0055、0068 | 上游更新后删除；不投新功能 |
| H 只能 goose 内 · hooks 兼容 | 0009、0013、0014、0015、0016、0017、0018、0019、0020、0021、0022、0023、0024、0026、0027、0028、0030、0031、0032、0063、0066 | hooks 由 sidecar 加载/执行，桥层不可替代；保留，优先复用上游已有实现 |
| K 只能 goose 内 · 技能/代理 | 0053、0057、0060、0061、0062、0065、0067、0069、0070、0071 | 技能加载、frontmatter、worktree 隔离与来源分层；内容型内置技能包已外移（2026-12-25） |
| P 只能 goose 内 · ACP/会话/界面适配 | 0002、0005、0012、0029、0037、0039、0040、0073、0075 | 结构化 diff、Tauri Origin、扩展列表、重生成、outcome meta、`/ready`、suggest、工具标题本地化；依赖 goose 协议扩展，保留 |
| M 只能 goose 内 · 模型/供应商/工具修复 | 0003、0004、0007、0049、0050 | 参数修复、能力画像、provider 重试、typesafe 判定、auto effort；在 goose 推理路径内，保留 |
| S 只能 goose 内 · 安全/Windows/持久化/策略（进程内） | 0010、0033、0035、0036、0038、0041、0042、0043、0051、0052、0077 | 跨盘 rename 回退、shell/MCP 环境清理、图片路径、secret broker、工作区信任快照、MCP env 优先级；进程内执行，桥只能审计/提示，保留 |

> 覆盖校验：2026-12-24 基线 0001–0077 共 77 个编号全部且仅出现一次（A 5 + D 5 + C 6 + H 21 + K 15 + P 9 + M 5 + S 11 = 77）；2026-12-25 外移 0005、0008、0040 与 0054/0056/0058/0059/0064 并新增 0078 后，当前 51 个（A 4 + D 5 + C 6 + H 6 + K 7 + P 8 + M 5 + S 10 = 51）。

## 候选迁移/减负顺序（R3-2 ~ R3-4）

1. **桥层显示/转录脱敏（已完成）**：`redact_server_payload` 与 `ServerFrameRedactor` 已覆盖内置 sidecar（`relay_server_frames`）、stdio 子进程（`pump_child_lines`）、远端明文 WebSocket（`pump_server_frames_redacted`）与 TLS WebSocket（`pump_tls_downstream`）。效果：外部后端工具输出/文本中的 token 模式在进入 UI 与转录前被等长掩码；不撤回已进入外部模型上下文的内容。
2. **桥层审批策略提示（R3-3，已做非阻断提示）**：`bridge_policy.rs` 对上游 `session/request_permission` 的 shell 高危模式注入 `params._meta.zoder.bridgePolicy` 警告，审批框显示提示；不阻断（避免外部后端无等价确认路径时误伤）；阻断式策略仍待后续评估。
3. **上游 PR（R3-4，2026-12-25 已发布）**：用 `gh` 核对了上游仍在线的线程并写了 3 份材料（见文末「上游吸收核查与对接草案」），**获 owner 明确批准后已于 2026-12-25 发布**：`0006`/`0076` 对应上游 #11399（维护者已定方向，与我方实现有四处冲突，**以评论形式贡献测试向量与 fail-open 缺陷确认，未提实现 PR**：[issuecomment-8057529472](https://github.com/aaif-goose/goose/issues/11399#issuecomment-8057529472)）；`0008` 对应 #11684（已有未合并 PR #11668，**以评论形式补充最小可验证行为与两个回归用例，未另开 PR**：[issuecomment-8057530538](https://github.com/aaif-goose/goose/issues/11684#issuecomment-8057530538)）；`0010`/`0033`/`0035`/`0036`/`0038` 的 EFS/跨设备 rename 回退提案**以新 issue 提交**：[aaif-goose/goose#14534](https://github.com/aaif-goose/goose/issues/14534)（0035 依赖 0006 新增文件、未随簇提交）。
4. **补丁预算**：目标 v0.6 前补丁数或新增行数较 2026-12-24 基线下降 ≥30%，v0.8 前 ≥50%；不通过删测试或降低安全边界达成。当前基线：77 个补丁（新增行数见 `scripts/check-patch-compat.ps1` 或 `git diff --stat` 记录）。

## 补丁重量与触达层基线（2026-12-24 实测）

- 统计口径：逐文件解析 `patches/goose/*.patch` 的 `diff --git a/<path>`（纯 unified diff 无该头时回退读 `--- a/<path>`）统计触达路径；新增/删除行按 hunk 状态计数（进入 `@@` 后逐行数 `+`/`-`，跳过 diff 与文件头）。该数字包含测试与补丁行，表示补丁体量，不等同于缺陷数或冲突概率；一个补丁可触及多层，按补丁文件名去重。
- 总计：**52 个补丁，+15,286 行 / -1,078 行**（v1.64.0 升级后；2026-12-25 为 51 个 / +15,264 / -1,062，本次 +22 新增行与 +16 删除行来自重生成上下文与 0079）。
- 触及层汇总：**11 个触及 `crates/oi-kit-*` 内部**；**25 个触及 `crates/goose/src/agents/state_machine*`**；两者交集 4 个；并集 **32/77 = 41.6%**。
- 头部体量：新增行最多的前 5 个补丁合计 **6,644 行（占全部 `+` 行 42.9%）**：
  - `0052-workspace-trust.patch`：+2,342 / -268（工作区信任快照与过滤面；进程内保护，不迁桥降级）
  - `0009-claude-settings-hooks.patch`：+1,605 / -128（Claude Code settings hooks；goose 内兼容，优先复用/上游化）
  - `0006-command-policy.patch`：+1,517 / -3（命令审批策略/学习；桥层候选，先等价原型再收窄）
  - `0030-claude-hooks-plugins.patch`：+593 / -28（Claude 插件 hooks；goose 内兼容，保留）
  - `0026-claude-hooks-compat-fixes.patch`：+589 / -70（hooks 生命周期修复；goose 内兼容，保留）
- 触达层图例：`oi-kit 内部` = 触及 `crates/oi-kit-*`；`goose 状态机内部` = 触及 `crates/goose/src/agents/state_machine*`；`oi-kit + 状态机` = 两者都触及；`其它适配面` = 未触及上述两类内部层的 goose/ACP/测试适配路径。触及层只描述修改位置，不改变上面 A/D/C/H/K/P/M/S 的去向分类。

### 77/77 触达层、体量与减重候选

<!-- PATCH-WEIGHT-TABLE:START -->
| 编号 | 类别 | 触达层 | + / - | 减重候选 / 说明 |
|---|---|---|---:|---|
| 0001 | D | 其它适配面 | +35 / -2 | 可提上游（D，Windows UTF-8 shell）；需授权后 issue/PR，接受前保留 |
| 0002 | P | 其它适配面 | +122 / -45 | ACP/会话/界面协议适配；保留，依赖 goose 扩展 |
| 0003 | M | oi-kit + 状态机 | +98 / -1 | goose 推理路径 + oi-kit 内部；保留修复，优先上游化/公开稳定修复，不迁桥 |
| 0004 | M | goose 状态机内部 | +224 / -3 | 模型/供应商/工具推理路径；保留，优先上游化 |
| 0005 | P | 其它适配面 | +32 / -1 | ACP/会话/界面协议适配；保留，依赖 goose 扩展 |
| 0006 | A | goose 状态机内部 | +1517 / -3 | 桥层候选：按 ADR0008 先原型策略提示/审批缓冲；无等价确认路径前不删 |
| 0007 | M | oi-kit 内部 | +142 / -2 | provider 路径保留；优先上游 oi-kit/goose；不重复嵌宿主 |
| 0009 | H | goose 状态机内部 | +1605 / -128 | goose hooks 兼容保留；优先复用/上游化，拆分体量不删保护 |
| 0010 | S | 其它适配面 | +13 / -2 | 进程内安全/Windows/持久化；原则上保留，仅可收窄纯辅助逻辑或上游化 |
| 0011 | D | 其它适配面 | +13 / -2 | 可提上游（D，定时任务中文名）；需授权后 issue/PR，接受前保留 |
| 0012 | P | 其它适配面 | +21 / -2 | ACP/会话/界面协议适配；保留，依赖 goose 扩展 |
| 0013 | H | goose 状态机内部 | +103 / -7 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0014 | H | goose 状态机内部 | +250 / -7 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0015 | H | goose 状态机内部 | +340 / -11 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0016 | H | 其它适配面 | +12 / -3 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0017 | H | goose 状态机内部 | +113 / -16 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0018 | H | goose 状态机内部 | +104 / -4 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0019 | H | goose 状态机内部 | +63 / -3 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0020 | H | 其它适配面 | +99 / -19 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0021 | H | goose 状态机内部 | +171 / -20 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0022 | H | 其它适配面 | +247 / -3 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0023 | H | goose 状态机内部 | +31 / -4 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0024 | H | goose 状态机内部 | +230 / -12 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0025 | C | 其它适配面 | +34 / -24 | 测试/格式维护；确认上游已不需后优先删除 |
| 0026 | H | goose 状态机内部 | +473 / -120 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0027 | H | goose 状态机内部 | +398 / -17 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0028 | H | goose 状态机内部 | +589 / -70 | goose hooks 生命周期修复保留；优先上游化，确认上游采用后再评估 |
| 0029 | P | 其它适配面 | +60 / -0 | ACP/会话/界面协议适配；保留，依赖 goose 扩展 |
| 0030 | H | 其它适配面 | +593 / -28 | goose 内 hooks 兼容保留；优先上游化，暂不作为首批删除 |
| 0031 | H | 其它适配面 | +178 / -1 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0032 | H | 其它适配面 | +274 / -21 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0033 | S | 其它适配面 | +11 / -3 | 进程内安全/Windows/持久化；原则上保留，仅可收窄纯辅助逻辑或上游化 |
| 0034 | A | 其它适配面 | +89 / -2 | 双轨：goose 上下文侧环境变量脱敏保留；桥层显示/转录脱敏已存在 |
| 0035 | S | 其它适配面 | +10 / -3 | 进程内安全/Windows/持久化；原则上保留，仅可收窄纯辅助逻辑或上游化 |
| 0036 | S | oi-kit 内部 | +37 / -5 | Windows/EFS 持久化修复；优先上游 oi-kit，接受前保留 |
| 0037 | P | oi-kit 内部 | +158 / -15 | ACP 结果元数据适配；保留，评估上游/稳定公开接口，不扩内部补丁 |
| 0038 | S | 其它适配面 | +29 / -10 | 进程内安全/Windows/持久化；原则上保留，仅可收窄纯辅助逻辑或上游化 |
| 0039 | P | oi-kit + 状态机 | +36 / -11 | 结果覆盖内部 + ACP；保留，优先上游化/稳定接口，不迁桥 |
| 0040 | P | 其它适配面 | +8 / -2 | ACP/会话/界面协议适配；保留，依赖 goose 扩展 |
| 0041 | S | 其它适配面 | +6 / -0 | 进程内安全/Windows/持久化；原则上保留，仅可收窄纯辅助逻辑或上游化 |
| 0042 | S | oi-kit 内部 | +6 / -0 | 进程内密钥清理必须保留；上游 oi-kit 修复可替代时再移除 |
| 0043 | S | oi-kit 内部 | +39 / -1 | Windows 路径修复；优先上游 oi-kit，接受前保留 |
| 0044 | C | 其它适配面 | +5 / -4 | 测试/格式维护；确认上游已不需后优先删除 |
| 0045 | C | 其它适配面 | +12 / -16 | 测试/格式维护；含 v1.63 新增 hint 测试的 env_lock 适配；确认上游已不需后优先删除 |
| 0046 | C | 其它适配面 | +12 / -0 | 测试/格式维护；确认上游已不需后优先删除 |
| 0047 | D | 其它适配面 | +335 / -4 | 可提上游（D，session/fork）；需授权后 issue/PR，接受前保留 |
| 0048 | A | 其它适配面 | +182 / -20 | 双轨：模型上下文侧 token 脱敏保留；桥层显示/转录脱敏已存在 |
| 0049 | M | 其它适配面 | +181 / -4 | 模型/供应商/工具推理路径；保留，优先上游化 |
| 0050 | M | 其它适配面 | +2 / -3 | 模型/供应商/工具推理路径；保留，优先上游化 |
| 0051 | S | 其它适配面 | +69 / -9 | 进程内安全/Windows/持久化；原则上保留，仅可收窄纯辅助逻辑或上游化 |
| 0052 | S | goose 状态机内部 | +2340 / -268 | 必须保留（进程内信任过滤）；v1.63 子目录 hints 适配后保留；不迁桥降保护 |
| 0053 | K | oi-kit 内部 | +492 / -9 | 技能 frontmatter 内部改造；先上游化/公开技能接口，不扩内部补丁 |
| 0055 | C | goose 状态机内部 | +10 / -6 | 测试/格式维护；确认上游已不需后优先删除 |
| 0057 | K | 其它适配面 | +425 / -1 | 技能/代理内部；内容型可逐步上游，不整批搬桥 |
| 0060 | K | goose 状态机内部 | +362 / -2 | 技能/代理内部；内容型可逐步上游，不整批搬桥 |
| 0061 | K | 其它适配面 | +167 / -17 | 技能/代理内部；内容型可逐步上游，不整批搬桥 |
| 0062 | K | oi-kit + 状态机 | +164 / -10 | 技能上下文隔离内部；保留能力，优先上游化/公开稳定扩展面 |
| 0063 | H | goose 状态机内部 | +543 / -10 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0065 | K | 其它适配面 | +45 / -33 | 技能/代理内部；内容型可逐步上游，不整批搬桥 |
| 0066 | H | goose 状态机内部 | +99 / -1 | goose 内 hooks 兼容；保留，优先复用/上游化 |
| 0067 | K | 其它适配面 | +154 / -1 | 技能/代理内部；内容型可逐步上游，不整批搬桥 |
| 0068 | C | 其它适配面 | +1 / -1 | 测试/格式维护；确认上游已不需后优先删除 |
| 0069 | K | goose 状态机内部 | +224 / -18 | 技能/代理内部；内容型可逐步上游，不整批搬桥 |
| 0070 | K | 其它适配面 | +80 / -0 | 技能/代理内部；内容型可逐步上游，不整批搬桥 |
| 0071 | K | 其它适配面 | +98 / -2 | 技能/代理内部；内容型可逐步上游，不整批搬桥 |
| 0072 | D | 其它适配面 | +91 / -37 | 可提上游（D，hook 退出码/纯文本上下文）；接受前保留 |
| 0073 | P | 其它适配面 | +79 / -0 | ACP/会话/界面协议适配；保留，依赖 goose 扩展 |
| 0074 | D | oi-kit + 状态机 | +210 / -3 | 可提上游（D，hook 上下文/工具配对，触 oi-kit）；接受前保留 |
| 0075 | P | 其它适配面 | +96 / -3 | ACP/会话/界面协议适配；保留，依赖 goose 扩展 |
| 0076 | A | 其它适配面 | +211 / -7 | 桥层候选（命令策略加固）；按 ADR0008 先评估外移等价性，不先删保护 |
| 0077 | S | oi-kit 内部 | +10 / -1 | 进程内 MCP env 优先级清理；必须保留，上游 oi-kit 修复后评估移除 |
<!-- PATCH-WEIGHT-TABLE:END -->

### B3 第一批候选清单（2026-12-24）

- **优先核实可删除（C 类测试/格式维护，6 个）**：0025、0044、0045、0046、0055、0068。逐项在当前固定 tag `v1.64.0` 与验证过的构建上确认上游是否已吸收；必须重建/全量补丁测试通过才可删，否则保留。
- **先原型后收窄（A 类）**：0006、0076（命令策略/审批强化）。按 ADR 0008 先证明桥层等价或更窄可接受路径，再决定是否迁移；0008 已外移（桥层在待审批未答复时保持 sidecar 连接，2026-12-25）；0034、0048 已双轨（桥层显示/转录脱敏 + 模型上下文侧保留），不删保护侧。
- **先上游后删除（D 类）**：0001、0011、0047、0072、0074。需要用户明确授权后才能开 issue/PR；上游接受并进固定版本前保留本地补丁，不先删。
- **触 `oi-kit-*` 的 11 个补丁**：0003、0007、0036、0037、0039、0042、0043、0053、0062、0074、0077。优先核实能否由上游公开修复/稳定接口替代；进程内安全修复（0042/0077 等）在等价替代前保留。
- **头部重补丁局部收窄**：0052、0009、0006、0030、0028。只允许在行为/保护等价且测试通过时收窄或上游化；不为了凑预算删除测试或削弱保护。
- **暂不动**：必须留在 goose 进程内的 hooks、技能/代理、工作流协议扩展、模型路径、安全/信任/脱敏逻辑；桥层或外部配置无法等价承接时保留。

### B3 试点结论（2026-12-24，固定 tag `v1.62.0`；升级 v1.63.0 后复核保留）

本轮逐一核读 C 类 6 个“最低风险”候选的实际改动后，判断它们目前都不是冗余补丁：

- `0025-windows-test-compat.patch`：修正 Windows 下测试路径分隔符、绝对路径样例与 CRLF 断言；直接删除会让对应 Windows 测试按原断言失败。
- `0044-rustfmt-test-assertions.patch`：格式化 `0025` 改动后的两处测试断言；删除会留下未通过 rustfmt 的测试代码。
- `0045-env-lock-tests.patch`：把全局 `GOOSE_PATH_ROOT` 修改改为 `env_lock` 保护，含 v1.63 新增 hint 测试的锁；删除会还原并行测试的环境变量竞争风险。
- `0046-logging-env-lock.patch`：为 `logging.rs` 测试设置临时根并使用 `env_lock`；删除会让日志测试落到真实配置目录并引入并行竞争。
- `0055-auto-effort-test-expectations.patch`：更新 auto-effort 行为调整后的上游测试期望；删除会让该测试按旧“空列表”断言失败。
- `0068-timeout-test-command.patch`：Windows 超时测试由 `timeout` 改为重定向 stdin 下可靠的 `ping`；删除会恢复 Windows 测试环境下的不可靠/失败风险。

结论：**本轮不删除、不迁移任何补丁，停在治理层（B1 + B2 已完成）；不宣称已达成补丁数量/行数下降。** 当前没有在固定 tag 上完成行为等价、重建 sidecar 与全量补丁测试的候选；按反哺报告“无安全可删项不硬凑”的约定，待升级到包含上游修复的 goose tag、取得上游 PR 接受，或桥层等价原型完成后，才进入下一轮真实减重。

## 能力归属与私有增量预算（2026-12-25，backend-contract / ADR 0009）

- 新增 `0078-deep-contract-handshake.patch`（acp-extensions）：`initialize` 握手在 `agentCapabilities._meta.zoder.deepContract` 声明契约版本 `1.0.0` 与 7 个深度能力 ID；与 `ui/src/backendContract.json`、`patches/goose/capability-map.json` 由 `scripts/check-backend-contract.mjs` 校验一致。
- 机器可读归属表：`patches/goose/capability-map.json`，覆盖当前全部 **51 个**补丁文件；`scripts/check-patch-weight.ps1` 校验：每个补丁必须且只能登记一个 `capabilityId`（属于 `ui/src/backendContract.json` 的 deep 清单）或一个维护类别，`upstreamStatus` ∈ {not-submitted, submitted, accepted, merged}；未归属即失败。
- **私有进程内（计入补丁预算）**：37 个 / +15,003 / −983
  - 注：以下名单中合并后的文件以文件名列出（如 `0013-claude-hooks-core`），其包含的原子子补丁编号见文末「按子系统合并治理」。
  - `workspace-trust`：0052
  - `command-policy`：0006、0076
  - `secret-hygiene`：5 个（0034、`0041-secret-env-scrub`、0048、0051、0077）
  - `claude-hooks`：8 个（0009、`0013-claude-hooks-core`、`0026-claude-hooks-compat-fixes`、`0030-claude-hooks-plugins`、0063、0066、0072、0074）
  - `skill-agent-semantics`：7 个（0053、`0057-skill-semantics`、0065、0067、0069、0070、0071）
  - `acp-extensions`：9 个（0002、0012、0029、0037、0039、0047、0073、0075、0078）
  - `model-reliability`：5 个（0003、0004、0007、0049、0050）
- **维护类别（不计入预算）**：`test-format` 6 个（0025、0044、0045、0046、0055、0068）；`upstream-candidate` 8 个（0001、0010、0011、0033、0035、0036、0038、0043）；`bridge-candidate` 0 个（0008 已外移）。
- 预算基线（2026-12-25 更新，`scripts/patch-weight-baseline.json`）：全部 51 个 / +15,264 / −1,062；私有进程内 37 个 / +15,003 / −983；触达层（按补丁文件数）oi-kit 11、state_machine 14、并集 21 = 41.2%。v0.6 前 ≥30%、v0.8 前 ≥50% 的减负目标按“私有进程内增量”考核，测试/格式与上游候选单独记账，不得通过删除测试或降低安全边界达成。

### 外移 0040 与 0005（2026-12-25）

- **0040-authenticated-ready-endpoint → 删除**：去掉 goose 的 `/ready` 端点；Zoder 就绪探测改走 goose 上游已有的鉴权路由 `GET /mcp-app-proxy?secret=<token>`（错误 token 返回 401；200 且页面含 `MCP App Sandbox` 才算就绪）。改动：`apps/desktop/src-tauri/src/goose.rs`、`ui/scripts/sidecar-contract.mjs`、`scripts/skill-trigger-eval.mjs`；上游 goose 不需任何改动。
- **0005-acp-tauri-origin → 删除**：不再放宽 goose 的默认 Origin 策略；Zoder 桥在把 WebView 的握手转发给内置 sidecar 时，由 `apps/desktop/src-tauri/src/acp_bridge/ws_protocol.rs::rewrite_head` 丢弃客户端 `Origin` 头——桥本身就是本机回环客户端，goose 只看到非浏览器连接。其余外部后端与直连路径的 Origin 校验不受影响。
- **效果**：补丁 78 → 76；私有进程内 63 → 61；新增行 15,543 → 15,503（私有 15,227 → 15,187，−40 行）；基线已同步。属于「先外移」第一批，不宣称已达成 −30% 预算。

### 上游吸收核查与对接草案（2026-12-25）

- **上游没有吸收我方任何能力**：在 `v1.64.0` 与 `main` 上检索 `read_section`、`toolCallLabelLanguage`、`truncate_last_user`、`GOOSE_DISABLE_GLOBAL_SKILLS`、`deepContract`、`include_shadowed`、`POWERSHELL_UTF8_PRELUDE`、`chcp 65001`、`windows_command_line`，全部 0 命中。**当前没有任何补丁可以因“上游已吸收”而删除。**
- **升级成本已量化**：`scripts/check-patch-compat.ps1 -Tag v1.64.0 -All` 实测 **36/76 可应用、40 个失败**。失败里 23 个是 hooks 兼容层（`tool_hooks.rs`/`session_hooks.rs`/`services.rs`/`hooks/mod.rs`/`ops_stop_hook.rs`），其余 17 个分散在 `summon.rs`、`oi-kit-agent/mcp/stdio.rs`、`skills/mod.rs`、`acp/server.rs` 等。EFS/rename 回退簇（0010/0033/0035/0036/0038）与 0078 在 v1.64.0 上均可应用。
- **0040 的外移在上游侧同样成立**：`v1.64.0` 的 `acp/mcp_app_proxy.rs:388` 仍提供 `/mcp-app-proxy` 路由并以 `token_matches` 校验 `?secret=`，模板仍含 `MCP App Sandbox`。
- **机器可读链接**：`patches/goose/capability-map.json` 新增可选字段 `upstreamIssue`（格式 `owner/repo#number`，由 `scripts/check-backend-contract.mjs` 校验；标记为 accepted/merged 的条目必须填）。当前已填 4 条：0006、0076 → `aaif-goose/goose#11399`；0008 → `aaif-goose/goose#11684`；0047 → `aaif-goose/goose#14464`。
- **三份材料已发布（2026-12-25，获 owner 批准后）**：`docs/goose/backport-candidates/0006-0076-command-policy.md` → #11399 评论；`0008-pending-approval-replay.md` → #11684 评论；`efs-rename-fallback-cluster.md` → 新 issue [aaif-goose/goose#14534](https://github.com/aaif-goose/goose/issues/14534)。文档内“上游提案草案”标题已改为“已发布的上游评论 / issue”。`docs/goose/upstream-triage.md` 基线同步到 v1.63.0 / 76 个补丁并补入上游 issue 列；`capability-map.json` 中 0010/0033/0036/0038 记 `upstreamStatus: submitted`、`upstreamIssue: aaif-goose/goose#14534`，0006/0076/0008 保持 `not-submitted`（只发了评论，未提交补丁），其 `upstreamNote` 记录评论链接。


### 外移内容型内置技能（0054/0056/0058/0059/0064，2026-12-25）

- **删除了 5 个内容补丁**：`0054-builtin-skill-pack`、`0056-methodology-skills`、`0058-sdd-ledger-skill`、`0059-plan-sdd-reference`、`0064-companion-skill`。它们只是往 `crates/goose/src/skills/builtins/` 写 7 个 Markdown 技能，不含逻辑。
- **新投放方式**：Zoder 自持技能内容放在 `apps/desktop/src-tauri/skills/*.md`（Rust `skill_pack.rs` 用 `include_str!` 内嵌）；`goose::prepare_goose_home` 把它们写入 `<goose 配置目录>/skills/<name>/SKILL.md` —— 这是 goose 既有的全局技能根（`Paths::config_dir()/skills`），无需任何补丁。技能探测环境会设 `GOOSE_DISABLE_GLOBAL_SKILLS=1`，因此 `skill_probe::prepare_probe` 另外把 7 个技能写进探测工作区的 `.agents/skills`（跳过与草稿同名的目录）。
- **托管规则**：`skills/.zoder-manifest.json` 记录上次写入的 sha256；文件缺失 → 写入；文件与上次写入一致 → 随新版本更新；文件被用户改过或不是 Zoder 写的 → 不覆盖。
- **语义变化**：7 个技能在 UI 里从「内置」层变为「全局」层（可编辑、可删除）；`~\.agents/skills` 的同名用户技能仍可覆盖它们；`~/.claude/skills` / `~/.config/agents/skills` 的同名技能则会被随包技能覆盖（此前内置层最低、用户技能胜出）。规格已同步：[skill-layers PRODUCT](../../docs/specs/skill-layers/PRODUCT.md)「修订（2026-12-25）」。
- **效果**：补丁 76 → 71；私有进程内 61 → 56；私有新增行 15,187 → 15,061（−126）。基线已同步。


### 外移 0008 断线待审批（2026-12-25）

- **删除了 `0008-pending-approval-replay.patch`**（+55 / −9，1 个文件 `acp/server.rs`）。原补丁把「客户端断开导致审批请求发送失败」从 `Permission::Cancel` 改为保留待审批，等 `session/load` 重放。
- **新做法（桥层）**：`apps/desktop/src-tauri/src/acp_bridge.rs` 的 `relay_sidecar` 记录服务端发来的 `session/request_permission` 请求 id（`ws_protocol.rs::note_server_permission_request`）与客户端应答（`note_client_permission_answer`）。当客户端断开而仍有未应答的审批时：
  - 不向 sidecar 发送 FIN、不透传客户端的 Close 帧（`pump_ws_client_frames` 的 `defer_client_close`）；
  - `to_client` 进入「读空」模式继续消费 sidecar 帧（`relay_server_frames` 的 `linger`）；
  - 关闭空闲 watchdog 对本连接的回收（避免 90s 心跳超时把连接掐掉），最多保持 `SIDECAR_LINGER_TIMEOUT`（600s），或在 `bridge_stop`（后端停止）时立刻关闭；
  - 宽限期内重连的 UI 在新连接上 `initialize` + `session/load`，goose 上游既有的 `resend_pending_tool_permissions` 重发待审批；用户作答后原会话继续。宽限期满仍无人应答 → 关闭连接 → goose 按上游行为 `Permission::Cancel`。
- **行为变化**：断线不再立刻把待审批判为取消；宽限期 600s 内可重连重放。相应规格已改：`docs/specs/attention-queue/PRODUCT.md` 的 «假设» 与 AC-004。
- **连带修订**：`0013-claude-hooks-core.patch` 内原 0019 的 `server.rs` hunk 上下文原先基于 0008 改过的代码，已按无 0008 的上游代码重算 context 与 hunk 计数（补丁内容仍是「审批时发 Notification hook」）。`capability-map.json` 删除 0008 条目（登记 70 个补丁，维护类别 bridge-candidate 归零）。
- **效果**：补丁 71 → 70；全部新增行 15,377 → 15,322（−55），删除行 1,129 → 1,120（−9）；私有进程内 56 个 / +15,061 / −1,041 不变（0008 原属维护类别 bridge-candidate，不计入私有预算）。
- **测试**：`acp_bridge.rs` 新增 2 个单测——有未应答审批时客户端 Close/断开后 sidecar 连接保持打开、且 Close 帧不透传（700ms 断言 + `bridge_stop` 后关闭）；无待审批时客户端断开照旧立即关闭。

### 按子系统合并治理（2026-12-25）

为达成「减补丁数而不动安全边界」，把**连续且同能力归属**的 19 个私有补丁合并为 5 个文件（只合并私有进程内补丁；维护类别与可能上游化的候选保持独立）：

| 合并后文件 | 原补丁（按应用顺序） | 个数 | 能力 |
|---|---|---|---|
| `0013-claude-hooks-core.patch` | 0013-mcp-tool-lifecycle、0014-prompt-hooks、0015-agent-hooks、0016-windows-hook-paths、0017-hook-status-messages、0018-precompact-subagent-stop、0019-notification-session-end、0020-hook-shell-field、0021-hook-compat-batch、0022-hook-specific-output-timeouts、0023-hook-matcher-contexts、0024-hook-async-block-feedback | 12 | claude-hooks |
| `0026-claude-hooks-compat-fixes.patch` | 0026-hook-compat-fixes、0027-frontmatter-hooks、0028-hook-lifecycle-fixes | 3 | claude-hooks |
| `0030-claude-hooks-plugins.patch` | 0030-claude-plugin-hooks、0031-claude-plugin-project-enable、0032-claude-plugin-security-cache | 3 | claude-hooks |
| `0041-secret-env-scrub.patch` | 0041-shell-secret-env-scrub、0042-mcp-secret-env-scrub | 2 | secret-hygiene |
| `0057-skill-semantics.patch` | 0057-read-section-tool、0060-skill-tool-and-model-overrides、0061-agent-frontmatter-execution、0062-skill-context-fork | 4 | skill-agent-semantics |

- **做法**：在纯净 v1.63.0 上按原顺序依次应用组内补丁，取该组的合并 diff 作为新补丁；因为合并后的文件状态与原逐补丁应用后的状态一致，后续补丁上下文不变。旧成员 `*.patch` 已删除，新文件以首补丁编号命名，排序位置不变。
- **效果**：补丁文件 70 → **51**（−27.1%）；私有进程内 56 → **37**（−33.9%）；私有新增行 15,061 → **15,003**（−58）、删除行 1,041 → **983**（−58，合并消除了中间态重复行）；全部新增行 15,322 → 15,264、删除行 1,120 → 1,062。行为不变（合并后最终树与合并前逐补丁应用结果一致）。
- **代价**：单个合并文件较大（如 hooks core 约 104 KB），若上游按子特性部分吸收，需要从合并文件里拆回；由于组内成员同属一个能力、预计同进同退，拆回成本可接受。
- **台账**：`capability-map.json` 已删除 19 个旧键、新增 5 个新键；`scripts/patch-weight-baseline.json`、`patches/goose/README.md` 的「补丁一览」与 `docs/goose/upstream-triage.md` 的对应行已合并（README 仍保留原子特性小节编号便于阅读）；`docs/goose/upstream-triage.md` 里 0016（Windows hook 路径）原为「通用」，随 0013 组并入后该行分类按组首记为灰色，其通用性说明见 README。

### 升级到 v1.64.0（2026-12-26）

- 基线由 v1.63.0（`b36eb94`）升至 v1.64.0（`360f14ee`）。按原顺序对 51 个补丁预检：29 个直接通过、22 个冲突；逐簇适配后 52/52 顺序应用通过。
- 重生成的 11 个补丁：0001-windows-utf8-shell、0007-provider-reliability、0009-claude-settings-hooks、0013-claude-hooks-core、0026-claude-hooks-compat-fixes、0037-tool-outcome-meta、0041-secret-env-scrub、0047-session-fork-branch、0057-skill-semantics、0074-hook-context-tool-pairing、0077-mcp-env-user-declared。适配点集中在 v1.64 的 hooks/session_hooks 的 executor 与上下文结构、ACP conversion 的 mcpApp/outcome meta、skills/summon 的主体、MCP stdio 的 `make_command` 闭包、`for_session` 工厂等。
- 新增 `0079-v164-build-fixes.patch`：① 补 v1.64 新增的 `catalog_provider_config` 里 `DeclarativeProviderConfig` 的 3 个 retry 字段初始化（0007 的 retry 字段在 v1.64 新调用点漏配）；② `emit_post_tool_use` 只在 `Ok(tool_result)` 时写 `tool_output`，`Err` 失败调用保持 `tool_output` 为空、只写 `error`（v1.64 新增的 `post_tool_use_failure_carries_the_error_of_a_failed_call` 测试）。
- 10 个 CRLF 补丁统一改为 LF（LF 检出上的 `git apply` 兼容性）。
- 重量基线更新：52 个补丁、+15,286 / -1,078；`scripts/patch-weight-baseline.json`、`patches/goose/capability-map.json`（0079 → model-reliability）同步；重量门禁 `-FailOnRegression` 通过。
- 重建 sidecar：`scripts/build-goose.ps1` exit 0，`zoder-engine-x86_64-pc-windows-msvc.exe --version` = 1.64.0。

- 自动验证（2026-12-26）：scripts/check-patch-compat.ps1 -Pinned -RepoUrl G:/Zoder/.build/goose → 52/52（tag v1.64.0）；	est-goose-patches.ps1 -Full 的目标套件全部通过（hooks_lifecycle 的 45 项、tool/skill/command-policy/permission 等）；全量 goose lib：2317 passed / 2 failed / 81 filtered，2 个失败为 compaction_lifecycle::an_attachment_only_prompt_is_replayed_after_compaction_in_a_tool_loop 与 proactive_and_manual_compaction_continue_with_replaced_usage（Network error），已在干净 v1.64.0 上复现同样失败，属上游基线问题，非补丁引入。
- 全量 `scripts/presubmit.ps1 -GooseRepoUrl G:/Zoder/.build/goose`（2026-12-26）通过 exit=0（25 步）：Zoder Rust 944 passed / 0 failed / 7 ignored，UI 253 文件 2134 passed，e2e 54 passed，patch compatibility 52/52 @ v1.64.0。
