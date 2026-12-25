# Zoder 全仓审计、评分与改进方向（v0.4.0+，2026-12-24）

- 基线：`feat/b3-bundled-backend-list @ fe15dac`（v0.4.0 之后 22 个提交），另有未提交改动：`prompts/session_name.md`、`docs/specs/session-title-language/`、59 个仅换行符不同的自动生成权限文件
- 环境：Windows 10.0.26320 x64、Git Bash、Node v26.13.1、rustc 1.100.1、git 2.56.1.windows.1
- 范围：`apps/desktop/src-tauri/`（71 个 Rust 文件）、`ui/src/`（242 个非测试文件）、`patches/goose/`（75 个补丁）、`scripts/`、`.github/workflows/`、`docs/specs/`
- 方法：先量后评 → 11 个分区并行静态审计 → 主控逐条读源码核实 → 关键结论做隔离实验 → 复核既往发现
- 本轮**未修改任何生产代码**，未提交、未推送。实验装置与日志在 `.build/full-audit-20261224/`（已被 `.gitignore` 忽略）

---

## 0. 结论摘要

**总分 70 / 100。** 工程基础很扎实（测试、门禁、供应链纪律都在高位），但有一个必须立即修的安全问题，以及一条被文档夸大的「硬底线」。

| 级别 | 数量 | 说明 |
|---|---:|---|
| **P0** | **1** | Git 面板执行仓库配置的 `core.fsmonitor` 命令，绕过工作区信任 |
| **P1** | **1** | 内置命令规则可被常见等价写法绕过，auto 模式下不再审批 |
| P2 | 27 | 信任门禁缺口、凭据暴露面、多后端协作健壮性、生命周期与竞态 |
| P3 | 57 | 加固项、资源上限、性能隐患、可维护性 |

上一轮（2026-12-18）的 23 项发现：**21 项确认修复**，F15、F16 只修了一部分，另有 2 项残留（见 §5）。

### 最该先做的 5 件事

1. `run_git_capped` 加 `-c core.fsmonitor=false` 与 `GIT_CONFIG_NOSYSTEM=1`，并把三处 git 调用收敛成一个封装。
2. 命令策略补规则：`ri`、`cscript`、`wscript`、`msiexec`、`git restore .`、`git checkout -- .`、`git stash drop`、`git push --force`、`robocopy /MIR`，以及 `find -exec` 与 `git --<选项> -c` 两个绕过。
3. 修正项目级命令规则的目录名：README 写 `.zoder`，引擎读的是 `.rustcode`。
4. 删除 `mcp_oauth_ensure_token`：它是全仓唯一把凭据原文交给 WebView 的命令，而且没有调用方。
5. `run_command_capped` 加超时：它现在可以无限阻塞 sidecar 启动。

---

## 1. 核实台账（分区结论 vs 主控实测）

数字对不上是常态。下表只列被主控改写的条目，未列出的分区结论均已读源码确认。

