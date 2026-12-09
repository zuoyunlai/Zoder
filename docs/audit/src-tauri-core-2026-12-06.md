# Zoder 桌面端 src-tauri Rust 代码审计报告

- 范围：`apps/desktop/src-tauri/src/workspace.rs`(1068)、`workspace_watch.rs`(373)、`platform.rs`(392)、`session_db.rs`(401)、`provider_models.rs`(456)、`hooks_info.rs`(448)、`pairing.rs`(748)
- 方式：只读静态审计（未修改任何文件）
- 结论：**发现 1 个高危**（写操作 TOCTOU 逃逸工作区）、**7 个中危**、**8 个低危**

> 说明：本文按轮次保留审计历史；各轮的“仍未完成”是当时快照。最新状态见《全仓审计》第 14 节及后续修复章节。

---

## 一、高危

### H1 写类操作存在 TOCTOU：符号链接/目录联接可把写入、重命名、删除逃逸出工作区
`resolve_for_write` 只对**已存在的父目录**做 `canonicalize()`，对最终目标文件用 `parent.join(file_name)` 拼接，不做任何解析；而真正的写入/重命名发生在校验之后，中间窗口内存在的链接不会被识别。

证据一：只校验父目录，最终目标原样拼接（`workspace.rs:245-251`）
```rust
let parent = if parent.as_os_str().is_empty() {
    root.clone()
} else {
    resolve_within(&root, &parent.to_string_lossy())?
};
let target = parent.join(file_name);
```

证据二：符号链接判断只覆盖"最终组件"，父组件为链接、或目标文件不存在时形同虚设（`workspace.rs:308-331`）
```rust
fn write_text_file(root: &Path, relative: &str, content: &str) -> io::Result<()> {
    let path = resolve_for_write(root, relative)?;
    // `fs::write` follows a symlink in the final component, ...
    if std::fs::symlink_metadata(&path)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "目标是符号链接"));
    }
    ...
    std::fs::write(path, content)          // 第 330 行：普通 write，跟随链接且不原子
}
```

证据三：删除/重命名以 `canonicalize` 后的路径为目标，但校验与操作之间无锁可被替换（`workspace.rs:356-361`、`workspace.rs:373-375`）
```rust
let source = resolve_within(root, from)?;   // canonicalize
let target = resolve_for_write(root, to)?;
...
std::fs::rename(source, &target)?;          // 窗口期内 source 可被替换为链接/junction
...
if std::fs::symlink_metadata(&target)?.is_dir() {
    std::fs::remove_dir_all(target)
```

**影响**：在 Windows 上，攻击者（或任何 AI 代理执行的命令/拉取的仓库内容、不信任的配置文件）可先在 `root/sub` 放置目录联接（`mklink /J`）指向 `C:\Users\...\.ssh`，随后 `fs::write`/`rename`/`remove_dir_all` 会真实作用于工作区外的路径；同理，对已存在但在 `create_entry` 检查（`workspace.rs:335` `path.exists()`）与 `OpenOptions::create_new(true)`（`workspace.rs:341-344`）之间新建的链接，会写入目标。工作区本身就是"不可信内容"的容器，边界必须做实。

