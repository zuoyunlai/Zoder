# Read-only pairing — Tech

- 关联 `PRODUCT.md`：`docs/specs/read-only-pairing/PRODUCT.md`

## 现状代码

- `apps/desktop/src-tauri/src/pairing.rs`：局域网 HTTP/WS 网关，`TokenStore` 保存客户端 token，`proxy_websocket` 原始字节转发客户端与 goose ACP。
- `ui/src/bootstrap.ts`：从 URL hash 交换配对 token，返回 `acpUrl/token/cwd`；配对后请求运行时配置。
- `ui/src/runtimeConfig.ts`：校验 `/config.json`，应用品牌与已知 feature；失败返回 `null`。
- `ui/src/state/store.ts`：所有写操作入口；`ui/src/components/ChatPane.tsx` 渲染输入区。

## 方案要点

- `Gateway.read_only` 决定 `/pair` 签发 token 的权限；`ClientInfo.read_only` 随 token 保存。
- `start_pairing(read_only)` 生成带 `readonly=1` 的链接；普通配对默认可写。
- 只读连接启用帧级过滤：解析客户端掩码帧，按文本消息累积到 FIN，解析 JSON-RPC `method`，仅放行 `readonly_allowlist()` 中的读方法；写方法返回 `-32000`，不转发上游。
- 服务端帧按帧读取并在写锁下转发，避免与错误帧交错。
- 浏览器端 `Bootstrap.readOnly` 进入 store；`ChatPane` 显示提示并隐藏 Composer，store 对写操作返回错误。
- `/config.json` 返回 `version`、`readOnly`、`branding`、`features`；只有请求带有效客户端 token 时才附加 `workspace`。响应带配对安全头与 `Cache-Control: no-store`。
- 可选文件 `%LOCALAPPDATA%\Zoder\config.json` 提供 `branding.name` 与 `features` 覆盖；最多 16 KB、64 个 feature，键名与布尔值校验失败时忽略该文件/项。
- `runtimeConfig.ts` 只应用 `FEATURE_DEFINITIONS` 中存在的 feature；请求超时 1.5 秒或校验失败时返回 `null`，bootstrap 继续使用 hash/本地默认值。

## 风险

- 客户端帧可能分片或使用控制帧；解析器需要保持帧边界与掩码正确性。
- 遗漏某个新的只读自定义方法会被默认拒绝，需要随协议更新白名单。
- 只读客户端对服务器请求的响应会被拒绝；当前只读端不应触发审批/elicitation。
- 仅绑定回环上游；仍假设配对 token 不泄露。

## 测试

- Rust：链接标记、方法白名单、消息 method 提取、掩码帧解析、运行时配置序列化/鉴权/文件校验/安全头。
- 前端：bootstrap 读取 `readonly`、store 拒绝写操作、ChatPane 只读降级、配对设置生成只读链接、运行时配置校验/回退/应用。
- e2e：现有配对/注意力路径回归。
- 人工：两台设备验证只读端看不到输入框、写请求被拒绝；修改 `config.json` 后刷新配对页，品牌与 feature 生效。

## 回滚

- 使用普通“开始局域网配对”即可恢复可写共享。
- 停止配对会关闭所有连接并清空 token。
- 若过滤逻辑出现问题，可暂时只使用普通配对；只读入口不影响现有功能。
- 运行时配置出问题：删除或改名 `%LOCALAPPDATA%\Zoder\config.json`，刷新配对页即回到默认品牌与本地 feature；不需要重新构建。

## 宪法检查

- [x] I. 规格先行：PRODUCT 已记录只读链接、方法白名单与 UI 降级。
- [x] II. 验证门禁：Rust 单测、前端单测、e2e 与两台设备人工验收覆盖。
- [x] III. 安全边界：只读标记以网关为准；方法白名单默认拒绝；上游仅回环 ACP；token 不暴露给浏览器。
- [x] IV. 补丁与依赖：未新增 goose 补丁；复用 `pairing.rs` 与现有配对流程。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：只读提示与输入区降级走现有组件与 `t()`。
- [x] VII. 简单优先与可回滚：普通配对即可恢复可写；停止配对清空全部连接。

**结论**：无违反。

## 复杂度跟踪

无。
