# Zoder 全仓代码审计报告

- 日期：2026-12-06
- 范围：`ui/`（React + Tauri 前端）、`apps/desktop/src-tauri/`（Rust 壳）、`patches/goose/`（30 个补丁）、`scripts/`（构建/发布/评测脚本）、根配置
- 基线提交：`main @ 5650f55`（领先 `origin/main` 2 个提交，未推送）；分支 `feat/command-policy @ 3dd7804` 已被 `main` 完全包含，可删除
- 方法：静态审查 + 关键事实的机器验证（见 §1「已验证事实」）。**未执行** `tsc`/`vitest`/`cargo test`：本次会话的命令策略禁止 `npx`/`node`/`powershell`，如需补齐请切换到 approve 模式或加 allow 规则后按 §4 的修复优先级重跑。

> 说明：本文按轮次保留审计历史；各轮的“仍未完成”只代表当时状态。最新剩余项见第 14 节，后续轮次的修复结果见对应章节。

---

## 1. 已验证事实（本次机器核验）

| 事实 | 证据 | 结论 |
|---|---|---|
| 30 个补丁可从 `v1.61.1` 干净重放 | `git archive v1.61.1` → 顺序 `git apply` → **30/30 成功**，`ok=30 fail=0` | 补丁集**基本完整**，与上游子代理的 “无法重建” 结论相反 |
| 重放结果 vs `.build/goose` 工作区逐文件 SHA256 比对 | 对比全部 `*.rs`/`*.toml`：**仅 1 个文件不一致** | `crates/goose/src/hooks/mod.rs`（重放 5365 行 / 工作区 5290 行，差 75 行） |
| 该 75 行差异内容 | `git diff --no-index`：工作区**缺少**测试 `executes_enabled_claude_plugin_hooks`（`#[cfg(windows)]`，来自 0030 补丁） | 即：0030 补丁的测试在本地工作区被删除/未合入 → 工作区比补丁少测试 |
| `.build/goose` 未跟踪文件 | `git status --porcelain` 共 53 项；`git clean -f -n` 列出 `tool_capabilities.rs`、`command_policy.rs`、`command_policy_manager.rs` | 三者**都已包含在补丁**（0004 / 0006 `@@ -0,0 +1` 新文件 hunk），重放后内容一致 |
| `.build/goose` HEAD | `66a0e6c Merge commit from fork`，`git describe == v1.61.1` | **没有**“tag 之上的本地提交”；`build-goose.ps1` 的 `reset --hard` 不会丢提交 |
| 工作区 worktree | `.worktrees/minimax-provider`：HEAD `5650f55`、分支 `main`、无改动 | 空壳 worktree，可 `git worktree remove` |
| 包管理器 | 根 `package.json`、`ui/package.json` 只有 npm 脚本，无 `packageManager` 字段，但仓库有 `ui/package-lock.json` | CI 环境必须固定并缓存包管理器 |
| i18n 覆盖 | 字典 650 key；组件中 `t("…")` 字面量 557 个 | **4 个 key 缺失英文翻译**；97 个字典 key 未被字面量使用（多为动态拼接，需人工确认） |

> 说明：审计过程中两个只读子任务因文本按字节切片在中文边界 panic 而中断，其服务端生成的 `docs/audit/src-tauri-core-2026-12-06.md`、`docs/audit-src-tauri-rust-audit.md` 中**未经本报告复核的结论不要直接采用**（例如上文已证伪的 P0-1/P0-2）。本报告所有条目均以仓库文件原文为准。

---

## 2. 问题清单（按严重度）

### P0 — 会导致用户数据丢失、卡死或安全边界失守

#### P0-1 `save_engine_setting` 读失败时清空整份 `config.yaml`，且键过滤会误删前缀相同的键
`apps/desktop/src-tauri/src/engine_settings.rs:86-110`

```rust
let content = std::fs::read_to_string(&path).unwrap_or_default();   // 读失败 → ""
let prefix = format!("{key}:");                                     // 非精确匹配
...  .filter(|line| !line.trim_start().starts_with(&prefix))        // 缩进也匹配；key 前缀也匹配
```

- 读文件失败（权限、被占用、路径是目录）时 `content` 为空，随后写回的文件**只含一个键**，用户全部 goose 配置（provider、代理、默认模型、扩展…）被覆盖。
- 过滤不区分顶层键与缩进子键：设置 `GOOSE_PROVIDER` 时，`  GOOSE_PROVIDER:` 这类注释/子键也会被误删；`model` 会误删 `model_xxx:`。
- 写回时 `.lines()` 丢掉 CRLF，并且 `yaml.tmp` 失败残留无人清理。

**方案**：改为「解析 → 修改 → 序列化」
1. 引入 `serde_yaml`/`yaml-rust2`，`std::fs::read_to_string(&path)` 用 `?` 传播错误，缺失文件才当空文档；
2. 按 key 做 top-level 定位修改，其他内容序列化写回（或保留注释：用按行状态机，记录顶层键的缩进级别，只在 indent==0 且 `key_part == key` 时处理）；
3. 原子写：同目录写 `path.with_extension("tmp.<pid>")` → `fs::rename`，Windows 上 rename 失败改为 `ReplaceFileW`/`MoveFileEx(MOVEFILE_REPLACE_EXISTING)`；`finally` 清理临时文件。

#### P0-2 sidecar 端口先绑后放，存在 TOCTOU；就绪判定只做 TCP connect
`apps/desktop/src-tauri/src/goose.rs:26`、`bootstrap.rs:17/75`

```rust
let listener = TcpListener::bind("127.0.0.1:0")?;
let port = listener.local_addr()?.port();
drop(listener);            // 端口立刻释放，任何本地进程都可抢先绑定
```

`wait_for_ready_sidecar` 只做裸 `TcpStream::connect`，端口被别的进程占用时会被判为“后端就绪”，此后前端把 **ACP token 与全部聊天内容**发给陌生进程。

**方案（任选其一，推荐 A）**
- A. **握手校验**：前端连接成功后第一帧必须收到后端签发的 `hello { sessionId }`，并与 `spawn_goose` 注入的环境变量比对；否则断开并重试 spawn。
- B. 让引擎支持 `--port 0` 并写回 `port` 文件，壳读取文件而不是自己探测端口；就绪判定改为 HTTP/WS 健康探测。
- 同时在 spawn 前用 `port > 1024` + 短重试（3 次，50ms 间隔）降低碰巧概率。

**状态（2026-12-06 已修复）**：采用 B 的变体。sidecar 以 `--port 0` 启动，壳用 `GetExtendedTcpTable(TCP_TABLE_OWNER_PID_LISTENER)` 按子进程 PID 枚举监听端口，并对每个端口做带 `X-Secret-Key` 的 `GET /ready`，只接受 200；启动与重启不再预分配端口。覆盖测试：`platform::tests::parses_listening_ports_by_owning_pid`、`finds_this_process_listening_ports`、`goose::tests::discovery_fails_fast_when_child_exits`。

#### P0-3 Tauri 窗口 CSP 为 `null`，且 token 经 `invoke` 直接下发到前端，再拼进 `ws://` URL
`apps/desktop/src-tauri/tauri.conf.json:15-17`、`src/bootstrap.rs:10-18`、`ui/src/acp/connection.ts`

CSP `null` 意味着 WebView 内任意被注入的脚本都能 `fetch` 任意地址并把 token 外发；token 走明文 WS 查询串会进入日志/代理。ACP token 等价于“全部工具执行权限”。

**方案**
1. `"csp": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ipc: http://ipc.localhost ws://127.0.0.1:*"`；
2. token 不进 URL：JS 端通过 `Authorization: Bearer` 不可用于 WS，因此改为**建连后第一帧发送 token**（`{"type":"auth","token":...}`），或使用 `Sec-WebSocket-Protocol` 子协议携带；服务端首帧未认证即关闭连接；
3. 前端不要长期持有 token：由 Tauri 端提供一个 `acp_bootstrap()` 命令返回**一次性票据**，使用后失效。

#### P0-4 工作区写类操作 TOCTOU：父目录为 junction/符号链接时可以写出工作区
`apps/desktop/src-tauri/src/workspace.rs:245-251, 308-331, 356-361`

`resolve_for_write` 只对父目录 `canonicalize`，随后 `parent.join(file_name)` 再 `fs::write`；检查与写入之间还有窗口。工作区内容本身（克隆来的仓库）不可信，攻击者可在仓库内放 `mklink /J` 或 symlink，让 write/rename/delete 作用于 `%USERPROFILE%\.ssh` 等位置。

