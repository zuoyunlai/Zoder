# Companion 接入右侧预览栏（2026-12-09）

## 意图

可视化 companion 目前只在聊天区渲染，屏幕空间小，和文件/浏览器/变更预览分处两地。把同一块屏幕接进右侧 dock，让用户用预览栏看大图。

## 目标

- RightDock 新增 `companion` 模式（“可视化”），全尺寸渲染现有 `CompanionPanel`。
- 复用现有选择事件链路：点击 `[data-choice]` → `events.jsonl` → “发送给智能体”。
- 聊天区的 companion 面板保留，作为默认/回退入口。
- 不改 Rust，不改 companion 文件约定。

## 非目标

- 不自动抢占右栏；用户从 dock 标签或“从这里开始”手动进入。
- 不把 companion 塞进浏览器标签（那需要 Rust 预览服务注入桥）。
- 不改事件格式或发送逻辑。

## 设计

- `RightMode` 增加 `"companion"`；`MODE_ICONS` 用 `Sparkles`。
- `RightDock` 增加 `onSend` 与 `revision` 所需数据：`onSend` 从 App 传入，`revision` 沿用 `items.length`。
- `companion` 模式渲染 `<CompanionPanel workspace={workspace} revision={revision} onSend={onSend} />`，外层给全高滚动容器。
- “从这里开始”增加“可视化”入口，描述“智能体推送的可视化选项”。
- i18n 增加“可视化”及描述；中英文成对。
- 测试：RightDock 切到 companion 模式时渲染面板；无 screen.html 时显示空态（CompanionPanel 返回 null，dock 显示提示）。

## 验证

- `npm --prefix ui test -- --run`（含新增 RightDock 交互测试）
- `npm --prefix ui run build`
- `scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`
