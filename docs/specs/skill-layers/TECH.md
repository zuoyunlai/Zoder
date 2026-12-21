# 技能分层与来源 — Tech

- 关联 `PRODUCT.md`：`docs/specs/skill-layers/PRODUCT.md`

## 现状代码

- `ui/src/skillLayers.ts`：`skillLayer` 与 `skillLayerKey` 纯函数。
- `ui/src/components/settings/SkillSettings.tsx`：技能列表与来源徽标。
- `ui/src/skills.ts`：`SkillEntry` 类型；`type` 为 `builtinSkill`，`path` 为绝对路径或 `builtin://`。
- sidecar `sources/list` 支持 `includeShadowed`，按目录顺序返回全部层并写入 `properties.shadowed`（补丁 `0071-source-layers.patch`）。
- `ui/src/acp/connection.ts` 新增 `listSkillLayers`；`store.listSkillLayers` 在旧后端上回退到 `listSkills`。
- `SkillSettings` 用 `layers` 状态展示被覆盖技能，普通列表仍使用生效条目。

## 方案要点

- `skillLayer` 优先识别 `builtinSkill` 与 `builtin://`，再识别三类插件目录，最后按 `global` 归类（FR-001、NFR-002、NFR-003）。
- 列表徽标使用 `t(skillLayerKey(layer))`，复用现有 i18n（FR-002）。
- 只渲染 `visibleSkills` 中 sidecar 返回的条目，不做同名合并（FR-003）。
- 说明文字固定写明优先级，避免用户误以为全局技能被删除（FR-002）。
- 复用现有 `sources/list` 的 `includeShadowed` 分层查询展示被覆盖条目；不新增 Tauri 命令或 sidecar 命令，被覆盖条目只展示名称、来源层与标记，不展示完整正文（见风险）。

## 宪法检查

- [x] I. 规格先行：来源层与优先级已写入 PRODUCT。
- [x] II. 验证门禁：纯函数测试 + 组件徽标测试；UI 测试与构建通过。
- [x] III. 安全边界：只读分类，不写文件、不执行命令。
- [x] IV. 补丁与依赖：不改 sidecar，无新增依赖。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：徽标与说明走 `t()`，中英文同时补齐。
- [x] VII. 简单优先与可回滚：纯函数 + 现有列表；移除徽标即可回滚。

**结论**：无违反。

## 风险

- 插件目录命名若变化，分类会退回按 `global` 归类；路径规则集中在 `skillLayers.ts`。
- 不展示被覆盖条目全文，只展示名称、层与标记；需要完整正文时打开对应文件。
- 内置技能没有 `path` 时的分类依赖 `type`；若后端改用其他序列化值，需要同步。

## 测试

- `ui/src/skillLayers.test.ts`：四类来源、i18n key、反斜杠/正斜杠/大小写路径（FR-001、NFR-002、NFR-003）。
- `ui/src/components/settings/SkillSettings.test.tsx`：生效层徽标与被覆盖技能列表（FR-002、FR-004、AC-002、AC-006）。
- `patches/goose/0071-source-layers.patch`：`skill_layers_marks_shadowed_entries` 验证分层顺序与 shadowed 标记（FR-003、AC-003）。
- `ui/src/i18n.test.ts`：新增文案有英文翻译。

## 回滚

- 移除 `SkillSettings` 中的徽标与说明、删除 `skillLayers.ts` 即可；无数据迁移。

## 复杂度跟踪

无。