**方案**
- 打开父目录 → 以 `FILE_FLAG_OPEN_REPARSE_POINT` 打开目标（不存在则 `CREATE_NEW`）→ `GetFinalPathNameByHandleW` 得到真实路径 → 校验仍是工作区前缀 → **在同一个句柄上写**；
- 删除/重命名同样先以句柄打开目标父目录，校验 `FILE_ATTRIBUTE_REPARSE_POINT` 并拒绝；
- 加一组 Windows 集成测试：junction / symlink / 大小写不敏感路径 / `..` / UNC。

**状态（2026-12-06 已加固，2026-12-09 补齐句柄相对操作）**：新增 `platform::open_dir_guard`：写入/创建/重命名/删除前以 `CreateFileW(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)` 打开父目录，**省略 `FILE_SHARE_DELETE`** 钉住目录，拒绝 reparse-point 父目录，并用 `GetFinalPathNameByHandleW` 再校验真实路径仍在工作区内；文件写入改为在同一 `FILE_FLAG_OPEN_REPARSE_POINT` 句柄上截断+写入。`resolve_for_write`/`recheck_parent` 保留为第一道防线。覆盖测试：`refuses_to_write_through_a_symlink`、`refuses_to_write_through_a_junction`。重命名改用 `NtSetInformationFile(FileRenameInformation)` 的 `RootDirectory` 句柄，删除改用对象句柄 + `FileDispositionInfo`；见第 45 节。

#### P0-5 会话切换竞态与 `closedSignal` 永久挂起（前端卡在「正在生成」）
`ui/src/state/store.ts:934-985`、`1048-1064`、`407-432`

```ts
async openSession(id) {
  set({ currentId: id, items: [] });
  const conn = await ensureConnection();      // await 期间用户可能切到别的会话
  const loaded = await conn.loadSession(id);  // 迟到结果直接覆盖新会话的 modes/items/错误
}
const response = await Promise.race([conn.prompt(...), closedSignal ?? Promise.resolve()]);
```

`closedSignal` 是一个只有 `onClosed` 时才 reject 的 Promise；若 socket 假死或 `onClosed` 回调丢失，`race` 永不 settle，`status` 永久 `streaming`，UI 无法恢复（只能重开窗口）。此外 `init()` 无重入锁，React StrictMode 下会重复 `initialize()` + 重复 `loadSession`。

**方案**
1. 引入 `sessionEpoch`：`openSession` 开头 `const epoch = ++sessionEpoch`，每个 `await` 后 `if (epoch !== sessionEpoch) return;`；`catch` 同样先判活；
2. `send/regenerate` 用 `AbortController` + 总超时（与后端 `timeoutSeconds` 对齐），`Promise.race([prompt, closed, timeout])`，`finally` 中只在 `epoch` 未变时写 `status`；
3. `init()` 单飞：`initPromise ??= doInit().finally(() => initPromise = null)`；
4. 在 `switching.test.ts` 中补 A→B 快速切换 + 延迟注入 + 断线三类用例。

### P1 — 高影响的功能/安全缺陷

| # | 位置 | 问题 | 方案 |
|---|---|---|---|
| P1-1 | `bootstrap.rs:39`、`main.rs:138-140, 199-212` | 单实例 `CreateMutexW` 失败直接 `return true`（`platform.rs:48-50`）→ 多实例互杀；`main.rs:138` 提前 return 跳过 stale sidecar 清理；`restart_backend` 无单飞，并发可留孤儿 sidecar；`setup` 错误 `.expect()` 在 release 下无控制台、静默崩溃 | 单实例失败改为聚焦已有窗口并退出（不 spawn）；所有 `expect` 换成 `?` + 写日志到 `%LOCALAPPDATA%\Zoder\zoder.log`；`restart_backend` 用 `tokio::sync::Mutex` 串行化；spawn 前持久化 pid 文件，退出时兜底 `taskkill /T` |
| P1-2 | `secrets.rs:26-36, 80-85`+`goose.rs:205-207` | 迁移旧凭据 `get_password().ok()?` 把读失败当不存在、`let _ = set_password` 吞错；6 个供应商 Key 全部注入 sidecar 环境，AI 调用的任何 shell 子进程都能读到 | 读失败时区分错误并提示用户手工确认后再迁移；sidecar 只注入**当前 provider** 的 key（前端切换 provider 时通过 ACP 请求更新），或改为请求时注入；迁移成功后删除旧 entry |
| P1-3 | `pairing.rs:216, 292-297, 396-419, 516-519` | `TcpListener::bind("0.0.0.0:0")` 暴露全部网卡（公网网卡也可能被扫到）；token 明文在 URL；`/pair` 不校验 Origin、无限速；缺 Origin 时 `origin_allowed` 返回 `true`；每连接起 1~3 线程，未鉴权连接可堆积 | 默认绑 `0.0.0.0` 前先列出用户选中的网卡；`origin_allowed` 缺 Origin 返回 `false`（只放行同源/`http://127.0.0.1`）；token 常量时间比较 + 5 次失败后指数退避；限制并发未鉴权连接（Semaphore(16)）；HTTP 解析改用 `httparse` |
| P1-4 | `workspace_watch.rs:44, 144-146, 267-271` | 150ms 合并无计数上限，一次 `npm install` 会触发海量 `on_change`；`let (flag, _handle)` 丢弃句柄；非 Windows 空实现却返回 `Ok` | 改为时间窗 + 上限（如 500ms 或 200 事件取先到者），并把变更路径集合批量化传给前端（前端再做增量刷新）；保存句柄，释放时 `join`；非 Windows 返回 `Err("unsupported")` |
| P1-5 | `provider_models.rs:165, 283-284` | `fs::write` 非原子（truncate 后崩溃 = 配置全丢）；`delete_model_provider` 中 `?` 先于 `clear_key`，删除失败反而残留密钥 | 复用 P0-1 的原子写工具函数；先 `clear_key`（或 `clear_key` 失败也只记日志）再删文件 |
| P1-6 | `session_db.rs:87-135` | 整个 `sessions.db` 读入内存；`actual_pages = len / page_size` 向下取整丢残页；`backup-auto-{秒}` 同秒互相覆盖 | 流式/`memmap` 读取；残留页单独备份而非丢弃；备份名加毫秒 + 随机后缀，并保留策略（保留最近 5 份） |
| P1-7 | `tauri.conf.json:25-36`、`capabilities/default.json:6` | 无 NSIS 代码签名、无 updater 公钥；`capabilities` 只授 `core:default`，`window-state` / `notification` 插件权限未声明 | 增加 `bundle.windows.certificateThumbprint` / `signCommand` 与 `plugins.updater.pubkey`；`permissions` 增加 `"window-state:default"`、`"notification:default"`（上线前用未签名构建验证一次，确认当前窗口状态恢复实际可用） |
| P1-8 | `components/MarkdownMessage.tsx:71-80` | `<a href={href}>` 直接透传链接；`renderer` 默认不放行 `href` 中的 `javascript:`，但未显式限制，`target=_blank` 在新窗口场景下依赖 WebView 默认行为 | 显式为 `href` 做白名单：`/^(https?:|mailto:|#|\/)/i`，其余渲染为纯文本；对外链统一 `rel="noreferrer noopener"` |
| P1-9 | `ui/src/state/store.ts:374-389, 433-447, 1127-1151` | ACP 帧 `notification.update`、`request.options` 未判空即可解引用 → 一帧异常就打断整个 handler；`answerPermission` 不校验 `optionId` 是否存在 | 帧入口做结构校验并丢弃非法帧（记录一次日志）；`answerPermission` 校验失败时回 `{outcome:"cancelled"}` |
| P1-10 | `composer` 发送路径：`markdown` 之外，`ChatPane` 未 `memo`，`transcript.ts:168-212` 每帧 `[...items.slice()]` | 长会话流式时 O(n²) 字符串拼接 + 全量重渲染，主线程卡顿、内存不回收 | `appendText` 改为在尾部 item 上追加 `chunks: string[]`，渲染时 `join`；`ToolCallCard`/`MessageBubble` 用 `React.memo` 并按 item id 订阅；`toolCallId → index` 用 Map |

**P1-3 状态（2026-12-06 部分修复）**：新增 64 并发连接上限（避免未鉴权线程堆积）、`/pair` 连续 5 次失败后的指数退避（1→32 秒，封顶 60 秒内实际值）、配对 token 常量时间比较、缺失 `Origin` 直接拒绝；监听改为绑定配对链接中公布的 LAN IP（离线时回退 `127.0.0.1`），不再监听所有网卡。配对链接仍以查询串携带 token。

### P2 — 中低优先级 / 工程质量

