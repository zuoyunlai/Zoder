# 需求质量清单：内置智能体后端 Fork 与模型可靠性

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/provider-reliability/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001 写明 Windows cmd 与 PowerShell 的 UTF-8 触发条件与结果（读取无 BOM 中文不乱码）？[Completeness]
- [x] CHK002 FR-002/FR-003 覆盖新建与编辑、成功与失败四种写入结果，并区分新建文件原文为空？[Completeness]
- [x] CHK003 FR-004 写明结构化字段到 ACP diff 内容块的转换？[Completeness]
- [x] CHK004 FR-005/FR-006 覆盖五家 provider 预置、不覆盖已有文件与默认 DeepSeek？[Completeness]
- [x] CHK005 NFR-001/NFR-002 以可复现的构建与补丁应用步骤表达，而不是笼统的质量描述？[Completeness]

## 清晰性

- [x] CHK006 “pinned tag”“structured content”“原子替换”等术语在 PRODUCT 与 TECH 中含义一致？[Clarity]
- [x] CHK007 “Phase A”与“Phase B”的边界写明，Phase B 未混入已实现需求？[Clarity]
- [x] CHK008 默认 provider、Key 环境变量与 base URL 的配置来源在 FR-005/FR-006 与 TECH 中一致？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-009 与 FR-001~FR-006、NFR-001~002 一一对应，没有孤儿需求？[Consistency]
- [x] CHK010 不变量（不覆盖用户修改、Key 不落盘、原子替换）与 FR-005/NFR-001 不矛盾？[Consistency]
- [x] CHK011 TECH 的方案没有新增 PRODUCT 未要求的用户可见行为？[Consistency]

## 可测性

- [x] CHK012 AC-002 用具体参数（`chcp 65001`、`Get-Content:Encoding`）断言，而不是“编码正确”？[Measurability]
- [x] CHK013 SC-001~SC-003 用 3 项、2 次、0 个量化？[Measurability]
- [x] CHK014 依赖人工环境的验收项（AC-001、AC-007）在测试计划中标注为手工验证？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：Key 不写入 provider 配置、日志或会话记录？[Coverage]
- [x] CHK016 回滚路径写明移除补丁并重建 sidecar，provider 文件可删除？[Coverage]
- [x] CHK017 非目标与假设写明 Phase B 与多模型评测未在本规格声明为已交付？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 工具参数自动修复、能力画像/失败降级与五家模型评测矩阵属于计划 Phase B，未在本规格交付，需要其余四家 Key 与真实评测数据。
- 编码预置对普通管道命令的副作用仍需在真实 cmd 与 PowerShell 环境回归。
- 上游构建首次可能抓取 git 依赖，离线环境不可复现。
