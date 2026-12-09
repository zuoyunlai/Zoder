# 会话分支 — Tech

- 关联 `PRODUCT.md`：`docs/specs/session-branching/PRODUCT.md`

## 现状代码

- `patches/goose/0047-session-fork-branch.patch`：按消息 id 截断、写入父会话 id、在会话元数据中暴露父会话。
- `ui/src/acp/transcript.ts`：从消息更新中采集消息 id 与创建时间。
- `ui/src/acp/connection.ts`：包装 ACP 分叉请求，传递保留边界消息 id。
- `ui/src/state/store.ts`：`forkFromMessage`、父会话与兄弟分支辅助函数。
- `ui/src/components/MessageBubble.tsx`、`ChatPane.tsx`：消息上的分支操作与传参。
- `ui/src/components/SessionBranchChip.tsx`、`BranchChip.tsx`：顶部“分支自”与分支切换。
- `ui/e2e/fake-agent.mjs`：模拟分叉、加载前缀与父会话元数据。

## 方案要点

- sidecar 在复制会话后按边界消息的行 id 删除之后的消息，并保证边界消息保留（FR-001、FR-002）。
- 分叉前校验消息存在且属于源会话，不存在返回资源不存在（FR-003）。
- 复制完成后写入父会话 id，会话元数据仅在存在父会话时序列化该字段（FR-004）。
- 前端从消息更新里采集消息 id，只在用户或助手消息上显示分支按钮（FR-001）。
- 分叉成功后重新拉取会话列表、重命名新分支并打开（FR-005、FR-008）。
- 流式或存在活动运行时直接返回，不调用接口（FR-006）。
- 未选方案：客户端按时间戳裁剪历史；同一秒消息无法精确排序，会丢或多保留消息。

## 宪法检查

- [x] I. 规格先行：分叉边界、父分支展示与切换行为已写入 PRODUCT。
- [x] II. 验证门禁：sidecar 内联测试、前端状态与组件测试、端到端用例覆盖。
- [x] III. 安全边界：消息 id 校验归属，不复制越权数据。
- [x] IV. 补丁与依赖：以单个小补丁交付，不新增依赖。
- [x] V. 许可证与来源：上游 ACP 能力之上做最小补丁，未复制外部代码。
- [x] VI. 界面与文案：分支按钮与提示走 `t()`，中英文成对。
- [x] VII. 简单优先与可回滚：不做合并与跨区分支；移除补丁与按钮即回退。

**结论**：无违反。

## 风险

- 同一秒消息依赖行 id 排序，数据库迁移或行 id 变化会影响边界判断。
- 分叉大量历史可能带来复制开销。
- 流式与活动运行的判定若不完整，可能复制未完成回合。

## 测试

- sidecar 内联测试：边界保留、同秒排序、消息存在性（FR-001 至 FR-003）。
- `ui/src/acp/transcript.test.ts`：消息 id 采集（FR-001）。
- `ui/src/acp/connection.test.ts`：分叉请求参数（FR-001）。
- `ui/src/state/branch.test.ts` 或等价测试：分叉调用、流式禁用、父/兄弟辅助函数（FR-004 至 FR-006）。
- `MessageBubble.test.tsx`、`ChatPane.test.tsx`、`SessionBranchChip.test.tsx`：按钮与切换（FR-005）。
- `ui/e2e/branch.spec.ts`：端到端分叉与切回（SC-002）。

## 回滚

- 移除分支按钮与顶部芯片即可隐藏功能，sidecar 补丁可保留但不再被调用。
- 移除 `0047-session-fork-branch.patch` 并重建 sidecar，即回到无父会话字段的行为。
- 已创建的分支会话保留为普通会话，不影响读取。

## 复杂度跟踪

无。
