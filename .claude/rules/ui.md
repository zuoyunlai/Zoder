---
paths:
  - "ui/src/**"
---

# UI 规则

## 状态

- 所有全局状态在 `ui/src/state/store.ts` 的 Zustand store 里；组件不要自建跨组件状态。
- 新增 action 时同步补 `ui/src/state/*.test.ts`，异步路径要覆盖失败分支。
- 会话切换、审批、排队消息都依赖 store 的派生选择器；改 selector 前先看对应测试。

## 文案与 i18n

- 用户可见字符串一律走 `ui/src/i18n.ts` 的 `t("中文原文")`，不要直接写英文或拼接。
- 中英文必须同时加；`ui/src/i18n.test.ts` 会扫描 `.ts/.tsx` 源文件发现漏译。
- 工具输出、模型回复、用户内容保持原文，不翻译。

## 测试

- 测试文件与源码同目录，命名 `*.test.ts(x)`。
- 交互路径用 Testing Library 渲染并断言可见文本 / 角色，不要只测纯函数。
- 涉及 Tauri `invoke` 的组件，在测试里 mock `@tauri-apps/api/core`。
- e2e 在 `ui/e2e/`，使用本机 Chrome（`channel: "chrome"`）。

## 样式

- 主题变量优先；不要在组件里写死颜色值。
- 亮色 / 暗色 / 跟随系统三种主题都要能看；新增颜色先看 `ui/src/theme/`。
- 布局宽度、字号等用户偏好从设置读取，不要硬编码。
