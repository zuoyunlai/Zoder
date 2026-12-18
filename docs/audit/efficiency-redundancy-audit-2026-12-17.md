# Zoder 全仓审计：重复冗余 / 精简度 / 运行效率 / 资源占用（v0.3.0，2026-12-17）

- 基线：`main @ f2ca04f`（v0.3.0）
- 范围：`ui/`、`apps/desktop/src-tauri/`、`patches/goose/`、`scripts/`、构建产物
- 方法：全量行数/函数长/命令属性脚本统计 + 规范化行窗口重复块扫描 + 关键调用链通读；Tauri 命令线程模型以官方文档核实（同步 `#[tauri::command]` 跑在主线程，`async` / `#[tauri::command(async)]` 才会离开主线程）
- 本轮未修改任何业务代码，仅新增本报告

## 0. 结论摘要

**四轴评分：重复冗余 7.5 / 精简度 6.0 / 运行效率 6.0 / 资源占用 7.0。**

整体结构是"多而薄"：每个模块职责单一、资源上限普遍写死（连接数、body 大小、缓存字节、日志轮转、快照数量），真正的逐行重复很少（≥12 行的跨文件重复块 Rust 仅 7 处 139 行、UI 仅 9 处 196 行）。主要问题集中在三处：

1. **主线程阻塞**：约 150 个 Tauri 命令里约 120 个是同步命令，其中搜索、目录列举、文件写入、符号索引更新、转录归档读写在主线程做重 I/O，会直接卡 UI。
2. **写放大 / 重复干活**：符号索引每次文件变更重写整份 JSON 缓存并把完整符号表返回给根本不使用返回值的 UI；每轮对话前后各执行一次 `git add -A` + 全量 `git ls-files`；工作区树 5 秒轮询与文件监听同时存在。
3. **体量**：73 个 goose 补丁（约 2.37 万行 diff）已超过宿主 Rust 生产代码（约 2.06 万行）；设置面板 27 个文件 1.37 万行几乎各自手写加载/保存/报错；单文件与单组件过大（`store.ts` 4231 行、`App.tsx` 2726 行、`RecipeSettings.tsx` 2017 行）。

## 1. 实测度量

| 项 | 实测值 |
|---|---|
| Rust 源文件 | 52 个，共 46,250 行；生产代码约 20,587 行，内联测试约 25,764 行 |
| Rust 生产代码最大文件 | `acp_bridge.rs` 2405、`bootstrap.rs` 2371、`backend.rs` 2066、`remote_fs.rs` 1816、`pairing.rs` 1040 |
| Rust 生产代码最长函数 | `main` 234、`validate_profile` 214、`remote_connect` 170、`initialize_backend` 168、`relay_child_stdio` 156、`run_watch` 147；≥90 行的生产函数共 13 个 |
| UI 生产代码 | 198 个文件 51,849 行；测试 42,061 行；组件 74 个文件 28,569 行；设置面板 26–27 个文件约 13,700 行 |
| UI 最大文件 | `store.ts` 4231、`App.tsx` 2726、`i18n.ts` 2029、`RecipeSettings.tsx` 2017、`Composer.tsx` 1434、`SkillSettings.tsx` 1305 |
| UI 最长组件函数 | `RecipeSettings` 1786、`SkillSettings` 1160、`FilePreview` 1009、`SessionList` 833、`WorkspaceTree` 781、`RightPanel` 681、`TerminalPanel` 676 |
| Tauri 命令 | 150 处声明，149 个在 `main.rs` 注册；node 扫描 28 个 async、120 个同步 |
| 跨文件重复块（≥12 行 Rust / ≥15 行 UI） | Rust 7 块 139 行；UI 9 块 196 行 |
| `useAppStore(` 调用 | 171 处（`App.tsx` 68 处）；无返回对象的浅比较选择器 |
| goose 补丁 | 73 个文件，约 2.37 万行 diff；最大 0052（3918 行）、0009（2393 行）、0006（1678 行） |
| 依赖 | `Cargo.lock` 579 个包；`ui/package.json` 12 生产依赖 + 12 开发依赖 |
| 产物 | 内嵌引擎 `zoder-engine-x86_64-pc-windows-msvc.exe` 141 MB；`ui/dist` 4.7 MB（44 个 JS 资源）；主包 `index-*.js` 1.70 MB（gzip 484 KB）；Shiki 按语言懒加载 33 种语言，cpp 块最大 797 KB |

## 2. 问题总览

