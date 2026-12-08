# 需求质量清单：上下文 chips

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/context-chips/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001 明确 `@` 菜单合并的四类来源（文件/目录、符号、agent/recipe mention）及合并方式？[Completeness]
- [x] CHK002 FR-002/FR-004 写清 chip 的可点击打开、可删除、token 估算，以及选区 `path:line` / `path:start-end` 命名？[Completeness]
- [x] CHK003 FR-003/NFR-001 给出大文件与目录的量化边界（mention 512 KB、选区 32 KB、目录 200 项）及截断提示？[Completeness]
- [x] CHK004 FR-005 声明图片/文本附件的选择、粘贴、拖入行为不得回归，并由 AC-007 验证？[Completeness]
- [x] CHK005 非目标排除语义检索、跨会话持久化与 agent mention 内容解析，避免范围蔓延？[Completeness]

## 清晰性

- [x] CHK006 “chip”“mention”“选区”等术语在 PRODUCT 与 TECH 一致，`zoder://attachment/<name>` 只作为 TECH 实现细节出现？[Clarity]
- [x] CHK007 目录只发清单、文件发内容、二进制/非文本不生成附件的差异有明确描述（FR-003、TECH 方案）？[Clarity]
- [x] CHK008 “工作区相对路径”与“不读取工作区外文件”在 FR-003、NFR-002 与不变量中表述一致？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-008 覆盖 FR-001~FR-005 与 NFR-001/002，没有孤儿需求？[Consistency]
- [x] CHK010 “同一路径一次发送只附一次”的去重规则与“附件顺序 = chip 顺序”的顺序规则在成功标准与不变量一致？[Consistency]
- [x] CHK011 截断与上限在 PRODUCT 与 TECH（`truncateMentionText`、`selectionContext`、`directoryListing`）使用同一组数值？[Consistency]

## 可测性

- [x] CHK012 SC-001~SC-003 用 1 次、200 项、512 KB、32 KB、0 偏差等可测数值表达？[Measurability]
- [x] CHK013 每个 AC 可在 `contextChips.test.ts`、`attachments.test.ts`、`Composer.test.tsx`、`FilePreview.test.tsx` 中定位？[Measurability]
- [x] CHK014 选区行号与视觉行可能不同的限制写入 TECH 风险，没有被写成 PRODUCT 的精确承诺？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：使用相对路径、不读工作区外文件、截断上限强制执行？[Coverage]
- [x] CHK016 回滚路径明确（关闭 `ContextChips` 隐藏菜单与 chip，附件选择与拖入仍可用）？[Coverage]
- [x] CHK017 非目标写明不自动挑选文件、不持久化 chip、不解析 agent mention 内容？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- chip 的 token 估算在 PRODUCT 中标注为“粗略”，没有精度或误差阈值，也没有对应 SC；这是有意保留的近似显示。
- 选区行号按逻辑行计算，自动换行或制表符场景下可能与视觉行不同（TECH 风险），PRODUCT 未给出补偿规则。
