# Zoder 全仓深度审计（v0.2.0，2026-12-09）

- 基线：`main @ 604391e`（v0.2.0），工作树干净
- 范围：`ui/`（React 19 + Tauri 前端）、`apps/desktop/src-tauri/`（48 个 Rust 模块）、`patches/goose/`（73 个补丁）、`scripts/`、`.github/workflows/`、`docs/`
- 方法：静态通读 + 机器验证 + 独立子代理复核；**不沿用** `docs/audit/full-repo-audit-2026-12-06.md` 的既有结论，所有条目以当前代码为准
- 本轮未修改任何业务代码，仅新增本报告

## 0. 结论摘要

**综合评分：7.0 / 10（B，良好；可继续发布，但建议下个补丁版本先修 1 个 P1 与 4 个高优 P2）。**

这是一个安全工程做得明显高于同类桌面应用平均水平的代码库：CSP 已落地、ACP 票据走子协议、配对/本地控制/密钥 broker 均有鉴权与配额、工作区写入链有句柄级重解析点防护、脱敏三处对齐。主要扣分不在"有没有做"，而在：

1. 配对网关的**内存上限有两个缺口**（未认证预分配、已认证分片无上限）；
2. 若干**状态机竞态与"读失败即清空"**类数据风险（regenerate、drafts、sessions.db 误隔离）；
3. 发布与供应链仍是**弱门禁**（上游只锁 tag、release 无测试、可无签名发布、Actions 未锁 SHA）；
4. 前端与后端都存在**超大单体文件**，长期维护成本在上升（store 3287 行、App 2589 行、73 个补丁 / 2.37 万行 diff）。

## 1. 评分表

| 维度 | 权重 | 得分 | 主要依据 |
|---|---:|---:|---|
| 安全 | 25% | 7.5 | 控制面完整；但配对内存 DoS（P1）、设置换行注入、归档未脱敏、DNS 重绑定残留 |
| 正确性 / 并发 | 20% | 7.0 | 测试多、主路径稳；regenerate 跨会话覆盖、drafts 读失败清空、sessions.db 误隔离、probe 限额竞态 |
| 测试与验证 | 15% | 8.0 | Rust 350（4 ignored）、UI 1249、E2E 29、脚本自检 30；缺覆盖率、变异测试与 sidecar 集成 E2E |
| 架构 / 可维护性 | 15% | 6.5 | store/App/组件单体过大；124 个命令无逐命令 ACL；73 补丁维护成本高 |
| 供应链 / 发布 | 10% | 5.5 | tag-only 上游、job 级密钥、可无签名发布、Actions 用 tag、lockfile 全指向镜像、release 不跑测试 |
| 文档 / 治理 | 5% | 7.0 | specs/ADR 体系完整；ADR 索引缺 0005/0006、状态词不合规、旧审计文档有过期结论 |
| 性能 / 资源 | 5% | 6.5 | 转录逐块复制、归档同步序列化、符号索引同步阻塞 UI、日志整文件读尾 |
| 工程效率 | 5% | 7.0 | presubmit 全面；但需关闭应用、模型面门禁在 CI 空转 |
| **加权总分** | 100% | **7.0** | 7.5×.25 + 7.0×.20 + 8.0×.15 + 6.5×.15 + 5.5×.10 + 7.0×.05 + 6.5×.05 + 7.0×.05 |

> 评分为工程判断，不是形式化度量；同一分数下，"安全"与"正确性"的权重高于外观与文档。

## 2. 本轮实际运行的验证

| 项 | 结果 |
|---|---|
| `cargo test`（src-tauri） | 350 passed，4 ignored |
| `npm --prefix ui test -- --run` | 1249 passed |
| `npm --prefix ui run build` | 通过 |
| `npm run test:e2e` | 29 passed（fake agent） |
| `scripts` 自检（check-specs / redaction parity / versions 等） | 30 项通过 |
| `npm audit --omit=dev --registry=https://registry.npmjs.org` | 0 vulnerabilities |
| `cargo audit` | **未执行**：本机未安装，且未擅自安装工具 |
| 覆盖率 / 变异测试 | **无工具配置**，无法给出可信数字 |