| 分区结论 | 主控核实 | 结论 |
|---|---|---|
| fsmonitor 问题定为 P1，并包含 `review_package.rs` | 实验坐实 Git 面板的 `status` 与 `diff`；审查包用的 tree-to-tree `diff --stat A..B` **不触发**（实测 0 次） | **升为 P0**，范围收窄到 Git 面板 |
| `find . -exec rm {} \;` 会被拦截 | 实测：`\;` 与 `+` 两种写法都是「无规则」 | 分区说法不成立，两种都漏 |
| 命令规则缺口定为 P2 | 主控追加 17 个样本，14 个无规则 | **升为 P1** |
| 委派孤儿任务定为 P1 | 属实；但功能默认关闭、需模型给出非法参数、可用 `task_cancel` 恢复 | 降为 P2 |
| 供应商编辑分支缺预设名校验 P2 | 属实；界面禁用了 ID 输入框，全仓仅一处调用 | 降为 P3 |
| 「两个设置并发保存会互相覆盖」P2 | 不成立：`save_engine_setting` 是同步命令且未标 `(async)`，Tauri 宏只把标了 `(async)` 的同步函数送进线程池，两次保存不会交错（依据宏与 IPC 处理方式，未在运行时验证）；真实窗口只在 Zoder 与 goose 交叉写之间 | 降为 P3，触发条件改写 |
| Markdown 流式分割卡顿 P2 | 实测：100 KB 每次 1.66 ms，200 KB 6.26 ms，极端 22.63 ms | 降为 P3 |
| 草稿附件缓存 P2 | 属实，但要多会话都带图片草稿才明显 | 降为 P3 |
| `data:` 图片不渲染 P2 | 属实（react-markdown 10.1.0 的 `defaultUrlTransform` 只放行 http/https/irc/mailto/xmpp），场景少见 | 降为 P3 |
| 聊天列表无虚拟化、工具输出无截断 P2 | 事实属实，**耗时未实测** | 降为 P3，标「待实测」 |
| 发现向导缺 dialog scope P2 | 属实（12 个模态框里唯一一个） | 降为 P3 |
| 启动时不复核命令指纹 P2 | 属实；`backends.json` 在用户数据目录，篡改它需要本机写权限 | 降为 P3 |
| 撤销写回非原子、快照对象不回收 P2 | 属实；原内容仍在快照库里可重试 | 降为 P3 |
| 项目级规则目录名不一致 P3 | README 是用户唯一的依据，按它放置的规则静默不生效 | **升为 P2** |
| C03（media/html TOCTOU）加固项 | `open_file_within` 先打开再对句柄取最终路径，窗口已闭合 | 结案 |
| 补丁 README 缺 12 个以上补丁条目 | 逐个补丁号在 `patches/goose/README.md` 里检索，只有 0073 未出现 | 分区说法不成立 |

---

## 2. 本轮实际运行的验证

| 项 | 结果 | 限定 |
|---|---|---|
| `cargo fmt --check` | 通过 | — |
| `cargo clippy --all-targets -- -D warnings` | 通过 | 命中缓存，源码自上次构建未变 |
| Rust 单测 | 920 个：913 通过、0 失败、7 忽略 | 忽略项是需真实 provider/进程 的手动测试 |
| UI `tsc -b` + `vite build` | 通过 | 主包 1,852 kB（gzip 534 kB），有超大 chunk 警告 |
| UI 单测 | 241 个文件，2090 个测试通过 | 25.7 秒 |
| 端到端 | 53 个通过 | 16 个 spec 文件 |
| 规格与能力门禁 | 全部通过 | `check:specs` 0 findings；`analyze:specs` 33 个规格、3 条 LOW；205 条命令注册 = 声明 = 授权 = 生成权限 |
| **实验 1：fsmonitor** | Git 面板同款命令触发 2 次；加 `-c core.fsmonitor=false` 后 0 次 | 隔离仓库，钩子只写标记文件 |
| **实验 2：命令策略** | 用 `#[path]` 只读引入打过补丁的 `command_policy.rs`，对 17 个样本求值 | 生产规则表，未含用户规则 |
| **实验 3：Markdown 分割计时** | 见 §1 | Node 跑原函数，非 WebView |

---

## 3. 评分

### 3.1 量化基线

| 指标 | 实测 |
|---|---|
| Rust | 71 个文件 65,100 行：生产 37,656、内嵌测试 27,515 |
| UI | 非测试 242 个文件 61,884 行；测试 241 个文件 50,082 行 |
| goose 补丁 | 75 个，+15,214 / −1,118 行，触及 106 个文件 |
| 最大文件 | `bootstrap.rs` 6,124、`acp_bridge.rs` 4,337、`backend.rs` 4,092、`store.ts` 5,223、`App.tsx` 2,423 |
| 长函数 | 12 个 ≥ 120 行，最长 `spawn_terminal_with` 405 行 |
| 风险模式（生产代码） | `unsafe` 76、`unwrap()` 61、`.lock()` 196、`#[allow(` 35 |
| 模块依赖 | Rust 22 个核心模块在同一个循环依赖环里；UI 的 `state`/`acp`/`components`/根级模块互相成环 |
| 补丁增长 | v0.1.0：15 个 → v0.2.0：73 个 → 现在 75 个 |
| 规格状态 | 29 个已实现、4 个草稿（多后端、外部后端、远程工作区、快捷键），但功能已随版本发布 |
| 节奏 | 12-06 以来 864 个提交；上一轮审计之后 123 个，其中 89 个是修复 |

### 3.2 六角度评分