| # | 位置 | 问题 | 方案 |
|---|---|---|---|
| P2-1 | `state/store.ts:263, 544, 929, 1200`；`App.tsx:358, 398, 450`；`SettingsDialog.tsx:205, 241`；`WorkspaceTree.tsx:171`；`PairingSettings.tsx:37` | 10 处空 `catch`/`.catch(() => {})`，失败对用户完全不可见（斜杠命令列表、扩展列表静默为空） | 统一 `logError(scope, err)` 写 `console.error` + 结构化日志；列表类失败时设置 `notice` 并保留上一次结果 |
| P2-2 | `ui/src/i18n.ts` | 缺 4 个英文 key：`刷新`、`刷新扩展`、`显示思考过程`、`子配方名称`（`ExtensionSettings.tsx:497-498`、`ChatSettings.tsx:149,151`、`RecipeSettings.tsx:823,942`），英文界面下显示中文 | 补齐；并在 `i18n.test.ts` 加一条“源码中 `t("…")` 字面量 ⊆ 字典 key”的静态检查（用 `fs.readFileSync` 扫描 `src/**`，避免只能靠人工） |
| P2-3 | `ui/src/acp/stream.ts:13-38`、`connection.ts:500` | 每次重连都新建 socket，但从未 `removeEventListener`，`close()` 不置空；`closed` 之后 `controller.enqueue` 会抛 `Invalid state` | `close()` 中移除监听并置空；`message` 回调首行 `if (closed) return;` |
| P2-4 | `acp/transcript.ts:36`、`store.ts:1032, 421` | 模块级 `counter` 与 `Date.now()` 混用作 React key | 统一 `nextId(kind)` 用 `crypto.randomUUID()` 短前缀 |
| P2-5 | `acp/turnDiff.ts:3-24` | 没有 `user_message_chunk` 回放时，`turnStart` 返回 0，整段历史 diff 被当作“本轮”；`oldText` 后写覆盖先写 | 用 `_meta.turnIndex` 或 `user_message_chunk` 之外的分隔事件；`oldText: existing?.oldText ?? diff.oldText` |
| P2-6 | `workspace.ts:52-68` | `loadLastSessions` 未校验值类型，被改写的 localStorage 可让 `openSession(123)` | 过滤 `typeof v === "string"`；`openSession` 入口做类型守卫 |
| P2-7 | `scripts/run-provider-matrix.ps1:80-95` | 覆盖 `$env:APPDATA`、`GOOSE_*`、API Key 后 **不恢复**，脚本跑完当前 shell 的后续进程都指向隔离目录；无超时；每轮都复用会被模型改坏的 `eval-tasks` | 进循环前快照并 `finally` 恢复全部被改的环境变量；`& $Goose run` 改为 `Start-Process -Wait` + `Wait-Process -Timeout 300`；任务目录每次 `Copy-Item` 到带时间戳子目录 |
| P2-8 | `scripts/recover-sessions-db.py:63-70, 127-135` | `--apply` 先删原库再 `copy2`（中途失败=数据丢失）；`--quarantine` 实为删除 | 同目录写 `new.db` 后 `os.replace`；隔离改为 `rename` 到 `recovery-<stamp>/`；默认路径操作前要求 `--yes` |
| P2-9 | `scripts/build-goose.ps1:59-63` | `Move-Item -Force` 非原子替换 sidecar；失败留 `.tmp`；路径含 `[` `]` 时会被当通配符 | `[IO.File]::Replace` 或 `MoveFileEx`；全程 `-LiteralPath`；`try/finally` 清理临时文件；失败时打印“已应用补丁 1..N” |
| P2-10 | `scripts/test-goose-patches.ps1:17-72` | 17 个定向 `cargo test`，无 `cargo check -p goose`，未覆盖 0010/0011/0012/0013/0029/0030 | 首行加 `cargo check -p goose --features acp-http,...`；补 `--lib -- hooks::` 全量；结尾检查 `git status --porcelain` 为空 |
| P2-11 | `.build/goose/crates/goose/src/hooks/mod.rs` | 工作区比补丁重放**少 75 行**（缺 0030 的 `executes_enabled_claude_plugin_hooks` 测试） | 用 `git checkout -- crates/goose/src/hooks/mod.rs` 恢复，或在 0030 补丁中删掉该测试并同步 README；随后重跑重放比对 |
| P2-12 | 仓库根 | 无 `.github/workflows`；`main` 领先 `origin/main` 2 个提交未推送；`feat/command-policy` 已是 `main` 祖先；`.worktrees/minimax-provider` 为空壳 worktree；`patches/goose/.gitkeep` 冗余 | 推送 2 个提交；`git branch -d feat/command-policy`；`git worktree remove .worktrees/minimax-provider`；删 `.gitkeep`；新增 CI：前端 `tsc -b` + `vitest run`，Rust `cargo clippy --all-targets -D warnings` + `cargo test`，补丁重放比对（脚本见下） |
| P2-13 | `platform.rs:207-256`、`Cargo.toml:20` | 仅 Windows 实现（`keyring windows-native`、`windows-subsystem`），非 Windows 下静默降级 | 若只支持 Windows，在 `main` 入口 `#[cfg(not(windows))] compile_error!`；否则给 keyring 加 `cfg` 并实现 fallback |

---

## 3. 建议新增的“补丁重放一致性”守卫

本次审计的机器验证流程可固化为脚本（`scripts/check-patches.ps1`），放进 CI：

```powershell
$Tag = 'v1.61.1'
$Replay = Join-Path $env:TEMP "zoder-replay-$([guid]::NewGuid())"
New-Item -ItemType Directory $Replay | Out-Null
& (Join-Path $env:SystemRoot 'System32\tar.exe') -xf (git archive --format=tar $Tag -o (Join-Path $env:TEMP 'goose.tar')) -C $Replay
# 依次 git apply 每个补丁，然后逐文件 SHA256 对比 $Replay 与 .build/goose
# 任何差异 → exit 1
```

要点：`git archive | tar` 管道在 Windows PowerShell 下会因编码截断，务必先落盘再解压；不要直接 `git apply` 到 `<clone>.git` 的 worktree 之外（会污染索引），用独立的 `git --git-dir ... --work-tree ... apply`。

---

## 4. 修复顺序建议

1. **P0-1、P0-3、P0-4**（数据/安全，改动集中在 Rust 壳，互不冲突）→ 先修；
2. **P0-5 + P1-9**（前端 store 竞态，同一文件，需一起改并补测试）；
3. **P0-2 + P1-1**（sidecar 生命周期与端口，同一模块 `goose.rs`/`bootstrap.rs`）；
4. **P1-3、P1-4、P1-5、P1-6**（pairing / watch / provider / session_db，可并行）；
5. **P1-7、P2-9、P2-10、P2-12**（发布与 CI，配合签名证书申请周期提前启动）；
6. P2 其余按模块随手清理（i18n、空 catch、脚本环境恢复最便宜）。

---

## 5. 本次未能完成的部分

- `tsc -b`、`vitest run`、`cargo clippy`/`cargo test` 均因命令策略拒绝 `npx`/`node`/`powershell` 未执行；建议在 approve 模式下按 `docs/audit/README` 的命令清单跑一遍，确认 §2 中“构建期才暴露”的类别（未使用变量、类型收窄、clippy 警告）。
- 前端组件层（Composer / SessionList / WorkspaceTree / 设置页）的逐行审查只覆盖了本次在报告中出现的位置（Markdown 链接、空 catch、i18n），其余文件未做系统审查，列为下一轮审计重点。

## 6. 修复状态（2026-12-06 第二轮）

- **P2-1**：新增 `ui/src/log.ts` 的 `logError(scope, error)`，替换扩展列表、Git 分支、窗口标题、通知、诊断、配对状态/客户端、工作区监听等静默失败；Hooks 列表失败时额外在设置页显示错误。剪贴板与关停路径的静默 catch 保留（失败无补救动作）。
- **端口/工作区/配对**：见 `docs/audit-src-tauri-rust-audit.md` 与 `src-tauri-core-2026-12-06.md` 的修复状态。
- **P2-13**：`main.rs` 增加非 Windows 的 `compile_error!`，空实现不再静默生效。
- **路径一致性**：工作区搜索与目录列表统一走 `relative_slash`（canonical 根 + `strip_prefix`，失败时回退 canonicalize），修复 L3/L4a。
- **验证**：`cargo test` 104 通过（1 ignored）；`cargo clippy --all-targets` 无警告；`npx tsc -b` 通过；`npx vitest run` 70 个文件 / 440 项通过。
- **仍未完成**：P0-3/H1（ACP token 仍经查询串交给前端）、P1-7（代码签名与更新器密钥）、P1-10 的分块转录存储、配对 WebSocket 空闲心跳。

## 7. 第三轮修复（2026-12-06）