## 3. 问题总览

| 级别 | 数量 | 含义 |
|---|---:|---|
| P0 | 0 | 未发现可直接越权、远程代码执行或必然泄密的问题 |
| P1 | 1 | 需要在下个补丁版本修复（含两个子向量） |
| P2 | 8 | 应排期修复，存在数据风险、边界绕过或明显竞态 |
| P3 | 15 | 质量、性能、防御纵深与文档问题 |
| O（发布/供应链） | 7 | 与代码分离的工程门禁问题 |

---

## 4. P1

### P1-1 配对网关内存上限有两个缺口

**(a) 未认证请求先按 `Content-Length` 分配，最高 64×16 MB**

- 证据：`apps/desktop/src-tauri/src/pairing.rs:670` 在 token 校验失败后调用 `drain_body`；而 `drain_body` 在 `pairing.rs:748-760` 按声明长度分配：
  ```rust
  let length = header_value(head, "content-length")... .min(MAX_DRAFT_BODY); // 16 MB
  let mut body = vec![0u8; length];
  ```
  `MAX_DRAFT_BODY = 16 * 1024 * 1024`（`pairing.rs:27`），`MAX_PAIRING_CONNECTIONS = 64`（`pairing.rs:17`）。
- 影响：开启局域网配对时，任意**未认证**的局域网主机可并发 64 个 `POST /draft/set`、声明 16 MB 并慢速发送，让桌面端瞬间提交约 1 GB 零初始化缓冲（5 秒超时后释放，可循环）。这不需要 token，属于可用性攻击。
- 修复：把 `drain_body` 移到 token/Origin 校验之后；或改为固定 8 KB 栈缓冲循环 `read`，不按声明长度分配；同时对同一 IP 的预认证连接做更小的上限。
- 验收：新增"未认证 16 MB 声明不分配大缓冲"的单测；用脚本并发 64 连接测量进程私有内存。

**(b) 已认证 WebSocket 续帧无累积上限**

- 证据：`pairing.rs:1175-1177` 对 `continuation` 直接 `message.extend_from_slice(...)` 并 `frames.push(...)`，只有**单帧** 16 MB 上限（`pairing.rs:1046`），没有累积上限。
- 影响：任何持有配对 token 的设备可持续发送 `text + 无数 continuation`，`message` 与 `frames` 同步增长直至 OOM。
- 修复：累积长度超过 `MAX_WS_FRAME`（或更小的消息上限）即以 1009 关闭；`frames` 同样限长。
- 验收：新增分片累积超限的单测。

---

## 5. P2

### P2-1 设置值可用换行注入任意 `config.yaml` 顶层键

- 证据：`engine_settings.rs:138-177` 的 `validate_setting_value` 对 `"string"`（`TYPESAFE_MODEL`）走 `_ => {}`，对 `"url"` 只校验 `http(s)://` 前缀，均不拒绝 `\n`/`\r`；`update_setting_content`（`engine_settings.rs:181-200`）原样 `lines.push(format!("{key}: {trimmed}"))`。
- 影响：构造 `TYPESAFE_MODEL = "x\nGOOSE_MODE: auto\n<任意键>: <值>"` 即可写入任意顶层配置（包括 `extensions:` 这类可持久化执行配置），绕过 `engine.json` schema 的设计目的。当前只能由渲染进程调用，利用前提是 UI 被攻破或命令边界被误用，但这是明确的校验绕过。
- 修复：所有值统一拒绝 `\r`/`\n` 及控制字符；YAML 值按需加引号/转义；`save_engine_setting` 只允许清单中的唯一键，写后重新解析并校验键集合未变。
- 验收：新增换行、CRLF、`#` 注释注入、引号注入的单测。

### P2-2 `regenerate()` 在会话切换后会覆盖当前视图

