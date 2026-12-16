# SSH 远程工作区 —— 真机手工验证与「已验证/未验证」标注

- 规格：`docs/specs/remote-workspace/`（`remote-workspace`）
- 对应任务：TASKS.md T020「用真实 Linux 主机 + `goose acp` 手工验证密钥认证、未知主机密钥、
  认证失败、远端命令缺失、取消与断开，并在交付说明标注『已验证/未验证』」
- 实测日期：2026-12-13
- 被测版本：分支 `feat/external-backend`，tip `995062d`
- 本文性质：**诚实标注**，不是达标声明。凡本片没有真机证据的行都写 `未验证` 并给原因。

## 一、两条口径声明（先读这一段）

1. **主机类型：WSL2 本机 NAT 回环，不是物理局域网主机。**
   远端 = WSL2 Ubuntu（`zuoyunlai@172.27.253.236`，端口 22，由 WSL 内 `/usr/sbin/sshd` 提供；
   `127.0.0.1:22` 由 `wslrelay.exe` 转发）。Windows 侧 OpenSSH 的 `sshd` 服务保持 `Stopped`
   （设计如此，本片未启动）。
   ⇒ 因此**所有耗时数字都是「本机近似值」**，涉及 NFR-008 / AC-015 / SC-001 阈值的结论
   一律标注「未满足真机（局域网）口径」，**不得据此宣布达标**。
2. **实际生效的 `ssh.exe` 是观测得到的，不是推断的。**
   观测方式：`Get-CimInstance Win32_Process -Filter "Name='ssh.exe'"` 每 50 ms 采样真实进程的
   `ExecutablePath` 与 `CommandLine`，与 `Get-Process ssh | Select-Object Id,Path` 同性质。
   两次采样（同一产品拨号，差别只在发起进程的 PATH）：

   | 发起进程的 PATH | OS 侧看到的镜像路径 |
   | --- | --- |
   | 开发工具 shell 的 PATH（含 `D:\Program Files\Git\usr\bin`） | `D:\Program Files\Git\usr\bin\ssh.exe` |
   | 注册表 Machine+User PATH（GUI 进程的来源，不含 `Git\usr\bin`） | `C:\WINDOWS\System32\OpenSSH\ssh.exe` |

   ⇒ **产品默认那份 = `C:\Windows\System32\OpenSSH\ssh.exe`**（`OpenSSH_for_Windows_9.5p2,
   LibreSSL 3.8.2`）；理由是「GUI 进程的 PATH 里没有 Git 的 `usr\bin`」，
   **不是**「CreateProcess 搜索次序优先于 PATH」——后者在本机被这次观测**证否**：
   在 Git Bash PATH 下实际起来的就是 Git 那份。
   ⇒ 方法论后果：**任何从开发 shell 直接起的探针验的都不是默认路径**，
   本片所有 CLI 真机仪器因此按绝对路径钉住 System32 那份。这是本机快照，换机器需重新观测。

## 二、九场景验证表

