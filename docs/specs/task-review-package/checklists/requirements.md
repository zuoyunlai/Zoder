# 需求质量清单：任务简报与审查包

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/task-review-package/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001~FR-008 覆盖简报查看、审查包生成、路径与截断、id 清洗、引用校验、非 git 错误、简报越界与子代理摘要？[Completeness]
- [x] CHK002 NFR-001~NFR-002 覆盖 256 KiB 上限与不重写账本？[Completeness]
- [x] CHK003 非目标排除账本回写、自动贴回主上下文与图形化审查器？[Completeness]
- [x] CHK004 FR-001 同时写明读取成功可收起与读取失败显示错误两种路径？[Completeness]
- [x] CHK005 FR-002 写明输出包含提交、变更统计与差异三部分？[Completeness]

## 清晰性

- [x] CHK006 “简报”“审查包”“base/head”“账本”在 PRODUCT 与 TECH 中含义一致？[Clarity]
- [x] CHK007 任务 id 清洗与引用校验规则写出具体字符集与长度？[Clarity]
- [x] CHK008 审查包相对路径与写入目录写明？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-010 与 FR-001~FR-008、NFR-001~002 对应，没有孤儿需求？[Consistency]
- [x] CHK010 不变量（写在工作区内、id 清洗、git 不经 shell、应用只读账本）与 FR-004/FR-005/NFR-002 不矛盾？[Consistency]
- [x] CHK011 TECH 没有新增应用写入账本或自动发送审查内容的能力？[Consistency]

## 可测性

- [x] CHK012 AC-004/AC-005 用 `a/b c`、空 id、`-n1` 与含 `..` 的引用等具体样例断言？[Measurability]
- [x] CHK013 SC-001~SC-003 用 6 条 Rust 测试、100%、0 依赖量化？[Measurability]
- [x] CHK014 组件测试与 Rust 单测分别标注，非 git 场景明确为错误路径？[Measurability]

## 边界与风险

- [x] CHK015 引用与路径校验先于 git 运行，审查包限制在工作区内，写入不变量？[Coverage]
- [x] CHK016 回滚写明移除入口即可隐藏功能，删除 reviews 目录即可清理？[Coverage]
- [x] CHK017 非目标写明不重写 `ledger.json`，审查内容不自动进入主上下文？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 超大仓库的 git 差异仍可能耗时，需要字节上限与错误处理兜底。
- 任务 id 清洗规则可能产生同名文件，需要文档约定覆盖策略。
- 账本由模型写入，字段缺失时界面只能隐藏入口或降级显示。
