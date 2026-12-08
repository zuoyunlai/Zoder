# 需求质量清单：命令 handoff

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/command-handoffs/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001 明确 `handoffs` 的数据形状（必含 `label`，以及 `commandId` 或 `prompt`，可选 `send`）与可选性？[Completeness]
- [x] CHK002 FR-002 写清“有 handoffs 显示操作条 / 无 handoffs 清除操作条”两个分支，分别对应 AC-001 与 AC-004？[Completeness]
- [x] CHK003 FR-005 覆盖操作条关闭、切换会话清除、只读或无会话时禁止写草稿三种边界？[Completeness]
- [x] CHK004 非目标明确不做自动多步工作流、不持久化 handoff、首版只覆盖命令面板？[Completeness]

## 清晰性

- [x] CHK005 “操作条”“handoff”“草稿”等术语在 PRODUCT 与 TECH 一致，`commandId` 与 `prompt` 两种动作语义无歧义？[Clarity]
- [x] CHK006 `send: true` 与默认“填入但不发送”的差异在 FR-004 与 AC-003 中以可观察行为描述？[Clarity]
- [x] CHK007 目标 `commandId` 不存在时“只关闭操作条、不报错”的规则写入不变量，避免实现猜测？[Clarity]

## 一致性

- [x] CHK008 handoff 不进入会话记录：PRODUCT 非目标、NFR-001 与 TECH“状态只存在内存”一致？[Consistency]
- [x] CHK009 AC-001~AC-006 与 FR-001~FR-005、NFR-001 一一对应，没有孤儿需求？[Consistency]
- [x] CHK010 语言切换命令允许互相 handoff 的假设，不与“点击 handoff 运行目标命令”的需求冲突？[Consistency]

## 可测性

- [x] CHK011 每个 AC 指向已存在的 FR/NFR，并可在 `HandoffBar.test.tsx`、`CommandPalette.test.tsx`、`i18n.test.ts` 中定位？[Measurability]
- [x] CHK012 SC-001/SC-002 用 100% 表达展示与执行成功率，SC-003 用“新增依赖 0 个”量化？[Measurability]
- [x] CHK013 TECH 列出浏览器手工验证步骤（Ctrl+K → 中文 → 反向 handoff → 关闭），与 AC-002 可对应？[Measurability]

## 边界与风险

- [x] CHK014 安全边界写入不变量与 TECH：不执行 shell、不写文件、只读模式禁止 prompt handoff 修改或发送？[Coverage]
- [x] CHK015 回滚路径明确（移除命令上的 `handoffs` 声明与操作条渲染，无持久化数据需要清理）？[Coverage]
- [x] CHK016 非目标写明不实现工作流引擎与 handoff 持久化，斜杠命令/配方留待后续？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- “目标命令缺失时只关闭操作条、不报错”只由不变量与 TECH 风险说明，PRODUCT 没有单独 AC 覆盖该分支。
