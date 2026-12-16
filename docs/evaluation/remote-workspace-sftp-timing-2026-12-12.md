# 远程工作区 SFTP 耗时基线（2026-12-12）

- 日期：2026-12-12（测量时刻 21:26 起，n=60 一轮 + 三轮复现）
- 对应条款：`docs/specs/remote-workspace/PRODUCT.md` NFR-008 / AC-015
- 影响面：阶段 B 远程目录列取与文件读取的成本判断、`SftpState` 通道复用的量化理由
- 原始记录：`.superpowers/sdd/remote-workspace/live-host-sftp-evidence.md`（git-ignored）
- 本文**不**宣布 NFR-008 或 AC-015 达标，理由见「测量条件与不覆盖项」

## 结论摘要

1. **协议与服务端成本远低于阈值**：复用通道下一次 600 条目目录列取 p95 = **15.62 ms**
   （NFR-008 的 2 s 分句，约 128× 余量）；冷路径「建通道 + 认证 + 一次完整列取」p95 =
   **260.54 ms**（对应 10 s 分句，约 38× 余量）。**这两个余量都是协议 + 服务端成本**——
   非局域网、不含 Zoder 自己的 framing/timeout 层、也不含产品路径每次列取的 REALPATH 往返，
   因此不能当作端到端产品余量引用（见「测量条件与不覆盖项」）。
2. **冷路径有约 200 ms 的固定底座，与数据量无关**。600 条目与 5 MiB `cat` 的差值只有十几毫秒，
   说明底座是 `ssh.exe` 进程启动 + 认证。这就是 `SftpState::with_channel` 通道复用存在的量化理由：
   若每次调用都重开子进程，单次列取要吃满 ~200 ms × 目录层级数。
3. **两份 `ssh.exe` 在暖列取 med 上差约 13×（152.71 / 11.54），不是噪声**；同一轮冷路径两行只差
   1.6×（418.24 / 260.54），暖路径 p95 差 10.0×、max 差 7.3×，所以「13×」只描述暖列取中位数。
   产品默认命中**快的那份**（System32），见「哪份 ssh.exe 是产品默认」。
4. **Zoder 实际不会测到 602 条**：命令层 `MAX_LIST_ENTRIES = 500` 会中途停止并置 `truncated`，
   因此上表是该目录的**成本上界**，不是 Zoder 的实测值。

## 测量方法与数据

Harness：`.build/sftp-cold-timing.js`（冷：spawn→kex→pubkey auth→`sftp` 子系统→INIT→OPENDIR→
READDIR\*→CLOSE→kill，每次重开子进程）与 `.build/sftp-timing.js`（暖：一条持久 `ssh -s sftp`
通道，INIT 一次，重复 OPENDIR→READDIR\*→CLOSE）。目标目录 `/home/zuoyunlai/zoder-remote-ws/sub`
（600 个文件）。两份二进制通过 `ZODER_TEST_SSH` 切换，其余参数逐字节相同。**同一次跑内做 A/B
才有意义**，因此每种二进制各跑一整轮 n=60。

| 场景 | 二进制 | min | med | p95 | max | n |
| --- | --- | --- | --- | --- | --- | --- |
| 冷路径（连接+认证+完整列取） | System32 `OpenSSH\ssh.exe` | 201.8 | 228.55 | **260.54** | 834.15 | 60 |
| 冷路径 | Git `usr\bin\ssh.exe` | 364.45 | 384.03 | **418.24** | 447.2 | 60 |
| 暖列取（复用通道） | System32 | 9.64 | 11.54 | **15.62** | 21.52 | 60 |
| 暖列取 | Git | 109.63 | 152.71 | **156.41** | 157.45 | 60 |

原始日志：`.build/t18-cold-sys32.txt`、`.build/t18-cold-git.txt`、`.build/t18-warm-sys32.txt`、
`.build/t18-warm-git.txt`（`.build/` 是 git-ignored，仓库内读者无法直接复现，只能按上面的
harness 描述重建）。

### 暖列取 13× 差距的复现证据

第一反应是「System32 好得可疑」，所以做了独立三轮：

| 二进制 | 第 1 轮 med | 第 2 轮 med | 第 3 轮 med |
| --- | --- | --- | --- |
| System32 暖列取 | 11.12 | 18.61 | 15.57 |
| Git 暖列取 | 153.49 | 172.36 | 151.84 |

差距稳定复现、量级不变，才接受结论。

## NFR-008 口径映射（三个分句别混用）

`PRODUCT.md` 的 NFR-008 有三个独立阈值，逐句对照：

| 分句 | 阈值 | 本记录是否覆盖 | 实测 |
| --- | --- | --- | --- |
| 局域网内**连接建立** p95 | ≤ 10 s | 部分（非局域网 + 仅协议层） | 冷路径 System32 p95 **260.54 ms** → 约 38× 余量 |
| **远程终端首个输出** | ≤ 2 s | **未覆盖** | 本轮没测终端，属 T020 手工用例 |
| 阶段 B **500 条目列取** p95 | ≤ 2 s | 部分（非局域网 + 仅协议层） | 暖列取 System32 p95 **15.62 ms** → 约 128× 余量 |

