# 外部 ACP 后端 — Tech

- 关联 `PRODUCT.md`：`docs/specs/external-backend/PRODUCT.md`
- 关联决策：`docs/adr/0007-acp-backend-transport-modes.md`
- 关联规格：`docs/specs/remote-workspace/`（SSH 变体）

## 现状代码

- `apps/desktop/src-tauri/src/main.rs:80`：`initialize_backend` 在窗口创建前无条件启动内置 sidecar；失败时 `main.rs:239` 直接弹错并退出。
- `apps/desktop/src-tauri/src/goose.rs:347`：`spawn_goose` 启动 `goose serve`；`configure_goose_command:433` 固定 host/port/scheduler，并注入 secret broker、provider 与 workspace trust 环境。
- `apps/desktop/src-tauri/src/bootstrap.rs:15`：`bootstrap` 只返回本机代理 URL、票据和 `cwd`；`restart_backend:50` 只重启内置 sidecar。
- `apps/desktop/src-tauri/src/acp_proxy.rs:33`：`AcpProxy` 的上游固定是“本机 sidecar 端口 + secret”，只接受 `/acp` 和一次性票据。
- `ui/src/acp/connection.ts:282`：`connectAcp` 只支持 WebSocket；票据模式与 `?token=` 模式二选一；大量方法直接调用 `_goose/unstable/*`，没有能力探测。
- `ui/src/bootstrap.ts:78`、`ui/src/state/store.ts:973`：连接初始化顺序固定为 bootstrap → `connectionFactory` → 会话列表。
- `ui/src/runtimeConfig.ts`：从后端 HTTP `/config.json` 读取只读/品牌/特性；外部后端可能不提供，必须保持可选。
- `ui/src/components/SettingsDialog.tsx:120`：设置 section 列表；目前没有“后端”入口。
- `ui/src/components/settings/AgentSettings.tsx`：Agent 设置页不再保留“外部后端（ACP）暂不支持”占位开关；后端管理统一放在特性开关开启后的“后端”设置页（FR-013、NFR-007）。
- `ui/e2e/fake-agent.mjs`：已有 fake agent，可扩展为最小 ACP stdio 服务用于桥接测试。
- 上游事实（本地 `.build/goose`，不提交）：`goose acp` 为 stdio agent（`crates/goose-cli/src/cli.rs:850`），`goose serve` 为 HTTP/WebSocket 服务（`:874`，认证 `GOOSE_SERVER__SECRET_KEY`），`initialize` 返回 `agentInfo` 与能力（`crates/goose/src/acp/server.rs:1825`），自定义方法经 `_goose/unstable/*` 分发。完整基线与能力矩阵见 [`docs/compatibility/acp-backends.md`](../../compatibility/acp-backends.md)。

## 方案要点

### 1. 配置模型与存储（FR-001、FR-011）

```rust
#[serde(tag = "kind", rename_all = "camelCase")]
enum BackendTransport {
    Bundled,
    Stdio {
        command: String,
        args: Vec<String>,
        cwd: String,
        env_names: Vec<String>,
    },
    WebSocket {
        url: String,
        token_ref: Option<String>,
    },
    Ssh {
        host: String,
        user: String,
        port: u16,
        identity_file: Option<String>,
        remote_command: String,
        remote_workspace: String,
        connect_timeout_ms: u64,
    },
}

struct BackendProfile {
    id: String,
    name: String,
    transport: BackendTransport,
    trusted_hash: Option<String>,
}

struct BackendsFile {
    version: u32,
    active_id: String,
    profiles: Vec<BackendProfile>,
}
```