**修复建议**（按优先级）：
1. 写入改为"打开一次、校验一次、写入同一句柄"：`OpenOptions::new().write(true).create(true).truncate(false).open(&path)` 后，用 `GetFinalPathNameByHandleW` 取真实最终路径，`starts_with(root)` 再 `set_len(0)`+`write_all`+`sync_all`；打开时加 `FILE_FLAG_OPEN_REPARSE_POINT` 防止跟随。
2. `rename_entry`/`delete_entry` 对源路径同样用句柄取最终路径校验；删除时若 `GetFileAttributesW` 含 `FILE_ATTRIBUTE_REPARSE_POINT` 则拒绝或仅删除链接本身。
3. 每次命令调用中对 root 只需 `canonicalize` 一次，之后所有比较都用同一个 canonical root（避免 `\\?\` 与普通路径形式不一致导致 `starts_with` 误判，见 L1）。

---

## 二、中危

### M1 文件监听无上限的事件风暴与线程/句柄失控（`workspace_watch.rs`）
证据一：每条连接/每个变化都可能触发全量刷新，且只在 `sleep(150ms)` 后发送，无合并窗口上限（`workspace_watch.rs:267-271`）
```rust
std::thread::sleep(std::time::Duration::from_millis(150));
if stop.load(Ordering::Relaxed) {
    break;
}
on_change();
```
证据二：`interesting_batch` 只要有一个"有趣"文件就整体放行（`workspace_watch.rs:144-146`），大量小文件写入时每个日志批都触发 `workspace-changed`，前端刷新树 → 再次大量 `list_dir`。
证据三：被替换的监听线程句柄被丢弃（`workspace_watch.rs:44`）
```rust
let (flag, _handle) = watch(root, move || { ... });
```
证据四：非 Windows 下 `run_watch` 为空函数，但 `watch()` 仍然 spawn 线程（`workspace_watch.rs:59-60` 与 `workspace_watch.rs:21-28`），`watch_workspace` 在 Linux/macOS 上静默失败但返回 `Ok(())`。

**影响**：`cargo build`、`npm install`、ls 大目录时可能出现每秒 5~7 次全工作区目录扫描；快速切换工作区（或拖拽）时旧线程只能靠 250ms 轮询退出，多次切换会叠加短命线程，Windows 上每个监听占用 64KB 缓冲 + 目录句柄。

**修复建议**：① 用 `Instant` 做"最多每 500ms 发一次、且累积次数>N 才发"的节流合并；② 前端收到事件后延迟 200ms 去抖再请求；③ `ChangeFilter` 增加"仅当发生变化的是当前展开目录"判断；④ `watch()` 返回 `JoinHandle` 并在 `stop_current` 中 `join`（带 2s 上限）；⑤ 非 Windows 返回明确的 `Err("当前平台不支持监听")` 而不是空实现。

### M2 `ReadDirectoryChangesW` 事件缓冲区解析未校验 `next` 边界与内容（`workspace_watch.rs:123-157`）
```rust
let next = u32::from_ne_bytes(buffer[offset..offset + 4].try_into().unwrap()) as usize;
let name_len = u32::from_ne_bytes(buffer[offset + 8..offset + 12].try_into().unwrap()) as usize;
if name_len % 2 != 0 || offset + 12 + name_len > transferred {
    return true;
}
...
if next == 0 { return false; }
if next < 12 { return true; }
offset += next;
```
**问题**：`transferred` 直接来自内核，理论上可信，但 `taskkill`/卷过滤驱动（杀软）回传的条目可能不完整；`next` 不做"4 字节对齐 & 不出界"校验，`offset + next <= transferred` 未检查就继续循环读取，一旦 `next` 落在 [12, transferred-offset) 之外但 `offset+12 <= transferred` 仍成立，会读越界切片并 panic（进程崩溃，监听线程死亡）。`try_into().unwrap()` 在切片长度恒为 4 时安全，但代码风格脆弱。

**修复建议**：循环体改为 `let end = offset.checked_add(next).filter(|e| *e <= transferred && *e % 4 == 0)`，不满足则 `return true;`；用 `chunks_exact` 前先断言 `offset + 12 + name_len <= transferred`（已做）；把 `unwrap()` 改为 `let Some(x) = ...try_into().ok() else { return true; }`。

### M3 pairing 服务监听 `0.0.0.0`，配对 token 以查询串形式暴露 + `/pair` 接受任意 Origin 且无限速
证据一（`pairing.rs:216`）
```rust
let listener = TcpListener::bind("0.0.0.0:0").map_err(|error| error.to_string())?;
```
证据二：配对 token 明文在 URL 中（`pairing.rs:292-297` 的 `build_link`，`token=` 参数），同网段任何能读取广播/浏览器历史/Referer/日志的人可重放。
证据三：`/pair` 不做 Origin 校验、不做失败计数（`pairing.rs:396-419`）
```rust
let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
let provided = parsed.get("token").and_then(serde_json::Value::as_str).unwrap_or_default();
if provided != gateway.pair_token {
    return write_response(&mut client, 403, "text/plain", b"Forbidden");
}
```
而 `gateway.pair_token` 是 `generate_token()` 输出（见 `start_pairing`），但 `/pair` 是**跨站点可 POST** 的普通 HTTP 接口（`Content-Type` 未校验），任意网页可对局域网 IP 发起简单请求（虽因自定义 JSON body 需要预检，但若实现依赖 `text/plain` 仍可绕过）。
证据四：`Origin` 缺失时直接放行（`pairing.rs:516-519`）
```rust
let Some(origin) = header_value(head, "origin") else {
    return true;
};
```
这会允许非浏览器客户端（脚本）在拿到配对 token 后直接连 `/acp`；浏览器场景下"Origin: null"的 `file://` 页面也会被放行（`origin.trim_end_matches('/')` 后 `"null"` 不匹配任意候选 → 实际拒绝，但缺失 Origin 放行的语义仍松）。

