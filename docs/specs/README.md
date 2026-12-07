# 规格文档约定

每个功能一个目录：`docs/specs/<id>/`，包含两个文件。

## PRODUCT.md

- 用户可见行为：用户看到什么、能做什么。
- 目标 / 非目标 / 反目标。
- 验收标准（可测试的陈述）。
- 不变量：任何实现都必须保持的性质。

## TECH.md

- 现状：相关代码位置（文件与函数）。
- 方案：数据结构、协议、失败路径。
- 风险：性能、安全、兼容性。
- 测试：单测 / 集成 / e2e 覆盖点。
- 回滚：怎样安全地关掉这个功能。
- 剩余工作与工时。

## 已建立的规格

| 目录 | 内容 |
|---|---|
| `attention-queue/` | 跨会话审批保留与通知中心（P0-1） |
| `context-chips/` | `@` 引用、附件与选区 chip（P0-4） |
| `session-elicitation/` | ACP 结构化表单（P1-1） |
| `workspace-symbols/` | 工作区符号索引（P1-3 阶段 1） |
| `read-only-pairing/` | 局域网只读共享（P2-5） |

历史设计仍保留在 `docs/superpowers/specs/`（面向实施计划），本目录面向功能语义。

## 模板与校验

- `_template/PRODUCT.md` 与 `_template/TECH.md` 可直接复制；章节使用中文标题，校验器同时接受对应的英文标题。
- 校验：`node scripts/check-specs.mjs`、`node --test scripts/check-specs.test.mjs`。
- 两项已接入 `scripts/presubmit.ps1` 与根 `package.json` 的 `check:specs` / `test:specs`。
