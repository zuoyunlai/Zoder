# 多后端共存、共享资产与跨后端协作 — 设计方案

- 日期：2026-12-19
- 状态：设计草案（已拆分为正式规格 `docs/specs/multi-backend/`，评审修订完成；未进入实现）
- 性质：设计叙述（按宪法「计划与任务」约定放在 `docs/superpowers/plans/`；对应规格 `docs/specs/multi-backend/PRODUCT.md` / `TECH.md` / `TASKS.md`）
- 交互附录：`docs/superpowers/plans/2026-12-19-multi-backend-wizard-detail.md`
- 外部参照：yetone/magpie（MIT）、pingdotgg/t3code（MIT）、stablyai/orca（MIT）；详细对比见本地参考报告（不入库）。只借鉴设计，不复制代码。

## 1. 意图

现在的 Zoder 一次只能绑定一个活动后端：一个活动 ACP 连接、一个本机桥上游、一份全局会话状态，换后端就清空重来。技能、配方、扩展是 goose 私有扩展（`_goose/unstable/*`），换到 Claude Code / Codex 后整片隐藏。MCP 默认只给内置 goose。后端之间没有任何协作通道。

本方案把三件事说清：

1. **多个后端同时存在并同时工作**：线程（会话）级绑定后端，而不是全局切换。
2. **首期共享技能与 MCP**（指令与子代理后续再议）：Zoder 做一份资产目录，并按每个后端能接受的方式送达。
3. **后端之间互相协作**：委派（子代理线程）为主，显式接力为辅。

现有实现、规格不变量都可以调整；安全边界只能收紧，不能放宽。

## 2. 目标与非目标

### 目标

- 用户可以在同一个工作区并行使用多个后端（例如 goose 实现、Claude Code 评审、Codex 跑测试），线程列表、审批、用量按线程归属清楚可见。
- **所有后端都是一等公民**：内置 goose 与任何外部/远程 ACP 后端在控制面拥有同等权利与义务（线程绑定、资产、委派、审批与用量归属一致），默认后端只是出厂默认，不是特权。
- 添加后端时自动发现本机已有 agent；首次启动弹出发现向导；发现不启动进程、不自动授权。
- 一份资产（首期 MCP 与技能）只维护一处；每个后端能看到自己实际可用的条目、来源与不可用原因。
- 一个后端能把子任务委派给另一个后端；用户能沿血缘查看结果、审批和停止整棵子树；委派有持久化任务状态、幂等、决策门与异步唤醒。
- 没有 ACP 实现的 CLI agent 能以终端托管的降级形态接入，并在界面如实标注能力差异（`TerminalBackend`，P5）。
- 内置 goose 仍是默认后端与默认体验，单后端用户升级后无感知。
- 所有跨后端的数据移动都是显式、可解释、可关闭的。

### 非目标

- 不做模型网关 / provider 池化（magpie 已做，Zoder 不重复造；内置 goose 可以配置指向 magpie）。
- 不把 Zoder 做成 provider-neutral 的纯控制面；Zoder 拥有自己的线程、transcript、goose 专属能力与安全策略。
- 不做自动降级到内置后端，不自动安装外部 agent、技能或插件，不自动切换账号或替用户完成第三方登录。
- 不提供沙箱或强制拦截第三方后端内部工具调用；终端托管不承诺结构化审批/脱敏。
- 不做 instructions/subagents 类资产首期、不做 SSH 远端发现、不做任务依赖 DAG 可视化与自动空闲回收。

### 反目标（做成就算失败）

- 用户分不清某个审批、错误或费用来自哪个后端。
- 共享资产层把本地密钥、本机路径或未确认的 MCP 条目泄漏给外部/远程后端，或把本机凭据注入远端 host。
- 两个工具（Zoder、magpie、Orca 或用户手工）互相覆盖或误删对方的技能/MCP 配置。
- 多后端让普通单后端用户变慢、变复杂或启动变脆。

## 3. 事实基线

### 3.1 Zoder 现状（代码核对）

- **单一运行时与单一桥**：`apps/desktop/src-tauri/src/bootstrap.rs:15` 的 `Bootstrap` 只返回一份 `acp_url` / `token`；`bootstrap.rs:356` 用 `state.set_proxy(Some(bridge))` 挂唯一的 `AcpBridge`；`acp_bridge.rs:52` 的 `Upstream` 已有 `Sidecar` / `ChildStdio` / `RemoteWs`，生命周期仍是“全局一个”；`bootstrap.rs:95` 的 `RESTART_GATE` 全局串行化运行时命令。
- **全局活动后端**：`ui/src/state/store.ts:1094` 的 `backendScope()` 直接取 `bootstrap.backendId`；`backend_select` 切换时清空连接、会话缓存、侧聊与待审批（`external-backend` FR-009/FR-010）。会话/工作区在 localStorage 里按后端分命名空间（`ui/src/workspace.ts:28` 的 `scopedKey`）。
- **能力门禁全局一份**：`ui/src/backendCapabilities.ts` 的探针键是 `${backend_generation}:${id}`（`probeKey` 约在 137 行）。
- **MCP 存储与隔离**：`ui/src/mcp.ts:18` 的本地 MCP 配置存在 localStorage `zoder.mcpServers`；`ui/src/mcp.ts:102` 的 `toAcpMcpServersForBackend` 只对 `bundled` 返回本地条目，其他后端返回空数组。`external-backend` FR-017 已要求“按后端显式确认”，缺数据模型、确认 UI、秘密注入与迁移。
- **技能只由 sidecar 发现**：`docs/specs/skill-layers/PRODUCT.md` 确认技能来自 goose sidecar（项目 `.agents/skills`、插件、全局、内置四层），UI 只做来源分层展示。
- **已有零散外部生态读取**：`apps/desktop/src-tauri/src/claude_agents.rs:170` 已读 `.claude/agents`，`hooks_info.rs:45` 已读 `.claude/settings.json` 与插件 hooks。
- **Zoder 拥有 transcript 与快照**：`ui/src/acp/transcript.ts`、`transcript_archive.rs`、`snapshots.rs` 持有会话内容的可移植形态——接力与血缘的基础。
- **依赖现状**：没有 TOML 解析 crate 与浏览器打开插件；已有 `windows-sys` 与 `local_http.rs`。