- 证据：`ui/src/state/store.ts:2863` 起，`items` 与 `sessionId` 在 `await ensureConnection()` / `truncateLastUser()` 之前捕获；随后无条件：
  ```ts
  set({ items: items.slice(0, lastUser + 1), status: "streaming", ... })
  ```
  没有 `get().currentId === sessionId` 校验，清理 `activeRunBySession` 也只在 `currentId` 命中时执行。
- 影响：用户点"重新生成"后立刻切到另一个会话，旧会话的历史会被塞进新会话视图并把全局状态置为 streaming；由于后续分支不再刷新，新会话会长期显示错误的 items。
- 修复：所有 await 之后先校验 `currentId`，不匹配则只更新该会话的后台状态；更彻底的做法是把 `items/status` 改为按 sessionId 分片存储。
- 验收：新增"regenerate 期间切换会话"的 store 测试，断言新会话 items 不变。

### P2-3 `drafts.json` 任一瞬时读失败都会清空全部草稿

- 证据：`drafts.rs:165-172` 对**除 NotFound 外**的读错误也返回 `DraftFile::default()`；`set()`（`drafts.rs:226` 起）在默认空表上插入单条后 `write_file`，原子覆盖文件。
- 影响：杀软/索引器/EDR 短暂占用文件导致 `PermissionDenied` 时，下一次自动保存会把所有会话草稿覆盖成仅当前一条。写可能同时失败，但并非必然。
- 修复：`load_file` 返回 `Result`，只有 `NotFound` 视为空；其它错误向调用方传播，`set/delete` 在读失败时拒绝写入。
- 验收：模拟读失败注入，断言文件内容不变。

### P2-4 `sessions.db` 的"损坏"判定过宽，会误隔离聊天历史

- 证据：`session_db.rs:248-251` 只用 `message.contains("malformed") || contains("database disk image")`；命中后 `session_db.rs:42-47` 调用 `quarantine`，而 `quarantine`（`session_db.rs:174-184`）删除 `.db/-wal/-shm`（先备份到 `backup-auto-*`）。
- 影响：`goose session list` 因**任何**其它原因输出包含 "malformed"（例如扩展/YAML 配置报错）都会触发隔离；用户看到的是"会话全没了"。备份可恢复，但恢复需要人工。
- 修复：只匹配 SQLite 的确定签名（`database disk image is malformed`、`file is not a database`、`SQLITE_CORRUPT`），并要求头部校验/`verify` 的具体失败阶段作为前置条件；隔离改为重命名而非删除。
- 验收：补充"非 SQLite 的 malformed 文本不隔离"的测试。

### P2-5 压缩归档写入未脱敏的完整转录

- 证据：`ui/src/state/store.ts:1241` 在 compaction 增加时调用 `writeTranscriptArchive(sessionId, transcriptArchiveContent(...))`；`ui/src/transcripts.ts:54-85` 的 `cleanValue` 只截断、置空 `dataUrl`，不调用 `ui/src/redaction.ts`；`transcript_archive.rs:53-70` 原样 `atomic_write`。
- 影响：工具输出、命令回显中的密钥/token 会以明文多写一份到 `transcripts/`（每会话最多 20 份、每份 16 MB）。这与"密钥不落盘"的硬约束相冲突，也扩大了泄露面。
- 修复：归档前对字符串统一跑 `redactText`；或在 Rust 侧写入前做同等脱敏；加脱敏后的归档测试（与 `check-redaction-parity.ps1` 对齐）。
- 验收：构造含假 token 的 items，断言归档文件中不出现原值。

### P2-6 技能集合下载仍有 DNS 重绑定 SSRF，且 IP 黑名单不完整

- 证据：`skill_collection.rs:61-88` 先 `ensure_public_host` 解析并校验 IP，`skill_collection.rs:106` 再由 reqwest **重新解析**建连，存在 TOCTOU；`is_blocked_ip`（`skill_collection.rs:36-57`）未覆盖 `0.0.0.0/8`（仅精确 `0.0.0.0`）、`224.0.0.0/4`、`198.18.0.0/15`、NAT64 段等。
- 影响：攻击者用 TTL=0 的域名先返回公网地址、建连时返回 `127.0.0.1`，可让主进程访问本机/内网服务；虽然响应要按集合 JSON 解析，仍可用于探测与部分数据回显。
- 修复：用已校验的 IP 直连（URL 主机替换为 IP，保留 `Host` 头），或注入自定义 resolver 固定解析结果；补齐 IPv4/IPv6 特殊段。
- 验收：单测覆盖"解析后 IP 与连接 IP 不一致"的路径。