**影响**：同一 Wi-Fi（咖啡馆、酒店、共享办公室）内任何主机可扫描端口并暴力/重放配对 token，进而通过 `/acp` 完全控制桌面 AI 代理执行命令。

**修复建议**：① 默认绑定 `127.0.0.1`，仅在用户显式开启"局域网配对"时绑定网卡 IP，并用 Windows 防火墙规则限定；② `/pair` 校验 `Origin`/`Sec-Fetch-Site`，并要求 `Content-Type: application/json`；③ 失败次数按 IP 计数（5 次/分钟）后 429 并延迟响应；④ 配对 token 用 HTTP Cookie + HttpOnly 下发，不要放 URL 查询；若必须放 URL，保证链接一次性并在 60s 后失效；⑤ `origin_allowed` 缺 Origin 应 **拒绝**（非浏览器场景改用 header token）。

### M4 pairing HTTP 解析不规范：query 未百分号解码、header 大小写敏感处理不全、非 ASCII 行切片 panic 风险
证据一（`pairing.rs:493-503`）
```rust
fn query_param<'a>(target: &'a str, name: &str) -> Option<&'a str> {
    let (_, query) = target.split_once('?')?;
    for pair in query.split('&') {
        if let Some((key, value)) = pair.split_once('=') {
            if key == name {
                return Some(value);
            }
        }
    }
    None
}
```
前端生成的链接对 token 做了 `encode()`（`pairing.rs` 的 `encode` 函数），若 token 含 `%`/`+` 之外的保留字符会以 `%XX` 形式出现，`query_param` 不解码即比较，`tokens.contains(token)` 恒为 false。当前 `generate_token()` 若只产出 `[A-Za-z0-9]` 则"碰巧"可用，属于**耦合隐患**。
证据二：`+` 在 query 中应解码为空格，未处理。
证据三：header 解析逐行 `split_once(':')`，对 `Host : x`（冒号前有空格）会产生 key=`Host `→trim 后可通过；但对 obs-fold、重复 `Content-Length` 取第一个、`Content-Length: 5, 5` 解析失败 → `length=0`，随后 `read_exact` 不读，返回空 body，`unwrap_or_default()` 产生 `Value::Null`，`provided=""` → 403；属健壮性问题。
证据四：`read_head` 以字节读入后 `String::from_utf8_lossy`（`pairing.rs:455-468`），攻击者发送非法 UTF-8 或超长 header（<64KB）可让 `read_head` 返回大量替换字符，但**不 panic**；若未来有人改成 `from_utf8().unwrap()` 或 `head.lines().nth()` 索引会崩。

**影响**：合法客户端偶发配对失败；解析器与标准库行为不一致，易被构造边界包探测。

**修复建议**：引入 `httparse`（纯 Rust、无分配、已广泛审计）替换手写 `read_head`/`header_value`；`query_param` 先做 percent-decode（`percent_encoding::percent_decode_str`）；对 `Content-Length` 做严格数字校验并对多个值取最大或拒绝。

### M5 pairing 每个连接 / 每个 WS 流各起 1~3 个线程，且无全局并发上限（DoS）
证据一（`pairing.rs:241-254`）
```rust
thread::spawn(move || {
    while !accept_stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let connection_app = handle.clone();
                let connection_gateway = gateway.clone();
                thread::spawn(move || {
                    let _ = handle_connection(stream, &connection_app, &connection_gateway);
                });
            }
```
证据二（`pairing.rs:604-614`）每个 WS 流再 spawn 2 个线程做 `std::io::copy`。

**影响**：局域网内恶意主机并发 1000 个 TCP 连接（每个 10s 读超时）会创建 1000 个线程 → 栈内存 ~8MB×1000 = 8GB 虚拟内存，可能拖垮桌面应用；Windows 线程创建默认栈 1MB 实际提交，但句柄/调度仍受影响。`MAX_IDLE_CLIENTS=32` 只限制 **已配对** 客户端，不限制未鉴权连接。

**修复建议**：① 限制未鉴权连接数（如 `AtomicUsize` 计数器，>64 直接返回 503）；② 用 `tokio` 或 `mio` 异步模型替代线程/连接；③ 已配对客户端每 token 限 2 个 WS 流；④ 连接建立后立即设 `TCP_NODELAY` 与 socket `SO_SNDTIMEO`。

