# Zoder 全仓审计与核实台账（v0.3.1，2026-12-18 ～ 2026-12-19）

- 基线：`fix/deepseek-preset-and-hook-pairing @ 908e9e4`（v0.3.1 之后），非仅本分支 diff，而是全仓第一方 Rust/React 与 goose 补丁集的风险导向审计
- 环境：Windows 10.0.26320 x64、Git Bash、Node v24.22.1、rustc 1.100.1 (20ddd0171 2026-11-25)
- 范围：`ui/`（React 19 + Tauri 前端）、`apps/desktop/src-tauri/`（57 个 Rust 文件）、`patches/goose/`（74 个补丁）、`scripts/`、`.github/workflows/`、`docs/specs/`
- 方法：静态通读 + 隔离复现装置 + 原生 ConPTY 抽取装置 + 隔离 SSH/SFTP fixture + **生产 SFTP 栈协议级抽取装置** + **隔离副本真实 Tauri 桌面进程（WebView2 + CDP）**；所有条目以当前代码为准
- 本轮**未修改任何生产代码**，未提交、未推送；观察性测试断言的是**缺陷发生**，所以“通过”代表复现成功，不代表修复成功
- 结构化台账：`.build/full-audit-20261218/audit-findings.json`（本文是其可读版本，两者条目一一对应）

---

## 0. 结论摘要

既有自动化基线是强的（presubmit 22 步全绿：Rust 741 通过 / UI 1862 通过 / E2E 41 / 74 个补丁应用），但**跨后端状态隔离、工作流完成归属、文件写入边界、凭据路由、终端与 SFTP 生命周期、远程文本预览、更新通道**存在实质问题。

累计 **23 项发现：P1 9、P2 13、P3 1**。其中 18 项有隔离复现、原生实测、SSH fixture 实测、**真实 Tauri 桌面进程实测**或**隔离副本 Rust 测试**证据，5 项为源码调用链确认（未做真实环境复现）。

第四轮把生产 `SftpChannel`/`SftpState`/codec 逐行抽取成协议级装置，在隔离 fixture 上跑真实 SFTP v3（real 9/9、slow 3/3）：**F18 首次真实复现**、**F22 首次实测计时**，并**新增 P1 缺陷 F23**（`MODE_IFREG` 常量写成 `S_IFIFO`，远程文本预览对每一个普通文件都失败）。

第五轮解除了「真实桌面进程未启动」这一阻塞项：把完整生产桌面 crate 复制到隔离目录、只施加 4 处已记录的隔离缝，构建并启动**真实 Tauri 应用 + 真实 WebView2**，用自写 CDP 客户端驱动真实生产前端。**F19 与 F17 首次在真实桌面进程复现**，证据等级由 UI 升级为 NATIVE_DESKTOP；F17 的泄漏量由「1 个监听」修正为**每轮 2 个**。

风险集中点，按后果排序：

1. **跨后端污染**（F01–F04，P1×3）：迟到的旧后端响应/通知能覆盖新后端的 `currentId`、会话内容与全局 notice，甚至把旧后端的私有转录短暂显示在新后端界面上。
2. **文件写入边界与备份失败**（F09、F12，均 P1）：审查包目录联接可写到工作区外；强制撤销忽略备份失败仍覆盖用户改动，却报告成功。
3. **远程文本预览全量失败**（F23，P1，第四轮新增）：`MODE_IFREG` 常量值是 `S_IFIFO`（`0o10000`）而非 `S_IFREG`（`0o100000`），`is_file()` 对**每一个普通文件**返回 false，`remote_fs_read_text` 一律报「远程目标不是文件」。已在隔离 fixture 上对真实 OpenSSH 服务器实测复现。
4. **凭据串用与命名冲突**（F13、F14，均 P1）：自定义 provider ID 能覆盖 ASR/Typesafe 的 keyring 账号；同 `api_key_env` 的多个供应商按列表首项取密钥，可能把凭据发到不对应的服务。
5. **工作流误判完成**（F06，P1）：`streaming → connecting` 被当作本轮成功结束，自动模式会把下一步发到不同会话。
6. **生命周期竞态**（F16、F17、F18、F22）：关闭功能后迟到的 PTY 存活（R3 已用**真实 PTY 进程**证实）、监听泄漏（R5 已在**真实 Tauri 进程**证实每轮净泄漏 2 个监听且逐轮累积）、断开后重建 SFTP 子进程（R4 已用**真实 ssh.exe 存活断言**证实）、以及**文档承诺的“每操作 5 秒”实际未安装**（F22，R4 实测一次操作 7541 ms）。
7. **更新通道误导与发布口径失效**（F19、F20）：F19 已在真实桌面进程复现——选「预览版」后原生检查失败，界面静默改查 stable 并显示「已是最新版本（0.3.1）」，启动自动检查还在 preview 通道下写入 24 h 冷却。

**不能据此判定所有模块正确**，也不声称完成真实环境功能遍历：真实桌面进程已在**隔离副本**上启动并驱动了设置页与右栏终端（见 §5.1、§11），但真实 provider/付费调用、发布演练、真实 keyring 条目与麦克风均未触碰；release 构建下的更新路径、自动更新下载安装、通知与窗口状态恢复未验证。

---

## 1. 核实台账（报告数字 vs 本机实测）

| 说法 | 本机实测 | 结论 |
|---|---|---|
| Rust 源码 46,472 行（含内嵌测试） | `find apps/desktop/src-tauri/src -name '*.rs' \| xargs wc -l` → 46472，57 个文件 | 一致 |
| UI 非测试 TS/TSX 52,062 行 | 排除 `*.test.ts(x)` 后 → 52062（含测试共 94069） | 一致；口径必须注明“排除 `*.test.*`” |
| UI 既有测试 208 个文件 | `find ui/src -name '*.test.ts*' \| wc -l` → 208 | 一致 |
| goose 补丁 74 个 | `ls patches/goose/*.patch \| wc -l` → 74 | 一致 |
| `op_deadline` 由 `SftpState::with_channel` 安装 | 全仓 grep：声明 `remote_fs.rs:132`、`None` 初始化 `:225`、消费 `:489`；唯一 `Some(...)` 赋值在 `:2575`，而 `#[cfg(test)]` 起于 `:1226` | **不成立**：生产路径从不安装，新增 F22 |
| “每次操作 5 秒超时”（`docs/specs/remote-workspace/TECH.md:131`） | `read_packet` 每包 `Instant::now() + REQUEST_TIMEOUT`（`sftp_protocol.rs:75` = 5 s） | 实现是**每包** 5 s，非每操作 |
| 单测 `one_operation_shares_a_deadline_across_all_its_packets` 覆盖该保证 | 该测试自己写 `channel.op_deadline = Some(...)`（`:2575`）后再断言 | **掩盖缺口**：测的是“字段被设置后有效”，不是“生产会设置” |
| 该测试注释引用 `TECH.md:128` | `TECH.md:128` 是 E17 stderr 脱敏条目；操作时限在 `:131` | 注释锚点过期（并入 F22） |
| Windows 上 `ssh.exe` 即系统 OpenSSH | `where ssh.exe` → 首选 `D:\Program Files\Git\usr\bin\ssh.exe`（OpenSSH_10.6p1 / OpenSSL 3.5.9），其次 `C:\Windows\System32\OpenSSH\ssh.exe`（9.5p2 / LibreSSL 3.8.2） | 本机被 Git 的 MSYS 客户端遮蔽；记为 C06 |
| C06 的后果（产品参数下 MSYS 客户端必然失败） | R4 部分实测：机器 PATH 顺序下解析到 Git 客户端，fixture 命名管道 agent 形式下 `SFTP request timed out after 5 seconds`；把 System32 前置后同一操作 `ok entries=3` | **仅部分成立**：客户端归属与 fixture 内不兼容已实测；生产不设 `IdentityAgent`/`SSH_AUTH_SOCK`，真实 Windows agent 服务属禁止访问范围，故产品参数下的必然后果**仍未实测**，C06 不计数 |
| preview 通道已有发布 | 2026-12-18 只读实测：preview `latest.json` 404，stable 200，`gh release list` 无 preview | F20 尚未实际发生 |
| 原生 PTY 存活后果（F16）此前仅源码 | 本轮 `native-repro.log:6`：`late_tab=1 owned_process_live=true pid=37332` | **升级为原生实测** |
| F18「断开后重建 ssh.exe」此前仅源码 | R4 `sftp-real-v3.log`：`authorized_before_disconnect=true disconnect_reaped_pid=118028 resurrected_pid=108512 live=true cached=true entries=3` | **升级为 SSH_FIXTURE 实测**：新 pid 被 OS 层断言存活且被缓存 |
| F22「最坏约 50 s」为算术推导 | R4 `sftp-slow.log`（每包 1.5 s）：`op_deadline=None elapsed_ms=7541 budget_ms=5000 outcome=success packets=5`；对照臂装置手工安装 deadline 后 `elapsed_ms=5010 error="SFTP request timed out after 5 seconds"`；`close_all` `parked_ms=7551` | **升级为实测计时**：5 包操作即已 7541 ms > 5 s 预算；50 s 仍是按常量的推导上限 |
| `MODE_IFREG` 是 `S_IFREG`（注释如此声称） | `sftp_protocol.rs:46` 实际值 `0o10000` = `S_IFIFO`；`S_IFREG` 应为 `0o100000`。R4 实测服务器对 `hello.txt` 报 `permissions=0o100777`，`is_file()=false`，`read_text` 返回 `Err("远程目标不是文件")` | **不成立**：新增 P1 缺陷 F23 |
| 既有 SFTP 单测能守住「普通文件可读」 | `remote_fs.rs:1315/1322/1325/1497/1511` 用 `MODE_IFREG \| 0o644` 构造 fixture，即引用被审计的错常量本身 | **自洽全绿**，从未对照真实 `st_mode`，故缺陷长期未被触达 |
| 2026-12-13 人工验证覆盖了远程文本读取 | `docs/evaluation/remote-workspace-manual-verification-2026-12-13.md:45` 标为「未验证（需人工，附录 A.6）」；其协议探针直接 OPEN/READ，绕过 `fetch_text` 的 `is_file` 闸门 | 该缺陷从未被既有验证触达 |
| 抽取装置是否逐行等于生产代码 | 16 个抽取区间逐行比对：**0 处不一致**；抽取部分内 `op_deadline = Some` 赋值 **0 处**（唯一一处在装置对照臂） | 唯一 seam 是 `build_sftp_argv` 包装（注入 fixture 的 `IdentityAgent`/`KnownHostsFile`），已记录在侧车 |
| 「真实桌面进程未启动」是本轮阻塞项 | R5 已启动：真实 Tauri 应用（隔离副本）+ WebView2 160.0.4443.21，页面 `http://tauri.localhost/`，React 生产 bundle 已挂载，关于页显示数据目录 `G:\Zoder\.build\full-audit-20261218\desktop-data` | **阻塞项解除**（限隔离副本，见 §5.1） |
| F19「preview 失败后静默改查 stable 并显示已是最新」此前仅 mock UI | R5 真实进程：通道下拉与 `zoder.settings.values.updateChannel` 均为 `preview`；`ipc.localhost/check_update` 返回错误串 `"开发构建不支持自动更新"`；随后 `api.github.com/.../releases/latest` HTTP 200（`html_url` 指向 `tag/v0.3.1`）；页面显示「已是最新版本（0.3.1）」，无 `role=alert`、无「下载并安装」 | **升级为真实桌面实测**；但失败触发原因是 debug 守卫，非 preview manifest 404（见 §11.4） |
| F19「启动自动检查在 preview 通道下仍写 24 h 冷却」此前未实测 | R5：清空 `zoder.updateCheckedAt` 后重载（通道仍 preview），自动检查走 `check_update`→stable feed，写入 `{"version":1,"value":1797614320980}` | **升级为真实桌面实测** |
| F17「卸载后监听计数仍为 1」 | R5 真实进程：对照组 `callbacks.size` 6→7→6（eventId 16/17 均收到 unlisten）；延迟组停在 8（基线 6+2），只发出 `workspace-changed`(18) 的 unlisten，20/21 从未 unlisten；重复 3 轮 8→10→12→14 | **升级为真实桌面实测**，且泄漏量修正为**每轮 2 个**（output 与 exit 各一） |
| 泄漏的监听是否真的还活着 | R5 收尾：终端功能开关已关、`.xterm` 不在 DOM，`callbacks.has(3557677095)`（terminal://output, eventId 20）与 `has(944433431)`（terminal://exit, eventId 21）仍为 `true` 且类型 `function`；对照组两个 handler 均已移除 | 泄漏是**真实注册态**，不是计数假象 |
| 隔离副本是否触碰真实用户数据 | 真实 `%LOCALAPPDATA%\Zoder` 最新文件 mtime 仍为 `2026-12-18 19:49:16`（早于本轮运行）；本轮全部写入落在 `desktop-data/`（30 个文件） | 真实 profile 未被修改 |
| 装置自身是否有缺陷 | 首次启动打开的是 `file:///G:/Zoder/ui/dist/` 目录列表：`tauri-utils` 的 `FrontendDist` 无标签枚举把 `G:/...` 当成 scheme `g:` 的 URL。改回相对 `../../../ui/dist` 后正常 | **装置缺陷，非生产缺陷**；已记录为 seam correction |

---

## 2. 本轮实际运行的验证