| 编号 | 级别 | 类别 | 一句话 |
|---|---|---|---|
| R1 | P1 | 运行效率 | 同步 Tauri 命令在主线程做搜索/写入/归档等重 I/O |
| R2 | P1 | 运行效率 | `update_workspace_file` 每次文件变更在主线程解析并重写整份符号缓存 |
| R3 | P2 | 运行效率 | `index_workspace` 把完整符号表经 IPC 返回给直接丢弃返回值的 UI |
| R4 | P2 | 运行效率 | 每轮对话 `checkpoint/finish` 各跑一次 `git add -A` + 全量 `git ls-files` |
| R5 | P2 | 运行效率 | `preview_proxy` 请求头逐字节 `read`（最多 32k 次系统调用） |
| R6 | P2 | 运行效率 | `WorkspaceTree` 5 秒轮询与 `workspace-changed` 监听重复刷新 |
| R7 | P2 | 资源占用 | LSP 每次查询都新起语言服务器并残留一个睡眠线程（默认关闭） |
| R8 | P3 | 资源占用 | ACP 桥接空闲轮询 50/100/10 ms，每连接常驻 5 个线程 |
| R9 | P3 | 运行效率 | 流式转录追加 O(n²) 复制，聊天页每分片全量重算派生值 |
| D1 | P2 | 重复冗余 | HTTP 头解析/响应/keepalive/SHA1 在 `acp_bridge`、`pairing`、`local_http`、`preview_proxy` 间多套实现 |
| D2 | P2 | 重复冗余 | `html_preview` 与 `media` 的 accept 服务脚手架整段复制；`backend` 与 `remote_fs` 的进程收尾辅助函数近似复制 |
| D3 | P2 | 架构冗余 | 宿主 `hooks_info.rs` 与 goose 补丁 0009 双重解析同一套 Claude hooks 配置，存在口径漂移风险 |
| D4 | P3 | 重复冗余 | UI 中 `SubagentPanel`/`SubagentTasks`、`BackendSettings`/`RemoteWorkspaceSettings` 成块重复；26 个设置面板模板化重复 |
| S1 | P2 | 精简度 | 超大文件与超大组件（`store.ts`/`App.tsx`/`RecipeSettings` 等） |
| S2 | P3 | 精简度 | 补丁体量（73 / 2.37 万行）与升级成本；部分可上游化或合并 |
| S3 | P3 | 精简度 | 手写 SHA1 实现约 90 行；可复用 `sha1` crate |
| S4 | P3 | 资源占用 | 打包体积：141 MB sidecar 未做 strip/LTO 说明；33 种 Shiki 语言全部进包 |

## 3. 详细发现

### R1 [P1] 同步 Tauri 命令在主线程执行重 I/O

- **位置**：
  - `apps/desktop/src-tauri/src/workspace.rs:1012` `search_workspace_files`
  - `workspace.rs:2141` `search_workspace_entries`
  - `workspace.rs:2155` `search_workspace_contents`（实现 `workspace.rs:649` `search_contents`，最多遍历 20,000 条目、读取最多 2,000 个 ≤512 KB 文件并逐行小写化）
  - `workspace.rs:940` `list_workspace_dir`（最多 500 条，前端每个展开目录 5 秒轮询一次）
  - `workspace.rs:1022` `write_workspace_file`（单文件上限 8 MB）
  - `apps/desktop/src-tauri/src/symbol_index.rs:529` `search_symbols`、`:580` `file_outline`、`:594` `update_workspace_file`
  - `apps/desktop/src-tauri/src/transcript_archive.rs:137` `archive_transcript_write`、`:150` `archive_transcript_read`（单条最多 16 MB 经 IPC）
- **现状**：均为 `#[tauri::command]` 同步函数，未标 `async` 或 `#[tauri::command(async)]`。Tauri v2 对同步命令直接在事件循环主线程执行。对照同文件 `workspace_git_status:1884`、`workspace_git_diff:1905` 已是 `async`，`index_workspace` 也已 `#[tauri::command(async)]` 并 `spawn_blocking`。
- **后果**：在 `RightPanel` 内容搜索（防抖触发）、`@` 提及搜索、文件树刷新/轮询、打开文件大纲时，窗口会卡顿/掉帧；搜索 2,000 个文件或读写 16 MB 归档时主线程阻塞可达数百毫秒到数秒，用户看到的是整个应用无响应而非局部加载。
- **改法**：把上述重命令改为 `#[tauri::command(async)]`，阻塞工作用 `tauri::async_runtime::spawn_blocking` 包裹并沿用 `index_workspace` 的 epoch/取消模式（搜索类增加取消令牌或代数号）。纯内存小命令无需改。

### R2 [P1] `update_workspace_file` 每文件变更都在主线程重算并重写整份索引

- **位置**：`apps/desktop/src-tauri/src/symbol_index.rs:593-624` `update_workspace_file`（函数在 `:594`）；缓存读写 `symbol_index.rs:458` `save_cached`、`:467` `cached_symbols`。
- **现状**：文件监听防抖（300 ms）后对每个变更源文件调用一次。函数为同步命令；先 `guard.remove(&workspace)` 取出整份 `Vec<Symbol>`，读文件、tree-sitter 解析，再 `symbols.clone()` 插回全局表，最后 `save_cached(&root, &symbols)` 把**全部**符号序列化为 JSON 原子写盘。锁被释放期间并发的 `search_symbols` 会退化到从磁盘读整份缓存。
- **后果**：工作区越大写放大越严重——保存一个文件即重写数 MB JSON（例如 50k 符号约数 MB），在主线程完成，保存即卡顿；同时嵌套一次全表克隆。批量格式化/分支切换触发 N 个文件变更时产生 N 次全量写盘。
- **改法**：命令改 async + `spawn_blocking`；持锁期间原地更新不 `remove/clone`（或 `Arc<Vec<Symbol>>` 写时复制）；按批次（监听端已有防抖，可再加 1–2 s 写盘合并）只落盘一次；中期把缓存拆成按文件分片或对单文件变更只追加，避免整文件重写。

