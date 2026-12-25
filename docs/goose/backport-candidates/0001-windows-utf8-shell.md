# 0001 Windows UTF-8 外壳（windows-utf8-shell）回推候选

> 基线说明（2026-12-25）：本说明的证据在 `v1.62.0` 上采集。当前固定基线已升级为 `v1.63.0`（`b36eb94`），本补丁在 v1.63.0 构建中仍按序应用成功；**在 `v1.64.0` 上已不可直接应用**（`developer/shell.rs` 冲突），投递前需按上游最新 `main` 重新生成 diff。


- 补丁：`patches/goose/0001-windows-utf8-shell.patch`（64 行，1 个文件）
- 上游提交：`12226d47d49606fae384e3e212c68f08ef862454`（tag `v1.62.0`）
- 结论：**可回推**。在固定提交上干净应用，受影响模块与整 crate 测试均无新增失败，无 Zoder 专属依赖。

## 应用结果

```text
$ git apply --check ../../patches/goose/0001-windows-utf8-shell.patch
CHECK OK
$ git apply ../../patches/goose/0001-windows-utf8-shell.patch
APPLIED
$ git status --porcelain
 M crates/goose/src/agents/platform_extensions/developer/shell.rs
```

补丁 hunk 的行号与固定提交不一致：补丁写的是 `@@ -532,6 +532,18 @@`、`@@ -556,10 +568,15 @@`、
`@@ -837,6 +854,22 @@ mod tests`，而在 `v1.62.0` 上 `async fn sleep_until_deadline` 在第 618 行、
`async fn build_shell_command` 在第 649 行、新增单测落在 1096/1104 行（`grep -n` 实测，行偏移
约 +86）。git apply 依上下文全部命中，无 hunk 失败，说明补丁撰写基线的 `shell.rs` 与该提交
行号不同但上下文一致——回推前建议先 rebase 到 `v1.62.0` 后重新生成补丁，减少上游评审噪声。

## 补丁摘要

在 `crates/goose/src/agents/platform_extensions/developer/shell.rs` 增加两个 `#[cfg(windows)]` 项：

- `POWERSHELL_UTF8_PRELUDE`：一段 PowerShell 前置串，把 `$PSDefaultParameterValues` 的
  `Get-Content:Encoding`、`Set-Content:Encoding`、`Out-File:Encoding` 三项都设为 `utf8`，
  并把 `[Console]::OutputEncoding` 与 `$OutputEncoding` 置为 UTF-8。
- `windows_command_line(shell_stem, command_line)`：`pwsh`/`powershell` 前缀前置串，`cmd` 前缀
  `chcp 65001 >NUL &`，其他 shell 原样返回。

`build_shell_command` 的 Windows 分支改为 `-Command <windows_command_line(...)>` 与
`/C <windows_command_line(...)>`（两个调用点都在既有的 `#[cfg(windows)]` 块内，非 Windows 编译
不受影响）。另加 2 个 `#[cfg(windows)]` 单测。

## 行为变化

- Windows 上经 PowerShell / cmd 执行的每条命令都会带上 UTF-8 前置；工具输出里的中文等非 ASCII
  文本不再因活动代码页（如 936）被破坏，`Get-Content`/`Set-Content`/`Out-File` 的默认编码变为 UTF-8。
- 用户可见副作用：PowerShell 命令串变长（每条命令前面多出约 250 字符的前置），命令回显/日志里
  能看到前置串；`chcp 65001 >NUL &` 只影响该子进程会话。
- 前置会把 PowerShell 的参数默认值强制改为 utf8，即使用户在自己命令里期望别的默认编码
  （显式 `-Encoding` 仍可覆盖）。

## 触及文件

| 文件 | 性质 |
|---|---|
| `crates/goose/src/agents/platform_extensions/developer/shell.rs` | 新增 2 个 `#[cfg(windows)]` 辅助项、改 2 个调用点、加 2 个单测 |

上游既有文件，无新模块、无新依赖、无公开 API 变更（两个辅助项均为私有）。

## 测试证据

环境：固定提交自带 `rust-toolchain.toml` 指定 1.99.0（本地已装：`cargo 1.99.0 (5f94df478 2026-08-27)`、
`rustc 1.99.0 (b940084d7 2026-09-28)`），`--offline`，`CARGO_TARGET_DIR` 指向工作区外。

`goose` 的**测试目标**比库目标多引入 crypto 依赖：`[dev-dependencies]` 里直接列了
`aws-lc-rs`（`crates/goose/Cargo.toml:289`，`features = ["non-fips"]`），另有
`goose-roaming → iroh → noq` 路径；两者最终都落到 `aws-lc-sys`，它在 Windows 上要求 NASM，
而本机无 NASM。aws-lc-sys 0.47.0 自带预编译 `.obj`
（registry 内 `builder/prebuilt-nasm/`），因此用 `AWS_LC_SYS_PREBUILT_NASM=1` 走「本地预编译对象」
分支：无需 NASM、无需联网、不改变加密后端选型（关闭汇编的 `AWS_LC_SYS_NO_ASM` 未使用）。
这是验证环境的一次性规避，不影响补丁内容。

