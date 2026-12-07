---
name: release
description: Use when preparing a Zoder release — version bump, notices, sidecar build, installer, updater manifest, and tag checks.
allowed-tools: Read, Edit, Grep, Glob, Bash(git:*), Bash(powershell:*), Bash(npm:*), Bash(python:*)
argument-hint: "[版本号，如 0.1.2]"
---

# Release

## 步骤

1. 确认工作区干净：`git status`；未提交的改动先处理，不要在脏树上发版。
2. 对齐版本号（根 `package.json`、`ui/package.json`、`apps/desktop/src-tauri/tauri.conf.json`、`Cargo.toml`）：
   `powershell -File scripts/check-versions.ps1`。
3. 关闭 Zoder，跑完整预提交：`scripts/presubmit.ps1`。
4. 重建 sidecar：`powershell -File scripts/build-goose.ps1`。
5. 刷新第三方声明：`python -I scripts/generate-notices.py`。
6. 构建安装包：`powershell -File scripts/build-installer.ps1`。
7. 按 `.github/workflows/release.yml` 生成 updater manifest 并发布。

## Gotchas

- 版本检查覆盖多处文件，漏一处会在 CI 的第一步失败。
- sidecar 构建有单实例锁；残留锁先确认没有构建进程，不要直接删。
- 发布版必须启用 CSP；签名与更新通道见 `docs/signing.md`。
- 研究/借鉴报告和 `eval/` 不进入发布提交。