- **P0-3 部分**：配对链接载荷移入 URL `#` 片段；生产/开发 CSP 放行 `https://api.github.com`，更新检查增加 8 秒超时。ACP 令牌仍经 WebSocket 查询串进入 WebView，需要 sidecar 鉴权补丁或本机代理，待与补丁会话协调。
- **P1-3 剩余（已在后续轮次关闭）**：失败退避按来源 IP 隔离并限制跟踪表；`/pair` 仅接受 JSON；请求体与上游握手增加超时；套接字启用 TCP keepalive；`/acp` 精确匹配并同时校验 `Upgrade`/`Connection` 头。
- **P1-7 部分**：安装脚本支持 `ZODER_WINDOWS_CERT_THUMBPRINT` / `ZODER_WINDOWS_TIMESTAMP_URL` / `ZODER_WINDOWS_SIGN_COMMAND`；新增发布工作流骨架与 `check-versions.ps1`；证书与自动更新密钥仍需用户提供。
- **P2-12 / CI**：新增 `ci.yml`（UI typecheck/单测、Rust clippy/test、版本一致性）；patch 测试与兼容检查在相关 patch/脚本变更时触发。
- **UI 性能（P1-10）**：`MarkdownMessage` 改为 `memo` 并复用固定插件数组；App 级 `items` 订阅、`onBranch` 稳定性与 ChatPane 派生计算仍与进行中的会话分叉 UI 冲突，留待协调。
- **hooks**：settings/plugin JSON 读取上限 1 MB；`truncate` 按字符截断。
- **验证**：`cargo test` 108 通过（1 ignored）；`cargo clippy --all-targets` 无警告；`npx tsc -b` 通过；`npx vitest run` 71 个文件 / 459 项通过；`check-versions.ps1` 与安装脚本通过 PowerShell 解析/执行。
- **仍需外部输入**：代码签名证书、自动更新私钥、LICENSE 选择、分支/worktree/大体积构建产物清理、patch 工具与 `build-goose.ps1` 的并发保护（与活动补丁会话冲突）。

## 8. 第四轮修复（2026-12-06）

- **P0-3/H1 部分关闭**：新增本机 ACP 票据代理，桌面 WebView 不再持有 sidecar 密钥；代理只放行 `/acp` WebSocket 升级，并按进程生成票据。票据仍在查询串中，彻底移除需要 sidecar 子协议鉴权补丁。
- **P2-9**：`build-goose.ps1` 使用跨进程锁与唯一临时文件，补齐 `-LiteralPath` 和失败清理；补丁失败会列出已应用补丁。
- **验证**：`cargo test` 111 通过（1 ignored）；`cargo clippy --all-targets` 无警告；`build-goose.ps1` 通过 PowerShell 解析。
- **仍未完成**：App 级订阅与 `onBranch` 优化、WebSocket 心跳、签名证书/更新私钥、LICENSE 与仓库清理。

## 9. 第五轮修复（2026-12-06）

- **P2-3**：`acp/stream.ts` 在关闭/取消时移除 socket 监听并关闭套接字，写入侧关闭后拒绝新帧；新增取消清理与关闭后写入测试。
- **P1-10 部分**：`ChatPane` 的降级提示与轮次 diff 改为 `useMemo`；分支回调在 App 中用 `useCallback` 稳定，`MessageBubble` 直接接收消息 id 而不是每次渲染新建闭包，使现有 `memo` 生效。转录分块存储仍未改。
- **P2-10**：`test-goose-patches.ps1` 增加带完整 release features 的 `cargo check -p goose`。
- **P2-12**：删除多余的 `patches/goose/.gitkeep`；忽略异常路径产生的 `*build-retry.log`。
- **验证**：`npx tsc -b` 通过；`npx vitest run` 71 个文件 / 463 项通过；`test-goose-patches.ps1` 通过 PowerShell 解析。
- **仍未完成**：转录分块/增量渲染、WebSocket 应用层心跳、LICENSE、分支与 worktree 清理、签名证书与更新私钥。

## 10. 第六轮修复（2026-12-06）

- **P1-10 继续**：`App` 用 `useDeferredValue` 延后整段转录渲染，流式高频更新时优先保证输入框与状态更新，减少全量 Markdown 重渲染；最后一条用户消息改为反向扫描，去掉每次渲染的数组复制与反转。
- **仓库状态**：`feat/command-policy` 已是 `main` 祖先（可安全删除，待确认）；`.build/pkg-tree` 是干净 worktree，位于忽略目录内。
- **验证**：`tsc -b` 通过，`vitest run` 71 个文件 / 463 项通过。
- **仍未完成**：转录分块增量存储（需要改 `TranscriptItem` 数据模型）、WebSocket 应用层心跳、LICENSE、分支/worktree 删除、签名证书与更新私钥。

## 11. 第七轮清理与复核（2026-12-06）

- 删除遗留的空目录壳 `.worktrees/minimax-provider`（仅空目录，未注册为 worktree）。
- `feat/command-policy` 已确认是 `main` 祖先；`.build/pkg-tree` 保持不动，等待其所属会话结束。
- 对 ACP 代理、UI 流生命周期与 build-goose 启动多智能体对抗复核，确认项随后修复。

## 12. 第七轮对抗复核修复（2026-12-06）

多智能体复核确认并修复：

- **ACP 代理套接字非阻塞（高）**：接受连接后显式 `set_nonblocking(false)`，恢复读写超时语义；新增 400ms 空闲间隔的回归测试，旧代码会在此断线。
- **代理失败回退裸密钥（中）**：`AcpProxy` 改为必选，启动失败直接报错退出，不再把 `GOOSE_SERVER__SECRET_KEY` 交给 WebView；`bootstrap` 只返回票据。
- **陈旧上游端口（中）**：后端重启前先把端口原子置 0；代理连接后复核端口未变化，否则关闭连接并返回 503；连接使用 5 秒超时。
- **accept 瞬时错误（中）**：`ConnectionAborted`/`Interrupted` 不再终止监听线程。
- **隧道半关闭泄漏（低）**：任一方向 copy 结束后关闭双向套接字并回收两个线程与连接槽。
- **流错误路径（中）**：可读侧因坏帧/非字符串帧出错时同时关闭 WebSocket 并解绑监听；测试补上关闭计数与监听清理断言。
- **useDeferredValue 每渲染新对象（中）**：用 `useMemo` 包住 `{currentId, items}`；新增 `visibleTranscript` 纯函数并覆盖会话切换分支。
- **build-goose**：catch 中捕获补丁名（原 `$_.Name` 为空）、安装前先对临时文件做 `--version` 校验、`-SkipBuild` 未带 `-SkipCopy` 直接拒绝、锁等待默认 120 分钟且可用 `-LockTimeoutMinutes` 调整。
- **验证**：Rust `cargo test` 112 通过（1 ignored）、clippy 无警告；UI `tsc -b` 通过，`vitest` 72 文件 / 465 项通过；`build-goose.ps1` 解析通过且 `-SkipBuild` 守卫生效。

补充：新增 sidecar 退出监控线程，进程自行退出时把端口原子置 0，避免旧端口被复用后继续接收密钥注入。

## 13. 许可与仓库清理（2026-12-07）

- 新增 MIT `LICENSE`，README、`Cargo.toml` 与 `ui/package.json` 标注 MIT。
- 删除已合并的 `feat/command-policy` 分支。
- 移除干净的 `.build/pkg-tree` worktree；当前只剩主工作区。

## 14. 当前未完成清单（2026-12-09 更新）

以下为当前剩余项；历史轮次的“仍未完成”是当时快照，不再逐条维护。

### 代码项

无。审计列出的 LSP 跨文件缓存、技能附属文件内容校验、句柄相对重命名/删除等可修项均已关闭（见第 42、45 节）；其余未单独成节的模块复查见第 50 节。

### 已关闭的设计取舍

- **Provider 密钥注入面（P1-2）**：已改为按需注入（第 25 节）：启动时不再把 provider Key 写进 sidecar 环境变量，sidecar 需要时通过本机回环 broker 取用。
- **转录数据模型**：assistant/thought 改为累积字符串 `text`（第 25 节），去掉了每帧复制 `chunks` 数组的开销；渲染仍由稳定前缀增量解析承担。

### 外部/环境

- **Windows 代码签名**：按选择暂不启用。
- **libclang 本机校验**：本机仍未安装 LLVM，`where clang` 无结果；`cargo check -p goose-cli` 的 tree-sitter features 校验继续跳过，CI 构建已通过。
- **构建产物**：`target/`（约 1.3 GB）与 `.build/`（约 4.0 GB）在 2026-12-09 清理后为 sidecar 与桌面端重建重新生成；`.build/goose` 的源码与补丁保留，构建缓存可按需删除。

### 分支

- `feat/attention-queue` 已合并，远端分支已删除。
- `feat/preview-ui` 为当前分支。
- `main` 本地落后远端 36 个提交；`feat/right-dock`、`workspace-trust` 等工作树已清理，当前只剩主工作区。

