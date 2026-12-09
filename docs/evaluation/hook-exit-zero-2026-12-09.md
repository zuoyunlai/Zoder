# Hook 退出码与纯文本上下文评测记录

- 日期：2026-12-09
- 变更：`patches/goose/0072-claude-hook-exit-zero-and-plain-context.patch`
- 影响面：goose hook 判定与 `additionalContext` 注入（模型可见）

## 变更摘要

- 退出码 0 但 stdout 非 UTF-8 时，hook 视为允许，不再按失败处理。
- `UserPromptSubmit` / `SessionStart` 的纯文本 stdout 作为附加上下文注入。
- 其他事件的纯文本 stdout 仍不进入模型上下文。

## 验证

在 `.build/goose`（已应用全部补丁）执行：

```powershell
cargo test -p goose --lib -- plain_stdout_is_context_for_prompt_and_session_start_only
cargo test -p goose --lib -- exit_zero_without_a_decision_allows_even_under_block
```

结果：

- `plain_stdout_is_context_for_prompt_and_session_start_only`：通过。
- `exit_zero_without_a_decision_allows_even_under_block`：测试标记为 `#[cfg(unix)]`，当前 Windows 环境不执行；Unix CI 会覆盖。
- `scripts/test-goose-patches.ps1` 已把两个过滤条件加入回归集。

## 未做 provider 评测的原因

这是 hook 边界语义修复：只改变“什么算允许”和“哪些事件的纯文本 stdout 可进入上下文”，不改变提示词内容或工具 schema。用针对性单元测试即可覆盖；没有可复现的 provider 行为差异需要评测。若后续发现模型上下文被意外注入，再补 provider 级评测。

## 结论

保留变更；纯文本上下文仅限两个事件，其他事件仍只接受 JSON `additionalContext`。