| 角度 | 分 | 依据 |
|---|:-:|---|
| 功能正确性与异常处理 | 7.5 | 主链路严谨，913 + 2090 个测试全绿；扣分在归属校验的两个窗口、重连失败不回填、预览代理不支持流式 |
| 并发与性能 | 7.0 | 代际与 epoch 设计成熟；扣分在 `run_command_capped` 无超时、SFTP 写路径无超时、每条消息重读注册表、无虚拟化 |
| 边界条件与空值 | 7.5 | 大小上限随处可见；扣分在编排字符串无上限、stderr 缓冲无上限、保留设备名 |
| 架构分层 | 6.0 | Rust 侧纯逻辑与 IO 分离好，但 22 个模块成环、`bootstrap.rs` 混四种职责；UI 的 `store.ts` 单闭包持有 30 多个可变 Map |
| 可维护性 | 6.5 | 注释与测试质量罕见地高；扣分在 8 个千行 UI 文件、三套 git 调用漂移、两套会话键编码、设置页重复结构 |
| 安全与权限 | 6.0 | 密钥边界、配对网关、句柄级 TOCTOU 防护都很强；但有一个 P0、一个 P1，且功能开关只在界面层生效 |
| 工程保障（附加） | 9.0 | clippy `-D warnings`、205 条命令能力门禁、23 处 CI action 全 SHA 固定、锁文件入库、SBOM、cargo-deny 常驻 |

**总分**（安全 25%、正确性 20%、工程保障 15%、其余各 10%）：**70 / 100**。

---

## 4. 详细发现

证据等级：**实验** = 本机隔离复现；**SOURCE** = 已读完整调用链；**待实测/待核实** = 未能确认。

### 4.1 P0

#### N1 Git 面板执行仓库配置的 `core.fsmonitor` 命令，绕过工作区信任 · 实验

- 位置：`apps/desktop/src-tauri/src/workspace.rs:2105-2125` `run_git_capped`；调用点 `git_status`（`:2013`，`status --porcelain=v1 -z`）与 `git_diff`（`:2047`）；命令 `workspace_git_status` / `workspace_git_diff`（`:1997-2040`）；界面入口 `ui/src/components/GitPanel.tsx:43-70`（挂载即刷新）、`RightDock.tsx:345`。
- 现状：

```rust
// workspace.rs:2105 —— 只设了提示开关
let mut command = crate::platform::quiet_command("git");
command.arg("-C").arg(workspace).args(args)
    .env("GIT_TERMINAL_PROMPT", "0");

// snapshots.rs:146 —— 快照那条路径是关了的
.args(["-c", "core.autocrlf=false", "-c", "core.fsmonitor=false", ...])
.env("GIT_CONFIG_NOSYSTEM", "1")
```

- 实验（git 2.56.1.windows.1，仓库 `.git/config` 设 `core.fsmonitor` 指向一个只写标记文件的钩子）：

| 命令 | 钩子执行次数 |
|---|:-:|
| `rev-parse --abbrev-ref HEAD` | 0 |
| `status --porcelain=v1 -z` | **1** |
| `diff --no-ext-diff --unified=3 -- a.txt` | **1** |
| `log` | 0 |
| `diff --stat HEAD~1..HEAD`（审查包） | 0 |
| 加 `-c core.fsmonitor=false` 的 `status` / `diff` | 0 / 0 |

- 触发：用户把含恶意 `.git/config` 的目录作为工作区打开（解压包、共享盘、他人移交的目录），在右侧面板打开 Git 标签或点某个文件的 diff。`workspace_trust` 在这几个命令里没有任何检查（全文件 grep 无命中），所以选了「不加载并打开」也无效。
- 后果：以当前用户权限执行任意命令，无审批。附带问题：`run_command_capped`（`platform.rs:13-88`）没有超时，钩子不退出会卡住一个线程池线程。
- 改法：
  1. `run_git_capped` 加 `-c core.fsmonitor=false` 与 `GIT_CONFIG_NOSYSTEM=1`；
  2. 把 `workspace.rs`、`review_package.rs`、`snapshots.rs` 三处 git 调用收敛成一个 `platform::git_command()`，硬化参数只写一次；
  3. `git checkout`、`worktree add` 这类会触发 `.git/hooks` 的写操作加工作区信任门禁；
  4. `run_command_capped` 加 deadline（见 S10）。