- 文件位于 `%LOCALAPPDATA%\Zoder\backends.json`，版本化、原子写，读取上限 64 KiB；损坏时备份为 `backends.corrupt-<ts>.json` 并回到内置后端。
- `backends.json` 的 `version` 不等于当前 `BACKENDS_VERSION`（含从更高版本回退）时，Zoder **不做迁移**：整个文件被备份到同目录的 `backends.corrupt-<ts>.json`，活动文件回到「只有内置后端」的默认状态（`backend.rs:162-166`、测试 `unknown_version_is_backed_up_and_replaced_by_the_default`）。回退版本前请自行留存该文件；profile 的 token 与环境变量值在 Windows 凭据管理器里，不受影响。
- 环境变量在 `backends.json` 只保存名字；值存入 Windows 凭据管理器（`zoder.backend.<profileId>.env.<name>`）。WebSocket token 同样存凭据管理器。
- `trusted_hash` 是规范化后“命令 + 参数 + cwd + URL”的 SHA-256；命令或目标变化后必须重新确认（FR-012）。
- 活动后端只能有一个；`active_id` 指向内置时走现有路径。

### 1.1 内置适配器预设（FR-016）

预设是只读模板，不是新的信任捷径：选择后只预填 `BackendProfile`，仍需经过 FR-012 的命令确认，且不会自动安装、自动升级或自动启动。

| 预设 | 类型 | 命令/参数 | 依赖 | 核实版本（2026-12-09） | 认证 |
| --- | --- | --- | --- | --- | --- |
| Goose | stdio | `goose acp` | `goose` CLI | goose v1.62.0 | goose 自己的 provider 配置 |
| Claude Code | stdio | `npx -y @agentclientprotocol/claude-agent-acp@0.116.0` | Node/npx + Claude CLI | 适配器 0.116.0 | Claude CLI / Agent SDK 登录 |
| Codex | stdio | `npx -y @agentclientprotocol/codex-acp@2.13.0` | Node/npx + Codex | 适配器 2.13.0 | Codex app-server 认证 |
| Gemini CLI | stdio | `gemini --acp` | Gemini CLI | 以用户安装版本为准 | Gemini CLI 登录 |

- 预设记录 `verifiedVersion` 与来源链接；默认固定到核实版本。升级到新版本必须由用户确认，并重新计算 `trusted_hash`（FR-012）。
- 依赖探测使用 `where.exe`：`goose`、`gemini`、`node`、`npx`；缺失时只显示安装提示，不启动进程（AC-017）。
- Windows 上 `npx` 通常是 `npx.cmd`，Rust `Command` 不能直接执行 batch 文件。解析器优先使用 `node.exe` 加 npm 的 `npx-cli.js`；只有 `.cmd` 可用时，使用固定的 `cmd.exe /d /s /c` 包装并做 Windows 参数转义，且必须有回归测试。该包装不拼接用户提供的 shell 片段，仍受 NFR-001 约束。
- 环境继续使用白名单：保留 `PATH`、`SystemRoot`、`ComSpec`、`USERPROFILE`、`HOME`、`APPDATA`、`LOCALAPPDATA`、`TEMP`、`TMP`；不注入 provider key、`ZODER_*` 或 `GOOSE_SERVER__SECRET_KEY`。适配器自己的登录目录通过用户配置的显式环境变量传入。
- 认证与计费由适配器负责：Claude Code 需区分订阅额度与 Agent SDK 计费（`claude-pty-acp` 是替代变体）；Codex 适配器会启动并固定自己的 `codex app-server` 版本；Gemini 使用自己的登录。Zoder 只展示提示，不代管这些凭据。
- 预设只保证核心 ACP 对话；配方、技能、应用、调度等 goose 扩展仍需能力门禁隐藏（FR-007）。
- 预设可扩展：新增 CLI 必须提供 ACP stdio/WebSocket 入口、核实版本、认证说明与最小能力清单；没有 ACP 入口的 CLI 不进入预设表。

### 2. 后端管理器与启动流程（FR-002、FR-009、FR-015）

把 `GooseState` 扩展为 `BackendState`（保留原字段，新增）：

```rust
struct BackendState {
    bridge: AcpBridge,
    active: RwLock<ActiveBackend>,
    child: Mutex<Option<Child>>,
    status: RwLock<BackendStatus>,
    diagnostics: Mutex<VecDeque<String>>,
    // 现有 bundled 字段：token、broker、home、pid_file、job、proxy……
}
```