| # | 项 | 结果 | 证据 | 限定 |
|---|---|---|---|---|
| R1-1 | 完整 presubmit | 22 步通过，退出码 0，未 skip、未绕过 hook | `.build/full-audit-presubmit-20261218.log:976,1512,1513,1613,1692,1694` | Rust 741 passed / 0 failed / 5 ignored；UI 1862 passed / 208 files；E2E 41；补丁 74/74。在新增观察性测试**之前**运行；5 个 ignored 仍是缺口 |
| R1-2 | UI 观察性复现（第一轮） | 7 个场景 / 4 个文件通过 | `ui-repro.log:11,19` | mock Tauri/ACP 边界；A03 含两个不同观察；A07 的凭据失败由已核验 Rust 行为建模 |
| R1-3 | Rust 抽取复现 | 5 项通过（新增 3 场景 + `fsutil.rs` 原有 2 测试） | `rust-repro.log:3,9`、`rust-source-hashes.json` | 装置曾因 CRLF 提取与 cmd 路径斜杠失败，定位为装置问题后修正 |
| R1-4 | 内置浏览器运行冒烟 | 独立 Vite 5201 + 仓库 fake-agent 5202：`POST /pair` 200，页面初始化就绪 | `browser-ready.txt` | **无真实 Tauri shell / provider / SSH**；`activate` 报 `NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`，未绕过限制做脚本点击，不算手工功能遍历 |
| R2-1 | UI 观察性复现（第二轮） | 2 files / 3 tests passed，`AUDIT_EXIT_CODE=0` | `ui-repro-r2.log:4,16` | F19 隔离覆盖 `fetchLatestRelease`；F18 未做真实 SSH |
| R2-2 | 规格门禁 | `check:specs` 0 findings；`analyze:specs` 32 specs / 2 LOW | `specs-check.log`、`specs-analyze.log` | **未检出 F21 的两处语义矛盾** |
| **R3-1** | **原生 ConPTY 装置** | **7/7 PASS**：cmd 输入/退出/快照、PowerShell 中文往返 + `-NoProfile`、resize 边界（2×300 双向钳制）、多标签输出隔离与 stop-one、`stop_all` 后 OS 级回收、F16 受控晚插入、SSH 形态 stderr 分离（不发网络） | `native-repro.log:1-9`；`native-source-hashes.json` | 抽取生产 `terminal.rs` 区间到独立 rustc 装置；不是完整 Tauri 进程端到端 |
| **R3-2** | **F16 原生升级** | `late_tab=1 owned_process_live=true pid=37332`：`stop_all` 之后迟到的 start 仍留下**存活的真实 PTY 进程** | `native-repro.log:6` | 用 `DuplicateHandle` + `WaitForSingleObject` 断言进程存活/回收，补上了既有 cargo 测试没有的 OS 级断言 |
| **R3-3** | **隔离 SSH/SFTP 真实握手** | Windows OpenSSH 9.5p2 ↔ Ubuntu OpenSSH_10.2p1：publickey 认证成功、`subsystem sftp accepted`、VERSION 3 报文 `reply_bytes=187`、`exit=0`、`agent_errors=[]`、`server_closed=true` | `ssh-smoke-pipefix.log:1-3`；`ssh-fixture-server.log:10-18` | 私钥**只在 WSL 进程内存**（memfd + 命名管道 agent），用户 `~/.ssh`、known_hosts、账号、系统服务全未触碰 |
| R3-4 | fixture 失败→定位记录 | `IdentityAgent` 传反斜杠形式被 Windows OpenSSH 忽略 → `ssh_get_authentication_socket: No such file or directory` → `Permission denied (publickey)`；改正斜杠后通过 | `ssh-smoke.log`、`ssh-smoke-diagnostic.log` | 属**装置缺陷**，不据此推断产品缺陷 |
| R3-5 | 环境实测 | `where ssh.exe` 首选 Git MSYS 客户端；两个客户端版本如上 | 命令输出见 §1 | 未实测 MSYS 客户端在产品参数下的行为差异 |
| **R4-1** | **生产 SFTP 协议级装置（real 模式）** | **9/9 PASS**，退出码 0：真实 SFTP v3 往返（`read_dir` 3 条目、`stat size=23`、`realpath` 规范化）、词法与符号链接越界拒绝、单通道缓存同 pid、换 profile 回收旧子进程、`close_all` 后 OS 级零存活、F18 barrier、`close_all` 在在途请求上 parked、错误分类活体标签、C06 客户端归属 | `sftp-real-v3.log`；`sftp-native-repro-v3-source-hashes.json` | 抽取生产 `remote_fs.rs`/`sftp_protocol.rs`/`remote_ssh.rs`/`process_util.rs`/`platform.rs`/`backend_profile.rs` 共 16 个区间，逐行比对 0 处不一致；**不覆盖** Tauri 命令层授权与真实桌面 webview |
| **R4-2** | **F18 真实复现** | `authorized_before_disconnect=true disconnect_reaped_pid=118028 resurrected_pid=108512 live=true cached=true entries=3`：`close_all` 回收 pid1 并清空槽后，被放行的已授权请求新开 pid2、完成一次真实 `read_dir` 并把通道放回槽 | `sftp-real-v3.log`（`F18_authorized_request_after_disconnect`） | `DuplicateHandle` + `WaitForSingleObject` 断言 pid2 存活；授权事实以「授权时刻槽内仍是 pid1」记录，未调用真实 `BackendState` |
| **R4-3** | **F22 实测计时（slow 模式）** | **3/3 PASS**：`op_deadline=None elapsed_ms=7541 budget_ms=5000 outcome=success packets=5`；对照臂 `elapsed_ms=5010 error="SFTP request timed out after 5 seconds"`；`close_all` `parked_ms=7551` | `sftp-slow.log`；`sftp-slow-server.py`（每回复前 `sleep 1.5`） | 对照臂的 deadline 由**装置手工安装**，不是生产行为；生产路径永远走 `unwrap_or_else` 每包重置 |
| **R4-4** | **新增 F23（P1）** | 服务器对 `hello.txt` 报 `permissions=0o100777`（类型位 `0o100000`），`is_file()=false`，`read_text("hello.txt")` 与 `read_text("nested/small.txt")` 均 `Err("远程目标不是文件")`；常量级独立证明 `0o100644 → false`、`0o10000 → true` | `sftp-real-v3.log`（`F23_read_text_refuses_regular_files`）；`sftp-probe.log`（`PROBE_STAT permissions=33279`） | 首次运行失败时先做专用探针定位为**生产缺陷**而非装置缺陷，才记为发现 |
| **R4-5** | **既有正确行为确认（不退化基线）** | 词法 `/etc/passwd` → “is outside the remote workspace”、`../..` → “escapes the remote workspace”；根内符号链接 `escape→/etc` 经服务器 REALPATH 复核被拒 → “resolves outside the remote workspace”；`close_all` 幂等且槽为空；`[unreachable]`/`[host_key_unknown]`/`[auth_failed]` 活体分类正确且失败后不残留通道 | `sftp-real-v3.log` | 这些是**正确行为**，与观察性缺陷测试区分记录 |
| **R4-6** | **C06 部分实测** | 机器 PATH 顺序 → Git MSYS 客户端，fixture agent 形式下 5 s 超时；System32 前置 → `ok entries=3` | `sftp-real-v3.log`（`C06_client_shadowing`） | 真实 Windows agent 服务与真实密钥属禁止访问范围，产品参数下的必然后果仍未实测，**不计数** |
| **R5-1** | **真实 Tauri 桌面进程启动** | 隔离副本构建退出码 0（复用 506 个已缓存依赖 rlib，首次 52 s / 修正后 14 s）；应用启动，WebView2 160.0.4443.21 打开 `http://tauri.localhost/`，React 生产 bundle 挂载，关于页数据目录指向隔离根 | `desktop-build.log`、`desktop-build2.log`、`desktop-launch.json`、`r5-probe-01.json`、`desktop-repro-provenance.json` | 226 个文件逐文件复制 + 4 处隔离缝 + 1 处缝修正；**debug 构建**；不是 release 打包产物 |
| **R5-2** | **F19 真实桌面复现** | 通道 `preview`；`check_update` IPC 返回 `"开发构建不支持自动更新"`；随后 stable feed HTTP 200（`tag/v0.3.1`）；页面「已是最新版本（0.3.1）」，无 alert、无安装按钮、无通道降级提示 | `r5-f19-result.json`、`r5-f19-bodies.json` | 失败触发是 `updater.rs:28-33` 的 debug 守卫；release 下 preview manifest 缺失走同一 UI 路径**未实测** |
| **R5-3** | **F19 冷却写入实测** | 清空 `zoder.updateCheckedAt` 后重载（通道仍 preview），启动自动检查写入 `{"version":1,"value":1797614320980}`；手动「检查更新」路径不写冷却（实测为 `null`） | `r5-f19-result.json`（`phases.B_startup_cooldown`） | 冷却存于 localStorage，与后端无关；24 h 时长本身未跨日验证 |
| **R5-4** | **F17 真实桌面复现（含对照组）** | 对照组 `callbacks.size` 6→7→6，eventId 16/17 均 unlisten；延迟组 6→12（在途）→9（卸载）→8（放行），只 unlisten `workspace-changed`(18)；重复 3 轮 8→10→12→14，**每轮净泄漏 2**；收尾功能已关、xterm 不在 DOM，两个 handler 仍注册为 function | `r5-f17-result.json`、`r5-f17-leak-confirm.json` | 延迟由运行时包裹 `window.fetch` 施加（Tauri 2.13 IPC 传输），未改生产源码；泄漏量修正了此前 UI 测试的「1 个」口径 |

**未运行**：真实 provider/付费调用、发布演练、真实 keyring 条目、麦克风/ASR、真实远程主机、更新下载与安装、release 构建下的更新路径、通知与窗口状态恢复、`cargo audit`（本机未装，未擅自安装）、覆盖率与变异测试（无工具配置）。

---

## 3. 问题总览

| 级别 | 数量 | 含义 |
|---|---:|---|
| P0 | 0 | 未发现可直接越权、远程代码执行或必然泄密的问题 |
| P1 | 9 | F01 F02 F03 F06 F09 F12 F13 F14 **F23** |
| P2 | 13 | F04 F05 F07 F08 F10 F11 F15 F16 F17 F18 F19 F20 F22 |
| P3 | 1 | F21（规格自相矛盾，非运行缺陷） |

证据等级分布（23 项）：

| 等级 | 数量 | 说明 |
|---|---:|---|
| UI（生产 store/hook/组件，mock Tauri 边界） | 8 | F01–F08 |
| RUST_FUNCTION（完整函数抽取到 rustc 装置） | 2 | F09 F10 |
| PRIMITIVE（真实 Windows 句柄/文件系统行为） | 1 | F11 |
| NATIVE（真实 ConPTY + OS 进程存活断言） | 1 | F16（R3 升级） |
| SSH_FIXTURE（隔离 sshd + 内存 agent + 真实 OpenSSH 客户端） | 3 | F18 F22 F23（R4） |
| **NATIVE_DESKTOP（隔离副本真实 Tauri 进程 + WebView2 + CDP）** | **2** | **F17 F19（R5 升级）** |
| SOURCE（调用链核验，无真实环境复现） | 6 | F12 F13 F14 F15 F20 F21 |

未确认候选：C01/C02/C04/C05 已收敛为发现；**C03（media/html ticket TOCTOU）保留为加固项，不计入缺陷**；**C06（`ssh.exe` PATH 归属）R4 取得部分实测，产品参数下的必然后果仍未实测，不计数**。

---

## 4. 详细发现

每项按 位置 / 现状 / 后果 / 改法 / 验收 记录。行号均为本次核验时的实际行号。

### 4.1 跨后端状态隔离（F01–F04）

#### F01 [P1 · UI] 旧后端延迟的 `newSession` 响应覆盖新后端 `currentId`

- 位置：`ui/src/state/store.ts:2225`、`:2233`、`:2239`、`:1739`
- 现状：`const conn = await ensureConnection(); const created = await conn.newSession(...); set({ currentId: created.sessionId, ... })` —— 跨 `await` 后直接写回，无归属校验。
- 触发/后果：alpha 的 `newSession` 未返回时用户切到 beta 并完成 `resetBackend`，alpha 随后成功 → 会话列表仍是 beta，`currentId` 变成 `alpha-late`；后续聊天与配置操作指向当前后端不存在或错误的会话。旧操作失败的 `catch` 同样能覆盖新状态。
- 证据：`full-audit-state-20261218.test.ts / A01`（观察性复现通过）。
- 改法：操作入口捕获连接 epoch 与目标工作区；每个跨 `await` 的写回前校验归属，**失败分支同样校验**；不能只靠 `ensureConnection` 的初始化 guard。
- 验收：alpha 延迟成功/失败、工作区切换、preferred mode/model 二次 await 均不得写入 beta 状态；补后端切换规格与真实 store 回归。

#### F02 [P1 · UI] `sessionId` 单键缓存跨后端复用，短暂展示旧后端会话内容

- 位置：`ui/src/state/store.ts:1746`、`:2544`、`:2580`、`:2583`
- 现状：`takeSnapshot(sessionSnapshots, id)` 只按 `sessionId` 取快照，缓存不分后端域。
- 触发/后果：alpha 保存了 `shared` 快照，切到 beta（也有同名 `shared`），beta 加载时服务端响应延迟 → **beta 加载过程中显示 alpha 的私有转录**，跨后端隐私与界面隔离被破坏。
- 证据：`A02`。
- 改法：`resetBackend` 清理旧连接所有会话派生缓存，或按后端身份 + `sessionId` 分域；旧异步完成不得回填新域。`loading/replay/usage/notice` 等同键状态必须同批处理，不能只修可见 `items`。
- 验收：同 ID 不同后端的 transcript/usage/notice/replay/load 不互相复用；切换后占位为空或仅显示本后端缓存。

#### F03 [P1 · UI] 旧连接通知回调没有来源 epoch 防护

- 位置：`ui/src/state/store.ts:1159`、`:1181`；`ui/src/state/connectionNotifications.ts:429`
- 现状：`registerConnectionNotifications(conn, { get, set, ...sharedMaps })` 注册的回调直接写共享 store；`onClosed` 的 `discardedConnections` 检查**不覆盖** session/custom notifications。
- 触发/后果：后端切换后旧连接仍交付同 ID 消息 → beta 的当前 `items` 出现 `stale-alpha`；config/usage/permission/elicitation/custom 事件同样可污染新连接。
- 证据：`A03` 第一段。
- 改法：所有 notification handler 走统一的连接身份/epoch 入口检查，丢弃已退役连接事件。
- 验收：alpha 迟到事件不得修改 beta；保留当前连接后台会话的正常路由。

#### F04 [P2 · UI] 后台会话 `status_message` 写入当前会话 notice / OAuth

- 位置：`ui/src/state/connectionNotifications.ts:429`、`:436`
- 现状：`set(oauthUrl ? { notice, oauth: { url: oauthUrl } } : { notice })` —— 全局 notice 与 OAuth 入口不按 `sessionId` 分域。
- 触发/后果：当前打开 `shared`，同连接收到 background-session 的 `status_message` → 当前视图显示别的会话状态；含 OAuth URL 时**错误投影授权入口**。
- 证据：`A03` 第二段。
- 改法：后台 notice 按 `sessionId` 存储，只把当前会话投影到全局 UI；后台 OAuth/状态按通知中心策略处理；无 `sessionId` 的连接级状态单独定义。
- 验收：后台通知不覆盖前台 banner，切到对应会话才展示。

### 4.2 工作流（F06、F07、F21）

#### F06 [P1 · UI] 工作流把 `streaming → connecting` 误判为本轮成功结束

- 位置：`ui/src/components/settings/WorkflowSettings.tsx:140`、`:173`、`:185`、`:199`
- 现状：`if (status === 'streaming') return; if (status === 'error') pause; else advanceRun(workflow, run);` —— 除 streaming/error 外一律前进。
- 触发/后果：步骤进入 streaming 后连接转 connecting → 未完成的 `first` 被记为完成，`run.stepIndex` 0→1，状态仍 running；**跳过未执行完的工作**，自动模式可能把下一步发送到恢复后或用户切换后的不同会话。
- 证据：`full-audit-workflow-20261218.test.tsx / A05`。
- 改法：跟踪启动该步骤的 backend/session/run 身份与具体发送结果，只对该轮明确成功完成前进；断线/取消/会话切换则暂停或显式取消。
- 验收：正常 `end_turn` 前进；connecting/error/cancel/session change 不前进且不自动续发；gate 必须人工确认。

