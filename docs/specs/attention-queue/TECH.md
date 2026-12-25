# 注意力队列 — 技术说明

## 现状代码

- `ui/src/state/attention.ts`：条目模型与纯函数（`addAttentionItem`、`pruneAttentionItems` 上限 100、`markRead`、`removeAttentionForSession`、`unreadAttentionCount`、`attentionKindsBySession`），以及 `localStorage` 持久化（`zoder.attention`）。
- `ui/src/state/store.ts`：`pendingPermissions` 数组保存跨会话权限请求（含 `attentionId` 与 `resolve`）；`attentionItems` 为模块级状态并投影到 store；会话切换不取消请求，`syncPermissions` 只投影当前会话；断线/关闭统一取消；运行结束移除对应条目。
- `ui/src/components/AttentionCenter.tsx`：通知中心列表、已读/全部已读、跳转会话。
- `ui/src/components/SessionList.tsx`：会话行未读标记与数量。
- `ui/src/App.tsx`：注意力中心开关（特性开关 `AttentionCenter`）、系统通知（`invoke("notify_turn_done")`，仅桌面端与窗口失焦时）。
- 测试：`ui/src/state/attention.test.ts`、`ui/src/state/permission.test.ts`、`ui/src/components/AttentionCenter.test.tsx`、`ui/e2e/attention.spec.ts`。

## 方案要点

- 权限请求到达时立即入队并生成注意力条目；resolve 只从队列移除对应项。
- 当前会话变化只改变投影，不影响队列顺序；同一请求重复到达按 `attentionId` 去重。
- 完成/错误条目按「会话 + 类型 + 未读」去重，避免重复提醒。
- 系统通知通过 `notifiedAttention` 集合与 `attentionBootAt` 保证「每条一次、历史不补发、聚焦时不发」。
- 持久化只存非瞬态数据；待审批条目不进入 `localStorage`。

## 风险

- 断线重连时审批请求由 Zoder 桥保持 sidecar 连接后经上游 `resend_pending_tool_permissions` 重放（2026-12-25 起不再用补丁 0008；见 `acp_bridge.rs::relay_sidecar` 的 linger 逻辑）；若重放与本地队列同时存在，需要按请求标识去重。
- 系统通知依赖桌面命令；浏览器模式下静默跳过。
- 通知策略依赖窗口焦点，WebView 层失焦检测在个别平台上可能滞后。

## 测试

- 纯函数：入队/去重/裁剪/已读/按会话移除。
- store：跨会话保留、投影、解决、断线清理、结束清理。
- 组件：列表渲染、已读操作、跳转回调。
- e2e：后台完成通知、后台失败通知、后台审批不丢失、重载后不恢复已结束请求。

## 回滚

关闭特性开关 `AttentionCenter` 隐藏通知中心与未读入口；权限请求仍按原逻辑排队，不影响正确性。如需完全回退，移除通知副作用即可。

## 宪法检查

- [x] I. 规格先行：PRODUCT 已记录跨会话审批、通知与持久化行为。
- [x] II. 验证门禁：`attention.test.ts`、`permission.test.ts`、`AttentionCenter.test.tsx`、`ui/e2e/attention.spec.ts` 覆盖；presubmit 通过。
- [x] III. 安全边界：条目只存会话标识与摘要，不存密钥；权限请求最终必须 resolve；断线统一取消。
- [x] IV. 补丁与依赖：不再依赖 goose 审批重放补丁（0008 已于 2026-12-25 删除，改由桥层 linger 实现）；未新增依赖。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：通知与审批文案走 `t()`；键盘导航与无障碍标签已覆盖。
- [x] VII. 简单优先与可回滚：纯函数模型 + `localStorage`；关闭 `AttentionCenter` 即可回滚。

**结论**：无违反。

## 复杂度跟踪

无。

## 剩余工作

无。elicitation 待处理项与审批一样作为瞬态条目进入注意力中心，按会话分组可折叠；解决后条目移除且不持久化。
