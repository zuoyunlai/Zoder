# 需求质量清单：多 Provider 切换与 Key 管理

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/provider-ui/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001~FR-008 覆盖目录/徽标、独立 Key、注入环境变量、旧 Key、重启提示、会话切换、浏览器降级与能力展示？[Completeness]
- [x] CHK002 NFR-001~NFR-002 覆盖 Key 不泄露与零新依赖？[Completeness]
- [x] CHK003 非目标排除能力自动改请求、自动降级与 Key 热加载？[Completeness]
- [x] CHK004 FR-002 写明成功保存与未知 provider 报错两种路径？[Completeness]
- [x] CHK005 FR-007 写明浏览器模式下 Key 编辑不可用但 provider 选择可用？[Completeness]

## 清晰性

- [x] CHK006 “provider 短名”“能力画像”“配置更新通知”在 PRODUCT 与 TECH 中含义一致？[Clarity]
- [x] CHK007 “保存后重启应用生效”的触发条件与提示文案写明？[Clarity]
- [x] CHK008 五个 provider id 与 Key 环境变量映射只在一处定义并在文档中一致？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-010 与 FR-001~FR-008、NFR-001~002 对应，没有孤儿需求？[Consistency]
- [x] CHK010 不变量（固定 id、Key 只存凭据、服务端配置为准）与 FR-006/NFR-001 不矛盾？[Consistency]
- [x] CHK011 TECH 没有让能力画像改变模型请求或将 Key 写入配置？[Consistency]

## 可测性

- [x] CHK012 AC-002/AC-006 用具体 provider（GLM）与模型列表切换断言？[Measurability]
- [x] CHK013 SC-001~SC-003 用 5 条映射、1 条端到端、0 依赖量化？[Measurability]
- [x] CHK014 浏览器模式测试明确在无 Tauri 环境运行？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：Key 不写配置、日志或界面回显？[Coverage]
- [x] CHK016 回滚写明移除设置页 provider 段，凭据可由用户手动删除？[Coverage]
- [x] CHK017 非目标写明能力画像只展示、不自动降级？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 能力画像不自动改变请求；按模型降级仍需四家模型实测数据后设计。
- Key 保存后必须重启 sidecar，未提供热加载。
- 浏览器模式无法保存 Key，只能切换 provider。
