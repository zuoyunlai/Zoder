# SSH 远程工作区 — Tech

- 关联 `PRODUCT.md`：`docs/specs/remote-workspace/PRODUCT.md`
- 关联决策：`docs/adr/0007-acp-backend-transport-modes.md`
- 依赖规格：`docs/specs/external-backend/`（统一后端传输与进程管理）

## 现状代码

- `apps/desktop/src-tauri/src/bootstrap.rs:15`：`bootstrap` 固定返回 `ws://127.0.0.1:<proxy>/acp#ticket-auth`、票据和本地 `cwd`。
- `apps/desktop/src-tauri/src/main.rs:80`：`initialize_backend` 在窗口创建前启动内置 sidecar；失败时直接弹错并退出。`main.rs:239` 的 `setup` 依赖这一路径。
- `apps/desktop/src-tauri/src/goose.rs:347`：`spawn_goose` 启动内置 sidecar；`configure_goose_command:433` 固定 `serve --host 127.0.0.1 --port 0 --enable-scheduler`，并注入 secret broker、provider 与 workspace trust 环境。
- `apps/desktop/src-tauri/src/acp_proxy.rs:33`：回环 WebSocket 代理，只接受 `/acp`，用一次性票据换 sidecar secret；已有心跳、空闲回收和帧编解码，可复用为 ACP 桥。
- `apps/desktop/src-tauri/src/workspace.rs:919`、`:924`、`:977`：目录列取、文件读取、搜索都基于本地 `Path`；`workspace_watch.rs`、`symbol_index.rs`、`lsp.rs`、`snapshots.rs`、`preview_proxy.rs` 同样是本地实现。
- `apps/desktop/src-tauri/src/terminal.rs:631`：`terminal_start` 固定 PowerShell；`spawn_for:591` 已接受任意 `command_line` 与 `shell`，可扩展 SSH 终端。`ui/src/components/TerminalPanel.tsx` 已支持多标签与快照回放。
- `ui/src/bootstrap.ts:78`：Tauri 下直接 `invoke("bootstrap")`；`ui/src/state/store.ts:973` 用 `bootstrap.cwd` 初始化工作区。
- `ui/src/workspace.ts:23`：`canonicalWorkspaceKey` 统一转反斜杠并转小写，这是 Windows 本地路径假设；远程 POSIX 路径会因此被错误合并。
- 历史设计：`docs/superpowers/specs/2026-12-07-remote-workspace-design.md` 已论证“SSH 隧道 + 远程 sidecar”与“本地 sidecar + 远程文件 provider”的取舍；本规格保留其安全边界，但把传输改为 SSH stdio，避免远程监听端口与 token 分发。

## 方案要点

### 1. 传输复用统一后端抽象（FR-003、NFR-003）

SSH 不再单独实现一套连接协议，而是作为 `docs/specs/external-backend/` 定义的 `BackendTransport::Ssh`：

```rust
enum BackendTransport {
    Bundled,
    Stdio { command: PathBuf, args: Vec<String>, cwd: PathBuf, env_names: Vec<String> },
    WebSocket { url: String, token_ref: Option<String> },
    Ssh {
        host: String,
        user: String,
        port: u16,
        identity_file: Option<PathBuf>,
        remote_command: String,
        remote_workspace: String,
        connect_timeout_ms: u64,
    },
}
```

UI 始终连接本机回环 `ws://127.0.0.1:<bridge>/acp#ticket-auth`。桥的上游是 `ssh` 子进程的标准输入/输出，因此远程端不需要监听端口，也不需要把 ACP token 发送到远端。SSH 自身完成认证与加密（FR-003）。

### 2. 配置与信任（FR-001、NFR-001、NFR-002）

- SSH 配置是 `external-backend` 的 `BackendProfile` 的 `Ssh` 变体，统一存入 `%LOCALAPPDATA%\Zoder\backends.json`（版本化 JSON，原子写）；不存在第二套 SSH profile 存储。字段：`id`、`name`、`host`、`user`、`port`、`identityFile`、`remoteCommand`、`remoteWorkspace`、`connectTimeoutMs`、`trustedHash`。
- `trustedHash` 与外部后端共用：对“解析后的 ssh 路径 + 参数 + host/user/port + identityFile 路径 + remoteCommand + remoteWorkspace”做 SHA-256；host、用户、端口、命令或工作目录变化后必须重新走 external-backend 规格定义的命令确认流程。
- 校验：`host` 只允许 DNS 名或 IPv4/IPv6 字面量；`user` 匹配 `^[A-Za-z0-9._-]+$`；端口 1–65535；所有字符串拒绝控制字符和以 `-` 开头的值；`remoteWorkspace` 必须是 POSIX 绝对路径且不含 NUL。`identityFile` 只保存路径，必须存在且是文件，不读取内容。
- `remoteCommand` 是用户显式配置的远程命令，默认 `goose acp`。首版在保存和连接前显示“该命令会在远端以你的 SSH 用户身份执行”的确认；命令本身不经过本地 shell，作为 `ssh` 的单个参数传递。拒绝包含换行、NUL 的命令。
- 不保存密码；连接固定 `BatchMode=yes`，密码认证会直接失败并给出提示（NFR-001）。