| # | 场景 | 步骤 | 期望（引编号） | 实际观察（原文摘录） | 结论 |
| --- | --- | --- | --- | --- | --- |
| 1 | **密钥认证** | 用产品加固 argv 连 `zuoyunlai@172.27.253.236:22`，远端命令 `echo T020B_OK` | FR-001/FR-003、NFR-001：公钥认证成功，全程无密码交互 | `exit=0`，stdout=`T020B_OK\n`，stderr 为空；首轮 658 ms、暖轮 218.7 ms。**未出现任何密码/口令提示**（`BatchMode=yes` 在真实 argv 中被 OS 侧读到） | **已验证（传输层）**；界面「`connecting`→`connected`、横幅显示 profile」为 **未验证（需人工，附录 A.1）**——远端无 `goose`，app 到不了 `connected`（见 #8） |
| 2 | **未知主机密钥** | 把 `-o UserKnownHostsFile=` 指向 `.build/` 下一次性的空文件（**未删除** `%USERPROFILE%\.ssh\known_hosts` 任何条目、**未放宽**任何加固项），其余用产品 argv 连接 | **AC-008**：给出**独立**的「主机密钥未知/不匹配」提示；且**不自动写入** known_hosts | 真机原文：`No ED25519 host key is known for 172.27.253.236 and you have requested strict checking.` + `Host key verification failed.`，`exit=255`；`127.0.0.1` 同样本。分类落到 **`host_key_unknown`**（与 `auth_failed` 不同 tag）。一次性文件跑后仍 **0 字节、md5 = 空文件 md5、mtime 未变**；真实 known_hosts 跑前后均 3532 字节 / `2026-12-13 01:07` | **协议层已验证**（含 AC-008 第二半）。**界面提示是否独立** = **未验证（需人工，附录 A.2）**；形状证据：`ConnectionBanner.tsx` 对 `host_key_unknown` 使用专属文案，测试 `renders seven distinct messages for the seven SSH error tags` |
| 3 | **认证失败** | 同一加固 argv，用户名换成不存在的 `zoder-t020b-no-such-user` | FR-008/AC-008：认证失败独立提示；AC-012/NFR-005：错误摘要可复制且**不含密钥内容/token** | 真机原文：`zoder-t020b-no-such-user@172.27.253.236: Permission denied (publickey,password).`，`exit=255`，118 ms → 分类 `auth_failed`。**脱敏后为空串**（`sanitize_stderr` 丢弃含 `password` 的行，而这是唯一一行） | **协议层已验证**：类别正确、可复制文本中**确实不含密钥内容/路径/token**（NFR-005/AC-012 通过）。**但暴露一个体验缺陷**：`error_type=auth_failed` 而 `error_details` 为空。界面「复制按钮给出什么」 = **未验证（需人工，附录 A.2）** |
| 4 | **远端命令缺失** | 加固 argv 连上后执行不存在的二进制（`goose acp` 与 `no-such-binary-t020b`） | FR-008/AC-008：提示「远端命令不存在或退出」，**区别于认证失败** | `bash: 行 1: goose: 未找到命令`（`exit=127`）、`bash: 行 1: no-such-binary-t020b: 未找到命令`（`exit=127`）→ 分类 **`remote_command_missing`**，脱敏后原文完整保留 → 与 `auth_failed`、`host_key_unknown` 三个 tag **互不相同**（AC-008 的「分别显示不同提示」在数据层成立） | **已验证（传输层 + 分类层）**。**附带一条**：远端命令存在但**静默退出**（`false`，`exit=1`、stderr 为空）落到 `unknown` 且无 details——FR-008 写的是「不存在**或退出**」，「退出」这一半目前无独立可读信息 |
| 5 | **取消** | 连接过程中取消（补记 8 的四种时刻：仅探测中 / 仅建连中 / 两者同时在飞 / 连按两次），并枚举 `Get-Process ssh` | **AC-002**/FR-002/NFR-004：取消后回 `idle`、**本机不残留该 `ssh` 子进程**、取消后再连成功 | 重跑既有真机测试 `cancelling_a_live_dial_leaves_no_child_behind`（System32 那份，PATH 钉注册表值）全绿：`[1] cancelled probe returned Some("测试已取消") in 16.9µs` + 前后 `ssh.exe` 枚举均为空；**`[1b]` 不加取消的探针跑满 3.03 s 且 `reason=None` ⇒ 子进程 3 s 时仍在飞行（A8 修复后新出现）**；half 2 对一个 OS 侧可见的活子进程（pid 8632）执行 `backend_test_cancel()` + `drop(supervisor)` 后枚举为空 | **部分已验证（真机）**：取消措辞而非失败 ✓、生产拆除路径杀掉真实进程 ✓、无残留 ✓。**但 `[1]` 的取消发生在 spawn 之前（16.9 µs），所以「杀掉飞行中的 ssh.exe」这一半仍未被真机验到**（测试次序所致，非产品回归）。四种时刻的界面行为 = **未验证（需人工，附录 A.3）** |
| 6 | **断开** | 已连接后断开，用进程枚举而非只看 UI | AC-002/NFR-004：状态回 `idle`、`ssh` 子进程消失、SFTP 通道一并回收、不留孤儿 | app 层的「已连接」不可达（远端无 `goose`，见 #8），故无真机断开可跑。相邻真机证据两条：① 传输层 20 轮起停后 `Get-Process ssh` 为空；② half 2 走 `SshSupervisor::terminate`（kill + wait + `close_child_job`）后 OS 枚举为空 | **未验证（需人工，附录 A.1/A.5）**——原因：远端无引擎，`connected` 不可达；SFTP 通道回收的真机断言需要有活动连接的界面 |
| 7 | **只读浏览 / 路径越界** | 展开 `sub/`（600 条目）；打开 `hello.txt`、`blob.bin`；点 `escape-link`/`escape-passwd`/`escape-dir` | **AC-007**/FR-007/SC-003：只在远程根内成功；`../`、指向根外的符号链接、超限文件返回明确错误；写入接口不存在 | 重跑既有 SFTP 探针（原文见下）：`REALPATH escape-passwd -> /etc/passwd (inside root? false)`；`OPEN escape-passwd (no realpath) -> HANDLE, READ -> 2588 bytes / 45 records` —— **服务器跟着链接出去了，confinement 完全在客户端**；`OPEN escape-link -> 101 PERMISSION_DENIED`（**这是 Unix 权限，不是越界拦截**）；`OPEN /etc/shadow -> PERMISSION_DENIED`；`STAT sublink -> ATTRS (followed)` | **协议层事实已验证，且必须区分两件事**：判据只能是**可读目标** `escape-passwd` / `escape-dir`（拦得住才叫 confine）；`escape-link -> /etc/shadow` 测到的是 OS 权限，**不得**据此宣布 SC-003「拦截率 100%」。界面行为（截断提示、非 UTF-8 拒绝、越界错误文案）= **未验证（需人工，附录 A.6）**；形状证据：`remoteScope.test.ts`、`remote_fs` 的 realpath 前置用例 |
| 8 | **`goose acp` 远程会话** | 用默认远端命令连真机 | FR-004/AC-004：`initialize` 完成、会话 `cwd` = 远程工作目录、工具调用执行在远端 | 加固 argv 直连真机执行 `"goose acp"`：`exit=127`、`bash: 行 1: goose: 未找到命令`（码点证据 `884c`=「行」，UTF-8 完整存活）。WSL 内 `command -v goose` 为空 | **未验证 —— 远端没有 `goose`，ACP 层从未被触达。** 口径：**SSH/SFTP 传输层已验证，远程 ACP 会话端到端未验证**。未安装远端引擎、未造替身（补记 6 §3/§4） |
| 9 | **远程终端首字节** | 打开该 profile 的远程终端，执行 `echo ready`，测发起→首个输出，≥10 次记 min/med/p95 | **NFR-008 第二分句**（≤ 2 s）/AC-015/FR-006 | **GUI 侧零数据**（无界面、无 DevTools；且 `ui/src` 中**不存在**对 `terminal_start_ssh` 的调用，只有 `TerminalPanel.tsx` 的注释说它「在面板之外启动」）。**可测下界（传输层，n=12）**：`spawn → stdout 首字节 = min 192.29 / med 203.49 / p95 234.28 ms` | **未验证（需人工，附录 A.7）**。下界只是「拨号+认证+远端 echo」的耗时，**不含** `terminal://output` → webview 这一段，也**不含** Zoder 自身的 <30 ms 读取开销；**本片未估算缺失的那一段，未据此宣布任何阈值达标** |