### M6 provider JSON 写入非原子、读坏即丢弃、错误被吞掉（`provider_models.rs:249-284`、`provider_models.rs:158-168`）
证据一（`provider_models.rs:283-284`）
```rust
let output = serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?;
std::fs::write(path, format!("{output}\n")).map_err(|error| error.to_string())
```
`std::fs::write` 会先 `create(true).truncate(true)`，若进程在写入中途崩溃/断电，`xxx.json` 变 0 字节或半截 —— 下次 `list_providers` 直接 `continue`（`provider_models.rs:165`），供应商"消失"，其 API Key 仍在 keyring 成为孤儿；删除供应商时 key 被清掉，**不可逆**。

证据二：`list_providers` 静默跳过损坏文件（`provider_models.rs:158-168`）
```rust
let Ok(text) = std::fs::read_to_string(&path) else { continue; };
let Ok(value) = serde_json::from_str::<Value>(&text) else { continue; };
let Some(mut summary) = summary_from_value(&value, short) else { continue; };
```

**影响**：配置文件损坏即静默数据丢失，用户无法在 UI 中看到"配置损坏"提示。

**修复建议**：① 用 `platform.rs` 中已有的"写 tmp + rename"模式抽成 `fs_atomic::write(path, bytes)`；② `list_providers` 返回 `Result` 或用 `(summary, Option<warning>)` 表面化坏文件；③ 删除前先备份 `xxx.json.bak`；④ `delete_from_dir` 成功后清 key，但失败时**不应**清 key（当前 `delete_model_provider` 先删文件再 `clear_key(&id)`，`?` 会跳过清 key —— 反而"安全"，与预期"删供应商必清 key"相反，需明确语义）。

### M7 session_db 修复逻辑整文件读入内存 + 页面数断言依赖"文件对齐"，且 `backup-auto-{秒}` 可能覆盖同名备份（`session_db.rs:87-118`、`session_db.rs:121-135`）
证据一（`session_db.rs:87`）
```rust
let data = match fs::read(db_path) {
```
整个 `sessions.db` 被读进内存，而它可能是数百 MB（历史会话 + 大工具输出），桌面端启动时可能 OOM 或短暂卡死（尽管该函数会通过 `ensure_readable` 在启动路径调用）。

证据二（`session_db.rs:98-100`）
```rust
let actual_pages = (data.len() / page_size) as u32;
let header_pages = u32::from_be_bytes([data[28], data[29], data[30], data[31]]);
if actual_pages == 0 || header_pages <= actual_pages {
    return Ok(None);
}
```
若文件尾部页数为**残页**（真实 SQLite 截断会落在页边界，但部分失败模式如某些驱动写半页），`data.len()/page_size` 截断向下取整，可能导致"修好了但仍损坏"；`actual_pages == 0` 仅在文件 <page_size 时触发，此时读 header 已能通过 `data.len() >= HEADER_SIZE`，语义混乱。

证据三（`session_db.rs:121-135`）
```rust
let backup_dir = db_path.parent().unwrap_or_else(|| Path::new("."))
    .join(format!("backup-auto-{stamp}"));
fs::create_dir_all(&backup_dir)?;
...
fs::copy(&source, backup_dir.join(name))?;
```
`stamp` 精度为秒，同一秒内两次修复（例：`ensure_readable` 修复后 `verify` 失败再 quarantine，会连续调用 `backup_files` 两次）→ 第二次 `create_dir_all` 成功但 `fs::copy` 覆盖第一次备份（第二次的 `backup` 指向同一目录，`catch_unwind`/回滚时丢失一次备份）。

**影响**：极端情况下唯一的损坏数据库备份被二次覆盖；大 DB 读取导致启动延迟。

**修复建议**：① 只读 header 100 字节（`File::open` + `read_exact`），不整文件读；需要复制时用流；② `backup_dir` 用 `stamp` + `.nanos` 或 `create_dir` = `create_dir_all` 前判断存在则 `+1`；③ 修复时改用 `open` + `set_len(actual_pages * page_size)` 并在尾部写零页，而不是只改 header 页数（避免页内容缺失）；④ 增加"其他进程持有 DB"检测（对 `sessions.db` 尝试独占锁/`CreateFileW` `dwShareMode=0`），避免与运行中的 goose sidecar 竞争写 header。

---

## 三、低危

