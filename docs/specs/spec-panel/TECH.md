# 规格面板 — Tech

- 关联 `PRODUCT.md`：`docs/specs/spec-panel/PRODUCT.md`

## 现状代码

- `ui/src/components/RightPanel.tsx`：右侧文件面板；已有 `selectedFile`、`fileContent`、`openFile(path, line)` 和 FilePreview/大纲。
- `ui/src/components/FilePreview.tsx`：文件视图、编辑、预览和行定位。
- `ui/src/specs.ts`：新增规格路径识别、章节/需求/任务解析与摘要。
- `ui/src/components/SpecPanel.tsx`：新增规格面板与 PRODUCT/TECH/TASKS 三个视图。
- `ui/src/i18n.ts`：新增面板文案与状态翻译。

## 方案要点

- `specIdFromPath` 识别 `docs/specs/<id>/{PRODUCT,TECH,TASKS}.md`；`RightPanel` 据此显示「规格 / 文件」切换。
- 选中文件内容直接复用 `fileContent`；兄弟文件通过 `invoke("read_workspace_file", { workspace, relative })` 读取，失败按缺失处理。
- `parseSpec` 解析章节、`FR/NFR/AC/SC`、宪法检查与任务阶段；行号按章节正文起始行计算。
- 点击条目调用 `RightPanel` 内部的 `openFile(path, line)`，复用 `pendingLine` 与 FilePreview 的 `initialLine`。
- 不新增后端命令；不持久化面板状态。

## 宪法检查

- [x] I. 规格先行：本规格记录用户可见行为。
- [x] II. 验证门禁：`specs.test.ts`、`SpecPanel.test.tsx`、`RightPanel.test.tsx`、`i18n.test.ts` 覆盖；全量 UI 测试与构建通过。
- [x] III. 安全边界：只读工作区内文件，不写文件、不执行命令。
- [x] IV. 补丁与依赖：无 goose 补丁、无新增依赖、无新后端命令。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：面板文案走 `t()`，中英文同时补齐；沿用现有面板样式。
- [x] VII. 简单优先与可回滚：轻量解析 + 现有文件读取；移除切换与分支即可回滚。

**结论**：无违反。

## 风险

- 解析器是轻量实现，只识别约定章节和 ID；非标准格式会显示为空或部分内容。
- 行号基于当前文件内容；文件在外部被修改后，需要重新打开文件刷新。
- 大型规格会渲染较多条目，当前没有虚拟列表；对现有规格规模足够。
- 浏览器模式没有工作区文件能力，规格面板只在桌面端文件面板可用。

## 测试

- `ui/src/specs.test.ts`：路径识别、PRODUCT/TECH/TASKS 解析、覆盖率、阶段与进度、缺失文档。
- `ui/src/components/SpecPanel.test.tsx`：产品/技术/任务视图、点击跳转、空状态。
- `ui/src/components/RightPanel.test.tsx`：规格/文件切换、规格视图渲染。
- `ui/src/i18n.test.ts`：新增文案有英文翻译。
- 全量 `npm --prefix ui test -- --run` 与 `npm --prefix ui run build` 通过。

## 回滚

- 移除 `RightPanel` 中的规格切换与 `SpecPanel` 分支，恢复原有 FilePreview 路径；无持久化数据或后端状态需要清理。

## 复杂度跟踪

无。
