# RustCode M0 技术骨架 — Tasks

- 关联规格：`docs/specs/m0-rustcode-skeleton/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-03-rustcode-m0-skeleton.md`
- 说明：本规格为历史骨架，内部结构已被 `m0-tauri-acp-skeleton` 取代；以下文件路径取自 TECH.md 记录的历史计划位置。

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui` 提供聊天界面：左侧会话列表、中间对话流与底部输入框。
- [x] T002 [P] [FR-002] 在 `crates/core` 与 `crates/providers` 实现流式增量显示，生成期间禁用发送并显示进行中状态。
- [x] T003 [FR-003] 在 `crates/storage` 于回合结束后各持久化一次用户与助手消息，出错时不写入空的助手消息。
- [x] T004 [FR-004] 刷新或重启后由 `crates/storage` 与 `ui` 按创建顺序恢复会话列表与消息。
- [x] T005 [P] [FR-005] 在 `ui` 设置界面保存 base URL、模型与 API Key，已配置时显示“已配置”且不回显，保存后清空输入框。
- [x] T006 [FR-006] 在 `crates/server` 通过带令牌的配对链接让浏览器与桌面共享同一份会话数据。
- [x] T007 [FR-007] 在 `crates/server` 只绑定 `127.0.0.1`，除健康检查外所有接口要求 Bearer 令牌，缺失或错误返回 401。
- [x] T008 [NFR-001] 在 `crates/providers` 按字节缓冲解析 SSE，多字节 UTF-8 被任意切分时不丢字、不乱码。
- [x] T009 [P] [NFR-002] 在 `crates/core` 与 `ui` 让上游非 2xx、非法 JSON、缺少结束标记或 usage 时以错误或正常结束收尾，界面不停留在生成中。
- [x] T010 [NFR-003] 在 `crates/security` 将 API Key 只存系统凭据存储，不写入数据库、日志或响应。
- [x] T011 [FR-006] 在 `ui/e2e/` 覆盖发送并刷新恢复、双客户端共享两条端到端用例。