### 3. SSH 子进程（FR-002、NFR-004）

启动参数使用 `Command::new(ssh_path).args([...])`，不拼接字符串：

```text
ssh.exe
  -T
  -F none
  -o BatchMode=yes
  -o StrictHostKeyChecking=yes
  -o ClearAllForwardings=yes
  -o PermitLocalCommand=no
  -o ProxyCommand=none
  -o ProxyJump=none
  -o ConnectTimeout=<connectTimeoutMs/1000>
  -o ServerAliveInterval=15
  -o ServerAliveCountMax=3
  -p <port>
  [-i <identityFile>]
  -- <user>@<host> <remoteCommand>
```

- `-F none` 忽略用户 `~/.ssh/config` 的启动命令、代理、跳板和转发；`ClearAllForwardings=yes`、`PermitLocalCommand=no`、`ProxyCommand=none`、`ProxyJump=none` 作为双重防线（NFR-002、NFR-003）。
- `-T` 关闭本地 TTY 分配，stdin/stdout 留给 ACP；stderr 单独读取。
- `--` 终止选项解析；host/user 不以 `-` 开头已经过校验，双重防线（NFR-002）。
- 远程命令作为最后一个 argv 元素传入；OpenSSH 会把它交给远端 shell，因此 `remoteCommand` 属于用户信任边界，UI 必须明确提示。
- 环境：用共享的 `minimal_child_env()`（与 external-backend 共用）注入 `PATH`、`PATHEXT`、`SystemRoot`、`ComSpec`、`USERPROFILE`、`HOME`、`APPDATA`、`LOCALAPPDATA`、`TEMP`/`TMP` 和可选的 `LANG`/`LC_ALL`。Windows 上不传递 `SSH_AUTH_SOCK`（Win32-OpenSSH 使用命名管道）；非 Windows 才在存在时传递。不注入 `ZODER_*`、`GOOSE_SERVER__SECRET_KEY` 或任何 provider key。
  - **`PROGRAMDATA` 必须一并转发**（A8，T020a 真机实测）：`remote_ssh.rs` 的 `apply_env_whitelist` 先 `env_clear()` 再回灌白名单，而 Windows 版 OpenSSH 用 `%PROGRAMDATA%` 定位机器级配置目录（`C:\ProgramData\ssh\ssh_config`、`GlobalKnownHostsFile`）；该名字**缺席**时 `C:\Windows\System32\OpenSSH\ssh.exe`（9.5p2，产品默认那份）直接 `exit 255` 且**一个 stderr 字节都不写**——分类器拿不到任何文本，AC-008 的每个具名类别都不可达，用户看到的是一条没有内容的失败。实测只要求名字存在（空值或指向不存在的路径都能走通），但转发真实值是实现的自然行为，风险面即「子进程可读到机器级配置目录」，与 `-F none` 只屏蔽用户配置、机器级配置仍生效这一既有事实同范围。同一条路径上 `SystemRoot` 也是必需的（本行早已要求，代码此前漏了）：Winsock 要从 `%SystemRoot%\System32` 加载名字空间提供者，缺席时报 `ssh: Could not resolve hostname <任何主机>`，会被误读成 DNS 故障。POSIX 环境下两个名字都不存在，回灌是 no-op。
- 生命周期：复用/泛化 `platform::keep_sidecar_alive_with_app` 为 `keep_child_alive_with_app`，把 `ssh` 放入 Job Object；断开、切换配置、窗口关闭和应用退出都终止整个子进程树。
- 重试上限 3 次，退避 300ms/600ms；`connecting` 状态可由用户取消。

### 4. stdio ACP 桥（FR-004、NFR-003）

把 `acp_proxy.rs` 重构为“本地 WS 前端 + 可替换上游”：