| # | 位置 | 问题 | 证据 / 建议 |
|---|---|---|---|
| L4a | `workspace.rs:104-120` | `list_dir` 用用户传入的 `relative` 拼 `path` 字段，但实际遍历的是 `resolve_within` 得到的 `target`；当 `relative` 含尾部 `//`（如 `"src//"`）时 `trim_end_matches('/')` 只删一个 `/`，返回 `"src//name"`，前端点击该路径再请求时 `Path::components()` 会跳过空组件（在 Windows 上也兼容），但**前后端路径规范不一致**，且后端返回的 `path` 不做 `\`→`/` 归一（与 `search_entries`/`search_files` 的 `replace('\\', "/")` 不一致）。 | 统一用 `target.strip_prefix(canonical_root).to_string_lossy().replace('\\', "/")` 生成返回路径，而不是用入参 `relative` 拼接；`trim_end_matches` 改为 `trim_end_matches(['/', '\\\\'])`。 |
| L1 | `workspace.rs:44-71`、`workspace.rs:213` | `starts_with(&root)` 比较的是 `canonicalize` 结果（Windows 下为 `\\?\C:\...` verbatim），而 `root.join(...)` 之前 `root` 被 `canonicalize`，一致；但 `resolve_for_write` 与 `write_text_file` 各自 `canonicalize`，路径穿越时可能因 8.3 短名（`PROGRA~1`）导致 `starts_with` 误判；`list_dir` 的 `prefix` 来自原始 `relative` 而非 `target`（见 L4a）。 | 一次 canonicalize 后所有比较都用该值；或使用 `Path::strip_prefix` 而非 `starts_with` 做严格比较；`list_dir` 用 `target` 反推前缀。 |
| L2 | `workspace.rs:49`、`workspace.rs:225` | `relative.starts_with('\\')` 拒绝所有以 `\` 开头的相对路径（Windows 上 `\foo` 是"当前盘根"绝对路径，正确）；`C:foo\bar`（驱动器相对路径）不以 `\` 开头、`path.is_absolute()` 也为 false，但 `components()` 含 `Prefix` 会被 `!matches!(Normal)` 捕获 → 拒绝，**行为正确但错误信息误导为"路径必须位于工作区内"**。 | 加注释 `// C:foo 是驱动器相对路径，必须拒绝`；或在 check 中显式拒绝 `Component::Prefix` 并给出"不允许驱动器相对路径"的专用错误。 |
| L3 | `workspace.rs:267-290`、`workspace.rs:297` | `search_files` 用 `strip_prefix(&root)`，但 `root` 已 `canonicalize`、`entry.path()` 来自 `WalkBuilder`（非 canonical），Windows 上若 `root` 含短名或经 Link/映射盘访问可能 strip 失败被静默 `continue`，造成**搜索结果整体为空**而非报错。 | 改用 `entry.path().strip_prefix(&root).or_else(\|_\| entry.path().canonicalize().ok()?.strip_prefix(&root).ok())`；或先以 `root` 为 walker 根再依赖相对性。 |
| L4 | `workspace.rs:986-1000`、`workspace.rs:1013` | `search_entries`（供 @ 提及搜索）**没有**访问上限：`for result in workspace_walker(&root).build()` 仅以 `entries.len() >= limit` 提前退出，若 query 不匹配任何文件，会遍历**整个工作区**（含 node_modules 除外但仍有数十万文件）在 Tauri 命令线程同步执行；对比 `search_files` 有 `MAX_SEARCH_VISITED = 5000`（`workspace.rs:14`）。 | 引入 `MAX_SEARCH_VISITED` 同一上限（如 20000），超限即返回已收集结果并附 `truncated: true`。 |
| L5 | `workspace_watch.rs:44`、`workspace_watch.rs:59-60` | 非 Windows 的 `run_watch` 空实现，`watch_workspace` 返回 `Ok(())` 造成前端误以为已监听。 | 见 M1 修复建议⑤。 |
| L6 | `platform.rs:4-14`、`platform.rs:141-147` | `parse_pid_file` 只读前两行：若文件损坏（多写内容、非 ASCII）→ `parse().ok()?` 返回 None 即**不 kill** 且删 pid 文件（`fs::remove_file(pid_file)` 在 `kill_stale_sidecar` 末尾），可能留下僵尸 sidecar 占端口。 | 解析失败时记日志并保留 pid 文件供人工排查；`kill_stale_sidecar` 应返回"unparseable"状态。 |
| L7 | `platform.rs:237-243` | `record_sidecar_pid` 兜底 `fs::write(pid_file, value)` 若失败再 `?` 返回 err，但 `temporary` 未删除（`_ = fs::remove_file` 已做，OK）。若 `fs::write` 兜底也失败，pid 文件存在但可能半截，下次 `parse_pid_file` 读到半截 pid → 误杀无（`parse().ok()?` 返回 None）。 | 兜底分支失败时 `fs::remove_file(pid_file)`。 |
| L8 | `hooks_info.rs:18-25`、`hooks_info.rs:129-152`、`hooks_info.rs:173-176` | `truncate` 用 `text.len() < value.len()` **字节**比较而 `text` 按 `chars().take(160)` 收集 → 含中文/emoji 时 `text.len()`（字节）通常 ≥ 160 而 `value.len()` 实际可能 360 字节，比较"偶然"成立；而 ASCII 场景：若 value 恰好 160 字节，`text.len()==160` < `value.len()` 为 false，不加省略号，正确。但 `format!("{text}…")` 在多字节前后会出现 "字字字…" 视觉 OK。**真正问题**：`cached_plugin_root`（`hooks_info.rs:129`）对 `marketplace` 与 `name` 未做 `..` 校验，`enabledPlugins` 若被写入 `"../../etc@../../evil"`，会 `cache.join("../../etc").join("../../evil")` 读取工作区外任意 `hooks/hooks.json` → 虽然只读 + 只显示前 160 字符命令，但**等于泄露任意文件首行**。 | 在 `cached_plugin_root` 对 `marketplace`/`name` 做 `Path::components().all(Normal)` 校验；`install_path` 同理做 `Path::is_absolute` + 存在性检查，并在 UI 标注"绝对路径"。 |
| L9 | `pairing.rs:409`、`pairing.rs:537-542` | `provided != gateway.pair_token` 为**非常量时间比较**（`String` `!=` 短路），理论上可 timing attack 逐个字符猜 token；`authorize_ws_target` 中 `tokens.contains(token)` 亦然。token 由 `generate_token()` 生成（应该是密码学随机），概率极低但仍是原则问题。 | 用 `subtle::ConstantTimeEq` 比较 32 字节随机 token；`/pair` 失败后引入随机延迟 100~300ms。 |
| L10 | `pairing.rs:267-276`、`pairing.rs:311-316` | `client.set_read_timeout(Some(10s))` 后 `read_head` 完毕 → `set_read_timeout(None)` 无写超时；`proxy_websocket` 的 `std::io::copy` 无超时，若上游 goose 卡死，代理线程永久阻塞（`join` 永不返回）。 | 设置 `set_write_timeout(Some(30s))`；WS ping/pong 心跳（RFC 6455 §5.5.2）由 goose 侧实现，代理侧增加 5s 空闲检测后主动 `shutdown`。 |
| L11 | `pairing.rs:458` | `read_head` 单字节 `stream.read(&mut byte)` 循环，TCP_NODELAY 未开时每个字节一次 syscall，局域网握手放大延迟；攻击者可发 64KB header 占满一个线程 10s。 | 用 4KB 缓冲 + `read_until(b"\r\n\r\n")` 上限；见 M4 引入 `httparse`。 |

