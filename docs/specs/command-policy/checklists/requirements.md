# 需求质量清单：命令级审批策略

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/command-policy/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001~FR-010 覆盖规则文件、决策强度、复合命令、路径大小写、原因展示、Auto 拒绝、显式拒绝、学习前缀、坏规则与内置规则？[Completeness]
- [x] CHK002 NFR-001~NFR-002 覆盖 64 KiB 上限、即时生效与零新依赖？[Completeness]
- [x] CHK003 非目标排除规则编辑器、按工作区图形入口与执行沙箱？[Completeness]
- [x] CHK004 FR-008 写明解释器、复合命令与过短前缀三种不学习情形？[Completeness]
- [x] CHK005 FR-009 写明清零、整体忽略与逐条跳过三种坏规则处理？[Completeness]

## 清晰性

- [x] CHK006 “allow / prompt / forbidden”“学习前缀”“内置 prompt 规则”在 PRODUCT 与 TECH 中含义一致？[Clarity]
- [x] CHK007 “始终允许/拒绝”不扩权的条件与例外写明？[Clarity]
- [x] CHK008 用户级与项目级规则文件的路径与合并顺序写明？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-012 与 FR-001~FR-010、NFR-001~002 对应，没有孤儿需求？[Consistency]
- [x] CHK010 不变量（最严格优先、内置 prompt 不可覆盖、不写整工具放行）与 FR-002/FR-007/FR-008 不矛盾？[Consistency]
- [x] CHK011 TECH 没有把命令策略写成执行隔离或沙箱？[Consistency]

## 可测性

- [x] CHK012 AC-003/AC-004 用 `echo hi && rm -rf /` 与带路径的 `CMD.EXE` 等具体命令断言？[Measurability]
- [x] CHK013 SC-001~SC-003 用 5 类风险、100% 补丁测试、0 依赖量化？[Measurability]
- [x] CHK014 Windows 路径与大小写匹配测试被明确标注为 Windows 场景？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：决策只收紧不放宽，拒绝原因回到模型？[Coverage]
- [x] CHK016 回滚写明移除 `0006-command-policy.patch` 并重建 sidecar，规则文件可删除？[Coverage]
- [x] CHK017 非目标明确本功能不是隔离执行，仍依赖用户审批？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 本功能仍依赖用户审批，不是沙箱或隔离执行；已放行的命令在进程层没有额外约束。
- 复合命令解析可能遗漏某些 shell 语法形式，需要持续补充样例。
- 规则编辑器 UI 与按工作区图形切换未交付，只提供文件规则与审批原因。