```rust
enum Upstream {
    Sidecar { port: Arc<AtomicU16>, secret: String },
    ChildStdio { stdin: ChildStdin, stdout: BufReader<ChildStdout> },
    RemoteWs { url: String, token: Option<String> },
}
```

- 前端继续只接受 `GET /acp`、WebSocket 升级和一次性票据，沿用现有 `read_head`、帧解码和心跳逻辑。
- `ChildStdio` 上游在票据校验通过后直接返回 `101`，然后做双向泵：
  - 客户端 WS 文本/二进制消息 → 解帧 → 载荷 + `\n` 写入子进程 stdin；
  - 子进程 stdout 按 `\n` 分帧 → 作为 WS 文本帧写回客户端；
  - 单条消息上限 8 MiB，待写队列上限 4 MiB，超限关闭连接并记录一次错误，避免内存膨胀。
- ACP 消息是单行 JSON；桥不解析 JSON，只做分帧，保持协议版本无关（FR-004）。
- stderr 不进入协议通道；由独立线程写入环形缓冲，并按行发给 `ssh://diagnostics` 事件（FR-008）。
- 子进程退出时关闭所有前端连接，状态变为 `error`，UI 展示退出码与 stderr 摘要。

### 5. 远程工作区范围（FR-005、FR-011）

- `Bootstrap` 增加 `backendId`、`backendKind`、`workspaceScope`；远程时 `cwd` 为 `remoteWorkspace`，`workspaceScope = "remote:<profileId>:<posix-path>"`。
- **主动切换**：连接/切换后端时，UI 必须调用 `enterScope(bootstrap.workspaceScope)`，即使 `store.workspace` 已有本地值也要覆盖为 `bootstrap.cwd`；不得沿用旧的本地 `cwd`。切换前取消该 scope 的运行、待处理审批与队列，并清除旧连接的 `currentId`/侧聊。
- **每 scope 存储**：`ui/src/workspace.ts` 的 workspace、lastSession、archived 都改为按 scope 的 map；远程 key 不转小写、不替换斜杠，本地 key 保持现有行为。`canonicalWorkspaceKey` 增加 scope 参数，禁止把 `/home/a` 与 `C:\home\a` 合并。
- **进程级门禁**：新增 `apps/desktop/src-tauri/src/workspace_scope.rs`，保存当前活动 scope；所有本地路径命令先调用 `require_local_scope()`，包括但不限于 `workspace_*`、`media::*`、`html_preview::*`、`workspace_watch::*`、`symbol_index::*`、`lsp::*`、`snapshots::*`、`preview_proxy::*`、Git/搜索/打开/在资源管理器中显示等命令。远程 scope 下拒绝并返回中文错误串：`require_local_scope()` 返回「此操作在远程工作区模式下不可用」（`workspace_scope.rs:51-53`），`require_remote_scope()` 返回「此操作只在远程工作区模式下可用」（同文件 `workspace_scope.rs:64-72`）。代码里没有名为 `RemoteWorkspaceUnsupported` 的错误标识或错误码，前端按普通命令失败处理；即使前端误调用也不会落到本地路径。
- 远程模式下列表与详情隐藏或禁用：
  - `WorkspaceTree`、`FilePreview`、`SymbolSearchList`、`FileOutline`、`GitPanel`：显示“远程工作区暂不支持本地文件/Git 面板”的空状态；
  - `snapshots`、`preview`、`WorkspaceChip` 的本地目录选择：隐藏入口。
- 模型侧不受影响：远程 ACP 智能体用自己的工具读写远程文件、执行远程命令和 Git。

### 6. 远程终端（FR-006）

- 新增 `terminal_start_ssh(profileId, workspace)`：校验 profile 和远程工作目录后，用 ConPTY 启动：
  - `ssh.exe -t -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -p <port> [-i <key>] -- <user>@<host> <remoteShellCommand>`
  - `remoteShellCommand` 由固定模板生成：`cd -- <quoted-workspace> && exec "${SHELL:-/bin/sh}" -l`；`quoted-workspace` 用 POSIX 单引号转义（单引号内 `'` → `'\''`）。工作目录经过绝对路径校验，禁止换行和 NUL。
- `TerminalInfo` 增加 `kind: "local" | "ssh"` 与 `profileId`；前端标签显示 `SSH: <name>`。
- 终端与 ACP 连接独立：ACP 断开不应杀死终端；终端退出只更新该标签。
- 终端输出仍只进入 xterm 环形缓冲，不进入 ACP transcript（FR-006）。

