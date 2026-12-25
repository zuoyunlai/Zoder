---
name: companion
description: 当需要给用户展示可视化选项、布局草图、并排方案或可点击原型时使用。
---

在项目根目录写 `.zoder/companion/screen.html`，Zoder 会在聊天区的沙箱 iframe 中显示它。

- 可以直接写 HTML 片段；需要完整页面时也可以写整份 HTML。
- 每个可选项加 `data-choice="值"`，并给出可读文本。用户点击后，事件会追加到 `.zoder/companion/events.jsonl`。
- 只使用内联 CSS/JS，不要依赖外部网络资源。
- 页面加载后等待用户点击；不要在同一轮里继续实现。
- 下一轮先读 `.zoder/companion/events.jsonl`，根据 `choice` 和 `label` 继续。
