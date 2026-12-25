# Zoder

Windows x64 桌面智能体。Tauri 2 外壳 + 自研 React UI，通过 ACP WebSocket 连接内置智能体后端（goose 1.63.0 sidecar，经 `patches/goose/*.patch` 定制）。

## 不变量

- 只支持 Windows x64；密钥存储、单实例、文件监听没有其他平台的实现。
- 后端能力（模型、工具、MCP、会话存储）由 sidecar 提供；本仓库负责界面、主题、密钥和进程生命周期。
- `apps/desktop/src-tauri/binaries/zoder-engine-*.exe` 由 `scripts/build-goose.ps1` 生成，不提交。
- `.build/` 是构建脚手架，会被脚本重置，永远不要在里面改代码。
- 研究 / 借鉴 / 反哺报告只保留在本地，不提交、不推送。

## 命令

完整预提交（需要先关闭 Zoder，Rust 测试会复制 sidecar）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1
```

日常快速验证（跳过 e2e 和 patch 兼容）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat
```

单独跑：

```powershell
npm --prefix ui test -- --run
npm --prefix ui run build
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
```

端到端（会先构建 UI，使用本机 Chrome）：

```powershell
npm run test:e2e
```

重建 sidecar（重置 `.build/goose` 到 tag `v1.63.0`、应用 patch、构建并原子替换二进制）：

```powershell
powershell -File scripts/build-goose.ps1
```

patch 相关：

```powershell
powershell -File scripts/check-patch-compat.ps1 -Pinned
powershell -File scripts/test-goose-patches.ps1 -Full
```

版本一致性：`powershell -File scripts/check-versions.ps1`。

## 结构

| 路径 | 说明 |
| --- | --- |
| `ui/src/state/store.ts` | Zustand 单一 store；新增状态先在这里定义 action |
| `ui/src/acp/` | ACP 连接、消息解析、transcript 模型 |
| `ui/src/components/` | 组件与同目录 `.test.tsx` |
| `ui/src/i18n.ts` | 全部界面文案；中英文必须同时加 |
| `apps/desktop/src-tauri/src/` | Tauri 命令、sidecar 生命周期、密钥、hook 读取 |
| `patches/goose/` | 对 goose v1.63.0 的补丁，按文件名顺序应用 |
| `scripts/` | 构建、校验、评测脚本 |
| `docs/specs/` | 结构化规格（`check-specs.mjs` 校验章节） |
| `docs/adr/` | 架构决策记录：背景、决策、替代方案、影响、回滚 |
| `docs/runbook.md` | 构建、验证、补丁、发布与故障恢复手册 |
| `docs/compatibility/claude-code-compat.md` | Claude Code 格式与事件的事实基线 |
| `docs/superpowers/plans/` | 实施计划 |
| `docs/product-strategy.md` | 产品定位、支柱、阶段路线、指标与取舍（不是规格） |

## 约定

- **i18n**：任何用户可见字符串都走 `ui/src/i18n.ts`，中英文成对添加；`i18n.test.ts` 会扫描源码检查漏译。
- **脱敏三处一致**：`ui/src/redaction.ts`、`apps/desktop/src-tauri/src/redaction.rs`、`patches/goose/*-redact-token-patterns.patch` 的规则必须同步，`scripts/check-redaction-parity.ps1` 会比对。
- **引擎设置**：`ui/src/settings/engine.json` 是唯一清单；`docs/engine-settings.md` 由 `scripts/check-engine-settings.mjs --write` 生成，改清单而不是改生成物。
- **UI 测试**：与源码同目录的 `*.test.ts(x)`，用 Testing Library；不要只测纯函数而漏掉交互路径。
- **Rust**：命令注册在 `main.rs`；新增命令要有对应测试或说明为什么不需要。
- **shell / 进程**：不要覆盖正在运行的二进制，构建脚本已用临时文件 + 原子替换，绕开它会导致文件锁。
- **补丁**：改 `patches/goose/` 后必须跑 `build-goose.ps1` 和 `test-goose-patches.ps1`；不要直接改 `.build/goose`。

## 验证矩阵

| 改动位置 | 至少跑 |
| --- | --- |
| `ui/src/**` | `npm --prefix ui test -- --run` + `npm --prefix ui run build` |
| `apps/desktop/src-tauri/src/**` | `cargo fmt --check` + `cargo clippy -D warnings` + `cargo test` |
| `patches/goose/**` 或 `scripts/build-goose.ps1` | `scripts/build-goose.ps1` + `scripts/test-goose-patches.ps1 -Full` |
| 版本号 / 发布相关 | `scripts/check-versions.ps1` + `scripts/presubmit.ps1` |
| 仅文档 | 无需构建；但引用路径要真实存在 |

## 不要做

- 不要提交 `.build/`、`binaries/`、`node_modules/`、`target/` 或任何 `*borrowing-report.md` / `*研究*.md`。
- 不要在 `ui/src` 里硬编码中文；不要在 Rust 里拼用户可见文案。
- 不要为了通过测试放宽 `i18n.test.ts` 或 `check-redaction-parity.ps1` 的校验。
- 不要在未跑 presubmit 的情况下声称“已验证”。