### R3 [P2] `index_workspace` 把完整符号表经 IPC 返回给丢弃它的前端

- **位置**：`apps/desktop/src-tauri/src/symbol_index.rs:496-525`（返回 `Result<Vec<Symbol>, String>`）；前端 `ui/src/app/useWorkspaceWatcher.ts:22`、`:75` 均 `void indexWorkspaceSymbols(workspace)`。
- **现状**：后端每次全量索引后返回最多 5,000 文件的全部符号（每条含 name/kind/file/line 等），前端直接丢弃返回值；后端还保留 `symbols.clone()` 插入全局 map 且 workspace 索引常驻不淘汰。
- **后果**：打开含大量源文件的仓库或切分支触发重索引时，产生一次性的巨大 IPC 序列化/反序列化开销（数 MB JSON，主线程上解析响应）；多个工作区切换后旧索引常驻内存。
- **改法**：命令返回 `usize` 符号数或 `()`；`state.indexes` 加容量上限（如保留最近 2 个工作区）或随工作区切换清理；同步改 `ui/src/symbols.ts` 返回类型与 `symbols.test.ts` 契约。

### R4 [P2] 每轮对话前后各一次全量 `git add -A` + `git ls-files`

- **位置**：`apps/desktop/src-tauri/src/snapshots.rs:371-392` `stage_all`；调用点 `:473`（`checkpoint_store`）、`:506`（`finish_store`）；前端每轮 `ui/src/state/store.ts:1913`、`:2046`。
- **现状**：`stage_all` 先 `git add -A -- .`，再 `git ls-files -s -z` 列出整个索引并逐条对 160000 gitlink 执行 `git update-index --force-remove`。一轮对话至少调用两次（开始 checkpoint + 结束 finish），另有 warms/markRaced 等路径也持 `SNAPSHOT_LOCK` 串行。
- **后果**：在大型仓库中每发送一条消息就额外扫两遍全仓库索引并启动多轮 git 子进程；仓库越大每轮固定开销越高，且检查点与完成提交互斥串行。
- **改法**：只需去掉本次新增的 gitlink：用 `git diff --cached --raw -z`（或 `git ls-files -s -z` 结合 `git diff-index --cached --name-only` 新增加项）只检查变更集，而不是全索引；把 gitlink 处理并入 `exclude_new_large_blobs` 同一趟索引读取；保留 `SNAPSHOT_LOCK` 但减少每轮 git 子进程数量。

### R5 [P2] `preview_proxy` 请求头逐字节读取

- **位置**：`apps/desktop/src-tauri/src/preview_proxy.rs:355-387` `read_request`。
- **现状**：`let mut byte = [0u8; 1]; loop { stream.read(&mut byte)?; head.push(byte[0]); ... }`，每读 1 字节一次 `read` 系统调用，上限 `MAX_HEAD`（32 KB）。
- **后果**：带 Cookie/Authorization 或长 URL 的本地预览请求，单次请求头可能触发数千到 3 万余次 `read` 调用；代理每转发一个子资源（JS/CSS/图片）都要付一次，页面加载明显变慢。
- **改法**：改为 4–8 KB 缓冲分块读，在缓冲内查 `\r\n\r\n`，剩余字节作为 body 前缀（参照 `local_http.rs::read_head` 的 peek 实现，见 D1）。

### R6 [P2] `WorkspaceTree` 5 秒轮询与文件监听并存

- **位置**：`ui/src/components/WorkspaceTree.tsx:250-257`（本地模式 `setInterval(refresh, 5000)`）；同文件 `:262-300` 已监听 `workspace-changed` 并调用 `refresh(event.payload)`，`:238-247` 已在 focus/visibility 刷新。
- **现状**：本地工作区同时靠 Tauri 事件和 5 秒定时器刷新；远端模式专门注释掉了轮询（"each poll would be an SFTP round trip"），本地未停。`refresh()` 会重新加载所有已展开目录。
- **后果**：每个展开目录每 5 秒触发一次同步 `list_workspace_dir`（叠加 R1 的主线程阻塞，见 `workspace.rs:940`）；大目录树持续产生 IPC 与磁盘 stat/ignore walk，空闲时也不停。
- **改法**：有 `watch_workspace` 可用时取消 5 秒轮询，仅保留事件 + focus/visibility + 手动刷新；或把轮询降级为监听启动失败（`catch`）后的回退模式。

### R7 [P2] LSP 每次查询新起语言服务器并残留睡眠线程

