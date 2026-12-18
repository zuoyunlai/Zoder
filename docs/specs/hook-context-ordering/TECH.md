# Hook 上下文与工具调用配对保护 — Tech

- 关联 `PRODUCT.md`：`docs/specs/hook-context-ordering/PRODUCT.md`

## 现状代码

- `crates/goose/src/agents/session_hooks.rs`：`emit_session_resume` 在客户端加载会话后追加 SessionStart resume 的 `additionalContext` 消息；未检查是否存在待确认工具调用。
- `crates/goose/src/acp/server/load_session.rs`：加载会话时先启动或重放等待确认的工具状态机，再调用 `emit_session_resume`。
- `crates/oi-kit-provider-types/src/formats/openai.rs`：`format_messages_with_options` 按存储顺序输出消息，仅合并带相同 reasoning 的拆分 tool_calls，不处理夹在 tool_calls 与 tool 结果之间的用户消息。
- 以上均为 `.build/goose` 的 pinned tag + `patches/goose/*.patch` 工作副本。

## 方案要点

- 在 `emit_session_resume` 中复用 `pending_tool_confirmations` 与 `has_unapplied_tool_confirmation_response` 判断 active turn 是否有未完成确认；存在时直接返回，不触发也不注入 resume hook 上下文（FR-001）。
- 在 OpenAI 格式化器新增重排步骤：遇到带 `tool_calls` 的 assistant 消息后，向后扫描直到其所有 `tool_call_id` 的工具结果都出现；期间遇到的用户消息暂存，待全部结果收集后移动到最后一个结果消息之后，同步维护 `tool_images` 标记位；扫描遇到其他角色或无关工具结果即停止（FR-002）。
- 重排放在 `merge_split_tool_call_messages` 之前，使后续合并且 `defer_tool_images` 看到的仍是合法顺序；不修改会话历史本身（FR-003）。
- 未选方案：只在恢复时不注入（无法修复已经落盘的历史会话）；只在格式化器重排（其他使用原生消息格式的 provider 仍可能被污染）。

## 宪法检查

- [x] I. 规格先行：恢复保护与格式重排行为已写入 PRODUCT。
- [x] II. 验证门禁：补丁内单元测试与集成测试覆盖，presubmit 校验补丁可应用。
- [x] III. 安全边界：未放宽 hook 权限、路径或工具审批逻辑。
- [x] IV. 补丁与依赖：仅新增最小补丁，无新依赖。
- [x] V. 许可证与来源：未复制外部源码。
- [x] VI. 界面与文案：不新增界面文案。
- [x] VII. 简单优先与可回滚：两处小改动，移除补丁重建 sidecar 即可回滚。

**结论**：无违反。

## 风险

- 重排仅移动等待结果期间遇到的用户消息；若历史本身缺少工具结果则保持原样。
- 跳过 resume hook 意味着等待确认期间该 hook 的副作用延后到确认完成后的下次正常恢复。

## 测试

- `session_hooks` 相关集成测试：待确认时 `emit_session_resume` 不注入上下文；确认完成后再恢复能正常注入（FR-001、FR-003、AC-001）。
- `openai.rs` 单元测试：夹入的 hook 消息被移到工具结果之后；已配对历史保持顺序（FR-002、FR-003、AC-002、AC-003）。

## 回滚

- 删除 `patches/goose/0074-hook-context-tool-pairing.patch` 并重跑 `scripts/build-goose.ps1` 重建 sidecar。

## 复杂度跟踪

无。
