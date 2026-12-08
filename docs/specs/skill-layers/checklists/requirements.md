# 需求质量清单：技能分层与来源

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/skill-layers/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。

## 完整性

- [x] CHK001 四类来源层（工作区、插件、全局、内置）与优先级顺序在 FR-001/FR-002 中定义？[Completeness]
- [x] CHK002 非目标明确不做团队包合并与权限行为变更，并说明被覆盖条目只展示名称/层？[Completeness]
- [x] CHK003 未知路径回退规则写入 NFR-002，不依赖隐含假设？[Completeness]

## 清晰性

- [x] CHK004 “生效条目”“被覆盖条目”“来源层”在 PRODUCT 与 TECH 中含义一致？[Clarity]
- [x] CHK005 路径识别规则明确列出 `.agents`、`.goose`、`.claude` 的 plugins 目录与 `builtin://`？[Clarity]

## 一致性

- [x] CHK006 FR-003 与 sidecar 去重行为一致：前端不自行合并同名技能？[Consistency]
- [x] CHK007 AC-001~AC-006 覆盖全部 FR/NFR，没有孤儿需求？[Consistency]

## 可测性

- [x] CHK008 每类来源层都有可断言的路径样例，反斜杠/正斜杠/大小写各有 2 组断言？[Measurability]
- [x] CHK009 SC-001~SC-003 用 100%、0 个、至少 1 条量化？[Measurability]

## 边界与风险

- [x] CHK010 回滚路径明确（移除徽标与说明，无数据迁移）？[Coverage]
- [x] CHK011 已知缺口写明被覆盖条目只显示名称/层，团队包合并仍未定义？[Coverage]

## 备注

- 本清单不替代实现测试；分类与徽标渲染由 `skillLayers.test.ts` 与 `SkillSettings.test.tsx` 覆盖。