- **位置**：`apps/desktop/src-tauri/src/lsp.rs:480` `run_lsp`、`:520-524`（`thread::sleep(timeout + 2s)`）、`:527` `spawn_reader`；触发点 `ui/src/components/FileOutline.tsx:60,100-130`；功能默认关闭：`ui/src/features.ts` `LspDiagnostics.defaultValue: false`。
- **现状**：每个诊断请求按语言启动本机服务器进程（rust-analyzer/pyright/gopls 等），为超时终止另起一个睡眠 `timeout + 2s` 的线程，并 `spawn_reader` 线程读响应。
- **后果**：开启功能后，打开/保存文件即冷启动语言服务器（秒级延迟、数百 MB 内存），同一文件反复查询反复冷启动；即使请求很快结束，终止守护线程仍睡满超时才退出。因默认关闭，当前影响面有限。
- **改法**：按 `(语言, 工作区)` 复用常驻服务器，带空闲超时回收；取消超时守护线程，改用带超时的 channel `recv_timeout`/子进程 `try_wait` 轮询；查询命令保持异步，避免阻塞主线程。

### R8 [P3] ACP 桥接空闲轮询与线程数

- **位置**：`apps/desktop/src-tauri/src/acp_bridge.rs:31` `PIPE_POLL = 10ms`、`:37` `REMOTE_PUMP_POLL = 100ms`、`:150` `set_nonblocking(true)`、`:196-203`（accept 循环 `WouldBlock` 睡 50 ms）、`:2018` 管道轮询 `sleep(PIPE_POLL)`；`pairing.rs:344,400`（非阻塞 accept 睡 100 ms）。
- **现状**：桥接监听、管道泵均用"非阻塞 + 固定间隔 sleep"实现，每个客户端连接会派生接受转发、双向管道/远端泵、keepalive 等线程（最多 32 连接）。
- **后果**：外部后端 stdio 连接空闲时每条连接约 60–100 次/秒唤醒（Windows 定时器粒度下实际略低），桥接服务器空闲时 20 次/秒唤醒；CPU 占用低但增加空闲功耗与线程数。
- **改法**：监听端改为阻塞 `accept` + 关闭/唤醒机制（或至少把间隔提到 100–250 ms，`WouldBlock` 时用 `poll` 类等待）；管道读取在支持吞读超时的平台用 `PeekNamedPipe`/阻塞读超时替代 10 ms 轮询（低优先，仅在实测功耗成问题时处理）。

### R9 [P3] 流式追加 O(n²) 与聊天页全量派生

- **位置**：`ui/src/acp/transcript.ts:259` `appendText`（每次追加 `items.slice` 复制整个数组）；`ui/src/components/ChatPane.tsx:143-190`（`derivedLastUser`、`derivedHistory`、`degradationReason`、`turnDiffs`、`findMatches` 均在 `items` 变化时全量重算）。
- **现状**：流式分片不断生成新数组，每个分片让依赖 `items` 的多个 `useMemo` 重跑；聊天页用 `useDeferredValue` 缓解渲染但仍遍历整个历史。
- **后果**：长会话（数百条含长输出）流式期间 CPU 持续升高，分片越密越明显；官方旧审计已记录 appendText 为有意保留，此处补充 ChatPane 派生值同样为 O(n)/分片。
- **改法**：`appendText` 改为可变草稿或在流结束再合并；把 `derivedLastUser`/`derivedHistory` 改为增量状态（store 维护派生字段），`turnDiffs`/`degradationReason` 仅在修改该条时重算（按条目 memo 或缓存最后结果）。

### D1 [P2] 本地 HTTP 与 WebSocket 握手代码多套并存

- **位置**：
  - `apps/desktop/src-tauri/src/acp_bridge.rs:1875-1980` 与 `pairing.rs:702,32,482` 存在 27/22/12/12 行重复头解析/keepalive 块；同名辅助函数 `read_head`/`header_value`/`query_param`/`is_websocket_upgrade`/`constant_time_eq`/`enable_keepalive` 在 `acp_bridge.rs:2330-2400` 与 `pairing.rs:44,560,794,883,895,966` 各写一份。
  - `apps/desktop/src-tauri/src/local_http.rs`（89 行，已有 `read_head`/`header_value`/`respond_*`）只被 `html_preview.rs`、`media.rs` 与 `preview_proxy.rs` 一处使用；`local_control.rs:352` 自带 `find_header_end`；`preview_proxy.rs:355` 自带 `read_request` 与 `respond`。
  - `acp_bridge.rs:2120-2222` 手写约 90 行 SHA1 实现用于 WS 握手 Accept 计算。
- **后果**：同一协议细节（头大小上限、header 大小写、常量时间比较、keepalive 参数）在 6 个本地服务（pairing、local_control、secret_broker、preview_proxy、html_preview、media）里分叉；修一个安全/边界问题需要多处同步，R5 的逐字节 bug 正是其中一套不同实现的产物。
- **改法**：以 `local_http.rs` 为唯一基础模块，补齐 `read_request`（缓冲读）、`respond`、常量时间比较、头解析；`acp_bridge`/`pairing`/`preview_proxy` 改为引用它并删除本地副本；SHA1 用 `sha1` crate 替换（见 S3）。纯内部重构，按宪法可标"无用户可见行为变化"。

