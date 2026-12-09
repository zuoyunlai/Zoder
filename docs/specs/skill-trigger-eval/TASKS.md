# 技能触发测试 — Tasks

- 关联规格：`docs/specs/skill-trigger-eval/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-08-skill-trigger-test.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `ui/src/components/settings/SkillSettings.tsx` 提供“开始测试”入口与可编辑测试提示，使用当前草稿发起一次探测。
- [x] T002 [P] [FR-002] 在 `apps/desktop/src-tauri/src/skill_probe.rs` 创建一次性 home 与工作区并启动第二个 sidecar，只复制允许的引擎配置，注入禁用全局技能变量。
- [x] T003 [FR-003, NFR-001] 在 `ui/src/skillProbe.ts` 按工具调用顺序把结果分类为写代码前加载、写代码后加载、未加载、超时或失败，默认超时 60 秒。
- [x] T004 [FR-004] 在 `SkillSettings.tsx` 测试期间显示进度与取消，取消后调用停止并显示“已取消”。
- [x] T005 [P] [FR-005] 在 `SkillSettings.tsx` 于切换草稿或卸载时通过引用停止活动探测。
- [x] T006 [FR-006] 在 `skill_probe.rs` 限制同时最多 2 个探测，停止未知探测 id 时忽略而不报错。
- [x] T007 [FR-007] 探测临时目录位于应用数据根下的 `probes/<id>`，停止时删除，`apps/desktop/src-tauri/src/main.rs` 启动时清理超过 24 小时的残留。
- [x] T008 [FR-008] 在 `skill_probe.rs` 清洗技能名称中的 `/`、`\`、空格与 Unicode，使目录不逃逸探测工作区。
- [x] T009 [FR-009] 所选 provider 无可用 Key 时由 `ui/src/skillProbe.ts` 返回失败结果，不让界面挂起。
- [x] T010 [NFR-002] 探测引擎在 `apps/desktop/src-tauri/src/goose.rs` 只绑 127.0.0.1，界面只拿到代理票据，不拿 sidecar 密钥。
- [x] T011 [FR-002] 在 `apps/desktop/src-tauri/src/main.rs` 注册探测命令，并在退出时停止全部探测。
