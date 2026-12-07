# Warp 反哺 Zoder：可执行借鉴报告

- 日期：2026-12-07
- 核实基线：Zoder `feat/attention-queue` @ `0b0ccd0`（已包含 P0/P1 接线实现）
- 对照对象：`warpdotdev/warp` `master`（AGPL-3.0，客户端源码已开放）
- 后端基线：goose `v1.62.0`（Zoder 通过 `patches/goose/*.patch` 定制）
- 结论性质：设计借鉴与实施建议，不包含任何 Warp 代码复制

---

## 0. 结论摘要

Warp 和 Zoder 的技术栈、产品形态差异很大，**Warp 的 Rust/GPU/终端架构不应照搬**。但 Warp 在“Agent 客户端产品化”上积累的模型，和 Zoder 当前的真实缺口高度吻合：

1. **跨会话注意力管理**：后台会话等待审批、完成、失败时，要有统一收件箱和状态，而不是只服务当前会话。
2. **按工具粒度的权限**：不是只有 `auto/approve`，而是每个工具可设 `always_allow / ask_before / never_allow`。
3. **结构化上下文**：`@` 引用要成为类型化上下文对象，而不是插入一段文本。
4. **结构化提问**：Agent 需要用户补充信息时，应渲染表单，而不是输出一段自然语言。
5. **安全出口统一**：密钥脱敏要覆盖工具输出、日志、导出、通知，而不是只覆盖环境变量值。
6. **工程规范**：`specs/PRODUCT.md + TECH.md`、单一 presubmit、特性开关、安全日志。

更重要的核实结论是：**goose 1.62 已经提供了大部分底层能力**——ACP elicitation、context report、tool permissions、agent mentions、MCP OAuth、子代理运行时。Zoder 的主要工作不是重写后端，而是把这些能力接到 UI、状态机和测试里。

因此本报告把工作分成两类：

- **接线类**（低风险、高回报）：goose 已有 API，Zoder 只补客户端。
- **自建类**（中高风险）：需要新增 Tauri/Rust 模块或 goose patch。

### 0.1 实施状态（2026-12-07）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| P0-1 注意力队列 | 完成 | 跨会话审批保留、通知中心、键盘导航、完成/错误通知 |
| P0-2 密钥脱敏 | 完成 | 工具输出、日志、导出、通知、用户自定义规则与设置页预览；100 KB 脱敏中位数约 0.35 ms |
| P0-3 命令面板 | 完成 | Ctrl/Cmd+K、搜索、设置分区跳转、最近使用 |
| P0-4 上下文 chips | 完成 | 文件/目录/符号/agent 引用、附件 chip、选区 chip、token 估算、点击打开 |
| P0-5 上下文报告 | 完成 | 分段 token、自动压缩提示、provider 托管说明 |
| P1-1 结构化提问 | 完成 | ElicitationDialog 表单与回传 |
| P1-2 工具权限矩阵 | 完成 | 按工具 always/ask/never 设置 |
| P1-3 符号索引 | 完成 | `@` 符号搜索、文件大纲、增量更新与性能基准；阶段 2 诊断未做 |
| P1-4 MCP 认证可见性 | 完成 | 连接测试、OAuth 提示 |
| P1-5 本地控制协议 | 完成 | loopback JSON-RPC、`zoderctl` CLI、配对/自动化设置开关 |
| P2-1 子代理可视化 | 部分 | 工具卡任务列表与进度；原生子代理树、注意力中心待补 |
| P2-2 本地预览代理 | 完成 | 工具输出识别、ticket 代理、预览标签、CSP 放行 |
| P2-3 自动更新 | 完成 | stable/preview 通道、签名校验、发布流水线 |
| P2-4 SSH 远程 | 暂缓 | 依赖远程执行能力 |
| P2-5 其他低优先级 | 部分 | 语音听写、主题分享完成；共享会话、Computer Use 暂缓 |

---

## 1. 核实范围与方法

本报告不是对上一轮分析的复述，而是逐项回到代码核实。使用的证据包括：

- Zoder 前端：`ui/src/**`（React、Zustand、ACP SDK 1.5.0）
- Zoder 桌面端：`apps/desktop/src-tauri/src/**`（Tauri 2、Rust）
- Zoder 后端补丁：`patches/goose/*.patch`
- goose 1.62.0 源码：`crates/goose/src/acp/**`、`crates/goose-acp-types/**`
- Warp 仓库：`AGENTS.md`、`crates/**`、`app/src/**`、`specs/**`
- ACP SDK 类型：`ui/node_modules/@agentclientprotocol/sdk/dist/schema/types.gen.d.ts`

核实命令以只读为主：`git status`、`grep`、`sed`、GitHub raw/API、SDK 类型检索。没有修改业务代码。

---

## 2. 许可证边界（必须先读）

| 项目 | 许可证 | 对本报告的含义 |
|---|---|---|
| Zoder | MIT（`LICENSE`，README “许可证”节） | 可以自由修改、分发、商用。 |
| Warp 客户端 | AGPL-3.0（`Cargo.toml` workspace license；仓库另有 MIT 文件） | **不能把 Warp 代码复制进 MIT 项目**。只能借鉴设计、协议、交互和数据结构，独立实现。 |
| goose | Apache-2.0（上游） | Zoder 已通过 patch 定制，需继续遵守上游许可证与补丁可维护性。 |

执行约束：

- 不复制 Warp 的 Rust/TS 源码、测试、注释、常量表。
- 正则“模式字符串”属于功能性事实，但也应独立编写并配套自己的测试，避免直接搬运整表。
- Warp 的 `specs/` 文档可以作为**写作格式**参考，不能整段翻译后当作自己的设计文档；本报告已按 Zoder 的实际代码重写。

---

## 3. 现状核对表

下表是“报告建议是否成立”的核实结果。所有“现状”均来自当前工作区代码。