### D2 [P2] 服务端脚手架与进程收尾函数复制

- **位置**：
  - `apps/desktop/src-tauri/src/html_preview.rs:28` 与 `media.rs:25` 的 `fn start()`：34 行逐行相同（`thread::spawn` + `incoming()` + `MAX_CONNECTIONS 16` + `ActiveGuard`），并与 `preview_proxy.rs:45` 共享同型代码。
  - `backend.rs:902,929,1072,1079` 与 `remote_fs.rs:824,991,1007` 的 `drain_stderr`/`stderr_tail`/`terminate` 近似实现。
  - `backend.rs:109`、`drafts.rs:156`、`workspace_trust.rs:115` 三份略有差异的 `backup_corrupt`；`backend.rs`/`drafts.rs` 各有一份 `load_file`；`fnv_hex` 在 `html_preview.rs` 与 `transcript_archive.rs` 各一份。
- **后果**：配额/收尾行为（连接数、子进程 terminate 等待时长、损坏文件备份命名）漂移后难以发现；两处副本已出现差异（"近似"而非相同）。
- **改法**：抽 `local_http::serve_limited(listener, max_conns, handler)` 供 media/html/preview 使用；`backup_corrupt`/`load_file` 合并到现有 `storage` 工具点（三处差异先用测试固定各自期望再统一）；`fnv_hex` 放公共小工具。

### D3 [P2] 宿主与 goose 补丁对 Claude hooks 配置的双重解析

- **位置**：`apps/desktop/src-tauri/src/hooks_info.rs:1-60`（`hook_paths`/`read_json_limited`/`plugin_hook_paths` 解析项目 `.claude/settings.json`、`settings.local.json`、用户 settings 与插件 hooks）；`patches/goose/0009-claude-settings-hooks.patch`（2393 行，负责引擎侧加载与执行 hooks）。
- **现状**：Zoder 宿主自行解析同一套 Claude 设置与插件目录来给设置页列出 hooks；引擎侧在补丁里再解析一次用于执行。两者共享文件格式与路径解析规则，但代码分属两个仓库/语言构建产物。
- **后果**：Claude 配置格式或 goose 补丁升级后，设置页列出的 hooks 与实际执行的 hooks 可能不一致（漏列、来源/事件名不匹配）；用户看到"无 hooks"而引擎实际执行了 hooks，属于误导性展示。本轮未定位到类似 redaction parity 的对齐门禁（待核实）。
- **改法**：优先让宿主通过引擎侧已有能力/协议读取 hooks 列表（单一事实来源）；若必须保留宿主解析，补一条与 `check-model-surface` 同型的对齐测试 + 固定夹具，覆盖项目/本地/用户/插件四来源与 matcher 语法。

### D4 [P3] UI 组件块与设置面板模板重复

- **位置**：
  - `ui/src/components/SubagentPanel.tsx:102` 与 `ui/src/components/SubagentTasks.tsx:55`：约 42 行相同的任务行 JSX（`TASK_DOT`、时长、错误/输出 details）。
  - `ui/src/components/settings/BackendSettings.tsx:1297/1333/1366` 与 `RemoteWorkspaceSettings.tsx:452/471/502`：约 48 行相同的连接测试结果块。
  - 较小重复：`ClaudeAgentSettings.tsx:85`↔`SkillSettings.tsx:153`；`AppSettings.tsx:203`↔`RecipeSettings.tsx:945`；`ExtensionSettings.tsx:404`↔`SkillSettings.tsx:881`；`NewProjectDialog.tsx:203`↔`SessionRenameDialog.tsx:102`；`RecipeSettings.tsx:1702`↔`SkillSettings.tsx:887`。
  - 结构层：设置面板共 26–27 个文件约 13,697 行，各自实现加载/保存/错误/忙碌状态。
- **后果**：改一处交互（无障碍属性、错误样式、按钮禁用规则）需多处同步，已出现细微样式漂移风险；维护者需要记住多份拷贝。
- **改法**：抽 `TaskRow` 给 Subagent 两面板；抽 `ConnectionTestResult` 给两个连接设置页；其余小块在第四次重复出现时按宪法原则 VII 再合并；设置面板先抽共享的加载/保存 hook 或表单骨架（需先量化再动，避免过度抽象）。

### S1 [P2] 超大文件与超大组件