## 三、量化结果（本片实测，均为「本机近似值」）

### 3.1 AC-015 形状的二十轮（传输层，非 app 层）

产品加固 argv 起 `echo up; sleep 30`，等首个远端字节后由 harness 终止，每轮结束枚举进程：

```
ssh.exe baseline: []
dial -> first remote byte: n=20 min=189.59 med=213.21 p95=221.13 max=225.29 ms
kill -> child reaped:      n=20 min=4.17  med=4.56  p95=5.2   max=5.61 ms
ssh.exe after 20 rounds: []      （二十轮无一轮出现残留枚举）
```

**这条测的是**：ssh.exe 拨号 + 认证 + 一条远端命令的回程耗时，以及本机不积累孤儿 ssh.exe。
**这条没有测**：`remote_connect` 的 ACP `initialize`、`SshSupervisor` 的 Job Object 回收、
WebView 状态机。**不能替代 AC-015 / SC-001 的「20 次连接与断开」。**

### 3.2 终端首字节

| 项 | 值 | 性质 |
| --- | --- | --- |
| 传输层下界（spawn → 首个 stdout 字节） | n=12，min 192.29 / med 203.49 / p95(=max) 234.28 ms（n=12 时按本文 p95 口径 `ceil(0.95n)` 即最大值，原始记录 `max=234.28 ms`，本行只作下界参考） | **实测** |
| Zoder 读取侧固定开销（10 ms 轮询 + 16 ms 批量） | < 30 ms | 代码声明值，非本片实测 |
| `terminal://output` → webview 首帧 | **零数据** | 无 GUI，**未估算** |

