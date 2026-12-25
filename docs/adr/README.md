# 架构决策记录（ADR）

ADR 记录“为什么这样做”，以及以后怎么安全地改回去。功能行为写在 `docs/specs/`，实施计划写在 `docs/superpowers/`；ADR 只收不可逆或跨模块的架构决策。

## 何时写

- 新增会长期存在的边界：安全模型、进程/网络拓扑、持久化格式、公共注册表 API。
- 在两个以上合理方案之间做了取舍，且后来者需要知道被否方案。
- 需要明确回滚步骤，而不是“改回去就行”。

日常 UI 文案、局部重构、可逆的小改动不需要 ADR。

## 规则

- 一篇 ADR 只做一个决策；标题写决策，不写功能名。
- 状态只能是：`提议`、`已采纳`、`已取代`、`废弃`。
- 已采纳的 ADR 不直接改写结论；用新 ADR 取代，并在双方状态里互相链接。
- 引用代码用 `path:line`，引用规格用相对链接。
- 决策日期写采纳日期，不写代码首次出现日期。

## 索引

| 编号 | 决策 | 状态 |
|---|---|---|
| [0001](0001-preview-provider-registry.md) | 预览 provider 注册表 | 已采纳 |
| [0002](0002-engine-settings-manifest.md) | 引擎设置清单单一事实来源 | 已采纳 |
| [0003](0003-local-control-boundary.md) | 本地控制鉴权、只读模式与能力分组 | 已采纳 |
| [0004](0004-pairing-security-headers.md) | 配对服务 CSP 与安全响应头基线 | 已采纳 |
| [0005](0005-no-bundles-catalog-signing.md) | 安装信任暂不引入 bundle、公共 catalog 与签名验证 | 已取代 |
| [0006](0006-local-bundles-catalog.md) | 本地集合包与只读 catalog（不含签名） | 已采纳 |
| [0007](0007-acp-backend-transport-modes.md) | 外部 ACP 后端统一走本机回环桥与可替换上游 | 提议 |
| [0008](0008-acp-bridge-security-baseline.md) | 安全与观测基线下沉到 ACP 桥层，goose 补丁只保留进程内能力 | 已采纳 |
| [0009](0009-backend-contract-layers.md) | 多端总控采用后端契约分层，内置 goose 以深度契约提供进程内能力 | 已采纳 |

新 ADR 从 [`TEMPLATE.md`](TEMPLATE.md) 复制，编号取当前最大值加一。
