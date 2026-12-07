# <Feature name> — Tasks

- 关联规格：`docs/specs/<id>/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/<plan>.md`（可选）

## 格式

```text
- [ ] T001 [P] [FR-001] 描述，包含精确文件路径
```

- `T###`：三位顺序编号，不重复、不回退。
- `[P]`：可并行（不同文件、无未完成依赖）。
- `[FR-###]` / `[NFR-###]`：必须引用 PRODUCT 中存在的需求。
- 每条任务必须能独立执行，并带文件路径。

## Phase 1: Setup

- [ ] T001 [FR-001] ……

## Phase 2: 按需求实现

- [ ] T002 [P] [FR-001] ……
- [ ] T003 [FR-002] ……（依赖 T002）

## Phase N: 收敛

> `/spec-converge` 只追加本节，不改写已有任务。

- [ ] T004 [FR-003] 补齐…… per FR-003 (missing)