### 3.3 二十轮与首字节共同的口径限制

WSL2 NAT 回环 ⇒ 网络 RTT 接近 0；阈值的主要风险（真实局域网 RTT、远端 shell 启动脚本、
DNS/认证往返）在本机**测不到**。这三段数字**不得**用于宣布 NFR-008 或 AC-015 达标。

## 四、本片顺带证实/更正的既有结论

| 项 | 状态 |
| --- | --- |
| A8（SSH 子进程环境白名单缺 `PROGRAMDATA`/`SystemRoot`） | **T020a 已闭合**（`995062d`）。本片按既有事实引用，未重做 |
| 「四变量环境下 ssh.exe 静默 255、零 stderr」 | T020a 已确认；本片重跑 `#[ignore]` live 测试从**另一侧**印证：补齐后未取消的拨号能活过 3 s 轮询预算 |
| 「`escape-link` 的拒绝是 OS 权限而非 confine」 | **本片重跑探针逐字复现**（§二 第 7 行），裁定不变 |
| 产品会话 argv 不含 `-T` | **新观测**：`-T` 只在 SFTP 通道（`build_sftp_argv`）。父 brief 那张 CLI 表把 `-T` 记成通用加固项，对会话/终端不成立 |
| 「默认 ssh.exe 的理由是 CreateProcess 搜索次序」 | **被本片观测证否**，见 §一 第 2 条：结论（System32）不变，**理由要换** |
| `terminal.rs::terminal_start_ssh` 传字面量 `3` 而非 `backend::SPAWN_ATTEMPTS` | 新观测（代码事实）。常量若变，终端路径的尝试次数会静默脱钩 |
| SSH 终端的 stdin 为 `Stdio::null()`、`terminal_input` 对非 Local 后端返回「SSH 终端不支持直接输入」、`terminal_restart` 返回「SSH 终端不支持重启」、远端命令取 profile 的启动命令（默认 `goose acp`）而非 shell、`ui/src` 无创建入口 | 新观测（代码事实，**未真机验证**）。与 FR-006「交互式…支持重启」及 AC-006「执行 `pwd` 看到远端路径」之间存在需要澄清的差距，交整支审查判定 |

## 五、附录：人工 10 分钟脚本（界面证据缺口的补法）

前置：Windows x64，已装 System32 OpenSSH 客户端；一台**真 LAN 主机**（或本例的 WSL）上
`sshd` 在跑、已配好公钥、并安装 `goose`（A.1/A.5/A.6 需要，否则到不了 `connected`）。
Zoder 里先开特性开关 `RemoteWorkspace`，新建 profile：host / user / port / `identityFile`
只填路径 / 远程启动命令 `goose acp` / 远程工作目录。启动应用后按下列步骤做。

### A.1 场景 1「密钥认证」的界面一半（约 2 分钟）

1. 设置 → 远程工作区 → 该 profile 行点「连接」。
2. 期望逐条：连接瞬间出现 `connecting`（主界面横幅与设置页都可见）；成功后横幅显示已连接
   且带当前 profile 名；状态为 `connected`。
3. 建连后立刻在 PowerShell 里跑
   `Get-Process ssh -ErrorAction SilentlyContinue | Select-Object Id,Path`
   —— 期望**能列到一个 ssh.exe**，并核对 `Path` 是否等于本文 §一 的默认那份。
