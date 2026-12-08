# M2 剩余可靠性修订计划（provider 切换 / 多 Key / 能力画像）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让五家预置 provider 在应用内可切换、可按厂商保存 Key，并展示能力画像与降级提示。

**Architecture:** Rust 侧把 Key 按 provider 存入系统凭据库，启动 sidecar 时注入对应环境变量；前端从 ACP `configOptions` 读取 provider/model，通过 `session/set_config_option` 切换，并消费 `config_option_update` 通知。能力画像作为前端目录展示，不改变内置智能体后端内核。

**Tech Stack:** 现有 Tauri 2 + React 19 + TypeScript + Vitest + Playwright；不新增依赖。

**Spec:** `docs/superpowers/specs/2026-12-03-rust-claude-desktop-design.md`（M2）

## Global Constraints

- provider id 固定：`rustcode-deepseek`、`rustcode-qwen`、`rustcode-glm`、`rustcode-kimi`、`rustcode-doubao`。
- Key 环境变量固定：`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`、`ZHIPU_API_KEY`、`MOONSHOT_API_KEY`、`ARK_API_KEY`。
- Key 只存 Windows 凭据管理器（service `rustcode`，account 为 provider 短名）；不得写入配置、日志或界面回显。
- Key 变更在 sidecar 重启后生效；界面必须提示。
- 切换 provider 使用 ACP `configId = "provider"`；模型使用 `configId = "model"`；两者都以服务端返回的 `configOptions` 为准。
- 能力画像只做展示与提示，不自动改变请求；解析失败恢复由内置智能体后端内置修复与提示负责。

## Review Focus

1. **Key 隔离**：切换 provider 不能复用另一家的 Key；日志/错误信息不得包含 Key。测试在 Task 1。
2. **配置回填**：切换 provider 后模型列表与当前值必须来自服务端响应/通知，不能本地猜测。测试在 Task 3。
3. **旧 Key 迁移**：已有 `deepseek` 凭据继续可用。测试在 Task 1。
4. **浏览器模式**：无 Tauri 时设置按钮与 Key 编辑不可用，但 provider 选择仍可用。测试在 Task 2、4。
5. **E2E 假 agent**：provider 切换必须产生 `config_option_update`，否则界面会显示旧模型。测试在 Task 4。

---

## File Structure

```
apps/desktop/src-tauri/src/
├── secrets.rs          # 按 provider 存取 Key + 环境变量映射
├── goose.rs            # spawn 注入五家 Key
└── bootstrap.rs        # set_provider_key / has_provider_key 命令

ui/src/
├── providers.ts        # 五家目录与能力画像
├── acp/connection.ts   # setConfigOption 返回类型
├── state/store.ts      # setProvider + config_option_update
├── components/SettingsDialog.tsx
├── App.tsx             # header provider 选择
└── tests...

ui/e2e/fake-agent.mjs   # provider configOptions 与切换
ui/e2e/m2.spec.ts       # provider 切换用例
```

---

### Task 1: 按 provider 存取 Key 并注入 sidecar

**Files:**
- Modify: `apps/desktop/src-tauri/src/secrets.rs`、`goose.rs`、`bootstrap.rs`、`main.rs`
- Test: `secrets.rs` 内联测试

**Interfaces:**
- `pub const PROVIDER_KEYS: [(&str, &str); 5]`：短名 → 环境变量名。
- `pub fn provider_env_var(provider: &str) -> Option<&'static str>`。
- `pub fn set_provider_key(provider: &str, key: &str) -> Result<(), String>`、`get_provider_key(provider: &str) -> Option<String>`。
- Tauri 命令 `set_provider_key(provider, key)`、`has_provider_key(provider) -> bool`。
- `spawn_goose(home, port, token, keys: &[(&'static str, String)])`，按短名注入对应环境变量；DeepSeek 继续使用 account `deepseek`。

- [ ] **Step 1: 写失败测试**

`provider_env_var` 对五个短名返回对应变量、对未知返回 None；`set_provider_key("unknown", ...)` 返回错误；旧 account `deepseek` 的忽略测试保留。

- [ ] **Step 2: 运行确认失败**

Run: `cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml`
Expected: FAIL，`provider_env_var` 不存在。

- [ ] **Step 3: 实现**

`secrets.rs` 用 provider 白名单与短名表；`main.rs` 启动时遍历五家读取 Key 传给 `spawn_goose`；`bootstrap.rs` 注册新命令并移除旧的 DeepSeek 专用命令（保留 `pairing_link`）。

- [ ] **Step 4: 运行测试并提交**

Run: `cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml`
Expected: PASS。

```bash
git add apps/desktop/src-tauri
git commit -m "feat: store provider keys and inject them into goose"
```

---

### Task 2: 能力画像与设置界面的 provider Key 管理

**Files:**
- Create: `ui/src/providers.ts`
- Modify: `ui/src/components/SettingsDialog.tsx`
- Test: `ui/src/providers.test.ts`、`ui/src/components/SettingsDialog.test.tsx`

