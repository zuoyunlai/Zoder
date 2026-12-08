# ADR-0002：引擎设置清单单一事实来源

- 状态：已采纳
- 日期：2026-12-08
- 相关代码：`ui/src/settings/engine.json`、`apps/desktop/src-tauri/src/engine_settings.rs`、`scripts/check-engine-settings.mjs`

## 背景

引擎设置同时出现在三处：React 设置页的字段与标签、Rust 的读写与校验、`docs/engine-settings.md` 的说明。任何一处手改都会漂移：UI 显示一个键，Rust 不认；文档列了默认值，代码没有；新增设置忘记加 i18n。

## 决策

1. **唯一清单是 `ui/src/settings/engine.json`**。每项包含：
   - `key`（goose 配置键）、`field`（前端字段名）、`type`；
   - `default`、`label`、`placeholder`、`desc`、`group`；
   - 约束（`min` / `minExclusive` / `max` / `values`）；
   - `dependsOn`、`clearWhenDisabled`、`role`、`format`；
   - `introduced`（引入版本）。
2. **Rust 直接嵌入清单**。`engine_settings.rs` 用 `include_str!("../../../../ui/src/settings/engine.json")`，读写与校验都从同一份 JSON 取定义；不再维护第二份键表。
3. **文档是生成物**。`docs/engine-settings.md` 首行注明由 `node scripts/check-engine-settings.mjs --write` 生成，禁止手改。
4. **校验进入 presubmit**。`check-engine-settings.mjs` 检查 schema、版本、默认值、约束、依赖、i18n 与 UI 硬编码；`check-engine-settings.test.mjs` 覆盖校验规则，两者都跑在 `scripts/presubmit.ps1`。
5. **新增设置只改清单**。前端从清单渲染字段，Rust 从清单校验值；只允许在确实需要自定义控件时写组件分支，并保留清单项。

## 备选方案

- **TS 常量 + Rust 手写键表**：仍有两份定义，Rust 无法在编译期发现漂移。
- **YAML 配置 + 生成代码**：生成链路更长，Windows 上额外依赖 YAML 解析器。
- **运行时读取 JSON**：需要处理文件缺失、损坏和打包资源路径；`include_str!` 在编译期就能发现格式错误。
- **仅文档生成**：不能阻止 Rust 接受未知键或 UI 漏字段。

## 影响

- 改设置项时不能只改 UI；漏改清单会导致 `check-engine-settings` 或 Rust 测试失败。
- Rust 的校验只实现清单当前使用的类型子集（bool/int/number/url/enum/string）；新增类型要同时扩展两端。
- `introduced` 与 `scripts/check-versions.ps1` 关联，版本升级时需检查。
- 生成文档与清单可能短暂不同步；presubmit 会失败，运行 `--write` 后复查 diff。

## 回滚

- 清单本身损坏时，恢复上一版 `engine.json`；Rust 的 `include_str!` 会在编译期报错，不会带病发布。
- 生成文档过期不影响运行时，但不得手改生成物；重新生成即可。
- 如需临时禁用某项，优先在 UI 隐藏或加 `dependsOn`，不要从清单删除后保留旧代码。

## 验证

- `node scripts/check-engine-settings.mjs` 与 `node --test scripts/check-engine-settings.test.mjs`。
- `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml engine_settings`。
- `powershell -File scripts/check-versions.ps1`。