- 验收：在带 `core.fsmonitor` 钩子的 fixture 仓库上调用 `workspace_git_status` / `workspace_git_diff` / 审查包生成，断言钩子标记文件不存在；`checkout` 在不受信任工作区被拒。

### 4.2 P1

#### N2 内置命令规则可被常见等价写法绕过 · 实验

- 位置：`patches/goose/0006-command-policy.patch` → `.build/goose/crates/goose/src/permission/command_policy.rs:245-330`（`builtin_rules`）、`:176-192`（`CommandRule::matches`）。
- 现状：规则是前缀匹配；命令不含操作符时 `exact=true`，只检查第 0 个 token；无规则时回落到模式默认值，auto 模式即放行。
- 实验（生产规则表，17 个样本，14 个无规则）：

| 命令 | 结果 |
|---|---|
| `rm -rf build`、`powershell -Command whoami`、`curl … \| iex` | PROMPT（对照） |
| `find . -exec rm {} +`、`find . -exec rm {} \;` | **无规则** |
| `ri important.txt` | **无规则** |
| `cscript //B evil.vbs`、`wscript evil.vbs`、`msiexec /i tool.msi` | **无规则** |
| `git --no-pager -c core.pager=evil.cmd log` | **无规则**（绕过 `git -c` 规则） |
| `git restore .`、`git checkout -- .`、`git stash drop`、`git push --force`、`git branch -D` | **无规则** |
| `.\evil.ps1`、`& .\evil.ps1`、`[System.IO.File]::Delete(…)`、`robocopy empty dst /MIR` | **无规则** |
| `npm install`、`cargo run`、`go run`、`dotnet run`、`pip install` | 无规则（auto 模式下属预期） |

`git -C . -c core.fsmonitor=evil.cmd status` 恰好命中 PROMPT，但那是巧合：Windows 上 token 比较不区分大小写，`-C` 被当成了 `-c`。换成 `--no-pager` 就漏了。

- 后果：README 把这组规则称为「覆盖破坏性命令与解释器的硬底线」。实测 `remove-item` 的标准别名 `ri`、`git reset --hard` 的标准等价写法 `git checkout -- .` 都不在底线内。auto 模式下，被注入或出错的模型可以删文件、丢弃未提交改动、强推而不弹审批。每轮快照能兜住工作区文件，兜不住 `stash drop` 与 `push --force`。
- 改法：
  1. 补规则：`ri`、`cscript`、`wscript`、`msiexec`、`installutil`、`git restore`、`git checkout --`、`git stash drop`、`git push -f/--force/--force-with-lease`、`git branch -D/-d`、`robocopy`（含 `/MIR` 时）、`clc`、`cipher`；
  2. `git -c` 改为识别「`git` 之后的任意全局选项后面出现 `-c`/`-C <路径>`」；
  3. `find` 的 `-exec`/`-execdir` 后第一个 token 做内嵌匹配，或把 `find` 整体列为 prompt；
  4. 在 README 如实写明这是防误伤的前缀名单，不是安全边界。
- 验收：上表 14 条全部变为 PROMPT；`cargo test`、`npm run build` 等常用命令不退化。

### 4.3 P2 · 安全与信任