**记账纪律**：冷路径那一行衡量的是「建通道 + 认证 + 一次完整列取」，只能对 **10 s** 那个分句，
不能按 2 s 分句记账——那会同时低估连接余量并误用条款。**每行都还有第二个缺口**：这些数字只是
协议 + 服务端成本，不含 Zoder 自己的 framing/timeout 层，也不含产品路径每次列取的 REALPATH 往返
（产品路径 `read_dir` 先做一次 `resolve_via_server` 往返才发 OPENDIR——按符号定位，
见 `remote_fs.rs` 里 `read_dir` 上方的 AC-007 注释），
所以「余量」是成本上界的余量，不是端到端产品 p95 的余量。

## 测量条件与不覆盖项（为什么这不等于达标）

- **不是局域网**。测试主机是本机 WSL2，22 端口只在 NAT 内部可达（`172.27.253.236` 是本机虚拟
  网卡地址）。因此这些数字是「本机回环 + WSL 调度」下的耗时，**不含真实 LAN RTT**。它们能界定
  协议与服务端成本，**不能**据此宣布 NFR-008 或 AC-015 达标。AC-015 要求的「局域网测试主机 20 次
  连接与断开 + 远程终端首字节时间」仍未完成，排在 T020。
- **只是协议 + 服务端成本**。除上一条之外，harness 也不含 Zoder 自己的 framing/timeout 层，
  且产品路径每次列取多一次 `read_dir` → `resolve_via_server` 的 REALPATH 往返。
- **不是产品调用路径**。harness 直接起 `ssh.exe`，带完整进程环境（两份脚本都 `spawn` 时不传
  `env`，已核对）。产品的 `apply_env_whitelist` 做 `env_clear()` 后只回灌白名单成员——
  **写本文时那套成员是 `PATH`/`HOME`/`USERPROFILE`/`TERM` 四个，System32 `ssh.exe` 在这套环境下
  `exit 255` 且 stderr 零字节**，即本文描述的是**可达时的成本**，不是**当时的可达性**。
  **2026-12-13 逐变量复现已完成并修好（A8 闭合于 `995062d`）**，两条当时的说法在此更正：
  1. 「Rust 侧同四变量探针给出非空 stderr `ssh: Could not resolve hostname …`」**是误归属**——
     那句 stderr 属于加了 `PROGRAMDATA` 之后那一行；四变量集实测**零字节 stderr**。
     本文与收敛台账不再保留两级症状之分，只有一级：**静默 255**。
  2. 缺的是**两个**变量，且要求不同：`PROGRAMDATA` 只要**名字存在**（空值/假值也过），
     `SystemRoot` 必须带**真值**（空值/错值会走到 `Could not resolve hostname`）。
     `windir` 两者都替代不了。白名单现为六个成员。
  真实机制不是 DNS：`SystemRoot` 缺失时 ssh 子进程报的是 **Winsock provider 初始化失败**
  （GBK 文案「无法加载或初始化请求的服务提供程序。」，等价 `net helpmsg 10106`），
  且它以**八进制转义的 ASCII** 形式出现在 stderr 里，任何 `contains()` 分类器都匹配不到**这段中文机制描述**；
  但 ssh 同时吐出的 ASCII 前缀 `Could not resolve hostname` 会命中 `remote_ssh.rs` 的分类器，
  所以标签仍是 `unreachable`（见 `docs/runbook.md` §8 对应行），这正是它伪装成网络故障的机制。
  逐变量二分表与红/绿日志见收敛台账 A8 与 `.build/t020a-*.log`。
- **一条已作废的数字**：早期 `ssh-timing.js` 里「sftp subsystem spawn+INIT」测得 `len 0`
  （服务端未回 VERSION 包）——因为该 harness 写完 INIT 立刻 `stdin.end()`，服务器在回包前就遇 EOF
  退出。**那不是 SFTP 握手耗时**，不得作为基线引用；测量笔记说要用保持 stdin 打开的
  `sftp-probe.js` 重测，而本文的暖路径数字来自持久通道的 `sftp-timing.js`。
- **限额语义的一个测量副产物**：`sftp-server` 会在首个 READDIR 页里带回 `.` 与 `..`，600 条目录
  报回 **602**。测量笔记只在第 4 份日志里明确记了这一点（60/60 次），本次复核四份原始日志的
  240 次迭代**每次都是 602**。因此计数必须在过滤之后做，否则 500 个名额被两个伪条目
  占掉、`truncated` 也会误报。代码已按此实现，见 `remote_fs.rs` 的 `is_dot` 与 `collect_dir`
  （按符号定位，行号会漂）。

## 哪份 ssh.exe 是产品默认（此前记录纠正过一次）