---

## 四、按严重度汇总

### 高
1. **H1** `workspace.rs:245-251, 308-331, 356-361, 373-375` — 写/重命名/删除 TOCTOU，父目录链接与目标文件链接可逃逸工作区（Windows 目录联接尤其危险）。

### 中
1. **M1** `workspace_watch.rs:44, 144-146, 267-271` — 无合并/节流上限的事件风暴 + 丢弃 JoinHandle + 非 Windows 静默 OK。
2. **M2** `workspace_watch.rs:129-157` — `next`/`name_len` 无严格边界校验，异常缓冲可 panic 监听线程。
3. **M3** `pairing.rs:216, 292-297, 396-419, 516-519` — 0.0.0.0 监听、token 走 URL、`/pair` 无 Origin/限速、缺 Origin 放行。
4. **M4** `pairing.rs:455-468, 493-503` — 手写 HTTP/query 解析不规范（未 percent-decode、Content-Length 不严）。
5. **M5** `pairing.rs:241-254, 604-614` — 每连接 1~3 线程且无全局并发上限（DoS）。
6. **M6** `provider_models.rs:165, 283-284` — JSON 写非原子，损坏即静默丢弃；删除失败时 key 残留（语义相反）。
7. **M7** `session_db.rs:87-100, 121-135` — 整文件读入内存；`actual_pages` 截断；`backup-auto-{秒}` 可能被同秒覆盖。

