# 审计报告：apps/desktop/src-tauri/src（Rust 主进程）

> **状态：已过期（2026-12-10 标注）。** 本报告记录的是 2026-12 初的代码快照，此后多项结论已不再成立：`tauri.conf.json` 已配置严格 CSP（不再是 `"csp": null`），ACP 已改用 `Sec-WebSocket-Protocol` ticket 鉴权，工作区路径与终端环境也新增了校验。行号与部分证据仅供历史参考，请以最新代码与 [`docs/audit/full-repo-audit-2026-12-09.md`](audit/full-repo-audit-2026-12-09.md) 为准。
>
> 范围：goose.rs、secrets.rs、main.rs、bootstrap.rs、engine_settings.rs、notify.rs，并交叉核对 platform.rs / capabilities / tauri.conf.json / Cargo.toml / ui/src/acp/connection.ts。
> 方式：只读审计，逐行引用原文为证据。只报告有代码证据的问题。

---

## 高

### H1. ACP 鉴权令牌以明文经 Tauri IPC + WebSocket 查询串下发，且 CSP 关闭
- 证据
  - `bootstrap.rs:17-19`
    ```rust
    acp_url: format!("ws://127.0.0.1:{}/acp", state.port),
    token: state.token.clone(),
    cwd: state.cwd.clone(),
    ```
  - `ui/src/acp/connection.ts:168` → `const url = `${options.acpUrl}?token=${encodeURIComponent(options.token)}`;`（untrusted scheme `ws://`，明文）
  - `tauri.conf.json:20` → `"csp": null`
  - `capabilities/default.json:6` → `"permissions": ["core:default"]`
- 影响：令牌进入 JS 堆、DOM/网络栈、代理日志、`?token=` 查询串可进历史/日志；任何对 `core:default` 之外的 XSS/依赖被投毒都能直接 `invoke("bootstrap")` 拿到 64 位密钥并通过 WebSocket 完全控制 agent（可执行 shell 工具）。CSP 为 null 放大了 XSS 后果。
- 建议：①`bootstrap` 不再返回明文 token，改为只返回 port，由主进程直接用令牌发起/代理 ACP，或令牌单次性（首次连接后作废）；②令牌改走自定义头或 `Sec-WebSocket-Protocol` 而非查询串；③restore 一个严格 CSP（`default-src 'self'; connect-src ws://127.0.0.1:*`），并把 `bootstrap` 等敏感命令改为仅受信窗口可调。

### H2. 端口「先释放再绑定」竞态（TOCTOU），且重启复用同一端口
- 证据
  - `goose.rs:25-28`
    ```rust
    pub fn allocate_port() -> io::Result<u16> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        Ok(listener.local_addr()?.port())
    }
    ```
  - `main.rs:80-95`：拿到 `port` 后调用 `spawn_goose` 再 `wait_for_ready_sidecar`；`listener` 在第 28 行即被 drop。
  - `bootstrap.rs:75`：重启时 `spawn_goose(&state.home, state.port, ...)` 复用旧端口；`wait_for_ready_sidecar` 只做 `TcpStream::connect_timeout`（`goose.rs:149`），只要端口有**任何**进程监听就返回 true。
- 影响：①alloc 与 subprocess bind 之间端口可能被其它进程占用，sidecar 启动失败；②重启时旧进程尚未完全释放端口 / 端口被第三方进程抢占，`wait_for_ready_sidecar` 误判「就绪」（连上的不是 sidecar），随后 bootstrap 下发指向陌生端口的 token。
- 建议：①子进程侧用 `--port 0` 或让其自己 bind 后回报端口（读日志/pid 通道）；②就绪探测至少校验一次 HTTP/WS 握手带上 secret-key 成功（`GET /health` + Authorization），而非裸 TCP connect；③重启失败时重新 `allocate_port` 而非固定 `state.port`。
- 状态（2026-12-06 已修复）：sidecar 统一以 `--port 0` 启动；主进程通过 `GetExtendedTcpTable(TCP_TABLE_OWNER_PID_LISTENER)` 按子进程 PID 枚举其 IPv4 监听端口，对每个端口执行带 `X-Secret-Key` 的 `GET /ready`，仅接受返回 200 的端口。`allocate_port`/固定端口复用已删除，启动与重启都走同一条 `wait_for_discovered_sidecar` 路径。

