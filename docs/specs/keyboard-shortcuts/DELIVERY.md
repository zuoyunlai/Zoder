# Keyboard Shortcuts — Delivery Note (T019)

Branch: `feat/external-backend`
Date: 2026-12-15
Status: 部分完成 — 配置与自动测试覆盖已记录；真机 WebView2 逐项验证与输入法/键盘布局手工矩阵未执行，T019 保持未勾。

---

## a. `browserAcceleratorKeys: false`

- **Location**: `apps/desktop/src-tauri/tauri.conf.json:17`（`app.windows[0]` 主窗口配置，随 T007 加入）
- **Meaning**: Tauri 2 的主窗口字段，Windows 下映射到 WebView2 的 `ICoreWebView2Settings3::AreBrowserAcceleratorKeysEnabled`，关闭 WebView2 的浏览器加速键处理，使按键事件交给应用自身的 `ShortcutProvider` 分发器。
- **Reason**: 否则 WebView2 会在应用之前拦截浏览器组合键（如 `Ctrl+F`、`Ctrl+P`、`Ctrl+R`、缩放、DevTools 等），默认绑定中的 `Ctrl+F` 等无法到达应用分发器。
- **Verification status**:
  - 配置存在且 `tauri.conf.json` 可被 JSON 解析（T007）。
  - **模拟环境（jsdom）**：`ui/src/shortcuts/appDefaultBindings.test.tsx` 逐条断言已接入的默认绑定进入分发器且只触发一次（T007）；`ui/src/components/ChatPane.test.tsx` 通过 `ShortcutProvider` + `chat` scope 覆盖 `Ctrl+F`（T008）。
  - **浏览器模式 e2e（Playwright Chromium）**：`ui/e2e/shortcuts.spec.ts` 覆盖 `Ctrl+,` 设置与 Escape 关闭、`Ctrl+K` 双向切换命令面板、叠层 Escape 只关顶层、`Ctrl+N` 新建会话、`Ctrl+J` 浏览器子集提示、命令面板覆盖输入框后保留文本、焦点离开输入框时 Escape 停止生成；该文件未覆盖终端标签切换。
  - **真实桌面 WebView2**：**未执行**。自动化浏览器 e2e 不能验证 Tauri WebView2 的加速键层；T007/T008 报告均明确 AC-002 的逐键真机验证依赖真实桌面构建，当前没有真机验证记录。

---

## b. WebView2 Reserved Key Combos

WebView2（Windows 上的 Edge 引擎）在未关闭浏览器加速键时会消费以下组合。当前主窗口已设置 `browserAcceleratorKeys: false`，按 Tauri 2 映射应关闭这类浏览器加速键；但除配置本身外，逐项是否真正到达应用仍需真实桌面 WebView2 验证，目前没有该验证记录。

| Combo                | 未关闭加速键时的 WebView2 行为 | 应用当前状态与验证情况 |
|----------------------|--------------------------------|------------------------|
| `Ctrl+F`             | WebView2 内置查找             | 默认绑定为 `chat.find`（`chat` scope，`ChatPane` 注册）。jsdom 单测覆盖经分发器打开查找框，含输入框聚焦与 `allowInInput`；**真实 WebView2 未验证**，不得引用为真机通过。 |
| `Ctrl+P`             | 打印                           | 默认绑定表未使用；T007 分发器测试断言不会触发应用动作且不 `preventDefault`。 |
| `Ctrl+R`             | 刷新                           | 默认绑定表未使用；未做真机 WebView2 验证。 |
| `Ctrl+Plus/Minus/0`  | 缩放                           | 默认绑定表未使用；未做真机 WebView2 验证。 |
| `F12` / `Ctrl+Shift+I` | 开发者工具                   | 默认绑定表未使用；未做真机 WebView2 验证。 |
| `Ctrl+N` / `Ctrl+J` / `Ctrl+Shift+T` / `Ctrl+Shift+W` | 可能受 WebView2/系统加速键影响 | 默认绑定表已定义对应应用动作；TECH.md:119-120 要求逐项真机确认，**当前未完成真机确认**。jsdom/浏览器 e2e 不能证明 WebView2 层不拦截。 |

**Mitigation**:
- 默认表不把 `Ctrl+P`、`Ctrl+R`、缩放、DevTools 组合分配给应用动作；`Ctrl+F` 由 `browserAcceleratorKeys: false` 与 `chat.find` 共同承接，但真机结论仍待补。
- 若某个组合在真实 WebView2 中仍被拦截，按 TECH.md:119-120 更换默认绑定或使用逐键覆盖，不能以“后续再验证”作为已通过结论。
- 用户自定义绑定到 WebView2/系统保留组合时可能被拦截，应用无响应属于已知限制；OS 级组合（如 `Alt+F4`）不在控制范围。

---

## c. IME / Keyboard Layout Manual Verification Matrix

输入法与非标准键盘布局可能影响按键归一化。以下矩阵尚未执行：当前环境没有真实桌面 WebView2，且 Playwright/jsdom 无法模拟系统输入法或布局切换。这里不填写推测结果，待真机手工验证后补齐并归档。

| IME / Layout          | Test Scenario                        | Expected                                | Actual   | Notes |
|-----------------------|--------------------------------------|-----------------------------------------|----------|-------|
| Chinese Pinyin (MS)   | Ctrl+K to open command palette       | Palette opens, input focused            | 未执行   | 需真机 WebView2 + 系统输入法 |
| Chinese Pinyin (MS)   | Record new shortcut (Ctrl+Shift+X)   | Recording succeeds, shows Ctrl+Shift+X  | 未执行   | 需真机 WebView2 + 系统输入法 |
| Japanese Romaji       | Ctrl+N to create new session         | New session created                     | 未执行   | 需真机 WebView2 + 系统输入法 |
| Korean Dubeolsik      | Ctrl+, to open settings              | Settings open                           | 未执行   | 需真机 WebView2 + 系统输入法 |
| German QWERTZ         | Ctrl+Z (undo)                        | Not bound, not intercepted              | 未执行   | 需真实布局或系统布局切换 |
| French AZERTY         | Ctrl+A (select all)                  | Not bound, not intercepted              | 未执行   | 需真实布局或系统布局切换 |

**Note**: 该矩阵必须由真机桌面应用手工验证后填写；当前未验证，因此 T019 保持未勾。

---

## d. 本次可运行命令记录（2026-12-15）

- `npm --prefix ui test -- --run`：205 files / 1821 tests passed，exit 0。
- `npm --prefix ui run build`：exit 0（`tsc -b` + `vite build`；存在既有的 chunk size / dynamic import 警告）。
- `scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`：`presubmit passed`，exit 0（20 个步骤；Rust 720 passed / 0 failed / 5 ignored，UI 205 files / 1821 tests passed）。
- 完整 `scripts/presubmit.ps1`：提交前按项目门禁运行；最终结论以该次完整 presubmit 输出为准，不在交付说明中预填。
