# 需求质量清单：工作区符号索引（阶段 1）

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/workspace-symbols/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001 列出六种语言（Rust、TypeScript、TSX、JavaScript、Python、Go）与符号提取范围？[Completeness]
- [x] CHK002 FR-002 定义全量索引、按名搜索、单文件大纲三个能力及返回字段（名称、类型、文件、行、签名）？[Completeness]
- [x] CHK003 FR-003 要求尊重 `.gitignore` / `.ignore` 并缓存到应用数据目录；NFR-002 要求只读与缓存损坏回退？[Completeness]
- [x] CHK004 NFR-001 给出首次索引 < 30 秒、单文件增量更新 < 200ms 的量化目标？[Completeness]
- [x] CHK005 非目标排除语义检索、LSP 诊断（阶段 2）与跨工作区共享索引？[Completeness]

## 清晰性

- [x] CHK006 “全量索引 / 按名搜索 / 单文件大纲”“符号类型”等术语在 PRODUCT 与 TECH 一致？[Clarity]
- [x] CHK007 符号结果字段（`name` / `kind` / `file` / `line` / `signature`）在 AC-001、TECH 方案与 UI 包装中一致？[Clarity]
- [x] CHK008 “路径相对工作区根、绝对路径不进入结果”在 AC-006、不变量与 TECH 安全边界一致？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-006 与 FR-001~FR-003、NFR-001/002 对应，没有孤儿需求？[Consistency]
- [x] CHK010 缓存位置（应用数据目录）与“缓存失败/损坏回退重新解析、不阻塞聊天”在 FR-003、NFR-002 与不变量一致？[Consistency]
- [x] CHK011 假设“tree-sitter 语法版本可维护”与风险“维护成本”不冲突，且未承诺阶段 2 行为？[Consistency]

## 可测性

- [x] CHK012 SC-001/SC-002/SC-003 用 6 种语言、< 30 秒、< 200ms、100% 量化？[Measurability]
- [x] CHK013 AC-004 给出二进制/超大文件跳过且不崩溃的可复现断言？[Measurability]
- [x] CHK014 Rust 单测与 `symbols.test.ts` 的验证分工已在 TECH 测试中列出？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：只读工作区、不修改源文件、相对路径、缓存仅写应用数据目录？[Coverage]
- [x] CHK016 回滚路径明确（前端不调用三个命令即退回纯文件搜索，缓存可删除重建）？[Coverage]
- [x] CHK017 非目标与假设写清阶段 1 不含诊断/跨工作区共享、六语言覆盖可维护？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 单文件增量更新已通过 `updateWorkspaceFile` 接入；< 200ms 目标仍依赖仓库规模与解析器，尚未建立基准测试。
- 缓存保存符号名与路径，属于敏感信息的一部分，仅存放在应用数据目录，未要求加密（TECH 风险）。