- `initialize_backend` 先读 `backends.json` 与特性开关：
  - 活动为内置或特性关闭：保持现有启动顺序、重试与“失败即退出”的行为（FR-002、NFR-007）。
  - 活动为外部：启动回环桥，异步启动/连接外部后端；失败只设置 `status=error`，窗口照常创建（NFR-003、FR-015）。
- `bootstrap` 返回值增加 `backendId`、`backendKind`、`agentInfo`（连接前为空）、`workspaceScope`；URL 仍是本机桥的 `ws://127.0.0.1:<port>/acp#ticket-auth`。
- `backend_select(id)`：确认非流式或用户确认后，停止旧上游、终止 Zoder 拥有的子进程、创建新桥上游、递增 `backendGeneration`、发出 `backend://changed`；UI 收到后必须清空缓存的 `connection`、`bootstrap`、会话列表、`currentId`、侧聊、待处理审批与权限队列，再调用 `init()` 重建连接（FR-009）。
- `backend_restart` 取代/包装现有 `restart_backend`：按 `active.kind` 分发，内置时沿用现有重试；外部时只重启该外部子进程或重连该 WebSocket，绝不启动内置 sidecar（FR-015）。`scheduleReconnect` 必须携带 `backendGeneration`，旧 generation 的重连结果直接丢弃。
- `sidecar_events`（OAuth 日志监听）只在活动为内置时启用；外部后端的事件通过 ACP 通知或诊断区展示。

### 3. 回环 ACP 桥（FR-003、FR-004、NFR-005）

把 `acp_proxy.rs` 重构为 `acp_bridge.rs`：

```rust
enum Upstream {
    Sidecar { port: Arc<AtomicU16>, secret: String },
    ChildStdio { stdin: ChildStdin, stdout: BufReader<ChildStdout> },
    RemoteWs { url: String, token: Option<String> },
}
```

- 前端保持不变：只接受 `GET /acp`、WebSocket 升级、一次性票据；沿用现有限流、心跳和空闲回收。
- `Sidecar`：保留现有 HTTP 握手重写，把票据换成 `GOOSE_SERVER__SECRET_KEY`。
- `ChildStdio`：票据通过后直接返回 `101`，随后双向泵 NDJSON 行 ↔ WebSocket 文本帧；单条 8 MiB、待写队列 4 MiB 上限；stderr 单独收集。
- `RemoteWs`：桥在 Rust 侧完成 TCP/TLS 与 WebSocket 握手，token 只放在 `Authorization: Bearer` 请求头中（不放查询参数；URL 中 token 类查询键一律拒绝）；UI 永远看不到上游 token。
- 上游断开时关闭前端连接、更新状态、记录一次脱敏诊断；不自动无限重连，最多 3 次退避后进入 `error`。

### 4. 进程生命周期（FR-003、NFR-001、NFR-002）

- 使用 `Command::new(path).args(args)`，不经过 shell；路径必须存在且是文件；`cwd` 非空时必须存在且是目录，留空时不调用 `current_dir` 并继承 Zoder 当前工作目录；拒绝 NUL/控制字符。
- `env_clear()` 后注入最小环境：`PATH`、`PATHEXT`、`SystemRoot`、`ComSpec`、`USERPROFILE`、`HOME`、`APPDATA`、`LOCALAPPDATA`、`TEMP`/`TMP`，以及用户显式配置的环境变量。禁止继承 `ZODER_*`、`GOOSE_SERVER__SECRET_KEY` 与 provider key。SSH 的 `SSH_AUTH_SOCK` 只在非 Windows 上传递；Windows OpenSSH 使用命名管道，不依赖该变量。
- 子进程放入 Job Object（泛化 `platform::keep_sidecar_alive_with_app`）；切换、退出、特性关闭、桥关闭都终止整个进程树。
- 单实例：同一 profile 只允许一个子进程；启动前检查旧句柄并清理。
- 重试上限 3 次，退避 300/600ms；用户取消立即终止。

