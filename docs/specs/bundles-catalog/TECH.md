# 集合包与 catalog — Tech

- 关联 `PRODUCT.md`：`docs/specs/bundles-catalog/PRODUCT.md`

## 现状代码

- `ui/src/bundles.ts`：集合包与 catalog 类型、解析、SHA-256、篡改校验。
- `ui/src/components/settings/BundleSettings.tsx`：导出、导入、catalog 浏览与导入。
- `ui/src/components/SettingsDialog.tsx`：新增“集合包”设置分区。
- `apps/desktop/src-tauri/src/skill_collection.rs`：`fetch_remote_text` 复用现有 URL 白名单、20 秒超时与 1 MB 上限。
- `ui/src/skillsLock.ts`、`ui/src/recipeSources.ts`：导入后记录技能锁与配方来源。

## 方案要点

- 导出：逐个 `exportSkill` 得到技能 JSON，逐个读取配方定义；`skillBundleItem` / `recipeBundleItem` 计算哈希（FR-001）。
- 导入：`parseBundle` 校验结构与版本，`verifyBundle` 逐条比对哈希；任何不匹配直接拒绝（FR-002、FR-005）。
- 技能导入复用 `store.importSkill`，选择全局或项目；配方用 `saveRecipe` 新建并记录 `bundle:<name>` 来源（FR-003）。
- 条目失败收集到 `failures`，其余继续；技能锁与配方来源写入失败不回滚已导入内容（FR-004）。
- catalog：`fetch_remote_text` 拉取 JSON，`parseCatalog` 校验 http(s) 与字段；点击条目再次拉取并走同一导入流程（FR-005、NFR-002）。
- 明确不做签名；界面提示集合包未签名（NFR-003）。

## 宪法检查

- [x] I. 规格先行：导出/导入/catalog 行为与非目标已写入 PRODUCT。
- [x] II. 验证门禁：解析、哈希篡改、组件导入与 catalog 校验测试；UI 测试与构建通过。
- [x] III. 安全边界：远程 URL 拒绝本机/内网、限制大小与超时；不执行集合包代码。
- [x] IV. 补丁与依赖：无新 npm 依赖、无 sidecar 命令；复用现有下载模块。
- [x] V. 许可证与来源：未复制外部代码。
- [x] VI. 界面与文案：文案走 `t()`，中英文同时补齐。
- [x] VII. 简单优先与可回滚：集合包是纯 JSON；移除设置分区即可回滚。

**结论**：无违反。

## 风险

- 未签名：哈希只能检测篡改，不能证明作者或来源；界面已提示。
- 全量导出会把所有技能/配方写入一个 JSON；大仓库可能接近 1 MB 下载上限（catalog）或 4 MB 集合包上限。
- catalog 依赖外部托管可用性；加载失败只影响当前操作。
- 导入配方总是新建，重复导入会产生副本，不做版本合并。

## 测试

- `ui/src/bundles.test.ts`：构建/解析/校验、篡改拒绝、catalog 校验（FR-001、FR-002、FR-005）。
- `ui/src/components/settings/BundleSettings.test.tsx`：导出、哈希导入、篡改拒绝（FR-001 至 FR-003）。
- `ui/src/i18n.test.ts`：新增文案有英文翻译。
- `apps/desktop/src-tauri/src/skill_collection.rs`：URL 白名单与大小上限既有测试。

## 回滚

- 移除 `SettingsDialog` 的集合包分区与 `BundleSettings`；`fetch_remote_text` 与 bundle 模块可保留但不调用。

## 复杂度跟踪

- 未引入签名/密钥管理或 catalog 服务；先做本地可传递的带哈希集合包，避免供应链承诺。