| ID | 位置 | 问题 | 改法 |
|---|---|---|---|
| S1 | `mcp_oauth.rs:855-872`、`main.rs:480` | `mcp_oauth_ensure_token` 把 OAuth 访问令牌原文经 IPC 返回；全仓无调用方。它是唯一把凭据交给 WebView 的命令 | 删除；确需保留改为只返回是否就绪 |
| S2 | `command_policy_manager.rs:13`、`README.md:175`、`patches/goose/README.md:537` | README 写项目级规则在 `<workspace>\.zoder\command_rules.yaml`，引擎读的是 `.rustcode/`。按文档放置的收紧规则静默不生效 | 引擎双读两个目录并迁移，或改文档 |
| S3 | `lsp.rs:774-841`、`:513-531` | `diagnose` 无工作区信任判定；在不受信任的 Rust 仓库打开 `.rs` 会启动 `rust-analyzer`，间接执行 `build.rs`。该功能由默认关闭的 `LspDiagnostics` 开关控制 | `diagnose` 入口复用 `library.rs:1029` 的 `workspace_trusted` |
| S4 | `terminal.rs:1244`、`local_control.rs:843`、`preview_proxy.rs:106`、`bootstrap/remote.rs:491` | `terminal_start`、`start_local_control`、`preview_open`、`remote_connect` 及 `remote_fs_*` 没有 `features::require`，功能开关只剩界面隐藏 | 入口加门禁；关闭时停掉对应运行时 |
| S5 | `goose.rs:553` | sidecar 二进制缺失时回退到裸名 `goose`，按 PATH 找到未打补丁的 goose，却仍按「内置」对待（无信任门禁、无脱敏） | 兜底分支返回错误并提示安装损坏 |
| S6 | `patches/goose/0042`、`goose.rs:806-812` | 环境清理按名单删除变量，用户在 MCP 条目里显式声明的同名变量（如 `OPENAI_API_KEY`）也被删掉，MCP 认证静默失败 | 区分「注入名单」与「禁读名单」，或在清理后重写用户声明的值 |
| S7 | `zoder_mcp.rs:1158-1168`、`store.ts:3865-3887` | 子线程完成通知以 `[system]` 开头，后面原样拼子线程给的 `result`，再作为用户提示发给父线程。子线程输出因此获得更高权威，且长度无上限 | 去掉前缀，改为来源标注加引用块，截断到 2 KiB |
| S11 | `workspace.rs:962`、`:1034` | `read_workspace_file` / `write_workspace_file` 的工作区根由渲染层传入，只校验本地作用域。渲染层被注入后可读写任意目录 | 命令层比对活动工作区根 |

### 4.4 P2 · 健壮性与正确性

| ID | 位置 | 问题 | 改法 |
|---|---|---|---|
| S8 | `zoder_mcp.rs:1001-1033` | `delegate_task` 的创建、就绪、派发三步非原子；派发失败后任务永久停在 `ready` 并计入并发上限（默认 4） | 合并为单次 `mutate`，失败回滚；并发只数 `Dispatched` |
| S9 | `orchestration.rs:18`、`:713-733` | `orchestration.json` 的任务、派发、消息从不清理，单条 `result` 无上限；涨到 1 MiB 后所有写入失败 | 入口限长；按终态与时间裁剪 |
| S10 | `platform.rs:13-88`、`goose.rs:719-733` | `run_command_capped` 无超时；每次 sidecar 启动都会同步跑 `git --exec-path`，git 挂起则启动永久停在 `starting` | 加 deadline，超时 kill；照 `backend.rs:730` 的 `wait_bounded` |
| C1 | `store.ts:2189-2250` | `promptNow` 的失败路径在 `await` 之后重新计算后端作用域，成功路径用的是入口捕获的键。多后端下切换后端会残留旧会话的运行态 | 入口捕获 `backendId`，全程使用 |
| C2 | `store.ts:4304-4317` | `openSession` 在 `await ensureThreadBinding` 之后直接写 `currentId`，没有像 `newSession` 那样复查连接代际 | 写入前加代际检查 |
| C3 | `store.ts:1056-1065` | 重连回调先清空消息再加载，失败时只设错误条，不回填快照 | 失败分支用 `takeSnapshot` 回填 |
| C4 | `preview_proxy.rs:269-292` | 预览代理把上游响应整段缓冲到结束或 10 秒超时才下发，也不处理 `101`。依赖 WebSocket 的开发服务器（Vite HMR）在预览标签里不可用 | 改为流式转发；`101` 走双向复制或明确拒绝 |
| C5 | `remote_fs.rs:474-483` | SFTP 写路径没有超时（读路径有）。远端停摆时写满管道会一直持锁，`close_all` 排在同一把锁后面，断开也挂死 | 写路径装同样的操作时限 |
| C6 | `terminal.rs:1695-1723` | `terminal_restart` 在 spawn 之后直接插入，不核对世代；F16 的修复只覆盖了 `terminal_start` 与 `terminal_start_ssh` | 改走 `insert_started_terminal` |
| C7 | `terminal.rs:489-504` | SSH stderr 缓冲只在遇到换行时消费，无上限 | 设上限并注入截断标记 |
| C8 | `workspace_watch.rs:315-324` | 监听循环处理完一批变更后睡 400 ms 才回调，期间没有挂起的读取，这段时间的文件事件丢失 | 先重挂读取再延迟合并发射 |
| C9 | `skill_probe.rs:17`、`:316-322` | 技能探测的 60 秒超时只交给界面执行，后端不回收；界面没调停止时占满 2 个名额后新探测全被拒 | 服务端定时回收 |
| C10 | `pairing.rs:1055-1063`、`:1092-1114` | 只读配对过滤器对解析失败的文本帧返回 `true`，二进制帧直通；只读边界依赖上游拒绝畸形帧 | `Err(_) => false`；二进制帧丢弃或断链 |
| C11 | `mcp_oauth.rs:398-414` | 动态注册的 `registration_endpoint` 未过 `valid_endpoint`，元数据可把它指向任意 http 地址 | POST 前校验 |
| C12 | `AutonomySettings.tsx:71-81` | 工具权限保存 `try/finally` 无 `catch`，调用方 `void save()`。失败时无提示，而乐观更新已生效，界面显示「禁止」但后端仍是询问 | 回滚本地条目并显示错误 |
| C13 | `PermissionDialog.tsx:90-92` | 审批框以 `[permission]` 为依赖自动聚焦；任何重建该对象的操作都会把焦点拉回「允许一次」 | 用稳定的 key 触发聚焦 |
| C14 | `ElicitationDialog.tsx:105-107`、`App.tsx:2368` | 表单状态只初始化一次，渲染处无 `key`。连续两个表单请求时，新表单预填上一个请求的值 | 渲染处加 `key` |
| C15 | `exportHtml.tsx:35-39` | 导出 HTML 时 Markdown 用默认的 `ReactMarkdown` 渲染，远程图片不拦截。导出的文件以 `file://` 打开时没有 CSP，模型输出里的图片地址会发请求 | 自定义 `img`，只允许 `data:` |
| C16 | `theme/link.ts:55-75`、`ThemeSettings.tsx:131` | 「从链接导入主题」用页面 `fetch` 访问主题站，生产 CSP 的 `connect-src` 只放行本机与 `api.github.com`，功能在发布版里不可用 | 加域名白名单，或改由 Rust 侧下载 |