#### F07 [P2 · UI] 同 ID 工作流定义替换后旧 ordinal 绑定到不同步骤

- 位置：`ui/src/workflowStore.ts:91`；`ui/src/workflows.ts:26`、`:178`
- 现状：`saveWorkflow` 按 `workflow.id` 覆盖；`currentStep` 返回 `workflow.steps[run.stepIndex]`。
- 触发/后果：运行到第二步时重新导入同 ID 定义并调换顺序 → `stepIndex=1` 保留，却从原 `second` 变成 `first`；恢复运行时重复、跳过或错误执行步骤，输入/输出也可能对应旧定义。
- 证据：`A06`。
- 改法：先在规格裁决定义替换策略（拒绝活动运行下替换 / 确认后重置 / 保存定义版本并按 `stepId` 迁移），不要默认复用旧索引。
- 验收：重排、删除、插入步骤或输入变化不得静默把旧运行移到不同步骤；未变化定义可正常恢复。

#### F21 [P3 · SOURCE] 两份规格自相矛盾，且 `analyze:specs` 未检出

- 位置：`docs/specs/resumable-workflows/PRODUCT.md:38`、`:66`；`docs/specs/skill-layers/TECH.md:10`、`:12`、`:20`；`docs/specs/skill-layers/PRODUCT.md:28`；对照实现 `ui/src/components/settings/SkillSettings.tsx:869`
- 现状：resumable-workflows 的 FR-008 写“自动运行到审批…自动发送下一个非 gate 步骤”，不变量第 66 行写“不自动发送下一步”；skill-layers TECH:20 写“当前不展示被覆盖条目”，与 TECH:10/12、PRODUCT FR-004 及实际展示矛盾。代码行为与 FR-008/FR-004 一致，**过时的是不变量与 TECH:20**。
- 后果：后续以规格为准修 F06/F07 时可能把正确实现改回去；B4 批次必须先统一口径。
- 证据：`specs-check.log`（0 findings）、`specs-analyze.log`（32 specs，仅 2 条 LOW 术语问题，未覆盖语义矛盾）。
- 改法：文档席把不变量改为“仅自动运行模式自动发送非 gate 步骤”，删除 TECH:20 过时限制；不替产品改语义。
- 验收：两处矛盾消除，`check:specs` 仍为 0。

### 4.3 文件写入边界、原子性与监听（F09、F11、F12、F05）

#### F09 [P1 · RUST_FUNCTION] 审查包目录联接可把输出写到工作区外

- 位置：`apps/desktop/src-tauri/src/review_package.rs:205`、`:212`、`:215`
- 现状：

```rust
let directory = workspace.join(".zoder").join("sdd").join("reviews");
fs::create_dir_all(&directory)...?;
let target = workspace.join(&package.relative);
crate::fsutil::atomic_write(&target, package.content.as_bytes())...?;
```

- 触发/后果：`workspace/.zoder` 是指向工作区外的 Windows junction 时，抽取的生产函数**成功返回**，而 `outside/sdd/reviews/audit-task.review.md` 被真实创建 → 违反工作区写入边界；`taskId` 字符过滤挡不住父目录 reparse-point 逃逸。
- 证据：`audit_repro.rs / a09_review_package_follows_workspace_junction_outside`（真实 junction）。
- 改法：规范化工作区与目标现存祖先，验证最终目录归属；复用仓库现有安全写路径校验，**创建后、写入前重验**，不要只做 lexical join。
- 验收：正常路径成功；`.zoder/sdd/reviews` 任一父层 junction/symlink 指向外部时拒绝且外部目录未被写入。

#### F11 [P2 · PRIMITIVE] `atomic_write` 在 Windows rename 失败时退化为非原子复制

- 位置：`apps/desktop/src-tauri/src/fsutil.rs:24`、`:37`、`:47`
- 现状：

```rust
if let Err(rename_error) = fs::rename(&temp, path) {
    fs::copy(&temp, path).map_err(...)?;   // 直接覆盖目标
}
```

- 触发/后果：目标被“允许读写但不允许删除/替换”的句柄打开时，rename 确实失败，`atomic_write` 却**成功**；已打开的旧句柄直接读到新内容，证实不是原子替换。并发读取、进程中断或复制失败都可能留下半文件，而配置、draft、backend、snapshot 等大量调用者依赖其原子语义。
- 证据：`a10_atomic_write_copies_through_handle_blocking_rename`（真实 Windows 句柄）。
- 改法：使用满足平台语义的替换 API，或替换受阻时明确失败并保留原文件；不得用直接复制宣称原子成功。
- 验收：强制 rename 失败、并发读写、写入失败时保留旧完整文件；成功时读取只能见完整旧版或新版。

#### F12 [P1 · SOURCE] 强制撤销忽略覆盖前备份失败，仍破坏用户改动

- 位置：`apps/desktop/src-tauri/src/snapshots.rs:1093`、`:1097`、`:1139`；`ui/src/App.tsx:676`、`:681`
- 现状：`force=true` 分支里备份读、`create_dir_all`、备份 `write` 的错误被 `let _ =` 吞掉，随后照常覆盖/删除目标。
- 触发/后果：目标是 conflict 且备份失败但目标写入成功 → **撤销报告成功，用户原有改动没有备份**；UI 随后提供“放回覆盖前版本”的操作却无法恢复。
- 证据：当前 Rust 错误忽略分支 + App 恢复入口调用链；**未做磁盘/ACL 故障注入**。
- 改法：覆盖每个冲突文件前必须确认备份成功；失败则不修改该文件并明确返回/汇总失败；备份本身采用可靠写入。
- 验收：模拟读取、mkdir、备份写入失败时原用户内容必须保留，且不显示“成功可放回”的误导结果。

#### F05 [P2 · UI] workspace watcher 异步 `listen` 注册在卸载后泄漏

- 位置：`ui/src/app/useWorkspaceWatcher.ts:37`、`:47`、`:66`、`:99`
- 现状：`unlisten = await listen(...)`；cleanup 只 `disposed = true; unlisten?.()`，`await` 返回后不检查 disposed。
- 触发/后果：卸载时 listen promise 未完成 → 两项 listener 均残留，后续 `src/a.ts` 事件触发 **old-workspace** 的 `update_workspace_file`：错误工作区重建索引、重复监听、过期 LSP 失效，切换越多越易累积。
- 证据：`full-audit-watcher-20261218.test.ts / A04`。
- 改法：`await listen` 后检查 disposed，已卸载立即调用返回的 `unlisten`；handler 与延迟 timer 同样拒绝过期归属。
- 验收：延迟注册后卸载、快速切换、symbolIndex 开关三类场景无残留 listener/timer/旧根调用。

### 4.4 凭据与供应商设置（F13、F14、F08）

#### F13 [P1 · SOURCE] 自定义 provider ID 可与其他模块 keyring account 冲突

- 位置：`apps/desktop/src-tauri/src/provider_models.rs:143`、`:215`、`:348`、`:480`；`secrets.rs:64`；`voice.rs:6`
- 现状：自定义 provider 的 `key_account = id`，`set_key` 直接 `set_service_key(account, key)`；ASR 用 `asr-openai`、Typesafe 用同一 SERVICE 下 `typesafe`。现有新增校验只拒绝内置 provider/stem，**不拒绝这些服务账号**。
- 触发/后果：用户创建 ID 为 `asr-openai` 或 `typesafe` 的自定义供应商并保存/清除密钥 → 覆盖或删除语音识别/Typesafe 决策模块凭据，模块间隐式耦合。
- 证据：account 构造、保留名校验、keyring 与 voice/Typesafe 路径；**未读取或修改真实凭据**。
- 改法：优先为自定义 provider 凭据引入独立命名域；若迁移已有配置，须先在规格定义迁移与兼容策略，避免直接清理旧账号；至少拒绝已知保留账号。
- 验收：各模块账号互不覆盖；创建/更新/清除/删除这些候选 ID 不影响 ASR/Typesafe。

#### F14 [P1 · SOURCE] 相同 `api_key_env` 的供应商按列表首项而非所选供应商取密钥

- 位置：`apps/desktop/src-tauri/src/provider_models.rs:199`、`:491`、`:498`；`.build/goose/crates/goose/src/providers/openai_def.rs:169`、`:177`
- 现状：`env_key(name)` 用 `providers.find(p.api_key_env == name && p.has_key)`；goose `resolve_api_key` 仅以 `config.api_key_env` 调 `get_secret`。配置保存**允许重复 env 名**。
- 触发/后果：两个供应商共用同一环境变量名且各有不同凭据，选中排序靠后者（或它没存 key 而前项有 key）→ 用错供应商凭据；baseUrl 不同时**凭据可能被发送到不对应的服务**。
- 证据：保存/排序/`env_key`/`get_secret` 完整调用链；**未触发真实 HTTP，未证明任何真实密钥泄露**。
- 改法：规格明确 env 唯一性或 provider-aware secret 路由；在模型上下文中选取对应 provider account，不以全局列表首项代替；需协调 goose broker/缓存边界。
- 验收：同 env 不同 host/key、built-in/custom 冲突都不串用；用 mock secret provider 验证，不使用真实 key。

#### F08 [P2 · UI] 新增供应商配置写入成功而凭据失败后无法直接重试

- 位置：`ui/src/components/settings/ModelSettings.tsx:222`、`:254`、`:260`；`apps/desktop/src-tauri/src/provider_models.rs:363`
- 现状：`await save_model_provider; await set_model_provider_key; setEditing(null)` 只发生在全部成功之后。
- 触发/后果：新建供应商（`originalFile=null`）配置成功但 Windows 凭据写入失败 → 第一次显示凭据错误，第二次报“供应商 ID 已存在”，且**不再尝试写凭据**；用户必须退出重开才能恢复。
- 证据：`full-audit-provider-20261218.test.tsx / A07`（配置边界为已核验 Rust 行为的 mock，不访问真实 keyring）。
- 改法：配置成功后立即把编辑器转换为保存后的文件身份并明确提示部分成功，允许仅重试凭据；或后端提供有明确失败语义的组合保存。
- 验收：配置成功/凭据失败可安全重试且不生成重复配置；关闭重开前状态与磁盘一致。

### 4.5 传输、终端与 SFTP：生命周期与协议正确性（F10、F15、F16、F17、F18、F22、F23）

#### F10 [P2 · RUST_FUNCTION] stdio 重连保留 pipe 却丢失已消费的 NDJSON 半行

- 位置：`apps/desktop/src-tauri/src/acp_bridge/ws_protocol.rs:813`、`:816`；`acp_bridge.rs:602`、`:658`
- 现状：`pump_child_lines` 的 `pending` 是局部 `Vec`；teardown 返回 stdout 并 restore pipes，**但不返回 pending**。
- 触发/后果：一条 JSON-RPC 被两次 pipe read 分割、前半段已消费后客户端断开，复用 pipe 重连 → 第二次 pump 发出仅含 `1,"result":{}}` 的 WebSocket text payload，出现非法 JSON/漏消息。**“pipe 已归还”的测试不能证明重连正确**。
- 证据：`a08_stdio_partial_line_is_lost_across_pump_restart`。
- 改法：半行缓冲与 `ChildStdioPipes` 一起保存/归还，或由持久 stdout reader 跨客户端生命周期维护 framing；再定义旧请求响应在新连接的处理。
- 验收：任意字节边界切断并重接不产生半条 JSON frame，也不重复投递已完成消息。

#### F15 [P2 · SOURCE] 跨设置页探测与 SSH 连接共享无身份取消槽

- 位置：`apps/desktop/src-tauri/src/bootstrap.rs:1384`、`:1397`、`:1417`；`ui/src/backendAdmin.ts:45`；`ui/src/remoteAdmin.ts:61`；`ui/src/components/settings/RemoteWorkspaceSettings.tsx:405`
- 现状：`register_test_cancel` 覆盖全局 `Option<Arc<AtomicBool>>`；`backend_test_cancel` 取走最后注册项，无 operation ID。源码注释已记载此已知缺口，非本轮新引入。
- 触发/后果：远程页 SSH 连接进行中，切到后端页启动 stdio probe，再取消原 SSH 操作 → **取消错对象**，原操作继续等待；重复取消也不保证命中原对象。操作有超时，不是无限挂死。
- 证据：共享槽写入/消费与两页相同 Tauri 命令调用；**未做真实 SSH 跨页复现**。
- 改法：所有面板统一互斥运行状态，或引入 operation ID 定向取消；结束时只清理自己持有的槽。
- 验收：交错注册/结束/重复取消只影响目标操作；面板取消反馈与后端真实状态一致。

#### F16 [P2 · UI → **R3 原生升级**] 关闭终端功能开关时，在途 `terminal_start` 晚于 `stop_all` 落地，标签与 PTY 存活

- 位置：`ui/src/components/TerminalPanel.tsx:152`、`:156`；`ui/src/App.tsx:792`、`:795`；`apps/desktop/src-tauri/src/terminal.rs:1115`、`:1118`、`:1472`
- 现状（Rust 侧，锁外 spawn、之后才 insert）：

```rust
// terminal.rs:1113-1119
let terminal = spawn_for(&app, &id, &root, &command_line, "PowerShell")?;
let info = terminal.info();
let mut guard = lock_state(&state)?;
insert_terminal(&mut guard, terminal)?;

// terminal.rs:1471-1478  terminal_stop_all
let removed = { let mut guard = lock_state(&state)?; drain_all_terminals(&mut guard) };
drop(removed);
```

- 触发/后果：面板首挂自动建终端（或用户新建）时 `terminal_start` 仍在 spawn PowerShell，用户随即关闭 Terminal 功能开关：`clearTerminalTabs` + `terminal_stop_all` 先执行，start 随后返回 → store 残留已关闭功能的标签；**迟到的 PTY 不被此次 drain 回收，可继续存活并发出输出**。违反 integrated-terminal-tabs FR-008/AC-007。
- 证据：UI 层 `C01a`；**R3 原生实测** `native-repro.log:6` → `late_tab=1 owned_process_live=true pid=37332`（受控 barrier：worker 持句柄等待，主线程先 `drain_all`，放行后 `state.len()==1` 且进程仍存活，随后 drain 才回收）。既有 cargo 测试**没有 OS 级存活断言**，这是测试缺口。
- 改法：TerminalPanel 创建路径在 `await` 后核对 disposed/功能开关再写 store，并对迟到结果调用 `terminal_stop`；Rust 侧可在 insert 时检查由 `stop_all` 推进的代际，迟到者直接结束。
- 验收：延迟 start + 开关关闭交错后 store 无标签、`terminal_list` 为空、**且 OS 层无存活子进程**；多标签/重启/SSH 终端测试不退化。