### 5. 能力探测与功能门禁（FR-006、FR-007）

- `AcpConnection.initialize` 返回类型化结果：`protocolVersion`、`agentInfo`、`agentCapabilities`、`authMethods`；store 保存为 `backendInfo`。
- 新增 `ui/src/backendCapabilities.ts`：

```ts
type CapabilityId =
  | "core" | "listSessions" | "deleteSession" | "forkSession"
  | "modes" | "configOptions" | "suggest" | "tools"
  | "contextReport" | "skills" | "recipes" | "extensions"
  | "apps" | "schedules" | "diagnostics" | "dictation"
  | "sessionOps" | "runtimeConfig";

function availability(
  id: CapabilityId,
  agent: Implementation | null,
  caps: AgentCapabilities | null,
): "on" | "off" | "unknown";
```

- 判定顺序：标准能力看 `agentCapabilities`；goose 专属能力看 `agentInfo.name === "goose"` 且方法探测成功；无法判定时先显示为 `unknown`，首次调用成功后再置 `on`。
- `ui/src/acp/connection.ts` 增加 thunk 形式的 `safeRequest<T>(run: () => Promise<T>)`：只有 JSON-RPC `-32601`/method not found 解析为 `{ supported: false }`，其他错误（含 `-32800` 取消与普通异常）原样抛出，不冒泡成全局错误；是否记录能力探针由调用点（`gooseAction`/`gooseOptional`）决定，`safeRequest` 自身不记录。
- 组件通过 `useCapability(id)` 或统一的 `featureGate` 隐藏/禁用入口；命令面板过滤不可用命令；设置页对被禁用项给出“当前后端不支持”。
- 核心会话路径只调用标准方法；任何 goose 专属调用都必须经过 `safeRequest` 或显式能力判断。
- `runtimeConfig` 只在后端提供 HTTP `/config.json` 时应用；失败静默忽略，不阻塞连接。

能力矩阵与各后端的支持状态见 [`docs/compatibility/acp-backends.md`](../../compatibility/acp-backends.md)（FR-014）。实现时以该文件的事实基线为准，并在新增 `_goose/unstable/*` 调用点时同步更新。

### 5.1 MCP 作用域（FR-017）

- 现状：`ui/src/state/store.ts:1965`、`:2612` 在 `session/new`/`session/load` 前调用 `toAcpMcpServers(loadMcpServers())`，会把本地 stdio 命令、`env`、HTTP headers 与本地路径发送给当前后端。
- 新增 `resolveMcpServers(backendId)`：内置后端保持现有行为；外部/SSH 后端默认返回空数组，只有用户在 BackendSettings 中为该后端显式勾选/确认的 MCP 条目才转换后发送。
- 本地 stdio MCP 的命令、`cwd`、`env`、headers 属于本机秘密，不能因为切换后端而自动外发；如果用户需要在远端使用 MCP，应配置远端可访问的 HTTP/SSE MCP 或在远端单独安装，而不是转发本地 stdio 条目。
- UI 在外部后端会话页显示“本地 MCP 未继承”的说明；切换回内置后恢复原有 MCP 列表。
- 测试：捕获 `session/new` 与 `session/load` 的 `mcpServers` 参数，断言外部/远程请求不包含本地条目（AC-018）。

### 6. 安全与密钥（FR-011、FR-012、NFR-004）

- WebSocket token、环境变量值只进 Windows 凭据管理器；`backends.json` 只存引用名。
- 首次连接 stdio/SSH 前弹出确认：显示解析后的可执行文件绝对路径、完整参数、cwd 或 URL；用户确认后保存 `trusted_hash`。命令变更后哈希不匹配，必须重新确认。
- “测试连接”与“首次连接”共用同一套确认：未确认 `trusted_hash` 时只允许做不启动进程的静态校验；任何会启动进程或建立外部连接的测试必须先经过确认（FR-008、FR-012）。
- 远程/外部后端不继承 Zoder 的 goose 补丁：工作区信任、命令策略、工具输出脱敏、hooks 行为可能不同。连接确认页和设置页必须显示该警告；UI 仍保留自身审批与只读门禁，但不能声称外部智能体也执行同样的策略。
- 外部后端的环境变量不建议放 token；如果用户配置了名字含 `KEY`/`TOKEN`/`SECRET`/`PASSWORD` 的变量，值同样存凭据管理器。
- `backends.json` 读取与写入都限制大小；错误信息不回显 env 值。

