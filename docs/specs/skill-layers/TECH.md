# 技能分层与来源 — Tech

- 关联 `PRODUCT.md`：`docs/specs/skill-layers/PRODUCT.md`

## 现状代码

- `ui/src/skillLayers.ts`：`skillLayer` 与 `skillLayerKey` 纯函数。
- `ui/src/components/settings/SkillSettings.tsx`：技能列表与来源徽标。
- `ui/src/skills.ts`：`SkillEntry` 类型；`type` 为 `builtinSkill`，`path` 为绝对路径或 `builtin://`。
- sidecar `sources/list` 支持 `includeShadowed`，按目录顺序返回全部层并写入 `properties.shadowed`（补丁 `0071-source-layers.patch`）。
- `ui/src/acp/connection.ts` 新增 `listSkillLayers`；`store.listSkillLayers` 在旧后端上回退到 `listSkills`。
- `SkillSettings` 用 `layers` 状态展示被覆盖技能，普通列表仍使用生效条目。
- `apps/desktop/src-tauri/src/skill_pack.rs`：随包方法论技能的内容（`include_str!` 自 `apps/desktop/src-tauri/skills/<name>.md`）与写入函数；`goose.rs::prepare_goose_home` 在写 `config.yaml`/`AGENTS.md` 之后调用它写入 `<goose 配置目录>/skills/<name>/SKILL.md`。
- `apps/desktop/src-tauri/src/skill_probe.rs::prepare_probe` 在准备探测工作区时调用 `skill_pack::write_probe_pack`，把随包技能写入探测工作区 `.agents/skills`（跳过与草稿同名的技能），因为探测环境设置了 `GOOSE_DISABLE_GLOBAL_SKILLS=1`，全局目录中的随包技能不会被 goose 发现。
- 记录托管清单的文件是 `<goose 配置目录>/skills/.zoder-manifest.json`（`{ "files": { "<name>": "<sha256>" } }`）；goose 只把 `skills/` 下的子目录当技能，点文件不参与扫描。

## 方案要点

- `skillLayer` 优先识别 `builtinSkill` 与 `builtin://`，再识别三类插件目录，最后按 `global` 归类（FR-001、NFR-002、NFR-003）。
- 列表徽标使用 `t(skillLayerKey(layer))`，复用现有 i18n（FR-002）。
- 只渲染 `visibleSkills` 中 sidecar 返回的条目，不做同名合并（FR-003）。
- 说明文字固定写明优先级，避免用户误以为全局技能被删除（FR-002）。
- 复用现有 `sources/list` 的 `includeShadowed` 分层查询展示被覆盖条目；不新增 Tauri 命令或 sidecar 命令，被覆盖条目只展示名称、来源层与标记，不展示完整正文（见风险）。
- 随包技能写入逻辑（`skill_pack::sync_bundled_skills`）：目录不存在或文件不存在 → 写入并记 hash；文件存在且其 sha256 等于清单里的上次写入值 → 视为未被用户改动，覆盖为新版本并更新 hash；文件存在但 hash 不符或清单缺失 → 视为用户内容，不覆盖、不记入清单。写入走 `crate::fsutil::atomic_write`。

## 宪法检查

- [x] I. 规格先行：来源层与优先级已写入 PRODUCT。
- [x] II. 验证门禁：纯函数测试 + 组件徽标测试；UI 测试与构建通过。
- [x] III. 安全边界：只读分类，不写文件、不执行命令。
- [x] IV. 补丁与依赖：不改 sidecar，无新增依赖。
- 修订后（2026-12-25）：不再依赖 goose 补丁提供方法论技能；不再有 `skills/builtins/<name>.md` 的 5 个内容补丁；Rust 侧复用已有 `sha2` 依赖，无新增依赖。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：徽标与说明走 `t()`，中英文同时补齐。
- [x] VII. 简单优先与可回滚：纯函数 + 现有列表；移除徽标即可回滚。

**结论**：无违反。

## 风险

- 插件目录命名若变化，分类会退回按 `global` 归类；路径规则集中在 `skillLayers.ts`。
- 不展示被覆盖条目全文，只展示名称、层与标记；需要完整正文时打开对应文件。
- 内置技能没有 `path` 时的分类依赖 `type`；若后端改用其他序列化值，需要同步。
- 7 个方法论技能从内置层变为全局层，加载顺序在 `~/.agents/skills` 之后、`~/.claude/skills` 之前：若用户只在 `~/.claude/skills` 放了同名技能，会被随包技能覆盖（此前内置层最低、用户技能胜出）；这是本次分层变化已知的取舍。
- 用户编辑后的随包技能不再随应用升级更新，需要用户自行删除或恢复；当前不提供「恢复默认」入口。

## 测试

- `ui/src/skillLayers.test.ts`：四类来源、i18n key、反斜杠/正斜杠/大小写路径（FR-001、NFR-002、NFR-003）。
- `ui/src/components/settings/SkillSettings.test.tsx`：生效层徽标与被覆盖技能列表（FR-002、FR-004、AC-002、AC-006）。
- `patches/goose/0071-source-layers.patch`：`skill_layers_marks_shadowed_entries` 验证分层顺序与 shadowed 标记（FR-003、AC-003）。
- `ui/src/i18n.test.ts`：新增文案有英文翻译。
- `apps/desktop/src-tauri/src/goose.rs`（`prepare_goose_home` 测试）：首次准备写入 7 个技能与清单；再次准备保持幂等；用户改动后的文件不被覆盖；未改动文件在随包内容变化时被更新（可在 `skill_pack.rs` 单元测试里直接覆盖）。
- `apps/desktop/src-tauri/src/skill_probe.rs`：`prepare_probe` 后探测工作区 `.agents/skills` 含 7 个随包技能，且不与探测草稿重名冲突。
- `ui/src/skillLayers.test.ts`：不变（内置 `builtin://` 仍归内置；应用投放技能按 `global: true` 归全局，路径分类走默认分支）。
- `ui/scripts/sidecar-contract.mjs`：往 `<goose config dir>/skills` 写一个技能后调 `_goose/unstable/sources/list`，断言它被发现且 `global: true`——守护「goose 仍扫描配置目录技能」这条无补丁投放的前提。

## 回滚

- 移除 `SkillSettings` 中的徽标与说明、删除 `skillLayers.ts` 即可；无数据迁移。
- 随包技能迁移回 goose 内置（恢复 5 个内容补丁）并删除 `skill_pack.rs` 调用即可：已写到配置目录 `skills/` 下的 7 个文件会变成用户全局技能，为保持行为一致应在迁移时清理（比对清单 hash 后删除未改动文件）。

## 复杂度跟踪

无。