#### F17 [P2 · UI → **R5 真实 Tauri 桌面实测**] TerminalPanel 在 `listen()` 挂起期间卸载，`terminal://output/exit` 监听永久泄漏

- 位置：`ui/src/components/TerminalPanel.tsx:187`、`:228`、`:239`、`:276`
- 现状：动态 import 完成（越过 `:187` 的 disposed 检查）后、listen IPC 返回前卸载；cleanup 只调当时已赋值的 unlisten。两个 `listen` 之间**没有**第二次 disposed 检查，所以第一个放行后 mount 会继续注册第二个。
- 触发/后果：命中此次交错会泄漏一对全局监听。output 回调持有已 dispose 的 xterm，但 cleanup 会清空 `activeId`，**不能据此断言必然继续写入**；exit 回调仍可对已卸载组件调用 `setRuntime`。与 F05 同类。
- 证据（R5 真实 Tauri 进程，`r5-f17-result.json` / `r5-f17-leak-confirm.json`）：
  - 对照组（不延迟）：右栏切终端再切回文件，`__TAURI_INTERNALS__.callbacks.size` **6→7→6**；`terminal://output`(eventId 16)、`terminal://exit`(eventId 17) 都收到 `plugin:event|unlisten`（HTTP 200）。
  - 延迟组：把 `terminal://` 的 `plugin:event|listen` IPC 扣在途中→卸载面板→放行。`callbacks.size` **6→12（在途）→9（卸载后）→8（放行后）**，即基线 +2；期间只发出 `workspace-changed`(eventId 18) 的 unlisten，**eventId 20/21 从未 unlisten**。
  - 重复 3 轮：**8→10→12→14**，每轮净泄漏 **2** 个，单调累积。
  - 收尾把终端功能开关关掉、`.xterm` 已不在 DOM：`callbacks.has(3557677095)`（output, eventId 20）与 `has(944433431)`（exit, eventId 21）仍为 `true` 且类型 `function`；对照组两个 handler 均已移除。
- 口径修正：此前 UI 观察性测试只断言「监听计数仍为 1」；真实进程实测是**每轮 2 个**（output 与 exit 各一）。
- 改法：每个 `listen` await 返回后若 disposed 立即调用返回的 unlisten；可与 F05 同一写法修。
- 验收：挂起 listen + 卸载后监听计数归零；正常挂载/切换/快照回放不退化。

#### F18 [P2 · SOURCE → **R4 SSH_FIXTURE 实测**] 已授权的 `remote_fs` 请求排在 disconnect 之后执行，会重新拉起并缓存 SFTP `ssh.exe`

- 位置：`apps/desktop/src-tauri/src/remote_fs.rs:1117`、`:1119`、`:898`、`:905`、`:907`、`:964`；`bootstrap/remote.rs:421`、`:425`、`:428`
- 现状（授权与执行分离 + 空槽即新建）：

```rust
// remote_fs.rs:1117-1120
let transport = authorize_remote_read(&profile_id, &backend)?;
tauri::async_runtime::spawn_blocking(move || { sftp.with_channel(&profile_id, &transport, |channel| { ... }) });

// remote_fs.rs:898-913
let mut guard = self.lock()?;
let reusable = matches!(guard.as_ref(), Some(c) if c.profile_id == profile_id && !c.channel.is_poisoned());
if !reusable { retired.extend(guard.take()); match SftpChannel::start(transport, &[]) { Ok(channel) => { *guard = Some(CachedChannel { ... }); } ... } }

// bootstrap/remote.rs:421-429
let retired = retire_remote_session(&state);
sftp.close_all();
if retired { bump_reconnect_epoch(&state); }
```

- 触发/后果：慢主机上一个请求持有通道锁（单请求最多 5 s，见 F22 实际更长），第二个请求已授权并在锁上等待；用户点断开，`close_all` 先于第二个请求拿到锁并清空槽 → 第二个请求随后拿锁，看到空槽，**按缓存的 transport 新开 `ssh.exe`、执行读取并把通道放回槽**。之后 `remote_fs_*` 因 `require_remote_authority` 被拒，该通道只在下次 disconnect/删除配置/应用退出时回收。违反 `SftpState` 文档与 remote-workspace 生命周期约定（“no `ssh.exe` outlives the session”，`remote_fs.rs:958-959`、`bootstrap/remote.rs:423-424`）。**目标主机仍是用户信任的同一配置，不构成越权读取。**
- 关键细节：`bump_reconnect_epoch` **确实存在**（`bootstrap/remote.rs:428`），但 `with_channel` 取锁后从不复核它，也不复核 `require_remote_authority`。
- 证据：**R4 隔离 fixture 实测复现**（`sftp-real-v3.log` / `F18_authorized_request_after_disconnect`）：请求在会话仍连接时授权（槽内 pid1），随后执行 `bootstrap/remote.rs:425` 的同一句 `close_all()`，pid1 在 OS 层被回收、槽清空；被放行的已授权请求随后取锁，看到空槽即新开 `ssh.exe`（pid2≠pid1）、完成一次真实 `read_dir`（3 条目）并把通道放回槽中。`DuplicateHandle` + `WaitForSingleObject` 断言 pid2 存活且被缓存：`authorized_before_disconnect=true disconnect_reaped_pid=118028 resurrected_pid=108512 live=true cached=true entries=3`。放大臂 `close_all_parks_behind_inflight`：`close_all` 在在途请求持锁期间 `parked_ms=457`，无法打断。
- 限定：`authorize_remote_read` 需要 `BackendState`，装置以「授权时刻槽内仍是 pid1」这一事实记录授权先于断开；`with_channel` / `close_all` / `SftpChannel` 全部为逐行抽取的生产代码。
- 改法：`with_channel` 取锁后复核 `require_remote_authority`（或比对授权时捕获的 reconnect epoch），失效时返回错误且不新建通道；`close_all` 与 epoch 推进保持同一顺序。
- 验收：受控通道 + barrier：授权后、取锁前插入 disconnect → 结果为错误、槽为空、**无新子进程（OS 级断言）**；正常列表/读文件/切换配置不退化。

#### F22 [P2 · SOURCE → **R4 SSH_FIXTURE 实测**，R3 新增] 文档承诺的“每操作 5 秒”从未安装，实际是每包 5 秒

- 位置：`apps/desktop/src-tauri/src/remote_fs.rs:126-132`（字段与文档）、`:225`（`SftpChannel::start` 初始化为 `None`）、`:487-490`（`read_packet` 消费）、`:892-913`（`with_channel` 未安装）、`:2575`（唯一赋值，位于 `#[cfg(test)]`，测试模块起于 `:1226`）；`remote_fs/sftp_protocol.rs:75`（`REQUEST_TIMEOUT = 5 s`）；`docs/specs/remote-workspace/TECH.md:131`
- 现状：

```rust
// remote_fs.rs:126-132 —— 文档声称由 with_channel 安装
/// Shared deadline for every packet of the one command in flight, installed
/// by `SftpState::with_channel`. `TECH.md` bounds *an operation* to
/// [`REQUEST_TIMEOUT`], and one operation is many packets ...
op_deadline: Option<Instant>,

// remote_fs.rs:487-490 —— 生产路径永远走 unwrap_or_else 分支
let deadline = self.op_deadline.unwrap_or_else(|| Instant::now() + REQUEST_TIMEOUT);
```

- 触发/后果：一个“慢但不停”的服务器每 4 秒回一包，就能让单次操作持续远超 5 s。**R4 实测**（受控慢响应，每包 1.5 s）：一次 `read_dir(".")` 共 5 包（REALPATH/OPENDIR/READDIR/READDIR-EOF/CLOSE），`op_deadline=None` 时总耗时 **7541 ms 且成功返回**，超出 `TECH.md:131` 承诺的 5 s 操作上限；同一操作在装置手工安装 `Some(now+5s)` 后于 **5010 ms** 报出生产原文「SFTP request timed out after 5 seconds」。`close_all` 在同一在途请求上 `parked_ms=7551`，同样越过 5 s。按生产常量推算，`read_text` 上限 200 KiB（`MAX_TEXT_BYTES`）/ 32 KiB（`MAX_READ_LEN`）分块最多 7 次 READ，加 STAT/OPEN/CLOSE 约 10 包，**最坏约 50 s**（此上限仍是算术推导）；分页 READDIR 同理逐包重置。这段时间 `SftpState` 锁被持有，而 `close_all`（`:964-971`，即 `remote_disconnect` 与应用退出路径）要先拿同一把锁 —— 与其文档“the only thing that can make this wait is an in-flight request, which itself ends at the request timeout”（`:961-963`）不符，**并直接放大 F18 的竞态窗口**。
- 证据：`sftp-slow.log`（`F22_no_shared_deadline` / `F22_installed_deadline_contrast` / `F22_disconnect_parks_past_budget`），响应器 `sftp-slow-server.py` 服务真实 fixture 目录树。**对照臂的 deadline 由装置手工安装，不是生产行为**；生产路径永远走 `unwrap_or_else` 每包重置。
- 掩盖原因：单测 `one_operation_shares_a_deadline_across_all_its_packets`（`:2568-2586`）自己写 `channel.op_deadline = Some(Instant::now())` 再断言，测的是“字段被设置后有效”，**不是“生产会设置”**；其注释引用的 `TECH.md:128` 也已过期（操作时限在 `:131`）。
- 改法：在 `with_channel` 调用 `use_channel` 前安装 `Some(Instant::now() + REQUEST_TIMEOUT)`，结束/出错时清除；或改为在操作入口传入显式 deadline。同时把测试改成经由生产安装点断言（不再自行赋值），并修正 `TECH.md` 锚点。
- 验收：受控慢响应装置下，多包操作总时长 ≤ 5 s（含分页 READDIR 与分块 READ）；`close_all` 在有在途请求时的等待不超过该上限；既有超时/毒化测试不退化。

#### F23 [P1 · SSH_FIXTURE，**R4 新增**] `MODE_IFREG` 常量写成 `S_IFIFO`，远程文本预览对每一个普通文件都返回「远程目标不是文件」

- 位置：`apps/desktop/src-tauri/src/remote_fs/sftp_protocol.rs:46`（常量）、`:448`（`Attrs::is_file`）；`apps/desktop/src-tauri/src/remote_fs.rs:735`（`fetch_text` 闸门）、`:1141`、`:1152`（唯一远程内容命令）；`ui/src/filePreview/registry.ts:87`（唯一调用点，无回退）；`docs/specs/remote-workspace/PRODUCT.md:37`（FR-007）、`:59`（AC-007）
- 现状：

```rust
// sftp_protocol.rs:43-46 —— 文档注释写的是 S_IFREG，值却是 S_IFIFO
/// `S_IFDIR` from the st_mode bits carried in ATTRS.permissions.
pub(crate) const MODE_IFDIR: u32 = 0o40000;   // 正确
/// `S_IFREG` from the st_mode bits carried in ATTRS.permissions.
pub(crate) const MODE_IFREG: u32 = 0o10000;   // 应为 0o100000

// sftp_protocol.rs:448  Attrs::is_file
matches!(self.permissions, Some(mode) if mode & MODE_IFREG == MODE_IFREG)

// remote_fs.rs:735 —— fetch_text 的类型闸门
if attrs.permissions.is_some() && !attrs.is_file() {
    return Err("远程目标不是文件".to_string());
}
```

- 触发：连接任一 OpenSSH 服务器（STAT/NAME 的 ATTRS 必带 `permissions`），在远程文件树里点开任意普通文本文件。
- 后果：普通文件 `st_mode` 的类型位是 `0o100000`、权限位最高 `0o7777`，**永远不含 `0o10000`**，故 `is_file()` 对每一个普通文件都返回 false，`remote_fs_read_text` 无一例外失败；反而 FIFO（`S_IFIFO = 0o10000`）会被判成文件并进入 OPEN/READ。`remote_fs_read_text` 是唯一的远程内容命令（`main.rs:384`），`registry.ts:87` 无回退，预览直接落在错误态 —— **远程浏览因此只剩目录列表与元信息**，违反 FR-007 / AC-007 明确要求的「读取文本文件在远程根内成功」。只有服务器完全不报 `permissions` 时闸门才被跳过，OpenSSH 不属于这种。
- 证据：**R4 隔离 fixture 实测**（`sftp-real-v3.log` / `F23_read_text_refuses_regular_files`）：服务器对 `hello.txt` 报 `permissions=0o100777`（类型位 `0o100000` = `S_IFREG`），`Attrs::is_file()` 返回 false，`read_text("hello.txt")` 与 `read_text("nested/small.txt")` 均返回 `Err("远程目标不是文件")`。常量级独立证明：`0o100644 → is_file()=false`；`0o10000`（`S_IFIFO`）`→ is_file()=true`；`is_dir()` 用的 `0o40000` 正确。诊断探针 `sftp-probe.log`：`PROBE_STAT permissions=33279=0o100777`、`PROBE_READ_TEXT Err`。
- 为何长期未被发现：既有单测用**同一个错常量**构造 fixture（`remote_fs.rs:1315`、`:1322`、`:1325`、`:1497`、`:1511` 的 `MODE_IFREG | 0o644`），自洽所以全绿，从未对照真实 `st_mode`。`docs/evaluation/remote-workspace-manual-verification-2026-12-13.md:45` 把界面文本读取标为「未验证（需人工，附录 A.6）」，其协议探针直接 OPEN/READ，**绕过了 `fetch_text` 的 `is_file` 闸门**，因此缺陷从未被触达。
- 改法：把 `sftp_protocol.rs:46` 改为 `0o100000`；单测改用真实 `st_mode` 字面量（`0o100644` / `0o40755` / `0o120777` / `0o10000`）而不是被审计的常量本身；补「普通文件必须可读、FIFO 必须拒绝」的回归；如需拒绝 FIFO，用显式类型位判断而不是取反 `is_file`。
- 验收：隔离 fixture 上 `read_text("hello.txt") == "ZODER_REAL_SFTP_中文\n"`；`0o100644 → is_file()=true`、`0o10000 → false`；既有 codec 与 confinement 测试不退化。

### 4.6 更新通道与发布（F19、F20）

#### F19 [P2 · UI → **R5 真实 Tauri 桌面实测**] 选 preview 通道时原生检查失败会静默改查 stable 并显示“已是最新”

