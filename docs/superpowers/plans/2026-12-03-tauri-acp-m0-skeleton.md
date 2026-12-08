# RustCode M0（内置智能体后端 + ACP 自研前端）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做出一个可运行的桌面应用：Tauri 启动内置智能体后端 sidecar，自研 React 界面通过 ACP 完成 DeepSeek 流式多轮聊天、会话恢复、工具卡片、权限审批，并支持 Ztheme cssVars 主题导入。

**Architecture:** Tauri 主进程生成一次性令牌和空闲端口，以隔离的 `APPDATA` 启动 `goose serve`；React 界面用 `@agentclientprotocol/sdk@1.5.0` 通过 WebSocket 连接 ACP 端点。内置智能体后端负责模型、回合、工具与会话存储；本项目负责界面、主题、密钥注入和 sidecar 生命周期。

**Tech Stack:** Tauri 2、`std::process` sidecar 管理、`keyring` 3、serde；React 19、Vite 8、Tailwind CSS 4、TypeScript、Zustand、Vitest、Playwright、`@agentclientprotocol/sdk@1.5.0`。

**Spec:** `docs/superpowers/specs/2026-12-03-rust-claude-desktop-design.md`

**计划系列：** 本计划只覆盖新路线的 M0。M1 编码体验、M2 国产模型可靠性（内置智能体后端 fork 补丁）、M3 兼容层、M4 发布、M5 MCP 管理各自单独成计划。本计划不做 diff 预览、不做 CLAUDE.md/hooks、不做打包签名、不做 MCP 管理界面。

## Global Constraints

- Windows 11 优先；Node ≥ 20.19；Rust stable；界面文案简体中文。
- 内置智能体后端固定 1.61.1，ACP 协议 v1；开发时用 `RUSTCODE_GOOSE_BIN` 或 PATH 中的 `goose`，打包时用 `externalBin`。
- 每次启动生成新的 64 位十六进制令牌；`goose serve` 只绑定 `127.0.0.1`，端口用系统分配的空闲端口。
- sidecar 的 `APPDATA` 指向 `%LOCALAPPDATA%\RustCode\goose-home`；不得读写用户全局的 `%APPDATA%\Block\goose`。
- DeepSeek 预置：provider 名 `rustcode-deepseek`，engine `openai`，base URL `https://api.deepseek.com/v1/chat/completions`，模型 `deepseek-chat`，context 131072，key 环境变量 `DEEPSEEK_API_KEY`。
- API Key 只存 Windows 凭据管理器（service `rustcode`，account `deepseek`），不得写入配置文件、日志或界面回显。
- 遥测默认关闭：sidecar 环境固定 `GOOSE_DISABLE_TELEMETRY=1`。
- WebSocket 每帧一个 JSON-RPC 消息；令牌通过 `?token=` 传入。
- 主题只接受 Ztheme registry 的 `cssVars.theme/light/dark`，键必须在白名单内；拒绝任意 `css` 块、HTML 和未知键。
- 所有命令在仓库根目录执行；前端命令用 `npm --prefix ui`。

## Review Focus

1. **流中掉线**：WebSocket 在 `session/prompt` 期间断开时，界面必须结束“生成中”并给出错误，不能永久转圈。测试放在 Task 6。
2. **审批与取消竞态**：等待用户审批时用户点取消，未决的 `requestPermission` 必须以 `cancelled` 结束，prompt 不悬挂。测试放在 Task 7。
3. **主题注入安全**：带 `css` 块、`<style>`、未知变量名或非法颜色值的 JSON 必须整体拒绝，不能部分应用。测试放在 Task 3。
4. **sidecar 孤儿进程**：窗口关闭、应用崩溃、二次启动时不能留下占用端口的内置智能体后端进程。测试与手动检查放在 Task 4。
5. **会话恢复重复**：`session/load` 重放历史后再次刷新，消息不能重复或乱序。测试放在 Task 5。

---

## File Structure