### 低
1. **L1** `workspace.rs:44/213` — 多处 canonicalize 不一致 + `starts_with` 用短名路径时误判。
2. **L2** `workspace.rs:49/225` — `C:foo` 驱动器相对路径拒绝但错误信息不指向根因。
3. **L3** `workspace.rs:297/1013` — `strip_prefix` 失败被静默 `continue`。
4. **L4** `workspace.rs:986-1000` — `search_entries`（@ 提及）无 `MAX_SEARCH_VISITED` 上限，query 无匹配时会全量遍历工作区并阻塞命令线程。
5. **L4a** `workspace.rs:104-120` — `list_dir` 返回的 `path` 由入参拼接且不归一 `\`，与 `search_*` 输出规范不一致；`trim_end_matches('/')` 只删一个尾部 `/`。
6. **L5** `workspace_watch.rs:59-60` — 非 Windows 空实现。
7. **L6** `platform.rs:141-147` — `parse_pid_file` 失败即删除 pid 文件，僵尸 sidecar 无记录。
8. **L7** `platform.rs:237-243` — 兜底写失败留下半截 pid 文件。
9. **L8** `hooks_info.rs:129-152, 173-176, 18-25` — 插件 `marketplace/name`/`installPath` 未做 `..` 校验，可读工作区外 `hooks.json`；`truncate` 字节/字符混用。
10. **L9** `pairing.rs:409, 538` — 非常量时间 token 比较。
11. **L10** `pairing.rs:311-316, 582-590` — 无写超时 / WS 无空闲超时。
12. **L11** `pairing.rs:458` — 单字节读 header + 64KB 上限无速率限制。

---

## 五、修复状态（2026-12-06 第二轮）

- **H1**：已加固。写入/创建/重命名/删除时用不带 `FILE_SHARE_DELETE` 的目录句柄钉住父目录，拒绝 reparse-point 父目录，目标文件经 `FILE_FLAG_OPEN_REPARSE_POINT` 句柄截断写入；重命名改用 `NtSetInformationFile(FileRenameInformation)` 的 `RootDirectory` 句柄，删除改用对象句柄 + `FileDispositionInfo`（2026-12-09 补齐，见全量审计第 45 节）。
- **M3/M5/L9**：`/pair` 缺失 `Origin` 直接拒绝，token 常量时间比较，失败退避改为**按来源 IP** 记录并指数增长（不再让单个 LAN 对端锁死所有人），全局并发连接上限 64；`/pair` 仅接受 `application/json`；监听地址改为配对链接中公布的 LAN IP（离线时 127.0.0.1），不再绑定 `0.0.0.0`。
- **M4/L10/L11**：请求头改为 `peek` + 按需消费的分块读取（不会吞掉 body），保留 10 秒 body 读取超时，并设置 30 秒写超时；上游握手读取设 10 秒超时，101 后清除；客户端与上游套接字启用 TCP keepalive（60/10 秒）。WebSocket 应用层心跳已由 `acp_proxy` 实现：30 秒发送 ping，90 秒无双向流量关闭隧道（见全量审计第 19 节）。
- **M6/M7**：原子写、按头部流式读取与备份保留策略此前已完成。
- **L4**：`search_entries` 增加 `MAX_SEARCH_VISITED` 上限，避免无匹配时全量遍历工作区；`search_contents` 另设 `MAX_CONTENT_VISITED = 20000` 的遍历上限。
- **L4a/L1/L3**：新增 `relative_slash(root, path)`，统一用 canonical 根 + `strip_prefix` 生成 `\`→`/` 路径；`list_dir`、`search_files`、`search_contents`、`search_entries` 全部复用，strip 失败时回退 canonicalize 后再比较。
- **L5/P2-13**：`main.rs` 增加 `#[cfg(not(windows))] compile_error!`，与 README 的 Windows-only 声明一致，不再静默走空实现。
- **M2**：监听缓冲区解析改为显式边界检查 + 逐 2 字节读取，并清理对应 clippy 警告。
- **L6**：无法解析的 pid 文件改为移动为 `.pid.invalid` 并记录日志，不再静默删除。
- **L8**：插件 key 已有字符校验，缓存路径 canonicalize 后校验前缀；`truncate` 改为按字符判断是否截断；settings/plugin JSON 读取统一为 `read_json_limited`，超过 1 MB 的文件直接忽略；`installPath` 仍信任安装记录。

## 六、第三轮修复（2026-12-06）