## 15. 第八轮修复（2026-12-07）

- **ACP 票据移出 URL**：桌面端通过 `Sec-WebSocket-Protocol: zoder-ticket.<ticket>` 携带票据，代理校验后剥离该子协议再转发；查询串令牌仅保留为兼容路径。
- **代理空闲回收**：隧道建立后客户端读超时设为 30 分钟，超时即关闭双向连接，弥补没有 ping/pong 的僵尸连接问题。
- **E2E 进 CI**：新增 `ci.yml` 的 `ui-e2e` 作业（`vite build` + Playwright）；本地 11 项通过。
- **插件路径**：`installed_plugins.json` 的 `installPath` 增加绝对路径校验，相对路径不再被接受。
- **验证**：Rust 114 项通过（1 ignored），clippy 无警告；UI 连接定向测试 23 项通过；E2E 11 项通过。UI 全量 typecheck 暂时被其他会话未完成的 `attention` 文件阻塞。

## 16. 第三方许可（2026-12-07）

- 新增 `THIRD_PARTY_NOTICES.md`，说明安装包内置的 goose 引擎（tag `v1.62.0`）采用 Apache-2.0。
- 复制上游 Apache-2.0 全文到 `licenses/goose-LICENSE`，并在 `tauri.conf.json` 的 `bundle.resources` 中随安装包分发；README 许可证一节链接该说明。
- `@tauri-apps/cli info` 可正常读取新配置；前端/Rust 依赖的 notice 汇总已由 release workflow 的 `scripts/generate-notices.py` 生成，并通过 `tauri.conf.json` 的 `bundle.resources` 随安装包分发（2026-12-09 更新）。

## 17. 工作区监听路径批量化（2026-12-07）

- 后端 `workspace_watch` 解析 ReadDirectoryChangesW 缓冲区时收集有趣路径，400ms 防抖后以 `workspace-changed: string[]` 发送；解析异常时回退发送空字符串触发全量刷新。
- 前端只重新加载变更文件的父目录，以及本身已展开的目录；收到空路径或无 payload 时保持原来的全量刷新。
- 验证：Rust 121 项通过（1 ignored，含变更缓冲区路径解析测试），WorkspaceTree watcher 测试 3 项通过，clippy 无警告。

## 18. 补丁重放复核（2026-12-07）

- 用 `scripts/build-goose.ps1 -SkipBuild -SkipCopy` 将 `.build/goose` 重置到 `v1.62.0` 并重放全部 48 个补丁，全部通过（含 0047 会话分叉与 0048 token 脱敏）。
- 之前 P2-11 指出的 `hooks/mod.rs` 缺少 `executes_enabled_claude_plugin_hooks` 测试，重放后已存在（5217 行），该差异关闭。
- 重放后的工作树为 71 个补丁修改，属于预期；sidecar 二进制未重建，下一次 `build-goose.ps1` 会基于一致源码产出。
- `cargo check -p goose-cli` 的 release features 校验在本机被缺少 libclang 阻塞（tree-sitter/bindgen），需要安装 LLVM 后重跑；CI 的 Windows 环境通常自带。

## 19. 心跳、增量 Markdown 与真实运行验证（2026-12-07）

- **WebSocket 心跳**：代理在 101 后按 30 秒发送 ping 帧，90 秒无双向流量关闭隧道；新增 ping 到达与无响应关闭测试，代理测试 7 项通过。
- **增量 Markdown**：新增 `splitStableMarkdown`，按最后一个代码围栏外的空行切分稳定前缀与尾部；`MessageBubble` 用 memo 化的 `MarkdownMessage` 分别渲染，稳定前缀不再随每个 chunk 重新解析。
- **真实运行**：构建并启动 debug 与 release 应用，确认桌面进程同时持有 WebView→代理→sidecar 的连接；`/acp` 无票据返回 400，坏票据返回 403。release 应用已恢复运行。
- **验证**：Rust 124 项通过（1 ignored）、clippy 无警告；UI tsc 通过，相关 23 项测试通过。

## 20. 插件路径围栏（2026-12-07）

- `installed_plugins.json` 的 `installPath` 现在先 canonicalize，再要求位于用户 home 目录内；相对路径、目录不存在与越界符号链接都被忽略。
- 新增“home 外绝对路径被拒绝”测试；hooks 测试 10 项通过，clippy 无警告。

## 21. 自动更新接入（2026-12-07）

- 生成 Tauri updater 密钥对（公钥写入 `tauri.conf.json`，私钥保存在用户目录，不入库）。
- 添加 `tauri-plugin-updater`、`updater:default` capability、`bundle.createUpdaterArtifacts`，端点指向 `https://github.com/zuoyunlai/Zoder/releases/latest/download/latest.json`。
- 新增 `check_update` / `install_update` Tauri 命令；桌面端检查更新改走签名 manifest，发现新版本可在「关于」页直接下载并安装，浏览器模式仍回退 GitHub API。
- `release.yml` 增加 updater 签名 Secrets、`latest.json` 生成与 GitHub Release 发布步骤；需要用户配置 `TAURI_SIGNING_PRIVATE_KEY` 与密码。
- 验证：临时 worktree 中 `cargo check --features custom-protocol` 通过，UI tsc 与 76 文件/522 项测试通过。

## 22. v0.1.0 发布验证（2026-12-07）

- `release` workflow `47758422020` 成功完成：`Build sidecar`、`Build installer`、`Compose updater manifest`、发布全部通过。
- Release `v0.1.0` 资产：`Zoder_0.1.0_x64-setup.exe`（34,749,142 字节）、`.exe.sig`（432 字节）、`latest.json`（707 字节）。
- `https://github.com/zuoyunlai/Zoder/releases/latest/download/latest.json` 返回 200，manifest 含 `windows-x86_64` 的 URL 与签名。

## 23. 完整第三方许可清单（2026-12-07）

- 新增 `scripts/generate-notices.py`，从 `ui/package-lock.json` 与 `cargo metadata` 汇总 npm/Rust 依赖的许可标识、许可原文与包版本，按内容哈希去重。
- 生成 `licenses/THIRD_PARTY_NOTICES.generated.md`（245 个 npm 包、517 个 crate、334 份去重许可文本，约 1.1 MB），并加入 Tauri `bundle.resources`。
- release workflow 在构建安装包前重新生成清单；README 记录生成命令。

## 24. 更新器复核修复（2026-12-07）

- **24h 节流**：只有未发现新版本时才写入 `zoder.updateCheckedAt`；发现新版本后每次启动都会重新提示，避免“关掉应用再打开就看不到更新”。
- **检查超时**：Rust updater 使用 10 秒超时；前端 `invoke("check_update")` 同样 10 秒超时并回退 GitHub feed，避免永久卡在“检查中…”。
- **安装按钮来源**：`ReleaseInfo.installable` 标记原生 updater 结果，GitHub 回退结果只显示下载链接，不再提供必然失败的“下载并安装”。
- **测试**：补充无更新、双源失败、GitHub 回退不可安装断言；UI 76 文件 / 525 项、E2E 13 项通过，Rust `cargo check` 通过。

## 25. 密钥按需获取与转录字符串累积（2026-12-07）

- **按需密钥 broker**：桌面端启动 `SecretBroker`（仅监听 `127.0.0.1`，随机 token 鉴权），sidecar 启动环境不再包含各 provider 的 Key，只带 broker 地址与 token；goose 配置补丁 `0051` 在 `get_secret`/`get_secret_uncached` 中回源 broker，成功后本地缓存。工具/MCP 子进程的环境清洗名单同时覆盖 broker token。
- **转录模型**：`TranscriptItem` 的 assistant/thought 从 `chunks: string[]` 改为累积 `text` 字符串，流式每帧只做一次拼接，不再复制历史 chunk 数组；`transcriptText` 直接返回 `text`，稳定前缀增量解析保持不变。
- **验证**：Rust 200 项通过；51 个补丁重放构建的 sidecar 在移除 Key 注入后仍能完成对话（tokens 持续增长）；`transcript.test.ts` 17 项通过。

## 26. CI 卫生与密钥 broker 加固（2026-12-07）

- **格式与 lint**：修复 `log_viewer`、`secret_broker`、`pairing`、`redaction_settings`、`symbol_index` 的 rustfmt 漂移，以及 `pairing` 的两处 clippy（`while_let_loop`、未使用函数）和 `engine_settings` 的 `collapsible_match`；`cargo fmt --check` 与 `cargo clippy --all-targets -D warnings` 通过（提交 `adebfda`）。
- **broker 请求重组**：接受的套接字可能继承监听器的非阻塞模式，请求分包时第二次 `read` 会立即 `WouldBlock` 而丢失 `Authorization`，表现为随机 401。现在强制阻塞读取并重组到 `\r\n\r\n`（上限 8KB），只解析头部、忽略请求体，并以常量时间比较 bearer token（提交 `445c2d9`）。
- **provider 删除顺序**：`delete_model_provider` 先在不动密钥的情况下完成路径与内置供应商校验，再用该供应商实际的 `key_account` 清除密钥（失败只记日志），最后删除文件；避免删除失败却残留密钥，以及 `key_account` 与 id 不同时清错账户。
- **验证**：Rust 224 项通过（2 ignored）；UI 113 文件 / 789 项通过；`check-engine-settings`、`check-specs`、`check-versions`、`check-redaction-parity` 及其单测全部通过。

