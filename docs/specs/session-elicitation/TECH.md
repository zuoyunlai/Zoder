# 会话结构化提问（Elicitation）— 技术说明

## 现状代码

- `ui/src/acp/connection.ts`：`initialize` 声明 `elicitation: { form: {} }`；`clientHandler.createElicitation` 转发到注册的处理器；`onElicitationRequest` 暴露注册入口；默认处理器返回 `{ action: "cancel" }`。
- `ui/src/state/store.ts`：`pendingElicitations` 队列（sessionId + request + resolve）；`syncElicitation` 把当前会话的请求投影到 `elicitation` 状态；`answerElicitation` / `declineElicitation` / `cancelElicitation` 解决 Promise；断线时统一取消。
- `ui/src/components/ElicitationDialog.tsx`：按 `requestedSchema` 渲染字段并收集值。
- `ui/src/App.tsx`：渲染对话框并接入 store 动作。
- 测试替身：`ui/e2e/fake-agent.mjs` 在提示词含 `ask` 时发送表单；`ui/e2e/elicitation.spec.ts` 覆盖提交与拒绝。

## 方案要点

- 请求在客户端以 Promise 形式挂起，store 保存 resolve；UI 应答即完成。
- 会话与请求的归属用 `request.sessionId`；请求域（无 sessionId）按当前会话展示。
- 字段渲染只信任 `type` 与已知字段，其他一律按不支持处理。

## 风险

- schema 覆盖不足：goose 未来增加字段类型时需要补充渲染与校验。
- 并发多个请求时依赖队列顺序；同一时刻只展示一个。
- goose 的触发条件变化（哪些工具会 elicitation）不由客户端控制。

## 测试

- 连接层：能力声明、处理器转发、默认取消。
- store：当前会话展示与应答、跨会话排队、拒绝。
- 对话框：字段渲染、必填校验、不支持类型、url 模式。
- e2e：accept + content、decline。

## 回滚

移除 `elicitation` 能力声明即可回到旧行为（goose 直接取消）；store 与对话框代码保留但不会被触发。

## 宪法检查

- [x] I. 规格先行：PRODUCT 已记录字段类型、排队、拒绝与取消行为。
- [x] II. 验证门禁：连接层、store、对话框与 e2e 均有测试覆盖。
- [x] III. 安全边界：未注册处理器默认 `cancel`；断线统一 `cancel`；答案不持久化。
- [x] IV. 补丁与依赖：未新增 goose 补丁；复用 ACP `elicitation` 能力。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：表单文案走 `t()`；必填与不支持类型有明确提示。
- [x] VII. 简单优先与可回滚：移除 `elicitation` 能力声明即可回到旧行为。

**结论**：无违反。

## 复杂度跟踪

无。

## 剩余工作

- 更多字段类型（多行文本、日期格式）与更细的校验提示。
- 把非当前会话的请求接入注意力中心（当前只在切换后展示）。
