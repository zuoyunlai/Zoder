# 会话结构化提问（Elicitation）

- ID：`session-elicitation`
- 状态：已实现
- 关联计划：无（实施记录见 `.superpowers/sdd/`）
- 关联任务：`docs/specs/session-elicitation/TASKS.md`（可选）

## 目标

goose 在工具执行中需要用户补充信息时，Zoder 显示表单并提交答案，而不是让请求被取消。

- 支持字段类型：string（含 enum / oneOf 单选）、boolean、number / integer、数组多选（string enum）。
- 必填字段未填写时不能提交。
- 多个请求排队；非当前会话的请求保留，切换到该会话时显示。
- 用户可以「拒绝」「取消」，行为分别回传 `decline` / `cancel`。

## 非目标

- 在 Zoder 内完成 URL 模式授权（`mode: "url"` 只提示不支持）。
- 嵌套对象、文件上传等复杂 schema。
- 重启后的请求持久化（进程内队列，断线统一取消）。

## 功能需求

- **FR-001**：必须支持 string（含 enum / oneOf）、boolean、number / integer、数组多选四类字段。
- **FR-002**：必填字段未填写时，提交按钮必须禁用或提交被拒绝。
- **FR-003**：多个 elicitation 请求必须排队；非当前会话的请求必须保留，切换后显示。
- **FR-004**：用户拒绝或取消时，必须分别回传 `decline` / `cancel`。
- **NFR-001**：未注册处理器时默认返回 `cancel`；连接断开时所有待处理请求以 `cancel` 结束，绝不挂起。
- **NFR-002**：同一会话的请求必须按到达顺序展示。

## 验收标准

- **AC-001**（FR-001）：goose 发出 `elicitation/create` 时显示对话框。
- **AC-002**（FR-001, FR-002, FR-004）：提交后 goose 收到 `{ action: "accept", content }`。
- **AC-003**（FR-004）：拒绝/取消正确回传，界面关闭。
- **AC-004**（FR-001）：不支持的字段类型显示提示且不崩溃；提交按钮禁用。
- **AC-005**（FR-003, NFR-002）：非当前会话的请求不丢失，切换后按顺序展示。
- **AC-006**（NFR-001）：连接断开时所有待处理请求以 `cancel` 结束。

## 成功标准

- **SC-001**：elicitation 请求悬挂数为 0；所有请求最终 accept/decline/cancel。
- **SC-002**：支持的 4 类字段全部有渲染与校验测试。
- **SC-003**：e2e 覆盖 accept 与 decline 共 2 条路径。

## 不变量

- 未注册处理器时默认返回 `cancel`，绝不挂起请求。
- 连接断开时所有待处理请求以 `cancel` 结束。
- 同一会话的请求按到达顺序展示。

## 假设

- goose 的 elicitation schema 不会在客户端未知的情况下发送嵌套对象或文件。
- URL 模式授权不在首版范围；遇到时明确提示不支持。