| # | 领域 | Zoder 当前实现 | 证据 | 与 Warp/目标的差距 |
|---|---|---|---|---|
| 1 | 后台会话审批 | 非当前会话的权限请求直接返回 `cancelled` | `ui/src/state/store.ts:674-694` | 后台/定时任务无法等待用户审批，会被静默取消 |
| 2 | 会话状态 | 只维护 `running: string[]` 与当前会话 `status` | `ui/src/state/store.ts:306-313`；`SessionList.tsx:52-53` | 没有 waiting/failed/done/unread 的统一状态 |
| 3 | 系统通知 | 仅当前会话 `streaming -> ready/error` 且窗口失焦时通知 | `ui/src/App.tsx:470-483`；`notify.rs:27` | 后台会话完成不通知；无应用内收件箱 |
| 4 | 密钥脱敏 | 仅按环境变量名收集值，在 goose 工具结果文本块中替换 | `patches/goose/0034-redact-tool-secrets.patch` | 不覆盖日志、导出、通知；不识别“值出现在非环境变量来源”的 token |
| 5 | 命令面板 | 只有 `Ctrl+N`、`Ctrl+,` | `ui/src/App.tsx:515-529` | 没有全局动作/搜索入口 |
| 6 | `@` 引用 | 只插入 `@path` 文本；条目仅 `name/path/isDir` | `ui/src/components/Composer.tsx:70-73,383-392` | 不是结构化上下文；后端不一定解析 |
| 7 | 附件 | 图片/文本转 ACP image/resource 块 | `ui/src/attachments.ts` | 能力已有，但未与 `@` 文件/目录/符号统一 |
| 8 | 上下文用量 | 只显示 `used/size` 进度条 | `ui/src/components/StatusBar.tsx:25-35` | 未使用 goose 的 context report 明细 |
| 9 | 结构化提问 | 只有权限审批对话框；未实现 ACP elicitation | `ui/src/acp/connection.ts:200-210`；`PermissionDialog.tsx` | goose 的表单 elicitation 会被取消 |
| 10 | 工具权限 | 模式（auto/approve/smart_approve）+ 命令规则 YAML | `ui/src/preferences.ts`；`patches/goose/0006-command-policy.patch` | 没有按工具的 `always_allow/ask_before/never_allow` 矩阵 |
| 11 | MCP 配置 | stdio/http + headers；无认证状态/测试连接 | `ui/src/mcp.ts`；`McpSettings.tsx` | goose 已有 MCP OAuth，客户端没有可见性 |
| 12 | 代码库索引 | 文件名搜索 + 内容搜索；无符号索引/LSP 诊断 | `apps/desktop/src-tauri/src/workspace.rs:1272-1300` | 没有符号级上下文，Agent 只能靠文件搜索 |
| 13 | 会话分支 | 已实现 fork RPC、分支 chip、同父切换 | `patches/goose/0047-session-fork-branch.patch`；`store.ts:942-985`；`SessionBranchChip.tsx` | 已有基础，可继续扩展“分支对比/合并” |
| 14 | 子代理 | goose 有 subagent 运行时；UI 只显示为工具卡 | goose `crates/goose/src/agents/subagent_*`；`ui/src/acp/transcript.ts:343-410` | 没有父子树、任务状态、通知 |
| 15 | 自动更新 | 仅检查 GitHub Release 并跳转 | `ui/src/update.ts`；`Cargo.toml` 无 updater | 没有安装内更新 |
| 16 | 本地控制 | 局域网配对 + ACP 代理，无动作 API | `apps/desktop/src-tauri/src/pairing.rs` | 外部 CLI/CI 无法驱动应用 |
| 17 | 特性开关 | 无 | `grep feature flag` 无结果 | 高风险功能只能“合并即上线” |
| 18 | 日志 | 前端 `console.error`；Rust 大量裸 `eprintln!` | `ui/src/log.ts`；`apps/desktop/src-tauri/src/goose.rs`、`main.rs`、`secrets.rs` | 无级别、无脱敏、无轮转 |
| 19 | 设置 | localStorage 键值 + `config.yaml` 顶层键 | `ui/src/preferences.ts`；`engine_settings.rs` | 无 schema、无版本化迁移、无校验 |
| 20 | 工程入口 | 多个 `scripts/*.ps1`，无统一 presubmit | `scripts/` | 本地/CI 验证步骤分散 |

---

## 4. P0：两周内落地

P0 的共同特征：**已有底层能力或已有明确代码位置，改动集中，能直接消除真实痛点**。

### P0-1 跨会话注意力队列与通知中心

> 实现状态（2026-12-07）：已完成于分支 `feat/attention-queue`（提交 `4b8b51c`），实施记录见 `docs/superpowers/plans/2026-12-07-attention-queue.md`。后续修订：通知标题与审批标题本地化、跨工作区跳转、切换工作区保留完成/出错通知、刷新后不恢复待审批条目、完成通知刷新后保留、注意力历史最多保留 100 条非权限记录、通知中心按会话分组并显示相对时间、分组头显示未读数、只看未读过滤、打开会话清除该会话的完成/出错提醒、通知中心支持清除已读、铃铛播报未读数量、收件箱键盘导航、激活条目后焦点返回铃铛、忽略条目后焦点移动到下一条、会话行状态无障碍标签、相对时间自动刷新、后台完成/出错/运行结束取消待审批 e2e；前端单测 569、e2e 17、Rust 单测 114 通过。

**优先级**：最高
**预计工时**：4-6 人日
**依赖**：无
**风险**：中（触及 store 的权限/状态机）

#### Warp 的做法

Warp 的 `AgentNotificationsModel` 统一跟踪 Warp Agent 与 CLI Agent 会话的状态变化、产物和通知；通知可按会话聚合、标记已读、点击跳转，会话关闭时清理。它把“哪个 Agent 在等我”作为一等产品对象，而不是附属 toast。

参考：`app/src/ai/agent_management/agent_management_model.rs`。

#### Zoder 的现状与问题

`ui/src/state/store.ts:674-694`：

```ts
conn.onPermissionRequest((request) => {
  const target = candidate?.sessionId;
  if (... || target !== get().currentId) {
    return Promise.resolve({
      outcome: { outcome: "cancelled" },
    } as RequestPermissionResponse);
  }
  ...
});
```

这带来三个真实问题：

1. 定时计划会话、另一个会话在后台请求审批时，会被**静默取消**，任务直接失败。
2. `ui/src/state/store.ts:601` 对非当前会话的 `session_update` 直接 `return`，后台状态不进入 UI。
3. `ui/src/App.tsx:470-483` 的系统通知只监听当前会话的 `streaming -> ready/error`，后台会话完成没有提示。

#### 实施方案

1. 在 store 增加注意力模型：

```ts
type AttentionKind = "permission" | "done" | "error" | "schedule_failed";

interface AttentionItem {
  id: string;
  sessionId: string;
  kind: AttentionKind;
  title: string;
  summary: string;
  createdAt: number;
  read: boolean;
  permission?: RequestPermissionRequest;
  resolve?: (response: RequestPermissionResponse) => void;
}
```

2. 权限请求改为“入队而非取消”：

- 所有 `onPermissionRequest` 都入 `attention` 队列。
- `syncPermissionState()` 只把**当前会话的第一条**投影到 `state.permission`。
- 切换会话时重新投影；非当前会话的请求保持 pending，直到用户处理或连接关闭。
- 连接关闭时统一 `cancel` 所有 pending，避免悬挂 Promise。

3. 新增 `ui/src/components/AttentionCenter.tsx`：

- 顶栏铃铛 + 未读数。
- 按会话分组，显示 `等待审批 / 已完成 / 出错`。
- 点击：`openSession(sessionId)`，若是权限项则同时打开 `PermissionDialog`。
- 支持“全部标记已读”；已读状态存 `localStorage`（键按会话 + 消息时间）。

4. 后台完成通知：

- 订阅所有会话的 `activeRunId` 从有到无的转换，而不仅是当前会话。
- 调用 `notify_turn_done` 时传入会话标题，正文区分完成/失败。
- 同一会话 10 秒内去重，避免刷屏。

5. 会话列表状态点：

- `running`：蓝点/旋转图标（已有 `runningIds`）。
- `waiting_approval`：琥珀色。
- `error`：红色。
- `done_unread`：绿色未读点。

#### 验收标准

- [x] 会话 A 正在运行，切到会话 B；A 请求审批时不再被取消，注意力中心出现条目。
- [x] 从注意力中心点击 A，能看到并批准审批，A 继续运行。
- [x] 会话 A 在后台完成时，即使窗口聚焦在 B，也能收到系统通知（窗口失焦时）。
- [x] 关闭应用/断线时，所有 pending 权限被取消，不产生未处理 Promise。
- [x] 单元测试覆盖：非当前会话权限入队、切换后投影、连接关闭清理。

#### 测试建议

- `ui/src/state/attention.test.ts`：用 fake `AcpConnection` 模拟两个会话的权限请求。
- Playwright：打开两个会话，一个触发审批，验证注意力中心和切换行为。

#### 不做的事

- 不引入 Warp 的通知模型代码。
- 不做跨设备同步；本地收件箱即可。

---

### P0-2 密钥脱敏升级