### H3. ACP 凭证的「来源校验」缺失：只信任 TCP 端口，不校验对端身份；且 sidecar 监听口径依赖独立二进制
- 证据
  - `bootstrap.rs:17` → `ws://127.0.0.1:{}/acp`（无 TLS、无 mTLS，仅查询串令牌）
  - `goose.rs:183-193`：`serve --host 127.0.0.1 --port …` + `GOOSE_SERVER__SECRET_KEY=token`，令牌只通过环境变量传给子进程
  - `goose.rs:149` → `TcpStream::connect_timeout(&address, …).is_ok()`（不验证对端）
- 影响：任何本机其它用户/进程若先绑定该端口，客户端会带着令牌连到恶意服务，或恶意本地服务可冒充 sidecar 劫持会话；「来源校验」完全不在本仓（依赖侧车实现），审计面未覆盖、无回归约束。
- 建议：①统一就绪校验与首帧校验（服务端必须回显 challenge / 校验 secret-key 并返回签名）；②在仓库内加一个契约测试断言 `connection.ts` 携带了正确头且收到的首帧版本匹配；③文档化「sidecar 契约」（Host 头、Origin 校验、secret-key 校验）并纳入 CI。

### H4. `ensure_single_instance` 失败即 `return`，跳过所有清理逻辑（stale sidecar/pid 文件不处理）
- 证据
  - `main.rs:138-140`
    ```rust
    if !platform::ensure_single_instance() {
        return;
    }
    ```
  - `platform.rs:48-56`：`CreateMutexW` 失败（`handle.is_null()`）时**返回 true**（放行），存在性检查仅基于 `ERROR_ALREADY_EXISTS`。
- 影响：第二个实例直接退出，不读 pid 文件、不清理上一实例可能留下的僵尸 sidecar；同时 mutex 创建失败时放行 → 多实例并发跑 `initialize_backend`，`kill_stale_sidecar` 会互杀对方 sidecar，`goose-sidecar.pid` 互相覆盖。
- 建议：①`CreateMutexW` 失败应视为失败（返回 false 并提示）；②第二实例退出前至少 `data_root()` + `platform::clear_sidecar_pid` 的防护，或改为向首实例发唤醒 IPC；③对 pid 文件加文件锁（`LockFileEx`）以防两个实例同写。

### H5. `save_engine_setting` 读失败被吞成空串 → 覆盖整份 config.yaml，且按前缀过滤会误删键
- 证据
  - `engine_settings.rs:86` → `let content = std::fs::read_to_string(&path).unwrap_or_default();`
  - `engine_settings.rs:89-93`
    ```rust
    let mut lines: Vec<String> = content
        .lines()
        .filter(|line| !line.trim_start().starts_with(&prefix))
    ```
- 影响：①文件被锁/权限错误时静默得到 `""`，随后写回只剩一行，**用户 config.yaml 中所有其它键（providers/extensions/CONTEXT_FILE_NAMES）被清空**；②`starts_with("GOOSE_CONTEXT_LIMIT:")` 也会删掉以该键为前缀的注释/其它键；③`engine_settings.rs:97-98` 用 `"\n"` 重组会丢失原 CRLF 与注释体例。
- 建议：①读失败返回 `Err`，绝不 `unwrap_or_default()`；②用带锁的 `read-modify-write` 并用真实 YAML 解析器改写而非行前缀过滤；③写回保留原换行风格并备份 `.bak`。

---

## 中

### M1. 密钥迁移把纯文本密码留在旧服务名下（删除失败不报错），且错误被 `.ok()?` 吞掉
- 证据
  - `secrets.rs:26-36`
    ```rust
    let entry = raw_entry(SERVICE, account).ok()?;
    if let Ok(password) = entry.get_password() { return Some(password); }
    let legacy = raw_entry(LEGACY_SERVICE, account).ok()?;
    let password = legacy.get_password().ok()?;
    let _ = entry.set_password(&password);
    ```
- 影响：①旧 `rustcode` 服务条目永不删除，明文/加密切口长期双份留存；②`get_password` 的任何错误（包括「凭据管理器被锁」「拒绝访问」）都被当作「不存在」→ 表现为「没有密钥」，用户无法区分「没设置」和「读失败」；③`let _ = entry.set_password` 吞掉迁移写失败。
- 建议：显式区分 `Error::NoEntry` 与其它错误并上抛；迁移成功后 `legacy.delete_credential()`；`set_password` 失败至少 log。