测量笔记与三份任务 brief 曾断言「Git 的 `usr\bin` 在 PATH 里排在 System32 之前，所以 Zoder 命中 Git 那份」
（错误前提的波及面见收敛台账 C11：`task-18-brief.md`、`task-20-brief.md`、`task-21-brief.md`）。
**那句是错的**，因为证据取自 Git Bash 会话的 `process.env.PATH`，而 Zoder 是 GUI 进程、读的是
**注册表 PATH**。改读注册表后（`.build/pathtable.txt` = Machine + User 原样转写，合并 67 个分量）：

1. `Git\usr\bin` **不在 Windows PATH 中**；PATH 里两个 Git 分量是 `d:\Program Files\Git\cmd`
   与 `C:\Program Files\Git\cmd`，而 `Git\cmd` 目录内没有 `ssh.exe`。
2. 合并 PATH 中所有 `ssh.exe` 命中都是同一份 `C:\WINDOWS\System32\OpenSSH\ssh.exe`
   （另有重复写法），**无非 System32 候选 → 排序无关**。
3. `find_ssh_executable` 是纯 PATH 首个命中、无硬编码兜底 → 预检得 System32。
4. ~~真正决定执行哪份的是 `CreateProcess` 搜索顺序（`argv[0]` 保持裸 `"ssh"`）：应用目录 → 当前
   目录 → **System32** → Windows 目录 → PATH。System32 在 PATH 扫描之前。~~
   **这句机制是错的（2026-12-13 由 T020b 的 OS 侧观测推翻，结论不变）**。Rust std 1.100.1 的
   `Command` 文档明写 Windows 上「resolves the executable path before spawning, rather than
   passing the name to `CreateProcessW`」，顺序是**孩子进程显式设的 `PATH` → 当前 exe 目录 →
   system 目录 → windows 目录 → 父进程 `PATH`**。`apply_env_whitelist` 在 `env_clear()` 后必定
   显式 `.env("PATH", …)` ⇒ 第 1 步就定胜负。另有一条独立佐证：`C:\WINDOWS\System32\OpenSSH`
   是 system 目录的**子目录**，第 3 步（`GetSystemDirectoryW` = `C:\WINDOWS\System32`）本身找不到
   `ssh.exe`，所以命中 System32 那份**只能**来自 PATH 分量。
   实测（同一 Rust 代码路径，只换父 PATH，`Get-CimInstance Win32_Process` 采样）：PATH 含
   `D:\Program Files\Git\usr\bin` → 起来的是 Git 那份；PATH 钉成注册表 PATH → 起来的是
   System32 那份；两次 argv 逐字节相同。

**修正结论：产品默认走 System32 `ssh.exe`，也就是上表里较快那份。** 连带两点：

- 好消息：NFR-008 的余量比按 Git 那份估的更大。
- 坏消息（更重要）：私钥 ACL 过宽导致的 `Bad permissions … UNPROTECTED PRIVATE KEY FILE`
  （`exit 255`、零协议字节）发生在**产品默认路径**上，不是边缘环境；第一次连接就会撞上，且失败早于
  认证。这把「补一类 `key_permissions` 分类 + 可执行文案」从顺带优化提升为 FR-008 的实际门槛。

**残余不确定性（随第 4 点更正而变向）**：原先担心「应用目录/CWD 里存在 `ssh.exe` 会优先于
System32」——按更正后的顺序，孩子进程显式设的 PATH 排在 exe 目录**之前**，而产品一定显式设 PATH，
所以那条抢占在实践里走不到。活着的风险换成另一条：**任何把 `Git\usr\bin` 之类排在 PATH 前面的
环境**（包含直接从开发 shell 启动 Zoder，不只是手工改 PATH 的用户）都会让产品命中非 System32
那份，即上表里慢 13× 的暖列取，且那份不做私钥 ACL 校验。因此**默认路径是环境相关的观测值**：
连接期间用 `Get-CimInstance Win32_Process -Filter "Name='ssh.exe'"` 读 `ExecutablePath`（比
`Get-Process ssh | Select -Expand Path` 还能同时拿到命令行），T020b 已按此实测。与 T019a 记录的
「相对 PATH 分量」保守策略同源，属同类残余，不改策略。

## 对后续工作的约束

- T020 必须补：真机局域网基线（或明确记录「无第二台主机，NFR-008 保持未验收」）、远程终端首字节
  时间。~~`ssh.exe` 实际路径的产品侧观测~~ 与 ~~A8 的逐变量复现~~ **均已完成**：前者见上面第 4 点
  的 `Get-CimInstance` 双采样，后者见 A8 闭合（`995062d`）；终端首字节在 GUI 不可达下只拿到
  传输层下界，见 `remote-workspace-manual-verification-2026-12-13.md`。
- 任何人引用本文宣布性能达标前，先读「测量条件与不覆盖项」。**回环不是局域网，环境白名单当前
  还会让默认路径静默失败。**