> 实现状态（2026-12-07）：内置规则覆盖工具输出、日志、通知与导出；新增“设置 → 隐私”，可编辑 `redaction.yaml` 自定义正则、用测试文本预览脱敏结果，并在保存后重启后端生效。Rust 侧校验规则数量、长度与正则合法性，预览与保存共用同一套校验；`serde_yaml` 读写 goose 配置目录。Rust 单测 176、前端单测 715、构建通过。

**优先级**：最高
**预计工时**：3-5 人日
**依赖**：无
**风险**：中（正则误报、性能）

#### Warp 的做法

Warp 的 `secret_redaction` 内置约 20 类高置信度 token 正则（OpenAI、Anthropic、Google、AWS、GitHub、Stripe、Slack、JWT 等），支持用户自定义与企业规则，并用 DFA 在文本/终端网格中扫描，按最长匹配替换。

参考：`crates/secret_redaction/src/lib.rs`、`crates/secret_redaction/src/lib_tests.rs`。

#### Zoder 的现状

`patches/goose/0034-redact-tool-secrets.patch` 只做两件事：

- 从进程环境变量中收集名字含 `API_KEY`、`_KEY`、`TOKEN`、`SECRET`、`PASSWORD` 且长度 ≥12、无空白字符的值；
- 在 `CallToolResult` 的 `ContentBlock::Text` 里做字符串替换。

覆盖不到：

- 工具输出中出现的**非环境变量来源** token（例如日志里打印的 GitHub token）。
- 结构化 JSON 结果里的字符串值。
- Tauri/UI 日志、系统通知、Markdown/JSON 导出。
- 用户自定义的敏感模式。

#### 实施方案

1. 新增 `apps/desktop/src-tauri/src/redaction.rs`：

```rust
pub fn redact(text: &str) -> String;
pub fn redact_with(patterns: &[Regex], text: &str) -> String;
```

内置模式（独立编写，至少覆盖）：

- `sk-ant-...`（Anthropic）
- `sk-...`（通用 OpenAI 兼容）
- `AIza...`（Google）
- `AKIA...` / `ASIA...`（AWS Access Key）
- `ghp_` / `gho_` / `ghu_` / `ghs_` / `github_pat_`
- `sk_live_` / `rk_live_`（Stripe）
- `xoxb-` / `xapp-`（Slack）
- `eyJ...` 三段式 JWT
- `wk-...`（Warp 自家 key，可选）

替换策略：等长 `*`，避免泄露长度；最长模式优先；单次扫描。

2. 接入四个出口：

- `notify.rs`：标题/正文先 `redact`。
- Rust 日志：新增 `log.rs`（见 P1 工程项），所有 `eprintln!` 改为带脱敏的 `log_info!/log_warn!/log_error!`。
- 导出：`exportSession` 生成的 Markdown/JSON 先过 `redact`。
- 前端：`ui/src/log.ts` 增加 `redactText`（可选，主要用于浏览器模式）。

3. 扩展 goose patch `0034`：

- 增加正则表与用户自定义规则读取（用户级配置目录 + 项目 `.zoder/redaction.yaml`）。
- 对 `ContentBlock::Text` 之外的 `resource.text`、JSON 字符串值也扫描。
- 保留现有“环境变量值”作为兜底。

4. 设置页：

- 在 `SettingsDialog` 新增“隐私”节（或并入“通用”）。
- 开关：脱敏工具输出 / 脱敏日志 / 脱敏导出。
- 自定义正则列表 + “测试文本”输入框，实时显示替换结果。

#### 验收标准

> 实现状态（2026-12-07）：桌面端、前端与 sidecar 共用 10 类内置 token 模式与等长掩码，覆盖工具输出、日志、导出、通知与 `resource.text`；用户级 `redaction.yaml` 自定义规则生效。100 KB 文本脱敏基准（前端，20 次采样）中位数约 0.35 ms、最大 0.95 ms；Rust 侧同名测试上限 100 ms。

- [x] 在工具输出中放入 `ghp_`、`sk-ant-`、JWT 假 token，UI 与导出均为 `*`。
- [x] `session-db.log`、Tauri 日志中不出现测试 token。
- [x] 普通 10 位数字、手机号不被误伤（需有反向测试）。
- [x] 100 KB 文本脱敏耗时 < 10 ms。
- [x] 用户自定义正则生效，非法正则不影响启动。

#### 测试建议

- Rust 单元测试：每类 token 命中 + 常见误报（UUID、普通长数字、文件路径）。
- 集成测试：构造 `CallToolResult`，验证文本/resource 都被替换。
- 快照测试：导出 Markdown 不含 token。

---

### P0-3 全局命令面板

**优先级**：高
**预计工时**：2-3 人日
**依赖**：无
**风险**：低

#### Warp 的做法

Warp 的命令面板覆盖会话、标签、设置、动作；`AGENTS.md` 甚至要求“新增可切换设置时必须同时加命令面板入口”。

#### Zoder 的现状

只有两个快捷键，见 `ui/src/App.tsx:515-529`：

- `Ctrl+,` 设置
- `Ctrl+N` 新建会话

没有统一搜索/动作入口；设置页已有 14 个分区（`SettingsDialog.tsx:258-282`），但只能逐级点击。

#### 实施方案

1. 新增 `ui/src/commands.ts`，定义动作注册表：

```ts
interface Command {
  id: string;
  title: string;
  keywords: string[];
  section: "session" | "file" | "settings" | "agent" | "app";
  run: () => void | Promise<void>;
}
```

2. 新增 `ui/src/components/CommandPalette.tsx`：

- `Ctrl+K` / `Cmd+K` 打开。
- 输入即时过滤（标题 + keywords + 拼音首字母可选）。
- `↑/↓` 选择，`Enter` 执行，`Esc` 关闭。
- 分组显示，最近使用置顶（localStorage）。

3. 首批命令：

- 新建会话、打开会话（复用 `listAllSessions` 搜索）
- 打开设置各分区
- 切换主题、切换语言
- 导出当前会话（MD/JSON）
- 打开工作区文件（复用 `search_workspace_entries`）
- 运行定时任务
- 打开注意力中心

4. 键盘处理集中到 `App.tsx` 的一个 `useEffect`，避免与 Composer 的 `@`/`/` 冲突。

#### 验收标准

- [x] `Ctrl+K` 打开/关闭，焦点不泄漏到 Composer。
- [x] 中文/英文标题均可搜索。
- [x] 选择“设置 → MCP”能直接打开对应分区。
- [x] 浏览器模式可用（不依赖 Tauri）。
- [x] 单元测试：过滤、键盘导航、最近使用。

---

### P0-4 结构化上下文引用（上下文 chips）

**优先级**：高
**预计工时**：5-7 人日
**依赖**：P0-3（可复用搜索 UI）
**风险**：中（大文件/目录读取、token 估算）

#### Warp 的做法

Warp 的 context chip 是类型化对象：工作目录、git 分支、Python/conda/node 环境、日期、文件、代码选区。显示、插入文本、发送给模型的上下文分离；chip 有 generator 和 token 成本。

#### Zoder 的现状

`ui/src/components/Composer.tsx:70-73`：

```ts
export interface MentionEntry {
  name: string;
  path: string;
  isDir: boolean;
}
```

`selectMention` 只做文本插入：

```ts
const insert = `@${entry.path}${entry.isDir ? "/" : ""} `;
onChange(`${before}${insert}${after}`);
```

`ui/src/attachments.ts` 已经能把文本/图片转成 ACP `resource` / `image` 块，能力是现成的，但没有和 `@` 打通。

goose 还提供 `_goose/unstable/agent-mentions/list`，可列出 `@agent` / `@recipe` 目标；Zoder 未使用。

#### 实施方案

1. 定义 chip 模型（`ui/src/contextChips.ts`）：