### P2-7 技能探测限额检查与插入之间存在竞态

- 证据：`skill_probe.rs:193-198` 在锁内检查 `map.len() >= MAX_PROBES` 后释放锁；`skill_probe.rs:272-283` 才在另一次加锁中 `insert`，中间已启动 sidecar。
- 影响：两个以上并发调用都能通过检查，各自拉起一套 goose sidecar（就绪等待可达 `SIDECAR_READY_TIMEOUT`），`MAX_PROBES = 2` 形同虚设，最坏可同时运行 N 个后端进程。
- 修复：先插入占位项（或持有 permit）再启动进程；插入时二次判长，超限立即 kill 当前 child 并清理。
- 验收：并发调用单测断言同时存活的 probe 不超过 2。

### P2-8 `open_path` / `reveal_path` 不校验工作区归属，且两者语义相同

- 证据：`workspace.rs:2049-2062` 与 `workspace.rs:2069-2082` 只判断 `target.exists()`，随后 `explorer <path>`；`reveal_path` 没有 `/select,`。
- 影响：命令边界接受任意路径（包括 UNC `\\attacker\share\x`），一旦渲染进程被诱导调用，Windows 会在 `exists()` 或打开时发起 SMB 认证，存在 NTLM 哈希外泄与 `.lnk/.url` 执行风险；此外"在文件夹中显示"实际是"打开"，属功能缺陷。当前 UI 调用方都来自工作区派生路径，利用前提较高，但边界应自守。
- 修复：命令显式接收工作区根并走 `resolve_within`；拒绝 UNC/设备路径；`reveal_path` 改用 `explorer /select,<file>`；加路径越界单测。

---

## 6. P3（质量、性能、防御纵深）