### 4.5 P3（加固、资源、性能、可维护性）

| 分类 | 条目 |
|---|---|
| 加固 | 配对客户端令牌走查询串（`connection.ts:349-354`）；网关向回环代理转发的 goose 令牌在查询串（`pairing.rs:914-918`）；voice 接口地址接受任意 `http://`（`voice.rs:19-33`）；预览代理不加 `nosniff`；broker 未断言 loopback（`config/base.rs:46-55`）；启动时不复核命令指纹（`bootstrap.rs:1192`）；终端托管后端全量继承环境（`terminal.rs:745-752`）；`open_path` 可打开任意绝对路径（`workspace.rs:2359`）；`library_remove` 不查信任；供应商编辑分支不查预设名（`provider_models.rs:456`）；快照 `safe_join` 不过滤保留设备名（`snapshots.rs:1031`）；伴随面板的 `postMessage` 写文件无频次上限（`CompanionPanel.tsx:80-99`） |
| 资源 | `read_only_error_frame` 载荷超 125 字节不回包；OAuth 待处理流程无 TTL；快照库 git 对象不回收；技能库备份不清理；草稿附件缓存不清理；`usageBySession` 与能力探针缓存不清理；审计统计每条消息写一次盘且 method 维度无上限；过期调用令牌不清理；降级清理时 stderr 线程泄漏；删除供应商时清 Key 失败只记日志（`provider_models.rs:595`） |
| 性能 | 聊天列表无虚拟化；大文件跳行强制整文件渲染；工具输出前端无截断（**均未实测**）；Markdown 流式分割（实测 ≤ 22.63 ms）；桥每条消息重读 MCP 注册表（`acp_bridge.rs:212-236`）；预设依赖串行探测；撤销写回用非原子的 `fs::write`（`snapshots.rs:1167`） |
| 一致性 | 自定义脱敏规则只在 goose 侧生效，Rust 日志、通知、UI 不用；脱敏正则不覆盖智谱、豆包的 Key 形态；同一编排子系统的命令门禁不一致；`delivery_mode` 恒为 `prompt`；「始终允许」的作用范围未说明且 RPC 不带会话；关闭功能开关后活动外部后端继续运行；sidecar 路径不剥离客户端 `Authorization`；引擎设置读取会匹配嵌套键而写入只删顶层键（`engine_settings.rs:139`、`:216`）；Markdown 里的 `data:` 图片被置空；动态 i18n 键与硬编码的 `zh-CN` locale；引擎设置的读改写与 goose 自己改写 `config.yaml` 之间存在丢失更新窗口（`engine_settings.rs:243-246`）；后端发现向导没有注册 dialog 快捷键作用域，是 12 个模态框里唯一的一个 |
| 可维护性 | `bootstrap.rs` 6,124 行混四种职责；`store.ts` 5,223 行；`App.tsx` 2,423 行；`Composer` 40 多个 props；两套会话键编码；设置页「error/message/saving」重复 6 处以上；`profile_hash` 用 `|` 拼接字段；`Bootstrap.token` 实际是票据；`recipe-sources.json` 无版本号；`thread_store::edit` 释放锁后再读；`data_root` 迁移告警早于日志初始化；补丁 README 缺 0073 的条目；`.qoder/` 未被忽略；59 个生成文件因换行符长期显示为已修改；应用设置预览的释放时序依赖「单票槽位」；新建终端标签的快捷键不查进行中状态 |

