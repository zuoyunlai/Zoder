# 会话标题语言 — Tech

- 关联 `PRODUCT.md`：`docs/specs/session-title-language/PRODUCT.md`

## 现状代码

- `apps/desktop/src-tauri/prompts/session_name.md`：Zoder 内置的会话标题提示词；改动前只要求英文短标题示例，现包含语言规则、标识符保留规则、中英文长度规则与中英文示例。
- `apps/desktop/src-tauri/src/engine_settings.rs`：将 `session_name.md` 注册进“设置 → 提示词”，默认内容来自 `include_str!("../prompts/session_name.md")`。
- `.build/goose/crates/goose/src/session/session_naming.rs` 与 `session_manager.rs`：goose 在前 3 条用户可见消息内异步调用一次性模型补全生成标题，随后截断并提取短标题。
- `.build/goose/crates/goose/src/prompt_template.rs`：如果存在 `Block/goose/config/prompts/session_name.md`，优先读取用户覆盖；否则使用内置提示词。
- `ui/src/components/SessionList.tsx`：显示 `session.title`，为空时回退到 `sessionId`；不参与标题生成或翻译。

## 方案要点

- 只改内置 `apps/desktop/src-tauri/prompts/session_name.md`：新增语言规则（跟随用户消息主要语言，不从界面语言、工具输出、代码路径或提示词示例判断）、技术标识符保留规则、中英文长度规则与中英文示例；保留既有“标题描述工作主题而非机械动作”的规则（FR-001 至 FR-003）。
- 不修改 goose 代码或补丁：语言由模型遵循提示词完成，沿用现有一次性调用，不增加调用次数（NFR-001）。
- 未选方案：由界面翻译英文标题，需要额外模型调用且会与重命名、搜索、导出标题不一致；按界面语言强制中文标题，会让英文会话或中英混合会话出现错误语言；修改 goose 标题提取器，现有 `extract_short_title` 与 `safe_truncate` 对无空格中文按字符安全截断，无需改动。

## 宪法检查

- [x] I. 规格先行：标题语言、标识符保留与长度规则已写入 PRODUCT。
- [x] II. 验证门禁：中英文小样本评测记录、`check-specs`、`check-model-surface` 与完整 presubmit 覆盖本次变更。
- [x] III. 安全边界：不涉及密钥、路径或命令权限变化。
- [x] IV. 补丁与依赖：仅改内置提示词文本，不新增补丁或依赖。
- [x] V. 许可证与来源：提示词为仓库自有内容，未复制外部代码。
- [x] VI. 界面与文案：无新增界面文案；提示词仍可在设置页覆盖。
- [x] VII. 简单优先与可回滚：不新增抽象或配置项，回退只需还原提示词文件。

**结论**：无违反。

## 风险

- 标题语言依赖模型遵循提示词，不同供应商或采样下可能不命中；评测只代表本机所用模型。
- 用户已自定义 `Block/goose/config/prompts/session_name.md` 时，内置提示词更新不会覆盖其自定义内容，需要用户重置或手动修改。
- 中英混合会话的主导语言判断可能摇摆。
- 中文“12 个汉字”为模型侧约束，后处理不做强制截断。
- 新提示词比旧提示词更长，评测中单次标题生成 prompt token 平均值从约 408 增至约 716，对总成本的影响随会话消息长度占比变化。

## 测试

- `docs/evaluation/session-title-language-2026-12-18.md`：用旧、新两版内置提示词对中文 4 条、英文 4 条样本各重复 3 次做 A/B 评测（FR-001 至 FR-003、AC-001 至 AC-003、SC-001）。
- `npm run check:specs`、`npm run analyze:specs`：规格结构与一致性。
- `node scripts/check-model-surface.mjs --strict`：确认未改动脚本已登记的模型可见面；内置提示词当前不在该检查器清单中，模型可见性由上面的评测记录覆盖。
- `powershell -File scripts/presubmit.ps1`：完整门禁（AC-004、SC-002）。

## 回滚

- 将 `apps/desktop/src-tauri/prompts/session_name.md` 还原为上一版本并重新打包即可；不涉及数据迁移或配置版本变更。
- 用户自定义的提示词覆盖文件不受影响，回滚后继续优先使用用户配置。

## 复杂度跟踪

无。
