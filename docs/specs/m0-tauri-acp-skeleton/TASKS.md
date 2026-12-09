# Tauri + ACP M0 骨架 — Tasks

- 关联规格：`docs/specs/m0-tauri-acp-skeleton/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-03-tauri-acp-m0-skeleton.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `apps/desktop/src-tauri/src/goose.rs` 生成一次性令牌与空闲端口，以隔离数据目录启动 sidecar，并由 `ui/src/acp/stream.ts` 通过 ACP WebSocket 连接。
- [x] T002 [P] [FR-002] 在 `ui/src/acp/transcript.ts` 统一归约会话更新，`session/load` 重放历史后再打开不重复、不乱序。
- [x] T003 [FR-003] 在聊天组件（`ui/src/components/ChatPane.tsx`）流式显示助手增量，生成中显示停止按钮，取消后回到就绪。
- [x] T004 [FR-004] 在 `ui/src/components/ToolCallCard.tsx` 显示工具卡标题与本地化状态，输出可折叠。
- [x] T005 [P] [FR-005] 在 `ui/src/components/PermissionDialog.tsx` 与 `ui/src/acp/connection.ts` 让等待审批时取消以 `cancelled` 结束，未决请求只解析一次。
- [x] T006 [FR-006] 在 `ui/src/acp/stream.ts` 让连接关闭只触发一次，流中断线时界面结束生成并显示“连接已断开，请重连”。
- [x] T007 [FR-007] 在 `ui/src/theme/validate.ts` 只接受 cssVars 的 theme/light/dark 白名单键，遇到 `css` 块、HTML、未知键或非法颜色值整体拒绝。
- [x] T008 [FR-008, NFR-001] 在 `apps/desktop/src-tauri/src/secrets.rs` 将 DeepSeek API Key 存入 Windows 凭据管理器，已配置显示“已配置”，不回显、不写日志。
- [x] T009 [P] [FR-009] 在 `apps/desktop/src-tauri/src/bootstrap.rs` 提供配对链接，浏览器模式可连接同一 ACP 端点并看到同一会话。
- [x] T010 [FR-010] 在 `goose.rs` 于关闭窗口或退出时停止 sidecar、释放端口，不留下孤儿进程。
- [x] T011 [NFR-002] 在 `ui/src/theme/apply.ts` 应用主题前移除上一次写入的变量，切换明暗时同名变量按预期覆盖。
- [x] T012 [NFR-003] 在 `ui/src/state/store.ts` 通过 ACP 会话模式与配置项接口切换模式与模型，并以服务端响应覆盖本地状态。
- [x] T013 [FR-002] 在 `ui/e2e/fake-agent.mjs` 与 `ui/e2e/m0.spec.ts` 覆盖流式文本、工具卡、权限允许与主题导入。
