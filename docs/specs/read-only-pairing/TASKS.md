# Read-only pairing — Tasks

- 关联规格：`docs/specs/read-only-pairing/PRODUCT.md`、`TECH.md`
- 关联计划：无（实施记录见 `.superpowers/sdd/read-only-pairing/`）

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `apps/desktop/src-tauri/src/pairing.rs` 的 `start_pairing(read_only)` 生成带 `readonly=1` 的只读配对链接。
- [x] T002 [P] [FR-002, NFR-001] 让 `Gateway.read_only` 决定 `/pair` 签发 token 的只读标记并随 `ClientInfo` 保存，只读客户端可初始化、列出/加载会话与查看内容。
- [x] T003 [FR-003] 在 `pairing.rs` 的 `proxy_websocket` 做帧级过滤，按 `readonly_allowlist()` 放行读方法，写方法返回 JSON-RPC `-32000`；`ui/src/state/store.ts` 对写操作返回错误，`ui/src/components/ChatPane.tsx` 隐藏输入区。
- [x] T004 [P] [FR-004, NFR-002] 只读配对与普通配对共用监听端口、客户端管理，隧道上游只允许回环 ACP，token 与 goose token 不暴露给浏览器。
- [x] T005 [FR-005, NFR-004] 在 `ui/src/bootstrap.ts` 请求 `GET /config.json` 校验版本、只读标记、品牌与 feature，失败或超时回退到配对链接与本地默认值，不阻塞启动。
- [x] T006 [FR-006] 在 `pairing.rs` 的 `/config.json` 响应不包含任何 token，绝对工作区路径仅在请求携带有效配对 token 时返回。
- [x] T007 [FR-007] 支持可选 `%LOCALAPPDATA%\Zoder\config.json` 覆盖品牌名与 feature，服务端限制最多 16 KB、64 个 feature，非法值回退默认。
- [x] T008 [P] [NFR-003] 在 `pairing.rs` 为 `/config.json` 添加 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Content-Security-Policy` 与 `Cache-Control: no-store`；`ui/src/runtimeConfig.ts` 只应用 `FEATURE_DEFINITIONS` 中已知 feature。
- [x] T009 [FR-003] 停止配对时关闭所有客户端连接并清空 token。