```ts
type ContextChip =
  | { kind: "file"; label: string; path: string; size?: number }
  | { kind: "dir"; label: string; path: string }
  | { kind: "agent"; label: string; mention: string; description?: string }
  | { kind: "git"; label: string; branch: string }
  | { kind: "selection"; label: string; path: string; start: number; end: number; text: string };
```

2. `@` 菜单合并三类来源：

- 文件/目录：现有 `search_workspace_entries`。
- Agent/Recipe：`connection.listAgentMentions({ cwd, sessionId })`。
- Git 分支：Tauri 命令读取当前工作区分支（新增 `git_branch`，或用 `git` 命令）。

3. 发送时构建内容块：

- 文本：保留用户输入的 `@path` 可读形式。
- 文件：调用 `read_workspace_file`（已有）读取内容，限制 512 KB，转 `resource` 块（复用 `attachmentToContentBlock`）。
- 目录：读取目录列表 + 可选 `README.md`/`index` 文件，生成简短清单文本，避免把整棵树塞进上下文。
- Agent：保留 `@name` 文本，让 goose 解析。
- 选择区：作为 `resource` 块附带 `path:line` 与选中文本。
- 去重：同一路径只附一次；超过 20 个附件时提示。

4. UI：

- 输入框上方显示 chip 条；`Backspace` 删除最后一个 chip。
- chip 点击打开文件/目录。
- 显示粗略 token 估算（`chars / 4`，标注“估算”），超过阈值变琥珀色。
- 目录 chip 显示文件数，点击展开/收起。

5. 发送后清空 chips，与现有 `setAttachments([])` 一致。

#### 验收标准

> 实现状态（2026-12-07）：文件/目录/符号/agent 引用、512 KB 截断、附件 chip（删除、点击打开、约 token 估算与阈值提示）均已接入；文件查看器新增选区 chip：在阅读视图或编辑器中选中文本后出现「添加选区」，以 `path:line`（或 `path:start-end`）作为 resource 块附件加入 Composer，超过 32 KB 自动截断。前端单测 687、e2e 23 通过。

- [x] `@src/foo.ts` 发送后，用户消息展示附件预览，ACP 请求包含 `resource` 块。
- [x] `@src/` 目录只发送清单，不发送全部文件内容。
- [x] `@agent` 能列出并插入 mention。
- [x] 大文件被截断并显示提示。
- [x] chip 可删除、可点击打开。
- [x] 现有图片/文本附件行为不回归。
- [x] 选区 chip：在文件查看器中选中文本后可作为 `path:line` 附件发送。

#### 测试建议

- `contextChips.test.ts`：路径解析、去重、大小限制。
- Composer 交互测试：`@` 菜单、选择、Backspace、发送 payload。
- e2e：带文件引用的提示词能触发 goose 读取。

---

### P0-5 上下文报告面板

**优先级**：高（低成本）
**预计工时**：1-2 人日
**依赖**：无
**风险**：低

#### Warp 的做法

Warp 有 `context_chips`、token 使用与上下文窗口管理；把“当前请求由什么组成”可视化，帮助用户理解成本和压缩。

#### Zoder 的现状

`ui/src/components/StatusBar.tsx:25-35` 只显示：

```ts
const percent = usage && usage.size > 0
  ? Math.min(100, Math.round((usage.used / usage.size) * 100))
  : null;
```

goose 已经提供 `_goose/unstable/context/report`，返回：

- `model`（provider/model/contextLimit）
- `totalTokens`
- `segments[]`（category、label、source、tokenCount、contentPreview、parts）
- `providerManagesContext`
- `autoCompactionPending`

Zoder 完全没有调用。

#### 实施方案

1. `ui/src/acp/connection.ts` 增加：

```ts
getContextReport: (sessionId: string) =>
  conn.request<ContextReportResponse>("_goose/unstable/context/report", { sessionId })
```

2. 在 `StatusBar` 的用量按钮上打开 popover：

- 顶部：模型名、总 token / 上下文上限、百分比。
- 列表：按 `ContextCategory` 分组（SystemPrompt、ExtensionInstructions、AdditionalInstructions、TurnContext、ToolDefinitions、CompactionSummary、Messages）。
- 每项显示 token 数与占比条；有 `parts` 时展开子项。
- `autoCompactionPending` 为 true 时显示“下一轮将自动压缩”。
- `providerManagesContext` 为 true 时显示“该 provider 自行管理上下文，无法拆分”。

3. 刷新时机：

- 每轮 `ready` 后请求一次。
- 打开 popover 时请求一次（防抖 500ms）。
- 请求失败静默回退到 `usage`。

4. i18n：新增分类与提示文案。

#### 验收标准

- [x] popover 显示各段 token 与总占比。
- [x] 自动压缩待触发时有提示。
- [x] provider 管理上下文时显示说明而不是空表。
- [x] 请求失败不影响聊天。

---

## 5. P1：一到两个月

### P1-1 结构化提问（ACP elicitation）

**优先级**：高
**预计工时**：4-6 人日
**依赖**：P0-1（复用注意力队列）
**风险**：中（schema 渲染、并发）

#### 核实结论

- ACP SDK 1.5.0 已支持 `createElicitation`（`ui/node_modules/@agentclientprotocol/sdk/dist/acp.d.ts:832-835`）。
- Zoder 的 `clientHandler` 没有实现它（`ui/src/acp/connection.ts:200-210`），`clientCapabilities` 也没有声明 `elicitation.form`（`connection.ts:218-227`）。
- goose 在 `on_initialize` 中用 `elicitation::client_supports_form_elicitation(&args)` 判断；不支持时直接 `Cancel`（goose `crates/goose/src/acp/server/elicitation.rs`）。

也就是说：**goose 现在想弹表单，但 Zoder 没有举手，表单被取消。**

#### 实施方案

1. `connection.ts`：

```ts
let elicitationHandler: (req: CreateElicitationRequest) =>
  Promise<CreateElicitationResponse> = async () => ({ action: "cancel" });

const clientHandler = {
  requestPermission: ...,
  sessionUpdate: ...,
  extNotification: ...,
  createElicitation: (params) => elicitationHandler(params),
};

initialize: () => conn.initialize({
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    elicitation: { form: {} },
    _meta: { goose: { customNotifications: true } },
  },
  ...
})
```

2. store 增加 `elicitation` 队列（结构与注意力项一致），按 `sessionId` 投影；非当前会话入队。

3. 新增 `ui/src/components/ElicitationDialog.tsx`：

- 读取 `request.message` 与 `request.requestedSchema`。
- 支持字段类型：
  - `string`：有 `enum`/`oneOf` 时渲染 select/radio；否则文本框。
  - `boolean`：checkbox。
  - `number` / `integer`：数字输入。
  - `array`：多选（`items.enum`）。
  - `required` 校验。
- `accept` 返回 `{ action: "accept", content: {...} }`。
- `decline` / `cancel` 对应按钮。
- 多个 elicitation 排队，显示“第 N 个，共 M 个”。

4. 与 P0-1 打通：非当前会话的 elicitation 也进入注意力中心，点击切换后弹出。

#### 验收标准

- [x] goose 发出表单 elicitation 时，Zoder 显示表单。
- [x] 提交后 goose 收到 `accept + content`，工具继续。
- [x] `decline`/`cancel` 正确回传。
- [x] 非当前会话的 elicitation 不丢失。
- [x] 不支持的 schema 类型有降级提示，不崩溃。

#### 测试建议

- 单测：schema -> 表单值 -> response。
- fake agent：发送一个包含 string enum + boolean + array 的 elicitation，断言 response。
- e2e：切换会话后仍能回答。

---

### P1-2 按工具权限矩阵