- **位置**：`ui/src/state/store.ts` 4231 行（`ensureConnection` 521 行）；`ui/src/App.tsx` 2726 行（68 处 `useAppStore(`）；`ui/src/components/settings/RecipeSettings.tsx` 2017 行（主组件 1786 行）；`SkillSettings.tsx` 1305 行（组件 1160）；`FilePreview.tsx` 1056（组件 1009）；`apps/desktop/src-tauri/src/acp_bridge.rs` 2405、`bootstrap.rs` 2371、`backend.rs` 2066、`remote_fs.rs` 1816。
- **现状**：单文件承担连接生命周期、会话、消息、设置、快照、远程工作区等多个职责；Rust 端生产代码 4 个文件超 1800 行。
- **后果**：定位问题要跨数千行；改动容易相互覆盖（多处会话并行时）；Rust 编译增量与审查成本上升。`App.tsx` 中 68 个 store 订阅使任一受订阅字段变化都重渲染顶层组件。
- **改法**：按现有 spec 域拆 store 为 slice（连接/会话/聊天/设置/远程），`App.tsx` 只保留装配；`backend.rs` 的 profile/校验、`remote_fs.rs` 可独立成模块；`acp_bridge.rs` 按 D1 抽出协议层后体积自然下降。拆分前先加行为测试或确认现有测试覆盖。

### S2 [P3] 补丁体量与升级成本

- **位置**：`patches/goose/` 73 个文件，约 2.37 万行 diff，超过宿主 Rust 生产代码约 20,587 行；最大的 `0052-workspace-trust` 3918 行、`0009-claude-settings-hooks` 2393 行、`0006-command-policy` 1678 行。
- **后果**：每次跟随 goose 1.62.x 升级都要重放 73 个补丁，冲突面广；与宿主功能边界模糊（如 D3）。
- **改法**：做一次补丁盘点：能通过 ACP、环境变量、配置或 goose 上游特性解决的标为"可上游化/可删除"候选；优先向上游提交可通用的补丁；按主题合并零碎补丁。属长期项，需要单独规格/计划，不建议本轮顺手改。

### S3 [P3] 手写 SHA1

- **位置**：`apps/desktop/src-tauri/src/acp_bridge.rs:2120-2222`（约 90 行自行实现的 SHA1，仅用于 WebSocket 握手 `Sec-WebSocket-Accept`）。
- **现状**：`apps/desktop/src-tauri/Cargo.toml` 已有 `sha2`、`base64`，无 `sha1`；故手写。
- **后果**：自维护密码学原语，虽有单元测试，但增加评审面与代码量；正确性依赖手写实现。
- **改法**：加入 `sha1` crate（小型纯 Rust 依赖，goose 依赖树大概率已含，可先查 `Cargo.lock` 传递依赖），替换手写实现；若坚持不加依赖则保留并在模块头注明来源与已测向量。

### S4 [P3] 产物体积

- **位置**：`apps/desktop/src-tauri/binaries/zoder-engine-x86_64-pc-windows-msvc.exe` 141 MB；`ui/dist` 4.7 MB（44 个 JS 资产，主包 1.70 MB / gzip 484 KB）；`ui/src/highlight.ts` 懒加载 33 种 Shiki 语言，cpp 块 797 KB。
- **现状**：安装包体积由内嵌引擎主导；前端已做按语言懒加载（运行时不一次性加载全部语言，做法正确），但 33 种语言块仍全部打包进安装产物。
- **后果**：安装包与磁盘占用偏大；引擎未 strip/LTO 时体积可进一步压缩（本轮未构建 release 安装包实测，安装包总大小待核实）。
- **改法**：在 build 脚本对 release profile 评估 `strip = true`、`lto = "thin"`、`opt-level = "s"`（先实测启动与体积变化，需更新 runbook）；前端可按需裁剪 Shiki 语言集合或改为运行期按需下载（需评估离线约束，非必要不建议）。

## 4. 架构与精简度评价

- **做的好的**：模块扁平、职责单一，无后台常驻服务；12 个功能开关集中定义在 `ui/src/features.ts` 且高风险功能（ExternalBackend、RemoteWorkspace、Terminal、LspDiagnostics）默认关闭；Rust↔TS 的镜像数据（`backend_presets.rs`↔`ui/src/backendPresets.ts`、脱敏规则）有测试对齐；所有网络入口都有连接数/请求体/缓存上限；密钥不落盘约束明确。
- **主要扣分**：不是"乱"，而是"胖且重复造小轮子"：6 个手写 HTTP 服务、27 个设置面板、4 个 ≥1800 行的 Rust 文件、3 个 ≥2000 行的前端文件、73 个补丁；运行效率上的问题几乎都指向同一个模式——**同步命令里顺手做重活**，以及**为简单性选择轮询/全量重算**。

## 5. 资源上限现状（已核实，正向）

| 资源 | 限额 | 位置 |
|---|---|---|
| 图片缓存 | 32 MB LRU | `image_cache.rs` `Default` |
| 配对网关 | 64 连接、8 KB head/body 限制 | `pairing.rs` |
| 本地控制 API | 16 连接、1 MB body | `local_control.rs` |
| 预览代理 | 16 连接、32 KB head | `preview_proxy.rs`（`MAX_HEAD`、`MAX_CONNECTIONS`） |
| html/media 静态服务 | 各 16 连接 | `html_preview.rs`、`media.rs` |
| 转录归档 | 每会话 20 条、16 MB | `transcript_archive.rs` |
| 日志 | 5 MB × 3 轮转 | `logging.rs` |
| 工作区快照 | 每会话 100 检查点、单文件 1 MB 阈值 | `snapshots.rs` |
| 符号索引 | 最多 5,000 文件、10 万符号 | `symbol_index.rs` |
| Shiki 语言缓存 | 最多 40 项 | `highlight.ts` |