4. 另开 PowerShell：`Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | Select CommandLine`
   —— 期望命令串里逐个出现：`-F none`、`-o BatchMode=yes`、`-o StrictHostKeyChecking=yes`、
   `-o ClearAllForwardings=yes`、`-o PermitLocalCommand=no`、`-o ProxyCommand=none`、
   `-o ProxyJump=none`，且**没有** `-L`、`-R`、`-D`（AC-003/AC-013 的界面侧复述）。

### A.2 场景 2/3 的界面提示（约 3 分钟）

1. **未知主机密钥**：新建一个 profile，host 填一个尚未信任的写法（例如 `localhost` 与
   `127.0.0.1` 互为不同字面量，或直接用另一台机器）。**不要**删除或修改
   `%USERPROFILE%\.ssh\known_hosts`。点「测试连接」。
   - 期望原文（中文）：
     `该主机的密钥未被信任，或与已有记录不一致。Zoder 不会替你接受主机密钥：请在系统终端用 ssh 连接一次，核对指纹后再试。`
   - 期望原文（英文）：
     `This host key is not trusted, or it no longer matches the stored one. Zoder will not accept a host key for you: connect once with ssh from a terminal, verify the fingerprint, then retry.`
   - 且**不得**看到「认证失败」那条文案（两类的判据）。
   - 跑完后核对：`known_hosts` 的字节数与 mtime **未变**。
2. **认证失败**：把 user 改成不存在的名字，点「测试连接」。
   - 期望原文（中文）：
     `SSH 认证失败：请检查私钥是否由 ssh-agent 提供、公钥是否已授权；若私钥文件权限过于宽松，请收紧为仅当前用户可读。`
   - 期望原文（英文）：
     `SSH authentication failed. Check that ssh-agent offers your identity file and the public key is authorized; if the private key file has overly permissive permissions, restrict it so only your account can read it.`
   - 点「复制错误摘要」，把剪贴板内容粘到编辑器里检查：**不得**出现私钥内容、`-----BEGIN`、
     token、或 `-i` 后面的路径。
   - **本片已实测的一个风险点请一并观察**：detail 区可能为**空**（脱敏把整行
     `Permission denied (publickey,password).` 丢掉了）。若为空，说明用户看到的是通用文案，
     请记录该现象。
3. **禁止出现密码输入框**（FR-001/NFR-001/AC-001）：在整个流程里界面上不应出现任何
   密码/口令输入控件；ssh.exe 也不应挂起等待输入（`BatchMode=yes`）。

### A.3 场景 5「取消」的四种时刻（约 4 分钟）

按钮文案（界面应显示的字面量）：中文 `取消连接` / 带名字的 `取消连接 <profile 名>`，
英文 `Cancel connection`。

1. **仅探测中**：把 host 指到一个会长时间握手的地址（如 `10.255.255.1`，`connect_timeout` 调到
   30 s），点「测试连接」，在 `connecting` 期间点「取消连接」。
   期望：状态回 `idle`；提示是「取消」措辞而**不是**失败；
   `Get-Process ssh` 枚举里**没有**残留 ssh.exe。
2. **仅建连中**：同样把 profile 的远端命令指到一个不会立刻返回的东西，点「连接」后取消。
   期望：同 1，且**取消之后重新连接要成功**。
3. **探测与建连同时在飞**：先点「连接」，紧接着对同一 profile 点「测试连接」（或反之），
   在两者都未完成时点一次「取消连接」。
   期望（**按现实现就是这样，不是缺陷**）：**只停最近注册的那个，另一个继续跑完**——
   共享 slot 只有一个，后注册者独占取消（`one_shared_slot_belongs_to_the_latest_dial_only`）。
   请记录实际看到的，**不要**期待「全部取消」。若观察到残留 ssh.exe，那是 AC-002 缺陷，请附枚举输出。
4. **连按两次**：取消后立刻再按一次「取消连接」。
   期望：**无副作用**（一次 raise 后 slot 耗空），不会把刚失败的 run 再判一次、不会二次报错、
   不会让状态跳回 `connecting`。

### A.4 AC-002 重试上限（约 2 分钟）