## 27. 预览服务器加固（2026-12-08）

- **CSP 覆盖所有响应**：原先只有 `text/html` 带 `Content-Security-Policy`，而被预览页引用的 SVG 作为文档打开时同样会执行脚本，且没有 `connect-src` 约束，可绕过外层 `sandbox` 的抓取限制。现在 `html_preview.rs` 对每个响应（HTML、JS、CSS、图片、SVG 等）都发送同一套 CSP，`connect-src` 只放行预览票据 origin。
- **点文件围栏**：预览资产请求拒绝任何以 `.` 开头的路径段，`/.env`、`/.git/config` 等返回 403；预览目录内的普通文件不受影响。
- **验证**：新增 `refuses_dotfiles_under_the_entry_directory` 与 CSS 响应的 CSP 断言；Rust 242 项通过（3 ignored），clippy 无警告。
- **预览代理请求体**：`preview_proxy.rs` 遇到 `Transfer-Encoding` 请求直接回 400（此前会连同该头转发给 dev server，但从不读取分块体，上游只能等到超时），票据比较改用常量时间，登记表上限 16 条并按先入先出淘汰，避免反复打开不同端口时无限增长。
- **验证补充**：新增 `rejects_chunked_request_bodies`；预览相关 21 项、全量 Rust 通过（3 ignored），clippy 无警告。
- **私钥资产围栏**：HTML 预览不再提供 `*.pem`、`*.key`、`*.p12`、`*.pfx`、`*.keystore`、`*.jks`、`*.ppk` 与 `id_rsa` 等 SSH 私钥文件（403），普通 Web 资产不受影响；新增对应测试。

## 28. 回合快照撤销的路径围栏（2026-12-08）

- **撤销写回**：`snapshots.rs` 的 `undo_store` 与 `restore_overwritten_store` 原本只用词法路径 `safe_join` 直接写文件；工作区内若有指向外部的 junction/符号链接，写回会穿透到工作区外。新增 `checked_target`：写前解析父目录真实路径并要求仍在工作区内，目标本身是链接时先移除再写，而不是写穿。被跳过的文件计入 `kept`。
- **测试**：`test_store` 使用 canonical 工作区路径；新增 `refuses_to_write_through_a_junction`（无权限创建时自动跳过）。
- **验证**：`cargo fmt --check` 干净，clippy `-D warnings` 无警告，Rust 全量通过（3 ignored），snapshots 9 项通过。

## 29. 媒体预览的地址契约（2026-12-08）

- **媒体/PDF 预览地址契约错误（已修复）**：`prepare_workspace_media` 返回的是本机媒体服务器地址 `http://127.0.0.1:<port>/<ticket>`，前端 `filePreview/registry.ts` 却又用 `convertFileSrc` 把它包成 `asset.localhost` 路径；应用未启用 asset 协议、CSP 的 `media-src` 也不含 `asset.localhost`，因此 `<audio>`/`<video>`/PDF iframe 都加载不到资源。单元测试里 mock 返回的是文件路径，掩盖了契约不一致。
- **修复**：`loadMedia` 直接返回后端 URL（`media-src` 已放行 `http://127.0.0.1:*`），删除 `convertFileSrc` 依赖与对应 mock；测试改为断言后端 URL 原样透传。
- **验证**：`registry.test.ts` 与 `FilePreview.test.tsx` 共 44 项通过，`npm run build` 通过；全量 UI 测试 901/904 通过，3 项失败来自并行会话未完成的 `WorkspaceTrustDialog` 与 i18n 新键，与本改动无关。2026-12-09 在 release 构建中人工点验：PDF 渲染与 WAV 播放均正常（测试文件生成于 `.build/media-check`）。

## 30. v0.1.1 发布（2026-12-07）

- v0.1.1 release workflow `47794749657` 成功：安装包 35,275,637 字节、`.sig` 432 字节、`latest.json` 707 字节。
- 更新端点返回 `version: 0.1.1`；`v0.1.1` tag 已与 `main` 的 `e54d390` 对齐。
- 发布前修复了两处流水线问题：缓存的 `.build/goose` 非空导致 clone 失败、`cargo metadata` 在 Windows 上按 cp1252 解码失败。
- 许可清单已按合并后的依赖重新生成（245 npm、555 crate、267 份去重文本）。

## 31. 前端组件层审查与修订（2026-12-08）

- **SessionList**：工作区菜单与会话菜单从滚动容器内改为视口固定定位并钳制坐标，不再被列表裁剪；悬浮摘要卡同样钳制，窄窗口下不会越界。
- **WorkspaceTree**：切换工作区时用根代际守卫丢弃旧目录的迟到加载结果，避免旧工作区条目混入新树（新增回归测试）。
- **Composer**：附件上限统一为 20，句柄、拖拽/粘贴与 @ 提及三条路径一致。
- **RightPanel / FilePreview**：编辑器有未保存修改时，「返回文件列表」「收起面板」先确认；搜索中的「搜索中…」按模式标记，不再被其它模式的 effect 提前清除；快速输入后立即回车不再打开上一查询的结果；关闭预览后自动退回文件页签；「跳转到行」现在优先于进入文件时的初始行。
- **PermissionDialog**：「本次拒绝 / 始终拒绝」按钮发送各自点击的 `optionId`，不再一律落到第一个 reject 选项。
- **设置页**：配对「停止配对」等待后端结果，失败时保留链接并提示错误；MCP 参数按引号解析/格式化（含空格的参数往返不变形），移除 MCP 服务器前确认；技能锁更新先重新读取技能，删除技能的错误提示不再被刷新清掉，导入文件读取使用函数式更新；扩展开关的忙碌 key 与渲染 key 一致；快照页成功后清除旧错误。
- **未保存草稿**：确认提升到 App：右侧面板内切换文件、从附件/导出/设置目标打开文件、切换或新建工作区时都会先确认。
- **查找**：匹配统计覆盖全部行，命中位于折叠区时自动展开后再定位，不再静默漏掉 500 行之后的内容。
- **预览 iframe**：加 `sandbox="allow-scripts allow-same-origin allow-forms allow-modals"`，阻止本地 dev server 页面导航整个应用、弹窗与下载，同时保留页面正常运行所需能力。
- **验证**：`tsc -b` 与 `npm run build` 通过；UI 全量 152 文件 / 1032 项通过。

## 32. 新功能审查与修订：LSP、技能锁、上下文用量、快照（2026-12-08）

- **LSP 可执行文件解析**：PATH 解析改为先按 `PATHEXT` 找 `.exe/.cmd/.bat`，再接受同名无扩展名文件（仅当扩展名受支持或文件头是 `MZ`）。此前 npm 生成的 `typescript-language-server`（sh 垫片无扩展名）会先被命中，`Command::new` 无法执行，JS/TS 诊断永久静默失效。
- **LSP 超时与资源**：`stdin` 写入新增看门狗——超过总超时 2 秒后终止子进程，卡死的语言服务器不再让 `write_all` 永久阻塞、占住 blocking 线程；未收到任何 `publishDiagnostics` 时返回 unavailable 而不是缓存空结果（避免冷启动超时被记成「0 个问题」300 秒）；同一文件的并发请求在 LspState 里去重，快速切换文件不再并发拉起多个语言服务器。
- **技能锁完整性**：哈希纳入 frontmatter `properties`（allowed-tools、model、hooks 等），并对正文做 `trim` 归一化，消除导入后立即误报「已修改」；锁写入（记录/删除/整体更新）串行化，避免读-改-写交错覆盖；写入锁的 `source` 会去掉 URL 用户名密码、疑似凭据查询参数与 fragment。
- **上下文用量**：切换模型或供应商时清空 `usage` 与 `contextReport`，避免用旧模型的窗口大小计算百分比；`loadContextReport` 在结果返回后校验会话未变，迟到的报告不会写进新会话。
- **快照大文件**：`scan_large_files` 去掉一次性标记，每个回合重新扫描并去重追加，之后新建的 >1 MB 文件不会再进入快照。
- **一次性迁移**：哈希口径加入 frontmatter 属性后，已有 `skills-lock.json` 会显示一次「已修改」，重新点「更新技能锁」即可对齐。
- **2026-12-09 已修复（第 42 节）**：LSP 跨文件变更会清理缓存并由文件大纲强制刷新；技能锁改为扫描技能目录并哈希附属文件内容，不再依赖 sidecar 的 `supporting_files` 列表。
- **验证**：Rust fmt/clippy 通过，287 项测试通过（3 ignored）；UI `tsc -b` 与构建通过，152 文件 / 1035 项测试通过。