### 7. 阶段 B：只读远程文件（FR-007）

- 选型：复用系统 `ssh` 的 SFTP 子系统，即 `ssh -T -F none ... -s <user>@<host> sftp`。认证、agent、known_hosts 与阶段 A 完全一致，Zoder 不读取、不解析、不复制私钥。
- `RemoteFs` 只实现 SFTP v3 的只读子集：`list`、`read_text`、`stat`、`realpath`。如果引入 SFTP 协议库，该库只能处理已建立的 stdin/stdout 流，不得自行做 SSH 认证或读取密钥。
- 接口：`list(relative)`、`read_text(relative, max_bytes)`、`stat(relative)`；路径先做 POSIX 规范化，拒绝 `..`、绝对路径越界和 NUL；用 SFTP `realpath` 解析符号链接后再次检查是否位于远程根内。
- 限额沿用 `workspace.rs` 的语义：目录 500 条、文本 200 KB、图片 20 MB；每次操作 5 秒超时。
- 只读：不暴露写、删除、重命名。写入留给后续规格。
- 未选方案：`russh`/`russh-sftp` 需要自己读取或解密 `identityFile`，与 NFR-001 冲突，且 Windows 上 agent 使用命名管道而非 `SSH_AUTH_SOCK`；`ssh host -- find/cat` 解析输出在空格/换行路径上不可靠且容易注入；`sftp.exe` 批处理模式解析同样脆弱。

### 8. 与外部后端、快捷键的衔接

- `docs/specs/external-backend/` 提供 `BackendTransport`、子进程管理、回环桥和 profile 存储；本规格只增加 `Ssh` 变体、远程工作区语义、远程终端和阶段 B 文件层。
- 远程终端标签的快捷键遵循 `docs/specs/keyboard-shortcuts/` 的 terminal scope，不在 `TerminalPanel` 内新增独立 `keydown` 监听。
- 实现顺序建议：先完成 external-backend 的传输与 profile 基础，再实现本规格阶段 A；快捷键可独立并行。

## 宪法检查

- [x] I. 规格先行：远程配置、连接状态、远程范围、终端、文件浏览与降级均已写入 `PRODUCT.md`。
- [x] II. 验证门禁：参数校验、桥分帧、生命周期、UI 门禁与手工远程验证均已列出；真实远程主机验证标注为人工项。
- [x] III. 安全边界：只允许密钥/agent 认证，严格主机密钥校验，禁止选项注入，桥只绑回环，环境变量白名单。
- [x] IV. 补丁与依赖：阶段 A 不修改 goose 补丁；阶段 B 只增加 SFTP 协议层，SSH 认证与私钥仍由系统 `ssh`/agent 处理，复杂度在跟踪中记录。
- [x] V. 许可证与来源：未复制外部源码；goose 行为仅作为 ACP 事实基线（Apache-2.0，见 `THIRD_PARTY_NOTICES.md`）。
- [x] VI. 界面与文案：所有文案走 `t()`，配置/状态/错误/禁用状态齐全，键盘可达。
- [x] VII. 简单优先与可回滚：远程模式复用现有 ACP 与终端；特性开关默认关闭；阶段 B 可独立回退。

**结论**：阶段 A 无违反；阶段 B 的新增依赖在复杂度跟踪中说明。

## 风险

- OpenSSH 在不同 Windows 版本上的参数行为与 `known_hosts` 位置差异；需要真机矩阵验证。
- `ssh` 的远程命令经过远端 shell，用户配置的命令属于信任边界；UI 必须明确提示，不能把模型输出拼进命令。
- Windows ConPTY 下 `ssh -t` 的终端尺寸、UTF-8 和 Ctrl 键序列可能与本地 PowerShell 不同。
- 远程 ACP 智能体可能不支持 Zoder 依赖的 goose 自定义方法；远程会话的配方、技能、调度等功能会降级，需要能力门禁配合。
- POSIX 路径与 Windows 路径的 scope key 容易混淆；任何 lower-case/反斜杠规范化都会导致会话串线。
- 阶段 B 的 SFTP 协议层会增加代码量与审计面；若远程 `sshd` 未启用 SFTP 子系统或版本过旧，需回退到不支持文件浏览。
- 远程工作区信任不能复用本地 `workspace_trust` 注册表；首版以“用户显式连接并确认远程命令”为信任动作，必须避免把它当成对本地路径的信任。

## 已知限制与待裁决（2026-12-15）

