# 上下文 chips — 技术说明

## 现状代码

- `ui/src/contextChips.ts`：`directoryListing`（目录清单，200 项上限）、`truncateMentionText`（512 KB）、`selectionContext`（`path:line` 命名与 32 KB 截断）。
- `ui/src/attachments.ts`：`PromptAttachment`（image/text）、`textAttachment`、`promptContent`（文本 + `resource` / `image` 块）、token 估算与阈值。
- `ui/src/App.tsx`：`searchMentions`（`search_workspace_entries` + 符号搜索 + `listAgentMentions`）、`attachMention`（目录清单/文件读取/截断）、`attachFileSelection`（选区 → `textAttachment`）、`composerRef`。
- `ui/src/components/Composer.tsx`：`@` 菜单与提及插入、附件 chip 渲染（打开/删除/token）、`Backspace` 删除最后一个附件、`addAttachments` 命令式入口。
- `ui/src/components/FilePreview.tsx`：阅读视图（`data-line`）与编辑器中的选区捕获，工具栏「添加选区」。
- `ui/src/components/RightPanel.tsx`：把文件查看器的选区回调带路径传给 App。
- 测试：`contextChips.test.ts`、`attachments.test.ts`、`Composer.test.tsx`、`FilePreview.test.tsx`、`ChatPane.test.tsx`。

## 方案要点

- `@` 查询并行合并文件、符号与 agent；agent 只匹配名称/描述/mention，最多 20 条。
- 提及选择后调用 `attachMention` 读取内容；二进制/非文本文件不生成附件。
- 附件在发送时由 `promptContent` 转成 ACP 内容块：文本附件 → `resource`（`zoder://attachment/<name>`），图片 → `image`。
- 选区行号来源：阅读视图优先用 `[data-line]`，否则按容器文本偏移计算；编辑器按 `selectionStart/End` 与换行计数。
- Composer 通过 `forwardRef` 暴露 `addAttachments`，供文件查看器注入选区 chip；会话切换时 ChatPane 以 `key` 重建，chip 随会话清空。

## 风险

- 大文件/目录会显著增加上下文；已有截断与清单上限，但仍需用户注意 token 估算。
- 符号搜索在大仓库可能变慢（参见 `workspace-symbols` 规格）。
- 选区行号在自动换行/制表符场景下按逻辑行计算，与视觉行可能不同。
- agent mention 的实际解析取决于 goose 版本与 sidecar 能力。

## 测试

- 纯函数：目录清单上限、mention 截断、选区命名与截断。
- Composer：`@` 搜索/插入、附件 chip 删除与打开、`Backspace`、命令式注入。
- FilePreview：编辑器选区行号、阅读视图选区、无选区时隐藏按钮。
- 附件：内容块形态、token 估算、图片与文本大小限制。

## 回滚

- 关闭 `ContextChips` 特性开关后隐藏 chips，输入框回退为纯文本 `@path`；已发送的历史消息不受影响。

## 宪法检查

- [x] I. 规格先行：PRODUCT 已记录 `@` 引用、chip、截断与选区行为。
- [x] II. 验证门禁：`contextChips.test.ts`、`attachments.test.ts`、`Composer.test.tsx`、`FilePreview.test.tsx`、`ChatPane.test.tsx` 覆盖；同名附件去重已有用例。
- [x] III. 安全边界：引用使用工作区相对路径，不读取工作区外文件；截断上限强制执行。
- [x] IV. 补丁与依赖：未新增依赖；符号搜索复用 `workspace-symbols` 能力。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：chip 文案走 `t()`；删除、打开与键盘操作已覆盖。
- [x] VII. 简单优先与可回滚：关闭 `ContextChips` 即隐藏 `@` 菜单与 chip 条；无投机抽象。

**结论**：无违反。

## 复杂度跟踪

无。

## 剩余工作

无。目录 chip 可展开预览文件数；Markdown 预览的选区通过块级 `data-line` 映射回源文件行号。