```
rustcode/
├── package.json                      # 根：仅脚本（dev/build/test）
├── .gitignore
├── apps/desktop/src-tauri/
│   ├── Cargo.toml
│   ├── build.rs
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   ├── binaries/.gitkeep             # 打包时放 goose-<triple>.exe
│   └── src/
│       ├── main.rs                   # 窗口、生命周期、命令注册
│       ├── goose.rs                  # 端口、令牌、APPDATA、配置落盘、spawn/stop
│       ├── secrets.rs                # Windows 凭据管理器读写
│       └── bootstrap.rs              # bootstrap 命令返回 acp_url/token/cwd
└── ui/
    ├── package.json
    ├── vite.config.ts
    ├── vitest.config.ts
    ├── playwright.config.ts
    ├── index.html
    ├── src/
    │   ├── main.tsx
    │   ├── App.tsx
    │   ├── styles.css
    │   ├── bootstrap.ts              # Tauri invoke 或 URL 参数
    │   ├── acp/
    │   │   ├── stream.ts             # WebSocket → ACP Stream
    │   │   ├── connection.ts         # connectAcp / AcpConnection
    │   │   └── transcript.ts         # session/update → TranscriptItem
    │   ├── theme/
    │   │   ├── types.ts
    │   │   ├── validate.ts
    │   │   ├── apply.ts
    │   │   └── storage.ts
    │   ├── state/store.ts
    │   └── components/
    │       ├── SessionList.tsx
    │       ├── ChatPane.tsx
    │       ├── MessageBubble.tsx
    │       ├── ToolCallCard.tsx
    │       ├── Composer.tsx
    │       ├── PermissionDialog.tsx
    │       ├── ThemeImportDialog.tsx
    │       ├── SettingsDialog.tsx
    │       └── StatusBar.tsx
    ├── src/**/*.test.ts(x)
    └── e2e/
        ├── fake-agent.mjs
        └── m0.spec.ts
```

---

### Task 1: 仓库与 Tauri/React 脚手架

**Files:**
- Create: `package.json`、`.gitignore`
- Create: `apps/desktop/src-tauri/Cargo.toml`、`build.rs`、`tauri.conf.json`、`capabilities/default.json`、`src/main.rs`
- Create: `ui/package.json`、`vite.config.ts`、`vitest.config.ts`、`index.html`、`src/main.tsx`、`src/App.tsx`、`src/styles.css`
- Test: `ui/src/smoke.test.ts`

**Interfaces:**
- Produces: `npm --prefix ui test` 可跑；`cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过；`npm --prefix ui run build` 生成 `ui/dist`。

- [ ] **Step 1: 写冒烟测试**

`ui/src/smoke.test.ts` 断言 `1 + 1 === 2`，用于验证 Vitest + jsdom 装配。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui test -- --run`
Expected: FAIL，`ui/package.json` 不存在。

- [ ] **Step 3: 创建前端脚手架**

`ui/package.json` 脚本：`dev`、`build`（`tsc -b && vite build`）、`preview`、`test`（`vitest`）。依赖 `react@19`、`react-dom@19`、`zustand`、`@agentclientprotocol/sdk@1.5.0`、`@tauri-apps/api@2`；开发依赖 `vite@8`、`@vitejs/plugin-react`、`typescript`、`tailwindcss@4`、`@tailwindcss/vite`、`vitest`、`jsdom`、`@testing-library/react`、`@testing-library/jest-dom`。

`vite.config.ts` 使用 `react()` 与 `tailwindcss()` 插件，`server.port = 5173`、`strictPort: true`。`styles.css` 用 `@import "tailwindcss";`，定义 `:root`/`.dark` 的 shadcn 变量并用 `@theme inline` 映射。`App.tsx` 渲染占位标题“RustCode”。`.gitignore` 忽略 `ui/node_modules`、`ui/dist`、`apps/desktop/src-tauri/target`、`apps/desktop/src-tauri/binaries/goose-*`。

- [ ] **Step 4: 创建 Tauri 壳**

`tauri.conf.json`：`productName: "RustCode"`、`identifier: "com.rustcode.app"`、`version: "0.1.0"`、`build.devUrl: "http://localhost:5173"`、`build.frontendDist: "../../../ui/dist"`、`bundle.active: false`、`bundle.externalBin: ["binaries/goose"]`、窗口 1280×800。`Cargo.toml` 依赖 `tauri = { version = "2", features = [] }`、`serde`、`serde_json`、`rand`、`dirs = "5"`、`keyring = "3"`；`build-dependencies` 加 `tauri-build = "2"`。`main.rs` 只调用 `tauri::Builder::default().run(...)`。`capabilities/default.json` 只开 `core:default`。

