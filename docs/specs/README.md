# 规格文档约定

每个功能一个目录：`docs/specs/<id>/`，至少包含 `PRODUCT.md` 与 `TECH.md`；实施开始后可增加 `TASKS.md` 与 `checklists/`。

治理基线见 [`CONSTITUTION.md`](CONSTITUTION.md)。所有规格和计划都必须遵守其中的 I–VII 条原则。

## PRODUCT.md

- 状态：草稿 / 待批准 / 已实现 / 暂缓。
- 目标 / 非目标：用户可观察的结果与明确边界。
- 功能需求：`FR-###`（功能）与 `NFR-###`（非功能），每条必须可测试。
- 验收标准：`AC-###`，必须引用至少一个 `FR-###` / `NFR-###`。
- 成功标准：`SC-###`，必须含数字/阈值，或标注 `[非构建型]`。
- 不变量：任何实现都不能破坏的约束。
- 假设：本次不验证但已知成立的前提。
- 关键歧义用 `[NEEDS CLARIFICATION: 具体问题]` 标记，全篇最多 3 个；`已实现` 状态必须为 0。

## TECH.md

- 现状代码、方案要点、风险、测试、回滚。
- 宪法检查：逐条对照 `CONSTITUTION.md`；不适用写“不适用”。
- 复杂度跟踪：只有存在违反或明显偏离时才填；没有写“无”。
- 任务与测试尽量引用 `FR-###` / `AC-###`。

## TASKS.md

- 可选；由 `/spec-converge` 或实施计划维护。
- 格式：`- [ ] T001 [P] [FR-001] 描述，包含精确文件路径`。
- `[P]` 表示可并行；每条任务必须引用存在的需求 ID。
- 收敛阶段只追加 `## Phase N: 收敛`，不改写已有任务。

## checklists/

- 可选；需求质量清单，不是实现测试。
- 文件示例：`requirements.md`、`ux.md`、`security.md`。
- 条目要问“需求是否写清楚”，不要问“功能是否工作”。
- `[x]` 表示评审者确认需求质量项满足；实现者不要替评审者勾选。
- `已实现` 规格的未勾选项会让 `check-specs` 失败。

## 已建立的规格

