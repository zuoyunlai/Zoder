# 技能分层与来源 — Tasks

- 关联规格：`docs/specs/skill-layers/PRODUCT.md`、`TECH.md`

## Phase 1: 已实现

- [x] T001 [FR-001, NFR-002, NFR-003] 在 `ui/src/skillLayers.ts` 的 `skillLayer` / `skillLayerKey` 将技能归入工作区、插件、全局、内置之一，并对反斜杠、正斜杠与大小写差异稳定分类。
- [x] T002 [P] [FR-002] 在 `ui/src/components/settings/SkillSettings.tsx` 为技能行显示来源层徽标，并在说明中写明“项目 → 插件 → 全局 → 内置”的优先级。
- [x] T003 [FR-003] 普通列表只渲染 `ui/src/skills.ts` 中 sidecar 返回的生效条目；`patches/goose/0071-source-layers.patch` 的 `includeShadowed` 返回全部层并写入 `properties.shadowed`。
- [x] T004 [FR-004] 在 `SkillSettings.tsx` 用 `layers` 状态单独展示被覆盖技能的名称、来源层与“被覆盖”标记，且不提供编辑/删除。
- [x] T005 [NFR-001] 分类只在前端完成，不新增 Tauri 命令、ACP 请求或依赖；`ui/src/acp/connection.ts` 的 `listSkillLayers` 在旧后端上回退到 `listSkills`。
