# Zoder Agent 指引

Zoder 是 Tauri 2 + React 的桌面智能体，通过 ACP 连接内置 goose 后端。开发前先读：

- 项目宪法：`docs/specs/CONSTITUTION.md`
- 规格约定：`docs/specs/README.md`
- 架构决策：`docs/adr/README.md`
- 构建 / 补丁 / 发布手册：`docs/runbook.md`
- 模型可见面与 eval 门禁：`docs/model-visible-surface.md`
- 产品战略方向（定位、路线、取舍与度量）：`docs/product-strategy.md`
- 用户可见功能说明：`README.md`

## 硬约束

1. 用户可见行为变更先更新 `docs/specs/<id>/{PRODUCT,TECH}.md`，再写代码。
2. `scripts/presubmit.ps1` 全绿才算完成；不得跳过 hook 或注释失败测试。
3. 密钥不落盘、不导出、不进日志；工具输出按现有规则脱敏；路径不得逃出工作区。
4. 不复制 AGPL/GPL/商业许可代码；研究/借鉴报告只保留本地，不提交、不推送。
5. 所有界面文案走 `t()`；设置项沿用现有 schema 与版本化存储。
6. 不新增抽象、依赖或后台服务，除非在 `TECH.md` 的“复杂度跟踪”记录更简单方案为何不够。

## 常用命令

```powershell
npm --prefix ui test -- --run
npm --prefix ui run test:e2e
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
powershell -File scripts/presubmit.ps1
npm run check:specs
npm run analyze:specs
```

## 规格流程

- 澄清：`/spec-clarify <spec-id>`
- 分析：`/spec-analyze [spec-id]`
- 实现后收敛：`/spec-converge <spec-id>`
- 规格技能位于 `.claude/skills/`；Zoder 运行时的项目技能放在 `.agents/skills/`。