## 6. 建议批次（本次未改代码）

1. **批次 A（低风险、收益最大）**：R2、R3、R5、R6、R1（命令改 async + spawn_blocking）。先补规格若有用户可见交互变化（加载/取消行为），每步跑 `scripts/presubmit.ps1`。
2. **批次 B**：R4（快照少量 git 子进程）、R7（LSP 常驻/超时整理，注意默认关闭）。
3. **批次 C（重复合并）**：D1+D2 统一 `local_http`、D4 抽组件、S3 换 SHA1 crate；纯重构，注明无用户可见行为变化。
4. **批次 D（长期）**：S1 拆 store/App/大组件、S2 补丁盘点、D3 hooks 单一事实来源、S4 体积优化。

## 7. 未验证与限制

- 未执行运行时采样（CPU/内存/启动耗时 profiling），效率结论基于调用链与代码事实；LSP 真实内存占用、安装包最终大小、内嵌引擎 strip/LTO 收益均未实测。
- 未逐行通读 73 个补丁内容，仅统计体量与命名；D3 的"未见对齐门禁"为待核实项。
- 未改动任何业务代码，未运行完整 presubmit（审计只读）；所有行号基于 `main @ f2ca04f`。

## 8. 修订状态（2026-12-17 本地批次）

> 本节记录后续实施结果，原始度量与发现保留为审计基线。

| 编号 | 状态 | 说明与验证 |
|---|---|---|
| R1–R7 | 已修订 | 依据前序修复提交 `6ba9510`、`820694b`：重 I/O 命令改 async/spawn_blocking、符号索引减写放大、快照缩短 git 调用、预览代理缓冲读、树刷新去重、LSP 进程收尾、云端/本地 IPC 减量。 |
| R8 | 已修订（部分保留） | `acp_bridge`/`pairing` 的监听 accept 改为阻塞 + 回环自连接唤醒（`stop` 标志置位后 `connect_timeout` 100 ms 唤醒），删除 `WouldBlock` 固定间隔睡眠；`PIPE_POLL=10 ms` 与 `REMOTE_PUMP_POLL=100 ms` 保留：Windows 匿名管道无读超时且 10 ms 轮询为低延迟取舍，远端泵 100 ms 已在审计建议范围内；未合并每连接线程。 |
| R9 | 已修订（受同步契约约束） | `appendText` 增加尾部同类条目快路径，其余仍保持不可变数组语义（旧审计已确认逐块批量会破坏 `store.test.ts` 与回放断言的同步可见契约）；`ChatPane` 抽出 `lastUser` 复用，`derivedHistory` 以最后一条 user 条目引用做缓存，查找文本/命中按条目 `WeakMap` 缓存并按更新条目失效；`turnDiffs`/`degradationReason` 实测仅扫描最后一个 user 之后的轮次片段，保持原实现。新增回归测试覆盖流式替换条目时查找命中刷新。 |
| D1/D2/D3 | 已修订 | 同 `6ba9510`、`820694b`：本地 HTTP/头解析/响应工具收口、静态服务与子进程收尾辅助共享、Claude hooks 夹具与 parity 测试。 |
| D4 | 已修订 | 抽出 `SubagentTaskRow`（子代理两面板共用）与 `ConnectionTestResult`（后端/远程连接设置共用，`showLive` 控制引擎信息）；设置面板实测约 20 个面板 31 处 `setSaving`/`setBusy`/`setLoading`，错误展示与取消语义各不相同，抽通用加载/保存 hook 收益不足、易引入隐式状态，故只保留共享 `errorText`；其余小重复未达合并阈值，保留。 |
| S1 | 已修订（持续拆分） | Rust：`backend.rs` → `backend_profile.rs`，`bootstrap.rs` → `bootstrap/remote.rs`，`remote_fs.rs` → `remote_fs/sftp_protocol.rs`，`acp_bridge.rs` → `acp_bridge/ws_protocol.rs`；UI：`store.ts` → `storeCatalog.ts`、`connectionNotifications.ts`（会话更新与自定义通知事件处理约 440 行，`store.ts` 再减约 380 行，保留 `GetState`/`SetState`/`ActiveSessionPatch` 类型导出），`App.tsx` → `app/appViewState.ts`、`app/useDictation.ts`、`app/useDrafts.ts`（App.tsx 再减约 165 行）、`app/useAppEffects.ts`（本地控制监听、窗口标题、回合完成/注意力通知、字号与主题同步、后端/远程状态事件约 250 行；App.tsx 净减 195 行至 2248 行（-216/+21），事件时序与降级保护保持不变），`RecipeSettings.tsx` → `recipeDraft.ts`，`SkillSettings.tsx` → `skillSettingsHelpers.ts`，`FilePreview.tsx` → `filePreview/rendering.tsx`；继续拆分 `App.tsx` → `app/useFilePreview.ts`（文件预览状态与邻居预加载效果 149 行，App.tsx 再净减 114 行至 2134）、`store.ts` → `state/storeHelpers.ts`（纯辅助函数 98 行，store.ts 再净减 89 行至 3422）、`RecipeSettings.tsx` → `components/settings/RecipeSubrecipeViews.tsx`（子配方草稿/新建视图与值对编辑器 328 行，RecipeSettings 再净减 270 行至 1581）；另将 15 个本地 `errorMessage` 定义及内联简单错误格式化统一到 `errors.ts` 的 `errorText`（保留本地化 `errorMessage` 语义不变）。拆分保持现有行为与测试；设置面板共享加载/保存 hook 经量化后决定不抽，后续仅按需拆分具体超大面板。 |
| S2 | 已盘点（保留决策文档） | 已有 `docs/goose/upstream-triage.md` 覆盖全部 73 个补丁（17 通用 / 45 灰色 / 11 私有）、可合并主题簇、首批试点候选与维护节奏；本轮不改补丁，避免无实测的合并/上游化改动。 |
| S3 | 已修订 | `Cargo.toml` 新增直接依赖 `sha1 = "0.11"`（传递依赖均已在锁文件，锁文件仅新增 `sha1` 一项；`Cargo.lock` 加 12 行），`ws_protocol.rs` 删除手写 SHA-1 改用 `Sha1::digest`；`docs/specs/m0-tauri-acp-skeleton/TECH.md` 复杂度跟踪记录被拒方案，`licenses/THIRD_PARTY_NOTICES.generated.md` 同步；`acp_bridge` 55 项测试（含公开向量与 RFC 6455）通过。 |
| S4 | 已修订 | 实测上游 `[profile.lean]`（`opt-level = "z"`、LTO `fat`、`codegen-units = 1`、`panic = "abort"`、`strip = "symbols"`）构建产物 `54,242,816` 字节，较 `--release` 的 `147,096,576` 字节减少 `92,853,760` 字节（63.1%）；7 次 `--version` 热启动中位数 `44.6 ms`（`--release` `54.1 ms`）；首次构建（含剩余依赖下载）`25m46s`。`scripts/build-goose.ps1` 已切换 `--profile lean` 与 `target\lean\goose.exe`，`docs/runbook.md` 记录实测数据；补丁兼容 73/73、完整 presubmit 22/22 通过。前端 Shiki 裁剪涉及离线能力，暂不改。 |