| # | 问题 | 证据 | 建议 |
|---|---|---|---|
| 1 | 终端读取线程借用 `Terminal` 拥有的进程句柄，`Drop` 先杀作业再关句柄，读取线程可能对已关闭/复用的句柄 `WaitForSingleObject` | `terminal.rs:139-152`、`404`、`456-470` | 读取线程内 `DuplicateHandle` 自持句柄，Drop 时先停读线程再关句柄 |
| 2 | `async fn restart_backend` 内部使用 `thread::sleep`、`child.wait()`、侧车就绪等待，最长阻塞 runtime worker 数十秒 | `bootstrap.rs:50`、`99`、`124` | 用 `spawn_blocking` 包裹阻塞段，或改为异步进程等待 |
| 3 | 日志按天追加无单文件上限；日志查看器 `fs::read` 整文件入内存再取尾部 | `logging.rs:133-140`、`log_viewer.rs:41` | 写入侧按大小轮转；读取侧 `Seek` 到尾部 |
| 4 | 多处非原子写：提示词、符号索引缓存、审查包、保存对话框 | `engine_settings.rs:250`、`symbol_index.rs:453`、`review_package.rs:215`、`save_dialog.rs:70` | 统一改用 `fsutil::atomic_write` |
| 5 | 技能探测把未转义的 `name/description/content` 拼进 SKILL.md frontmatter | `skill_probe.rs:61` | 对 frontmatter 值加引号并拒绝换行 |
| 6 | `index_workspace` 是同步命令，最多 5000 文件 tree-sitter 解析会阻塞 UI 线程 | `symbol_index.rs:480-488` | 改为 `async` + `spawn_blocking`，加取消令牌 |
| 7 | OAuth 授权链接接受任意 `http://` 主机；UI 只展示/复制不自动打开，风险被人工确认削弱 | `sidecar_events.rs:6-25`、`App.tsx:2551-2585` | 仅允许 `https://`，并对非常见 provider 域提示风险 |
| 8 | i18n 存在结构性漏检：`MODE_LABELS` 的 `"完全权限"` 未入字典；测试只扫描字面量 `t("…")` | `App.tsx:162-166`、`1951-1962`、`i18n.test.ts` | 补齐英文；测试增加对动态 key 常量表的检查 |
| 9 | ACP 客户端版本硬编码 `0.1.1`（当前包版本 0.2.0）；`openSocket` 等待 open 时无 close/超时，握手挂起会永久等待 | `acp/connection.ts:351`、`245-281` | 从构建注入版本；增加握手超时与 close 拒绝 |
| 10 | 转录 `appendText` 每块 `items.slice()`，流式输出下为 O(n²)；技能用量在每次 items 变化时读写 localStorage | `acp/transcript.ts:259-275`、`store.ts:3284-3287`、`skillUsageStore.ts:36` | 批量合并更新；用量统计节流/防抖 |
| 11 | `cancel()` 不清空 `pendingElicitations`，取消后弹窗仍在，回答会落到已取消的 turn | `store.ts:2920-2944`、`413`、`855-866` | 取消时统一 resolve 为 cancelled 并关闭弹窗 |
| 12 | 预览 iframe 与 PDF iframe 未加 sandbox（前者来自本地代理、跨源；后者是工作区文件） | `RightDock.tsx:366-372`、`FilePreview.tsx:621-625` | 至少加 `sandbox="allow-scripts allow-forms allow-modals"`；PDF 用专用 viewer |
| 13 | 权限/工具调用的 `formatDetails` 直接 `JSON.stringify(rawInput)`，不走脱敏 | `store.ts:293-301` | 展示前跑 `redactText`，避免截图/录屏泄露 |
| 14 | ADR 索引只列 0001–0004；0006 状态写"已接受"（规范词为"已采纳"）；0005 链接到被 gitignore 的 `参考/` 报告 | `docs/adr/README.md:16-29`、`0006:3`、`0005:5`、`.gitignore:4` | 补索引、改状态词、移除不可达链接 |
| 15 | 旧审计文档仍写 `"csp": null`，与当前配置不符；70 处 `unsafe` 无一条 `SAFETY` 注释 | `docs/audit-src-tauri-rust-audit.md:19`；`grep unsafe` 70 / `SAFETY` 0 | 标注过期结论；对 `unsafe` 逐处补安全前提 |

---

## 7. 供应链与发布专项（O）

| # | 问题 | 证据 | 影响 | 建议 |
|---|---|---|---|---|
| O-1 | 上游 goose 只锁 tag `v1.62.0`，未校验 commit SHA；`git fetch` 后 `reset --hard <tag>` | `scripts/build-goose.ps1:15`、`58-64` | tag 可被上游重写，构建不可复现/可被替换 | 固定完整 SHA，校验 `git rev-parse` 结果与预期一致 |
| O-2 | Release 把签名密钥放在 **job 级 env**，所有 step（含第三方 action）可见；`build-installer.ps1` 在密钥为空时静默跳过签名 | `release.yml:33-37`；`build-installer.ps1` | 第三方 action 被投毒即可窃取签名密钥；stable 可能发布未签名包 | 密钥只注入需要它的 step；stable 强制要求签名并在发布前断言 `.sig` 存在 |
| O-3 | 所有 Actions 用 `@v4`/`@stable`/`@v2` 等 tag，未锁 SHA | `ci.yml`、`release.yml` | 上游 tag 被移动即代码执行 | 全部锁定 commit SHA，配 Dependabot 更新 |
| O-4 | `ui/package-lock.json` 中 266/266 个 `resolved` 指向 `registry.npmmirror.com` | `ui/package-lock.json` | 非镜像环境不可复现；镜像可用性/可信度成为单点 | 改回官方 registry 生成 lockfile，或 CI 使用官方源并校验 |
| O-5 | 模型可见面门禁在 CI 中是空转：`changedPaths` 用 `git status --porcelain`，CI 干净检出恒为空；且 presubmit 不带 `--strict` | `scripts/check-model-surface.mjs:60-96`、`scripts/presubmit.ps1:43` | "改了模型可见面必须补 eval"实际上拦不住 | CI 改为与 base ref diff（`git diff base...HEAD`），并加 `--strict` |
| O-6 | Release 工作流不跑 presubmit/测试，直接构建发布；`overwrite_files: true` | `release.yml:126-133` | 可能发布未验证提交；同名资产被静默覆盖 | 发布前调用 presubmit 或至少复用 CI 工件；禁止覆盖已有资产 |
| O-7 | 无 `cargo-audit`/`cargo-deny`、无覆盖率门禁、无 SBOM；CI 的 presubmit 跳过 patch 兼容（另有每日任务） | 仓库无相关配置；`ci.yml:51` | Rust 依赖漏洞、许可证与补丁漂移只能靠人肉 | 加 `cargo-deny`（advisories/bans/licenses）、`cargo-llvm-cov` 阈值、发布附 SBOM |