---

## 5. 既往发现复核

| 既往 ID | 状态 | 依据 |
|---|---|---|
| F01–F07、F10、F11、F13、F14、F19 | 已修复 | 主控读了修复点源码 |
| F08、F09、F12、F17、F18、F20、F21、F22、F23 | 已修复 | 分区复核；其中带回归测试的在本轮测试中通过 |
| 2026-12-06 P0（读失败清空 `config.yaml`） | 已修复 | `read_config_text` 读失败返回错误，不写回 |
| F15 取消槽 | 部分 | 拆成了 remote/backend 两个槽；同一标签页内探测与连接仍共享 remote 槽，注释自认 |
| F16 迟到的终端启动 | 部分 | 启动路径已核世代；`terminal_restart` 与 `spawn_backend_terminal` 未核（即 C6） |
| C03 TOCTOU | 结案 | 句柄级最终路径校验闭合了窗口 |
| C06 `ssh.exe` 取 PATH 第一个 | 未变 | 新增诊断字段显示实际解析到的可执行文件 |

---

## 6. 建议修复批次（本轮未执行）

每批保持 presubmit 全绿；行为变更先更新对应规格。

| 批次 | 内容 | 对应 |
|---|---|---|
| **0 · 立即** | git 调用统一封装并关 `fsmonitor`；`run_command_capped` 加超时；命令规则补齐与匹配器修正；规则目录名对齐；删除 `mcp_oauth_ensure_token` | N1、N2、S1、S2、S10 |
| **1 · 本周** | 信任模型收口：LSP、checkout/worktree、`library_remove` 补信任门禁；四组命令补 `features::require`；去掉 `goose` 裸名回退；MCP 环境清理修正 | S3–S6、S11 |
| **2 · 多后端协作** | 委派事务化；编排存储限长与清理；完成通知去 `[system]`；`promptNow` 归属；`openSession` 代际 | S7–S9、C1、C2 |
| **3 · 生命周期** | SFTP 写超时；restart 世代；stderr 缓冲上限；探测服务端超时；OAuth 流程 TTL；只读过滤器 fail-closed；预览代理流式化 | C4–C11 |
| **4 · 界面正确性** | 重连失败回填；工具权限保存的错误处理；审批框焦点；表单 key；导出图片拦截；主题链接 CSP | C3、C12–C16 |
| **5 · 结构（零行为变化）** | `store.ts`、`bootstrap.rs`、`App.tsx` 拆分；统一 scoped key；设置页三件套收敛；4 个草稿规格收敛 | §4.5 |

`store.ts` 的拆分顺序：先抽 `StoreContext`（连接、epoch、队列等可变核，依赖注入），再按叶到根迁 `storePrompts` → `storeSessions` → `storePermissions` → `storeRemote`，最后才动连接生命周期。

---

## 7. 优化建议与发展方向

### 7.1 把「工作区信任」做成真正的安全边界

这是本轮最值得投入的方向。项目已经有信任注册表、不信任时不加载项目内容，但执行面没有清单化：git、LSP、终端托管、预览代理各自决定要不要检查。建议：

