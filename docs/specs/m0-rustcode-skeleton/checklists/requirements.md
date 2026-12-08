# 需求质量清单：RustCode M0 技术骨架

**用途**：验证需求写得是否完整、清晰、一致、可测；不是验证实现是否工作。
**创建日期**：2026-12-09
**关联规格**：`docs/specs/m0-rustcode-skeleton/PRODUCT.md`

> `[x]` 表示评审者认为“需求质量项已满足”，不表示“功能已完成”。
> 清单由评审者维护；实现者不要替评审者勾选。

## 完整性

- [x] CHK001 FR-001~FR-007 覆盖桌面/浏览器共享服务、流式聊天、持久化、设置与配对链接？[Completeness]
- [x] CHK002 NFR-001~NFR-003 覆盖 SSE 分块、上游异常与 Key 存储？[Completeness]
- [x] CHK003 非目标列出工具、权限、MCP、主题、打包与跨平台构建？[Completeness]
- [x] CHK004 FR-003 同时写明成功落库与出错不写空助手消息两种路径？[Completeness]
- [x] CHK005 FR-006 写明第二个客户端可见第一个客户端的会话与消息？[Completeness]

## 清晰性

- [x] CHK006 “会话”“配对链接”“健康检查”等在 PRODUCT 与 TECH 中写法一致？[Clarity]
- [x] CHK007 明确本规格记录的是历史线路，内部 HTTP 结构已被替代规格取代？[Clarity]
- [x] CHK008 令牌通过查询参数还是请求头传递，在 FR-007 与 TECH 中表达一致？[Clarity]

## 一致性

- [x] CHK009 AC-001~AC-010 与 FR-001~FR-007、NFR-001~003 对应，没有孤儿需求？[Consistency]
- [x] CHK010 不变量（只绑本机、每次新令牌、未知路径 404 JSON）与 FR-007 不矛盾？[Consistency]
- [x] CHK011 假设与“现状代码”没有把历史 `crates/` 目录当作当前实现？[Consistency]

## 可测性

- [x] CHK012 AC-008 用逐字节中文 SSE 输入断言不丢字、不乱码？[Measurability]
- [x] CHK013 SC-001~SC-003 用 2 个端到端用例、3 类路径、0 遥测量化？[Measurability]
- [x] CHK014 双客户端与桌面检查被区分为自动化与手工验证？[Measurability]

## 边界与风险

- [x] CHK015 Key 不写数据库、日志或响应，写入不变量？[Coverage]
- [x] CHK016 回滚写明已由 ACP 路线取代，历史数据库不被读取？[Coverage]
- [x] CHK017 非目标写明工具、权限、MCP、主题、签名与跨平台未做？[Coverage]

## 备注

- 未勾选项必须在实现前解决，或在 `TECH.md` 的“复杂度跟踪”里说明接受理由。

## 已知缺口

- 该骨架的本地 HTTP 服务与桌面壳加载本机地址的内部结构已被 Tauri 加 ACP 路线取代；当前实现以 `m0-tauri-acp-skeleton` 为准。
- SQLite 迁移、打包签名与跨平台构建未交付。
- 双端共享与遥测关闭只在当时实现中验证，当前仓库不再包含 `crates/`。