### 3.2 外部借鉴（仅列决策结论，详细对比见本地参考报告）

| 来源（2026-12-19 核实） | 借鉴的结论 | 不照搬 |
| --- | --- | --- |
| T3 Code（[README](https://github.com/pingdotgg/t3code)、[Subagents](https://t3.codes/docs/subagents)、[Orchestrator V2](https://t3code.org/guides/orchestrator-v2)） | 线程是持久单元、provider session 可替换；委派优先于有损迁移；控制面即 MCP；血缘视图；权限沿父链不放大 | 不放弃 Zoder 自有 transcript/安全策略 |
| magpie（[README](https://github.com/yetone/magpie)） | Library 式资产所有权与只删自己写的文件；桥/网关中间件位置；统一用量 | 不做模型网关与工具市场 |
| Orca（[Native chat](https://orca.dev/docs/agents/native-chat)、[Orchestration](https://orca.dev/docs/cli/orchestration)、[Skills](https://orca.dev/docs/cli/skills)、[MCP](https://orca.dev/docs/agents/mcp-servers)） | host 级 MCP 注册/导入备份/OAuth 代持；技能计划式更新与未改动副本判定；持久化 Task/Dispatch/Gate；三态存续与 `stop_unknown`；发现加最低要求版本与形态建议；评审/测试/登录指引显式动作；epoch/incarnation fencing；终端托管作为降级形态 | 不把终端抓屏当一等后端；不铺 30+ agent；不做自动账号切换/云 VM/bots；发现阶段不执行、不读认证 |

## 4. 方案选型

| 方案 | 描述 | 结论 |
| --- | --- | --- |
| A. 保持单活动后端，只加后台委派 | 改动最小，但无法同时看见两个后端，切换仍清空界面，技能与审批归属问题原样存在 | 否决：不能解决核心诉求 |
| B. 完全照搬 T3，做 provider-neutral 控制面 | 线程、技能、MCP 全部交给 provider 原生发现与配置，Zoder 只转发 | 否决：放弃 Zoder 自有 transcript、快照与 goose 补丁安全策略会丢掉可控性 |
| C. 以 magpie 式模型网关为核心 | 解决 provider/配额池化，但不解决多 agent 并存、技能共享、跨后端协作 | 否决为核心；保留为互补（goose 可指向 magpie） |
| **D. 线程为中心的多后端控制面 + Zoder Library + Zoder MCP** | 三块各自简单，边界清楚，可分期落地 | **采用** |

方案 D 一句话：**把“全局活动后端”换成“线程绑定后端”；把“goose 专属技能”升级为“一份资产按后端投影/授予”；把“后端互操作”做成一个给所有后端用的 Zoder MCP 工具面。**

## 5. 总体架构

分四个平面，运行时平面与对话平面是地基，资产平面与协作平面建在上面。

### 5.1 运行时平面：多个 `BackendRuntime`，按后端隔离

- `BackendRuntime`（Rust）：一个后端配置对应一个运行时，内含 profile、supervisor、独立 `AcpBridge`（各自回环端口与一次性票据）、`status`、`generation`、单调 `incarnation`、driver 与握手结果。`bootstrap` 返回默认运行时端点与运行时列表；新增 `runtime_ensure(backendId)` / `runtime_stop(backendId)` / `runtime_list()`。前端按线程需要懒连接。
- **启动策略**：内置 sidecar 仍按现路径启动并保持默认运行时（单后端用户零变化）；外部后端按需启动并保持常驻，**不做空闲自动回收**，只提供显式 `runtime_stop`。
- **按后端串行化**：`bootstrap.rs` 的全局 `RESTART_GATE` 改为按 `backendId` 的 gate，重启一个外部后端不阻塞内置或其他后端。
- **generation/incarnation 分桶**：`backend_generation` 变为 `HashMap<backendId, u64>`；探针键、重连丢弃与回执校验都按 `(backendId, generation)` 与 `incarnation`/epoch 判定；重连/重启后旧连接、旧探针、旧回执被 fencing 拒绝。
- **诚实的存续状态**：`live | unverifiable | exited` 三态，只有退出证据才算 `exited`；超时、静默、断连保持 `unverifiable`（`lost` 是停止/丢失原因，不新增第四态）；停止失败返回可见 `stop_unknown`，不得清状态或伪报成功；消息先落盘再唤醒且重启后只重放一次。
- **持久化**：`threads.json`、`orchestration.json`、`mcp-registry.json`、`mcp-grants.json` 与 manifest 统一经共享存储层（每文件锁、单写者、临时文件 + 原子重命名、版本化、大小上限、损坏备份）写入。
- **桥内窄钩子（P2 引入，不做通用中间件框架）**：出站 `session/new`/`session/load` 解析 `${secret:<name>}` 引用并按 grant 注入 OAuth Authorization header；注入前校验 grant 的 `hostId`——**本机凭据不得注入远端 host**，远端需要凭据时必须有用户确认的 `credentialDelivery` 或在远端持有；解析/授权失败拒绝请求并报错。P4 的审计与用量转发复用同一钩子位置。
- **能力门禁按运行时**：`backendCapabilities` 的输入改为线程绑定运行时的 `backendInfo`；门禁移除按 `agentInfo.name === "goose"` 的硬编码，改为标准 ACP 能力、goose 扩展包（按方法探测，任何后端声明即可用）与 Zoder 通用能力三类。

### 5.2 对话平面：Zoder 线程拥有身份，后端会话只是绑定

- `ZoderThread` 由 Zoder 拥有，字段含 `threadId`、`backendId`、可选 `acpSessionId`、`workspace`、`workspaceScope`、`hostId`、标题、关系（`main | delegated | fork | side`）、父线程、权限模式、隔离方式等。`acpSessionId` 是可替换的运行时绑定。
- 前端 `store` 从单一 `connection`/`currentId` 改为按 `backendId` 的连接池 + 按 `threadId` 的 transcript；选择器统一由线程解析后端，`backendScope()` 废弃。审批、elicitation、错误、用量与注意力项都带 `backendId` 与线程标识，审批只回发起连接。
- **默认后端**：`backends.json` 的 `activeId` 保留为“新线程默认后端”，新增独立 `backend_set_default` 命令只改设置、不触发现有 `backend_select` 的清空语义；出厂默认仍为 `bundled`。
- **会话命名空间**：跨后端列表继续按 `backendId` 分开；线程索引由 Rust 侧存于 `threads.json`，UI 通过命令访问并缓存；不同后端与不同 host 不串号。
- **停止语义**：停止线程只取消该会话；停止父线程沿 `parentThreadId` 级联取消委派子线程；停止结果按三态报告，无法证明退出返回 `stop_unknown`。
- **并行扇出**：多选后端时每个后端生成自己的线程并**默认各自独立 worktree**（复用现有 worktree/会话分支能力）；共享工作区需显式选择并提示并发修改风险。

### 5.3 资产平面：Zoder Library（一份目录，按后端送达）

首期只做两类资产：MCP 与技能；指令与子代理后续再议，不在首期 schema 预留。

- **MCP：host 级注册表 + 按后端/工作区稀疏授予 + 导入与 OAuth**
  - 每个 host（本机或远端 profile）一份 `mcp-registry.json`，条目带状态诊断（需登录/命令未找到/无法连接/启动错误）与稀疏工作区覆盖；授予存 `mcp-grants.json`（`hostId/backendId/workspaceId?/serverId/trustedHash/credentialDelivery?/state`），秘密与 OAuth 令牌只存 Windows 凭据管理器。`trustedHash` 覆盖非秘密目标（host、backend、server、命令/参数、URL、header 与 env 名称），不含秘密值，秘密轮换不触发重新确认，目标变化需重确认。
  - 外部/远程后端默认不收到任何条目，只收到逐条勾选并确认过的授予；内置后端在迁移时把现有本地条目自动授予 `bundled`（等价保留现有继承行为，可显式撤销），迁移完成前维持旧路径；除该迁移自动授予外，任何后端未授予条目不得出现。现有 localStorage `zoder.mcpServers` 一次性迁移到本机 host 注册表并保留回滚副本。
  - **原生配置导入**：只读扫描 `~/.claude.json`、Codex `config.toml`、仓库 `.mcp.json`/`.cursor/mcp.json`；TOML 用 `toml` crate（依赖变更记入复杂度跟踪与 `THIRD_PARTY_NOTICES.md`）；所有外部文件读取有大小上限、摘要脱敏；**仓库来源受工作区信任门禁约束**，未信任工作区只能用户显式触发、逐条确认命令并默认标不可信；Copy/Move 前备份被改文件到 `mcp-import-backups/`，Move 只删确认条目；Zoder 私密值永不写回 agent 配置文件。
  - **OAuth**：按 MCP 授权规范读取受保护资源/授权服务器元数据，PKCE + 随机 `state`，`127.0.0.1` 随机端口单次回环回调（复用 `local_http`），必要时动态客户端注册；服务器不允许回环回调时提供粘贴回调地址回退；令牌与刷新令牌存凭据管理器并刷新，长会话过期优先刷新否则提示重新授权；撤销即删令牌并让新会话不再携带；浏览器打开用已有 `windows-sys` 的 `ShellExecuteW`（不新增 opener 插件）。确认页明确“注入后后端进程会在内存中收到令牌，Zoder 无法保证适配器不持久化”。
  - **秘密**：UI 只发送 `${secret:<name>}` 引用，由 Rust 桥转发前替换为真实值——秘密不进入 WebView、日志、grant 文件，不写入 agent 配置文件。
- **技能：Zoder 管目录与投影，后端保留原生发现的最终解释权**
  - 规范技能存 `~/.zoder/library/skills/<name>/SKILL.md` 与项目 `.zoder/library/skills/`；投影目录表只启用已在 `docs/compatibility/acp-backends.md` 核实的后端目录；绑定带 `hostId` 与可选稀疏 `workspaceId`，复制到远端只带结构不带秘密。
  - **计划式更新**：每次投影/更新先生成计划（`No change / Will update / Will link / Left alone` + 原因 + 计划摘要）；执行前复核目标未被改动，变了报 `Changed since you reviewed it` 并中止该项；替换前备份到 `library-backups/`；只有“仅含 Zoder 写入且哈希匹配已发布版本”的副本才算未改动可原地重写；只删除 Zoder 创建且未改动的文件/文件夹，不删除不是 Zoder 创建的文件夹；用户自有同名或已修改副本标冲突/`Left alone`，不覆盖。
  - **链接**：默认只复制；`Will link` 是默认关闭的可选项，在 Windows 上用目录 junction，不可用时回退复制，Zoder 创建的链接记录在 manifest 并接受 containment 校验。
  - **信任门禁**：投影到仓库目录受工作区信任门禁约束。
  - **发现与开关**：资产矩阵按“技能 × 后端”展示来源与状态（可用/被覆盖/不支持/冲突/Left alone）；关闭技能优先用后端原生开关，没有的只从 Zoder 菜单隐藏并如实标注；不移动、不改写 provider 自己发现的技能文件。
  - **能力 stub 技能**：短 `SKILL.md` 只教 agent 何时调用 Zoder 并通过 `zoder_guide` 加载与当前版本匹配的完整指南；**只投影给已授予 Zoder MCP 的后端**。

### 5.4 协作平面：Zoder MCP 工具面

- 本机 **Zoder MCP server** 采用回环 HTTP + 本机票据（TECH 已定），随运行时按需启动。所有后端（含内置 goose）默认都不注入，只有资产页显式授予后才注入并把本机 MCP 条目交给它；每个注入条目绑定 `(backendId, runtime incarnation)` 的短期令牌，`runtime_ensure`/注入校验 `trusted_hash`。
- **调用者授权范围**：按令牌解析调用者，只能访问自身线程子树（沿 `parentThreadId`）；跨后端 `thread_read`/`thread_send`/`thread_interrupt` 需单独显式授予（默认关闭）或逐次用户确认；未授权线程不得出现在列表、搜索或返回中。
- **工具集**：`list_backends`、`orchestrator_capabilities`、`delegate_task`、`task_status`、`task_cancel`、`task_ask`、`task_gate_create`、`task_gate_resolve`、`worker_done`、`thread_list`、`thread_read`、`thread_send`、`thread_interrupt`、`zoder_guide`。`list_backends` 与委派目标只包含已信任、启用且用户在资产页显式开启“允许被委派”（默认关闭）的后端及其声明模型。
- **持久化任务模型**：`Task`（`pending/ready/dispatched/completed/failed/blocked`，首期不含 Run 与依赖 DAG）、`Dispatch`（一次尝试，带幂等键，完成权威来自当前 dispatch，回报必须带 `taskId + dispatchId`，陈旧/重复拒绝）、`Message`、`Decision gate`（阻塞直到决议，首答为准，冲突报 `answer_conflict`）。worker 必须调用 `worker_done` 给出 `outcome`（`succeeded` 只表示完成，不表示结果正确）；回合结束仍无 `worker_done` 记 `missing_worker_done` 失败，`unverifiable`（含 `lost`）不判失败而标 `blocked`；连续失败默认 3 次熔断为可见状态。
- **委派与唤醒**：`delegate_task` 在目标后端创建独立子线程并保留原生历史；**默认异步**立即返回 `taskId`/`dispatchId`，完成后先持久化再投递：父线程空闲时由 Zoder 合成 system 包装的 `session/prompt` 唤醒，忙碌时排队到回合结束，父线程删除/归档时只保留可查询结果；同步模式必须带等待预算（默认 ≤ 30 秒），超时返回 pending 并继续后台。启动回执区分 `requested` 与 `effective`。
- **权限与决策**：`task_ask` 默认投递父线程，父线程不活跃或策略需人工时进 UI 待答卡片；权限审批永远只由用户在 UI 回答，Zoder MCP 没有代答工具。子线程权限不得宽于父线程，审批冒泡到父线程并带子线程名；子线程对用户只读；数量/深度/并发默认上限 8 / 2 / 4 可配。
- **显式接力**：用户主动“交给 B”时从 Zoder transcript 生成预算裁剪种子预览，在目标后端新建线程并标注有损与来源线程，保留源线程；永不自动触发，绝不自动切回内置。
- **并行扇出**：见 5.2 默认 worktree 隔离。

### 5.5 后端一等公民、自动发现与向导

- **一等公民**：任何已确认并启用的后端在控制面权利与义务一致（线程绑定、资产、委派、审批与用量归属），可作为父线程与子线程；默认后端只是默认值。安全差异（不继承 goose 补丁）持续如实展示。
- **自动发现**：`MultiBackend` 开启且本设备从未展示过向导时，首次启动自动运行一次发现并弹出向导；跳过、点关闭、直接关窗都记录版本化 `{ shown: true, shownAtVersion }`，此后重启与升级不再自动弹（新增候选只在设置页提示）；设置 → 后端可手动重开同一向导。扫描只做无执行、无副作用的本地探测（`where.exe`、固定目录 `.exe` 检查、`resolve_npx`，并行、单候选 5 秒超时），不启动进程、不读认证/配置文件内容、不访问网络、不写 `backends.json`。
- **发现目录**：镜像数据表，每项含 `presetId`、`label`、传输模板、依赖、**最低要求版本** `minVersion`（不是已安装版本）、形态建议 `surface`（结构化/终端托管/两者）、结构化核实信息 `verified { status, verifiedAt? }`、来源链接、认证提示。`backend_discover` 返回扁平候选列表，UI 按“已配置 / 本机已发现 / 需要依赖 / 未找到”四组展示；不包含 env 值、token 或配置文件内容。
- **向导四步**（检测 → 选择 → 确认 → 完成）：骨架行来自静态目录，结果逐行替换；选择步展示最低要求版本、形态建议与登录提示；确认步逐卡展示路径、参数、工作目录、最低要求版本、形态建议、风险提示，确认后才写 profile 与 `trusted_hash`；完成步展示摘要、用独立 `backend_set_default` 选择默认后端，并提供显式“测试连接（会启动程序，需确认）”与“查看登录/安装指引”，不自动安装或登录。完整页面结构、线框、键盘/无障碍与边界恢复见交互附录 `2026-12-19-multi-backend-wizard-detail.md`。

### 5.6 终端托管后端（FR-018，P5）

- 没有 ACP 实现的 CLI agent 可走 terminal-backed 适配器：Rust 在受管 PTY（复用 `terminal.rs` ConPTY）中启动用户确认的 CLI，界面同时提供清洗后的对话 transcript 与**可见的原始终端视图**；CLI 的权限/交互提示由用户在该终端视图直接回答，Zoder 不提供结构化审批卡也不代答。
- 能力层级为“结构化（ACP）> 终端托管”，UI 如实标注不支持的能力；同一会话“在终端/对话中继续”复制为裁剪后的新会话并标注有损、原会话保留，仅在支持原生续接或可导入时启用，不支持则禁用并说明。
- 受 Job Object 与三态存续、`stop_unknown` 约束，由默认关闭的 `TerminalBackend` 开关控制，排在 P4 之后。

## 6. 数据与接口草图

```ts
// 运行时（Rust → UI）；status 为生命周期，liveness 为进程/会话证据
type RuntimeView = {
  backendId: string;
  status: "stopped" | "starting" | "ready" | "error";
  generation: number;
  incarnation: number;               // 单调递增；重连/重启后旧连接与旧回执被 fencing 拒绝
  liveness: "live" | "unverifiable" | "exited";
  driver: "acp" | "terminal";
  acpUrl?: string;                   // 仅 acp + ready 时非空；每运行时独立端口
  ticket?: string;                   // 本机回环一次性票据（不是远程 token）
  terminalSessionId?: string;        // 仅 terminal
  transportKind: "bundled" | "stdio" | "webSocket" | "ssh" | "terminal";
  workspaceScope: "local" | "remote";
};

// 线程（Zoder 自有，持久）
type ZoderThread = {
  threadId: string;
  backendId: string;
  acpSessionId?: string;             // 可替换绑定
  workspace: string;
  workspaceScope: "local" | "remote";
  hostId: string;
  title: string;
  relation: "main" | "delegated" | "fork" | "side";
  parentThreadId?: string;
  permissionMode?: string;
  isolation?: { kind: "shared" } | { kind: "worktree"; path: string };
  createdAt: string;
  updatedAt: string;
};

// 资产（Zoder Library）
type LibraryAsset = {
  assetId: string;
  kind: "mcp" | "skill";             // instruction / subagent 后续再议，首期不预留
  scope: "global" | "project";
  name: string;
  hash: string;
  source: "zoder" | "provider" | "plugin";
  bindings: Array<{
    hostId: string;
    backendId: string;
    workspaceId?: string;            // 稀疏覆盖
    delivery: "granted" | "projected" | "native-toggle" | "unsupported";
    state: "on" | "off" | "conflict" | "left-alone";
  }>;
};

// MCP 注册与授予
type McpRegistryEntry = {
  serverId: string;
  hostId: string;
  name: string;
  transport: "stdio" | "http";
  command?: string; args?: string[]; url?: string;
  envNames?: string[]; headerNames?: string[];
  workspaceOverrides?: Array<{ workspaceId: string; enabled: boolean }>;
  status: "ok" | "needs-sign-in" | "command-not-found" | "unreachable" | "startup-error";
};
type McpGrant = {
  grantId: string;
  hostId: string;
  backendId: string;
  workspaceId?: string;
  serverId: string;
  trustedHash: string;               // 只覆盖非秘密目标
  credentialDelivery?: { hostId: string; scopes: string[] }; // 远端显式确认
  state: "on" | "off";
};

// 持久化委派（首期不含 Run 与依赖 DAG）
type Task = {
  taskId: string;
  spec: string;
  status: "pending" | "ready" | "dispatched" | "completed" | "failed" | "blocked";
  result?: string;
  blockedReason?: string;
};
type Dispatch = {
  dispatchId: string;
  taskId: string;
  backendId: string;
  threadId: string;
  attempt: number;
  idempotencyKey: string;
  requested?: Record<string, unknown>;
  effective?: Record<string, unknown>;
  outcome?: "succeeded" | "failed";
};
type Message = {
  messageId: string;
  dispatchId?: string;
  taskId?: string;
  kind: "ask" | "worker_done" | "note";
  body: string;
  answeredBy?: "parent-agent" | "user";
};
type Gate = {
  gateId: string;
  taskId: string;
  question: string;
  options: string[];
  resolution?: string;
};

// 发现候选（本机探测，不启动进程）
type DiscoveredBackend = {
  presetId: string;
  label: string;
  available: boolean;
  group: "configured" | "discovered" | "needs-dependency" | "not-found";
  resolved?: string;
  transportDraft?: BackendTransport;
  dependencies: Array<{ token: string; available: boolean }>;
  minVersion?: string;               // 最低要求版本
  surface: "structured" | "terminal" | "both";
  authHint?: string;
  sourceUrl?: string;
  verified: { status: "verified" | "user-installed" | "unverified"; verifiedAt?: string };
};
```

新增 Tauri 命令（最小集，`camelCase`）：`runtime_ensure`、`runtime_stop`、`runtime_list`、`backend_set_default`、`library_list`、`library_plan`、`library_apply`、`library_remove`、`mcp_registry_list`、`mcp_registry_save`、`mcp_import_scan`、`mcp_import_apply`、`mcp_oauth_start`/`mcp_oauth_revoke`、`mcp_grant_set`、`mcp_grant_clear`、`delegation_task_*`、`delegation_gate_resolve`、`backend_discover`。原有 `backend_select` 保留但降级为旧语义。

## 7. 关键流程

1. **添加后端（发现向导）**：首次启动（每设备一次）或手动重开走四步向导；`backend_discover` 返回扁平候选由 UI 分组 → 选择 → 逐卡确认写 profile 与 `trusted_hash` → 完成步用 `backend_set_default` 选默认后端，并按需显式触发测试连接或查看登录/安装指引。
2. **新建跨后端线程**：composer 选后端（默认 `activeId`）→ `runtime_ensure(backendId)` → 连接该运行时 → `session/new`（按 5.3 计算 `mcpServers`）→ 记录线程绑定 → 能力门禁取该运行时握手结果。加载旧线程同理。
3. **MCP 注册、迁移、导入与授予**：P2 首次启用把旧 localStorage 条目迁移到 local host 注册表；MCP 设置页（按 host 切换）可添加/粘贴/从原生配置 Copy·Move（写前备份；仓库来源受信任门禁）；需要 OAuth 的由 Zoder 浏览器授权（PKCE/state/回环或粘贴回调）并存令牌；选择后端与工作区开关与（远端时）`credentialDelivery` 确认 → 确认后写 grant 与确认哈希 → 下次 `session/new`/`session/load` 生效（桥内校验 host 后解析秘密/注入 OAuth header）。
4. **投影技能**：启用技能 → 生成计划与摘要预览 → 写前复核 → 备份后写目标并更新 manifest（默认复制；链接选项用 junction/回退）→ 矩阵刷新；目标变化则该项中止；冲突不写；移除只删 Zoder 创建且未改动的文件/文件夹；stub 技能只随 Zoder MCP 授予投影。
5. **委派**：父线程 agent 调 `delegate_task` → 校验目标后端已信任、启用、允许被委派、模型声明、权限不放大 → 落盘 Task/Dispatch 并默认异步返回 → 子线程运行、审批冒泡、`task_ask`/gate 在父线程或待答卡片可见 → worker 调 `worker_done` 带 `taskId + dispatchId + outcome` → 结果落盘后按父线程状态唤醒/排队/仅可查询；连续失败熔断；血缘视图显示 Task/Dispatch 状态与 `requested/effective`。
6. **接力**：用户点“交给 B” → 预览种子 → 确认 → B 上新建线程并发送种子 → 标注有损与来源线程。
7. **停止/关闭**：停止线程只取消该会话；停止父线程级联子线程；停止结果按三态报告，无法证明退出返回可见 `stop_unknown` 而不清状态；关闭运行时终止其子进程并清空连接池，不影响其他运行时。
8. **终端继续（P5）**：在结构化会话或终端托管会话上选择“在终端/对话中继续” → 仅在支持时复制为目标形态的新会话（裁剪并标注有损，原会话保留）；否则禁用并说明。

## 8. 对现有规格的修订映射

以下为对 `docs/specs/external-backend/` 等既有规格的修订/替代映射（需求 ID 均为规格内局部编号，本文件其余处不再混用）：

| 既有规格与条目 | 修订方向 | 新规格对应 |
| --- | --- | --- |
| `external-backend` FR-001 / 不变量“同一时间只有一个活动后端连接” | 允许同时多个运行时；每线程绑定一个后端；`activeId` 仅默认后端 | `multi-backend` FR-001、FR-002、FR-003 |
| `external-backend` FR-009 / FR-010 | 切换改线程级，不再清空全量；会话/工作区命名空间仍隔离，线程索引不串号 | `multi-backend` FR-002、FR-004 |
| `external-backend` FR-011（WebSocket token 等） / NFR-005 | 保持 bridge 只连本机；每运行时独立本机票据 | `multi-backend` FR-001、NFR-001 |
| `external-backend` FR-012（命令确认） | 保持不变；发现向导复用同一确认与 `trusted_hash` | `multi-backend` FR-008–FR-010 |
| `external-backend` FR-015 | 失败隔离扩展为多运行时，不自动切回内置 | `multi-backend` FR-006 |
| `external-backend` FR-016（预设） | 预设表升级为发现目录（最低要求版本/形态/结构化核实） | `multi-backend` FR-008 |
| `external-backend` FR-017（MCP 按后端显式确认） | 措辞保留；升级为 host 注册表、稀疏工作区开关、导入/OAuth/迁移与 host 凭据边界 | `multi-backend` FR-011、FR-017、NFR-001 |
| `external-backend` FR-002 / NFR-007（默认内置、特性开关） | 保留内置默认与开关；新开关 `MultiBackend`、`SharedLibrary`、`ZoderMcp`、`TerminalBackend` 默认关 | `multi-backend` FR-003、NFR-006 |
| `external-backend` 能力门禁（`agentInfo.name === "goose"`） | 改为能力驱动；goose 扩展包按方法探测 | `multi-backend` FR-005、FR-007 |
| `external-backend` AC-001 / AC-009 等验收 | 同步为线程绑定、默认后端与状态归属 | `multi-backend` AC-002、AC-004 |
| `remote-workspace`（SSH 宿主） | 资产与凭据加 host 维度；本机秘密不得注入远端；远端发现与注册表管理后续 | `multi-backend` FR-011、FR-012、NFR-008 |
| `skill-layers` | 来源分层保留；与 Library 投影/矩阵对接；目录覆盖先核实再启用 | `multi-backend` FR-012 |

新增不变量（已写入 `multi-backend` PRODUCT）：跨后端/跨 host 流动显式可见；委派权限不放大、完成只认当前 dispatch；Library 所有权与计划一致性；存续以退出证据为准；权限审批永不代答；未核实目录不启用；自动向导每设备一次。

同步更新 `docs/compatibility/acp-backends.md`（能力包、技能目录核实、MCP 接受情况、能力层级）与 `docs/specs/skill-layers/`。

## 9. 分期实施

| 阶段 | 交付 | 退出标准 | 回滚 |
| --- | --- | --- | --- |
| **P0 地基**（无用户可见变化） | `BackendRuntime` 抽象与按后端 gate；每后端 generation/incarnation；存续三态基础；`persist.rs` 共享存储；线程索引与 store 绑定 | 现有 UI/Rust 测试、e2e 全绿；开关关闭行为与今日一致 | 纯内部重构，git revert |
| **P1 并发与发现** | 运行时连接池、按线程连接与审批归属、`Composer` 后端选择、`backend_set_default`；能力驱动门禁；`backend_discover`（扁平列表 + 最低要求版本/形态/结构化核实）；首次启动向导（四步、每设备一次、显式测试/指引） | 双后端并行互不影响、审批可辨认；向导每设备一次且关闭/关窗计已展示；发现阶段零进程启动；单后端回归无变化。`MultiBackend` 默认关 | 关开关只显示默认后端并隐藏向导与发现入口 |
| **P2 共享资产** | `SharedLibrary`；MCP host 注册表/迁移/导入（信任门禁+备份）/OAuth/秘密与 host 边界注入；Library 计划/摘要/复核/备份/junction 选项与矩阵；stub 技能与 `zoder_guide` | 同技能在 goose 与外部后端可用；计划变化中止写入；OAuth 授权/刷新/撤销可用；host 边界拒绝本机凭据注入远端；扫描不到秘密；旧 MCP 数据迁移带回滚副本 | 关开关隐藏资产页；manifest 一键撤销；令牌/备份可清理；`toml` 可随阶段移除 |
| **P3 协作** | `ZoderMcp`；Zoder MCP server 与调用者作用域令牌；持久化 Task/Dispatch/Message/Gate、worker 工具、异步唤醒/有界同步、熔断；血缘/待答卡片；接力；并行扇出默认 worktree | goose 线程委派外部后端并拿到结果；越权访问被拒；陈旧回报被拒；审批冒泡可见；停止无残留；接力不自动发生 | 关开关不注入 Zoder MCP；已创建线程/记录保留可读 |
| **P4 可观测与收敛** | 方法级审计与跨后端用量汇总（FR-019）；兼容性文档；延迟基准；presubmit | 审计不含参数/秘密；用量汇总与各后端 `usage_update` 一致；单后端延迟 ≤ 20% | 删钩子注册即回退 |
| **P5 终端托管（可选）** | `TerminalBackend`；受管 PTY 适配器与可见原始终端；继续复制（有损、能力门控） | CLI agent 可对话并在可见终端回答提示；降级标注完整；开关关闭入口隐藏 | 关开关隐藏并停止新建 PTY 会话 |

每阶段先更新/确认规格、补测试再实现，并跑 presubmit。

## 10. 验证矩阵

- **UI**：`npm --prefix ui test -- --run` + `npm --prefix ui run build`；store 多连接/审批归属/线程切换/`backend_set_default`/Task 状态；组件测试覆盖后端选择、向导四步（含一次展示与关窗语义）、资产矩阵与计划预览/冲突/诊断、血缘与待答卡片、用量 UI；i18n 成对。
- **Rust**：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`；覆盖多运行时隔离与按后端 gate、generation/incarnation fencing、三态与 `stop_unknown`、共享存储锁/原子写/损坏恢复、grant `trustedHash` 不含秘密、导入信任门禁/大小上限/备份、OAuth 授权/刷新/撤销/粘贴回退、host 凭据边界、桥内解析失败拒绝、发现零进程与字段、Library 计划/复核/备份/未改动副本/junction/containment、编排状态机/幂等/熔断/`missing_worker_done`、Zoder MCP 作用域令牌与越权拒绝。
- **e2e**：`ui/e2e/fake-agent.mjs` 扩展双后端、固定发现表与 `--terminal`；覆盖并行与默认 worktree、委派（幂等/熔断/ask/gate/异步唤醒/同步超时/缺回报）、审批冒泡与停止、向导（首次/关闭关窗/升级不重弹/零进程）、MCP 导入/OAuth/host 边界、技能更新计划/复核、终端可见交互与继续复制。
- **文档与一致性**：`check-specs`、`check-redaction-parity`、`check-versions`、`THIRD_PARTY_NOTICES.md` 同步 `toml`。
- **真机**：内置 goose + 一个外部 ACP，实测耗时与残留进程；走查 OAuth 授权/撤销与技能更新计划。

## 11. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 多运行时进程/端口/恢复复杂度 | 外部运行时按需启动、每运行时独立 Job Object、显式停止、按后端 gate、退出回收断言残留为 0 |
| 审批/错误归属混乱 | 待办与通知强制带 `backendId` + 线程标题；审批按连接路由 |
| 技能目录与其他工具互相覆盖或误写 | manifest 所有权、计划摘要 + 写前复核 + 备份、junction 校验、不删非 Zoder 文件夹、默认复制 |
| 外部后端不继承 goose 补丁 | 持续提示；桥只做审计与边界补偿，不假装沙箱 |
| 委派失控或协议卡死 | 目标限于已信任且允许被委派的后端与声明模型；权限不放大；上限；默认异步 + 有界同步 + 排队唤醒 + 缺回报兜底；权限审批不代答 |
| Zoder MCP 越权与凭据跨主机泄漏 | 调用者作用域令牌 + 子树限制 + 跨后端单独授权；凭据绑定 host + 远端显式确认；令牌内存风险在确认页说明 |
| OAuth/导入/并发写失败 | PKCE/state/回环或粘贴回退/刷新/撤销；仓库信任门禁 + 大小上限 + 备份；共享存储锁 + 原子写 + 损坏降级 |
| 存续误判与终端托管有损 | 三态与 `stop_unknown`；可见原始终端让用户回答提示；`TerminalBackend` 默认关、P5 独立 |
| 并行扇出冲突 | 多后端默认各自 worktree；共享工作区需显式选择并提示 |
| 发现目录过期或单后端回归 | 目录带核实日期与结构化核实，最低要求版本与已安装版本区分；P0 等价重构 + 开关默认关 + 延迟基准 |

## 12. 裁定与待确认项

**已裁定（可反转，理由如下）**

- 线程是后端绑定的单位；Zoder 拥有线程与 transcript；审批、血缘、接力、快照依赖自有数据（T3 验证）。
- 所有已确认后端在控制面一视同仁，门禁按能力而非名字；默认后端只是出厂默认。
- MCP 采用 host 级注册表 + 按后端/工作区显式授予 + Zoder 持有 OAuth（PKCE/回环或粘贴回调）+ 凭据 host 边界；技能采用发现 + 开关 + 计划式投影（默认复制、junction 可选）。
- 委派采用持久化 Task/Dispatch/Message/Gate，默认异步、有界同步、缺回报兜底；被委派目标**默认关闭、逐后端显式开启**。
- 权限审批永远只由用户在 UI 回答；Zoder MCP 无代答工具；调用者令牌限定自身线程子树。
- Zoder MCP 传输采用回环 HTTP + 本机票据（已定）。
- 自动发现每台设备只自动展示一次向导，关闭任一方式均计已展示；升级不重复弹。
- 不做模型网关、不做自动账号切换、不做空闲自动回收、不做可视化 DAG。
- 终端托管作为独立开关的降级适配器单列 P5，不与结构化 ACP 后端混为一谈。

**待确认（影响范围，但不阻塞成文）**

1. 全局技能投影默认写到共享根 `~/.agents/skills` 还是只写项目级目录（全局写入影响面更大）。
2. 是否在 P1 就允许同一线程在用户确认后换后端（有损槽位），还是只通过 P3 的接力入口。
3. 开启 P3 开关时，内置 goose 的 Zoder MCP 授权是否弹一次引导（默认仍关闭、需确认）。
4. 首期发现目录除现有四个（Goose、Claude Code、Codex、Gemini CLI）外先纳入哪些适配器（OpenCode、Grok、Pi、Cursor 等需先完成事实核实）。

## 13. 复杂度与回退

- 不引入通用插件/中间件框架：P2 只有一处针对 `session/new`/`session/load` 的秘密引用与 OAuth header 注入，P4 复用。
- 不新增数据库：线程索引、MCP 注册表、编排状态经共享存储层写版本化 JSON；UI 沿用 `createVersionedStorage`；不做可视化 DAG 与自动回收。
- 新增依赖只有 `toml` crate（读取 Codex 配置），已记入复杂度跟踪与 `THIRD_PARTY_NOTICES.md`；浏览器打开复用 `windows-sys`。
- 外部借鉴细节保存在本地 `参考/` 报告，不提交；设计文档只保留决策与来源链接。
- 每阶段独立开关与关闭回退路径见第 9 节；关闭开关不丢用户已有配置与线程；单后端用户不承担多运行时成本。
