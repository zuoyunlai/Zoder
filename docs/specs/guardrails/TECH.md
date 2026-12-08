# 上下文与成本护栏 — Tech

- 关联 `PRODUCT.md`：`docs/specs/guardrails/PRODUCT.md`

## 现状代码

- `ui/src/contextUsage.ts`：上下文百分比与 40%/60% 分区；新增 `contextPercent`。
- `ui/src/guardrails.ts`：纯函数 `evaluateGuardrails`，输出上下文/会话预算/单轮预算告警。
- `ui/src/components/GuardrailBanner.tsx`：聊天上方的可操作护栏。
- `ui/src/preferences.ts`：护栏开关、会话预算、单轮预算的版本化设置。
- `ui/src/components/settings/ChatSettings.tsx`：护栏设置 UI。
- `ui/src/App.tsx`：读取 usage/预算、计算告警、维护关闭状态并渲染护栏。

## 方案要点

- `contextPercent` 复用状态栏的计算；`evaluateGuardrails` 只在前端运行。
- 上下文达到 60% 产生 `context-critical`；会话/单轮成本达到预算产生对应告警，1.5 倍升级为 critical。
- 预算为 `null` 或 0 时不判断；`costKnown=false` 时成本传 `null`，不触发预算告警。
- 关闭键由会话、告警类型和上下文 10% 区间组成；切换会话或跨区间后重新出现。
- 「压缩上下文」使用 `appendCommand` 追加 `/compact`，保留已有草稿；不自动发送。

## 宪法检查

- [x] I. 规格先行：本规格记录用户可见行为。
- [x] II. 验证门禁：纯函数、组件、设置、状态栏与 i18n 测试覆盖；全量 UI 测试与构建通过。
- [x] III. 安全边界：不写文件、不执行命令、不读取密钥；只在工作区会话内计算。
- [x] IV. 补丁与依赖：无后端命令、无新增依赖。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：护栏与设置文案走 `t()`，中英文同时补齐。
- [x] VII. 简单优先与可回滚：纯函数 + 现有 usage；移除护栏渲染与设置即可回滚。

**结论**：无违反。

## 风险

- 成本可能来自估算或部分调用缺失；预算判断在 `costKnown=false` 时直接跳过。
- 40%/60% 是现有阈值；如果模型上下文策略变化，需要同步调整。
- 护栏可能在长会话中反复出现；关闭键包含上下文 10% 区间以降低噪音。
- 预算以 USD 展示，非美元用户需要自行换算。

## 测试

- `ui/src/guardrails.test.ts`：上下文、会话预算、单轮预算、禁用、未知成本、自定义阈值。
- `ui/src/components/GuardrailBanner.test.tsx`：三类告警、动作、关闭、空列表。
- `ui/src/preferences.test.ts`：护栏开关与预算持久化/清空。
- `ui/src/components/settings/ChatSettings.test.tsx`：预算输入与开关。
- `ui/src/contextUsage.test.ts`、`ui/src/components/StatusBar.test.tsx`：百分比计算与状态栏回归。
- `ui/src/i18n.test.ts`：新增文案有英文翻译。

## 回滚

- 移除 `App` 中的 `GuardrailBanner` 渲染与 `ChatSettings` 的护栏设置即可；设置项保留但不再生效，无持久化数据需要迁移。

## 复杂度跟踪

无。
