# 命令 handoff — Tech

- 关联 `PRODUCT.md`：`docs/specs/command-handoffs/PRODUCT.md`

## 现状代码

- `ui/src/components/CommandPalette.tsx`：`Command` 接口与 `run()`；新增 `CommandHandoff` 与 `onCommandRun`。
- `ui/src/components/HandoffBar.tsx`：展示“已完成 / 接下来”操作条。
- `ui/src/App.tsx`：`handoff` 状态、`runHandoff`、命令的 `handoffs` 声明与渲染位置。
- `ui/src/i18n.ts`：“接下来”“已完成：{title}”等文案。

## 方案要点

- `CommandHandoff` 支持两种动作：`commandId` 运行另一个面板命令；`prompt` 填入当前草稿，`send: true` 直接发送。
- `CommandPalette` 执行命令后调用 `onCommandRun`；App 根据 `command.handoffs` 设置或清除操作条。
- `runHandoff` 在当前 `paletteCommands` 中按 id 查找目标；找不到时只关闭操作条。
- prompt handoff 通过 `setDrafts` 写入当前会话；只读或无会话时直接返回。
- `HandoffBar` 渲染在 `ChatPane` 上方；`useEffect([currentId])` 在会话切换时清除。
- 未新增依赖；状态不持久化。

## 宪法检查

- [x] I. 规格先行：本规格已记录用户可见行为。
- [x] II. 验证门禁：`HandoffBar.test.tsx`、`CommandPalette.test.tsx`、`i18n.test.ts` 覆盖；浏览器手工验证通过。
- [x] III. 安全边界：不执行 shell、不写文件；只读模式禁止 prompt handoff 写入。
- [x] IV. 补丁与依赖：无 goose 补丁，无新增依赖。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：新增文案走 `t()`，中英文同时补齐。
- [x] VII. 简单优先与可回滚：内存状态 + 可选字段；移除声明即可回滚。

**结论**：无违反。

## 风险

- 命令数组每次渲染重建，`runHandoff` 使用当前闭包；目标命令在执行时可能因会话变化而不存在，此时只关闭操作条。
- prompt handoff 依赖当前会话草稿；切换会话会清除操作条，避免写错会话。
- 首版只覆盖命令面板，斜杠命令/配方没有 handoff。

## 测试

- `HandoffBar.test.tsx`：展示、执行、关闭、空列表。
- `CommandPalette.test.tsx`：执行命令后通知 `onCommandRun`。
- `i18n.test.ts`：新增文案有英文翻译。
- 浏览器手工验证：Ctrl+K → 切换到中文 → 操作条出现 → 点击 Switch to English → 语言切换并出现反向 handoff → 关闭。

## 回滚

- 移除命令上的 `handoffs` 字段与 App 的 `onCommandRun` / `HandoffBar` 渲染即可；无持久化数据需要清理。

## 复杂度跟踪

无。
