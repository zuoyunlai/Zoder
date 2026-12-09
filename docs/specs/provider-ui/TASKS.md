# 多 Provider 切换与 Key 管理 — Tasks

- 关联规格：`docs/specs/provider-ui/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-04-m2-provider-reliability-ui.md`

## Phase 1: 已实现

- [x] T001 [FR-001, FR-008] 在 `ui/src/providers.ts` 维护五家 provider 目录、显示名、Key 环境变量与能力画像；`ui/src/components/SettingsDialog.tsx` 展示下拉与能力徽标及提示。
- [x] T002 [P] [FR-002, NFR-001] 在 `apps/desktop/src-tauri/src/secrets.rs` 按 provider 短名读写 Windows 凭据管理器，未知 provider 返回错误，不写配置、日志或界面回显。
- [x] T003 [FR-003, FR-004] 在 `apps/desktop/src-tauri/src/goose.rs` 启动 sidecar 时按 provider 短名注入对应环境变量，不同 provider 不复用 Key，已有 DeepSeek 凭据继续可用。
- [x] T004 [FR-005] 在 `SettingsDialog.tsx` 保存 Key 后提示“保存后重启应用生效”，不热替换 sidecar。
- [x] T005 [P] [FR-006] 在 `ui/src/state/store.ts` 的 `setProvider` / `setModel` 通过 ACP 配置项切换，模型列表与当前值以服务端响应与通知覆盖。
- [x] T006 [FR-007] 在 `SettingsDialog.tsx` 让无 Tauri 的浏览器模式禁用 Key 编辑，但允许切换 provider。
- [x] T007 [NFR-002] 不新增运行时依赖。
- [x] T008 [FR-001] 在 `ui/src/components/AppSettings.tsx` 等设置页组合 provider 相关设置入口，并在 `ui/e2e/fake-agent.mjs` 模拟配置项与切换通知。