> 公平说明：`presubmit.ps1` 本身设计得相当完整（版本一致性、脱敏对齐、引擎设置、规格、Rust fmt/clippy/test、UI build/test、E2E、补丁兼容），问题主要在 **CI 与 release 没有等价地使用它**。

---

## 8. 已核实为安全的控制（避免重复修）

- **CSP**：`tauri.conf.json` 非 `null`，`connect-src` 仅放行 `127.0.0.1` 与 GitHub API，`frame-src` 限制本地预览源。
- **ACP 票据**：桌面端走 `Sec-WebSocket-Protocol: zoder-ticket.<ticket>`，常量时间比较；代理再以 sidecar secret 转发；空闲 30 分钟断开。
- **配对**：Origin 必须精确匹配、token 常量时间、64 连接上限、失败退避、限制头/体大小。
- **local_control**：仅 `127.0.0.1`、仅 `POST /rpc`、拒绝任何带 `Origin` 的请求、Bearer 常量时间、只读模式 + 能力分组双门控、16 KB 头 / 1 MB 体 / 16 连接、事件日志脱敏并限 4 KB。
- **secret_broker**：仅回环、仅 GET、按白名单 env 名服务、16 连接上限。
- **工作区写入链**：`open_dir_guard` 不共享 DELETE + 重解析点检查 + `GetFinalPathNameByHandleW` 复核；重命名/删除走句柄相对 NT API，junction 不会被下钻（本轮用 Rust 1.100.1 实测：junction 的 `FileType::is_symlink()` 为 `true`，walkdir 不会跟随）。
- **终端**：启动前检查 8 个上限、输入 64 KB 上限、输出环形缓冲、作业对象 kill-on-close、环境变量剔除 `ZODER_*` 与 `GOOSE_SERVER__SECRET_KEY`。
- **预览/HTML**：一次性 ticket、拒绝转发到代理/sidecar/local-control 端口、拒绝 `Transfer-Encoding`、按响应加 CSP、私钥类扩展名拦截。
- **更新器**：固定 GitHub endpoint + minisign 公钥；debug 构建拒绝更新。
- **无 ZIP 解包代码**：ZIP-slip 类问题不适用。

## 9. 架构与可维护性

量级：

| 指标 | 数值 |
|---|---:|
| UI TS/TSX | 70,512 行 |
| Rust | 23,417 行（48 文件） |
| `ui/src/state/store.ts` | 3,287 行，约 120 个状态成员 |
| `ui/src/App.tsx` | 2,589 行，44 个 `useEffect` |
| 组件（非测试） | 45 个，最大 `RecipeSettings.tsx` 1,996 行 |
| Tauri 命令 | 124 个，分布在 32 个文件 |
| goose 补丁 | 73 个，23,672 行 diff |
| `unsafe` / `SAFETY` 注释 | 70 / 0 |

判断：

