# 需求质量清单：规格面板

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/spec-panel/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001 明确规格文件路径识别（`docs/specs/<id>/{PRODUCT,TECH,TASKS}.md`）与「规格 / 文件」切换？[Completeness]
- [x] CHK002 FR-003~FR-005 分别列出 PRODUCT、TECH、TASKS 三页必须展示的字段与空状态？[Completeness]
- [x] CHK003 FR-006 明确点击条目打开对应文件并定位到行；NFR-002 规定文件缺失/读取失败时降级为空状态？[Completeness]
- [x] CHK004 NFR-001/NFR-003 声明复用 `read_workspace_file`、不新增后端命令、面板状态不持久化？[Completeness]
- [x] CHK005 非目标排除面板内编辑、解析 `checklists/`、替代 `check-specs` 与全局规格搜索？[Completeness]

## 清晰性

- [x] CHK006 “规格视图 / 文件视图”“PRODUCT 页 / TECH 页 / TASKS 页”等术语在 PRODUCT 与 TECH 一致？[Clarity]
- [x] CHK007 行号按章节正文起始行计算，与“外部修改后重新打开刷新”的假设一致？[Clarity]
- [x] CHK008 空状态文案（“未找到规格文件”“TASKS.md 尚未创建”）在 AC-007 与 i18n 中可定位？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-008 与 FR-001~FR-006、NFR-001~003 对应，没有孤儿需求？[Consistency]
- [x] CHK010 非目标“不解析 `checklists/`”与本次新增 `checklists/requirements.md` 不冲突：面板不展示清单，但清单仍可通过文件视图阅读？[Consistency]
- [x] CHK011 不变量“面板只读、只读工作区内相对路径、缺失不阻塞”与 NFR-001/NFR-002 一致？[Consistency]

## 可测性

- [x] CHK012 SC-001/SC-003/SC-004 用 100%、0 个、3 类文档量化？[Measurability]
- [x] CHK013 AC-003~AC-006 用具体条目（FR-001、AC-001、`通过 1/2`、`已完成 1/3`、第 6 行）给出可复现断言？[Measurability]
- [x] CHK014 `specs.test.ts`、`SpecPanel.test.tsx`、`RightPanel.test.tsx`、`i18n.test.ts` 的验证分工已列出？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：面板只读、只读工作区内相对路径、不修改任何文件？[Coverage]
- [x] CHK016 回滚路径明确（移除规格切换与 `SpecPanel` 分支，恢复原 FilePreview 路径）？[Coverage]
- [x] CHK017 非目标与假设写清轻量解析只识别约定章节与 ID、无虚拟列表、浏览器模式无工作区文件能力？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- SC-002 已从“仓库内 6 份规格”改为“全部规格（当前 13 份）”，面板需覆盖后续新增规格。
- 解析器只识别约定章节与 ID，非标准格式会显示为空或部分内容（TECH 风险）。