### 7. 未选方案

- **UI 直接连接远程 WebSocket**：会把 token 暴露给 WebView，并迫使我们放宽 CSP 的 `connect-src`；Rust 桥可以同时解决密钥与 CSP（NFR-005）。
- **在 UI 内用 ACP SDK 跑 stdio**：WebView 不能启动进程；需要 Tauri 插件或 Node sidecar，反而增加进程与协议转换。
- **把外部后端做成启动参数/环境变量**：无法在设置页测试、切换与展示错误，也无法做用户确认（FR-008、FR-012）。
- **自动探测并启动本机 `goose`**：静默执行用户未确认的可执行文件，违背信任边界。
- **把外部后端改成 HTTP OpenAPI 客户端**：偏离 ACP，UI 与 goose 补丁的会话/事件模型都要重写。

## 宪法检查

- [x] I. 规格先行：后端类型、能力降级、切换、密钥和错误行为均已写入 `PRODUCT.md`。
- [x] II. 验证门禁：桥分帧、进程生命周期、能力门禁、UI 切换与手工 `goose acp`/`goose serve` 验证均已列出。
- [x] III. 安全边界：外部命令需用户确认，参数数组启动，环境白名单，token 只进凭据管理器，桥只绑回环。
- [x] IV. 补丁与依赖：不修改 goose 补丁；不新增第三方包（`Cargo.lock` 包数 579→579），直接依赖增加 `rustls`（0.23）与 `rustls-platform-verifier`（0.7）——两者原本已在锁文件内——`windows-sys` 增加 `Win32_Globalization` 特性（承重：用 OEM 代码页解 `where.exe` 输出，见 `backend.rs` 的预设依赖探测），另新增一条 `log` 特性边（共 3 行锁变化）；理由见「复杂度跟踪」。
- [x] V. 许可证与来源：goose 仅作为 ACP 事实基线，未复制源码；兼容性文档注明来源与核实版本。
- [x] VI. 界面与文案：后端设置、警告、错误、禁用状态齐全，文案走 `t()`。
- [x] VII. 简单优先与可回滚：默认内置，特性开关关闭；外部配置可删除；桥保留内置上游路径。

**结论**：无违反。

## 风险

- 外部 ACP agent 对协议版本、权限请求、elicitation 和错误码的实现差异，可能导致核心流程之外的隐性不兼容。
- 大量 `_goose/unstable/*` 调用点分散在 store 与组件中；能力门禁需要系统排查，否则会在外部后端上出现零散错误。
- `restart_backend`、`pairing`、`local_control`、`sidecar_events` 都假设单一内置 sidecar；重构为多后端后需要逐个回归。
- 子进程挂起、输出洪水或 stderr 无界增长；需要队列上限、读取超时和诊断环形缓冲。
- 用户可能误以为外部后端仍受 Zoder 工作区信任/命令策略保护；警告必须显眼且不可关闭。
- 凭据管理器在部分企业环境不可用；需要明确错误并拒绝把 token 降级到明文文件。
- 非回环明文 `ws://` 一律拒绝（不提供确认或覆盖入口），只允许回环 `ws://127.0.0.1` 与 `wss://`，避免 token 明文传输。

## 测试

- Rust 单元测试：
  - `backend.rs`：profile 序列化/反序列化、损坏文件回退、大小上限、trusted hash 变化（FR-001、FR-012）。
  - `remote_ssh.rs` / stdio 启动：参数数组、env 白名单、不存在路径、Job Object 清理、重试上限（FR-003、NFR-001、NFR-002）。
  - `acp_bridge.rs`：票据校验、NDJSON 半包/多包、超长行、上游断开、心跳（FR-003、FR-004）。
  - `RemoteWs`：token 注入、TLS、非回环明文拒绝（FR-004、NFR-005）。