1. 受影响模块（`developer::shell`，含 shell 流式输出子模块）：

```text
$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib agents::platform_extensions::developer::shell
running 35 tests
test agents::platform_extensions::developer::shell::tests::powershell_command_line_forces_utf8_defaults ... ok
test agents::platform_extensions::developer::shell::tests::cmd_command_line_sets_code_page ... ok
test agents::platform_extensions::developer::shell::tests::shell_executes_command ... ok
...（其余 33 个既有测试全部 ok）
test result: ok. 35 passed; 0 failed; 0 ignored; 0 measured; 2135 filtered out; finished in 0.13s
```

`shell_executes_command` 是真实起 shell 执行命令的用例，正好覆盖被改动的 `build_shell_command` 路径。

2. `goose` crate 全量 lib 测试，打补丁前后对照（同一提交、同一 target 目录）：

```text
$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib          # 打补丁后
test result: FAILED. 2132 passed; 38 failed; 0 ignored; 0 measured; 0 filtered out; finished in 44.52s

$ git checkout -- . && git clean -fdq crates                              # 还原后
$ AWS_LC_SYS_PREBUILT_NASM=1 cargo test -p goose --offline --lib
test result: FAILED. 2130 passed; 38 failed; 0 ignored; 0 measured; 0 filtered out; finished in 50.04s
```

- 通过数 +2 = 本补丁新增的两个单测；失败数不变（38 → 38）。
- 两次运行的失败名单 `diff` 结果为空，即**失败集合完全相同**，均为固定提交在 Windows 上的既有失败
  （hooks 生命周期、plugins/sources 分隔符、`providers::command_auth`、`summarize` 绝对路径等），
  与本补丁无关。

## Zoder 专属依赖

无。全文检索 `ZODER_`/`broker`/`worktree`/`trust`/`builtins/`/`tauri`/`localhost:`/`X-Secret-Key`/
`SECRET_ENV` 命中 0 次；未依赖任何前置 Zoder 补丁（在纯净 `v1.62.0` 上可直接应用与测试）。
`GOOSE_SHELL` 等命名出现在补丁上下文里，但属上游既有代码，补丁本身未引入环境变量。

## 已发布的上游 issue（2026-12-25）

- issue：[#14540 Windows: developer__shell mangles non-ASCII output and file contents under the system code page](https://github.com/aaif-goose/goose/issues/14540)
- 发布文本按 goose 的 bug report 模板从下方草案改写为问题导向（现象/复现/期望/环境/额外上下文），删去代码级实现细节；草案原文保留于下。

### 原草案（发布前，PR 描述体）

> **Title:** fix(shell): force UTF-8 for PowerShell and cmd on Windows
>
> On Windows, `developer__shell` inherits the OEM code page (e.g. 936/437). Chinese/Japanese output comes
> back mojibake, and `Get-Content`/`Out-File` write in the ANSI code page, so files that the agent reads
> and writes are silently re-encoded. This patch prefixes PowerShell invocations with a small prelude that
> sets `$PSDefaultParameterValues` encodings and `[Console]::OutputEncoding`, and prefixes `cmd`
> invocations with `chcp 65001 >NUL &`. It is `#[cfg(windows)]`-only, leaves POSIX shells untouched, and
> adds two unit tests. Trade-off: the prelude is visible in the command string of every call (~250 chars)
> and the `chcp` line appears in shell output capture.

## 风险

- **前置串出现在每条命令前**：影响命令回显、日志与（潜在的）命令审批 UI；上游可能要求改用
  「不改变命令行、只改子进程环境」的方案（例如给 PowerShell 设 `$env:PYTHONIOENCODING` 之类只覆盖
  子进程，或对 cmd 用 `chcp` 的替代方式）。提案里应显式说明这一点。
- **测试只在 Windows 编译**：两个单测都是 `#[cfg(windows)]`，上游 Linux/macOS CI 不会执行；可把
  纯函数 `windows_command_line` 改为不依赖平台、用 `cfg(test)` 覆盖，或增加一个跨平台用例。
- **默认编码被强制**：用户若依赖 ANSI 默认编码写文件（GBK 场景）会被改变；显式 `-Encoding` 可覆盖，
  但属行为变更，需要在上游提案中写清迁移方式。
- **PowerShell 版本兼容**：`[System.Text.UTF8Encoding]::new()` 需要 PS5.1+（`::new()` 语法在
  PowerShell 5.0 起可用）；仓库支持的 Windows 版本默认满足，但提案中应给出最低 PS 版本。
- **调用点传参**：`match shell_stem.as_str()` 的 `"pwsh" | "powershell"` 分支里把字面量 `"powershell"`
  传给 `windows_command_line`，而不是透传 `shell_stem`；行为等价（两支都是加同一前置串），只是可读性
  问题，上游评审可能要求改为 `windows_command_line(&shell_stem, ...)`。
