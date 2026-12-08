# 需求质量清单：Read-only pairing

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/read-only-pairing/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001/FR-002 明确只读链接生成（`readonly=1`）与只读客户端可执行的初始化、列会话、查看内容？[Completeness]
- [x] CHK002 FR-003 规定服务端拒绝所有写操作返回 `-32000`，且客户端 UI 同步降级？[Completeness]
- [x] CHK003 FR-004 要求只读与普通配对共用端口和客户端管理；FR-005 定义 `/config.json` 启动请求与回退？[Completeness]
- [x] CHK004 FR-006/FR-007 覆盖配置不含 token、未鉴权不返回工作区、可选本地配置覆盖品牌与 feature？[Completeness]
- [x] CHK005 NFR-001~NFR-004 覆盖网关权威只读、回环上游、`no-store` 安全头与失败不阻塞启动？[Completeness]
- [x] CHK006 非目标排除按会话/用户细粒度权限、账号审计与只读端审批/取消/插话？[Completeness]

## 清晰性

- [x] CHK007 “只读标记”“方法白名单”“回环上游”“运行时配置”等术语在 PRODUCT 与 TECH 一致？[Clarity]
- [x] CHK008 `readonly=1`、`-32000`、`Cache-Control: no-store` 等协议细节都有明确触发条件与结果？[Clarity]
- [x] CHK009 “方法白名单默认拒绝、新增写方法必须显式评估”写入不变量，避免白名单扩展默认开放？[Clarity]

## 一致性

- [x] CHK010 AC-001~AC-009 与 FR-001~FR-007、NFR-001~004 对应，没有孤儿需求？[Consistency]
- [x] CHK011 FR-006（配置不含 token）与 NFR-002（token 不暴露浏览器）表述一致，不重复冲突？[Consistency]
- [x] CHK012 配置失败回退（FR-005/NFR-004）与“保留本地设置、不把页面留在空白”的不变量一致？[Consistency]

## 可测性

- [x] CHK013 SC-001~SC-003 用 100%、0 升级成功率、1 秒内关闭量化？[Measurability]
- [x] CHK014 AC-007/AC-008/AC-009 给出未带/带 token、失败/超时/非法 JSON、未知 feature 的可复现断言？[Measurability]
- [x] CHK015 Rust 单测、前端单测、e2e 与两台设备人工验收的验证分工已在 TECH 测试中列出？[Measurability]

## 边界与风险

- [x] CHK016 安全边界写入不变量：网关权威、方法白名单默认拒绝、上游仅回环、token 不暴露浏览器？[Coverage]
- [x] CHK017 回滚路径明确（改回普通配对、停止配对关闭全部连接、删改 `config.json` 恢复默认）？[Coverage]
- [x] CHK018 非目标与假设写清无 TLS、依赖 token 不泄露、只读端不触发审批/elicitation？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 局域网无 TLS，安全性依赖配对 token 不泄露与回环上游（假设）。
- 只读客户端无法响应服务端发起的审批/elicitation；当前假设只读端不会触发这类请求（TECH 风险）。