- [ ] **Step 5: 验证**

Run: `npm --prefix ui install && npm --prefix ui test -- --run && npm --prefix ui run build`
Expected: 测试 PASS，构建成功。

Run: `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml`
Expected: 编译通过。

- [ ] **Step 6: 提交**

```bash
git add package.json .gitignore ui apps/desktop
git commit -m "chore: scaffold Tauri shell and React UI"
```

---

### Task 2: ACP WebSocket 传输与会话封装

**Files:**
- Create: `ui/src/acp/stream.ts`、`ui/src/acp/connection.ts`
- Test: `ui/src/acp/stream.test.ts`、`ui/src/acp/connection.test.ts`

**Interfaces:**
- Produces: `createWebSocketStream(socket: AcpSocket): Stream`，`AcpSocket` 只要求 `send`、`addEventListener`、`close`。
- Produces: `connectAcp(options: { acpUrl: string; token: string }): Promise<AcpConnection>`。
- Produces: `AcpConnection` 方法 `initialize()`、`listSessions(cwd)`、`newSession(cwd)`、`loadSession(sessionId, cwd)`、`prompt(sessionId, text)`、`cancel(sessionId)`、`setMode(sessionId, modeId)`、`setConfigOption(sessionId, configId, value)`、`close()`；注册器 `onSessionUpdate(handler)`、`onPermissionRequest(handler)`、`onClosed(handler)`。
- 默认权限处理器返回 `{ outcome: { outcome: "cancelled" } }`；socket 关闭或 `close()` 时调用所有 `onClosed` 处理器一次。

- [ ] **Step 1: 写失败的传输测试**

用假 socket：`send` 记录帧；测试调用两次 `readable.getReader().read()`，模拟 `message` 事件投递 `{"jsonrpc":"2.0","id":1,"result":{}}`，断言解析出的对象；再模拟 `close` 两次，断言第二次不抛错。写测试断言 `send` 收到 `JSON.stringify` 后的帧。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/acp/stream.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `createWebSocketStream`**

用 `ReadableStream` + `WritableStream`；`message` 数据必须是字符串，`JSON.parse` 失败时 `controller.error`；`close`/`error` 只允许触发一次。

- [ ] **Step 4: 写失败的连接测试**

用假 WebSocket 构造器替换 `globalThis.WebSocket`：断言 URL 为 `ws://host/acp?token=...`；`connectAcp` 调用后发送 `initialize` 且参数含 `protocolVersion: 1`；`prompt` 发送 `{method:"session/prompt", params:{sessionId, prompt:[{type:"text",text}]}}`；未注册权限处理器时收到 `session/request_permission` 返回 `cancelled`；socket 触发两次 close 时 `onClosed` 只调用一次。

