# 需求质量清单：本地控制事件流

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/local-control-events/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001/FR-002 定义 `events.poll` 参数（`after` / `session` / `limit`）与响应字段（`schema` / `seq` / `events` / `resync`）？[Completeness]
- [x] CHK002 FR-003 将事件类型限定为 5 类并规定未知类型拒绝；FR-006 列出 UI 的发布时机？[Completeness]
- [x] CHK003 FR-004/FR-005 给出环形缓冲容量（2000 条）、淘汰后返回 `resync` 与 4096 字节上限？[Completeness]
- [x] CHK004 FR-007/FR-008 覆盖只读模式、group 过滤 `-32002` 与 `zoderctl events` 的轮询/`resync` 行为？[Completeness]
- [x] CHK005 非目标明确不向浏览器回放事件、不持久化、不保证断线不丢事件、不写密钥？[Completeness]

## 清晰性

- [x] CHK006 “事件”“序号 `seq`”“`resync`”“group”等术语在 PRODUCT 与 TECH 一致，schema 版本变更语义明确？[Clarity]
- [x] CHK007 `after` 缺失、为 0、已被淘汰三种输入的输出差异有明确规则（AC-001、AC-003）？[Clarity]
- [x] CHK008 脱敏范围（递归、复用 `redaction.rs`）与“不含 goose token / 配对 token / 密钥”在 FR-005、NFR-002 与不变量一致？[Clarity]

## 一致性

- [x] CHK009 非目标“不持久化”与 TECH“重启后 `seq` 从 0 开始”一致，不暗示恢复历史事件？[Consistency]
- [x] CHK010 AC-001~AC-008 与 FR-001~FR-008、NFR-001/002 对应，没有孤儿需求？[Consistency]
- [x] CHK011 “发布失败静默”在 NFR-001、不变量与 AC-008 中表述一致，不要求用户可见错误？[Consistency]

## 可测性

- [x] CHK012 AC-003 用容量 2 写 3 条、`after: 0` / `after: 2` 给出可复现的 `resync` 断言？[Measurability]
- [x] CHK013 SC-001~SC-004 用 5 类、100%、4096 字节、4 类验证量化？[Measurability]
- [x] CHK014 Rust 单测、前端 `localEvents.test.ts`、`zoderctl` 与完整 presubmit 的验证分工已在 TECH 测试中列出？[Measurability]

## 边界与风险

- [x] CHK015 安全边界写入不变量：事件仅内存、脱敏必选、只读可轮询但受 group 过滤、本地控制仅监听回环？[Coverage]
- [x] CHK016 回滚路径明确（从 `METHODS` 移除 `events.poll` 与前端发布调用，日志仅内存无需清理）？[Coverage]
- [x] CHK017 非目标与假设写清断线/溢出接受 `resync`、新增字段不升 schema、时间使用 Unix 毫秒？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 事件在断线或环形缓冲溢出后可能丢失，客户端必须处理 `resync`；这是非目标声明的尽力而为语义。
- 脱敏只覆盖 `redaction.rs` 的已知规则，新增敏感字段需要同步该规则（TECH 风险）。
