# 多 Provider 切换与 Key 管理 — Tech

- 关联 `PRODUCT.md`：`docs/specs/provider-ui/PRODUCT.md`

## 现状代码

- `apps/desktop/src-tauri/src/secrets.rs`：provider 白名单、短名到环境变量的映射、按 provider 读写凭据。
- `apps/desktop/src-tauri/src/goose.rs`：启动 sidecar 时注入已配置 Key 的环境变量。
- `apps/desktop/src-tauri/src/bootstrap.rs`：provider Key 相关命令与配对链接。
- `ui/src/providers.ts`：五家目录、显示名、Key 环境变量与能力画像。
- `ui/src/acp/connection.ts`：切换配置项返回类型。
- `ui/src/state/store.ts`：`setProvider` / `setModel` 与配置更新通知处理。
- `ui/src/components/SettingsDialog.tsx`：provider 下拉、能力徽标与 Key 保存。
- `ui/src/components/AppSettings.tsx` 等设置页：provider 相关设置的组合入口。
- `ui/e2e/fake-agent.mjs`：模拟 provider 配置项与切换通知。

## 方案要点

- 凭据以 provider 短名为 account 写入系统凭据管理器；未知短名直接拒绝（FR-002、NFR-001）。
- 启动时遍历五家读取已配置 Key，按短名映射注入对应环境变量（FR-003、FR-004）。
- 设置界面保存后提示需要重启，不尝试热替换 sidecar（FR-005）。
- 会话内切换通过 ACP 配置项完成，响应中的配置项覆盖本地状态；同时处理配置更新通知（FR-006）。
- 目录只负责展示能力与 Key 环境变量，不参与请求构造（FR-008）。
- 未选方案：把 Key 写进 provider 配置文件或前端存储；两者都会扩大泄露面。

## 宪法检查

- [x] I. 规格先行：Key 管理、provider 切换与能力展示已写入 PRODUCT。
- [x] II. 验证门禁：Rust 内联测试、组件测试与端到端用例覆盖。
- [x] III. 安全边界：Key 只存凭据管理器，不回显、不写日志。
- [x] IV. 补丁与依赖：本切片无 goose 补丁，不新增依赖。
- [x] V. 许可证与来源：未复制外部源码。
- [x] VI. 界面与文案：新增文案走 `t()`，中英文成对。
- [x] VII. 简单优先与可回滚：复用现有设置页与 ACP 配置项，删除目录即回到单 provider。

**结论**：无违反。

## 风险

- 凭据管理器某些环境下不可用，需要回退到内存或无凭据状态。
- provider 返回的配置项结构变化可能让下拉失配，必须以服务端响应为准。
- 浏览器模式无法保存 Key，需要明确提示而不是静默失败。

## 测试

- `secrets.rs` 内联测试：环境变量映射、未知 provider 报错、旧 DeepSeek 凭据（FR-002 至 FR-004）。
- `ui/src/providers.test.ts`：五个 id、环境变量与能力字段完整性（FR-001、FR-008）。
- `SettingsDialog.test.tsx`：切换 provider 后能力与“已配置/未配置”显示，保存参数与清空输入（FR-001、FR-002、FR-005）。
- `ui/src/state/provider.test.ts`：切换调用参数、响应覆盖与通知覆盖（FR-006）。
- `ui/e2e/m2.spec.ts` 或等价用例：模型列表切换（SC-002）。
- `ui/src/i18n.test.ts`：新增文案有英文翻译（VI）。

## 回滚

- 移除设置页 provider 段即可回到默认 DeepSeek。
- 已写入的凭据保留在系统凭据管理器，可由用户手动删除。
- 前端目录删除后，会话内仍以服务端配置项为准，不会崩溃。

## 复杂度跟踪

无。