对一个必然失败的 profile（host 指向黑洞地址）连点「连接」，观察日志时间戳。
期望口径：**至多 3 次尝试 = 至多两次重试**，重试间隔 1 s（`spawn_ssh_with_retry`），
最坏等待 ≈ 3 × `ConnectTimeout` + 2 s。确认之后不再出现新的 ssh.exe。
注意与 SFTP 的 `REQUEST_TIMEOUT = 5 s` 分开算：前者是建连/派生，后者是单个 SFTP 请求。

### A.5 场景 6「断开」（约 1 分钟，需要远端已装 goose）

已 `connected` 后点「断开」，然后：
`Get-Process ssh -ErrorAction SilentlyContinue | Select Id,Path` → 期望**为空**（不只 UI 回到 `idle`）；
再试一次远程只读浏览 → 期望失败并给出可理解原因，而不是静默回退到本地路径（FR-005/不变量）。

### A.6 场景 7 的界面行为（约 3 分钟，需要远端已装 goose）

1. 远程文件树展开 `sub/`（600 条目）：期望**按 500 截断并给出截断提示**（代码侧
   `remote_fs.rs` 的 `MAX_LIST_ENTRIES = 500` + `truncated` 标志，且注释写明「先过滤再计数」），
   列表里**不应**出现 `.` 与 `..`（协议首页会回传它们；代码侧已有
   `entry.name == "." || entry.name == ".."` 过滤）。**这两条是真机界面待观察项，不是已验证项。**
2. 打开 `hello.txt`：正常显示。
3. 打开 `blob.bin`（含非法 UTF-8）：期望**按本地同样的规则拒绝**，而不是渲染乱码。
4. 点 `escape-link` / `escape-passwd` / `escape-dir`：**必须被拒绝并给出越界错误**。
   **主判据是后两个（目标可读）**——`escape-link -> /etc/shadow` 被挡可能只是 OS 权限。

### A.7 场景 9「终端首字节」（约 4 分钟）

**先决条件**：`ui/src` 目前没有调用 `terminal_start_ssh`，所以要么先用已有 UI 入口（若后续任务补上），
要么在应用的 DevTools 控制台手工 invoke。若终端不支持输入（见 §四 最后一条），
就改用「远端命令自带 `echo ready`」的方式做首字节。

1. 打开 DevTools console，注入既有埋点（**不需要**任何生产代码改动）：
   ```js
   const { invoke } = await import("@tauri-apps/api/core");
   const { listen } = await import("@tauri-apps/api/event");
   window.__samples = [];
   await listen("terminal://output", (e) => {
     if (window.__t0 && e.payload.id === window.__t0.id && window.__first == null) {
       window.__first = performance.now();
       window.__samples.push(window.__first - window.__t0.at);
     }
   });
   ```
2. 每一轮：
   ```js
   window.__first = null;
   const p = { id: (await invoke("terminal_start_ssh",
     { profileId: "<你的 profile id>", cwd: "<远端工作目录>" })).id, at: performance.now() };
   window.__t0 = p;
   ```
   定义 = `terminal_start_ssh` 的 promise resolve（拿到 `TerminalInfo`）→ 该终端第一个
   `terminal://output` 事件抵达 webview。
3. 重复 **≥10 次**（本表口径要求 ≥10；AC-015 的完整要求是 20 轮，建议一起做，
   每轮结束跑一次 A.5 的进程枚举）。
4. 读 min / med / p95（`window.__samples.sort((a,b)=>a-b)` 后取第 1、中间、第 `ceil(0.95n)` 个）。
5. 同时记录：主机与网卡类型、`ssh.exe` 版本（`ssh -V`）、是否首次连接（冷 known_hosts 明显更慢）、
   远端 shell 启动脚本耗时。
6. 判定：把三个数字与本文 §3.2 的传输层下界并列写进结论；只有**真 LAN 主机**上的 p95 才能
   用于 NFR-008/AC-015 的达标声明。

## 六、追加实测（2026-12-13 控制器，T021 复审的一条发现触发）

复审对 `missing_ssh` 行提出：预检只匹配字面名 `ssh.exe`，而「Rust 的解析还会接受无扩展名的
`ssh`，所以同一份 PATH ≠ 同一个文件」。**这句话的名字口径那一半经实测证否**；目录口径确实另有偏差，
但方向和原说法不同，见结论 4。