## 9. 保留项复核（2026-12-18）

- **R8（保留）**：监听 accept 已改为阻塞 + 回环自连接唤醒。`PIPE_POLL = 10ms` 用于 Windows 匿名管道无读超时的 `PeekNamedPipe` 轮询，`REMOTE_PUMP_POLL = 100ms` 同时承担 TLS 下游静默时冲刷客户端队列、plain 双向泵观察停止/空闲回收；`the_bridge_stop_ends_a_live_ws_tunnel` 等测试依赖该短超时并在远端无挂断时验证回收。继续降轮询间隔会抬高首包/控制帧延迟或需要重写为重叠 I/O + 事件取消；合并每连接线程需重构泵模型，风险大于当前实测空闲占用（审计基线已标为低功耗项），本轮不改。
- **D4（保留）**：`SubagentTaskRow`、`ConnectionTestResult` 已抽出。剩余设置面板实测约 20 个面板、31 处 `setSaving`/`setBusy`/`setLoading`，错误展示、取消语义与字段各不相同；小块多为字段/按钮不同的错误提示与页脚，抽通用 hook 或表单骨架会引入隐式状态与额外抽象，收益不足，本轮不改。
- **S1（继续拆分）**：本轮完成 `App.tsx` → `app/useFilePreview.ts`、`store.ts` → `state/storeHelpers.ts`、`RecipeSettings.tsx` → `components/settings/RecipeSubrecipeViews.tsx` 三处行为保持的拆分（详见第 8 节 S1 行）。剩余大文件的主体是 `store.ts` 的单一 `createState` 状态机、`RecipeSettings` 编辑表单与 `i18n.ts` 文案表；继续拆会切断共享闭包/状态或改变渲染边界，需要单独规格与更广测试，不在本轮机械拆分。
- **S2（保留）**：`docs/goose/upstream-triage.md` 已覆盖 73 个补丁并给出主题簇与上游化候选。补丁是有序栈，合并/重排会改变上下文与适用顺序，且当前本地门禁只验证补丁可应用，不运行 goose 侧测试；另 `v1.64.0` 最新标签的兼容失败在 `main` 基线已存在（`0001-windows-utf8-shell.patch` 上下文漂移），不能在无规格/无上游测试的情况下顺手改补丁，保留为长期专项。
- **S4（保留）**：sidecar 已切换上游 `[profile.lean]`，实测由 `147,096,576` 字节降至 `54,242,816` 字节（-63.1%）。Shiki 当前已按语言懒加载 33 种、仅缓存 40 项；再裁剪语言集合会直接减少支持的语法高亮语言（用户可见行为，需规格裁决），运行期下载又与离线/安全约束冲突，保留现有集合。
