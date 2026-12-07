# 会话结构化提问（Elicitation）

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

## 验收标准

- goose 发出 `elicitation/create` 时显示对话框。
- 提交后 goose 收到 `{ action: "accept", content }`。
- 拒绝/取消正确回传，界面关闭。
- 不支持的字段类型显示提示且不崩溃；提交按钮禁用。
- 非当前会话的请求不丢失。

## 不变量

- 未注册处理器时默认返回 `cancel`，绝不挂起请求。
- 连接断开时所有待处理请求以 `cancel` 结束。
- 同一会话的请求按到达顺序展示。
