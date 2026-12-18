# 内置智能体后端 Fork 与模型可靠性 — Tech

- 关联 `PRODUCT.md`：`docs/specs/provider-reliability/PRODUCT.md`

## 现状代码

- `scripts/build-goose.ps1`：重置 `.build/goose` 到 pinned tag、按顺序应用 `patches/goose/*.patch`、构建 `goose-cli`、以临时文件加原子移动替换 `apps/desktop/src-tauri/binaries/` 下的 sidecar。
- `patches/goose/0001-windows-utf8-shell.patch`：在 Windows 分支为 cmd 注入 `chcp 65001`，为 PowerShell 注入读取/写入编码预置。
- `patches/goose/0002-acp-diff-output.patch`：编辑工具把路径与 old/new 文本写入 structured content，ACP 转换层追加 diff 内容块。
- `apps/desktop/src-tauri/src/goose.rs`：`prepare_goose_home` 按需写入 provider 配置；内置 DeepSeek 预设与默认模型、能力画像表。
- `ui/src/modelMetadata.ts`：离线内置的模型上下文上限与家族徽标，供模型设置页自动填充。
- `scripts/check-patch-compat.ps1`、`scripts/test-goose-patches.ps1`：补丁兼容与目标测试。

## 方案要点

- 不 vendor 上游源码；以补丁加构建脚本管理 fork，保证从干净 tag 可重建（NFR-001、NFR-002）。
- Windows 分支只在命令前拼接代码页与编码预置，改变命令环境而不改命令语义（FR-001）。
- `write` / `edit` 成功后把路径与 old/new 文本放入 structured content；ACP 转换层检测字段并追加 diff（FR-002 至 FR-004）。
- provider 用表驱动写入五个 JSON，默认配置仍指向 DeepSeek 且默认模型为 `deepseek-flash`；DeepSeek 预设列出 `deepseek-flash` 与 `deepseek-v4-pro`（上下文上限 1048576），能力画像同步改用这两个模型键（FR-005、FR-006）。
- 前端元数据表把 DeepSeek 条目改为 `deepseek-flash` 与 `deepseek-v4-pro`（上下文上限 1048576），并继续只在字段为空或等于旧自动填充值时替换（FR-007）。
- 未选方案：直接复制上游源码或在应用内改写模型请求；前者抬高升级成本，后者无法影响 sidecar 工具输出。

## 宪法检查

- [x] I. 规格先行：UTF-8、diff 与五家预置的用户可见行为已写入 PRODUCT。
- [x] II. 验证门禁：补丁内单元测试与构建脚本验收覆盖，`check-patch-compat.ps1 -Pinned` 与 `test-goose-patches.ps1` 属门禁。
- [x] III. 安全边界：provider 配置不写 Key，sidecar 仅本机绑定。
- [x] IV. 补丁与依赖：仅新增最小补丁与构建脚本，不新增运行时依赖。
- [x] V. 许可证与来源：未复制上游源码，只保存 diff。
- [x] VI. 界面与文案：本切片不新增界面文案，diff 由现有 `DiffView` 渲染。
- [x] VII. 简单优先与可回滚：移除对应补丁并重建即可回滚，无新抽象。

**结论**：无违反。

## 风险

- 补丁与上游 tag 绑定，升级 tag 需重新验证全部测试。
- 编码预置对普通管道命令的副作用需要回归。
- 上游构建首次可能抓取 git 依赖，离线环境会失败。

## 测试

- 补丁内单元测试：shell 编码参数、编辑 structured content、ACP diff 转换（FR-001 至 FR-004）。
- `goose.rs` 内联测试：五家配置写入与不覆盖，DeepSeek 预设模型与上下文上限、默认模型（FR-005、FR-006）。
- `ui/src/modelMetadata.test.ts`：DeepSeek 模型上下文上限、徽标与自动填充行为（FR-007、AC-010）。
- 手工：Windows 中文文件读取、工具卡 diff、五家配置存在（AC-001、AC-007）。
- `scripts/check-patch-compat.ps1 -Pinned`（AC-009）。

## 回滚

- 移除或调整 `0001` / `0002` 补丁后重跑 `scripts/build-goose.ps1`，保留旧 sidecar 备份即可回退。
- provider 配置为普通 JSON，删除对应文件即回到默认行为。

## 复杂度跟踪

无。