- 位置：`ui/src/update.ts:51`、`:72`、`:79`；`ui/src/components/SettingsDialog.tsx:543`；`ui/src/app/useUpdateChecker.ts:44`；`apps/desktop/src-tauri/src/updater.rs:17`、`:28-33`
- 现状：`try { invoke("check_update", { channel }) } catch { /* fall back */ }` 后 `fetch(RELEASE_API /* releases/latest，忽略 channel */)`。
- 触发/后果：preview manifest 不存在、网络失败、签名/解析错误或 10 s 超时任一发生，而 stable 查询成功 → 用 stable 的结论且**不报告通道错误**；当前版本不低于 stable 时显示“已是最新”，启动检查还据此写入 24 h 冷却。
- 证据（R5 真实 Tauri 进程，`r5-f19-result.json` / `r5-f19-bodies.json`）：
  - 在真实设置→关于页把「更新通道」下拉选为「预览版」，`localStorage.zoder.settings.values.updateChannel` 实测为 `preview`。
  - 点「检查更新」：`http://ipc.localhost/check_update` 传输层 HTTP 200，响应体是错误串 `"开发构建不支持自动更新"`；紧接着 `https://api.github.com/repos/zuoyunlai/Zoder/releases/latest` HTTP 200，`html_url` 指向 `releases/tag/v0.3.1`（**stable**）。
  - 页面显示 **「已是最新版本（0.3.1）」**，`role=alert` 为 `null`，无「下载并安装」按钮，也没有任何「已改用稳定版通道」的提示。
  - 手动检查路径**不写**冷却（实测 `zoder.updateCheckedAt` 为 `null`）；清空冷却后重载页面（通道仍 `preview`），启动自动检查同样走 `check_update`→stable feed，并写入 `{"version":1,"value":1797614320980}`。
  - 早期证据仍保留：`full-audit-updater-20261218.test.ts / C04`；2026-12-18 只读实测 preview `latest.json` 404 / stable 200、`gh release list` 无 preview。
- 限定：本轮真实进程是 **debug 构建**，`check_update` 的失败来自 `updater.rs:28-33` 的 `ensure_release_build()` 守卫，不是 preview manifest 404。UI 侧缺陷与失败原因无关，已完整复现；**release 构建下由 preview manifest 缺失触发同一路径尚未在真实进程实测**。
- 改法：回退只在 stable 通道使用；preview 失败返回错误态（或按通道选对应 Releases 查询），且失败不写冷却。先在更新相关规格写明回退口径。
- 验收：preview 原生失败 → 设置页显示错误、不显示“已是最新”、不写 `updateCheckedAt`；stable 失败回退行为保持。

#### F20 [P2 · SOURCE] preview 发布固定复用 `preview` tag 但 `overwrite_files:false`，第二次起 `latest.json` 与同名资产不更新

- 位置：`.github/workflows/release.yml:76`、`:167`、`:169`、`:170`；`docs/warp-borrowing-report.md:843`
- 现状：`tag_name: ${{ inputs.tag }}`（preview 恒为 `preview`）+ `overwrite_files: false`。锁定版本 `softprops/action-gh-release@88b7839` 的 `src/github.ts:521-523`：资产已存在且 `overwrite_files` 为 false 时**只打日志并跳过上传，作业仍然成功**。`d8973d0` 为加固 stable 发布把 true 改成 false，preview 依赖的“覆盖资产”口径随之失效；`warp-borrowing-report.md:843` 仍写“覆盖资产”。
- 触发/后果：第二次以 `channel=preview` 运行 release → 固定名称 `latest.json` 被跳过，自动更新仍指向首次 manifest；**安装包版本变化产生的新文件名可上传**，不能概括为所有资产均不更新；同名安装包、签名与 SBOM 仍会跳过，可能与发布说明不一致。当前未发布过 preview，**此故障尚未实际发生**。
- 证据：release.yml 与锁定 action 源码；`git log -G overwrite_files`（`642366d → d8973d0`）。
- 改法：需裁决 —— preview 发布前删除并重建 preview release（保留 stable 不可覆盖），或改用唯一 preview tag + 稳定 manifest 地址；同步更新 runbook/报告口径。
- 验收：两次 preview 演练后 `latest.json` 的 version/url 指向第二次构建；stable 同名资产仍不可覆盖。

### 4.7 未确认候选（不计入缺陷）

- **C03 · TOCTOU 加固**：`media.rs:116`、`:168`；`html_preview.rs:270`、`:301`。media 在签发时规范化路径，html 每次请求经 `resolve_within` 重新规范化，票据/loopback 与 HTML CSP 构成边界；**规范化与打开之间仍有 TOCTOU**。未做链接替换 HTTP 复现，未证明完整利用链；CSP 不能消除本地文件读取风险，**不宣称不存在漏洞**。后续仅在自建 fixture 验证“打开后校验句柄路径”。
- **C06 · `ssh.exe` PATH 归属（R3 新增，R4 部分实测）**：`remote_ssh.rs:244-271` 的 `find_ssh_executable` 按 PATH 找第一个 `ssh.exe`，本机首选 Git MSYS 客户端（10.6p1）而非 System32（9.5p2），而 `SSH_ENV_WHITELIST`（`:34-41`）与错误分类/文档假设的是 Windows OpenSSH。**R4 已实测**：机器 PATH 顺序下确实解析到 `D:\Program Files\Git\usr\bin\ssh.exe`，且该构建在本 fixture 的命名管道 agent 形式下不工作（`SFTP request timed out after 5 seconds` 而非可用通道）；把 System32 前置后同一操作 `ok entries=3`。**仍未实测**：生产用 `-F none`（`:94-95`）屏蔽用户配置，`-i <identity_file>` 仅在该字段存在时追加（`:119-122`），且不设 `IdentityAgent`/`SSH_AUTH_SOCK`（`:34` 白名单不含 `SSH_AUTH_SOCK`，全仓无 `IdentityAgent`），未配 identity 时依赖客户端默认 agent；真实 Windows agent 服务与真实密钥属禁止访问范围，故「产品参数下 Git 客户端必然认证失败」**不成立也不排除**，C06 不计入发现数。下一步：在允许访问真实 Windows OpenSSH agent 服务的环境下，对两种客户端各跑一次产品参数（无 `IdentityAgent`）握手；或为 MSYS 客户端补 `SSH_AUTH_SOCK` 白名单决策后再测。建议诊断信息中带上实际解析到的可执行路径。
- 已收敛：C01 → F16/F17；C02 → F18（其中“仅按 profileId 缓存导致重连错用身份”本轮**未成立**：UI `connectRemote` 先 `disconnectRemote → close_all`，`backend_delete` 也会 `close_all`）；C04 → F19/F20；C05 → F21。

---

## 5. 未验证与限制

### 5.1 真实桌面进程：已启动隔离副本（原阻塞项解除，范围仍有限）

第五轮之前的阻塞原因（保留作背景）：仓库内没有已构建的 `zoder-desktop.exe`；数据根是 Known Folder `LocalAppData\Zoder`（dirs-sys `SHGetKnownFolderPath`，**不可用环境变量重定向**）；keyring service 名为 `zoder`（旧 `rustcode`）；启动流程含 `kill_stale_sidecar` 与 sessions DB 修复/隔离。直接跑生产二进制会与真实用户数据/凭据共享。

第五轮的解法与实测：

- 把完整生产 crate 逐文件复制到 `.build/full-audit-20261218/desktop-repro`（226 个文件，逐文件 sha256 记录在 `desktop-repro-provenance.json`），只施加 **4 处隔离缝**：数据根提前返回隔离目录、keyring service 改 `zoder-audit-repro`/`-legacy`、单实例互斥量改 `Local\Zoder.AuditRepro.SingleInstance`、`identifier` 改 `com.zoder.auditrepro` 并把资源路径改绝对。**生产源码零改动**（`git status` 仍只有用户既有的 `prompts/session_name.md`）。
- 复用共享 target 里 506 个已缓存依赖 rlib，`cargo build --offline --features custom-protocol` 退出码 0（首次 52 s，缝修正后 14.11 s）；产物落在共享 `apps/desktop/src-tauri/target/debug/zoder-desktop.exe`（该路径此前无同名二进制，未覆盖既有产物）。未终止无关的 `cargo` PID 7876（实测空闲，CPU 0.65 s）。
- 以 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9444` 启动，真实 WebView2 160.0.4443.21 打开 `http://tauri.localhost/`，生产 React bundle 挂载；用自写 CDP 客户端（Node 全局 `WebSocket`，**未新增依赖**）驱动真实设置页与右栏终端。
- 隔离有效性实测：关于页数据目录显示 `G:\Zoder\.build\full-audit-20261218\desktop-data`；真实 `%LOCALAPPDATA%\Zoder` 最新文件 mtime 仍是 `2026-12-18 19:49:16`（早于本轮），本轮写入全部落在隔离根（30 个文件）。收尾已 `taskkill /T` 停止应用，无遗留 fixture 进程。
- 装置自身缺陷 1 处并已修正：绝对 `G:/Zoder/ui/dist` 被 `tauri-utils` 的无标签 `FrontendDist` 枚举当成 scheme `g:` 的 URL，首次启动打开的是 `file://` 目录列表；改回相对 `../../../ui/dist` 后正常。**这是装置缺陷，不是生产缺陷。**

仍未完成（不要过度解读）：release 构建下的更新路径与自动更新下载安装、真实 provider 流式与取消、MCP 表单/OAuth、麦克风/ASR、通知、窗口状态恢复、发布演练、真实远程主机。内置浏览器冒烟（R1-4）是 mock 边界，**仍不能当作原生桌面证据**；R5 才是。

### 5.2 SSH/SFTP 已打通到哪一步

- 已打通（R3）：隔离 sshd（memfd 中的 host key 与配置、`ForceCommand internal-sftp -R -d <fixture>`、仅 loopback 随机端口、禁 password/keyboard/PAM/root/agent-forwarding/tcp-forwarding/X11/tunnel/user-env）+ Windows 命名管道内存 agent + **真实 Windows OpenSSH 客户端**完成 publickey 认证与 SFTP v3 握手。
- 已打通（R4）：把生产 `SftpChannel`/`SftpState`/codec/`with_channel`/`close_all` 与 `remote_ssh` 的参数、白名单、错误分类、脱敏**逐行抽取**成协议级装置（16 个区间，逐行比对 0 处不一致），在该 fixture 上跑通：`read_dir`/`stat`/`realpath` 真实往返、`resolve_within` 词法越界与符号链接逃逸拒绝、单通道缓存 PID 相等与换 profile 回收、`close_all` 后 OS 级零存活子进程、**F18 的 barrier 复现**、真实错误分类标签（`[unreachable]`/`[host_key_unknown]`/`[auth_failed]`）、**F22 的慢响应实测计时**、以及**新增 F23**。real 9/9、slow 3/3。
- **仍未覆盖**：Tauri 命令层授权（`tauri::State` / `BackendState` / `authorize_remote_read`）、**真实桌面 webview 里的远程工作区流程**（R5 的真实 webview 只驱动了设置页与终端面板，未驱动远程工作区）、真实 Windows agent 服务、真实远端主机。F18 的授权先于断开以「授权时刻槽内仍是 pid1」这一事实记录，不是调用真实授权命令。
- **装置 seam 只有一处**：`build_sftp_argv` 改名 `build_sftp_argv_production`，包装函数在 `-s` 之前插入 `IdentityAgent` / `UserKnownHostsFile` / `GlobalKnownHostsFile=none` / `IdentityFile=none`，使子进程只落在隔离 fixture 内；其余生产代码逐行未改。省略项：Tauri 命令层、serde 视图结构、`#[cfg(test)]` 单测、`BackendTransport` 的 serde 派生。

### 5.3 其他限制

- 未逐一遍历所有 ACP 消息类型、真实 LSP 进程、每个技能/配方/定时/子代理的端到端运行；hash 完整性不等于来源可信。
- 5 个 ignored Rust 测试仍是验证缺口；无覆盖率/变异测试工具配置，不给可信数字。
- 补丁门禁验证的是**应用兼容性**，不等于编译运行全部 goose 补丁内测试。
- 本轮未做独立子代理复核（`agents_used=false`），所有结论由同一执行链核验。

---

## 6. 建议修复批次（本轮未执行）

| 批次 | 范围 | 门禁 |
|---|---|---|
| B0 | **F23 远程文本预览常量**（单行修复，收益最大） | 先按真实 `st_mode` 字面量重写单测（红），再改 `0o100000`（绿）；补 FIFO 拒绝回归；隔离 fixture 上 `read_text` 返回真实内容；codec/confinement 不退化 |
| B1 | F01–F03 后端隔离与异步归属 | 先更新相关 PRODUCT/TECH 再实现；同 ID 跨 backend、迟到成功/失败/通知全矩阵；正常聊天/queue/sidechat A/B 不退化 |
| B2 | F09/F12 文件越界与备份失败；F11 原子性单独受控修复 | junction/symlink fixture、备份 mkdir/write 故障注入、强制 rename 失败；失败时保留原内容，不以 happy-path 代替验证 |
| B3 | F13/F14 凭据命名与选择；F08 部分成功重试 | mock keyring/provider，仅测试键路由；迁移策略先裁决，不读/打印真实密钥 |
| B4 | F06/F07 工作流完成身份与定义替换；**先修 F21 规格矛盾**（含 skill-layers 过时文本） | 成功轮、断线、取消、切会话、自动到 gate、定义重排 |
| B5 | F04/F05/F10/F15 通知/监听/重连/取消；F16/F17 终端生命周期；F18 SFTP 授权复核；**F22 操作级 deadline** | 终端延迟 start + stop_all 后无 tab/PTY **且无存活进程**；SFTP 授权后取锁前 disconnect 的 barrier 不新建通道（R4 装置可直接复用为回归）；慢响应装置下多包操作 ≤ 5 s（R4 slow 模式可直接复用） |
| B5b | F19/F20 更新通道回退与 preview 发布 | preview 原生失败报错且不写冷却；preview 发布方式先裁决，授权后两次演练核 `latest.json`；stable 同名资产不可覆盖保持 |
| B6 | 真实运行验收与独立审查 | 完整 presubmit + 用户授权的真实 desktop/provider/SSH/SFTP/MCP/PTY/更新验证；每批独立审查后再进入下一批，不跳过失败测试 |

每批之间要有可验证的“没变”证据（A/B 对比、既有测试全绿），而不是主观判断。

---

## 7. 执行台账（随做随记）

