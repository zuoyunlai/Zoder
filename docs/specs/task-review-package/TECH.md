# 任务简报与审查包 — Tech

- 关联 `PRODUCT.md`：`docs/specs/task-review-package/PRODUCT.md`

## 现状代码

- `apps/desktop/src-tauri/src/review_package.rs`：审查包构建、引用校验、id 清洗、截断与写文件命令。
- `apps/desktop/src-tauri/src/main.rs`：注册审查包命令。
- `ui/src/ledger.ts`：账本解析，保留可选的简报路径与 base/head。
- `ui/src/useLedger.ts`：账本读取的共享钩子。
- `ui/src/components/TaskLedger.tsx`：查看简报与生成审查包入口。
- `ui/src/components/SubagentPanel.tsx`：子代理进度旁的账本摘要。
- `apps/desktop/src-tauri/skills/sdd.md`、`apps/desktop/src-tauri/skills/plan.md`：技能文档中的简报与审查包约定（2026-12-25 由 Zoder 随包投放，经 `skill_pack.rs` 写入 goose 配置目录 `skills/`；不再由 goose 补丁承载）。

## 方案要点

- 审查包按固定模板拼接提交列表、变更统计与差异；只对差异段施加字节上限并在字符边界截断（FR-002、NFR-001）。
- 引用校验限定 4 到 40 位十六进制；git 以参数数组调用并设置禁用交互与系统配置（FR-005）。
- 任务 id 清洗保留 `[A-Za-z0-9._-]`，其余替换为 `-`，空值回退为 `task`（FR-004）。
- 写文件前创建工作区下的审查目录，返回相对路径与是否截断（FR-002、FR-003）。
- 简报路径经现有工作区文件读取命令读取，越界由该命令拒绝（FR-007）。
- 共享钩子把账本读取从账本组件抽到一处，供任务账本与子代理面板复用（FR-008）。
- 未选方案：在应用内维护或回写账本；账本归模型所有，应用回写会造成双向写入冲突。

## 宪法检查

- [x] I. 规格先行：简报查看、审查包生成与摘要展示已写入 PRODUCT。
- [x] II. 验证门禁：Rust 单测、组件测试与 presubmit 覆盖。
- [x] III. 安全边界：引用与路径校验先行，审查包限制在工作区内。
- [x] IV. 补丁与依赖：文档补丁最小，不新增依赖。
- [x] V. 许可证与来源：未复制外部源码。
- [x] VI. 界面与文案：新增文案走 `t()`，中英文成对。
- [x] VII. 简单优先与可回滚：复用账本与文件读取命令；移除入口即回退。

**结论**：无违反。

## 风险

- 超大仓库的 git 差异仍可能耗时，需靠字节上限与错误处理兜底。
- 任务 id 清洗规则若过宽可能产生同名文件，需要文档约定。
- 账本由模型写入，字段缺失时界面要优雅降级。

## 测试

- `review_package.rs` 内联测试：构建内容、非法引用、非 git 目录、截断、id 清洗、写文件（FR-002 至 FR-006、NFR-001）。
- `ui/src/ledger.test.ts`：简报字段保留与缺失兼容（FR-001）。
- `TaskLedger.test.tsx`：查看简报、生成审查包与截断提示（FR-001 至 FR-003）。
- `SubagentPanel.test.tsx`：账本摘要（FR-008）。
- `scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat` 与 UI 构建（SC-002）。

## 回滚

- 移除任务账本与子代理面板中的入口即可隐藏功能，命令保留但不再调用。
- 审查包为普通 Markdown 文件，删除 `.zoder/sdd/reviews/` 即清理。
- 账本字段为可选，移除后旧账本仍可解析。

## 复杂度跟踪

无。
