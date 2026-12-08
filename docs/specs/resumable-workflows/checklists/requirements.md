# 需求质量清单：可恢复工作流

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/resumable-workflows/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。

## 完整性

- [x] CHK001 支持的三类步骤、两种输入格式与插值语法在 FR-001/FR-002/FR-003 中定义？[Completeness]
- [x] CHK002 运行状态（运行中、已暂停、已完成、已取消）与 gate 决策路径在 FR-004/FR-005 中定义？[Completeness]
- [x] CHK003 刷新恢复、复制执行与不自动执行的安全边界在 FR-006/FR-007/NFR-003 中定义？[Completeness]

## 清晰性

- [x] CHK004 “受限 YAML 子集”的范围写清：扁平标量、inputs 映射、steps 列表，不含块标量/表达式？[Clarity]
- [x] CHK005 “前进/暂停/继续/取消”的可用状态与非法操作行为明确？[Clarity]

## 一致性

- [x] CHK006 AC-001~AC-009 覆盖 FR-001~FR-007 与 NFR-001~NFR-003，没有孤儿需求？[Consistency]
- [x] CHK007 “步骤正文只复制、不执行”与安全边界、非目标表述一致？[Consistency]

## 可测性

- [x] CHK008 每个状态转换都有可断言的输入与输出（例如 gate 拒绝 → 已取消）？[Measurability]
- [x] CHK009 SC-001~SC-003 用 12 条、0 个、至少 1 条量化？[Measurability]

## 边界与风险

- [x] CHK010 localStorage 损坏或不可用的降级行为写入 NFR-002/AC-009？[Coverage]
- [x] CHK011 回滚路径明确（移除设置分区，保留但不再读取本地数据）？[Coverage]

## 备注

- 受限 YAML 解析器不追求完整 YAML 兼容；复杂 workflow.yml 需转为 JSON。
