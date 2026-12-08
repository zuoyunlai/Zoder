# ADR-0004：配对服务的 CSP 与安全响应头基线

- 状态：已采纳
- 日期：2026-12-08
- 相关规格：`docs/specs/read-only-pairing/`
- 相关代码：`apps/desktop/src-tauri/src/pairing.rs`

## 背景

桌面端“局域网配对”把同一套前端提供给手机浏览器。配对页由应用自己的 HTTP 服务返回，没有 TLS；URL 的 `#` 片段携带一次性配对载荷，换取每客户端 token。ACP 仍只监听回环，由应用内代理转发。

浏览器侧的威胁包括：恶意页面通过 iframe 嵌入配对页、XSS 读取 token、外部脚本/字体回连、跨源读取资源，以及 token 出现在请求行或日志中。

## 决策

1. **统一响应头常量**。`PAIRING_SECURITY_HEADERS` 对所有配对响应生效：
   - `X-Content-Type-Options: nosniff`
   - `Referrer-Policy: no-referrer`
   - `X-Frame-Options: DENY`
   - `Cross-Origin-Resource-Policy: same-origin`
   - `Permissions-Policy: camera=(), geolocation=(), microphone=(self)`
   - `Content-Security-Policy`：`default-src 'self'`，脚本/样式/图片/字体只允许自身与必要 data/blob，`connect-src` 允许自身、ws/wss 与 `https://api.github.com`，`object-src 'none'`、`base-uri 'self'`、`frame-ancestors 'none'`、`form-action 'self'`。
2. **不放开 CORS**。配对页不需要跨源读取；只有明确需要的外部端点才加入 `connect-src`，不使用 `*`。
3. **token 不进请求行**。配对载荷只放在 URL `#` 片段；`/pair` 用 POST 换取 token，服务端不把 token 写入访问日志或错误文本。
4. **上游只允许回环 ACP**。网关代理只连接 127.0.0.1 的 ACP 端口，浏览器拿不到 goose token。
5. **Origin 校验与每客户端 token**。配对 WebSocket/HTTP 请求校验 Origin；每个客户端 token 独立保存，可单独断开。
6. **不启用 HSTS**。配对服务没有 TLS；加 HSTS 只会给用户错误的安全感，也会影响同主机的其他 HTTP 服务。

## 备选方案

- **不加安全头**：实现最省事，但配对页可被嵌入、可被外部脚本注入，token 暴露面更大。
- **宽松 CSP（允许 CDN）**：会引入外部脚本供应链风险；Zoder 前端构建产物已本地化，不需要 CDN。
- **允许 iframe 嵌入**：方便第三方集成，但与 `frame-ancestors 'none'` 的防点击劫持目标冲突。
- **自签 HTTPS**：手机需要安装证书，局域网体验差；当前以 token + 回环上游为主要边界。

## 影响

- 新增外部字体、脚本、图片或 API 时必须同步修改 CSP，并在真实配对页验证；默认应优先本地资源。
- `connect-src` 包含 `https://api.github.com` 是为了更新检查；新增服务要逐项评估。
- `X-Frame-Options` 与 `frame-ancestors` 双重限制嵌入；不要只删其中一个。
- 配对页不能使用 `eval`、内联脚本或未列出的 WebSocket 端点。
- 局域网无 TLS，token 仍可能被同网段嗅探；不要在不可信网络开启配对。

## 回滚

- CSP 误伤功能时，只放宽对应指令（例如新增一个明确的 `connect-src` 源），不要整体删除 CSP。
- 出现 token 泄露迹象：立即停止配对，所有客户端 token 失效；重启后重新配对。
- 代码回滚时保留响应头常量和测试；这些头与前端功能解耦，没有兼容性理由移除。

## 验证

- `pairing.rs` 测试断言响应包含 `Referrer-Policy`、`X-Frame-Options`、`Cross-Origin-Resource-Policy` 与 `Content-Security-Policy`。
- 手机与电脑同网段打开配对链接，确认页面加载、WebSocket 连接与审批正常。
- 浏览器开发者工具确认无外部请求被 CSP 拦截；`document.referrer` 为空。