仪器：`.build/pathext/` 下的独立小程序，全程不经 cargo、不碰仓库 target。`marker.exe` 只打印自己的
`current_exe()`，被复制成不同候选名充当「假 ssh」；`probe3.exe` / `probe4.exe` 只做
`Command::new("ssh")` + `env_clear()` + 显式 `PATH=<候选目录>` + `SystemRoot`，`output()` 后打印命中路径
（`IMAGE=`）或错误。父进程 PATH 分两种条件跑：**未洗**＝本会话的 Git Bash PATH（`where.exe ssh` 给出
`D:\Program Files\Git\usr\bin\ssh.exe` 与 `C:\Windows\System32\OpenSSH\ssh.exe` 两份）；
**已洗**＝`C:\Windows\System32;C:\Windows`（洗后 `where.exe ssh` 报「找不到文件」，用来排除父 PATH 兜底）。
候选目录一律以绝对路径拼给孩子，所以「执行侧怎么处理 PATH 里的相对条目」这一条不在本仪器的覆盖范围内。

| 用例 | 子 PATH 目录内容（先建的排前） | 父 PATH | 结果 |
| --- | --- | --- | --- |
| D1 | 只有无扩展名 `ssh`（`marker.exe` 的副本） | 未洗 | 打出真实 OpenSSH 的 usage —— 子 PATH 落空后解析继续往下走，从别处拿到了可执行文件（哪一份这条打印分辨不出） |
| D1′ | 同上 | 已洗 | `SPAWN-ERR NotFound` |
| D2 | 只有 `ssh.exe` | 两种都跑 | 命中 `...\d2\ssh.exe` |
| D3 | `ssh` + `ssh.exe`（无扩展名先建） | 两种都跑 | 命中 **`ssh.exe`** |
| D4 | `ssh.com` + `ssh.exe`（`.com` 先建） | 两种都跑 | 命中 **`ssh.exe`** |
| D5 | 0 字节的 `ssh.exe` | 两种都跑 | `is_file()` = **true**（预检通过），spawn `SPAWN-ERR Uncategorized raw=Some(193)` |

第二轮（E 组）把**仪器自己所在的目录**也放一份可跑的 `ssh.exe`（还是 `marker.exe` 的副本），用来顶出
「exe 目录」这一环在链里的位置；跑完即删除，目录回到只有 `marker/probe*` 的状态。D 组与 E 组在复审后
按同样布局重跑过一次，两组各四个条件块（`probe3`/`probe4` × 父 PATH 未洗/已洗）的 stdout 原样存在
`.build/pathext/transcript-2026-12-13.txt`；第四轮复审指出「只看落盘时刻分不清是复现还是转存」，
于是按同一布局（`d1..d5` 未重建）又跑了一遍存进 `.build/pathext/transcript-rerun-2026-12-13.txt`，
两份里 24 行结果（`D*=` / `is_file` / `SPAWN-ERR` / `IMAGE=`）`diff` 无输出，即完全复现。
（`.build/` 已被忽略，需要逐字证据时去那儿看）：

| 用例 | 条件 | 父 PATH | 结果 |
| --- | --- | --- | --- |
| E1 | 同 D1 布局（子 PATH 里没有 `ssh.exe`） | 两种都跑 | 命中 `...\pathext\ssh.exe` —— **不再**打出真 ssh 的 usage，说明 exe 目录排在父 PATH 之前 |
| E2 | 同 D2/D3/D4 布局 | 两种都跑 | 仍命中各自**子 PATH** 里那份 `ssh.exe` —— 子 PATH 排在 exe 目录之前 |
| E3 | 同 D5 布局（子 PATH 里那份 0 字节） | 两种都跑 | 仍 `raw=193` —— exe 目录里那份能跑的也救不回来 |

