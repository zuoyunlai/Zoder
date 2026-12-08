# 需求质量清单：M1 编码体验

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/m1-coding-experience/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001~FR-008 覆盖工作区选择/切换、项目树、预览、diff、路径限制、审批详情、断线横幅与桌面目录选择？[Completeness]
- [x] CHK002 NFR-001~NFR-003 覆盖 500 条目录、200 KB 预览、2000 行 diff 与零新依赖？[Completeness]
- [x] CHK003 非目标明确客户端不写文件，sidecar 只回文本时按无 diff 处理？[Completeness]
- [x] CHK004 FR-002 覆盖未展开、加载中、已加载、错误四种树节点状态？[Completeness]
- [x] CHK005 FR-003 同时写明正常预览与超限/非 UTF-8 错误？[Completeness]

## 清晰性

- [x] CHK006 “工作区”“项目树”“行差”“截断”在 PRODUCT 与 TECH 中写法一致？[Clarity]
- [x] CHK007 生成中禁止切换工作区与继续生成的条件写明？[Clarity]
- [x] CHK008 “只读预览”与“客户端不写文件”的边界表述一致？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-011 与 FR-001~FR-008、NFR-001~003 对应，没有孤儿需求？[Consistency]
- [x] CHK010 不变量（限工作区、跳过符号链接、生成中不切换）与 FR-005/FR-001 不矛盾？[Consistency]
- [x] CHK011 TECH 没有新增客户端编辑或保存文件的能力？[Consistency]

## 可测性

- [x] CHK012 AC-005 列出 `../outside`、绝对路径与越界符号链接等具体输入？[Measurability]
- [x] CHK013 SC-001~SC-003 用 2 条端到端、4 类风险、0 依赖量化？[Measurability]
- [x] CHK014 junction 与符号链接场景被标注为需要真机手工验证？[Measurability]

## 边界与风险

- [x] CHK015 路径边界写入不变量，文件与目录访问限制在工作区内？[Coverage]
- [x] CHK016 回滚写明移除文件标签、预览面板或 diff 渲染即可回退？[Coverage]
- [x] CHK017 非目标写明不做完整 IDE 编辑与保存，且无 diff 时不推断差异？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- Windows junction 与符号链接行为需要真机手工验证。
- 真实 diff 依赖 sidecar 编辑工具；若只回文本，界面按无 diff 处理。
- 工作区切换与活动回合的竞态主要靠“生成中禁用”规则兜底，未做请求级取消。
