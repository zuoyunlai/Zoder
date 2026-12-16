# ADR 0007：外部 ACP 后端统一走本机回环桥与可替换上游

- 状态：提议
- 日期：2026-12-09
- 相关规格：[`external-backend`](../specs/external-backend/PRODUCT.md)、[`remote-workspace`](../specs/remote-workspace/PRODUCT.md)
- 相关代码：`apps/desktop/src-tauri/src/acp_proxy.rs:33`、`apps/desktop/src-tauri/src/bootstrap.rs:15`、`apps/desktop/src-tauri/src/goose.rs:347`、`ui/src/acp/connection.ts:282`、`ui/src/bootstrap.ts:78`

## 背景

Zoder 的 UI 目前只通过 WebSocket 连接内置 sidecar：`bootstrap` 返回 `ws://127.0.0.1:<proxy>/acp#ticket-auth`，`acp_proxy` 的上游固定是 sidecar 端口与 secret。外部 ACP 后端有两种常见形态——本机进程的 stdio（如 `goose acp`）和 HTTP/WebSocket 服务（如 `goose serve`）——而 SSH 远程执行最自然的方式是把远端进程的 stdio 通过 `ssh -T` 接到本机。UI 侧同时受 CSP `connect-src` 只允许回环、以及不能把 token 暴露给 WebView 的约束。

## 决策

- UI 始终只连接本机回环桥 `/acp`，使用一次性票据；不直接连接外部或远程 WebSocket。
- 桥的上游抽象为可替换枚举：`Sidecar`（现有 HTTP/WebSocket 握手）、`ChildStdio`（NDJSON 行 ↔ WebSocket 文本帧）、`RemoteWs`（由 Rust 完成 TLS 与 token 注入；只允许回环 `ws://127.0.0.1` 与 `wss://`，非回环明文一律拒绝，不提供确认入口）。
- 后端配置统一存入版本化 `backends.json`；token 与环境变量值存入 Windows 凭据管理器，配置只存引用名。
- SSH 远程后端使用 `ssh -T -F none ... -- user@host <remoteCommand>` 的 stdio 通道，不使用 `-L` 端口转发，也不要求远端额外监听 ACP 端口；`-F none` 与 `ClearAllForwardings`/`PermitLocalCommand=no`/`ProxyCommand=none`/`ProxyJump=none` 阻止用户 SSH 配置注入本地命令、代理或转发。
- 后端切换与重连按当前活动后端分发：外部失败只重连/重启外部上游，绝不自动启动或切换到内置 sidecar；UI 在切换时清空旧连接、bootstrap、会话缓存、`currentId`、侧聊与待审批。
- MCP 配置按后端隔离：外部/远程后端默认不继承本地 stdio MCP 的命令、`env`、headers、路径或凭据；只有用户显式确认的条目才进入 `session/new`/`session/load`。
- “测试连接”与首次连接共用命令信任确认；未确认 `trusted_hash` 不得启动进程或建立外部连接。
- 阶段 B 的远程文件浏览复用系统 `ssh -s sftp` 通道，只增加 SFTP v3 协议层，不读取私钥、不自行做 SSH 认证。
- 核心对话只依赖标准 ACP 方法与 `initialize` 返回的能力；`_goose/unstable/*` 通过能力探测与 `safeRequest` 降级。
- 内置 goose 仍是默认后端，外部功能由 `ExternalBackend` 开关控制；开关关闭时保留现有启动路径。

## 备选方案

- **UI 直接连接远程 WebSocket**：需要把 token 放进 WebView，并放宽 CSP `connect-src`；与现有票据代理的安全模型冲突，因此否掉。
- **SSH `-L` 转发远端 `goose serve`**：要求远端监听端口、分发 `GOOSE_SERVER__SECRET_KEY`、维护转发生命周期，并新增远端攻击面；相比 stdio 没有功能收益，因此否掉。
- **本地 sidecar + 远程文件系统 provider**：工具仍在本地执行，命令、Git、索引都需要另写远程实现；无法满足“远程工作区”的语义，因此否掉。
- **在 UI 内用 ACP SDK 跑 stdio**：WebView 不能启动进程；引入 Node/Tauri 插件会增加一个协议转换进程，因此否掉。

## 影响

- 正面：UI 协议路径不变；外部/远程后端复用票据、心跳、限流与 CSP；token 不出 Rust；SSH 不需要远端监听。
- 负面：新增通用子进程管理器与桥上游抽象；`restart_backend`、`pairing`、`local_control`、`sidecar_events` 需要逐个适配“非 sidecar”活动后端。
- 外部后端不继承 Zoder 对 goose 的补丁行为（工作区信任、命令策略、脱敏、hooks）；必须在连接确认与设置页明确提示。
- 需要维护 `docs/compatibility/acp-backends.md` 能力矩阵，并在外部 ACP 版本变化时更新。
- 阶段 B 的远程文件浏览复用系统 `ssh -s sftp`，只增加 SFTP 协议层；不引入读取私钥或自行认证的 SSH 库。

## 回滚

- 关闭 `ExternalBackend` / `RemoteWorkspace` 开关，隐藏入口并只启动内置 sidecar；`backends.json` 保留但不读取。
- 删除 `backends.json` 与对应凭据条目，回到首次安装状态；本地会话数据库不做迁移。
- 桥保留 `Upstream::Sidecar` 原实现；若新桥出现回归，可强制内置并临时恢复 `acp_proxy.rs` 旧路径。
- 不修改 goose 补丁，因此无需回滚补丁或重建 sidecar。

## 验证

- Rust：`acp_bridge.rs` 票据、NDJSON 半包/超长行、上游断开、子进程清理；`backend.rs` 配置损坏与大小上限；`remote_ssh.rs` 参数数组、`-F none`/禁用转发与环境白名单。
- 前端：`backendCapabilities.test.ts`、`connection.test.ts` 的 `safeRequest`、`BackendSettings.test.tsx` 的确认与测试连接、`store.test.ts` 的切换隔离、`resolveMcpServers` 的 MCP 不转发测试。
- 集成：扩展 `ui/e2e/fake-agent.mjs` 为最小 stdio ACP 服务；手工连接 `goose acp` 与 `goose serve`，覆盖初始化、会话、提示、取消、权限与断开；杀死外部子进程后确认不会启动内置 sidecar。
- 门禁：`cargo fmt --check`、`cargo clippy -D warnings`、`cargo test`、`npm --prefix ui test -- --run`、`npm --prefix ui run build`，最终跑 `scripts/presubmit.ps1`。