## 33. 应用预览空白修复（2026-12-09）

- **现象**：设置 → 应用里点「预览」打开 clock 等应用时 iframe 空白。
- **原因**：预览用 `srcDoc` iframe，`srcdoc` 文档继承主窗口 CSP 的 `script-src 'self'`，应用 HTML 里的内联脚本被拦截，画布无法渲染。
- **修复**：新增 `prepare_app_html` / `release_app_html` 命令，把导出 HTML 写入临时目录并用本地预览服务器（独立令牌 origin，CSP 放行内联脚本）提供，iframe 改用 `src`；浏览器模式仍回退 `srcDoc`。预览关闭时释放令牌。
- **验证**：UI `tsc -b`、构建通过，AppSettings 测试改为断言 `prepare_app_html` 调用、iframe `src` 与关闭释放；Rust 319 项、UI 165 文件 / 1124 项通过。

- **收尾**：预览关闭或设置页卸载时释放令牌，并删除 `%TEMP%\zoder-app-preview` 下的导出 HTML，避免应用内容长期留在临时目录；新增清理测试。

## 34. LSP 诊断强制刷新（2026-12-09）

- **问题**：`lsp_diagnostics` 命中 5 分钟缓存时，手动「刷新大纲」也拿不到新结果，跨文件改动无处强制重查。
- **修复**：命令新增 `force` 参数，`FileOutline` 的手动刷新以 `force=true` 调用，跳过缓存并重新拉起语言服务器；自动刷新仍走缓存。
- **验证**：LSP 12 项、UI 166 文件 / 1135 项测试与构建通过；全量 Rust 测试当前被并行会话未提交的 `terminal.rs` PTY 测试阻塞，与本改动无关。

## 35. 技能集合拉取的 SSRF 加固（2026-12-09）

- **逐跳重定向校验**：`skill_collection.rs` 关闭自动重定向，改为最多 3 次手动跟随；每次 `Location` 都重新校验 scheme、凭据与主机，避免公网 URL 302 到本机或内网。
- **DNS 解析校验**：每次请求前解析目标主机，拒绝解析到回环、私网、链路本地、IPv4-mapped、文档地址与 CGNAT（100.64/10）；IPv6 补充 fc00::/7、fe80::/10。仅校验字面 IP 会被「公网域名解析到 127.0.0.1」绕过。
- **分块限长**：响应改为分块累计读取，超过 1 MB 立即失败；此前没有 Content-Length 的响应会先整段读完再判断。
- **验证**：新增 IPv6、IPv4-mapped、CGNAT 与重定向目标校验测试，`skill_collection` 4 项通过；全量 clippy/测试仍被并行会话未提交的 `terminal.rs` 阻塞。

## 36. 预览 CORS 收紧（2026-12-09）

- **策略**：按选择收紧 HTML 预览服务器的跨源策略——仅对 `text/javascript` 响应放行 `Access-Control-Allow-Origin: *`，因为沙箱页里的 ES module 脚本以 CORS 模式加载，必须放行；HTML、CSS、JSON、文本等其它类型不再带 CORS 头，预览页无法用 `fetch` 读取同目录的配置或密钥文件。
- **代价**：以文件预览方式打开「运行时 fetch 自身 JSON」的本地应用会读取失败；设置 → 应用里的应用预览使用 `allow-same-origin` 沙箱，自身资源仍可正常访问。
- **验证**：新增 JS 放行 / CSS 与 HTML 不放行的断言，`html_preview` 7 项通过；全量 clippy 与 Rust 测试仍被并行会话未提交的 `terminal.rs` 阻塞。

## 37. terminal 合入后的全量验证（2026-12-09）

- 并行会话的 `terminal` 模块提交、工作区干净后，全量门禁恢复：`cargo fmt --check`、clippy `-D warnings` 干净；Rust 330 项（4 ignored）、UI `tsc -b` + 构建 + 167 文件 / 1147 项、e2e 29 项全部通过。
- 未跑完整 `presubmit.ps1`：它需要先关闭正在运行的 Zoder，并包含补丁兼容检查；本轮以等价的分项命令覆盖。

## 38. App 级 items 订阅下移（2026-12-09）

- **问题**：`App` 直接订阅 `items`，流式输出每个 token 都会重渲染整个外壳（会话列表、右栏、设置入口等），即便大部分子树与转录无关。
- **修复**：`ChatPane` 在未传 `items` 时自行订阅 store 并对数组做 `useDeferredValue`，同时派生最后一条用户消息与输入历史；`RightDock` 的变更面板与 `StatusBar` 的上下文估算同样改为按需订阅。`App` 不再订阅转录，导出时从 `useAppStore.getState()` 取快照；删除已无引用的 `transcriptView` 辅助与其测试。
- **行为**：会话切换仍靠 `ChatPane` 的 key 重挂载，不会显示上一会话内容；@ 提及与导出逻辑不变。
- **验证**：`tsc -b`、构建通过，全量 166 文件 / 1157 项通过（中途两项失败来自并行会话半成品，重跑后通过）。

## 39. 终端输入边界（2026-12-09）

- **锁内写管道**：`terminal_input` 原来在持有终端状态锁时调用 `WriteFile`；子进程停止读取时管道写满，`stop`/`resize` 会一起卡在同一把锁上。现在用 `DuplicateHandle` 复制输入句柄、释放锁后再写，关闭终端的并发操作不再被阻塞。
- **输入上限**：单次输入限制 64 KB；前端 xterm 的 `onData` 按 8K 字符分片顺序调用，大段粘贴既不会触发上限，也不会长期占住管道。
- **验证**：terminal 9 项、TerminalPanel 6 项（含分片测试）通过；Rust 330 项、UI 166 文件 / 1158 项与构建通过。

## 40. Git 面板命令移到阻塞线程（2026-12-09）

- **主线程阻塞**：`workspace_git_status`、`git_log`、`git_diff`、`git_branches`、`git_worktrees`、`git_checkout` 原为同步 Tauri 命令，在仓库很大时会把整个 UI 卡住。现在改为 `spawn_blocking` 上的 async 命令，前端调用参数不变。
- **git 子进程**：`run_git` 追加 `GIT_TERMINAL_PROMPT=0`，避免异常情况下等待终端输入而挂住。
- **验证**：workspace 34 项、Rust 全量 330 项（4 ignored）、fmt/clippy 干净；UI 未改动。

## 41. 原子写临时文件唯一化（2026-12-09）

- **竞态**：`fsutil::atomic_write` 的临时文件名原为 `{name}.{pid}.tmp`；同一进程的两个线程同时对同一路径原子写会落到同一个临时文件，内容互相覆盖或交错，重命名后可能留下损坏文件（配置、草稿、会话快照都走这条路）。
- **修复**：每次调用使用独立随机后缀，成功或失败后都清理临时文件；新增两线程各写 20 次的并发测试，断言最终内容完整且不残留 `.tmp`。
- **顺带审查**：`app_store`（文件名白名单、JSON 校验、1–4 MB 上限）、`recipe_sources`（对象校验、1 MB 上限）、`skill_files`（SKILL.md 校验、canonical 包含、跳过符号链接、深度/数量/总大小上限）未发现实质问题。
- **验证**：fsutil 2 项、Rust 全量 335 项（4 ignored）、fmt/clippy 干净；UI 未改动。

## 42. LSP 跨文件刷新与技能附属文件校验（2026-12-09）

- **LSP 跨文件失效**：新增 `lsp_invalidate_cache`，`App` 在 `workspace-changed` 含任意受支持源文件（或空 payload 全量刷新）时防抖 300ms 清空诊断缓存；`FileOutline` 在非当前源文件变化时置 `force` 并单独刷新诊断，不再依赖手动「刷新大纲」。
- **技能附属文件内容**：新增 Tauri 命令 `skill_supporting_digests`，以 `SKILL.md` 为根递归计算附属文件 SHA-256，跳过嵌套技能、符号链接与 `.git` 等目录，限制 500 文件 / 64 MB；`skillHash` 将摘要纳入锁哈希，附属文件内容变化会触发「已修改」。
- **验证**：skill_files 3 项、LSP 缓存 1 项、FileOutline 跨文件刷新 1 项、skillsLock 摘要 1 项通过；Rust 全量 335 项（4 ignored）、clippy/fmt 干净；UI 166 文件 / 1160 项与构建通过。

