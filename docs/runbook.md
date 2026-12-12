# Zoder 运行手册

面向在本机重复构建、验证和发布 Zoder 的人或 Agent。只写 Windows x64 + PowerShell 的步骤；其他平台没有完整实现。

## 0. 前置检查

- Node.js ≥ 20.19，Rust stable，`cargo` 在 PATH。
- 安装包、Rust 测试和 sidecar 构建前先退出 Zoder：运行中的 `zoder-desktop` / `zoder-engine.exe` 会锁住二进制。
- 不要手改 `.build/`；构建脚本会重置它。
- 不要提交 `.build/`、`binaries/`、`node_modules/`、`target/`、`*borrowing-report.md`、`*研究*.md`。

```powershell
Get-Process zoder-desktop, zoder-engine -ErrorAction SilentlyContinue
node --version
cargo --version
```

## 1. 日常开发

```powershell
npm --prefix ui install
npm --prefix ui run dev
```

另开终端启动桌面端：

```powershell
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml
```

需要指定工作区时：

```powershell
$env:ZODER_WORKSPACE='G:\rustcode'
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml
```

## 2. 验证

按改动位置选最小集合；跨层或发布相关跑完整 presubmit。

```powershell
npm --prefix ui test -- --run
npm --prefix ui run build
```

```powershell
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

```powershell
npm run test:e2e
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1
```

日常快速验证（跳过 e2e 与 patch 兼容）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat
```

验证结论只写实际跑过的命令和输出；没跑就不说“已验证”。

## 3. 重建 sidecar

改动 `patches/goose/**`、`scripts/build-goose.ps1`，或需要最新的内置后端时：

```powershell
powershell -File scripts/build-goose.ps1
powershell -File scripts/test-goose-patches.ps1 -Full
powershell -File scripts/check-patch-compat.ps1 -Pinned
```

构建脚本会：

1. 把 `.build/goose` 重置到 tag `v1.62.0`；
2. 按文件名顺序应用 `patches/goose/*.patch`；
3. 用固定 features 构建；
4. 用临时文件 + 原子替换更新 `apps/desktop/src-tauri/binaries/zoder-engine-x86_64-pc-windows-msvc.exe`。

不要直接改 `.build/goose`；补丁冲突时修 `patches/goose/` 下的 patch，再重跑构建。不要覆盖正在运行的二进制。

## 4. 可重复的补丁循环

1. 在 `patches/goose/` 修改或新增 patch；
2. 跑 `scripts/build-goose.ps1`；
3. 跑 `scripts/test-goose-patches.ps1 -Full`；
4. 跑 `scripts/check-patch-compat.ps1 -Pinned`；
5. 改的是行为而不是版本兼容时，补对应 Rust/UI 测试。

## 5. 版本与发布

```powershell
powershell -File scripts/check-versions.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1
```

生成安装包：

```powershell
powershell -File scripts/build-installer.ps1
```

输出：`apps/desktop/src-tauri/target/release/bundle/nsis/Zoder_<version>_x64-setup.exe`。

签名与自动更新变量见 [`docs/signing.md`](signing.md) 与 `README.md` 的“打包”小节。发布前确认：

- `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 可用；
- `latest.json`、安装包与签名一起上传；
- 版本号、`ui/src/settings/engine.json` 的 `introduced` 与 `check-versions` 一致；
- 已退出 Zoder，避免 `target\release` 文件锁。

## 6. 评测与矩阵

```powershell
powershell -File scripts/run-provider-matrix.ps1
```

真实模型评测需要可用的 provider Key/余额；结果放 `docs/evaluation/`，不要提交密钥或原始凭据。

## 7. 规格与文档

```powershell
npm run check:specs
npm run test:specs
npm run analyze:specs
npm run test:analyze-specs
npm run check:engine-settings
npm run test:engine-settings
```

- 功能行为先写 `docs/specs/<id>/{PRODUCT,TECH}.md`。
- 不可逆的架构取舍写 `docs/adr/`，从 [`docs/adr/TEMPLATE.md`](adr/TEMPLATE.md) 复制。
- 引擎设置只改 `ui/src/settings/engine.json`；`docs/engine-settings.md` 用 `node scripts/check-engine-settings.mjs --write` 生成。

## 8. 常见故障

| 现象 | 处理 |
|---|---|
| `cargo test` 或安装包构建报文件被占用 | 退出 Zoder，确认 `zoder-engine.exe` 已结束 |
| 补丁应用失败 | 修 `patches/goose/`，不要改 `.build/goose`；再跑 `build-goose.ps1` |
| e2e 端口 4399 / 4173 被占用或报 `EACCES` | 先等上一次运行退出、结束残留的 `fake-agent` / `vite preview`；`EACCES` 多半是 Windows 把整段动态端口划给了 Hyper-V/WSL（`netsh int ipv4 show excludedportrange protocol=tcp`），改设 `ZODER_E2E_PORT` 到一个未保留的端口 |
| UI 构建报缺失翻译 | 在 `ui/src/i18n.ts` 同时补中英文；不要放宽 `i18n.test.ts` |
| 脱敏不一致 | 同步 `ui/src/redaction.ts`、`apps/desktop/src-tauri/src/redaction.rs`、`patches/goose/*-redact-token-patterns.patch` |
| 本地控制连不上 | 确认服务已启动，读取 `%LOCALAPPDATA%\Zoder\local-control.json` 与 token 文件；不要打印 token |
| 会话数据库损坏（`database disk image is malformed`） | 退出 Zoder；先运行 `node scripts/recover-sessions-db-pages.mjs` 试跑，确认恢复数量后加 `--apply`。原库与 WAL 会备份到同目录的 `recovery-pages-*` |
| 配对运行时配置不生效 | 检查 `%LOCALAPPDATA%\Zoder\config.json` 不超过 16 KB、JSON 合法且 feature 值为布尔；刷新配对页，非法配置会回退默认 |

## 9. Agent 提交边界

- 只提交本次改动涉及的路径；工作区可能有其他并行任务的文件。
- 提交前看 `git status` 与 `git diff --cached`，不要把别人的暂存内容带进来。
- 用户没有明确要求时，不提交、不推送、不创建 PR。
- 研究/借鉴/反哺报告只保留本地，不提交、不推送。