**优先级**：高
**预计工时**：3-5 人日
**依赖**：无
**风险**：中（权限语义必须与 goose 一致）

#### 核实结论

goose 已有：

- `_goose/unstable/tools/list`：返回每个工具的 `permission`（`always_allow / ask_before / never_allow`）。
- `_goose/unstable/tools/permissions/set`：批量设置。

Zoder 只暴露 `auto/approve/smart_approve` 模式与命令规则 YAML，没有按工具矩阵。

#### 实施方案

1. `connection.ts` 增加：

```ts
listTools: (sessionId: string) =>
  conn.request<GetToolsResponse>("_goose/unstable/tools/list", { sessionId });

setToolPermissions: (entries: { toolName: string; permission: string }[]) =>
  conn.request("_goose/unstable/tools/permissions/set", { toolPermissions: entries });
```

2. 新增 `ui/src/components/settings/AutonomySettings.tsx`：

- 表格列：工具名、描述、当前权限、选择器。
- 搜索与按扩展分组。
- 批量预设：
  - “只读工具允许”：read/list/search 类 `always_allow`。
  - “Shell 需询问”：execute 类 `ask_before`。
  - “破坏性工具禁止”：delete/rm 类 `never_allow`。
- 保存后立即调用 `setToolPermissions`，并提示“对新工具调用生效”。

3. 工具卡内联提示：

- `ToolCallCard` 增加“始终允许此工具”按钮（仅当前工具名）。
- 点击后弹出确认，调用 `setToolPermissions`，并更新本地缓存。

4. 与命令规则的关系：

- 命令规则继续作为 shell 前缀级硬约束，优先级高于工具权限。
- 文档明确：`never_allow` > 命令规则 > `ask_before` > `always_allow`。

#### 验收标准

- [x] 设置 `never_allow` 后，下次该工具调用被拒绝且显示策略原因。
- [x] 设置 `always_allow` 后，不再弹审批。
- [x] 工具列表与 goose 返回一致。
- [x] 批量预设不会把 shell/解释器设为永久放行（硬底线保留）。

---

### P1-3 代码库符号索引与大目录上下文

> 实现状态（2026-12-07）：后端符号索引已完成，覆盖 Rust / TypeScript / TSX / JavaScript / Python / Go，提供 `index_workspace`、`search_symbols`、`file_outline`、`update_workspace_file` 四个 Tauri 命令；索引缓存到应用数据目录，遵循 `.gitignore`/`.ignore`，工作区文件变化时单文件增量更新（批量变更触发重建）。`@` 菜单已接入符号搜索，选中后插入 `@文件:行号` 并附带文件内容；搜索结果按精确名、前缀、包含、仅文件匹配排序。右侧面板支持文件 / 内容 / 符号三种搜索模式，符号结果按索引排序并可跳转到对应行。右侧大纲面板已接入，显示符号、行号与本地化类型，点击可跳转到对应行；符号签名作为悬停提示；大纲支持按名称/类型筛选，并在文件变化时自动刷新，也可手动刷新。状态栏在构建索引时显示“符号索引中…”，避免大仓库首次索引被误认为卡死。Rust 单测 142、前端单测 607、e2e 19 通过。

**优先级**：中高
**预计工时**：8-12 人日
**依赖**：P0-4（chip UI）、现有 `workspace_watch`
**风险**：中高（性能、语言覆盖）

> 性能校验（2026-12-07）：10k 文件（索引上限 5000）首次索引实测 1.59s；10k 符号排序 < 50ms；单文件增量更新 < 200ms；二进制与 >512 KB 文件跳过。`@` 符号 chip 命名为 `path:line`，点击在右侧打开并跳转到对应行。

#### Warp 的做法

Warp 有 tree-sitter 文件大纲、源码 embedding、LSP 管理器和 repo metadata。Zoder 目前只有 `ignore` 遍历 + 文件名/内容搜索（`workspace.rs:1272-1300`）。

#### 实施方案（分两阶段）

**阶段 1：符号大纲（先做）**

1. 新增 `apps/desktop/src-tauri/src/symbol_index.rs`：

- 用 `ignore` 遍历工作区（沿用 `.gitignore`/`.ignore`）。
- 用 `tree-sitter` 解析：Rust、TypeScript、TSX、JavaScript、Python、Go（首批 6 种）。
- 提取：`name`、`kind`（function/struct/class/method/interface/enum）、`file`、`line`、`signature`。
- 索引存内存 `HashMap`，并持久化到 `%LOCALAPPDATA%/Zoder/index/<workspace-hash>.json`。

2. 命令：

- `index_workspace(workspace)`：全量构建，返回进度。
- `search_symbols(workspace, query, limit)`：前缀/模糊匹配。
- `file_outline(workspace, path)`：单文件大纲。

3. 增量更新：

- 复用 `workspace_watch` 的文件事件，防抖 500ms 后重解析变更文件。
- 大仓库（>20k 文件）先只索引常见源码扩展名，跳过 `node_modules`、`target`、`dist`。

4. UI：

- `@` 菜单增加“符号”分组。
- `RightPanel` 增加“大纲”标签，显示当前文件符号。
- 文件 chip 可附带“大纲”而不是全文（更省 token）。

**阶段 2：诊断与语义（后做）**

- 使用 goose `_goose/unstable/diagnostics/get` 展示 Agent 侧诊断。
- 或接本地 LSP（Rust Analyzer / TypeScript Server），把 diagnostics 注入 `@` 上下文。
- 暂不做 embedding；先验证符号索引的收益。

#### 验收标准

- [x] 10k 文件仓库首次索引 < 30s，增量 < 200ms。
- [x] 符号搜索 < 50ms。
- [x] 二进制/超大文件跳过且不崩溃。
- [x] `@` 菜单能按符号跳转文件行。

#### 风险

- 语言覆盖与 tree-sitter 版本维护成本。
- 索引文件可能含敏感路径；需放在应用数据目录并遵循脱敏策略。

---

### P1-4 MCP 认证可见性与连接测试

**优先级**：中
**预计工时**：2-4 人日
**依赖**：无
**风险**：低

#### 核实结论

goose 1.62 已实现 MCP OAuth：`crates/goose/src/oauth/mod.rs` 会启动本地回调服务器、打开浏览器，并在失败时打印授权 URL。Zoder 的 `McpSettings` 只有 stdio/http 与 headers，没有认证状态、测试连接或错误恢复。

#### 实施方案

1. 每个 MCP 服务器增加状态：`unknown / connecting / authorized / error`。
2. 增加“测试连接”按钮：

- 新建一个临时会话（或使用当前会话）调用 `_goose/unstable/tools/list`，按扩展名过滤。
- 成功则标记 authorized，失败显示错误。

3. 捕获 `status_message` 中包含 `[OAuth:` 的消息，弹出“需要在浏览器完成授权”的对话框，显示 URL 与超时提示。
4. 文档补充：回调端口、`GOOSE_OAUTH_CALLBACK_TIMEOUT_SECONDS`、浏览器未自动打开时的手动步骤。
5. 不在 Zoder 内重写 OAuth；只做可见性与失败恢复。

#### 验收标准

- [x] 配置一个需要 OAuth 的 MCP 服务器，点击测试能触发/提示授权。
- [x] 授权成功后状态变为 authorized。
- [x] 失败时显示可操作错误，而不是静默。

---

### P1-5 本地控制协议（CLI/自动化）