- 在规格里列出「会执行工作区内容的入口」全集，每个入口在代码里有且只有一处门禁；
- 仿照 `workspace_scope.rs:380-439` 的做法，用结构测试锁定「每个入口的守卫在副作用之前」。这次的 P0 正是没有这类测试才漏掉的。

### 7.2 命令策略改为「结构化解析 + 明确边界」

前缀黑名单做不到完整，补规则只能治标。可选路径：

- 用 PowerShell 的语言解析器拿到命令名与参数，再对「删除类动词」「配置覆盖」「解释器调用」做语义判定；
- 或者调整定位：把它明确为防误伤的前缀名单，auto 模式的安全性靠每轮快照与可撤销来保证，文档如实说明。

### 7.3 给补丁集减负

75 个补丁、新增 15,214 行，与宪法第四条「最小改动」有张力，每多一个补丁，升级 goose 的成本就高一分。可选路径：

- hooks、信任、脱敏这类通用能力向上游提 PR；
- 审批与策略这类本来就在 JSON-RPC 里能观察到的行为，移到 Zoder 自己的 ACP 桥里实现（桥已经转发所有消息）；
- 设一个可量化目标，例如两个版本内补丁行数减半。

### 7.4 多后端协作从「能跑」到「可信」

- 子线程输出一律视为不可信数据：隔离、截断、标注来源；
- 任务与消息有完整的生命周期与回收；
- 编排状态从单个 JSON 文件迁到已有锁与迁移机制的存储，或 SQLite。

### 7.5 质量保障再上一级

- 引入覆盖率与变异测试：现在没有工具配置，而测试数量已经很大，下一步要回答的是「测到了没有」；
- 把前几轮审计里的复现装置固化成常规回归；
- 对三个手写解析器做 fuzz：WebSocket 帧、SFTP 协议、命令分词器。

### 7.6 规格与实现对齐

33 个规格里 4 个仍是草稿，但功能已随 v0.3.0、v0.4.0 发布。先跑 `/spec-converge` 把状态收敛，否则后续以规格为准的修改可能把实现改回去（上一轮的 F21 就是这个教训）。

### 7.7 暂不建议投入的方向

- **跨平台**：README 写明仅支持 Windows，密钥、单实例、文件监听都依赖 Windows API。`platform.rs` 已经集中了这些差异，将来要做有基础，但现在做会摊薄安全收口的精力。
- **界面性能重构**：虚拟化、流式渲染值得做，但本轮没有实测数据支撑优先级，先加基线测量再决定。

---

## 8. 未验证与限制

- **未运行真实桌面进程**：所有界面结论来自源码阅读，没有在真实 Tauri 进程里复现。
- **未触碰真实凭据与用户数据**：`%LOCALAPPDATA%\Zoder`、凭据管理器、`~/.ssh` 均未读取。
- **LSP 的 `build.rs` 执行未实测**：S3 的后果基于 rust-analyzer 的公开行为，未在本机启动验证。
- **性能条目未实测**：见 §4.5 标注。
- **goose 侧未审计**：sidecar 的 WebSocket 帧解析宽松度（C10 的定级前提）、工具输出是否在源头截断未核实。
- **7 个 Rust 测试被忽略**：需要真实 provider 或进程，本轮没有补跑。
- **未跑 `cargo audit`、`npm audit`**：本机未装且未联网。

---

## 9. 审计动作声明

- 未修改生产代码；未提交、未推送。
- 运行过的命令：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`、`npm --prefix ui run build`、`npm --prefix ui test -- --run`、`npm --prefix ui run test:e2e`、presubmit 里的 12 个规格/能力/版本检查脚本。
- 实验装置（均在 `.build/full-audit-20261224/`，已被忽略）：
  - `metrics.mjs`、`deps.mjs`：规模与依赖图测量；
  - `fsmonitor-probe/`：隔离仓库，钩子只向标记文件追加一行；
  - `policy-probe/`：以 `#[path]` 只读引入打过补丁的 `command_policy.rs`，离线编译；
  - `split-bench.mjs`：Markdown 分割计时。
- 分区审计由 11 个子任务并行完成；其结论未经主控核实的部分已在 §1 标注或降级。
