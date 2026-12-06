# dsh-rs 借鉴报告

> 研究对象：[itongxiaojun/dsh-rs](https://github.com/itongxiaojun/dsh-rs)
> 研究快照：`b7a1a1afef82d1222d81e5e2966180e24ce469f3`（2026-08-25，浅克隆）
> 对比对象：Zoder（Tauri 2 + React 19 + 打补丁的 goose 1.61.1 ACP sidecar）
> 报告日期：2026-12-06

## 0. 结论摘要

dsh-rs 是 DeepSeek Harness（TypeScript）的 Rust 移植：单个 crate（`dsh-rs 0.2.0`，约 7.5k 行 Rust，41 个源文件，MIT），内核是 cordis-rs 插件框架。它把 LLM 适配器、工具、会话持久化、系统提示装配和 **agent 循环本身** 都做成插件，通过 `Context` 上的 `inject` / `provide` 组成依赖图，插件卸载时注册的 effect 按 LIFO 自动回收。

最值得 Zoder 借鉴的不是它的插件内核，而是它在 **运行时语义** 上的几个成熟设计：

1. **双通道收件箱**：`followup`（下一回合）、`steer`（当前回合的下一个 step）、`inject`（只入队不唤醒）三种输入语义；忙时发送不中止当前工作。
2. **取消保留部分结果**：取消令牌同时竞速“建立流”和“逐 chunk 消费”，中断时把已生成文本封成带 `interrupted` 标记的 assistant 消息，并写入带原因的回合结束事件。
3. **静止点（when_idle）与 keep_inbox**：切换、导出、退出前可以等待“驱动不忙且收件箱为空”的确定状态；取消是否保留队列由调用方决定。
4. **工具执行管线**：`pre-execute → 单调 guards → execute → post-execute`；guards **只能拒绝、不能放行**，且在下发前执行，不受监听器顺序影响。
5. **机器可读的工具结果**：工具失败带稳定错误码（`UNKNOWN_TOOL`/`DENIED`/`APPROVAL`/`EXECUTE`/`BAD_RESULT` 等），而不是让 UI 去嗅探文本。
6. **会话日志与崩溃修复**：append-only 事件日志 + surface 投影；加载时把没有 `TurnEnd` 的开放回合补成 `interrupted`。

不建议照搬：cordis 内核、cdylib 动态插件 ABI、把模型历史完全改为日志派生（goose 的 SQLite 已拥有历史）、以及 dsh 尚未实现的 `surface/replace` 应用路径。

在本次研究会话中，已先行落地两个低风险项（见 §5.2）：

- 供应商重试退避参数（初始/上限间隔）的序列化与设置 UI；
- 回合 `stopReason` 提示（输出上限、被取消）与重连中断提示。

提交：`11c75ac feat: expose retry backoff and report turn stop reasons`。

---

## 1. 研究对象与方法

### 1.1 仓库概况

| 项 | 值 |
|---|---|
| 定位 | “everything is a plugin, in Rust”，DeepSeek Harness 的 Rust 移植 |
| 内核 | [cordis-rust](https://github.com/redoop/cordis-rust)，原 DSH 插件系统的 Rust 版本 |
| 形态 | 单 crate：lib `dsh_rs` + bin `dsh`；另有 `crates/dsh-plugin-contract`（C ABI）与示例 cdylib 插件 |
| 规模 | 41 个 `.rs` 文件，约 7.5k 行；README 声称 70 项测试 |
| 许可 | MIT |
| 活跃度 | 17 stars / 5 forks（研究时） |
| 主要模块 | `llm/`、`session/`、`tools/`、`core/`（提示词 + agent 循环）、`bundle/`（组合与动态插件）、`cli/`（TUI）、`api/`（服务接口与类型化事件） |

### 1.2 研究方法

- 浅克隆后直接阅读源码，按五个子系统并行深读：agent 循环、会话日志、工具管线、提示词/插件、LLM 适配；
- 每个子系统输出候选借鉴点（含 `file:line` 证据、机制说明、对 Zoder 的适配度与成本）；
- 再用一个排序代理按“价值/成本”为 Zoder 排序，并对“不应借鉴”的部分给出理由；
- 关键结论回到 goose 源码交叉验证（尤其是 DeepSeek `reasoning_content`、thinking 保留格式、工具审查结果结构）。

### 1.3 局限

- 未运行 dsh-rs：离线 cargo 缓存缺少 cordis 依赖，`cargo test` 无法执行；其测试结论来自 README 与源码阅读；
- 浅克隆只有单个快照，未考察历史演进与 issue；
- 上游 API 可能变化，引用行号以本快照为准。

---

## 2. 架构总览

### 2.1 插件内核

- 每个插件声明 `inject`（依赖的服务键）与 `ctx.provide`（提供的服务）；内核计算依赖图并在 provider 出现/消失时让 fiber 收敛到目标状态（`PENDING → LOADING → ACTIVE`）。
- 插件注册的一切（工具、提示词节、监听器）都包在 `ctx.effect(...)` 里，返回 `Disposer`；卸载按 LIFO 执行，避免“半边注册”。
- 服务键示例：`llm`、`llmStreams`、`sessions`、`tools`、`systemPrompt`、`agents`。
- 依赖注入的价值主要在于 **组合与替换**：换 provider、加工具、拦截事件都不需要改 agent 循环。

### 2.2 回合流程（README 与 `src/core/loop_driver.rs`）

```text
turn/start
  claim next-step input + 一条 queued message
  assemble prompt sections + tool schemas
  -> agent/pre-step (waterfall: reject | enter(messages))
     step/start
     append entered messages
     derive model history from log
     agent/request -> llm/stream -> assistant/chunk* -> assistant/message
     tool/call* -> tools/pre-execute -> guards -> tools/execute -> tool/result*
     step/end
     tools owe another request, or next-step input arrived -> next step
  -> agent/turn-stopping (serial)
turn/end
```

- `turn/*`、`step/*`、`user/message`、`assistant/*`、`tool/*` 是 **持久事件**；`agent/pre-step`、`agent/request`、`llm/stream`、`tools/*` 是 **waterfall**（监听器可拒绝或改写）。
- `session/event` 是事件总线；`session/flush` 是等待落盘的检查点。

### 2.3 目录职责

| 路径 | 职责 |
|---|---|
| `src/types/` | 消息、流、会话事件、agent 选项等共享词表 |
| `src/api/` | 服务 trait、类型化事件、manifest |
| `src/llm/` | 适配器接缝、mock、OpenAI 兼容 SSE、block assembler、provider 路由 |
| `src/session/` | append-only 事件日志、store、surface 投影、JSONL 持久化与崩溃修复 |
| `src/tools/` | 工具注册表与守卫管线、内置工具（bash/read_file/write_file/edit_file/glob/grep/todo_write） |
| `src/core/` | 系统提示装配、agent 注册表与句柄、agent 循环驱动 |
| `src/bundle/` | 基础 bundle 组合、profile 安装、动态插件宿主 |
| `src/cli/` | 终端聊天 TUI 与运行辅助 |

---

## 3. 关键机制深入

### 3.1 双通道收件箱：followup / steer / inject

**证据**：`src/core/agent.rs:25-29, 95-112, 159-176`；`src/core/loop_driver.rs:301-347`。

- `Inbox` 有两条有序队列：`next_turn` 与 `next_step`。
- `followup(message)` 入 `next_turn` 并唤醒驱动：当前回合结束后作为 **新回合** 执行。
- `steer(message)` 入 `next_step` 并唤醒：由正在运行的回合在 **下一个 step 边界** 领取，正好在工具结果之后、下一次模型请求之前并入历史。
- `inject(message)` 只入 `next_step`、不唤醒：等下一次有工作时才作为上下文进入。
- `claim_batch`（回合打开时）只消费 **一条** followup + 全部 steer，保证每回合有且只有一条开场消息，同时允许运行中插话；`claim_next_step` 只在 step 边界消费 steer。
- “工具调用欠一次请求”时，即使没有新的 step 输入，循环也继续下一步（`owes_request`）。

**对 Zoder 的意义**：Zoder 的 `send()` 在 streaming 时没有守卫，第二次 `conn.prompt` 会被 goose 以 `invalid_params` 拒绝并提示改用 steer；Composer 目前干脆禁止 streaming 时提交（`ui/src/components/Composer.tsx:400`）。这既是一个可见失败，也是一个可以低成本获得的产品差异点。

**落地方案**：

1. `ui/src/state/store.ts` 增加每会话 outbox，两条 lane：`followup` 与 `steer`。
2. `status === "streaming"` 时普通发送进入 followup，UI 显示“待发送”；当前 `conn.prompt` 的 Promise 结束后自动出队，**不要重复发 prompt**。
3. 插话入口：从 `session_info_update` 的 `_meta.goose.activeRunId` 取 `expectedRunId`（goose 在 `src/acp/server.rs:1970-1977` 写入），调用 `_goose/unstable/session/steer`（`crates/goose-acp-types/src/custom_requests.rs:219-242`），返回的 `messageId` 可与后续 `UserMessageChunk` 的 `_meta.goose.steer` 关联。
4. `inject` 在 goose 没有直接等价物，暂不实现。

成本：中等；风险：steer 是 unstable 前缀，`expectedRunId` 有竞态，outbox 要跨重连保留。

**2026-12-06 已实现**：store 按会话保存 followup 队列，流式期间 Enter 入队并在当前 `prompt` 返回后自动续发；Composer 增加「插话」按钮，通过 `session_info_update` 的 `activeRunId` 调用 `_goose/unstable/session/steer`，失败时回退为排队；`queuedSteer` 与 `UserMessageChunk.messageId` 用于把插话拆成独立用户消息，避免拼接到上一条提示。取消会清空当前会话队列；`inject` 未实现，队列已按会话持久化到本机存储。

### 3.2 取消 = 原因 + 部分结果落盘

**证据**：`src/types/session.rs:14-27, 82-90`；`src/core/loop_driver.rs:196-217, 224-247, 249-275, 292-299`；`src/types/agent.rs:43-51`；`src/session/persistence.rs:117-140`。

- `TurnEndReason`：`Completed / Aborted { cause } / Blocked / Error / MaxTokens / Interrupted`。
- 取消令牌同时竞速“建立流”和“逐 chunk 消费”；中断时把 assembler 中已生成内容封成带 `interrupted: true` 的部分 assistant 消息，再写 `StepEnd` 与 `TurnEnd(Aborted)`。
- 持久化层加载时扫描日志，若存在没有 `TurnEnd` 的 `TurnStart`，补一条 `TurnEnd(Interrupted)`。
- 取消原因有枚举（用户、父级、hook、销毁），UI/导出/重放可以区分。

**对 Zoder 的意义**：`store.cancel()` 目前先乐观地把 `status` 置为 `ready` 再调用 `connection.cancel`，不记录原因、不等待服务端确认；`send()`/`regenerate()` 忽略 `PromptResponse.stopReason`。于是“用户停止 / 达到输出上限 / 连接中断”在 UI 上不可区分，半截回复被当作完整回复。

**落地方案**：

- 已落地的一部分：`stopReason` 为 `max_tokens` / `cancelled` 时显示提示（见 `11c75ac`）；重连中断后提示“上一轮回复因连接中断而停止”。
- 后续：给 transcript item 增加 `interrupted` 标记，取消时保留部分文本并追加“已停止”系统项；取消原因枚举（用户停止、切换会话、后端重启、hook 拒绝）；只有 `PromptResponse` 返回或超时后才收尾，不再乐观置 ready。
- 若要跨重启可靠，需要 §3.4 的客户端 journal。

### 3.3 when_idle 静止点与 keep_inbox

**证据**：`src/core/agent.rs:121-151, 299-305, 351-366`；`tests/core.rs:220-262`。

- `when_idle` 的定义：驱动不忙 **且** 收件箱没有未领取消息；通过 settle watch 唤醒。
- `cancel(cause, keep_inbox)`：取消只发令牌；是否清空两条队列由 `keep_inbox` 决定。
- `dispose_all` 先逐个 dispose，再用 2 秒超时等待 idle，避免把运行中的驱动半途丢弃。

**对 Zoder 的意义**：`openSession` 在旧会话 streaming 时只把新会话状态置 ready 就切走，旧 run 仍在 sidecar 继续；`setWorkspace` 在 streaming 时直接 return；关闭窗口/退出时没有“等待静止”的概念（重启 sidecar 会直接杀掉运行中的回合）。旧 run 的 `session/update` 会被 store 按 `currentId` 过滤掉，用户却以为已经停止。

**落地方案**：

- store 维护每会话 `activeRunId`、pending 计数与 outbox；暴露 `awaitIdle(sessionId)`（prompt 已返回且队列为空才 resolve）。
- `openSession` 二选一：`awaitIdle`，或 `cancel(cause="switch", keepInbox=true)` 后切换，把该会话的 followup/steer 留在它自己的 outbox。
- `setWorkspace`、会话导出、窗口关闭/退出（Tauri close 事件）统一 `awaitIdle` 并带超时；`cancel` 增加 cause 与 keepInbox。
- 注意：切换会话本身不一定要取消旧 run；若选择不取消，要确保旧 run 的更新不会污染新会话（Zoder 已做 sessionId 过滤），并让侧栏显示“仍在运行”的状态。

成本：小到中；风险：低。

### 3.4 append-only 会话日志、surface 投影与崩溃修复

**证据**：`src/session/session.rs:1-30, 68-85, 119-141`；`src/session/persistence.rs:1-75, 117-150`；`src/session/store.rs:112-128, 184-217`；`src/types/session.rs:65-108`。

- 事件日志是唯一事实；`surface` 只是“消息型事件”的 seq 有序列表；模型历史每次由 `derive_messages` 从 surface 现算。
- `append` 分配 seq 并把事件推入日志；持久化只写内存 buffer，`flush` 才追加 JSONL。
- `repair_crash_turns` 在加载时补 `TurnEnd(Interrupted)`；`load_with_repair` 是唯一入口。
- `fork` 只允许在稳定前缀（不在开放回合内）分叉，子会话写 `parent_session` 与 seed 长度。
- dsh 自身也有缺陷，不应照抄：seq 用日志长度而不是 `max(seq)+1`（有空洞时会重复）、`fetch_add` 在日志锁外、JSONL 不持久化 request header、单行损坏会导致整次加载失败。

**对 Zoder 的意义**：Zoder 的模型历史由 goose SQLite 拥有，`derive_messages` 不适用；但“客户端自己的 durable 副本”有现实价值：`sessions.db` 损坏时 Zoder 会备份后隔离并删除数据库（`apps/desktop/src-tauri/src/session_db.rs`），ACP 回放又会跳过 `SystemNotification` 与未知内容，UI 侧的投影（通知、审批、错误）没有持久来源。

**可借的两层**：

1. **轻量**：加载/重连时的 `reconcile`（UI 内存即可）——若最后一轮没有终止者（`activeRunId` 为空且状态仍是 streaming），补一条 `interrupted` 标记并复位状态；把 `stopReason` 映射成本地枚举。成本：小。
2. **完整**：Tauri 侧 `append_session_event` 把 ACP 原始 update / permission / prompt 结果写成 `<data_root>/sessions/<id>.events.jsonl`，打开会话时先投影 journal，缺失时再回退到 goose 回放。goose 仍是模型历史的权威，journal 只做审计/投影。成本：中。

### 3.5 工具执行管线与守卫

**证据**：`src/tools/registry.rs:1-20, 65-68, 132-242`；`src/types/tools.rs:14-27`。

- 四段式：`tools/pre-execute`（allow/deny/ask 决策 waterfall）→ **单调 guards** → `tools/execute`（包裹实际执行）→ `tools/post-execute`（可替换结果）。
- Guards 只有 `Some(reason)` 拒绝与 `None` 放行，**没有 allow**，因此监听器顺序无法把拒绝变回允许；guard 在下发前运行，而不是在决策时运行。
- 工具失败带稳定错误码：`UNKNOWN_TOOL`、`PRE_EXECUTE`、`DENIED`、`APPROVAL`、`EXECUTE`、`BAD_RESULT` 等，循环不再靠解析文本判断 `is_error`。
- `ToolDefinition.is_concurrency_safe` 标记可并发执行的工具。

**对 Zoder 的意义**：

- Zoder 已有 Claude hooks、安全检查器与命令级审批，但 UI 仍用字符串匹配判断“自动拒绝”：`ui/src/components/ToolCallCard.tsx:23,35` 搜索 `"Command policy requires approval"`；ACP `_meta` 中的审查结果被丢弃。应改为机器可读的 outcome。
- 审批与真正下发之间存在 TOCTOU：用户批准后，路径可能被换成符号链接、cwd 变化、文件被替换。dsh 的“下发前 deny-only guard”正是为这种窗口设计的。
- 工具结果没有统一的后处理：shell/MCP 输出里可能包含 provider key、bearer token；模型与会话历史都会看到。

**推荐落地**：

1. **机器可读 outcome（小而高价值）**：在 goose 的 ToolCall/ToolCallUpdate `_meta` 中加 `{code, source, rule, retryable, severity}`；保留 `_meta` 到 transcript item；ToolCallCard 按 `code` 提供“切到 approve / 重试 / 查看完整输出”。没有 `_meta` 时回退到现有文本判断。
2. **下发前 deny-only guard**：在 goose 工具执行前重新 canonicalize 路径、检查符号链接、cwd、硬拒绝规则；不可被 Allow 审查结果覆盖。
3. **post-execute 统一变换**：在扩展调用与 ToolResponse 落库之间做一次可替换变换：脱敏环境变量中的密钥、截断巨量输出、附加 `duration_ms`/`exit_code`/`full_output_path`。goose 已有 `ExtensionManager::sanitize_result` 这个单点（`crates/goose/src/agents/extension_manager/mod.rs:208`），扩展它比新增中间件更直接。

成本：1 小，2 中，3 小到中。风险：脱敏要保守（只替换确认的密钥值与明显 token 模式），避免破坏正常输出。

### 3.6 系统提示装配与能力清单

**证据**：`src/core/prompt.rs:44-71, 117-130, 163-186`；`src/api/manifest.rs:20-33, 72-79, 94-108`；`src/bundle/mod.rs:92-159`。

- `PromptSection`：唯一 name、i32 order、静态或惰性文本、`complete` 标记（可整体覆盖）。
- 同名注册原地替换，避免重复；`assemble` 按 order 拼接并插值 `{{variables}}`。
- `PromptContext`：动态上下文物化为 durable 的 user-role 快照（进入历史，可重放）。
- `PluginManifest`：声明 provides/requires/tools/config；bundle 收敛后注册 manifest，并用依赖覆盖校验发现“缺失的 provider / 未被使用的声明”。
- bundle/profile：按固定顺序安装插件，失败时报告是哪个 bundle 的哪一项失败。

**对 Zoder 的意义**：goose 拥有提示词装配，Zoder 不应重写；但有两点可借：

1. **能力清单校验**：给 Zoder 的扩展/skill/agent/recipe 增加 manifest（MCP server 提供 tools/resources；skill 依赖工具名；recipe 依赖 skills），在设置页展示并校验依赖覆盖。Zoder 已有 MCP 管理、技能/代理/配方 UI，这个补强很自然。
2. **提示词节模型**：如果要改 goose，可按 name+order 管理 AGENTS.md/CLAUDE.md/技能目录/能力画像，同名替换、`complete` 覆盖。成本中等，收益取决于是否真的出现“多来源提示互相覆盖”的问题。

### 3.7 LLM 适配与 DeepSeek 细节

**证据**：`src/llm/adapters/openai.rs:67-78, 118-202, 322-330`；`src/llm/runtime.rs`；`src/llm/assembler.rs`。

- SSE block assembler 让文本、reasoning、tool-call 三类 delta 使用 **不相交的 block index**，避免同一流里交错时错拼。
- DeepSeek thinking mode：后续请求必须回传 `reasoning_content`；空的 `tool_calls` 数组要省略；`reasoning_content` 为空时也省略（Kimi 拒绝空字符串）。
- dsh 的反面教材：用 `provider.contains("deepseek")` 的子串猜测决定是否回传 reasoning，而不是按 provider/model 能力声明。

**与 goose 对照**：goose 已经处理得更好——`crates/oi-kit-provider-types/src/formats/openai.rs` 已支持 `reasoning_content` 回传、空 tool_calls 省略、按 provider 的 `preserves_thinking` 与三种 per-model thinking preservation format，并有 split tool-call 合并逻辑。因此 **不要照搬 dsh 的 LLM 层**。

**Zoder 真正的缺口在“暴露与保存”**：

- Zoder 的供应商编辑器只保存 `timeout_seconds` / `max_retries`（本次已补 `initial_retry_interval_ms` / `max_retry_interval_ms`），但没有 `preserves_thinking` 或 per-model `thinking_preservation_format`；
- `provider_models.rs` 保存时整体替换 `value["models"]`，会抹掉用户手工添加的 per-model 字段；应改为按模型名合并；
- UI 只有一个“思考内容”能力布尔值，无法表达 provider/model 级别的 thinking 保留策略。

**落地建议**：在供应商编辑器中增加 `preservesThinking` 与 per-model `thinkingPreservationFormat`（`reasoning_content | content_prepend | content_xml`），保存时按模型名合并；不要复制 dsh 的子串猜测。

---

## 4. 与 Zoder 的对照

| 能力 | dsh-rs | Zoder 现状 | 结论 |
|---|---|---|---|
| 运行中插话 | followup / steer / inject 三语义 | Composer 禁止 streaming 时提交；未接 steer | **值得借**（高） |
| 取消语义 | 原因 + 部分结果 + interrupted | 乐观置 ready；忽略 stopReason | **部分已修**，继续 |
| 空闲协调 | when_idle + keep_inbox | 切会话/退出不等待 | **值得借**（高） |
| 会话持久化 | append-only + surface + crash repair | goose SQLite + ACP 回放；UI 无 journal | 借轻量 reconcile；完整 journal 可选 |
| 工具守卫 | 单调 deny-only guard | hooks + 安全审查；审批后有 TOCTOU 窗口 | **值得借**（高） |
| 工具结果 | 稳定错误码 + post-execute transform | UI 文本嗅探；无统一后处理 | **值得借**（高） |
| 提示词装配 | sections/contexts/variables | goose 负责 | 借 manifest 校验；装配不重写 |
| 扩展组合 | manifests + bundles + 动态 cdylib | MCP/扩展/技能 UI | 借 manifest；不借 cdylib |
| 插件内核 | cordis 依赖注入 | 无（不需要） | **不借** |
| LLM 适配 | 有 DeepSeek 细节，但用子串猜测 | goose 已正确处理 | 不借；补 Zoder 的配置暴露 |

---

## 5. 推荐落地清单

### 5.1 排序（价值/成本）

| 优先级 | 事项 | 价值 | 成本 | 风险 | 主要落点 |
|---|---|---|---|---|---|
| P0 | 供应商重试退避参数 | 中高 | 小 | 低 | `provider_models.rs`、`ModelSettings.tsx` |
| P0 | 回合 stopReason 提示 | 中 | 小 | 低 | `store.ts`、`i18n.ts` |
| P1 | 双通道 outbox + steer | 高 | 中 | 中 | `store.ts`、`connection.ts`、Composer |
| P1 | when_idle + keep_inbox | 高 | 小到中 | 低 | `store.ts` |
| P1 | 机器可读工具 outcome | 高 | 小到中 | 低 | goose `_meta` + `ToolCallCard`/`transcript` |
| P2 | 下发前 deny-only guard | 高 | 中 | 中 | goose 工具执行层 |
| P2 | 工具结果统一脱敏/metadata | 高 | 小到中 | 低 | goose `sanitize_result` |
| P2 | 加载/重连 reconcile（interrupted） | 中 | 小 | 低 | `store.ts`、`transcript.ts` |
| P3 | thinking 保留策略的编辑与保存 | 中 | 小 | 中 | `provider_models.rs`、`ModelSettings.tsx` |
| P3 | 客户端 append-only journal | 中高 | 中 | 中 | Tauri + UI |
| P3 | manifest 依赖覆盖校验 | 中 | 中 | 低 | 扩展/技能/配方 UI |
| P4 | 稳定边界分叉 / 快照元数据 | 中 | 中 | 中 | UI + goose fork |

### 5.2 本轮已落地

1. **供应商重试退避参数**（`11c75ac`）：
   - `ProviderInput`/`ProviderSummary` 增加 `initial_retry_interval_ms` / `max_retry_interval_ms`；
   - `save_to_dir` 写入、`summary_from_value` 读取；
   - `ModelSettings` 增加两个输入框（默认 1000 / 30000），中英文标签；
   - 测试覆盖保存/读取往返。
   意义：预设 JSON 与补丁 0007 早已声明这两个参数，但 Zoder 的设置 UI 与保存路径此前完全不暴露，用户只能改超时和重试次数。

2. **回合 stopReason 提示**（`11c75ac`）：
   - `send`/`regenerate` 读取 `PromptResponse.stopReason`；
   - `max_tokens` 与 `cancelled` 显示提示，不再把截断回复当作正常完成；
   - 重连期间正在流式输出的回合，在重连成功后提示“上一轮回复因连接中断而停止”。
   意义：dsh 的 `TurnEndReason` 思路在 UI 侧的最小可用版本，不需要改 goose。

### 5.3 下一步建议（尚未实现）

1. **outbox + steer**（P1）：先只做 followup 队列（纯 UI，风险最低），验证“忙时发送不丢、不重复 prompt”；再接 steer（需要 `activeRunId` 与 unstable 请求）。
2. **when_idle**（P1）：在切换会话/导出/退出路径上等待静止点；与 outbox 一起做最自然。
3. **工具 outcome `_meta`**（P1）：goose 侧在 ToolCallUpdate 中写入错误码，UI 保留 `_meta`；先让 ToolCallCard 停止字符串嗅探。
4. **post-execute 脱敏**（P2）：扩展 `ExtensionManager::sanitize_result`，对 shell/MCP 文本输出替换已配置的密钥值，并附加执行元数据。
5. **reconcile**（P2）：加载/重连时补 interrupted 标记；与客户端 journal 解耦，先做内存版。

### 5.4 2026-12-06 追加落地

1. **双通道输入**：按会话的 followup 队列 + Composer「插话」按钮；插话按 `queuedSteer`/`messageId` 拆成独立用户消息；stop 时清空当前会话队列。
2. **when_idle 轻量版**：store 提供按会话的 `awaitIdle`；导出前最多等 15s，删除/归档运行中的会话先 `cancel` 再最多等 5s。
3. **加载/重连 reconcile**：`openSession` 与重连 `session/load` 后，若最后一条是用户消息或未完成的工具调用，追加“上一轮回复在完成前中断”标记。
4. **供应商模型字段保留**：`provider_models.rs` 保存时按模型名合并，不再整体替换 `models`，保留 `preserves_thinking`、`thinking_preservation_format` 等手工字段；同时移除已删除的模型。
5. **并发与状态修复**：新建/切换/删除会话不再继承上一会话的 `streaming`；同一会话并发 `openSession` 去重，切走后重选会重新加载；旧会话的加载结果不再覆盖当前会话的 modes/configOptions；发送等待连接期间切换会话，消息留在原会话队列；同工作区切换会话不再重置工作区；切换工作区前取消仍在运行的会话。
6. **配置与插件安全**：供应商按来源文件更新，禁止用预设内部名新建；模型重命名携带 `original_name` 以保留隐藏字段；损坏的供应商文件可在新建时修复，写入改为临时文件重命名，密钥按来源文件定位；Claude 插件 `enabledPlugins:false` 按优先级覆盖，插件规则缓存按用户设置、解析根路径与插件 hooks 内容失效，拒绝逃出插件缓存目录的插件键，并避免把 `\\?\` 路径写入插件环境变量（goose 补丁 0032）。
7. **队列收尾**：插话失败回退到队列后立即尝试续发；归档/删除会清空目标会话队列；导出只等待运行中的回合，超时导出会提示内容可能不完整；中断/带错回合不会让导出空等 15 秒。
8. **思考保留策略**：供应商编辑器暴露 `preserves_thinking` 与每模型 `thinking_preservation_format`（reasoning_content / content_prepend / content_xml），按模型名合并保存并校验取值；文件缺省时按 engine 计算有效默认值（OpenAI 为 true），避免编辑后被静默写成 false。供应商写入使用临时文件 + rename，失败时回退 copy（兼容 Windows 重定向/EFS 目录）。
9. **工具输出脱敏**：goose 补丁 0034 在 `ExtensionManager::sanitize_result` 中收集敏感环境变量值（`API_KEY` / `*_KEY` / `TOKEN` / `SECRET` / `PASSWORD`，长度 ≥ 12），把工具文本中的完整匹配替换为 `[redacted]`，在结果进入会话前生效。
10. **工具结果 outcome**：goose 补丁 0037 为审批拒绝、命令策略拒绝、参数解析失败、工具不可用/未处理写入 `_meta.goose.outcome = {code, source, retryable}`；失败但无显式 outcome 的 MCP 结果补 `tool_error`；UI 工具卡显示结构化标签，并保留旧的文本回退。补丁 0039 进一步覆盖权限取消（`cancelled`）、hook 拒绝（`policy_denied`/`hook`）、过期审批（`approval_expired`）与过期工具的解析错误。
11. **队列持久化**：followup 队列按会话写入本机存储（文本与附件，约 1MB 上限），重启或切换工作区后恢复到原会话，重新打开时按 when_idle 续发。

仍未实现：完整客户端 append-only journal、manifest 依赖校验、稳定边界分叉/快照。

---

## 6. 不建议借鉴

| 项 | 理由 |
|---|---|
| cordis 插件内核 | Zoder 的扩展边界在 MCP/配置/设置，不需要进程内依赖注入内核；引入会重写后端并增加调试复杂度。 |
| cdylib 动态插件 ABI | 与 MCP 能力重叠；无沙箱、vtable/UB 风险、跨平台打包与签名成本高。需要原生工具时用 stdio JSON-RPC 更稳。 |
| `derive_messages` / 日志派生模型历史 | goose SQLite 已是模型历史权威；替换成本高且收益主要是“可重放”，Zoder 可用客户端 journal 局部满足。 |
| `surface/replace` 实现 regenerate/edit | dsh 只定义了 `Replace` 类型并暴露，实际没有应用路径；属于未验证设计。 |
| 完整 request envelope（渲染后的 system prompt + 工具 schema） | 需要 sidecar 深度配合；先做 ACP `_meta` 级别的可审计字段即可。 |
| around-execute 中间件 | 现有 hooks + inspectors 已覆盖大部分需求；参数改写会让审批失效。 |
| profile-as-bundle 组合 | 范围大；Zoder 的 provider preset 已覆盖模型/供应商子集，扩展/技能已有各自配置。 |
| dsh 的具体缺陷 | seq 用长度、`fetch_add` 在锁外、header 不落盘、单行损坏导致整次加载失败、DeepSeek 子串猜测——不要复制。 |

---

## 7. 建议实施顺序

**阶段 1（纯 UI，低风险）**
- outbox（followup）与 Composer 的“待发送”状态；
- when_idle（切换/导出/退出）；
- reconcile + interrupted 标记；
- 工具 outcome 的 UI 回退路径（先保留文本判断作为 fallback）。

**阶段 2（sidecar 小补丁）**
- ToolCall/ToolCallUpdate `_meta` outcome；
- `sanitize_result` 脱敏与元数据；
- thinking 保留策略字段的读写与按名合并；
- 下发前 deny-only guard。

**阶段 3（数据模型，按需）**
- 客户端 append-only journal（审计/投影/恢复）；
- 稳定回合边界分叉与快照元数据；
- manifest 依赖覆盖校验。

---

## 附录 A：25 条候选清单

> 适配度/成本来自并行阅读与排序代理；状态为本报告撰写时的判断。

| # | 来源 | 想法 | 适配 | 成本 | 状态 |
|---|---|---|---|---|---|
| 1 | loop | 双通道收件箱：followup / steer / inject | 高 | 中 | 推荐（P1） |
| 2 | loop | 取消 = 原因 + 部分结果落盘 | 高 | 中 | 部分已落地，继续 |
| 3 | loop | when_idle 静止点与 keep_inbox | 高 | 小 | 推荐（P1） |
| 4 | loop | 请求头快照与稳定前缀分叉 | 中 | 中 | 备选（P3） |
| 5 | loop | turn/step 事件词表 + 纯 reducer | 中 | 中 | 备选 |
| 6 | session | 客户端 append-only JSONL journal | 高 | 中 | 备选（P3） |
| 7 | session | 加载/重连修复未闭合 turn + stopReason | 高 | 小 | 部分已落地 |
| 8 | session | 每次记录请求信封（config/system/tools/hooks） | 高 | 中 | 长期 |
| 9 | session | surface/replace 编辑历史 | 中 | 中 | **不借**（未实现） |
| 10 | session | 稳定 turn 边界分叉 + 血缘元数据 | 高 | 中 | 备选（P3） |
| 11 | tools | 统一 post-execute 变换 | 高 | 中 | 推荐（P2） |
| 12 | tools | 机器可读工具 outcome | 高 | 小 | 推荐（P1） |
| 13 | tools | 下发前 deny-only guard | 高 | 中 | 推荐（P2） |
| 14 | tools | around-execute 中间件 | 中 | 中 | 不借（hooks 已覆盖） |
| 15 | tools | 通用参数策略（非 shell 工具） | 中 | 中 | 备选 |
| 16 | plugins | 命名/有序系统提示节 | 高 | 中 | 备选（需改 goose） |
| 17 | plugins | 能力清单 + 依赖覆盖校验 | 高 | 中 | 推荐（P3） |
| 18 | plugins | 依赖激活 + LIFO 卸载 | 高 | 中 | 只借不变量，不借内核 |
| 19 | plugins | profile/bundle 组合 | 中 | 中 | 不借（范围大） |
| 20 | plugins | cdylib 声明-调用契约 | 低 | 小 | **不借** |
| 21 | llm | thinking 保留按 provider/model 声明 | 高 | 小 | 推荐（P3） |
| 22 | llm | 补齐重试退避参数 | 高 | 小 | **已落地** |
| 23 | llm | 纯 chunk→message assembler | 中 | 中 | 不借（goose 已正确） |
| 24 | llm | 中止回合的收尾策略 | 中 | 中 | 部分已落地 |
| 25 | llm | 工具调用历史的 wire 形状不变量 | 中 | 小 | 不借（goose 已处理） |

## 附录 B：证据索引

**dsh-rs（本快照）**

- 队列/取消/空闲：`src/core/agent.rs:25-29, 95-151, 159-176, 299-305, 351-366`；`src/core/loop_driver.rs:172-191, 196-217, 224-275, 292-299, 301-347, 349-360`；`tests/core.rs:220-262`。
- 会话与持久化：`src/types/session.rs:14-27, 45-108, 139-171`；`src/session/session.rs:1-30, 68-85, 119-141, 174-181`；`src/session/persistence.rs:1-75, 117-150`；`src/session/store.rs:112-128, 184-217`。
- 工具管线：`src/tools/registry.rs:1-20, 65-68, 132-242`；`src/types/tools.rs:14-27`；`src/tools/builtin.rs`（bash/文件工具）。
- 提示词/清单/插件：`src/core/prompt.rs:44-71, 117-130, 163-186`；`src/api/manifest.rs:20-33, 72-79, 94-108`；`src/bundle/mod.rs:17-22, 92-159, 162-238`；`src/bundle/dynamic.rs:249-360`；`crates/dsh-plugin-contract/src/lib.rs:1-62`。
- LLM：`src/llm/adapters/openai.rs:67-78, 118-202, 322-330`；`src/llm/assembler.rs`；`src/llm/runtime.rs`。

**Zoder 对照**

- 发送/取消/切换：`ui/src/state/store.ts:272`（重连）、`406`（onClosed）、`916`（openSession）、`991`（send）、`1049`（regenerate）、`1099`（cancel）。
- UI 工具卡片文本判断：`ui/src/components/ToolCallCard.tsx:23, 35`。
- 供应商参数：`apps/desktop/src-tauri/src/provider_models.rs:23-25, 38-42, 136-139, 261-268`。
- goose steer 与 activeRunId：`.build/goose-provider/crates/goose-acp-types/src/custom_requests.rs:219-242`；`.build/goose-provider/crates/goose/src/acp/server.rs:1919-1923, 1970-1977, 2391-2428`。
- goose 工具审查结果：`.build/goose-provider/crates/goose/src/tool_inspection.rs:13-32, 220-264`。
- goose DeepSeek/thinking：`.build/goose-provider/crates/oi-kit-provider-types/src/formats/openai.rs:136-146, 230-270, 557-590, 615-670`。

## 附录 C：研究局限与后续

- 未运行 dsh-rs 测试：离线 cargo 缓存缺少 cordis 依赖；70 项测试为 README 声明，未独立验证。
- 未考察 dsh-rs 历史、issue 与发布节奏；快照为 2026-08-25。
- 报告中的行号以本快照为准，上游变动后需重新核对。
- 建议下一步先做 P1 中纯 UI 的两项（outbox / when_idle），再决定是否引入客户端 journal；sidecar 补丁按“工具 outcome → 脱敏 → thinking 字段”的顺序推进。