**Interfaces:**
- `ProviderProfile { id; shortName; displayName; keyEnv; capabilities: { nativeTools; parallelTools; thinking; strictJson }; note }`。
- `PROVIDERS: ProviderProfile[]`；`providerById(id)`；`providerByShortName(name)`。
- `SettingsDialog` 增加 provider 下拉与能力徽标；保存调用 `invoke("set_provider_key", { provider, key })`；打开时调用 `invoke("has_provider_key", { provider })`。

- [ ] **Step 1: 写失败的目录与组件测试**

目录测试断言五个 id、环境变量、能力字段完整。组件测试 mock `@tauri-apps/api/core` 的 `isTauri`/`invoke`：切换 provider 后显示对应能力与“已配置/未配置”；保存调用正确的 provider 与 key；输入框清空。

- [ ] **Step 2: 运行确认失败**

Run: `npm --prefix ui test -- --run src/providers.test.ts src/components/SettingsDialog.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现目录与设置界面**

能力默认值：五家 `nativeTools: true`、`parallelTools: true`、`thinking: false`、`strictJson: false`；DeepSeek/GLM 标注“工具调用需评测验证”。设置界面提示“保存后重启应用生效”。

- [ ] **Step 4: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/providers.ts ui/src/components/SettingsDialog.tsx ui/src/providers.test.ts ui/src/components/SettingsDialog.test.tsx
git commit -m "feat: add provider catalog and per-provider key settings"
```

---

### Task 3: 会话内 provider 切换与配置回填

**Files:**
- Modify: `ui/src/acp/connection.ts`、`ui/src/state/store.ts`、`ui/src/App.tsx`
- Test: `ui/src/state/provider.test.ts`

**Interfaces:**
- `AcpConnection.setConfigOption(...) -> Promise<SetSessionConfigOptionResponse>`。
- store 增加 `setProvider(providerId)`：调用 `setConfigOption(sessionId, "provider", providerId)`，用响应中的 `configOptions` 覆盖；`setModel` 同样用响应覆盖。
- `onSessionUpdate` 处理 `config_option_update`：`set({ configOptions: update.configOptions })`。
- App 从 `configOptions` 读取 `provider`，只展示五家目录中的选项（当前值不在目录时也保留）。

- [ ] **Step 1: 写失败的切换测试**

假连接记录调用参数；`setProvider("rustcode-glm")` 后断言调用 `("provider","rustcode-glm")`，且 `configOptions` 的 provider 当前值与该 provider 的模型列表来自响应。再模拟 `config_option_update` 通知，断言状态被覆盖。

- [ ] **Step 2: 运行确认失败**

Run: `npm --prefix ui test -- --run src/state/provider.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 store 与 header**

切 provider 期间置 `status` 不变，失败设置 `error` 并保留旧配置；模型下拉使用更新后的选项。

- [ ] **Step 4: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/acp/connection.ts ui/src/state/store.ts ui/src/App.tsx ui/src/state/provider.test.ts
git commit -m "feat: switch providers through ACP config options"
```

---

### Task 4: E2E、文档与验收

**Files:**
- Modify: `ui/e2e/fake-agent.mjs`、`ui/e2e/m1.spec.ts`（或新增 `m2.spec.ts`）、`README.md`
- Create: `docs/evaluation/m2-provider-switch.md`

**Interfaces:**
- 假 agent 的 `configOptions` 包含 provider（deepseek/glm 两项）与 model；`session/set_config_option` 对 provider 返回新的 configOptions 并发送 `config_option_update`。

- [ ] **Step 1: 写失败的 E2E**

打开设置或 header 切换 provider，断言模型下拉从 `deepseek-chat` 变为 `glm-4.5`，再切回。

- [ ] **Step 2: 运行确认失败**

Run: `npm --prefix ui run build && npm --prefix ui run test:e2e`
Expected: FAIL。

- [ ] **Step 3: 扩展假 agent 并跑通**

- [ ] **Step 4: 真实应用验收**

启动应用，切换 DeepSeek → GLM，确认模型列表变化；切回 DeepSeek 发一条消息。记录到 `docs/evaluation/m2-provider-switch.md`。

- [ ] **Step 5: 更新 README 并提交**

```bash
git add ui/e2e README.md docs/evaluation/m2-provider-switch.md
git commit -m "test: cover provider switching and document key setup"
```

---

## Self-Review

**Spec coverage：** 多 Key（Task 1–2）、provider/model 切换（Task 3）、能力画像展示（Task 2）、E2E 与验收（Task 4）。

**类型一致性：** provider id 在 Rust 与 TS 目录一致；`configOptions` 全链路以 ACP 类型为准；Key 短名与环境变量映射仅在一处定义。

**审查重点对应：** Key 隔离（Task 1）、配置回填（Task 3）、旧 Key（Task 1）、浏览器模式（Task 2、4）、E2E 通知（Task 4）。

**未覆盖：** 能力画像不改变请求行为；按模型降级仍需四家模型实测数据后设计。Key 保存后需重启 sidecar。

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- 按 provider 保存 Key，并在会话内切换 provider / model（Task 1、3）。
- 设置界面展示能力画像与降级提示（Task 2）。