**四条结论**：
1. 名字口径不分叉：D1′ 在候选目录里明明放着一个可跑的无扩展名 `ssh`（就是 `marker.exe`），仍然
   `NotFound`；D3/D4 在同目录里明明先建了 `ssh` 与 `ssh.com`，命中的仍是 `ssh.exe`。所以
   `ssh_in_path` 用字面 `ssh.exe` 匹配，**不会挑中一个 Windows 根本不会去执行的名字**，也不会漏挑它
   会执行的那份——那份文件**跑不跑得起来是另一件事**（见 D5 与结论 3）。复审担心的那个方向
   （「Rust 接受无扩展名 `ssh` ⇒ 预检与执行不同文件」）在此证否。
2. 兜底链里本机测到的是三段，不是整串：子 PATH **排在 exe 目录与父 `PATH` 之前**（E2）；落空后落到 exe
   目录（E1，且排在父 PATH 之前，因为未洗父 PATH 那次也不再打真 usage）；父 PATH 在链里（D1 与 D1′
   的唯一变量就是它）。
   **system 目录与 windows 目录的相对位置没有测**——测它得往 `System32` 放文件，本片不动系统目录。
   这三段次序只是这台 Windows 上的观测：微软对裸名解析给的公开次序是「应用目录 → 当前目录 → system →
   windows → PATH」，和本机实测的「子 PATH → exe 目录 → 父 PATH」方向不同，差异从哪来本片不解释也不外推，
   换机器或换 Windows 版本时别照抄。
   今天产品把进程 PATH 原样交给孩子，两者恒等；一旦哪天不再显式设 PATH，`missing_ssh` 的判定就要重验。
3. 预检只问「在不在」，不问「跑不跑得起来」，而且**定位到文件就不再兜底**：D5 的 0 字节 `ssh.exe`
   在父 PATH 未洗时 `raw=193`；E3 更进一步——exe 目录里明明放着一份能跑的 `ssh.exe`，仍然 `raw=193`。
   所以「预检通过却起不来」是真实且不可被后续搜索自我修复的状态，成因落在被定位到的那份文件不是可执行
   映像：0 字节那一例是实测的；`%1 is not a valid Win32 application` 是 193 的标准文案（仪器只打了
   `kind` + `raw`，界面实际措辞未观测）；「半截下载」「杀软就地替换」「商店执行别名」只是同类可能实例，
   本片没有逐个复现，别按实测引用。
4. 因此已测到的偏差有两处来源：目录口径，和「挑到的那份跑不跑得起来」（后者见结论 3）。就**目录口径**
   这一层而言要分两问看：`ssh_in_path` 既跳过 PATH 里的相对条目，也
   **不看 exe 目录**（E1 证明执行会看）。在「按这个**名字**能不能找到文件」这一问上，预检只会比实际
   执行**更保守**——可能报 `missing_ssh` 而其实起得来。但「预检说有」只说明某处存在一个叫 `ssh.exe`
   的文件：它既不保证预检定位的那一份就是最终起来的那一份（执行侧怎么处理 PATH 里的相对条目——
   **未测**，仪器全程只喂绝对目录），更不保证那一份跑得起来（见结论 3 与 D5/E3）。
   exe 目录这一环今天不构成故障面，依据是「我们不放 `ssh.exe`」而不是「那一层只有我们放的东西」：
   `externalBin` 只列 `binaries/zoder-engine`（`tauri.conf.json:35-37`，`src-tauri/binaries/` 实际也只有引擎），
   `scripts/` 与 `src-tauri/` 的构建配置里连 `ssh` 这个词都零命中，即没有任何把 `ssh.exe` 复制或改名到
   exe 目录的动作；那一层还有主程序本体，安装包在那儿释放的完整清单本片没有逐项清点。开发用的 `target/debug/`
   不受这条管。
   排障时别把「预检说没有」读成「起不来」，也别把「预检说有」读成「跑得起来」。

## 七、本片绝对不构成以下声明

- 不构成「NFR-008 达标」「AC-015 达标」「SC-001 达标」（主机不是 LAN；app 层连接不可达）。
- 不构成「远程 ACP 会话端到端可用」（远端无 `goose`，ACP 层零触达）。
- 不构成「界面横幅/取消按钮/复制按钮已在真机上看过」（无 GUI，全部标 `未验证`）。
- 不构成「mid-dial 杀掉真实 ssh.exe 后无残留」（§二 第 5 行说明了为什么现有真机测试仍测不到那一半）。
