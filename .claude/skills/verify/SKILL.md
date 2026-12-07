---
name: verify
description: Use when a change is ready and you must prove it works before reporting done. Runs the narrowest build/test/e2e set for the files touched, then the full presubmit for cross-cutting changes.
allowed-tools: Read, Grep, Glob, Bash(npm:*), Bash(cargo:*), Bash(powershell:*), Bash(git:*)
argument-hint: "[可选：改动范围，如 ui / tauri / patches]"
---

# Verify

## 步骤

1. `git status --short` 和 `git diff --stat`，确认改动范围；忽略 `.build/`、`node_modules/`、`target/`。
2. 按 `CLAUDE.md` 的验证矩阵选最小集合：
   - 只改 `ui/src/**` → `npm --prefix ui test -- --run` + `npm --prefix ui run build`
   - 只改 `apps/desktop/src-tauri/src/**` → `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`
   - 改 `patches/goose/**` 或 sidecar 构建 → `scripts/build-goose.ps1` + `scripts/test-goose-patches.ps1 -Full`
   - 跨层或发布相关 → 完整 `scripts/presubmit.ps1`
3. 先跑窄的；失败就停下修，不要继续堆命令。
4. 报告时贴出实际执行的命令和关键输出；没有输出就不要说“通过”。

## Gotchas

- `presubmit.ps1` 会复制 sidecar 二进制，**必须先关闭 Zoder**，否则文件被占用直接失败。
- `npm run test:e2e` 会先构建 UI，耗时明显；只有改动影响界面行为时才需要。
- Rust 测试在 CI 里用的是 stub sidecar；本地没有二进制时先跑 `scripts/build-goose.ps1`。
- `cargo clippy` 是 `-D warnings`，任何 warning 都算失败。
- 任何声称“已验证”的结论都必须对应本次会话里真实跑过的命令。
