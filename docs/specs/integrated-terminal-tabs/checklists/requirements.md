# 需求质量清单：集成终端多标签

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/integrated-terminal-tabs/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [ ] CHK001 所有功能需求都有明确的触发条件与结果？[Completeness]
- [ ] CHK002 失败、空、加载、禁用状态都有需求描述？[Completeness]
- [ ] CHK003 非功能需求（性能、安全、可用性）已量化？[Completeness]

## 清晰性

- [ ] CHK004 “快速”“稳定”“友好”等形容词已替换为可测量阈值？[Clarity]
- [ ] CHK005 每个 `FR-###` 都能被独立测试？[Clarity]
- [ ] CHK006 术语在全篇使用同一写法？[Clarity]

## 一致性

- [ ] CHK007 验收标准之间没有互相矛盾的期望？[Consistency]
- [ ] CHK008 `TECH.md` 的方案没有引入 PRODUCT 未要求的行为？[Consistency]
- [ ] CHK009 任务引用的 `FR-###` 都存在，且没有孤儿需求？[Consistency]

## 可测性

- [ ] CHK010 每个 `AC-###` 都对应至少一个 `FR-###` / `NFR-###`？[Measurability]
- [ ] CHK011 每个 `SC-###` 都有数字、阈值或明确的验证步骤？[Measurability]
- [ ] CHK012 无法自动验证的指标已标注 `[非构建型]`？[Measurability]

## 边界与风险

- [ ] CHK013 权限、密钥、路径边界已写入“不变量”？[Coverage]
- [ ] CHK014 回滚路径和失败时的用户可见行为已定义？[Coverage]
- [ ] CHK015 已知不做的事项已写入“非目标”？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。
