# 命令级审批策略 — Tasks

- 关联规格：`docs/specs/command-policy/PRODUCT.md`、`TECH.md`
- 关联计划：`docs/superpowers/plans/2026-12-04-command-policy.md`

## Phase 1: 已实现

- [x] T001 [FR-001] 在 `patches/goose/0006-command-policy.patch` 实现用户级与项目级规则文件读取，每条含前缀、决策与可选说明。
- [x] T002 [FR-002] 在补丁的规则求值中取最严格决策，同强度时取最长前缀的说明。
- [x] T003 [FR-003] 在 `patches/goose/0006-command-policy.patch` 按 token 子序列匹配复合命令（管道、`&&`、`;`、重定向等）中的危险段。
- [x] T004 [P] [FR-004] 首 token 取 basename 且 Windows 下折叠大小写，使带路径的 `CMD.EXE` 命中 `cmd.exe` 规则。
- [x] T005 [FR-005] 在 `ui/src/state/store.ts` 保存策略说明字段，并在 `ui/src/components/PermissionDialog.tsx` 显示命中的规则原因，拒绝原因回传模型。
- [x] T006 [FR-006] 在补丁的审批检查器中让 Auto 模式下 prompt 规则转为拒绝并说明需切换模式或添加 allow。
- [x] T007 [P] [FR-007] 保证工具级显式拒绝不被 allow 规则覆盖，forbidden 与 prompt 只能继续收紧。
- [x] T008 [FR-008] 在补丁的学习路径中只接受非解释器、非复合命令前缀，绝不把整个 shell 工具写入永久放行。
- [x] T009 [FR-009] 在补丁中逐条跳过坏规则，超过上限或读取失败时整体忽略并记录警告，进程不崩溃。
- [x] T010 [P] [FR-010] 在补丁内置 prompt 规则覆盖删除、磁盘、关机、注册表、强制重置与发布等高风险命令。
- [x] T011 [NFR-001] 单文件上限 64 KiB，项目规则每次求值读取，修改后立即生效。
- [x] T012 [NFR-002] 复用既有解析、序列化与文件锁库，不新增第三方依赖。
- [x] T013 [FR-001] 在 `patches/goose/README.md` 记录规则文件位置与 forbidden > prompt > allow 决策说明。
