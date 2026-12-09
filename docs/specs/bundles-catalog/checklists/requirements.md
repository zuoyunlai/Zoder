# 需求质量清单：集合包与 catalog

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/bundles-catalog/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。

## 完整性

- [x] CHK001 导出、哈希、导入作用域、部分失败与 catalog 流程分别在 FR-001~FR-005 中定义？[Completeness]
- [x] CHK002 非目标明确排除签名、公共托管、版本升级与自动执行？[Completeness]
- [x] CHK003 远程 URL 的安全校验写入 NFR-002，并复用现有下载限制？[Completeness]

## 清晰性

- [x] CHK004 “未签名/哈希只代表内容未变”在目标、不变量与界面提示中一致？[Clarity]
- [x] CHK005 技能导入作用域（项目/全局）与配方“新建、不合并”规则明确？[Clarity]

## 一致性

- [x] CHK006 AC-001~AC-006 覆盖全部 FR/NFR，没有孤儿需求？[Consistency]
- [x] CHK007 bundle 版本 1、catalog 版本 1 与解析器校验一致？[Consistency]

## 可测性

- [x] CHK008 篡改哈希、非 http(s) URL、部分失败都有可断言的拒绝/继续行为？[Measurability]
- [x] CHK009 SC-001~SC-003 用至少 8 条、0 个依赖、0 个 sidecar 命令、1 个 Tauri 命令量化？[Measurability]

## 边界与风险

- [x] CHK010 回滚路径明确（移除设置分区，保留模块不调用）？[Coverage]
- [x] CHK011 已知缺口写明未签名、全量导出体积与配方重复导入风险？[Coverage]

## 备注

- 集合包是团队内传递工具，不是公共市场的安全背书。