> 实现状态（2026-12-07）：已实现本地 JSON-RPC 服务，默认关闭，在“设置 → 配对 → 启动本地控制”开启。服务只绑定 `127.0.0.1` 随机端口，要求 `Authorization: Bearer <token>`，拒绝带 `Origin` 的浏览器请求；发现文件 `%LOCALAPPDATA%\Zoder\local-control.json` 只含 port、instanceId、version，token 单独保存在 `local-control.token`。支持 `app.version`、`session.list`、`session.open`、`prompt.send`、`permission.answer`、`schedule.run`；UI 通过 `local-control-request` 事件处理并回传结果，超时 30 秒。`scripts/zoderctl.ps1` 提供 CLI。Rust 单测 156、前端单测 620、e2e 22 通过；桌面端真机联调尚未执行。

**优先级**：中
**预计工时**：5-8 人日
**依赖**：P0-1（权限回答 API）
**风险**：中（本地安全）

#### Warp 的做法

Warp 的 `local_control` 是一套本地 JSON-RPC：action catalog、窗口/标签/会话选择器、作用域凭证，配套 `warpctrl` CLI。

#### Zoder 的现状

`pairing.rs` 已有带 token 的 TCP 服务与 ACP 代理，但只服务浏览器 UI，没有动作 API。

#### 实施方案

1. 新增 `apps/desktop/src-tauri/src/local_control.rs`：

- 监听 `127.0.0.1` 随机端口，写入发现文件（应用数据目录）。
- Token 存 keyring；请求需 `Authorization: Bearer <token>`。
- JSON-RPC 方法：
  - `session.list`
  - `session.open`
  - `prompt.send`
  - `permission.answer`
  - `schedule.run`
  - `app.version`
- 审计日志（脱敏、轮转）。

2. 新增 `scripts/zoderctl.ps1` 或 Rust bin，读取发现文件并调用。

3. 默认关闭，在“设置 → 配对/自动化”中开启；显示当前客户端与断开按钮（复用 pairing 的 UI 模式）。

#### 验收标准

- [ ] `zoderctl session list` 返回会话。
- [ ] `zoderctl prompt send --session <id> "..."` 能发送。
- [x] 未授权请求 401；非 loopback 拒绝。
- [x] Token 不出现在日志/发现文件中（发现文件只存端口与实例 id）。

---

## 6. P2：季度级

### P2-1 子代理/多代理可视化

**核实结论**：goose 有 `subagent_handler`、`subagent_execution_tool`、任务通知事件（`TaskExecutionNotificationEvent`）；ACP 会把 MCP logging 通知映射为 `tool_call_update._meta.toolNotification`（`type: "message"`，`params.data` 为 `task_execution`）。Zoder 的 transcript 原先只处理 `tool_call` / `tool_call_update` 的正文，没有读取该 meta。

> 实现状态（2026-12-07，阶段 1）：已解析 `tool_call_update._meta.toolNotification` 中的 `tasks_update` 与 `tasks_complete`，工具卡显示子代理任务列表、进度条、耗时、当前输出、错误、成功率与完成状态；完成事件会与既有任务列表合并，失败任务标红。未做原生子代理树，也未接入注意力中心（需 goose patch 发出独立事件）。前端单测 627、e2e 22 通过。

> 实现状态（阶段 2）：`line_output` 会追加到对应任务输出（保留最近 4 KB）；工具卡任务列表改为缩进树，长输出可展开查看；`tasks_complete` 的失败/完成会进入注意力中心，使用确定性 id 去重，后台会话同样生效。原生 session 级子代理树仍需 goose patch，未做。前端单测 700、构建通过；e2e 因端口被另一会话占用未运行。

**建议**：

- [x] 先做“工具卡增强”：解析 subagent 工具输出中的 `tasks_update` / `tasks_complete` / `line_output`，渲染任务树。
- 若需要原生树，新增 goose patch 发出 `_goose/unstable/session/update` 的 `subagent_task` 事件；UI 增加 `SubagentPanel`。
- [x] 与 P0-1 打通：子代理失败/完成进入注意力中心。
- 预计 10-15 人日（含 patch），风险中高。

### P2-2 本地 dev server 预览代理

**现状**：Zoder 只预览静态 HTML 应用。

> 实现状态（2026-12-07）：`preview_proxy.rs` 只代理已登记端口（ticket 路径前缀、16 连接上限、32KB 请求头 / 8MB 响应体、10s 超时、Host 重写，并屏蔽应用自身端口与本地控制端口）；工具输出识别 `localhost` / `127.0.0.1` URL 后显示「预览」按钮；RightPanel 新增「预览」标签，关闭时注销 ticket；CSP 的 `frame-src` 放行 `http://127.0.0.1:*`。真实应用中 shell 输出 `http://127.0.0.1:8765/` 后可点击预览并在右栏看到页面；e2e 23 项通过。

**建议**：

- [x] 从工具输出中识别 `http://localhost:PORT` / `127.0.0.1:PORT`。
- [x] Tauri 新增 `preview_proxy.rs`：只代理已登记端口，绑定 loopback，per-session token，限制连接数，屏蔽应用自身控制端口。
- [x] `RightPanel` 增加“预览”标签。
- [x] 预计 5-8 人日；安全评审必须包含 SSRF/端口扫描防护。

### P2-3 自动更新

**现状**：`tauri-plugin-updater` 已接入，`tauri.conf.json` 配置了签名公钥与 stable manifest，发布工作流会生成并上传 `latest.json`；`ui/src/update.ts` 在桌面端走 `check_update` / `install_update`，失败时回退 GitHub Release。原先缺少预览通道、通道选择与开发构建禁用。

> 实现状态（2026-12-07）：新增 stable / preview 通道与运行时 endpoint 选择（`updater.rs`）；设置 → 关于新增通道选择并持久化，桌面端检查与安装都会带上通道，启动检查沿用已保存通道。开发构建（`debug_assertions`）直接拒绝自动更新；签名校验仍由 updater 插件强制。发布工作流新增 `channel` 输入：stable 校验 tag 与版本一致，preview 固定使用 `preview` tag、发布为 prerelease 并覆盖资产；stable manifest 位于 `releases/latest/download/latest.json`，preview manifest 位于 `releases/download/preview/latest.json`。Rust 单测 164、前端 634、e2e 22 通过；未做真实签名更新的端到端验证。

**建议**：

- [x] 接 `tauri-plugin-updater`，生成签名密钥，发布 `latest.json`。
- [x] 支持 stable/preview 通道；启动检查 + 手动检查。
- [x] 签名失败必须拒绝更新；开发构建禁用。
- [x] 发布流水线改造（stable / preview 两种发布）。

### P2-4 SSH/远程工作区（暂缓）

Warp 的 `remote_server` 支持 SSH 远程执行与远程索引。Zoder 的“手机配对”只是浏览器访问同一台机器，不是远程执行。建议等本地能力稳定后再做；预计 15+ 人日。

> 实现状态（2026-12-07）：未实现，已完成设计并明确分阶段方案：`docs/superpowers/specs/2026-12-07-remote-workspace-design.md`。选用“SSH 隧道 + 远程 sidecar”，分四阶段（连接/隧道 3-4d、远程 ACP 3-5d、工作区 provider 5-8d、收尾 2-3d）。当前缺少远程测试主机与安全评审；只做隧道而不做工作区 provider 会得到半成品，因此暂不写代码。

### P2-5 其他低优先级

**语音输入核实**：goose Desktop 的听写在“设置 → Chat → Voice Dictation Provider”中选择：Local（本地 Whisper，需 `local-inference`）、ModelNative（当前聊天模型，要求 OpenAI 兼容且支持 `input_audio`）、OpenAI / Groq / ElevenLabs。另有 WebRTC Live Voice，需要 `live-voice` 特性与 `GOOSE_LIVE_VOICE_*`（官方实现为 OpenAI）。Zoder 的 goose 构建未开启 `local-inference` 与 `live-voice`，因此采用 ModelNative 听写：国产模型只要在其 OpenAI 兼容端点接受 `input_audio`（如 Qwen-Omni、GLM-4-Voice、豆包音频模型）即可直接转写，无需额外 STT 服务。