- **隧道退役时 `relay_remote_plain` 的返回时延（已知限制）**：
  - 触发条件：正在运行的 plain 隧道在运行时被置 `bridge_stop`（退役），但对端不挂断连接。
  - 实际界：置位后字节立即停止流动（watchdog 发 FIN，`to_client` 收工），但 `relay_remote_plain` 的函数返回要等对端挂断——Windows 上同一 socket 的 `shutdown` 不会唤醒已挂起的 `recv`，该分支 client pump 的读等待是 `TUNNEL_IDLE_TIMEOUT`（30 分钟），不是 30 秒级 tick。实测 `drop(client)` 后 8 秒内返回 `Ok`；对端不挂断时 30 秒仍在 `join`。
  - 泄漏面：线程 + 两个 socket 句柄，不含通道内容，不是安全面。
  - 状态：已知限制，未在代码中修复（修复需要为 plain 支单独加一条短读超时，会重开 A2 的判定）。不得写成「已修复」或「安全缺陷」。
- **归档集合的命名空间与归一化作用域（现状 + 待裁决）**：
  - 归档写入用 `canonicalWorkspaceKey(path, workspaceScope)` 去重，但存进 localStorage 的是 `normalizeWorkspacePath(path)`（`ui/src/App.tsx:1663-1668`）；`loadArchivedWorkspaces`（`ui/src/workspace.ts:97-105`）默认以 local scope 归一化读回，且 `ui/src/App.tsx:535` 无参调用，所以读回永远按 local 处理。
  - `ui/src/App.tsx:1714` 的 `archivedWorkspaceKeys(archivedWorkspaces, workspaceScope)` 用当前 scope 计算集合：存/取按 local、比对按当前 scope，在 remote scope 下可能对不上。
  - `ui/src/App.tsx:1668` 的 `saveArchivedWorkspaces(next)` 不传 `backendId`，而 `archivedStorage(backendId)`（`ui/src/workspace.ts:79-81`）按 `backendId` 分命名空间，多个后端因此共用同一份归档集合。
  - 待裁决：① 归档集合是否应按 `backendId` 分命名空间（对照 FR-010 命名空间策略）；② 归档集合的归一化作用域应跟当前 `workspaceScope`，还是固定为写入时的 scope；③ 在裁决前，「跨后端共享归档集合」是否可接受。
- **remote scope 下归档/删除守卫的语义（现状 + 待裁决）**：`ui/src/App.tsx:1656-1659` 的守卫在 remote scope 下比较两个远端路径是否逐字节相同（`canonicalWorkspaceKey` 在 remote 下原样返回，`ui/src/workspace.ts:55-57`），因此 `/srv/Proj` 与 `/srv/proj` 在 remote 下视为两个目录、在 local 下视为同一目录；「归档/删除当前工作区」的守卫在两个 scope 下判定结果本就允许不同。待裁决：remote 目标是大小写不敏感文件系统时语义应如何。规格裁决前不改行为。
- **SSH 终端 stderr 不走脱敏（现状 + 待裁决）**：`terminal.rs` 的 `start_ssh_pump`（`terminal.rs:869`）把 ssh stdout 与 stderr 读到的字节同样送入 xterm 环与 `terminal://output`，不经过 `sanitize_stderr`；`sanitize_stderr`（`remote_ssh.rs:395`）只被 `remote_fs.rs` 与 `bootstrap.rs` 的错误摘要路径调用，`terminal.rs` 里一次都没有。若 `ssh.exe` 打出 `Identity file …\.ssh\id_rsa not accessible` 这类可能含密钥路径的文本，它会以终端输出（不是错误串）的形式上屏。待裁决：终端输出是否也要过脱敏，或 SSH 档案是否该禁止 `Identity file` 这类 stderr。这里只记录现状，不替规格下结论。

## 测试

- Rust 单元测试：
  - `remote_ssh.rs`：host/user/port/identity/remoteWorkspace 校验，`-` 开头与换行拒绝（FR-001、NFR-002）。
  - 参数构造：断言 argv 数组包含 `BatchMode=yes`、`StrictHostKeyChecking=yes`、`-T`，不包含 `-L/-R/-D`，远程命令是单个元素（FR-003、AC-003、AC-013）。
  - 进程生命周期：断开/切换/退出后 Job Object 终止子进程（NFR-004）。
  - 桥分帧：NDJSON 行 ↔ WS 帧、超长行、半包、子进程退出（FR-004）。
  - 阶段 B：POSIX 路径规范化、`..`、根外符号链接、大小限制（FR-007）；断言 SFTP 通道由系统 `ssh -s sftp` 建立，Zoder 进程未打开 `identityFile`。
