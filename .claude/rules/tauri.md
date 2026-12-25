---
paths:
  - "apps/desktop/src-tauri/**"
---

# Tauri / Rust 规则

## 命令

- Tauri 命令在 `apps/desktop/src-tauri/src/main.rs` 注册；新增命令要同时补前端调用点和测试。
- 命令参数与返回值用 `serde` 结构，`rename_all = "camelCase"` 与前端保持一致。
- 文件路径参数必须先校验在工作区或允许的根目录内，防止目录穿越。
- 读外部 JSON 要有大小上限（参考 `hooks_info.rs` 的 `MAX_JSON_BYTES`）。

## sidecar

- sidecar 启动前移除注入的密钥环境变量；不要绕过这一步。
- 就绪探测走上游既有的鉴权路由 `/mcp-app-proxy?secret=<token>`：返回 200 且页面含 `MCP App Sandbox` 才算就绪（不再依赖已移除的 0040 `/ready` 补丁）。
- `ZODER_GOOSE_BIN` 只在调试构建生效，发布构建不得读取。
- 不要覆盖正在运行的二进制；构建脚本用临时文件 + 原子替换。

## 安全

- 发布版必须启用 CSP；新增远程资源前先确认 CSP 放行范围。
- 密钥只进 Windows 凭据管理器，不落盘、不进日志、不进会话记录。
- 工具输出脱敏规则与 `ui/src/redaction.ts`、`patches/goose/*-redact-token-patterns.patch` 三处一致。

## 测试

- `cargo fmt --check` 和 `cargo clippy --all-targets -- -D warnings` 是硬门槛。
- Rust 测试可能复制 sidecar 二进制；跑之前关闭 Zoder 进程。
- 新平台相关代码（Windows API、路径、编码）要有显式测试或注释说明为何不可测。