### M2. 密钥可能进入子进程环境并随 `env_var` 泄漏到 sidecar 拉起的 shell 工具
- 证据
  - `secrets.rs:80-85` → `all_provider_env_keys()` 收集**全部**供应商密钥
  - `goose.rs:205-207`
    ```rust
    for (env_var, key) in keys { command.env(env_var, key); }
    ```
- 影响：6 个供应商密钥全部注入 sidecar 进程环境；agent 通过 shell 工具执行的命令默认继承环境，任何子进程/日志/`set`/崩溃转储都可能带上密钥；用户只配了一个供应商，却泄漏了其它无关密钥。令牌本身也在环境（`goose.rs:193`）。
- 建议：只注入当前激活供应商的密钥；或改用 sidecar 自身读取（不落环境），至少在子进程启动时对 shell 子进程清空这些变量；对 `GOOSE_SERVER__SECRET_KEY` 同理。

### M3. `main()` 用 `expect` 构建失败即 panic；`setup` 的错误路径同样以 `Err` 终止
- 证据
  - `main.rs:199-200` → `.build(tauri::generate_context!()).expect("error while building Zoder")`
  - `main.rs:148-151` → 初始化失败 `return Err(...)`
- 影响：构建/初始化失败只给出 panic 消息（release 下 `windows_subsystem="windows"` 无控制台，见 `main.rs:1`），用户看不到原因；且 `main.rs:1` 的 `windows_subsystem` 仅对 Windows 生效。
- 建议：`.build()` 的 `Err` 转 `platform::show_error_dialog` 后优雅退出；初始化失败路径在弹框后移除 `GooseState`/Job（见 M5）。

### M4. spawn 失败重试无退避、无状态清理；`Err` 分支不 sleep，可能 3 次瞬时失败
- 证据
  - `main.rs:79`

    ```rust
    for _ in 0..3 {
    ```
  - `main.rs:109-111`（`Err(error) => { last_error = ...; }` 直接进入下一轮）
  - `bootstrap.rs:77-80` 同样直接 `continue`
- 影响：二进制缺失/被杀毒软件瞬时锁定时无退避，快速耗尽重试；`spawn_goose` 返回 `Err` 前已创建日志文件句柄，虽随 drop 释放但无显式关闭确认。
- 建议：引入指数退避（200ms→800ms），`Err` 时记录 `error.kind()`；对 `ZODER_GOOSE_BIN` 指定的路径先 `exists()` 校验并输出清晰错误。

### M5. 重启与退出竞态：多个 `restart_backend` 可并发；退出只置 flag 不互斥，可能泄漏新 sidecar 之外的进程
- 证据
  - `bootstrap.rs:39` → `pub async fn restart_backend(...)`（无进程级互斥；async 命令可在主线程/线程池并发进入）
  - `bootstrap.rs:89-101`：abort 检查在 spawn 与 readiness 之间，但 `state.exiting` 置位（`main.rs:204-206`）与 `spawn_goose` 之间存在窗口；
  - `main.rs:207-212` 退出时 `take()` 后 `kill()`，但若 `restart_backend` 已 spawn 但尚未把 child 放回 `state.child`（`bootstrap.rs:112-116`），退出分支看不到它。
- 影响：并发重启会产生多个孤儿 sidecar（仅靠 pid 文件兜底，而 pid 文件只记录最后一次 `record_sidecar_pid`）；退出窗口内的新 child 可能残留直到 Job 关闭（依赖 `keep_sidecar_alive_with_app` 成功）。
- 建议：`restart_backend` 用 `tokio::sync::Mutex` 或 `AtomicBool` 做单飞（single-flight）；spawn 后立即 `record_sidecar_pid` 再检查 `exiting`（当前顺序在 `bootstrap.rs:82` 已是），并把 `exiting` 检查上移到 `spawn_goose` 内部或用 `CancellationToken`。

