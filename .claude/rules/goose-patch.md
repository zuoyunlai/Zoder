---
paths:
  - "patches/goose/**"
  - "scripts/build-goose.ps1"
  - "scripts/check-patch-compat.ps1"
  - "scripts/test-goose-patches.ps1"
---

# goose 补丁规则

## 基线

- 补丁针对 goose tag `v1.62.0`；`.build/goose` 每次构建都会被重置到该 tag。
- 不要直接修改 `.build/goose` 里的文件，改动一定丢；所有定制写进 `patches/goose/*.patch`。
- 补丁按文件名顺序应用；新增补丁要保证顺序无关或显式命名排序。
- 构建启用的 features：`acp-http,rustls-tls,system-keyring,bundled-mcp,scheduler,tree-sitter,platform-apps,chat-recall,code-mode`。

## 改动后必须验证

```powershell
powershell -File scripts/build-goose.ps1
powershell -File scripts/test-goose-patches.ps1 -Full
powershell -File scripts/check-patch-compat.ps1 -Pinned
```

- `build-goose.ps1` 同一时间只允许一个实例；出现锁文件先确认没有残留构建进程。
- 补丁冲突时先看 `scripts/check-patch-compat.ps1` 的输出，不要手工强行贴代码。

## 边界

- 不要复制上游源码进本仓库；补丁只保留最小 diff。
- 改 ACP 行为时同步更新 `docs/compatibility/claude-code-compat.md`。
- 改脱敏规则时同步 `patches/goose/*-redact-token-patterns.patch`、Rust 与 UI 三处。
