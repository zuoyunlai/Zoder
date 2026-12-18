# Tauri + ACP M0 骨架 — Tech

- 关联 `PRODUCT.md`：`docs/specs/m0-tauri-acp-skeleton/PRODUCT.md`

## 现状代码

- `apps/desktop/src-tauri/src/goose.rs`：端口与令牌生成、隔离数据目录、配置落盘、spawn/stop sidecar。
- `apps/desktop/src-tauri/src/secrets.rs`：Windows 凭据管理器读写。
- `apps/desktop/src-tauri/src/bootstrap.rs`：返回 ACP 地址、令牌与工作目录；配对链接。
- `ui/src/acp/stream.ts`、`ui/src/acp/connection.ts`：WebSocket 到 ACP 流的封装、会话方法、权限与关闭回调。
- `ui/src/acp/transcript.ts`：会话更新到消息/工具卡/错误项的归约。
- `ui/src/theme/validate.ts`、`apply.ts`、`storage.ts`：主题校验、应用与持久化。
- `ui/src/components/`：`SessionList`、`ChatPane`、`ToolCallCard`、`PermissionDialog`、`ThemeImportDialog`、`SettingsDialog`、`StatusBar` 等。
- `ui/e2e/fake-agent.mjs`：端到端假 ACP 端点。

## 方案要点

- 主进程生成令牌与端口，以子进程环境隔离 sidecar 数据目录（FR-001）。
- 传输层用一对流适配 WebSocket 帧；连接关闭与底层关闭汇入同一个只触发一次的通知（FR-006）。
- 会话更新统一经 transcript 归约，工具调用按 id 去重，`session/load` 重放走同一归约（FR-002、FR-004）。
- 权限请求只保留一个未决解析器；取消与关闭都以 cancelled 解析（FR-005）。
- 主题校验按变量前缀白名单与值白名单；递归拒绝任何层级的 `css` / `html` 键；应用前记录并移除旧键（FR-007、NFR-002）。
- 模式与模型下拉来自服务端返回的配置项，切换后以响应覆盖（NFR-003）。
- 未选方案：让前端直连 sidecar 端口；这会暴露密钥并绕过主进程的生命周期管理。

## 宪法检查

- [x] I. 规格先行：聊天、恢复、工具卡、审批、主题与配对行为已写入 PRODUCT。
- [x] II. 验证门禁：单元测试、组件测试与假端到端用例覆盖主要路径。
- [x] III. 安全边界：sidecar 仅本机绑定；Key 只存凭据管理器；主题变量白名单校验。
- [x] IV. 补丁与依赖：本切片无 goose 补丁；新增依赖为计划列明的 ACP SDK 与 WebSocket 握手摘要用的 `sha1` crate（见复杂度跟踪）。
- [x] V. 许可证与来源：未复制外部源码。
- [x] VI. 界面与文案：新增文案走 `t()`，中英文成对；交互状态含加载、错误与禁用。
- [x] VII. 简单优先与可回滚：复用现有组件与存储模式，关闭主题导入即可回退。

**结论**：无违反。

## 风险

- 权限与取消存在竞态，必须保证未决请求只解析一次。
- sidecar 崩溃或端口占用会留下孤儿进程，需要退出钩子与端口检查。
- 主题白名单收紧可能拒绝合法上游主题；只能整体拒绝，不能部分应用。

## 测试

- `ui/src/acp/stream.test.ts`、`connection.test.ts`：帧解析、权限默认取消、关闭只触发一次（FR-005、FR-006）。
- `ui/src/theme/validate.test.ts`、`apply.test.ts`、`storage.test.ts`：非法输入拒绝、旧变量移除、损坏存储回退（FR-007、NFR-002）。
- `ui/src/state/*.test.ts`：流式、恢复、审批与取消竞态（FR-002、FR-003、FR-005）。
- `ui/e2e/m0.spec.ts`：流式文本、工具卡、权限允许、主题导入（SC-001）。

## 回滚

- 移除主题导入入口即可回到无自定义主题；已保存主题在读取时重新校验。
- 关闭 ACP 配对入口即可回到仅桌面模式。
- sidecar 生命周期由主进程管理，回退版本只需替换二进制。

## 复杂度跟踪

- `sha1`（RustCrypto，MIT OR Apache-2.0，0.11）：仅用于 WebSocket 握手 `Sec-WebSocket-Accept`，替换约 90 行手写 SHA-1。被拒的更简单方案是在 `ws_protocol.rs` 内保留手写实现，但需自维护密码学原语与持续评审；其传递依赖 `cfg-if`、`cpufeatures`、`digest` 均已在锁文件内，锁文件只新增 `sha1` 一项。行为由现有公开向量与 RFC 6455 握手测试锁定，无用户可见行为变化。