- 前端测试：
  - `ui/src/backendCapabilities.test.ts`：能力判定矩阵、unknown→on 的探测转换（FR-006、FR-007）。
  - `ui/src/acp/connection.test.ts`：`safeRequest` 对 `-32601` 的处理（FR-007）。
  - `ui/src/components/settings/BackendSettings.test.tsx`：新增/编辑/删除、测试连接、确认对话框、恢复内置（FR-001、FR-008、FR-012、FR-013）。
  - `ui/src/state/store.test.ts`：切换后端、流式确认、会话命名空间隔离（FR-009、FR-010）。
- 集成/e2e：
  - 扩展 `ui/e2e/fake-agent.mjs` 为最小 stdio ACP 服务，只实现核心方法与少量能力，验证核心可用、可选功能隐藏（SC-002、SC-003）。
  - 手工验证 `goose acp`（stdio）与 `goose serve`（WebSocket）：初始化、会话、提示、取消、权限、断开与重连（SC-001、SC-002）。
  - 性能：20 次本机切换（停止 + 启动 + `initialize` 握手）记录 p95 ≤ 5 秒（SC-001、AC-015）。
- 验证矩阵：`cargo fmt --check`、`cargo clippy -D warnings`、`cargo test`、`npm --prefix ui test -- --run`、`npm --prefix ui run build`；端到端与完整 presubmit 在提交前运行。

## 回滚

- 关闭 `ExternalBackend`：只显示内置后端；外部 profile 保留但不启动。
- `backend_select("bundled")`：停止外部子进程，恢复内置 sidecar 启动路径。
- 删除 `backends.json` 与对应凭据条目：回到首次安装状态；本地会话数据库不迁移。
- 桥重构保留 `Upstream::Sidecar` 原路径；若新桥出现问题，可临时强制内置并回退到 `acp_proxy` 的旧实现。
- 能力门禁可回退为“仅 goose agent 显示全部入口”，但外部后端仍会隐藏不支持项。

## 复杂度跟踪

| 违反项 | 为什么需要 | 更简单方案为何不够 |
| --- | --- | --- |
| 新增通用子进程管理器与 ACP 桥上游抽象 | 外部 stdio 后端、SSH 与内置 sidecar 需要统一生命周期、票据与分帧 | 为每种后端各写一套进程/连接代码会重复安全逻辑，且切换时容易留下孤儿进程 |
| 新增能力探测与 `safeRequest` 层 | 外部 ACP agent 不保证实现 goose 自定义方法 | 继续直接调用 `_goose/unstable/*` 会在外部后端上抛错，违背“核心可用、可选降级” |
| 启动流程从“失败即退出”改为“外部失败可恢复” | 外部命令/网络失败不应阻止窗口打开与设置修正 | 保持失败即退出会让用户无法进入设置页修正配置 |
| `rustls` 与 `rustls-platform-verifier` 升级为直接依赖（0.23.48 / 0.7.1，两者已在 `Cargo.lock` 内，包数 579 未变，仅新增一条 `log` 特性边） | 回环桥必须自己完成到远端 `wss://` 的 TLS 握手并持有裸流，才能按客户端原始 upgrade header 重放握手、注入 vault 里的 token，同时让密钥不进 WebView（TECH §7 未选方案） | 复用 `reqwest` 拿不到 `ClientConfig`/裸流，无法做手工升级与双向泵；改用 `rustls-native-certs + webpki` 要自写根证书加载与错误映射，且按官方说明会丢掉 OS 的信任/不信任决定与 OCSP/CRL 撤销（企业 MITM 根证书场景），并让本进程出现两套 TLS 信任策略；`ConfigVerifierExt::with_platform_verifier()` 依赖进程默认 provider，而本树同时编入 `aws-lc-rs` 与 `ring`（`Cargo.lock:3398,3401`），默认 provider 不明确 |
