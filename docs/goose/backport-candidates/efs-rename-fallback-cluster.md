# EFS / 跨设备 rename 回退簇（0010 + 0033 + 0035 + 0036 + 0038）上游对接草案

- 补丁：`0010-config-save-fallback`（+13/-2）、`0033-permission-save-fallback`（+11/-3）、`0035-command-rule-save-fallback`（+10/-3）、`0036-efs-source-and-cache-fallbacks`（+37/-5）、`0038-plugin-move-efs-fallback`（+29/-10），合计 5 个文件、+100/-23
- 上游提交（本仓固定基线）：`360f14ee4502bc815f57a632632dd516c983e816`（tag `v1.64.0`）
- 上游线程：无（2026-12-25 用 `gh` 检索 `EFS rename`、`ERROR_NOT_SAME_DEVICE`、`windows rename file save`、`encrypted file rename` 均无对应 issue/PR）→ **已于 2026-12-25 提交为 [aaif-goose/goose#14534](https://github.com/aaif-goose/goose/issues/14534)（OPEN）**
- 结论：**可回推，且是当前最干净的普适候选**。同一失败模式在 5 个写入点重复出现，合并成一个上游提案价值最高；不依赖任何 Zoder 专属语义（0035 除外，见下）。

## 失败模式

Windows 上，对位于**重定向目录**或**EFS 加密目录**的文件/目录做 `std::fs::rename` 时，即使源与目标在同一卷，也可能返回 `ERROR_NOT_SAME_DEVICE`（os error 17 / `Improper link` 一类）。goose 的多个写入点把 `rename` 当作唯一原子替换手段，失败即整体报错：

| 写入点 | 文件 | 现状 | 本仓回退 |
|---|---|---|---|
| 配置保存 | `config/base.rs` | `fs::rename(&temp_path, &target_path)?` | 复制 + 删除临时文件，错误链带上原 rename 错误 |
| 权限保存 | `config/permission.rs` | 同上模式的 persist | 复制回退 |
| 命令规则保存 | `permission/command_policy_manager.rs` | `tempfile::NamedTempFile::persist` | 复制回退（**依赖 0006 新增的文件**） |
| 源目录移动 | `sources.rs`、`sources/canonical/registry.rs` | `fs::rename(&dir, &target_dir)` | `copy_dir_recursive` 回退 + 尽力删除原件，删除失败仅告警 |
| 插件目录替换 | `plugins/mod.rs`、`plugins/formats/gemini.rs`、`plugins/formats/open_plugins.rs` | `fs::rename(destination, &backup_plugin_dir)` 等多处 | `copy_dir_all` 回退 + 尽力删除原件，删除失败仅告警 |

## 可回推的四个纯普适补丁与一个依赖补丁

- **0010、0033、0036、0038**：只改上游既有文件，不含 `ZODER_`/broker/端口/技能包；在纯净 `v1.63.0` 上可直接应用，
  且 **2026-12-25 实测这 5 个补丁在 `v1.64.0` 上全部仍可应用**（不在 40 个失败项内），是当前受上游重构影响最小的簇。
- **0035**：依赖 0006 新增的 `permission/command_policy_manager.rs`，**不能单独提**。上游若只接受普适部分，
  该补丁自然消失（因为上游没有那个文件）。

## 零散失败与需要上游决策的点

- 复用点不一致：`config/base.rs` 的 `save` 用 `std::fs::rename`，`permission.rs` 用 `persist`，`sources.rs` 用
  `fs::rename` 后还带 `create_dir_all` 语义——上游若接受，建议收敛到一个内部辅助函数（例如
  `move_or_copy`）而不是在 5 处各写一遍。本仓只是逐处最小改动，未做这个收敛。
- EFS 只是重定向目录的一种；`ERROR_NOT_SAME_DEVICE` 也可能来自跨卷挂载点（junction / symlink）。回退是
  “复制后删除原件”，不是原子操作：中途失败会留下两份，上层需要能接受。
- 目录回退（0036/0038）删除原件失败时只告警，不报错——上游可能要求把告警升级为返回值或明确文档化。

## Zoder 专属依赖

0010/0033/0036/0038：无（全文检索 `ZODER_`/broker/worktree/trust/`builtins/`/tauri/localhost/`X-Secret-Key`/`SECRET_ENV` 命中 0）。
0035：无 Zoder 专属符号，但依赖 0006 新增文件，脱离 0006 无法应用。

## 已发布的上游 issue（2026-12-25）

发布地址：[aaif-goose/goose#14534](https://github.com/aaif-goose/goose/issues/14534)（按 bug report 模板；正文与本节的草稿基本一致，措辞上删去了“已有单元测试覆盖”的说法——本簇补丁实际没有单测，验证是 Windows 手动进行的）。以下为发布时的草稿原文，保留作记录。

> **Title:** fix: fall back to copy when `fs::rename` fails with `ERROR_NOT_SAME_DEVICE` (Windows redirected / EFS directories)
>
> **Problem.** On Windows, `std::fs::rename` between two paths on the same volume can still fail with
> `ERROR_NOT_SAME_DEVICE` when the directory is redirected or EFS-encrypted. goose calls `fs::rename`
> (or `NamedTempFile::persist`) as the only way to replace a file or move a directory in at least five
> places: config save (`config/base.rs`), permission save (`config/permission.rs`), source directory move
> (`sources.rs`, `sources/canonical/registry.rs`), and plugin directory replacement (`plugins/mod.rs`,
> `plugins/formats/gemini.rs`, `plugins/formats/open_plugins.rs`). In each of them a failure aborts the
> whole save / move / install, so on those machines preferences cannot be saved, permissions cannot be
> updated, and plugins cannot be installed — with a generic os error 17.
>
> **Proposed fix.** When `rename` fails, fall back to copying the file or directory and then removing the
> original; if removing the original fails, warn rather than fail the save. Preserve the original rename
> error in the message so diagnostics still show why the fallback was taken. The directory variant
> needs a recursive copy helper; the file variant is a `fs::copy` plus cleanup of the temp file.
>
> **Scope.** Purely a portability fix: no behaviour change on Linux/macOS, no new config. The copy
> fallback is not atomic, so on failure the caller should treat the destination as authoritative; happy
> to adjust if maintainers prefer a shared `move_or_copy` helper rather than the five call-site changes
> as written.

## 风险

- **上游 v1.64.0 的兼容性已知**：这 5 个补丁在 v1.64.0 上全部可应用（2026-12-25 实测），但上游 `main`
  仍在演进，提 PR 前需按最新 `main` 重新生成 diff。
- **5 处重复实现**：上游评审大概率要求收敛为一个辅助函数；本仓为了让每个补丁可单独回滚而没有收敛。
- **非原子回退的语义**：复制 + 删除不是原子操作，崩溃时会留下两份；上游可能要求更严格的保证。
- **0035 不能随簇提**：它依赖 0006 新增的文件，提交时必须从提案里剔除，否则会被要求拆分。
