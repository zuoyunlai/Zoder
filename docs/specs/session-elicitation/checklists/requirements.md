# 需求质量清单：会话结构化提问（Elicitation）

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/session-elicitation/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001 列出四类字段（string 含 enum/oneOf、boolean、number/integer、数组多选）与渲染来源？[Completeness]
- [x] CHK002 FR-002 明确必填未填时提交禁用或被拒绝；FR-004 区分 `decline` 与 `cancel` 回传？[Completeness]
- [x] CHK003 FR-003 覆盖多请求排队、非当前会话请求保留、切换后展示；NFR-002 规定同会话按到达顺序？[Completeness]
- [x] CHK004 NFR-001 规定未注册处理器默认 `cancel`、断线时全部 `cancel`、绝不挂起？[Completeness]
- [x] CHK005 非目标排除 URL 模式授权、嵌套对象/文件上传、重启持久化，范围清晰？[Completeness]

## 清晰性

- [x] CHK006 “accept / decline / cancel”“`requestedSchema`”“`sessionId`”等术语在 PRODUCT 与 TECH 一致？[Clarity]
- [x] CHK007 不支持字段类型的处理（提示且不崩溃、提交禁用）在 AC-004 中可观察？[Clarity]
- [x] CHK008 “进程内队列、断线统一取消”在非目标、NFR-001 与 TECH 方案一致，不暗示持久化？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-006 与 FR-001~FR-004、NFR-001/002 对应，没有孤儿需求？[Consistency]
- [x] CHK010 用户显式“拒绝”映射 `decline`，未处理/断线映射 `cancel`，两组语义不冲突？[Consistency]
- [x] CHK011 `accept` 时的 `content` 结构（按 schema 收集字段值）在 AC-002 与 TECH 中一致？[Consistency]

## 可测性

- [x] CHK012 SC-001~SC-003 用悬挂数 0、4 类字段、2 条 e2e 路径量化？[Measurability]
- [x] CHK013 连接层、store、对话框与 e2e 的测试分工在 TECH 测试中逐项列出？[Measurability]
- [x] CHK014 AC-005/AC-006 给出跨会话排队与断线取消的可复现断言？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：默认 `cancel`、断线统一 `cancel`、答案不持久化？[Coverage]
- [x] CHK016 回滚路径明确（移除 `elicitation` 能力声明，store 与对话框保留但不再被触发）？[Coverage]
- [x] CHK017 非目标与假设写清 URL 模式、嵌套对象/文件、goose 不发送客户端未知复杂 schema 的边界？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- URL 模式授权只提示不支持，PRODUCT 未单列验收标准（由对话框测试覆盖）。
- 非当前会话的请求已保留但不进入注意力中心；PRODUCT 未要求，TECH「剩余工作」记录。