### M6. `wait_for_ready_sidecar` 超时后直接 kill，但 `main` 已通过 `pid_file` 记录；失败后 pid 文件未清理
- 证据
  - `main.rs:89-107`：`record_sidecar_pid` 成功后，若 `wait_for_ready_sidecar` 失败则 `kill()` + `wait()`，但**未** `clear_sidecar_pid`（对比 `bootstrap.rs:46` 的 `abort_restart` 会清）。
- 影响：3 次都未就绪时 `started=None`，`main.rs:114` 返回 `Err`，pid 文件仍残留指向已死 PID → 下次启动 `kill_stale_sidecar` 可能因 PID 复用误杀（虽有 `image_matches` 缓解，但路径为相对时仅比对文件名，见 L2）。
- 建议：失败分支加 `platform::clear_sidecar_pid(&pid_file)`。

### M7. 跨平台：核心能力仅 Windows 实现，其它平台「静默降级」但依赖仍硬绑 windows
- 证据
  - `Cargo.toml:20` → `keyring = { version = "3", features = ["windows-native"] }`（**非 Windows 目标下无可用 store**，且未 `cfg` 保护）
  - `platform.rs:207-256` `fallback`：`ensure_single_instance → true`、`kill_stale_sidecar` 仅删文件、`keep_sidecar_alive_with_app → None`
  - `main.rs:1` → `windows_subsystem` 仅 Windows
  - `goose.rs:200-213` → `#[cfg(windows)]` 才设 `GOOSE_SHELL=powershell` 与 `CREATE_NO_WINDOW`
- 影响：在非 Windows 上构建会因 `windows-native` feature 失败或不支持的 keyring；即便构建，多实例、僵尸 sidecar 清理、退出保活全部失效（`None` job），而 UI 仍会呈现「可用」。
- 建议：明确声明 Windows-only（`[target.'cfg(not(windows))'.dependencies.keyring] = { features = ["linux-native"] }` 或直接拒绝构建）；fallback 至少实现 flock 单例与 pid 文件 kill。

### M8. `data_root` 迁移失败时静默回退旧目录，且 `Err(_) if legacy.is_dir()` 分支会永久锁死在旧目录
- 证据
  - `main.rs:25-31`
    ```rust
    if !root.exists() && legacy.is_dir() {
        match std::fs::rename(&legacy, &root) {
            Err(_) if legacy.is_dir() => return Ok(legacy),
    ```
- 影响：任何 rename 失败（文件被占用）都永久使用 `RustCode` 目录；用户永远无法迁移到新目录，且诊断面板 `main.rs:137` 的 `data_dir` 与实际不一致；上层逻辑（`prepare_goose_home`）路径依赖 `root`，两处不同调用可能落不同目录。
- 建议：rename 失败时记录并提示「将在旧目录运行」，提供一次性迁移 UI/命令；不要静默 `Ok(legacy)`。

### M9. `app_diagnostics` / `bootstrap` 暴露本机路径与令牌，CSP 关闭下无访问控制（越权面）
- 证据
  - `bootstrap.rs:133-144` → `goose_home`、`sidecar_log`、`data_dir` 全量路径
  - `notify.rs:27-31` → `set_window_title(app, title: String)` 无长度/内容校验（前端可任意设置标题）
- 影响：攻击面/信息泄露；`notify_turn_done` 的 `body` 直接来自前端（`notify.rs:13`），可被用于伪造系统通知（钓鱼），且错误被 `request_user_attention` 二次吞掉（`notify.rs:20` `let _ =`）。
- 建议：限制诊断输出到白名单字段；通知内容做长度截断并标注来源；对命令做 capability 收紧（见 H1）。

---

## 低

### L1. 无意义的 `expect` 埋点：每轮启动解析常量 JSON 即 panic 路径
- 证据：`goose.rs:77` `serde_json::from_str(defaults).expect("provider preset is valid JSON")`；`goose.rs:509`、`goose.rs:516-518` 同类 `expect`（`"capability defaults have models"`）。
- 影响：常量被误改时崩在启动路径，但错误信息不含文件名；`write_provider_preset` 的 `expect` 在 hot path（每次启动 × 6 个 provider）。
- 建议：改为 `const` 编译期校验或 `unwrap_or_default` + 启动日志，不在热路径 `expect`。