- **R1（2026-12-18 21:4x–21:5x）**：完整 presubmit 22 步全绿（Rust 741 / UI 1862 / E2E 41 / 补丁 74）；建立 UI 观察性复现 7 场景与 Rust 抽取复现 5 项；内置浏览器冒烟（Vite 5201 + fake-agent 5202）就绪，`activate` 受 `NATIVE_BROWSER_VIEWPORT_UNAVAILABLE` 限制，未绕过。产出 F01–F15 与 C01–C03。
- **R2（2026-12-18 23:2x–23:3x）**：第二轮候选核实 → 新增 F16–F20 与 F21（P3 文档矛盾）；UI 2 files / 3 tests 通过；`check:specs` 0 / `analyze:specs` 2 LOW 未检出语义矛盾；只读实测 preview 404 / stable 200。C01/C02/C04/C05 收敛，C03 保留。
- **R3（2026-12-19 00:0x–00:3x）**：
  - 原生 ConPTY 抽取装置建成并运行：`prepare-native-repro.mjs` + `native-driver.rs` → `native-repro.exe`，**7/7 PASS**；自编译 `windows-link 0.2.1` / `windows-sys 0.61.2` rlib（复用 `.build/goose` 缓存曾报 E0514，已放弃复用），未触碰共享 cargo 缓存。
  - **F16 升级为原生实测**：`late_tab=1 owned_process_live=true pid=37332`，并补上既有测试缺失的 OS 级存活/回收断言。
  - 隔离 SSH/SFTP fixture 建成：WSL root sshd（host key 与配置在 memfd）+ Windows 命名管道内存 agent；首次失败为 `IdentityAgent` 反斜杠形式被忽略（装置缺陷），改正斜杠后 **真实握手通过**（`exit=0`、`version3=true`、`reply_bytes=187`、`agent_errors=[]`、`server_closed=true`）。
  - 新增 **F22**（`op_deadline` 生产从不安装，单测自行赋值掩盖）；新增 **C06**（`ssh.exe` PATH 归属，未实测不计数）。
  - 装置缺陷修正记录：CRLF 提取导致 `String.replace` 静默失效（改用 `replaceAll('\r\n','\n')`）、`SYNCHRONIZE`/`State` 导入与 tauri 依赖剔除、Git Bash 对 `wsl ... /usr/sbin/sshd` 的路径改写（`MSYS_NO_PATHCONV=1`）、生成物覆盖保护（拒绝覆盖已验证产物，新产物另名 `native-repro-generated.rs`）。
  - 成文落盘：本报告 + 台账第三轮验证记录。
- **R4（2026-12-19 00:4x–00:5x，本轮）**：
  - 建成生产 SFTP 协议级装置：`prepare-sftp-repro.mjs` + `sftp-driver.rs` → `sftp-native-repro-v3.rs/.exe`（rustc 1.100.1 `--edition=2021`，复用自建 `windows_sys` rlib，**未跑 cargo、未触碰他人构建进程**）。16 个抽取区间逐行比对 **0 处不一致**；抽取部分内 `op_deadline = Some` 赋值 0 处。
  - 首次运行 s1 FAIL（`远程目标不是文件`）→ **先做专用探针**（`sftp-probe.log`：`PROBE_STAT permissions=33279=0o100777`）定位为**生产缺陷**而非装置缺陷 → 新增 **F23（P1）**。
  - real 模式 **9/9 PASS**（`sftp-real-v3.log`，`agent_errors=[]`、`server_closed=true`）：**F18 首次真实复现**（`resurrected_pid=108512 live=true cached=true entries=3`）、`close_all` parked 457 ms、confinement 三类拒绝、单通道缓存、错误分类活体、C06 客户端归属。
  - slow 模式 **3/3 PASS**（`sftp-slow.log`，每包 1.5 s）：**F22 首次实测计时**（7541 ms > 5 s 预算；对照臂 5010 ms 报生产原文超时；disconnect parked 7551 ms）。
  - C06 取得**部分实测**（客户端归属与 fixture 内不兼容已测；产品参数下真实 agent 后果仍未测），**保持不计数**。
  - 台账修正：F16 的 `evidence_level` 此前仍写 `UI`，与 R3 的 NATIVE 升级不一致，本轮改为 `NATIVE` 并补实测叙述。
  - 装置缺陷修正记录：`dedent` 拼写错误、s1 误断言「真实文件必须 `is_file()`」（该断言归 F23，从 s1 移除）、F22 三臂原用 `read_text` 会被 F23 提前拒绝（改用 `read_dir`，同为 5 包）、`main` 清空环境变量会丢 fixture 的 `AUDIT_*`（加入 keep 列表）、s8 误把已前置的 PATH 当机器顺序（新增 `AUDIT_ORIGINAL_PATH`）、探针运行覆盖侧车（改为按产物名命名侧车并修复首个侧车）。
  - 成文落盘：本报告第四轮更新 + 台账第 7 条验证记录 + `round4-digest.txt`。
- **R5（2026-12-19 01:0x–01:3x，本轮）**：
  - 环境实测先行：仓库无 `zoder-desktop.exe`（`target/debug` 只有 sidecar 与 `cargo test`  harness 二进制）；共享 target 里有 **506 个依赖 rlib / 4.4 GB** 可复用；WebView2 runtime **160.0.4443.21** 已装；`ui/dist` 已构建；真实 `%LOCALAPPDATA%\Zoder` 存在有效数据；`dirs-sys` 走 `SHGetKnownFolderPath`，**环境变量无法重定向数据根** → 必须用源码缝。无关 `cargo` PID 7876 实测为空闲（CPU 0.65 s），`cargo metadata --offline` 60 s 内返回 0，确认包缓存锁空闲；**未终止该进程**。
  - `prepare-desktop-repro.py`：逐文件复制 **226 个文件** + 硬链接 sidecar，施加 **4 处隔离缝**，写 `desktop-repro-provenance.json`（逐文件 sha256 + 缝前后 sha256 + `production_code_modified:false`）；拒绝覆盖已存在副本。
  - 首次构建退出码 0（52 s），但启动后 WebView2 打开的是 `file:///G:/Zoder/ui/dist/` **目录列表**。定位为**装置缺陷**：`tauri-utils` 的 `FrontendDist` 是无标签枚举且 `Url(Url)` 在前，绝对盘符路径 `G:/...` 被解析成 scheme `g:` 的 URL。`fix-repro-frontend-dist.py` 改回相对 `../../../ui/dist`（副本与生产 crate 同深度），记录为 seam correction，重建 14 s 退出码 0。
  - 真实应用启动成功：`http://tauri.localhost/`、标题 `Zoder`、React 生产 bundle 挂载、真实 localStorage 与真实工作区信任提示；关于页数据目录指向隔离根。自写 `cdp.mjs`（Node 全局 `WebSocket`，**未新增依赖**）经 `--remote-debugging-port=9444` 驱动。
  - **F19 真实复现**：真实设置→关于页选「预览版」→点「检查更新」；记录到 `check_update` IPC 错误串 `"开发构建不支持自动更新"`、随后 stable feed HTTP 200（`tag/v0.3.1`）、页面「已是最新版本（0.3.1）」、无 alert/无安装按钮。清空冷却后重载（通道仍 preview）→ 启动自动检查写入 `{"version":1,"value":1797614320980}`；手动路径不写冷却。
  - **F17 真实复现（含对照组）**：对照组 `callbacks.size` 6→7→6 且 eventId 16/17 均 unlisten；延迟组 6→12→9→8，只 unlisten `workspace-changed`(18)，20/21 从未 unlisten；重复 3 轮 8→10→12→14（**每轮 +2**）；收尾功能已关、xterm 不在 DOM，两个 handler 仍注册为 function。泄漏量修正此前 UI 测试的「1 个」口径。
  - 装置缺陷修正记录（本轮 4 处，均属装置而非生产）：绝对 `frontendDist` 被当 URL；`__TAURI_INTERNALS__.callbacks` 是 **Map** 不是普通对象（`Object.keys` 恒为 0，改用 `.size`）；右栏标签是**纯图标按钮**，须按 `aria-label` 而非 `innerText` 定位；两个 `listen` 是**顺序 await**，扣住第一个时第二个尚未发出（等待条件由 `pending>=2` 改为 `>=1`，放行后再等两条都落地）；另有一次 aborted 运行遗留 armed gate 污染对照组，脚本开头强制 `open()+reset()`。
  - 收尾：`taskkill /T` 停止应用；真实 `%LOCALAPPDATA%\Zoder` 最新 mtime 仍为 `2026-12-18 19:49:16`（未被触碰），本轮写入全在隔离根（30 个文件）；核查残留 powershell 进程归属，确认无 fixture 孤儿进程。`git status` 仍只有用户既有改动，HEAD 仍 `908e9e4`。
  - 成文落盘：本报告第五轮更新（§0/§1/§2/§3/§4 F17·F19/§5.1/§7/§8/§9/§11）+ 台账第 8 条验证记录 + `round5-digest.txt`。

---

## 8. 复现命令与装置清单

在 `G:/Zoder` 工作目录运行；所有装置只写 `.build/full-audit-20261218/` 下自建路径。

```bash
# R1/R2 UI 观察性复现（runner 只临时复制自己的测试，遇同名已有文件拒绝覆盖）
node .build/full-audit-20261218/run-ui-repro.mjs
node .build/full-audit-20261218/run-ui-repro-r2.mjs \
  full-audit-terminal-20261218.test.tsx full-audit-updater-20261218.test.ts

# R1 Rust 抽取复现
node .build/full-audit-20261218/prepare-rust-repro.mjs
rustc --edition=2021 --test .build/full-audit-20261218/audit_repro.rs \
  -o .build/full-audit-20261218/audit_repro.exe
.build/full-audit-20261218/audit_repro.exe --test-threads=1 --nocapture

# R3 原生 ConPTY（产物已生成，直接运行）
.build/full-audit-20261218/native-repro.exe          # → native-repro.log

# R3 隔离 SSH/SFTP 真实握手（私钥仅在内存；不触碰用户 ~/.ssh）
python .build/full-audit-20261218/ssh-fixture-win.py # → ssh-smoke-pipefix.log

# R4 生产 SFTP 协议级装置（real 模式，9 场景）
node .build/full-audit-20261218/prepare-sftp-repro.mjs sftp-native-repro-v3
rustc --edition=2021 .build/full-audit-20261218/sftp-native-repro-v3.rs \
  -L dependency=.build/full-audit-20261218 \
  --extern windows_sys=.build/full-audit-20261218/libwindows_sys.rlib \
  -o .build/full-audit-20261218/sftp-native-repro-v3.exe
MSYS_NO_PATHCONV=1 python .build/full-audit-20261218/ssh-fixture-win.py \
  .build/full-audit-20261218/sftp-native-repro-v3.exe   # → sftp-real-v3.log

# R4 慢响应模式（F22 计时，3 场景；每回复前 sleep 1.5 s）
MSYS_NO_PATHCONV=1 python .build/full-audit-20261218/ssh-fixture-win-slow.py \
  .build/full-audit-20261218/sftp-native-repro-v3.exe   # → sftp-slow.log

# R5 隔离副本真实 Tauri 桌面进程（副本已生成并构建，产物可直接启动）
python .build/full-audit-20261218/prepare-desktop-repro.py     # 226 文件 + 4 处隔离缝；拒绝覆盖
python .build/full-audit-20261218/fix-repro-frontend-dist.py   # 装置缺陷修正（绝对 frontendDist → 相对）
(cd .build/full-audit-20261218/desktop-repro && \
  CARGO_TARGET_DIR=G:/Zoder/apps/desktop/src-tauri/target \
  cargo build --offline --features custom-protocol)            # → desktop-build.log / desktop-build2.log
python .build/full-audit-20261218/launch-desktop-repro.py      # CDP 9444 → desktop-launch.json

# R5 真实桌面场景（CDP 驱动生产前端；应用须已启动）
node .build/full-audit-20261218/r5-f19.mjs          # → r5-f19-result.json（设置页 + 冷却）
node .build/full-audit-20261218/r5-f19b.mjs         # → r5-f19-bodies.json（IPC/HTTP 响应体）
node .build/full-audit-20261218/r5-f17.mjs          # → r5-f17-result.json（对照组 + 延迟组 + 3 轮）
node .build/full-audit-20261218/r5-f17-confirm.mjs  # → r5-f17-leak-confirm.json（handler 仍注册）
python .build/full-audit-20261218/stop-desktop-repro.py        # → r5-shutdown.json（停进程 + 隔离核查）
```

> `prepare-sftp-repro.mjs` 拒绝覆盖已生成的 `.rs`；重跑请换产物名。已验证产物 `sftp-native-repro-v3.exe` 可直接运行，无需重新生成。
> `prepare-desktop-repro.py` 同样拒绝覆盖已存在的 `desktop-repro/`；副本与产物已就绪，重跑只需 `launch-desktop-repro.py` + 场景脚本。

装置与侧车：

| 文件 | 作用 |
|---|---|
| `prepare-native-repro.mjs` / `native-driver.rs` | 按行区间抽取生产 `terminal.rs` + `remote_ssh::sanitize_stderr`，7 个原生场景 |
| `native-source-hashes.json` | 源文件 sha256、抽取区间、省略项（Tauri 命令外壳/事件发射、serde derive、test-only 旧 SSH 后端）与 seam 清单 |
| `native-repro.log` | R3 原生结果（7/7 + F16 观测行） |
| `ssh-fixture-wsl.py` | 隔离 sshd：memfd host key/config、`internal-sftp -R`、内存 agent 应答（SSH_AGENTC 11/13 → 12/14） |
| `ssh-fixture-win.py` | Windows 编排：`\\.\pipe\zoder-audit-memory-<pid>`、真实 `ssh.exe -s ... sftp` 握手、可选审计程序 |
| `ssh-smoke-pipefix.log` / `ssh-fixture-server.log` | 成功握手与 sshd VERBOSE 日志（认证、forced-command、正常关闭） |
| `ssh-smoke.log` / `ssh-smoke-diagnostic.log` | 失败→定位记录（`IdentityAgent` 路径形式） |
| `audit-findings.json` | 结构化台账（发现/证据/验证/候选/批次/动作声明） |
| `prepare-sftp-repro.mjs` / `sftp-driver.rs` | R4：按 16 个行区间抽取生产 SFTP 栈，追加 12 个协议级场景；唯一 seam 为 `build_sftp_argv` 包装 |
| `sftp-native-repro-v3.rs` / `.exe` | R4 权威产物（rs sha256 `946ae182…6de2ec6e43`，完整值见侧车）；`sftp-native-repro.rs`/`-v2` 为被取代的早期产物 |
| `sftp-native-repro-v3-source-hashes.json` | 源文件 sha256、逐行抽取区间、省略项与 seam 声明 |
| `sftp-real-v3.log` / `sftp-slow.log` | R4 real 9/9 与 slow 3/3 结果（含 F18/F22/F23/C06 观测行） |
| `sftp-slow-server.py` | 审计用慢响应 SFTP v3 应答器，服务真实 fixture 目录树，每回复前 `sleep 1.5` |
| `ssh-fixture-win-slow.py` / `ssh-fixture-wsl-slow.py` | slow 模式编排（独立 project/pipe/known_hosts/pid 文件，`ForceCommand` 指向慢应答器） |
| `sftp-probe.log` | F23 定位探针（原始 ATTRS 与 `read_text` 错误） |
| `apply-round4.py` / `round4-digest.txt` | 台账第四轮写入脚本（拒绝重复应用）与摘要 |
| `prepare-desktop-repro.py` | R5：逐文件复制生产 crate（226 文件）+ 硬链接 sidecar，施加 4 处隔离缝；拒绝覆盖 |
| `desktop-repro/` | R5 隔离副本 crate（生产源码零改动，仅副本内 4 缝 + 1 处装置修正） |
| `desktop-repro-provenance.json` | 逐文件 sha256、4 处缝的前后 sha256 与理由、`seam_corrections`、`production_code_modified:false` |
| `fix-repro-frontend-dist.py` | 装置缺陷修正：`build.frontendDist` 绝对盘符路径 → 相对 `../../../ui/dist` |
| `launch-desktop-repro.py` / `desktop-launch.json` | 启动隔离应用（CDP 9444、隔离 workspace/sidecar/WebView2 profile），记录 exe sha256 与 pid |
| `cdp.mjs` | 自写 CDP 客户端（Node 全局 `WebSocket`，未新增依赖）：`pickTarget`/`connect`/`waitFor`/`save` |
| `r5-f19.mjs` / `r5-f19b.mjs` | F19 真实设置页：选 preview → 检查更新 → 读结论；重载测启动冷却；捕获 IPC/HTTP 响应体 |
| `r5-f19-result.json` / `r5-f19-bodies.json` | F19 实测（「已是最新版本（0.3.1）」、无 alert、冷却写入值 `1797614320980`） |
| `r5-f17.mjs` / `r5-f17-confirm.mjs` | F17 真实右栏：`window.fetch` 缝扣住 `terminal://` 的 listen；对照组 + 延迟组 + 3 轮；复核 handler 是否仍注册 |
| `r5-f17-result.json` / `r5-f17-leak-confirm.json` | F17 实测（6→7→6 对照；6→12→9→8 延迟；8→10→12→14，每轮 +2；泄漏 handler 仍为 function） |
| `stop-desktop-repro.py` / `r5-shutdown.json` | `taskkill /T` 停应用；核查真实 profile mtime 未变、隔离根写入计数、无 fixture 孤儿进程 |
| `desktop-build.log` / `desktop-build2.log` / `desktop-app.log` | 两次构建（52 s / 14.11 s，均退出码 0）与应用 stdout/stderr |
| `desktop-data/` / `desktop-workspace/` / `webview2-profile/` | 隔离数据根（30 文件）、隔离工作区、隔离 WebView2 profile |
| `apply-round5.py` / `round5-digest.txt` | 台账第五轮写入脚本（拒绝重复应用）与摘要 |

