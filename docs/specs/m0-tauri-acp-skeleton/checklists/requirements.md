# 需求质量清单：Tauri + ACP M0 骨架

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/m0-tauri-acp-skeleton/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001~FR-010 覆盖 sidecar 生命周期、会话恢复、流式、工具卡、审批、断线、主题、Key、浏览器配对与退出清理？[Completeness]
- [x] CHK002 NFR-001~NFR-003 覆盖 Key/遥测、主题变量替换与以服务端配置为准？[Completeness]
- [x] CHK003 非目标排除 diff 预览、工作区选择器、品牌、签名、更新、hooks 与 MCP 管理界面？[Completeness]
- [x] CHK004 FR-005 同时写明允许审批与等待中取消两种路径？[Completeness]
- [x] CHK005 FR-007 写明合法输入通过、非法输入整体拒绝两种结果？[Completeness]

## 清晰性

- [x] CHK006 “ACP”“sidecar”“配对链接”“工具卡”在 PRODUCT 与 TECH 中含义一致？[Clarity]
- [x] CHK007 主题白名单键、非法颜色与未知键的拒绝条件写明？[Clarity]
- [x] CHK008 “已配置/未配置”与 Key 不回显的界面行为表述一致？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-013 与 FR-001~FR-010、NFR-001~003 对应，没有孤儿需求？[Consistency]
- [x] CHK010 不变量（只绑本机、Key 只存凭据管理器、关闭通知只触发一次）与 FR-005/FR-006 不矛盾？[Consistency]
- [x] CHK011 TECH 没有新增 PRODUCT 未要求的权限或主题能力？[Consistency]

## 可测性

- [x] CHK012 AC-007 用含 `css` 块或未知变量的样例断言整体拒绝？[Measurability]
- [x] CHK013 SC-001~SC-003 用 4 条端到端、6 类非法输入、1 个依赖量化？[Measurability]
- [x] CHK014 浏览器配对与退出释放被标注为手工验证？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：Key 不回显、不写配置与日志？[Coverage]
- [x] CHK016 回滚写明移除主题入口或配对入口，以及替换 sidecar 二进制？[Coverage]
- [x] CHK017 非目标写明 M1 及之后的能力未在本计划？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- diff 预览、工作区选择器、视觉品牌、打包签名、自动更新、CLAUDE.md/hooks 与 MCP 管理界面属于后续计划。
- 工具卡依赖 sidecar 推送工具调用更新；没有更新时界面不显示工具卡。
- 浏览器配对仅用于开发模式，生产分发依赖桌面壳。