- **配对路由/协议**：`GET /acp` 仅在 `Upgrade: websocket` 且 `Connection` 含 `upgrade` 时进入代理，路径改为精确匹配；`/pair` 仅接受 `application/json`；配对链接载荷移入 URL `#` 片段，不再出现在请求行/日志中。
- **配对韧性**：失败退避按来源 IP 隔离并限制跟踪表大小；请求体与上游握手均有超时；套接字启用 TCP keepalive，减少半开隧道占用的线程与连接槽。
- **更新检查**：生产 CSP 放行 `https://api.github.com`；`fetchLatestRelease` 增加 8 秒 AbortController 超时。
- **UI**：`MarkdownMessage` 改为 `memo` 并复用固定 `remarkPlugins` 数组；浏览器配对在 `/pair` 拒绝或不可达时明确报错，不再回退到配对令牌。
- **hooks**：settings/plugin JSON 读取上限 1 MB。
- **工程化**：新增 `ci.yml`（UI typecheck/单测 + Rust clippy/test + 版本一致性）、`check-versions.ps1`、发布工作流骨架；patch 测试与兼容检查在 patch/脚本变更时触发；安装脚本支持通过环境变量注入 Windows 签名配置。

仍未完成：ACP 令牌仍通过 WebSocket 查询串进入 WebView（需要 sidecar 鉴权补丁或本机代理，正在与其他补丁会话协调）；App 级 `items` 订阅与 `onBranch` 稳定性优化与进行中的会话分叉 UI 冲突；`build-goose.ps1` 的原子替换/并发保护与补丁工具会话冲突；WebSocket 应用层心跳、仓库清理与代码签名证书需外部输入。

## 七、第四轮修复（2026-12-06）

- **P0-3/H1 部分关闭（2026-12-09 更新）**：新增 `acp_proxy.rs`。桌面 WebView 只拿到每次启动生成的票据；本机回环代理校验票据后注入 sidecar 密钥，且只接受 `GET /acp` 的 WebSocket 升级，其他路径/方法返回 4xx。sidecar 密钥不再进入 WebView 或日志，票据随进程生命周期失效。票据主路径已改用 `Sec-WebSocket-Protocol`，查询串仅保留兼容；若要求彻底不出现，可移除兼容路径。
- **P2-9**：`build-goose.ps1` 增加跨进程锁、`-LiteralPath`、唯一临时文件与 `try/finally` 清理；补丁失败时报告已成功应用的补丁列表，sidecar 替换失败提示先退出 Zoder。
- **验证**：`cargo test` 111 通过（1 ignored），新增 3 个代理测试（密钥注入、坏票据、非 WebSocket）；`cargo clippy --all-targets` 无警告。
- **仍未完成**：App 级 `items` 订阅与 `onBranch` 稳定性优化（与活动会话分叉 UI 冲突）、WebSocket 应用层心跳、代码签名证书与自动更新密钥、仓库清理。

## 八、第五轮修复（2026-12-06）

- **P2-3**：`acp/stream.ts` 关闭或取消时解绑监听、关闭 socket，写入侧关闭后拒绝新帧。
- **P1-10 部分**：`ChatPane` 的降级提示/轮次 diff 使用 `useMemo`；分支回调稳定化，`MessageBubble` 的 `memo` 不再被内联闭包击穿。
- **P2-10**：补丁测试脚本增加完整 features 的 `cargo check -p goose`。
- **验证**：UI `tsc -b` 通过，`vitest run` 463 项通过； Rust 无改动。

## 九、第六轮修复（2026-12-06）

- **P1-10 继续**：App 使用 `useDeferredValue` 延后转录列表渲染，并将最后一条用户消息改为反向扫描；流式更新不再抢占输入与状态渲染。
- **验证**：UI `tsc -b` 通过，`vitest run` 463 项通过。
- **待确认**：`feat/command-policy` 可删除；`.build/pkg-tree` worktree 保持不动。

## 十、第七轮对抗复核修复（2026-12-06）

- 代理 accept 后恢复阻塞模式（Windows 会继承监听套接字的非阻塞标志），并补充空闲间隔测试。
- 代理改为必选组件，启动失败不再回退到裸 sidecar 密钥。
- 重启前将端口原子置 0；代理连接后复核端口，避免把密钥发给被复用的旧端口。
- accept 的瞬时错误不再终止监听；隧道任一方向结束后关闭双向连接并回收线程。
- UI 流在坏帧错误路径关闭 WebSocket；`useDeferredValue` 的输入用 `useMemo` 稳定，并抽出 `visibleTranscript` 测试会话切换。
- `build-goose.ps1` 修复补丁名、临时文件预校验、`-SkipBuild` 守卫与可配置锁超时。
- 验证：Rust 112 项、UI 465 项通过，clippy 无警告。

补充：sidecar 自行退出后由监控线程将端口置 0，代理对该端口返回 503。