## 43. 代理列表与 OAuth 日志尾部（2026-12-09）

- **代理定义上限**：`.claude/agents` 下每个 `.md` 现在限制 256 KB、一次最多收集 500 个；此前仓库里放一个超大或大量 agent 文件会在列出时整体读入内存。
- **OAuth 日志 tail**：改为读字节并按实际读取量推进 `offset`，用 lossy 解码，单次最多 1 MB。原来按字符串读，分块恰好截断多字节字符时读取失败会永远重读同一段。
- **顺带审查**：`notify`（先脱敏再截断）、`query`（百分号解码边界）未发现问题。
- **验证**：claude_agents 5 项、sidecar_events 3 项、Rust 全量 336 项、fmt/clippy 干净；UI 未改动。

## 44. 工作区信任路径归一化（2026-12-09）

- **回退路径保留 `..`**：`normalize_key` 在 `canonicalize` 失败时退回 `std::path::absolute`，会保留 `..`。形如 `C:\repo\..\other` 的路径在组件前缀比较中会命中可信的 `C:\repo`，可能借用不该有的信任。
- **修复**：回退分支增加词法折叠（去掉 `.`、按需消费 `..`），不再依赖文件系统；新增“回退键折叠父目录后仍能正确匹配”的测试。
- **其余审查**：最长前缀匹配、大小写归一、verbatim 前缀与尾分隔符、损坏注册表备份后重写、进程内写锁均未发现问题；`matching_root` 已有 `allow(dead_code)` 说明。
- **验证**：workspace_trust 10 项、Rust 全量 337 项（4 ignored）、fmt/clippy 干净；UI 未改动。

## 45. 句柄相对重命名与删除（2026-12-09）

- **重命名**：改走 `NtSetInformationFile(FileRenameInformation)`，源对象以 `DELETE | FILE_FLAG_OPEN_REPARSE_POINT` 打开，目标父目录先由 `open_dir_guard` 钉住，再以 `FILE_ADD_FILE | FILE_TRAVERSE` 句柄作为 `RootDirectory`。目标目录在检查与改名之间不能被替换；`SetFileInformationByHandle` 不支持非空 `RootDirectory`，因此必须用 NT API。
- **删除文件/链接**：以 `DELETE | FILE_FLAG_OPEN_REPARSE_POINT` 打开对象句柄，`FileDispositionInfo` 标记删除后关闭，删除的是已打开的对象而不是重新解析的路径；符号链接与 junction 只删除链接本身。
- **删除目录**：逐层钉住目录后再枚举，子项递归删除；reparse point 走链接删除，不进入目标。非 Windows 分支保持原有 `fs` 实现。
- **验证**：新增跨目录文件/目录重命名与“删除含 junction 的目录不触碰目标”测试；workspace 38 项、Rust 全量 339 项（4 ignored）、fmt/clippy 干净；UI 未改动。

## 46. 密钥 broker 连接上限（2026-12-09）

- **无上限线程**：`SecretBroker` 每接受一个连接就起一个线程，本机任意进程都能堆积线程与 3 秒读超时连接。现在最多 16 个并发连接，超出直接回 503，线程结束归还计数。
- **验证**：secret_broker 5 项、Rust 全量 339 项通过，fmt 干净。clippy 本轮被正在运行的 debug 版应用占用 `target/debug` 侧车文件而阻塞（tauri-build 无法替换被锁定的二进制），与本改动无关。

## 47. 审计后新增功能复查：归档、分支与工作区身份（2026-12-09）

- **分支菜单被裁剪**：`SessionBranchChip` 的下拉菜单用 `absolute` 渲染在 `overflow-y-auto` 的会话列表里，靠下的会话展开时菜单会被裁掉。改为视口固定定位并夹取坐标，新增全屏遮罩关闭与 Escape 关闭（与 SessionList 菜单一致）。
- **工作区身份键不完整**：`canonicalWorkspaceKey` 已统一分隔符与大小写，但未去掉尾分隔符；`zoder.lastSessions` 仍按 `normalizeWorkspacePath` 存储，`C:\Work`、`c:\work\` 会被当成两个工作区，导致「上次打开的会话」丢失。现在键统一走 canonical 形式（尾分隔符折叠），读取时把旧键迁移到新键。
- **项目查找区分大小写**：`projectForPath` 仍用 `normalizeWorkspacePath` 比较，同一目录以不同大小写出现时会重复创建项目；改用 `canonicalWorkspaceKey`。
- **打开归档会话不关面板**：归档管理里点「打开」后会话在模态框背后加载，面板仍停留在最上层；现在选择后立即关闭面板。
- **HTML 导出上限按字符而非字节**：`sessionToHtml` 的 5 MB 上限用 `string.length` 比较，中文内容最多可到上限的三倍字节数；改为 `TextEncoder` 计算 UTF-8 字节。
- **验证**：SessionBranchChip、ArchiveManager、projects、workspace、exportHtml 定向测试 32 项通过；随后 `tsc -b`、UI 全量 173 文件 / 1235 项与构建均通过。

## 48. 审计后新增功能复查：语音输入与多标签终端（2026-12-09）

- **录音跨会话泄漏**：切换会话时 `App` 不会停止正在进行的录音，麦克风会一直开到用户再次点击，录音结果也因会话不符被静默丢弃。现在会话变化即停止并丢弃当前录音；`startDictation` 返回前若会话已切换，同样停止新开的录音，不再留下无主麦克风流。
- **终端上限检查晚于启动**：`terminal_start` 先拉起 ConPTY 再在插入时检查 8 个上限，达到上限时仍会创建并立即杀掉一个进程；改为启动前先检查，插入时保留二次校验。`terminal_restart` 对未知 id 的插入也补上上限检查。
- **顺带审查**：`voice.rs` 的 base URL / 模型校验、密钥写入凭据管理器与 ACL、`dictation.ts` 的录音停止与轨道释放未发现实质问题；sidecar 对 base64 解码后的音频有 50 MB 上限。
- **验证**：`cargo fmt --check`、clippy `-D warnings`、Rust 全量 349 项（4 ignored）、UI `tsc -b`、全量 173 文件 / 1235 项与构建均通过。录音停止逻辑没有单元测试覆盖，本轮未在真实麦克风上人工点验。

## 49. 终端切换快照与实时输出的竞态（2026-12-09）

- **重复写入**：切换标签时先 `reset` 再异步取 `terminal_snapshot`；这段时间到达的 `terminal://output` 会直接写入终端，而快照（在读取后生成）又包含同一批字节，导致这段输出被写两次。
- **修复**：回放期间把实时输出按标签缓冲，快照写入后再补写；快照、补写都校验回放令牌、活动标签和终端实例，卸载或快速切换时不会写已销毁的 xterm。
- **已知边界**：快照读取前已发出、但在缓冲窗口内到达的事件仍可能在快照和补写中各出现一次。没有引入字节序号，是为了避免把重复的提示符误判成重叠而丢弃真实输出；后续若改为每标签独立 xterm 实例可彻底消除。
- **验证**：TerminalPanel 12 项（新增缓冲顺序测试）、UI 全量 173 文件 / 1238 项、`tsc -b` 与构建通过。

## 50. 剩余模块复查（2026-12-09）

审计清单已无可修代码项，本轮对其余未单独成节的模块做只读复查，未发现需要修改的问题：

- **local_control**：仅绑定 `127.0.0.1` 随机端口；令牌文件放在应用数据目录、发现文件不含令牌；16 连接上限、16 KB 请求头 / 1 MB 请求体上限、5 秒读超时；常量时间比较令牌，拒绝携带 `Origin` 的请求（挡住浏览器 CSRF）；只读模式与能力分组在分发前校验；事件日志先脱敏再限 4 KB。
- **updater / update.ts**：端点写死为仓库 latest 与 preview 资产，签名校验由 updater 插件按 `tauri.conf.json` 公钥完成；debug 构建拒绝更新；检查失败回退 GitHub API 只提供跳转链接（`installable: false`）。
- **image_cache / image_preview / workspace 图片读取**：LRU 上限 32 MB；源文件 20 MB 上限；解码前按像素数（40 MP）拒绝，解码线程串行且响应取消。
- **session_db**：截断修复、WAL 备份与回收策略沿用了此前 P1-6 的修复，本轮未发现新问题。
- **attachments / symbol_index / CommandPalette**：附件大小上限、提及文本截断、符号索引 5000 文件 / 512 KB / 签名 200 字符上限均在位；命令面板键盘路径无越界写入。
- **端到端**：`npm run test:e2e` 29 项通过（构建自当前工作区，包含并行会话未提交的输入建议改动）。
- **结论**：剩余项仍只有外部/决策类（代码签名、libclang、ACP 查询串兼容），见第 14 节。