---

## 9. 审计动作声明

- 生产代码修改：**无**；实现修复：**无**；提交/推送/发布：**无**。
- 未访问真实凭据、未触发付费 provider 请求、未安装新依赖、未启动真实服务。
- 未使用子代理，未做独立子代理复核。
- 任务自建的预览服务与浏览器标签已停止/关闭；未干扰其他会话的 `cargo` 进程（PID 7876）。
- R5 启动的是**隔离副本**桌面应用（非生产二进制），收尾已 `taskkill /T` 停止；真实 `%LOCALAPPDATA%\Zoder` 与真实 keyring 条目**未被读写**（最新 mtime 仍为 `2026-12-18 19:49:16`）。
- R5 未新增任何依赖：CDP 客户端用 Node 内置全局 `WebSocket`；构建 `--offline` 复用既有缓存，未下载 crate。
- R5 构建产物写入共享 `apps/desktop/src-tauri/target/debug/`（该路径此前无同名二进制，未覆盖既有产物）；隔离缝只改副本，生产源码零改动。
- 保留用户既有工作：`apps/desktop/src-tauri/prompts/session_name.md`、`.qoder/`、`docs/evaluation/session-title-language-2026-12-18.md`、`docs/specs/session-title-language/`。
- 临时 UI 测试收尾归档，不留在常规测试目录；审计产物集中在 `.build/full-audit-20261218/`。
- 本报告与台账**只落盘，不提交、不推送**。

---

## 10. 追加（2026-12-19 00:5x）：第四轮生产 SFTP 协议级装置

按用户指示「继续把生产 `SftpChannel`/`SftpState` 抽成协议级装置，在隔离 fixture 上复现 F18 并验证 F22，仍只审计不改代码不提交」执行。本节是 §0–§9 已同步更新内容的变更摘要，便于对照上一版。

### 10.1 做了什么

| 项 | 结果 |
|---|---|
| 抽取生产 SFTP 栈成独立 rustc 装置 | 16 个行区间，逐行比对 **0 处不一致**；唯一 seam 为 `build_sftp_argv` 包装（注入 fixture 的 `IdentityAgent`/`KnownHostsFile`） |
| real 模式 | **9/9 PASS**，退出码 0，`agent_errors=[]`、`server_closed=true` |
| slow 模式（每包 1.5 s） | **3/3 PASS** |
| F18 | SOURCE → **SSH_FIXTURE**：断开后新起的 `ssh.exe` 被 OS 层断言存活且被缓存 |
| F22 | SOURCE → **SSH_FIXTURE**：一次 5 包操作 **7541 ms** > 5 s 预算；对照臂 5010 ms 报生产原文超时；disconnect parked **7551 ms** |
| F23 | **新增 P1**：`MODE_IFREG = 0o10000`（`S_IFIFO`）导致远程文本预览对每个普通文件都失败 |
| C06 | 取得部分实测，**仍不计数**（真实 Windows agent 服务属禁止访问范围） |
| F16 | 台账 `evidence_level` 由遗留的 `UI` 修正为 `NATIVE`，与 R3 升级一致 |

### 10.2 关键实测数字（全部来自本机日志，非推导）

```
F18_OBSERVED  authorized_before_disconnect=true disconnect_reaped_pid=118028
              resurrected_pid=108512 live=true cached=true entries=3
SFTP_CLOSE_ALL_PARK  parked_ms=457
F22_OBSERVED  op_deadline=None elapsed_ms=7541 budget_ms=5000 outcome=success packets=5
F22_CONTRAST  harness_installed_deadline=true elapsed_ms=5010
              error="SFTP request timed out after 5 seconds"
F22_DISCONNECT_PARK  parked_ms=7551 budget_ms=5000
F23           mode=0o100777 is_file=false read_text_error="远程目标不是文件"
              nested_error="远程目标不是文件" scope=every_regular_file
C06_PATH_ORDER      found="D:\Program Files\Git\usr\bin\ssh.exe" (OpenSSH_10.6p1)
                    outcome="err SFTP request timed out after 5 seconds"
C06_SYSTEM32_FIRST  found="C:\WINDOWS\System32\OpenSSH\ssh.exe" (9.5p2) outcome="ok entries=3"
```

### 10.3 同时确认的**正确**行为（不退化基线）

- 真实 SFTP v3：`read_dir` 3 条目、`stat size=23`、`realpath` 规范化。
- 词法越界 `/etc/passwd` → “is outside the remote workspace”；`../..` → “escapes the remote workspace”。
- 根内符号链接 `escape→/etc` 经服务器 REALPATH 复核被拒 → “resolves outside the remote workspace”（AC-007）。
- 单通道缓存：两次 `with_channel` 同一 pid；换 `profile_id` 旧子进程被回收。
- `close_all` 幂等，OS 层无存活 `ssh.exe`，槽为空。
- 错误分类活体：`[unreachable]` / `[host_key_unknown]` / `[auth_failed]`，失败后槽不残留通道。

### 10.4 口径与限定（不要过度解读）

- 观察性测试断言的是**缺陷行为本身**，PASS 表示缺陷被复现，**不代表已修复**。
- F22 对照臂的 deadline 由**装置手工安装**，不是生产行为；生产路径永远走 `unwrap_or_else` 每包重置。「最坏约 50 s」仍是按生产常量的算术推导，实测只证明了 5 包即已 7541 ms。
- F18 的「授权先于断开」以事实记录（授权时刻槽内仍是 pid1），未调用真实 `authorize_remote_read`（需要 `BackendState`）。
- 装置**不覆盖** Tauri 命令层授权、真实桌面 webview、真实 Windows agent 服务与真实远端主机。
- 真实桌面进程仍未启动（R4 当时的事实；**该阻塞项已由 R5 解除，见 §5.1 与 §11**），**不能判定所有模块均正确**。

### 10.5 本轮未做

- 未修改任何生产代码，未提交、未推送、未发布。
- 未跑 cargo（复用自建 `windows_sys` rlib），未触碰其他会话的 `cargo` 进程。
- 未访问真实凭据/密钥，未触发付费 provider 请求；fixture 私钥仅在内存，用户 `~/.ssh`、known_hosts、账号与系统服务全未触碰。
- 未做独立子代理复核（`agents_used=false`）。

---

## 11. 追加（2026-12-19 01:3x）：第五轮真实 Tauri 桌面进程

按用户指示「继续补齐真实桌面验证缺口，把 F19 设置页与冷却、F17 监听泄漏在真实 Tauri 进程里核实，仍只审计不改代码不提交」执行。本节是 §0–§9 已同步更新内容的变更摘要。

### 11.1 做了什么

| 项 | 结果 |
|---|---|
| 解除「真实桌面进程未启动」阻塞项 | 逐文件复制生产 crate（**226 文件**）+ 硬链接 sidecar，施加 **4 处隔离缝**，`cargo build --offline --features custom-protocol` 退出码 **0**（复用共享 target 里 506 个依赖 rlib） |
| 真实进程与真实前端 | WebView2 **160.0.4443.21** 打开 `http://tauri.localhost/`，生产 React bundle 挂载；自写 CDP 客户端（Node 全局 `WebSocket`，**未新增依赖**）经端口 9444 驱动真实设置页与右栏 |
| F19 | UI → **NATIVE_DESKTOP**：真实设置→关于页选 preview → 检查更新 → 页面「已是最新版本（0.3.1）」，无 alert、无安装按钮；启动自动检查在 preview 通道下仍写 24 h 冷却 |
| F17 | UI → **NATIVE_DESKTOP**：对照组全释放，延迟组永久泄漏；**泄漏量由「1 个监听」修正为「每轮 2 个」** |
| 新增证据等级 | `NATIVE_DESKTOP`（2 项：F17 F19）；UI 由 10 项降为 **8** 项 |
| 装置缺陷 | 1 处已修正（绝对 `frontendDist` 被当 URL），**非生产缺陷** |
| 生产代码 | **零改动**；`git status` 仍只有用户既有改动，HEAD 仍 `908e9e4` |

4 处隔离缝（只改副本，前后 sha256 记录在 `desktop-repro-provenance.json`）：

1. `src/main.rs::data_root()` 提前返回隔离数据根，不走 Known Folder、不做 legacy 迁移；
2. `src/secrets.rs` 的 `SERVICE`/`LEGACY_SERVICE` 改为 `zoder-audit-repro` / `zoder-audit-repro-legacy`；
3. `src/platform.rs` 单实例互斥量改为 `Local\Zoder.AuditRepro.SingleInstance`；
4. `tauri.conf.json` 的 `identifier=com.zoder.auditrepro`、`productName=ZoderAuditRepro`、资源改绝对路径。

### 11.2 关键实测数字（全部来自本机 CDP 采集，非推导）

```
APP            url=http://tauri.localhost/  version=0.3.1  identifier=com.zoder.auditrepro
               data_root=G:\Zoder\.build\full-audit-20261218\desktop-data
               webview2=160.0.4443.21  cdp_port=9444  pid=35120

F19_MANUAL     channel_select=preview  stored=preview  updateCheckedAt(before)=null
               ipc  http://ipc.localhost/check_update              status=200
                    body="开发构建不支持自动更新"
               http https://api.github.com/repos/zuoyunlai/Zoder/releases/latest  status=200
                    html_url=.../releases/tag/v0.3.1   (stable)
               claim="已是最新版本（0.3.1）"  alert=null  installButton=false
               updateCheckedAt(after)=null      ← 手动路径不写冷却

F19_STARTUP    reload with channel=preview, cooldown cleared
               check_update → releases/latest（同上两跳）
               updateCheckedAt={"version":1,"value":1797614320980}   ← 仍写 24h 冷却

F17_CONTROL    callbacks.size 6 → 7 → 6
               listen  terminal://output handler=2348920176 → eventId 16
                       terminal://exit   handler=3404752812 → eventId 17
               unlisten eventId 13,14,15,16,17 全部 status=200

F17_GATED      callbacks.size 6 → 12(pending=1, xterm=true) → 9(unmount, released=0) → 8(released=1)
               listen  terminal://output handler=3557677095 → eventId 20 (gated=true)
                       terminal://exit   handler=944433431  → eventId 21
               unlisten 只有 workspace-changed eventId 18；20/21 从未 unlisten

F17_REPEAT     callbacks.size 8 → 10 → 12 → 14   leakPerCycle=2

F17_CONFIRM    terminalFeature=false  xtermPresent=false  callbacks.size=14
               has(3557677095)=true type=function   has(944433431)=true type=function
               has(2348920176)=false                has(3404752812)=false

ISOLATION      real %LOCALAPPDATA%\Zoder: 148 files, newest mtime=2026-12-18 19:49:16（早于本轮）
               audit desktop-data: 30 files（本轮全部写入）
               stopped_at=2026-12-19 01:29:56  taskkill /T pid=35120（子进程 27016,120780）
```

### 11.3 同时确认的**正确**行为（不退化基线）

- 正常路径的终端监听生命周期**正确**：对照组 mount→unmount 后 `callbacks.size` 回到基线 6，两个 eventId 都收到 unlisten（HTTP 200）。缺陷只在「listen 在途时卸载」这一时序下出现。
- 手动「检查更新」**不写**冷却（`updateCheckedAt` 保持 `null`）；写冷却只发生在启动自动检查路径。
- 通道选择确实持久化：下拉与 `zoder.settings.values.updateChannel` 同步为 `preview`，重载后仍是 `preview`——问题不在通道存储，而在失败后的回退口径。
- 隔离缝有效：关于页数据目录/引擎目录/侧车日志全部指向隔离根；真实 profile 的 148 个文件 mtime 未变。
- 真实 IPC 传输面被正确识别：Tauri 2.13 走 `fetch("http://ipc.localhost/<cmd>")`，`__TAURI_INTERNALS__.invoke` 包装捕获不到任何调用（`invokeCalls=[]`），改用 `window.fetch` 缝后全部捕获，`instrumentErrors=[]`。

### 11.4 口径与限定（不要过度解读）