### L2. `image_matches` 相对路径仅比对文件名 → PID 复用误杀
- 证据：`platform.rs:102-111`
  ```rust
  let expected_name = expected.file_name()...;
  image_name.eq_ignore_ascii_case(expected_name) || image_name.eq_ignore_ascii_case(&format!("{expected_name}.exe"))
  ```
  `goose.rs:135` 回退 `PathBuf::from("goose")` 即触发该分支。
- 影响：无法解析到绝对路径时（PATH 查找的 goose），pid 文件记录的预期为相对名，PID 被复用到另一个 `goose.exe` 会误杀无关进程。
- 建议：回退路径应在 `resolve_goose_binary` 时解析为绝对路径（`which`/`GetModuleFileName`）；无绝对路径时不杀只清 pid 文件。

### L3. 重复代码：两份文件重组/原子替换逻辑
- 证据：`engine_settings.rs:99-104` 与 `platform.rs:156-163` 各写了一遍 `with_extension("tmp")` / `remove + rename + copy 回退`；`main.rs:89-93` 与 `bootstrap.rs:82-88` 的 `record_sidecar_pid → kill/wait → continue` 结构重复。
- 影响：任一处修复（如加 `fs::File::sync_all`）另一处漏改。
- 建议：抽 `fsutil::atomic_write(path, bytes)` 与 `spawn_tracked_sidecar()` 公共函数。

### L4. `write_provider_preset` / `write_capabilities` 读失败静默 `Ok(())`，与 H5 同类「错误被吞」
- 证据：`goose.rs:70-75`（`let Ok(text)=... else { return Ok(()) }`）、`goose.rs:502-507`。
- 影响：配置损坏（非法 JSON）时不报告，`prepare_goose_home` 返回成功，sidecar 以坏配置启动，排查只能看日志。
- 建议：返回 `Err`（或至少 `eprintln!` 并备份损坏文件）。

### L5. `save_engine_setting` 的 `temp` 命名固定，崩溃后残留 `.yaml.tmp` 无清理
- 证据：`engine_settings.rs:99` `path.with_extension("yaml.tmp")`；`platform.rs:137` `format!("{}.tmp", pid_file.display())`（启动时会清 `.tmp`，但 engine_settings 无对应清理）。
- 影响：写失败残留临时文件；同目录并发写会互相覆盖同一 `.tmp`。
- 建议：临时名带 pid/随机后缀；启动时清理。

### L6. 环境变量未校验路径 / shell 注入面
- 证据：`goose.rs:115-117` `std::env::var("ZODER_GOOSE_BIN")` 直接当可执行路径；`goose.rs:201-203` `GOOSE_SHELL` 可被用户环境覆盖为任意 shell。
- 影响：如果环境被污染（低风险，本地场景），会启动任意二进制并携带全部密钥环境变量。
- 建议：`ZODER_GOOSE_BIN` 仅在 debug 构建或显式开启时生效，并校验 `is_file()`；`GOOSE_SHELL` 白名单。

### L7. `generate_token` 用 `rand::random()` 而非 CSPRNG 显式声明（低）
- 证据：`goose.rs:30-33`
  ```rust
  let bytes: [u8; 32] = rand::random();
  ```
- 影响：`rand 0.9` 的 `thread_rng` 为 CSPRNG，当前实现**大概率安全**，但代码未显式用 `rand::rngs::OsRng`，未来换 feature / 改成 `StdRng` 可能退化。
- 建议：显式 `OsRng::fill` 并注释「必须 CSPRNG」。

---

## 汇总（按严重度）
- 高：H1 ACP 令牌明文下发 + CSP 关闭；H2 端口 TOCTOU / 重启复用端口（已修复）；H3 来源/对端校验缺失；H4 单实例失败跳过清理；H5 `save_engine_setting` 吞错误覆盖 config.yaml
- 中：M1 旧密钥不删且读错被吞；M2 全部密钥注入子进程环境；M3 `expect`/`Err` 退出无对话框；M4 重试无退避；M5 重启并发/退出竞态；M6 失败后 pid 文件残留；M7 仅 Windows、fallback 静默降级；M8 data_root 永久回退；M9 诊断/通知越权面
- 低：L1 热路径 `expect`；L2 相对路径 PID 复用误杀；L3 重复代码；L4 配置读失败被吞；L5 临时文件残留；L6 环境变量注入；L7 CSPRNG 未显式声明