- [ ] **Step 5: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/acp/connection.test.ts`
Expected: FAIL。

- [ ] **Step 6: 实现 `connectAcp`**

用 `new ClientSideConnection(() => clientHandler, stream)`。`clientHandler.requestPermission` 调用已注册处理器，缺省返回 `cancelled`；`sessionUpdate` 转发给已注册处理器。`initialize` 固定 `clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }`。`setConfigOption` 调用 `conn.setSessionConfigOption({ sessionId, configId, value })`。把 socket 的 `close` 与 `conn.closed` 都接到同一个 `notifyClosed()`，保证只触发一次 `onClosed`。

- [ ] **Step 7: 运行测试确认通过并提交**

Run: `npm --prefix ui test -- --run src/acp`
Expected: PASS。

```bash
git add ui/src/acp
git commit -m "feat: add ACP WebSocket transport and session wrapper"
```

---

### Task 3: Ztheme 变量导入与主题应用

**Files:**
- Create: `ui/src/theme/types.ts`、`validate.ts`、`apply.ts`、`storage.ts`
- Create: `ui/src/components/ThemeImportDialog.tsx`
- Test: `ui/src/theme/validate.test.ts`、`apply.test.ts`、`storage.test.ts`

**Interfaces:**
- Produces: `validateTheme(input: unknown): ThemeRegistry`（失败抛 `ThemeValidationError`，含 `issues: string[]`）。
- Produces: `applyTheme(registry: ThemeRegistry, mode: "light" | "dark"): void`。
- Produces: `saveTheme(registry)`、`loadTheme(): ThemeRegistry | null`（读取时重新校验）。
- `ThemeRegistry`：`{ name?: string; cssVars: { theme?: Record<string,string>; light?: Record<string,string>; dark?: Record<string,string> } }`。

- [ ] **Step 1: 写失败的校验测试**

合法样例：`{ cssVars: { light: { "--primary": "oklch(0.62 0.19 260)", "--radius": "0.5rem", "--radius-sm": "0.3rem" } } }` 应通过。非法样例逐个断言抛错：含 `css` 块、含 `html` 字段、未知键 `--evil`、颜色 `red; background:url(x)`、radius `10em`、shadow 含 `url(`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/theme/validate.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现校验**

按前缀白名单校验：颜色变量 `--background`、`--foreground`、`--card`、`--card-foreground`、`--popover`、`--popover-foreground`、`--primary`、`--primary-foreground`、`--secondary`、`--secondary-foreground`、`--muted`、`--muted-foreground`、`--accent`、`--accent-foreground`、`--destructive`、`--destructive-foreground`、`--border`、`--input`、`--ring`，值必须以 `oklch(` 开头并只含数字、`.`、`%`、`,`、空格、`/`、`deg`、`-`、`)`；`--radius`、`--radius-*`、`--spacing`、`--spacing-*` 匹配 `^[0-9]+(\.[0-9]+)?(rem|px)$`；`--tracking-*` 匹配 `^[0-9.]+(em|rem)$`；`--font`、`--font-*` 最多 200 字符且只含字母、数字、空格、逗号、连字符、引号和中文字符；`--shadow`、`--shadow-*` 只允许字母、数字、`.`、`%`、`,`、空格、`/`、`-`、`(`、`)`，且不得含 `url(`、`expression`、`;`、`{`、`}`、`<`、`>`。其它键一律拒绝。递归检查输入里任何层级的 `css` 或 `html` 键，命中即拒绝。

- [ ] **Step 4: 写失败的应用测试**

断言 `applyTheme(valid, "light")` 后 `document.documentElement.style.getPropertyValue("--primary")` 等于 `oklch(0.62 0.19 260)`；切换 `dark` 时 `document.documentElement.classList.contains("dark")` 为 true，且 dark 里的同名变量覆盖 light。

- [ ] **Step 5: 实现应用与存储**

`applyTheme` 先移除上一次写入的变量（记录已应用的键名），再写 `theme`、`light`/`dark`；`saveTheme` 存 `localStorage["rustcode.ztheme"]`；`loadTheme` 解析失败或校验失败返回 `null` 并删除坏数据。

- [ ] **Step 6: 实现导入弹窗**

文件选择 + 文本框粘贴；错误时列出 `issues`，不应用；成功时保存并应用，显示主题名。组件测试断言非法 JSON 时 `--primary` 不变。

- [ ] **Step 7: 运行测试并提交**

Run: `npm --prefix ui test -- --run src/theme`
Expected: PASS。

```bash
git add ui/src/theme ui/src/components/ThemeImportDialog.tsx
git commit -m "feat: add Ztheme cssVars import and application"
```

---

### Task 4: 内置智能体后端 sidecar 生命周期、隔离配置与密钥

**Files:**
- Create: `apps/desktop/src-tauri/src/goose.rs`、`secrets.rs`、`bootstrap.rs`
- Modify: `apps/desktop/src-tauri/src/main.rs`
- Test: `apps/desktop/src-tauri/src/goose.rs` 内联 `#[cfg(test)]`

**Interfaces:**
- Produces: `allocate_port() -> u16`、`generate_token() -> String`。
- Produces: `prepare_goose_home(root: &Path) -> PathBuf`：在 `root/goose-home/Block/goose/config/` 下按需写入 `config.yaml` 与 `custom_providers/deepseek.json`，返回 `root/goose-home`。
- Produces: `spawn_goose(home: &Path, port: u16, token: &str, api_key: Option<&str>) -> io::Result<Child>`。
- Produces: Tauri 命令 `bootstrap() -> Bootstrap { acp_url, token, cwd }`（结构体加 `#[serde(rename_all = "camelCase")]`，前端收到 `acpUrl`、`cwd`）、`set_deepseek_key(key: String)`、`has_deepseek_key() -> bool`、`pairing_link() -> String`。M0 的 `cwd` 固定为 `dirs::home_dir()`。

- [ ] **Step 1: 写失败的配置落盘测试**

临时目录调用 `prepare_goose_home`；断言 `config.yaml` 含 `GOOSE_PROVIDER: rustcode-deepseek` 与 `GOOSE_MODEL: deepseek-chat`；`deepseek.json` 能被 `serde_json` 解析且 `name == "rustcode-deepseek"`；第二次调用不覆盖已存在文件；`generate_token()` 长度 64 且两次不同；`allocate_port()` 非 0。

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `goose.rs`**

`allocate_port` 绑定 `TcpListener::bind("127.0.0.1:0")` 取端口后释放。`generate_token` 用 `rand::random::<[u8; 32]>()` 转十六进制。配置内容按 Global Constraints 写入；`config.yaml` 同时写入 `GOOSE_MODE: auto`。`spawn_goose` 解析二进制：先看 `RUSTCODE_GOOSE_BIN`，再看 `current_exe()/goose.exe`，最后 PATH 里的 `goose`；参数 `serve --host 127.0.0.1 --port <port>`；环境设置 `APPDATA=<home>`、`GOOSE_DISABLE_TELEMETRY=1`、`GOOSE_SERVER__SECRET_KEY=<token>`、`GOOSE_PROVIDER=rustcode-deepseek`、`GOOSE_MODEL=deepseek-chat`，有 key 时加 `DEEPSEEK_API_KEY`。

- [ ] **Step 4: 实现 `secrets.rs`**

`keyring::Entry::new("rustcode", "deepseek")`；`set` 写密码，`get` 返回 `Option<String>`，`clear` 删除。测试用 `#[ignore]` 标记（依赖真实凭据管理器）。

- [ ] **Step 5: 接入 `main.rs`**

`setup` 中：`root = dirs::data_local_dir()/RustCode`；`prepare_goose_home`；`port`；`token`；`cwd = dirs::home_dir()`；读取 key；`spawn_goose`。`GooseState { port, token, cwd, child: Mutex<Option<Child>> }` 交给 `manage`。注册 `bootstrap`、`set_deepseek_key`、`has_deepseek_key`、`pairing_link`；`Bootstrap` 用 `#[serde(rename_all = "camelCase")]`。`pairing_link` 返回 `http://localhost:5173/?acp=ws://127.0.0.1:<port>/acp&token=<token>&cwd=<urlencoded cwd>`（M0 浏览器模式走前端 dev/preview 服务）。`RunEvent::Exit` 中 `kill` 子进程并 `wait`。

- [ ] **Step 6: 手动验证 sidecar**

Run: `npm --prefix ui run build && cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml`
Expected: 应用启动；`curl "http://127.0.0.1:<port>/acp?token=<token>" -X POST -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}' -H "Content-Type: application/json"` 返回内置智能体后端信息；关闭应用后 `netstat -ano | findstr :<port>` 无结果。

- [ ] **Step 7: 提交**

```bash
git add apps/desktop/src-tauri
git commit -m "feat: supervise goose sidecar with isolated config and keychain key"
```

---

### Task 5: 前端启动引导、会话列表与恢复

**Files:**
- Create: `ui/src/bootstrap.ts`、`ui/src/acp/transcript.ts`、`ui/src/state/store.ts`
- Create: `ui/src/components/SessionList.tsx`、`StatusBar.tsx`
- Modify: `ui/src/App.tsx`
- Test: `ui/src/state/store.test.ts`、`ui/src/acp/transcript.test.ts`

**Interfaces:**
- Produces: `resolveBootstrap(): Promise<{ acpUrl: string; token: string; cwd: string }>`：Tauri 环境调用 `invoke("bootstrap")`；否则读 `?acp=&token=&cwd=`（`cwd` 缺省为空字符串时由调用方回退到主目录），写入 `sessionStorage` 后用 `history.replaceState` 去掉地址栏参数。
- Produces: `applyUpdate(items: TranscriptItem[], notification: SessionNotification): TranscriptItem[]`；`TranscriptItem` 为 `user | assistant | thought | tool | error` 五种，`tool` 带 `toolCallId`、`title`、`status`、`output?`。
- Produces: `createAppStore(connectionFactory: () => Promise<AcpConnection>, bootstrap: Bootstrap)`；`useAppStore` 为默认单例。状态 `status: "connecting" | "ready" | "streaming" | "error"`、`sessions`、`currentId`、`items`、`usage`、`modes`、`configOptions`、`error`；动作 `init()`、`newSession()`、`openSession(id)`、`send(text)`、`cancel()`、`setMode(id)`、`setModel(id)`。

- [ ] **Step 1: 写失败的 transcript 测试**

依次喂入 `user_message_chunk`、`agent_message_chunk`（两次）、`tool_call`、`tool_call_update`（completed）、`agent_message_chunk`；断言最终顺序为 `user, assistant("你好世界"), tool(completed)`，且同一 `toolCallId` 只保留一条。

- [ ] **Step 2: 写失败的 store 测试**

假连接：`listSessions` 返回两条；`openSession("s2")` 时 `loadSession` 触发两条历史 update；断言 `sessions` 有两条、`items` 按重放顺序生成且不重复；`newSession` 后 `currentId` 更新。

- [ ] **Step 3: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/state/store.test.ts src/acp/transcript.test.ts`
Expected: FAIL。

- [ ] **Step 4: 实现 bootstrap、transcript 与 store**

`init()`：`connectAcp` → `initialize` → `listSessions(bootstrap.cwd)`，失败置 `status: "error"` 并保留错误文案。`openSession` 前清空 `items`；`loadSession` 期间收到的 update 走同一个 reducer。`newSession` 使用 `bootstrap.cwd`。所有 action 捕获异常后把 `status` 置回 `ready` 或 `error`，不得卡在 `streaming`。

- [ ] **Step 5: 实现会话列表与状态栏**

左侧列表显示标题、更新时间、当前项高亮；顶部“新建会话”按钮；底部状态栏显示连接状态、模型名、上下文用量。组件测试断言列表渲染两条、点击触发 `openSession`。

- [ ] **Step 6: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/bootstrap.ts ui/src/acp/transcript.ts ui/src/state ui/src/components/SessionList.tsx ui/src/components/StatusBar.tsx ui/src/App.tsx
git commit -m "feat: add bootstrap, session list and session restore"
```

---

### Task 6: 流式聊天、工具卡片与取消

**Files:**
- Create: `ui/src/components/ChatPane.tsx`、`MessageBubble.tsx`、`ToolCallCard.tsx`、`Composer.tsx`
- Modify: `ui/src/state/store.ts`、`ui/src/App.tsx`
- Test: `ui/src/state/chat.test.ts`、`ui/src/components/ChatPane.test.tsx`

**Interfaces:**
- 扩展 store：`send(text)` 在等待 `prompt()` 期间逐条消费 `session/update`；`cancel()` 调 `connection.cancel(currentId)` 并把 `status` 置回 `ready`。
- `ToolCallCard` 输入 `{ title, status, output? }`，状态文案映射 `pending/in_progress/completed/failed` 为中文。

- [ ] **Step 1: 写失败的流式测试**

假连接：`prompt` 依次推送 `agent_message_chunk("你")`、`tool_call`、`tool_call_update(completed, output)`、`agent_message_chunk("好")`，最后 resolve `{ stopReason: "end_turn" }`。断言 `items` 含 `assistant("你好")` 与一条 completed 工具卡；`status` 从 `streaming` 回到 `ready`。

- [ ] **Step 2: 写失败的掉线测试**

假连接在推送一个 chunk 后让 socket close 触发 `onClosed`；断言 `status === "error"` 且 `items` 末尾有错误提示，不再显示生成中。

- [ ] **Step 3: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/state/chat.test.ts`
Expected: FAIL。

- [ ] **Step 4: 实现 store 扩展**

`send`：先追加用户项，置 `streaming`；在 `prompt` 的 Promise 上挂 `finally` 恢复状态。`cancel` 立即把 `status` 置 `ready`，并等待 `prompt` 以 `cancelled` 结束。连接关闭时设置 `error` 文案“连接已断开，请重连”。

- [ ] **Step 5: 实现聊天界面**

消息气泡按角色区分；助手文本流式追加；工具卡可折叠显示输出；输入框 Enter 发送、Shift+Enter 换行、生成中禁用发送并显示“停止”。组件测试断言用户与助手消息顺序、工具卡标题与状态、点击停止调用 `cancel`。

- [ ] **Step 6: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/components ui/src/state
git commit -m "feat: add streaming chat, tool cards and cancellation"
```

---

### Task 7: 权限审批、模式与模型切换

**Files:**
- Create: `ui/src/components/PermissionDialog.tsx`
- Create: `ui/src/components/SettingsDialog.tsx`
- Modify: `ui/src/state/store.ts`、`ui/src/acp/connection.ts`、`ui/src/App.tsx`
- Test: `ui/src/state/permission.test.ts`、`ui/src/components/PermissionDialog.test.tsx`

**Interfaces:**
- store 增加 `permission: { title: string; options: PermissionOption[] } | null`、`answerPermission(optionId)`、`rejectPermission()`。`PermissionOption` 从 `@agentclientprotocol/sdk` 导入。ACP 的权限请求没有独立 id，store 只保留一个未决 resolver；`answerPermission`/`rejectPermission` 解析它并清空 `permission`。
- `setMode(modeId)` 调 `session/set_mode`；`setModel(modelId)` 调 `session/set_config_option`，`configId` 固定 `"model"`。

- [ ] **Step 1: 写失败的审批测试**

假连接在 `prompt` 中发起 `session/request_permission`（两个选项：`allow_once`、`reject_once`）；断言 store 的 `permission` 被填充、`status` 仍为 `streaming`；调用 `answerPermission("allow_once")` 后，假连接收到的响应为 `{ outcome: { outcome: "selected", optionId: "allow_once" } }`，prompt 继续并结束。

- [ ] **Step 2: 写失败的取消竞态测试**

审批未决时调用 `cancel()`；断言未决权限 Promise 以 `{ outcome: { outcome: "cancelled" } }` 结束，`permission` 置空，`status` 回到 `ready`。

- [ ] **Step 3: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/state/permission.test.ts`
Expected: FAIL。

- [ ] **Step 4: 实现审批队列与取消**

`connection.onPermissionRequest` 在 store 中保存 `requestId` 与 resolver；只允许一个未决审批，后续请求排队。`answerPermission` 解析 Promise；`cancel` 与连接关闭时以 `cancelled` 解析所有未决请求。

- [ ] **Step 5: 实现弹窗、设置与工具栏挂载**

弹窗显示工具标题、选项按钮（允许一次 / 始终允许 / 拒绝），Escape 等同拒绝；模式下拉来自 `NewSessionResponse.modes.availableModes`，模型下拉来自 `configOptions` 中 `id === "model"` 的选项；切换后调用 store 动作。

`App.tsx` 顶部工具栏增加“主题”和“设置”按钮：前者挂载 Task 3 的 `ThemeImportDialog`，后者挂载 `SettingsDialog`。`SettingsDialog` 提供 DeepSeek Key 密码框，打开时调用 `invoke("has_deepseek_key")` 显示“已配置/未配置”，保存时 `invoke("set_deepseek_key", { key })` 并清空输入框；非 Tauri 环境隐藏设置按钮。

- [ ] **Step 6: 运行测试并提交**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

```bash
git add ui/src/components/PermissionDialog.tsx ui/src/components/SettingsDialog.tsx ui/src/state ui/src/acp ui/src/App.tsx
git commit -m "feat: add permission dialog and mode/model switching"
```

---

### Task 8: 端到端验证与运行文档

**Files:**
- Create: `ui/e2e/fake-agent.mjs`、`ui/e2e/m0.spec.ts`、`ui/playwright.config.ts`
- Create: `README.md`
- Modify: `package.json`

**Interfaces:**
- 假 agent 监听 `127.0.0.1:4399`，实现 `initialize`、`session/new`、`session/list`、`session/load`、`session/prompt`、`session/cancel`、`session/set_mode`、`session/set_config_option`，并在 prompt 中含 `danger` 时发 `session/request_permission`。
- Playwright 用两个 webServer：`node e2e/fake-agent.mjs`、`npm run preview -- --port 5173 --strictPort`。

- [ ] **Step 1: 写假 agent**

用 `ws` 包；每帧 JSON-RPC。`initialize` 返回 `protocolVersion: 1`、`agentCapabilities.loadSession: true`、`sessionCapabilities.list: {}`。`prompt` 先推 `agent_message_chunk("你好")`，再推 `tool_call` 与 completed 更新，最后返回 `{ stopReason: "end_turn", usage: { totalTokens: 10, inputTokens: 8, outputTokens: 2 } }`。`load` 重放 `user_message_chunk` 与 `agent_message_chunk`。含 `danger` 时先发 `session/request_permission` 并等待客户端响应。

- [ ] **Step 2: 写失败的 E2E 测试**

`m0.spec.ts` 四个用例：发送消息后出现“你好”；工具卡出现“已完成”；含 `danger` 时弹窗出现，点“允许一次”后回合结束；粘贴合法 Ztheme JSON 并应用后，`document.documentElement.style.getPropertyValue("--primary")` 等于样例值。

- [ ] **Step 3: 运行确认失败**

Run: `npm --prefix ui run build && npm --prefix ui exec -- playwright test`
Expected: FAIL。

- [ ] **Step 4: 配置并跑通**

`playwright.config.ts` 设置 `webServer` 数组、`use.baseURL = "http://localhost:5173"`；每个用例用 `page.goto("/?acp=ws://127.0.0.1:4399/acp&token=test-token")`，避免基址解析丢掉 query。安装 `@playwright/test` 与 `ws`，执行 `npm --prefix ui exec -- playwright install chromium`，补齐选择器，运行至 PASS。

- [ ] **Step 5: 真实内置智能体后端手动验收**

文档写明：设置 `RUSTCODE_GOOSE_BIN` 指向已安装的 `goose.exe`；在设置里保存 DeepSeek Key；`npm --prefix ui run build && cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml`。检查清单：多轮中文聊天；`approve` 模式下工具调用弹审批；关闭应用后端口释放；浏览器打开 `pairing_link()` 能看到同一会话。

- [ ] **Step 6: 写 README 并提交**

README 覆盖：依赖、开发命令、浏览器模式、真实内置智能体后端模式、测试命令、已知限制（无 diff、无 CLAUDE.md/hooks、浏览器配对仅开发模式）。

```bash
git add ui/e2e ui/playwright.config.ts ui/package.json README.md package.json
git commit -m "test: add fake ACP agent, e2e coverage and run docs"
```

---

## Self-Review

**Spec coverage（M0 范围）：** Tauri 壳与 sidecar（Task 1、4）、隔离配置与密钥（Task 4）、ACP 接入（Task 2）、DeepSeek 预置（Task 4）、流式聊天与会话恢复（Task 5、6）、工具卡片（Task 6）、审批与模式（Task 7）、Ztheme 变量导入（Task 3）、双端（Task 4 的 pairing_link + Task 8）。未覆盖的 M1+ 项已在计划系列中列明。

**类型一致性：** `AcpConnection` 方法名、`TranscriptItem` 变体、store 动作名在 Task 2、5、6、7 之间保持一致；`bootstrap` 返回字段 `acpUrl`/`token`/`cwd` 在 Rust 与 TS 两侧同名。

**审查重点对应：** 掉线（Task 6）、审批/取消竞态（Task 7）、主题注入（Task 3）、sidecar 孤儿（Task 4）、恢复重复（Task 5）均有测试或手动检查。

**未覆盖：** diff 预览、工作区选择器、视觉品牌、打包签名、自动更新、CLAUDE.md/hooks、MCP 管理界面，均属于后续计划。

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- Tauri 启动 sidecar，经 ACP 完成流式聊天、会话恢复与工具卡片（Task 2、5、6）。
- Ztheme cssVars 主题导入（Task 3）。
