# 需求质量清单：注意力队列

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/attention-queue/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001 明确“后台会话审批”的触发条件（切换会话、打开其他会话、离开当前会话）与结果（不取消、仍可完成）？[Completeness]
- [x] CHK002 FR-002/FR-003 覆盖待审批、完成、失败三类条目的生成与跳转，同时非目标排除了“运行中”状态条目？[Completeness]
- [x] CHK003 降级与空态写入需求：无条目、浏览器无系统通知、历史条目不补发、断线统一取消（假设 + AC-004/AC-005）？[Completeness]
- [x] CHK004 NFR-001/NFR-002 把历史上限（100 条）、待审批不裁剪、每条最多通知一次量化为可验证约束？[Completeness]

## 清晰性

- [x] CHK005 “后台会话”“注意力条目”“历史条目”在 PRODUCT 与 TECH 中写法一致，`attentionId` 的关联语义只在一处定义？[Clarity]
- [x] CHK006 每个 FR 都能被独立验证：AC-001~AC-006 分别覆盖审批保留、跳转完成、通知、清理与重载？[Clarity]
- [x] CHK007 “窗口失焦才通知”“聚焦时已看过的条目失焦后不再补发”都写明了否定分支（AC-003、NFR-002）？[Clarity]

## 一致性

- [x] CHK008 持久化范围不矛盾：注意力历史落 `localStorage`，待审批条目不落盘且重载不恢复（AC-005、TECH 方案）？[Consistency]
- [x] CHK009 通知策略与“每条最多一次”一致：`notifiedAttention`、`attentionBootAt` 仅为实现手段，未新增 PRODUCT 未要求的用户可见行为？[Consistency]
- [x] CHK010 AC 引用的 FR-001~FR-005、NFR-001/002 全部存在，且没有未被任何 AC 引用的需求？[Consistency]

## 可测性

- [x] CHK011 每个 AC 都标注所属 FR/NFR，并可在 `attention.test.ts`、`permission.test.ts`、`AttentionCenter.test.tsx` 或 e2e 中定位？[Measurability]
- [x] CHK012 SC-001~SC-003 以 0、100 条等数字表达，对应“静默取消 / 重复通知 / 裁剪”的可观察结果？[Measurability]
- [x] CHK013 平台相关的失焦时序限制在 TECH 风险中声明，没有被写成 PRODUCT 无法验证的承诺？[Measurability]

## 边界与风险

- [x] CHK014 不变量写明“待审批请求最终必须被解决（批准 / 拒绝 / 取消）”，TECH 安全边界声明条目只存会话标识与摘要、不含密钥？[Coverage]
- [x] CHK015 回滚路径明确（关闭 `AttentionCenter` 开关，权限仍按原逻辑排队），失败（浏览器 / 断线）时的用户可见行为已定义？[Coverage]
- [x] CHK016 非目标列出不跨设备同步、不替代会话列表、不为运行中状态生成条目？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- AC-006 以“单元测试覆盖”概括 FR-004/FR-005，没有逐条写出未读标记渲染与「标记已读 / 全部已读 / 清理已读」三类操作的验收步骤；这些行为由 `AttentionCenter.test.tsx` 承担，PRODUCT 未拆出更细的 AC。
- elicitation 请求与按会话折叠分组已补齐，由 `store.test.ts` 与 `AttentionCenter.test.tsx` 覆盖。