1. **store 已成为并发缺陷的温床**：`items/status` 全局单份，跨会话操作靠零散 `currentId` 检查兜底，P2-2 就是典型。建议按 `sessionId` 分片存 `items/status/usage`，命令只改自己的分片。
2. **124 个命令没有逐命令 ACL**：`capabilities/default.json` 只给 core 默认权限。当前靠"只有主窗口能调 + CSP + 无 XSS"防守；一旦渲染层出现注入，所有命令（含 `open_path`、终端、文件写）都可达。建议至少对高风险命令做 capability 分组。
3. **补丁面过大**：73 个补丁 / 2.37 万行，长期看是最大的升级成本。建议统计每季度上游合并情况，把稳定补丁推回上游，保留一个"必须私有"的最小集合。
4. **测试结构良好但存在盲区**：`main.rs`/`bootstrap.rs` 无测试；E2E 用 fake agent，不覆盖 sidecar 协议与补丁行为；无覆盖率。建议补 bootstrap 的启动/重启状态机测试，并把关键补丁行为纳入 E2E 或契约测试。

## 10. 性能与资源

- 流式转录 `appendText` 每块复制整个数组（`transcript.ts:259-275`），长会话 + 高频 chunk 下 CPU 与 GC 压力明显；改为可变缓冲 + 批量 flush。
- 归档在 compaction 时同步 `JSON.stringify` 最多 400 万字符并写 16 MB 文件（`transcripts.ts:54-85`），会卡主线程；应移到 worker 或分块。
- 技能用量订阅在**每次 items 引用变化**时读取 localStorage 并可能写回（`store.ts:3284-3287`），流式期间等于每 chunk 一次；改为节流 1–2 秒。
- 符号索引同步命令阻塞 UI（`symbol_index.rs:480`）。
- 日志查看器整文件读入（`log_viewer.rs:41`），2 GB 日志会直接打爆内存。
- 配对网关两处内存放大已在 P1-1 列出。

## 11. 改进路线图

**第一批（下个补丁版本前，1–2 天）**

1. P1-1 两处配对内存上限。
2. P2-1 设置值换行/控制字符校验。
3. P2-2 regenerate 的 `currentId` 守卫（或按会话分片）。
4. P2-3 drafts 读失败不再覆盖。
5. P2-4 sessions.db 只按 SQLite 确定签名隔离（并改为重命名）。

**第二批（1–2 周）**

6. P2-5 归档脱敏（UI + Rust 双侧测试）。
7. P2-6 DNS 解析结果固定。
8. P2-7 probe 占位/二次校验。
9. P2-8 `open_path/reveal_path` 工作区约束与 `/select`。
10. P3 中的 i18n 漏译、取消 elicitation、iframe sandbox、`formatDetails` 脱敏。

**第三批（发布工程，2–4 周）**

11. O-1 上游固定 SHA；O-2 密钥按 step 注入 + stable 强制签名；O-3 Actions 锁 SHA。
12. O-5 模型面门禁改 base diff + `--strict`；O-6 release 前跑 presubmit。
13. O-4 lockfile 回官方源；O-7 引入 `cargo-deny`、覆盖率阈值、SBOM。

**持续**

14. 抽分 store（按会话分片）与 App 的 effect 分组；给高风险命令做 capability 分组。
15. 将 73 个补丁中的通用修复推回上游，压缩私有补丁集。
16. 补 bootstrap/main 状态机测试与 sidecar 契约测试；为核心 `unsafe` 补 `SAFETY` 注释。

## 12. 复测清单（修复后）

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
npm --prefix ui test -- --run
npm --prefix ui run build
npm run test:e2e
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1
```

新增针对性测试：

- 配对：未认证大 `Content-Length` 不分配；分片累积超限关闭。
- 设置：`\n`/`\r`/`#`/引号注入被拒绝。
- store：regenerate 期间切换会话、cancel 清理 elicitation。
- drafts：读失败不覆盖；sessions.db：非 SQLite 文本不隔离。
- 归档：含假 token 的转录落盘后不可检索到原值。
- 技能集合：解析 IP 与连接 IP 不一致时拒绝。
- probe：并发调用不超过上限。

## 13. 审计局限