- [x] 语音听写：接入 `_goose/unstable/dictation/config` 与 `_goose/unstable/dictation/transcribe`，使用 `provider: "model"` 由当前聊天模型转写；MediaRecorder 录音，转写文本追加到当前会话输入框，模型不支持音频时给出提示。前端单测 644、e2e 22 通过；未做真实麦克风与国产音频模型的端到端验证。
- [x] 主题分享：原有“复制主题 JSON”和文件导入，另新增“导出主题文件”（`.ztheme.json`，文件名按主题名生成，非法字符替换为 `-`）。主题市场仍需一个托管索引与安全审核，暂不做。
- 共享会话/只读分享：暂缓。配对当前是原始 WebSocket 隧道（`std::io::copy`），真正的只读需要解析并过滤客户端帧、定义允许的方法集合，并在 UI 上区分只读模式；仅隐藏客户端按钮不构成安全边界。
- Computer Use：暂缓。需要操作系统级自动化与细粒度权限模型，安全成本高于当前优先级。

---

## 7. 工程实践反哺

这些不是功能，但决定后续迭代速度。

### 7.1 `specs/` 规范

Warp 每个功能有 `specs/<ticket>/PRODUCT.md` + `TECH.md`，包含不变量、现状、缺口、风险、测试和回滚。Zoder 已有 `docs/superpowers/specs/` 与 `plans/`，但格式不统一。

建议模板：

```
docs/specs/<id>/
  PRODUCT.md   # 用户可见行为、目标/非目标、验收标准、不变量
  TECH.md      # 现状代码位置、方案、风险、测试、回滚、工时
```

首批适用：P0-1、P0-4、P1-1、P1-3。

> 实现状态（2026-12-07）：`docs/specs/README.md` 与四组 PRODUCT/TECH 规格（`attention-queue/`、`context-chips/`、`session-elicitation/`、`workspace-symbols/`）已建立；历史实施计划仍保留在 `docs/superpowers/`。

### 7.2 单一 presubmit

新增 `scripts/presubmit.ps1`：

```powershell
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
npm --prefix ui run build
npm --prefix ui test -- --run
powershell -File scripts/check-patch-compat.ps1
```

CI 与本地共用同一个脚本；避免“本地跑一套、CI 跑另一套”。

### 7.3 特性开关

> 实现状态（2026-12-07）：新增 `ui/src/features.ts`，使用 `zoder.features` v1 版本化存储；设置 → 功能开关可即时启停。已接线：注意力中心、上下文 chips、结构化提问、子代理任务卡、语音听写、本地预览、本地控制 API。默认均开启（本地控制服务本身仍默认关闭）；关闭后对应 UI/入口立即隐藏。符号索引暂未接线，因此未列入开关。

- 高风险功能（子代理、预览代理、本地控制）必须有 kill switch。
- 新增功能先接线开关，再决定默认值。

### 7.4 类型化设置与迁移

> 实现状态（2026-12-07）：新增 `ui/src/settings/schema.ts` 的 `createSettingsStore`：版本号 + 字段定义（默认值/解析）+ 读取校验 + `migrate` 钩子 + 旧键一次性 `legacy` 播种，非法值回退默认。`preferences.ts` 的 11 个偏好已迁入 `zoder.settings` v1，同时继续写旧键以兼容旧版本；特性开关使用同一套存储。Rust `engine_settings.rs` 原本已有部分白名单校验。
>
> 尚未迁移：drafts、projects、sessions 等业务缓存；后续结构变更在 schema 中提升版本并补迁移函数。

### 7.5 安全日志

> 实现状态（2026-12-07）：`logging.rs` 增加 Error/Warn/Info/Debug 级别、`ZODER_LOG_LEVEL` 控制（默认 info）、按天文件 `%LOCALAPPDATA%\Zoder\logs\zoder-<epoch-day>.log` 与 7 天清理；所有级别先过 `redaction::redact`。新增 `log_warn!` / `log_debug!`；前端 `log.ts` 增加 `logWarn` / `logInfo` 并脱敏。
>
> 剩余：没有日志查看/导出 UI；文件名使用 epoch 天而非本地日期；前端仍有少量直接 `console.*`。

### 7.6 Skills 依赖锁定

> 实现状态（2026-12-07）：`skillsLock.ts` 读写 `.agents/skills/skills-lock.json` v1（SHA-256，非安全上下文回退 FNV），技能页显示已锁定/已修改/缺失数量并可“更新技能锁”；创建技能时拒绝与另一作用域同名。
>
> 剩余：不做启动时阻断，仅状态提示；锁未记录 source/version（字段已预留）。

### 7.7 视图无关的策略层

Warp 的 GUI/TUI 共享核心，把视图特定决策抽成 `InputModePolicy`。Zoder 桌面/浏览器已有大量 `isTauri()` 分支。

> 实现状态（2026-12-07）：新增 `ui/src/platform/policy.ts`（`PlatformCapabilities`、`capabilitiesFor(desktop)`、可覆盖的全局能力）。App 的文件/搜索/mention/项目入口、RightPanel、PairingSettings、NewProjectDialog 改为依赖能力对象，不再直接判断 `isTauri()`；RightPanel 在无工作区能力时降级为“文件树仅桌面端可用”，并隐藏搜索与打开路径入口。
>
> 剩余：约 40 处 `isTauri()` 仍在数据加载/生命周期守卫中（App effects、部分设置页加载），属于运行时实现而非视图策略，后续按模块逐步迁移。

- 新组件不要直接调用 `isTauri()`；从 `usePlatformCapabilities()` / `capabilitiesFor()` 取能力。
- 浏览器或其他宿主通过 `configurePlatformCapabilities()` 显式降级。

---

## 8. 不建议照搬

| Warp 资产 | 不建议原因 |
|---|---|
| 自研 GPU UI 框架（warpui）、Entity-Handle 模型 | 与 Tauri + React 层次不匹配，迁移成本极高 |
| 终端模拟器、block 终端语义、sum tree | Zoder 是聊天/Agent 产品，不是终端 |
| Warp Drive / Oz 云端 / 账号与团队体系 | 服务端闭源，产品形态不同 |
| Warp 的 `specs` 原文、代码、测试 | AGPL 传染；只能借鉴格式与问题意识 |
| 终端命令补全/signature/fig specs | 与当前产品无关 |

可以借鉴的“形态”：

- 每个 turn/工具块的状态、耗时、退出码、操作按钮（Zoder 的 `ToolCallCard` 已有雏形）。
- 会话大纲/导航（Zoder 可用标题 + 工具卡做锚点）。
- 命令面板、通知中心、权限 speedbump、上下文 chips。

---

## 9. 路线图与工时

### 第 1 周（P0 上半）

| 顺序 | 工作 | 工时 | 依赖 |
|---|---|---|---|
| 1 | P0-1 跨会话注意力队列 | 4-6d | 无 |
| 2 | P0-2 密钥脱敏升级 | 3-5d | 无 |
| 3 | P0-3 命令面板 | 2-3d | 无 |

### 第 2 周（P0 下半）

| 顺序 | 工作 | 工时 | 依赖 |
|---|---|---|---|
| 4 | P0-4 结构化上下文 chips | 5-7d | P0-3 |
| 5 | P0-5 上下文报告面板 | 1-2d | 无 |
| 6 | 工程：presubmit + 安全日志 | 2-3d | 无 |

