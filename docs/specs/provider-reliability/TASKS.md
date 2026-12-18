# 内置智能体后端 Fork 与模型可靠性 — Tasks

- 关联规格：`docs/specs/provider-reliability/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-03-goose-fork-and-model-reliability.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `patches/goose/0001-windows-utf8-shell.patch` 为 Windows cmd 注入 `chcp 65001`、为 PowerShell 注入读取/写入编码预置，使无 BOM UTF-8 中文不乱码。
- [x] T002 [P] [FR-002, FR-003] 在 `patches/goose/0002-acp-diff-output.patch` 让 `write`/`edit` 成功后把路径与 old/new 文本写入 structured content，失败写入不产生 diff。
- [x] T003 [FR-004] 在补丁的 ACP 转换层把结构化字段追加为 diff 内容块，由 `ui/src/components/DiffView.tsx` 渲染。
- [x] T004 [FR-005] 在 `apps/desktop/src-tauri/src/goose.rs` 的 `prepare_goose_home` 按需写入五家 provider 配置文件，已存在时不覆盖用户修改。
- [x] T005 [P] [FR-006] 默认 `config.yaml` 继续指向 DeepSeek，保证 DeepSeek 会话可对话。
- [x] T006 [NFR-001] 在 `scripts/build-goose.ps1` 从 pinned tag 重置 `.build/goose`、按文件名顺序应用 `patches/goose/*.patch`、构建并以临时文件加原子移动替换 sidecar，重复执行结果一致。
- [x] T007 [NFR-002] 保证补丁能在 pristine tag 上按顺序应用，不提交上游源码或构建产物；由 `scripts/check-patch-compat.ps1 -Pinned` 与 `scripts/test-goose-patches.ps1` 验证。

## Phase 2: 收敛

- [x] T008 [FR-005, FR-006, FR-007] 把 `apps/desktop/src-tauri/src/goose.rs` 的内置 DeepSeek 预设、默认模型与能力画像更新为 `deepseek-flash` / `deepseek-v4-pro`（上下文上限 1048576），并同步 `ui/src/modelMetadata.ts` 与对应测试。