- 未做真实签名/安装/升级链路验证；未在第二台机器验证 LAN 配对。
- `cargo audit` 不可用，Rust 依赖漏洞未做数据库比对；npm 仅对生产依赖做了官方源审计。
- 无覆盖率工具，测试充分性靠用例数量与抽样审查判断。
- UI 共 7 万行，采用"热点优先 + 全量检索 + 子代理复核"，未逐行通读每个组件；Rust 48 个模块已全量审查，关键结论均回到源码复核。
- 审计当时未复跑完整 `presubmit.ps1`（需关闭正在运行的 Zoder），测试数据来自分项执行；修订完成后已补跑全绿，见 §14。

## 14. 修订落实状态（2026-12-10）

本轮已按 P1 → P2 → P3 → O 顺序完成全部修订，逐项验证；未提交、未推送。

**已完成**

- P1：P1-1（配对未认证预分配 + 已认证分片上限）。
- P2：P2-1 设置值控制字符校验；P2-2 regenerate 跨会话守卫；P2-3 drafts 读失败不覆盖；P2-4 sessions.db 仅按 SQLite 签名隔离并改为重命名；P2-5 归档脱敏（UI + Rust 双侧测试）；P2-6 DNS 解析结果固定；P2-7 probe 占位/二次校验；P2-8 `open_path`/`reveal_path` 工作区约束与 `/select`。
- P3：P3-1 读取线程自持句柄；P3-2 `spawn_blocking`；P3-3 日志轮转与尾部读取；P3-4 原子写统一；P3-5 frontmatter 转义；P3-6 索引异步化；P3-7 仅允许 `https` OAuth 链接；P3-8 i18n 补漏并加动态 key 检查；P3-9 版本从构建注入（`__APP_VERSION__`）+ 握手超时；P3-11 取消清理 elicitation；P3-12 预览 iframe 加 sandbox；P3-13 `formatDetails` 脱敏；P3-14 ADR 索引/状态词；P3-15 70 处 `unsafe` 全部补 `SAFETY` 前提，并修正旧审计文档过期结论。
- O：O-1 上游 goose 固定完整 SHA 并在构建时校验；O-2 签名密钥按 step 注入 + 强制 `.sig` 断言；O-3 Actions 全量锁 SHA + Dependabot；O-4 lockfile 回官方 npm 源；O-5 模型面门禁按 base diff + `--strict`；O-6 release 前跑 presubmit + 禁止覆盖资产；O-7 `cargo-deny`、`cargo-llvm-cov` 70% 行覆盖门禁、发布附 CycloneDX SBOM。

**有意保留（评估后不改）**

- P3-10 的 `appendText` 逐块 `items.slice()`：改为微任务/定时批量会改变“收到 update 后同步可见”的时序契约，`store.test.ts` 与回放断言都依赖该同步性；同条目的技能用量写盘已改为 500ms 合并（`createSkillUsageTracker`）。收益（O(n²) 拷贝）集中在超长会话高频 chunk，留待按会话分片存储一并解决。
- P3-12 的 PDF iframe sandbox：HTML 预览（RightDock 与 FilePreview）已加 sandbox；PDF 若加 sandbox，Chrome 内置 PDF 查看器不渲染，换 pdf.js 属新增依赖，收益不抵成本。PDF 源为本地预览代理且已 `no-referrer`。

**复测结果**

- `cargo test` 362 passed / 4 ignored；`cargo clippy --all-targets -D warnings` 通过；`cargo deny check` 通过。
- UI 单测 1259 passed（174 文件）；`npm run build` 通过；E2E 29 passed。
- 覆盖率 `cargo llvm-cov` 行覆盖 73.43%，阈值定 70%。
- `scripts/presubmit.ps1` 全绿（含规格、版本、脱敏对齐、模型面 `--strict`、引擎设置等门禁）。

**未纳入本轮（原报告"持续"建议）**

- store/App 拆分与按会话分片、124 个命令的 capability 分组、补丁回推上游、`main.rs`/`bootstrap.rs` 状态机测试与 sidecar 契约 E2E。均属结构性改造，需单独立项。
