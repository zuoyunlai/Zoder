# 会话分支 — Tasks

- 关联规格：`docs/specs/session-branching/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-06-session-branching.md`

## Phase 1: 已实现

- [x] T001 [FR-001, FR-002] 在 `patches/goose/0047-session-fork-branch.patch` 复制会话后按边界消息行 id 删除之后的消息并保留边界消息，同一秒多条消息也能正确定位。
- [x] T002 [P] [FR-003] 在补丁中分叉前校验消息存在且属于源会话，未知或越界消息 id 返回资源不存在且不创建副本。
- [x] T003 [FR-004] 在补丁中写入父会话 id，并由 `ui/src/components/SessionBranchChip.tsx` 显示“分支自 <父名称>”。
- [x] T004 [FR-005] 在 `ui/src/components/BranchChip.tsx` 提供同一父会话下兄弟分支切换。
- [x] T005 [FR-006] 在 `ui/src/state/store.ts` 的 `forkFromMessage` 于生成中或存在活动运行时禁用分叉，不发请求。
- [x] T006 [P] [FR-007] 分叉时工具调用与附件内容原样复制，不被改写。
- [x] T007 [FR-008] 在 `ui/src/state/store.ts` 将新分支默认命名为“<源标题> · 分支 N”，创建后自动打开。
- [x] T008 [FR-001] 在 `ui/src/acp/transcript.ts` 采集消息 id 与创建时间，并在 `ui/src/components/MessageBubble.tsx`、`ChatPane.tsx` 为任意用户或助手消息提供分支操作。
- [x] T009 [NFR-001] 所有会话变更经 `ui/src/acp/connection.ts` 调用 sidecar 分叉能力，客户端不直接写 sidecar 数据库。
- [x] T010 [NFR-002] 不新增依赖，并在 `ui/e2e/fake-agent.mjs` 模拟分叉、加载前缀与父会话元数据。