| 目录 | 状态 | 内容 |
|---|---|---|
| `attention-queue/` | 已实现 | 跨会话审批保留与通知中心（P0-1） |
| `context-chips/` | 已实现 | `@` 引用、附件与选区 chip（P0-4） |
| `session-elicitation/` | 已实现 | ACP 结构化表单（P1-1） |
| `workspace-symbols/` | 已实现 | 工作区符号索引（P1-3 阶段 1） |
| `markdown-section-tool/` | 已实现 | 模型按标题读取 Markdown 单节 |
| `read-only-pairing/` | 已实现 | 局域网只读共享（P2-5） |
| `command-handoffs/` | 已实现 | 命令执行后的下一步操作条（P1-4） |
| `spec-panel/` | 已实现 | 右侧面板的结构化规格视图 |
| `guardrails/` | 已实现 | 上下文与成本护栏 |
| `local-control-events/` | 已实现 | 本地控制事件轮询与发布 |
| `install-import-safety/` | 已实现 | 技能/配方导入冲突、哈希与来源、路径 containment、缓存与内置示例 |
| `skill-layers/` | 已实现 | 技能来源层（项目/插件/全局/内置）与加载优先级 |
| `resumable-workflows/` | 已实现 | 本地可暂停、恢复与审批的分步工作流 |
| `provider-reliability/` | 已实现 | 内置后端 fork、UTF-8/结构化 diff 与 provider 预设 |
| `m0-rustcode-skeleton/` | 已实现 | 历史 RustCode M0 骨架（已被 Tauri+ACP 取代） |
| `m0-tauri-acp-skeleton/` | 已实现 | Tauri + ACP 流式聊天、会话恢复与主题导入 |
| `m1-coding-experience/` | 已实现 | 工作区树、文件预览、结构化 diff 与命令审批 |
| `command-policy/` | 已实现 | 命令级 allow/prompt/forbidden 规则 |
| `provider-ui/` | 已实现 | 多 provider 切换、Key 存储与能力提示 |
| `hook-context-ordering/` | 已实现 | 恢复会话时 hook 上下文不破坏工具调用配对，OpenAI 格式化重排 |
| `session-branching/` | 已实现 | 从任意消息 fork 并切换会话分支 |
| `workspace-trust/` | 已实现 | 不可信工作区门禁与信任管理 |
| `task-review-package/` | 已实现 | 任务简报、审查包与子代理账本摘要 |
| `skill-trigger-eval/` | 已实现 | 技能触发评测与隔离运行 |
| `companion-dock/` | 已实现 | 伴随预览 Dock 与空状态 |
| `bundles-catalog/` | 已实现 | 带哈希的技能/配方集合包与远程 catalog |
| `integrated-terminal/` | 已实现 | 右侧 dock 集成终端（ConPTY + xterm.js） |
| `integrated-terminal-tabs/` | 已实现 | 集成终端多标签（独立进程、标签栏与切换回放） |
| `external-backend/` | 已实现 | 可执行任意本机命令的 profile + 非回环明文 ws 拒绝 |
| `remote-workspace/` | 草稿 | 远端命令在远端用户权限内执行，Zoder 不加沙箱 |
| `multi-backend/` | 已实现 | 多后端运行时、共享资产（Library/MCP）、Zoder MCP 协作与后端发现向导 |
| `backend-contract/` | 已实现 | 后端契约分层、深度能力三态协商与补丁归属/预算 |
| `differentiation-visibility/` | 草稿 | 差异化能力可见与首次体验（开关默认与分组、能力发现引导、保护矩阵、热生效、示例、本地指标） |
| `collaboration-templates/` | 草稿 | 多后端三阶段协作模板（计划→执行→审查、隔离工作树、审查包、阶段结果） |
| `team-assets/` | 草稿 | 团队资产包导出/导入（`.zoder/` 资产 + 非秘密 MCP 结构，受信任与冲突规则保护） |
| `keyboard-shortcuts/` | 草稿 | 全局 keydown 接管 + WebView2 保留组合 |

历史设计仍保留在 `docs/superpowers/specs/`（面向实施计划），本目录面向功能语义。

`remote-workspace` 与 `keyboard-shortcuts` 的功能已随版本发布，但各自保留一个诚实的未勾任务（真机输入法矩阵、真实局域网时延），收敛前状态维持「草稿」，行为以代码与各自 `PRODUCT.md` 为准。

产品方向（定位、支柱、阶段路线与度量）见 [`docs/product-strategy.md`](../product-strategy.md)；它不定义行为，行为以本目录规格为准。

## 功能预算与日落

- 新增用户可见开关或改变开关默认值，必须在该规格 `PRODUCT.md` 的成功标准中写明可测量指标，并对应 `docs/product-strategy.md` 的四大支柱之一。
- 每个 minor 版本复核一次开关使用率（本地指标可用后）：连续两个版本无使用证据的实验开关，实现侧提出保留、改为默认关闭或移除的建议；默认值变更与移除先改规格与发布说明。
- 开关默认值与去留决定记录在对应版本的 `docs/superpowers/plans/` 计划「执行记录」中。

## 模板与校验

- 模板：`_template/PRODUCT.md`、`_template/TECH.md`、`_template/TASKS.md`、`_template/checklists/requirements.md`。
- 校验：`npm run check:specs`、`npm run test:specs`。
- 分析：`npm run analyze:specs`、`npm run test:analyze-specs`。
- 两项已接入 `scripts/presubmit.ps1`。

## 技能

- 澄清：`/spec-clarify <id>`
- 分析：`/spec-analyze [id]`
- 收敛：`/spec-converge <id>`

技能定义位于 `.claude/skills/`；Zoder 运行时的项目技能放在 `.agents/skills/`。