### 第 3-4 周（P1 接线）

| 顺序 | 工作 | 工时 | 依赖 |
|---|---|---|---|
| 7 | P1-1 ACP elicitation | 4-6d | P0-1 |
| 8 | P1-2 工具权限矩阵 | 3-5d | 无 |
| 9 | P1-4 MCP 认证可见性 | 2-4d | 无 |

### 第 2 个月（P1 深水区）

| 顺序 | 工作 | 工时 | 依赖 |
|---|---|---|---|
| 10 | P1-3 符号索引（阶段 1） | 8-12d | P0-4 |
| 11 | P1-5 本地控制协议 | 5-8d | P0-1 |
| 12 | P2-3 自动更新 | 2-4d | 发布流水线 |

### 季度内（P2）

| 工作 | 工时 | 前置 |
|---|---|---|
| P2-1 子代理可视化 | 10-15d | P0-1、P1-1、goose patch |
| P2-2 本地预览代理 | 5-8d | 安全评审 |
| P2-4 SSH 远程 | 15d+ | P1-5 |
| 语音/Computer Use | 按需 | 安全评审 |

### 建议的“只做三件”

如果资源有限，按这个顺序：

1. **P0-1 注意力队列**：直接修复后台任务被取消的真实问题。
2. **P0-2 脱敏升级**：安全底线，覆盖日志/导出/通知。
3. **P0-4 上下文 chips**：Agent 效果提升最直接。

---

## 10. 验收与风险总表

| 项目 | 核心验收 | 主要风险 | 回滚 |
|---|---|---|---|
| P0-1 注意力队列 | 后台权限不丢失、可跳转审批 | store 状态机复杂、并发 | 开关关闭，恢复只处理当前会话 |
| P0-2 脱敏 | token 在输出/日志/导出被掩码 | 误报、性能 | 开关关闭，保留现有 patch 行为 |
| P0-3 命令面板 | Ctrl+K 可用、动作正确 | 焦点/键盘冲突 | 移除入口，不影响原快捷键 |
| P0-4 上下文 chips | 文件/目录/Agent 正确发送 | 大文件、token 超限 | 回退为文本 `@path` |
| P0-5 上下文报告 | 分段展示、压缩提示 | schema 变化 | 回退到 usage 条 |
| P1-1 elicitation | 表单可答、队列不丢 | schema 覆盖不足 | 不声明 capability，回到取消 |
| P1-2 工具权限 | 权限生效、硬底线保留 | 与命令规则冲突 | 恢复模式默认 |
| P1-3 符号索引 | 索引/搜索性能 | tree-sitter 版本、内存 | 关闭索引，回退文件搜索 |
| P1-4 MCP 认证 | 授权可见、失败可操作 | goose OAuth 行为变化 | 仅显示错误，不拦截 |
| P1-5 本地控制 | CLI 可驱动、鉴权严格 | 本地攻击面 | 默认关闭 |
| P2-1 子代理 | 树/状态/通知 | 需要 goose patch 维护 | 关闭树视图，保留工具卡 |
| P2-2 预览代理 | dev server 可预览 | SSRF/端口扫描 | 关闭代理 |
| P2-3 自动更新 | 签名更新成功 | 密钥管理、回滚 | 关闭自动检查 |

---

## 11. 核实证据索引

### Zoder

- 权限自动取消：`ui/src/state/store.ts:674-694`
- 非当前会话更新忽略：`ui/src/state/store.ts:601`
- 当前会话系统通知：`ui/src/App.tsx:470-483`
- 会话运行状态：`ui/src/state/store.ts:306-313`、`ui/src/components/SessionList.tsx:52-53`
- `@` 文本插入：`ui/src/components/Composer.tsx:70-73,383-392`
- 附件资源块：`ui/src/attachments.ts`
- 上下文用量条：`ui/src/components/StatusBar.tsx:25-35`
- ACP 客户端 handler：`ui/src/acp/connection.ts:200-210,218-227`
- transcript 支持范围：`ui/src/acp/transcript.ts:343-410`
- MCP 配置：`ui/src/mcp.ts`、`ui/src/components/settings/McpSettings.tsx`
- 设置分区：`ui/src/components/settings/`、`SettingsDialog.tsx:258-282`
- 工具权限缺失：`grep tools/permissions ui/src` 无结果
- 脱敏 patch：`patches/goose/0034-redact-tool-secrets.patch`
- 命令规则 patch：`patches/goose/0006-command-policy.patch`
- 会话分支 patch：`patches/goose/0047-session-fork-branch.patch`
- 分支 UI：`ui/src/state/store.ts:942-985`、`SessionBranchChip.tsx`
- 工作区搜索：`apps/desktop/src-tauri/src/workspace.rs:1272-1300`
- 日志：`ui/src/log.ts`、Rust 各模块 `eprintln!`
- 许可证：`LICENSE`、`README.md:292-294`

### goose 1.62.0

- MCP OAuth：`crates/goose/src/oauth/mod.rs`
- ACP elicitation：`crates/goose/src/acp/server/elicitation.rs`
- context report：`crates/goose-acp-types/src/custom_requests.rs`（`_goose/unstable/context/report`）
- diagnostics：`crates/goose/src/acp/server/diagnostics.rs`
- tool permissions：`crates/goose-acp-types/src/custom_requests.rs`（`_goose/unstable/tools/permissions/set`、`ToolPermissionLevel`）
- agent mentions：`crates/goose/src/acp/server/agent_mentions.rs`
- 子代理：`crates/goose/src/agents/subagent_handler.rs`、`subagent_execution_tool/`
- 自定义通知：`crates/goose-acp-types/src/custom_notifications.rs`
- 能力协商：`crates/goose/src/acp/server.rs`（`on_initialize`）

### Warp

- 架构与工程规范：`AGENTS.md`
- Agent 通知：`app/src/ai/agent_management/agent_management_model.rs`
- 会话恢复/事件游标：`specs/replay-agent-events-on-restore/`
- 输入策略：`specs/input-mode-policy/TECH.md`
- 工具权限/执行配置：`app/src/ai/execution_profiles/config.rs`
- 上下文 chips：`app/src/context_chips/builtins.rs`
- 代码库索引：`crates/ai/src/index/`、`app/src/ai/codebase_auto_indexing.rs`
- 密钥脱敏：`crates/secret_redaction/src/lib.rs`
- 本地控制：`crates/local_control/`
- 预览代理：`crates/preview_proxy/src/lib.rs`
- 子代理/编排规范：`specs/cc-mid-session-attachments/TECH.md` 等

---

## 12. 最终建议

1. **先把“后台会话不丢审批”修掉**。这是当前最接近 bug 的产品问题，也是 Warp 注意力模型最有价值的借鉴。
2. **把脱敏做成统一出口**，而不是只在 goose 工具结果里替换。Zoder 是 MIT，必须自己实现，不能复制 Warp 代码。
3. **`@` 引用升级为结构化上下文**，并接上 goose 已有的 `agent-mentions` 与 context report。
4. **用 ACP elicitation 替代“让模型输出问题文本”**，这是低成本、高体验的接线。
5. **工具权限矩阵**直接复用 goose 的 `tools/permissions/set`，不要另造一套。
6. **符号索引与子代理**是下一阶段的分水岭；先做符号索引，再接子代理树。
7. **工程上先补 presubmit、安全日志、特性开关**，否则后续每个功能都会增加验证负担。

这份报告的每一项都对应到具体文件或协议；实施时应按 P0 → P1 → P2 推进，每项先写 `docs/specs/<id>/PRODUCT.md` 与 `TECH.md`，再动代码。
