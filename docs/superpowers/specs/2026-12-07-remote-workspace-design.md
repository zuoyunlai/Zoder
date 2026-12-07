# 远程工作区（SSH）设计

- 日期：2026-12-07
- 状态：设计待批准（当前不实现）
- 范围：Zoder 桌面端 + 远程 goose sidecar
- 参考：Warp `remote_server`（SSH 远程执行与远程索引）

## 意图

让 Zoder 连接一台远程机器，在远程工作区里运行会话、搜索、编辑与索引，而不仅是像局域网配对那样用浏览器访问同一台机器。

## 目标（分阶段）

1. 保存 SSH 连接配置，启动/停止本地到远程的隧道，并做连通性检查。
2. 通过隧道连接远程已运行的 goose ACP 服务，完成 bootstrap 与会话列表。
3. 远程工作区操作：目录、读取、搜索、Git；写入、文件监听、符号索引按评估结果逐步开放。
4. 明确的状态与错误：隧道断开、主机密钥变化、远程 sidecar 未运行、权限不足。

## 非目标（首版）

- 密码认证、自动信任未知主机密钥、非回环端口转发。
- 自动安装或升级远程 goose。
- 多跳跳板机、远程预览代理、远程 Computer Use。
- 在本地与远程之间同步完整工作区镜像。

## 现状与约束

- `goose.rs` 在本地 spawn sidecar；`bootstrap.rs` 返回本机 ACP URL 与 token。
- `workspace.rs`、`workspace_watch.rs`、`symbol_index.rs` 全部基于本地 `Path`。
- 配对（`pairing.rs`）只是把同一台机器的 ACP 隧道给浏览器，不是远程执行。
- Windows 自带 OpenSSH 客户端，但路径与版本需探测；没有现成 SSH 依赖。
- 远程文件操作若走 SSH exec，必须避免命令注入；若走 SFTP，需要新依赖与权限模型。

## 方案对比

1. **SSH 隧道 + 远程 sidecar（选用）**：本地 `ssh -N -L` 把远程回环 ACP 端口映射到本地回环，UI 继续走 ACP；远程负责执行与文件。
   - 优点：复用 ACP/UI/会话；执行发生在远程，符合“远程工作区”。
   - 代价：`workspace.rs` 不能再用本地路径，需要 provider 抽象；远程需预装并运行 goose。
2. **本地 sidecar + 远程文件系统 provider**：所有工具调用仍在本机，文件读写转发到远程。
   - 优点：sidecar 生命周期不变。
   - 代价：需要改 goose 工具层或做本地镜像；远程索引、Git、监听都要重写，远大于方案 1。
3. **浏览器配对 + VPN**：不是远程执行，只是远程访问同一台机器，不满足目标。

## 架构（方案 1）

### 连接配置

- 字段：`host`、`user`、`port`、可选 `identityFile`、`remoteAcpPort`。
- 存入版本化设置（`zoder.settings` 的后续版本）或独立 `zoder.remoteProfiles`；不存密码。
- 所有字符串在 Rust 侧白名单校验，禁止以 `-` 开头，避免被 `ssh` 当作选项。

### 隧道

```text
ssh -N
  -o BatchMode=yes
  -o ExitOnForwardFailure=yes
  -o ConnectTimeout=10
  -o ServerAliveInterval=15
  -L 127.0.0.1:<随机本地端口>:127.0.0.1:<remoteAcpPort>
  <user>@<host>
```

- 参数用 `Command::new("ssh").args([...])` 传递，不经过 shell。
- 只绑定 `127.0.0.1`；隧道句柄随应用退出/停止关闭，避免孤儿进程。
- 主机密钥必须已在 `known_hosts`；`BatchMode=yes` 下未知主机会失败，UI 给出 `ssh-keyscan` 提示而不是自动信任。
- 健康检查：隧道建立后连接 ACP initialize；失败时展示 ssh stderr 的脱敏摘要。

### 远程 sidecar 与 bootstrap

- 首版不负责安装：要求远程已运行 Zoder 兼容的 goose ACP 服务，且只监听回环。
- bootstrap 通过 SSH 执行一个固定的只读命令（例如 `zoder-remote bootstrap --json`）返回 `{port, token, cwd}`；token 只经 SSH stdout 传输，不写日志。
- 本地不 spawn sidecar；生命周期由远程自行管理，Zoder 只连接/断开。

### 工作区 provider

把当前直接调用 `workspace.rs` 的地方抽象成：

```rust
trait WorkspaceProvider {
    fn list(&self, relative: &str) -> Result<Vec<DirEntry>>;
    fn read(&self, relative: &str) -> Result<String>;
    fn write(&self, relative: &str, content: &str) -> Result<()>;
    fn search(&self, query: &str) -> Result<Vec<String>>;
    fn git(&self, args: &[&str]) -> Result<String>;
}
```

- `LocalProvider` 包装现有实现；`RemoteProvider` 通过 SSH exec 调用远程 `zoder-remote` 辅助程序（固定子命令，参数经 JSON 传递，避免 shell 拼接）。
- 文件监听与符号索引：优先远程索引；若成本过高，首版禁用并明确提示“远程索引尚未启用”，不要静默使用本地缓存。

## 安全边界

- 主机密钥验证必须开启；不提供 `StrictHostKeyChecking=no`。
- 仅密钥/agent 认证；不接收密码，不把密码写入设置或日志。
- 隧道只绑回环；随机本地端口；拒绝非回环转发请求。
- 所有 SSH 参数白名单校验；禁止 `-o ProxyCommand` 等用户可控选项。
- token 进入内存/keyring，日志统一脱敏；发现文件不写 token。
- 停止/退出时杀隧道；失败重试有上限与退避，避免 fork 风暴。
- 威胁模型：远程主机能执行该 SSH 用户权限内的任意命令；Zoder 不声称提供沙箱隔离。

## 阶段与工时

| 阶段 | 内容 | 估算 |
|---|---|---|
| 0 | 本文档与决策 | 已完成 |
| 1 | 连接配置 + 隧道生命周期 + 连通性检查 + 功能开关 | 3-4d |
| 2 | 远程 bootstrap + 连接 ACP + 会话列表/对话 | 3-5d |
| 3 | 工作区 provider：目录/读取/搜索/Git；索引策略 | 5-8d |
| 4 | 错误恢复、文档、端到端测试 | 2-3d |

首个可用切片在阶段 2；完整远程工作区约 13-20 人日，与报告“15+ 人日”一致。

## 验收标准

- 阶段 1：非法 host/user/port 被拒绝；未知主机密钥给出明确提示；隧道只监听回环；停止后无残留 ssh 进程。
- 阶段 2：能列出远程会话并发送 prompt；本地不 spawn sidecar；隧道断开时 UI 可见。
- 阶段 3：远程目录、读取、搜索、Git 正常；远程路径不落到本地命令；索引未启用时有明确提示。

## 回滚

- 功能开关 `RemoteWorkspace` 默认关闭；关闭后隐藏入口、停止隧道。
- 不自动启动，不修改本地工作区状态；配置保留但惰性。

## 决策

当前不实现。报告已标注“暂缓”，且缺少远程测试主机与安全评审；如果只做隧道而不做工作区 provider，会得到“能连上但文件操作全错”的半成品。建议先批准阶段 1，并在有远程主机的环境里验证 known_hosts 与 sidecar 前置条件。