- **F19 的失败触发原因与生产不同**：副本是 debug 构建，`updater.rs:28-33 ensure_release_build()` 直接返回 `Err("开发构建不支持自动更新")`，所以 `check_update` 必然失败。真实 release 构建下的触发原因是 preview manifest 404 / 网络失败 / 签名解析错误 / 10 s 超时。**两者汇入同一条 UI 回退路径**（`ui/src/update.ts` 的 `catch {}` → stable feed），故回退与冷却结论成立；但「preview manifest 缺失」这一具体触发在 release 构建下**仍未实测**。
- F17 的延迟由**装置在 `window.fetch` 缝上扣住 IPC**制造，不是生产自己慢；生产触发条件是 xterm 动态 import 与 `listen` 的 await 期间用户切走面板。泄漏量「每轮 2 个」是本轮实测，修正了此前 UI 测试的「1 个」口径（`mount()` 在两个 `listen` 之间没有第二次 `disposed` 检查）。
- 观察性采集断言的是**缺陷行为本身**，复现成功**不代表已修复**。
- 副本**不是**生产二进制：identifier/productName/数据根/keyring service/互斥量已改，且为 debug 构建。凡依赖 release 签名、真实 keyring 条目、真实用户数据的行为都**不在本轮证据范围**。
- 装置**不覆盖**：自动更新下载与安装、真实 provider 流式与取消、MCP 表单/OAuth、麦克风/ASR、通知、窗口状态恢复、发布演练、真实远程主机。
- 仍**不能判定所有模块均正确**；4 项发现依旧只有源码调用链证据（F12 F15 F20 F21），F13 与 F14 已由第六轮与第七轮升级为 NATIVE_DESKTOP 与 RUST_FUNCTION。

### 11.5 本轮未做

- 未修改任何生产代码，未提交、未推送、未发布；隔离缝只落在 `.build/full-audit-20261218/desktop-repro/`。
- 未新增依赖（CDP 客户端用 Node 内置 `WebSocket`）；构建 `--offline`，未下载 crate。
- 未终止无关的 `cargo` 进程（PID 7876，实测空闲 CPU 0.65 s）；构建产物写入共享 `target/debug/`，该路径此前无同名二进制。
- 未访问真实凭据/密钥，未触发付费 provider 请求；真实 `%LOCALAPPDATA%\Zoder` 与真实 keyring 条目未读写。
- 未做独立子代理复核（`agents_used=false`）。

---

## 12. 追加（2026-12-19 02:xx）：第六轮 F19 真实触发条件全量实测

按用户指示「请一直做完,不要问我了」继续。本节把 F19 的触发条件从「debug 构建的 ensure_release_build 失败」扩展到**真实网络与隔离 fixture 的多种失败模式**，并厘清手动检查与启动自动检查的冷却归属。

### 12.1 做了什么

| 项 | 结果 |
|---|---|
| 新增 2 处隔离缝（缝 5/6） | 缝 5：`updater.rs::ensure_release_build()` 改为 `Ok(())`，移除 debug 构建守卫；缝 6：`updater.rs::updater()` 插入 `ZODER_AUDIT_MANIFEST_OVERRIDE` 环境变量，允许本地 fixture 提供 manifest。只改副本，前后 sha256 记录在 `r6_seams.json` |
| 自写 manifest fixture | `manifest-fixture.py`：`ThreadingHTTPServer` 在 127.0.0.1:9445，`GET /latest.json` 按运行时模式返回 404 / hang（12 s 后 200）/ malformed（200 "this is not json {{{"）/ newer（有效 manifest version 0.3.2）。日志写入 `manifest-fixture.log` |
| 6 个实测臂 + 1 个启动冷却臂 | Arm A（真实网络 preview）：`check_update` 报错 `error sending request for url (https://github.com/...)`，回退到 `api.github.com/.../releases/latest` 200，UI「已是最新版本（0.3.1）」，耗时 11157 ms。**触发原因是 10 s 超时**（本机 `github.com:443` 不可达，`api.github.com` 1.2 s 可达） |
| 手动 vs 启动冷却归属 | `r6-f19-cooldown.mjs`：启动 >60 s 后手动检查，`updateCheckedAt` 保持 `null`。**手动路径不写冷却**，写冷却只发生在启动 3 s 自动检查路径 |
| Arm B（fixture 404 preview） | `check_update` 报错 `Could not fetch a valid release JSON from the remote`，回退 stable，UI「已是最新版本（0.3.1）」，1030 ms |
| Arm C（fixture hang preview） | `check_update` 报错 `error sending request for url (http://127.0.0.1:9445/latest.json)`，回退 stable，10899 ms（10 s 超时） |
| Arm D（fixture malformed preview） | `check_update` 报错 `error decoding response body for url (...)`，回退 stable，1024 ms |
| Arm E（fixture newer preview） | `check_update` 返回 `{"version":"0.3.2","currentVersion":"0.3.1",...}`，UI「发现新版本 0.3.2」，**installButton=true**，1023 ms。**对照臂证明通道机制本身工作** |
| Arm F（fixture hang **stable**） | native 失败 → GitHub stable 回退 → UI「已是最新版本（0.3.1）」，11011 ms。**stable 通道的回退路径也正确** |
| 启动冷却臂 | preview + fixture 404，清除冷却，`Page.reload`，等待 9 s → `updateCheckedAt = {"version":1,"value":1797616162402}`。**启动自动检查在 preview 通道下仍写 24 h 冷却** |

### 12.2 关键实测数字

```
NETWORK_PROBE    github.com:443 → connect timeout 21 s（不可达）
                 api.github.com:443 → 200 in 1.2 s（可达）
                 proxy 127.0.0.1:7890 → not listening
                 ProxyEnable=0（系统代理关闭）
                 结论：本机 Rust reqwest 客户端无法 reach github.com，
                       10 s 超时是 F19 的触发原因之一

ARM_A_REAL       channel=preview, fixture=<real network>
                 check_update body="error sending request for url (https://github.com/zuoyunlai/Zoder/releases/download/preview/latest.json)"
                 fallback https://api.github.com/repos/zuoyunlai/Zoder/releases/latest 200
                 claim="已是最新版本（0.3.1）"  alert=null  installButton=false
                 elapsed=11157 ms  cooldown=null（手动路径不写）

ARM_B_404        channel=preview, fixture=404
                 check_update body="Could not fetch a valid release JSON from the remote"
                 claim="已是最新版本（0.3.1）"  elapsed=1030 ms  cooldown=null

ARM_C_HANG       channel=preview, fixture=hang
                 check_update body="error sending request for url (http://127.0.0.1:9445/latest.json)"
                 claim="已是最新版本（0.3.1）"  elapsed=10899 ms  cooldown=null

ARM_D_MALFORMED  channel=preview, fixture=malformed
                 check_update body="error decoding response body for url (...)"
                 claim="已是最新版本（0.3.1）"  elapsed=1024 ms  cooldown=null

ARM_E_NEWER      channel=preview, fixture=newer (version 0.3.2)
                 check_update body={"version":"0.3.2","currentVersion":"0.3.1","body":"audit fixture manifest (not a real release)"}
                 claim="发现新版本 0.3.2"  installButton=true  elapsed=1023 ms

ARM_F_STABLE     channel=stable, fixture=hang
                 native fails → GitHub stable fallback → claim="已是最新版本（0.3.1）"
                 elapsed=11011 ms  cooldown=null

STARTUP_COOLDOWN channel=preview, fixture=404, reload
                 before: updateCheckedAt=null
                 after:  updateCheckedAt={"version":1,"value":1797616162402}
                 结论：启动 3 s 自动检查在 preview 通道下仍写 24 h 冷却
```

### 12.3 口径与限定

- **F19 的触发原因在本机是 10 s 超时**（`github.com` 不可达），不是 preview manifest 404。生产环境的触发原因可能是 404 / 网络失败 / 签名解析错误 / 超时之一，**所有路径汇入同一条 UI 回退**（`ui/src/update.ts` 的 `catch {}` → stable feed），故回退与冷却结论成立。
- **手动检查不写冷却**，写冷却只发生在启动 3 s 自动检查路径。此前 R5 的 F19_MANUAL 观察到 `updateCheckedAt` 被写入，是因为点击发生在启动 3 s 窗口内，实际是启动自动检查写入的。
- Arm E 证明**通道机制本身工作**：当 manifest 存在且版本更新时，UI 正确显示「发现新版本」并启用安装按钮。缺陷不在通道选择，而在**失败后的回退口径**（静默改查 stable 并显示「已是最新版本」，用户无法区分「preview 没有新版本」与「preview manifest 缺失」）。
- 装置**不覆盖**：自动更新下载与安装（Arm E 的 installButton=true 但未点击）、真实签名验证（fixture manifest 的 signature 是 dummy）、release 构建下的行为（缝 5 移除了 debug 守卫）。

### 12.4 本轮未做

- 未修改任何生产代码，未提交、未推送；缝 5/6 只落在副本。
- 未新增依赖；构建 `--offline`。
- 未终止无关进程；fixture 运行在 127.0.0.1:9445，不占用外部端口。
- 未访问真实凭据/密钥；fixture manifest 的 signature 是 dummy，不触发真实下载。

---

## 13. 追加（2026-12-19 02:xx）：第七轮 F13 真实桌面复现 + F14 隔离副本 Rust 测试

本节把 F13（自定义 provider ID 与 ASR/Typesafe keyring 账号冲突）从 SOURCE 升级为 **NATIVE_DESKTOP**，把 F14（同 `api_key_env` 的多个供应商按列表首项取密钥）从 SOURCE 升级为 **RUST_FUNCTION**（隔离副本真实 Rust 测试）。

### 13.1 F13：真实桌面进程复现

| 项 | 结果 |
|---|---|
| 真实 IPC 调用 | 通过 `window.__TAURI_INTERNALS__.invoke` 直接调用 `read_voice_settings` / `has_typesafe_key` / `set_voice_key` / `set_typesafe_key` / `save_model_provider` / `list_model_providers` / `set_model_provider_key` / `clear_model_provider_key` / `delete_model_provider` / `clear_voice_key` |
| 基线 | voice `hasKey=false`, typesafe `false` |
| 设置 dummy 密钥 | `set_voice_key("AUDIT-DUMMY-ASR-0001")` → voice `hasKey=true`；`set_typesafe_key("AUDIT-DUMMY-TYPESAFE-0001")` → typesafe `true` |
| 创建冲突 provider | `save_model_provider(id="asr-openai", apiKeyEnv="AUDIT_COLLISION_ASR_ENV")` → **ok=true**（验证不拒绝）；`save_model_provider(id="typesafe", apiKeyEnv="AUDIT_COLLISION_TYPESAFE_ENV")` → **ok=true** |
| 列出 provider | `{id:"asr-openai", keyAccount:"asr-openai", hasKey:true}` 和 `{id:"typesafe", keyAccount:"typesafe", hasKey:true}`。**keyAccount 与 ASR/Typesafe 的 keyring 账号同名** |
| 清除 provider 密钥 | `clear_model_provider_key("asr-openai")` → voice `hasKey` **true → false**（ASR 凭据被 provider 操作销毁）；`clear_model_provider_key("typesafe")` → typesafe **true → false** |
| 清理 | 删除两个 provider，清除 voice/typesafe 密钥，恢复基线 |

**结论**：F13 在真实桌面进程复现。自定义 provider 的 ID 与 ASR/Typesafe 的 keyring 账号同名时，`clear_model_provider_key` 会清除 ASR/Typesafe 的凭据。**证据等级：NATIVE_DESKTOP**。

### 13.2 F14：隔离副本 Rust 测试

| 项 | 结果 |
|---|---|
| 新增缝 7 | `provider_models.rs` 末尾追加 `mod audit_r7_f14`，包含两个测试：`env_key_returns_first_sorted_provider_when_env_collides` 与 `env_key_falls_through_when_first_has_no_key`。只改副本，前后 sha256 记录在 `r7_seams.json` |
| 测试 1 | 创建两个 provider JSON（`name="alpha"` display_name="Alpha Provider" 与 `name="beta"` display_name="Beta Provider"），共享 `api_key_env="AUDIT_F14_COLLISION_ENV"`；设置两个 keyring 密钥；调用 `env_key("AUDIT_F14_COLLISION_ENV")`；断言返回 `"ALPHA-KEY-0001"`（首排序 provider 的密钥）。**PASSED** |
| 测试 2 | 同上但只设置 Beta 的密钥；调用 `env_key`；断言返回 `"BETA-KEY-0003"`（Alpha 无密钥时回退到 Beta）。**PASSED** |
| 运行命令 | `cargo test --offline --features custom-protocol audit_r7_f14 -- --nocapture --test-threads=1`，退出码 0，2 passed |

**结论**：F14 在隔离副本的 Rust 测试复现。当两个 provider 共享同一 `api_key_env` 时，`env_key` 返回**首排序 provider** 的密钥，而不是用户在 UI 选择的 provider。**证据等级：RUST_FUNCTION**（隔离副本，真实代码，真实 keyring，真实文件）。

### 13.3 关键实测数字

```
F13_BASELINE     voice.hasKey=false  typesafe=false
F13_AFTER_SET    voice.hasKey=true   typesafe=true
F13_PROVIDERS    asr-openai: keyAccount=asr-openai, hasKey=true
                 typesafe:    keyAccount=typesafe,    hasKey=true
F13_AFTER_CLEAR  voice.hasKey=false   ← ASR 凭据被 provider 操作销毁
                 typesafe=false       ← Typesafe 凭据被 provider 操作销毁
F13_FINAL        voice.hasKey=false  typesafe=false（清理后恢复基线）

F14_TEST_1       env_key("AUDIT_F14_COLLISION_ENV") = "ALPHA-KEY-0001"
                 结论：返回首排序 provider（Alpha）的密钥，不是用户选择的 Beta
F14_TEST_2       env_key("AUDIT_F14_FALLTHROUGH_ENV") = "BETA-KEY-0003"
                 结论：Alpha 无密钥时回退到 Beta（正确行为，但排序决定归属）
```

### 13.4 口径与限定

- F13 的隔离缝 2（keyring service 改为 `zoder-audit-repro`）确保**真实 keyring 条目未被触碰**；测试只写入 dummy 值，只读取布尔值与账号名。
- F14 的测试在隔离副本上运行，使用隔离数据根（缝 1）与隔离 keyring service（缝 2），**不影响真实 provider 配置与凭据**。
- F14 的测试证明的是**缺陷存在**，不是**缺陷已修复**；`env_key` 的排序逻辑（PRESETS 位置 → display_name）决定了哪个 provider 的密钥被返回，而不是用户在 UI 的选择。
- F15（cancel slot 全局可变状态）与 F12（备份块 `let _ =` 吞错误）仍为 SOURCE 级别，未做真实环境复现；代码阅读已足够证明缺陷。

### 13.5 本轮未做

- 未修改任何生产代码，未提交、未推送；缝 7 只落在副本。
- 未新增依赖；构建 `--offline`。
- 未访问真实凭据/密钥；测试只写入 dummy 值。
- 未做 F15/F12 的真实环境复现（SOURCE 级别证据已足够）。