- 前端测试：
  - `RemoteWorkspaceSettings.test.tsx`：新增/编辑/删除、字段错误、确认提示（FR-001、FR-010）。
  - `store`/`workspace` 测试：scope key 隔离、切回本地恢复最近工作区（FR-011）。
  - `WorkspaceTree`/`RightDock`/`TerminalPanel`：远程模式禁用原因、SSH 标签与快捷键（FR-005、FR-006）。
  - `ConnectionBanner`/状态组件：`connecting`、错误分类、取消（FR-002、FR-008）。
  - 门禁与源码文本锁：`ui/src/i18n.test.ts` 的 `keeps the remote-unavailable sentence owned by one exported constant` 会扫描 `ui/src` 下除 `i18n.ts` 外所有文件的源码文本（含注释），任何出现 `REMOTE_UNAVAILABLE_TEXT` 原文「远程工作区模式下此功能不可用」的文件都会让测试失败。UI 中的远程门禁必须走 `t(REMOTE_UNAVAILABLE_TEXT)`，注释里也不要抄这句原文；另有一条 `has an English entry for the shared remote-unavailable constant` 锁住常量与英文翻译表的一致性。
- 集成/e2e：
  - 用本地 fake ACP 子进程（可扩展 `ui/e2e/fake-agent.mjs`）验证 stdio 桥的完整会话流。SSH 覆盖方式有两层：SSH argv 由 `build_ssh_session_command` 的纯 argv/源码断言覆盖（不 spawn，例如 `remote_ssh.rs:1925` 的 `the_session_builder_pipes_stdin_and_the_dial_builder_nulls_it` 按函数体检查）；child 生命周期、管道与 stderr 回收由 `remote_ssh.rs`（如 `supervisor_of_a_dead_child`）与 `bootstrap.rs`（`stand_in_ssh`）的测试经 `SshSupervisor::start_command` 启动 `cmd.exe`（POSIX 分支为 `/bin/sh`）替身覆盖。不存在 `ZODER_SSH_BIN` 之类的 ssh 可执行文件替身开关，也没有用假 ssh 验证参数构造的测试路径。
  - 真实远程主机手工验证：Linux + `goose acp`，覆盖密钥认证、未知主机密钥、认证失败、远端命令缺失、远程终端、10 轮远程会话（SC-001 至 SC-003）。
- 验证矩阵：`cargo fmt --check`、`cargo clippy -D warnings`、`cargo test`、`npm --prefix ui test -- --run`、`npm --prefix ui run build`；涉及 Tauri 命令时跑 `scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`，最终提交前跑完整 presubmit。

## 回滚

- 关闭特性 `RemoteWorkspace`：隐藏远程入口，停止活动 `ssh` 子进程和桥，回到本机后端；不删除 `backends.json` 中的 SSH 配置。
- 删除单个 profile：断开该 profile、删除配置；不影响本地会话与本地工作区记录。
- 阶段 B 回退：移除 SFTP 协议层与远程文件面板，保留阶段 A 的连接、会话和终端。
- 桥重构可回退：保留 `BackendTransport::Bundled` 的原 sidecar 路径；特性关闭时走旧代码路径。
- 数据回滚：`backends.json` 版本化；删除后按内置后端重建，不迁移本地会话数据库。

## 复杂度跟踪

| 违反项 | 为什么需要 | 更简单方案为何不够 |
| --- | --- | --- |
| 新增 `ssh` 子进程与 stdio 桥（第三类后台进程） | 远程执行必须由远端智能体完成，本地 sidecar 无法代表远程工具权限与文件系统 | 仅做 SSH 端口转发需要远端监听端口、分发 token 并维护 `-L` 生命周期；仅做远程文件 provider 仍让工具在本地执行，违背“远程工作区” |
| 阶段 B 新增 SFTP 协议层 | 需要只读目录、文本与 stat，且不能读取私钥或重做 SSH 认证 | 用 `ssh host -- find/cat` 解析输出在空格/换行路径上不可靠且注入面更大；`russh` 自行读取私钥，违反 NFR-001 |
| 远程工作区 scope 与本地 key 分叉 | 同一路径字符串在本地 Windows 与远程 POSIX 上语义不同，必须隔离会话与最近工作区 | 继续用 `canonicalWorkspaceKey` 会把 `/home/a` 与 `C:\home\a` 合并，导致会话串线 |
