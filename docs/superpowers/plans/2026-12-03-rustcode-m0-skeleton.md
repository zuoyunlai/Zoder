# RustCode M0 技术骨架实施计划

> **已被取代（2026-12-03）：** 路线改为内置智能体后端 + ACP + 自研前端，本计划的 crates/providers/server 部分作废。新计划见 `docs/superpowers/plans/2026-12-03-tauri-acp-m0-skeleton.md`。本文仅保留作历史参考。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 搭出 RustCode 的最小可运行骨架：本地服务 + 桌面壳 + 浏览器端，用 DeepSeek（或内置 Mock）完成流式多轮聊天并持久化会话。

**Architecture:** 一个 Cargo workspace。`core` 定义内部消息与事件协议并驱动回合循环；`providers` 实现统一 Provider 抽象和 DeepSeek 的 SSE 适配；`storage` 用 SQLite 存会话与消息；`security` 封装系统钥匙串；`server` 用 axum 暴露 HTTP + SSE，只监听 127.0.0.1 并要求令牌；`apps/desktop` 是 Tauri 2 壳，启动服务后让窗口加载 `http://127.0.0.1:<port>/?token=...`；`ui` 是 React 19 + Vite 8 + Tailwind 4，同一套界面同时服务桌面和浏览器。

**Tech Stack:** Rust stable、Tauri 2、axum 0.8、tokio、sqlx 0.8（SQLite）、reqwest 0.12、keyring 3、React 19、Vite 8、Tailwind CSS 4、TypeScript、Vitest、Playwright。

**Spec:** `docs/superpowers/specs/2026-12-03-rust-claude-desktop-design.md`

**计划系列：** 本计划只覆盖设计文档的 M0。M1 编码闭环（工具、权限、diff、主题基础）、M2 多厂商与可靠性、M3 上下文与兼容层基础、M4 发布与 Ztheme 集成、M5 MCP 各自单独成计划。本计划不做工具调用、不做 MCP、不做主题导入、不做插件兼容。

## 执行波次

- 第 1 波（串行）：Task 1。
- 第 2 波（并行）：Task 2、Task 3、Task 8。
- 第 3 波（并行）：Task 4、Task 9。
- 第 4 波（串行）：Task 5。
- 第 5 波（串行）：Task 6。
- 第 6 波（串行）：Task 7。
- 第 7 波（串行）：Task 10。

并行约束：同一波内的任务不得修改同一文件；Task 1 必须一次性声明全部 workspace 成员与共享依赖；每个并行分支完成后先各自复核，汇合后跑全量 `cargo test` 与前端测试。

## Global Constraints

- Rust 稳定版，edition 2021，workspace resolver 2。
- Node.js ≥ 20.19，React 19，Vite 8，Tailwind CSS 4，TypeScript。
- 服务只绑定 `127.0.0.1`，端口默认 0（由系统分配）；桌面壳与浏览器端连接同一个服务。
- 每次服务启动生成新的访问令牌；除 `/api/health` 外所有 API 都要求 `Authorization: Bearer <token>`。
- API Key 只存系统钥匙串；不得写入 SQLite、日志或任何 HTTP 响应。
- SQLite 默认路径为系统数据目录下的 `rustcode/rustcode.db`；测试用内存库，测试连接池 `max_connections = 1`。
- 默认模型配置：provider `deepseek`、base URL `https://api.deepseek.com`、model `deepseek-chat`。
- SSE 线格式固定为 `data: <json>\n\n`，事件 JSON 使用本计划的 `StreamEvent` 标签格式。
- 界面文案使用简体中文；不引入遥测。
- 所有命令在项目根目录 `rustcode/` 下执行。

## Review Focus

1. **SSE 分块边界**：网络字节可能从任意位置切开，包括多字节 UTF-8 字符中间；解析器必须按字节缓冲，不能丢字或乱码。测试放在 Task 2 和 Task 8。
2. **令牌鉴权**：缺令牌、错令牌、空令牌都必须返回 401；健康检查除外；任何响应都不得包含 API Key。测试放在 Task 5。
3. **会话持久化**：一轮对话结束后，用户消息与助手消息各只落库一次；错误时不得写入空的助手消息；刷新后顺序不变。测试放在 Task 4 和 Task 5。
4. **上游异常**：上游返回非 2xx、非法 JSON、缺少 `[DONE]`、缺少 usage 时，流必须以 `Error` 或 `Done` 收尾，界面不能一直卡在“生成中”。测试放在 Task 2 和 Task 4。
5. **静态资源与 API 优先级**：`/api/*` 的未知路径必须返回 404 JSON，不能回落成 `index.html`；只有非 API 路径才做 SPA 回落。测试放在 Task 6。

---

## File Structure

```
rustcode/
├── Cargo.toml                      # workspace
├── rust-toolchain.toml
├── .gitignore
├── crates/
│   ├── core/
│   │   ├── Cargo.toml
│   │   ├── src/lib.rs
│   │   ├── src/message.rs          # Role, ContentPart, Message
│   │   ├── src/event.rs            # StreamEvent, StopReason
│   │   ├── src/agent.rs            # Agent::run_turn
│   │   └── tests/protocol.rs
│   ├── providers/
│   │   ├── Cargo.toml
│   │   ├── src/lib.rs              # Provider, ProviderFactory, ChatRequest
│   │   ├── src/sse.rs              # SseDecoder
│   │   ├── src/deepseek.rs
│   │   ├── src/mock.rs
│   │   └── tests/deepseek.rs
│   ├── storage/
│   │   ├── Cargo.toml
│   │   ├── src/lib.rs              # SqliteStore
│   │   ├── src/models.rs           # Session
│   │   ├── migrations/0001_init.sql
│   │   └── tests/store.rs
│   ├── security/
│   │   ├── Cargo.toml
│   │   ├── src/lib.rs              # KeyStore, SystemKeyStore, MemoryKeyStore
│   │   └── tests/keystore.rs
│   └── server/
│       ├── Cargo.toml
│       ├── src/lib.rs              # start(), ServerHandle
│       ├── src/state.rs            # AppState, ProviderSettings
│       ├── src/auth.rs
│       ├── src/routes.rs
│       ├── src/main.rs             # rustcode-server 二进制
│       └── tests/api.rs
├── apps/desktop/src-tauri/
│   ├── Cargo.toml
│   ├── build.rs
│   ├── tauri.conf.json
│   └── src/main.rs
└── ui/
    ├── package.json
    ├── vite.config.ts
    ├── tsconfig.json
    ├── index.html
    ├── src/main.tsx
    ├── src/App.tsx
    ├── src/styles.css
    ├── src/api/types.ts
    ├── src/api/client.ts
    ├── src/api/sse.ts
    ├── src/state/store.ts
    ├── src/components/SessionList.tsx
    ├── src/components/ChatPane.tsx
    ├── src/components/Composer.tsx
    ├── src/components/SettingsDialog.tsx
    ├── src/api/sse.test.ts
    ├── src/api/client.test.ts
    ├── src/state/store.test.ts
    ├── playwright.config.ts
    └── e2e/chat.spec.ts
```

---

### Task 1: Workspace 与内部协议类型

**Files:**
- Create: `Cargo.toml`
- Create: `rust-toolchain.toml`
- Create: `.gitignore`
- Create: `crates/core/Cargo.toml`
- Create: `crates/core/src/lib.rs`
- Create: `crates/core/src/message.rs`
- Create: `crates/core/src/event.rs`
- Test: `crates/core/tests/protocol.rs`

**Interfaces:**
- Produces: `Role`（`System/User/Assistant/Tool`，serde snake_case）、`ContentPart::Text { text: String }`、`Message { id: Uuid, role: Role, parts: Vec<ContentPart>, created_at: DateTime<Utc> }`、`Message::user(text) / Message::assistant(text) / Message::text() -> String`、`StreamEvent::{TextDelta, Usage, Done, Error}`、`StopReason::{EndTurn, MaxTokens, Cancelled, Error}`。
- Produces: `StreamEvent` 的 JSON 标签为 `text_delta`、`usage`、`done`、`error`。

- [ ] **Step 1: 写失败的协议测试**

```rust
// crates/core/tests/protocol.rs
use rustcode_core::{Message, StopReason, StreamEvent};

#[test]
fn message_serializes_with_typed_parts() {
    let message = Message::user("你好");
    let json = serde_json::to_value(&message).unwrap();
    assert_eq!(json["role"], "user");
    assert_eq!(json["parts"][0]["type"], "text");
    assert_eq!(json["parts"][0]["text"], "你好");

    let restored: Message = serde_json::from_value(json).unwrap();
    assert_eq!(restored.text(), "你好");
}

#[test]
fn stream_event_uses_tagged_json() {
    assert_eq!(
        serde_json::to_value(StreamEvent::TextDelta { text: "你".into() }).unwrap(),
        serde_json::json!({"type": "text_delta", "text": "你"})
    );
    assert_eq!(
        serde_json::to_value(StreamEvent::Usage { input_tokens: 3, output_tokens: 2 }).unwrap(),
        serde_json::json!({"type": "usage", "input_tokens": 3, "output_tokens": 2})
    );
    assert_eq!(
        serde_json::to_value(StreamEvent::Done { stop_reason: StopReason::EndTurn }).unwrap(),
        serde_json::json!({"type": "done", "stop_reason": "end_turn"})
    );
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test -p rustcode-core`
Expected: FAIL，提示找不到 `rustcode-core` 包或文件不存在。

- [ ] **Step 3: 建 workspace 与核心类型**

根 `Cargo.toml` 使用 `members = ["crates/core"]`，`resolver = "2"`，并在 `[workspace.dependencies]` 中声明 `serde`、`serde_json`、`uuid`（`v4` + `serde`）、`chrono`（`serde`）、`thiserror`、`async-trait`、`futures-util`、`tokio`、`async-stream`。`crates/core/Cargo.toml` 依赖这些 workspace 依赖。

`message.rs` 里定义：

```rust
pub fn user(text: impl Into<String>) -> Self;
pub fn assistant(text: impl Into<String>) -> Self;
pub fn text(&self) -> String;
```

`text()` 拼接所有 `ContentPart::Text` 的文本。`event.rs` 用 `#[serde(tag = "type", rename_all = "snake_case")]`。`created_at` 用 `Utc::now()`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test -p rustcode-core`
Expected: PASS，两个测试通过。

- [ ] **Step 5: 提交**

```bash
git add Cargo.toml rust-toolchain.toml .gitignore crates/core
git commit -m "feat: scaffold workspace and core protocol types"
```

---

### Task 2: Provider 抽象、SSE 解码与 DeepSeek 适配

**Files:**
- Create: `crates/providers/Cargo.toml`
- Create: `crates/providers/src/lib.rs`
- Create: `crates/providers/src/sse.rs`
- Create: `crates/providers/src/deepseek.rs`
- Create: `crates/providers/src/mock.rs`
- Test: `crates/providers/tests/deepseek.rs`

**Interfaces:**
- Consumes: `rustcode_core::{Message, StreamEvent, StopReason}`。
- Produces: `ChatRequest { model: String, system: Option<String>, messages: Vec<Message>, max_tokens: Option<u32>, temperature: Option<f32> }`。
- Produces: `CapabilityProfile { context_window: u32, max_output: u32 }`。
- Produces: `ProviderError::{MissingApiKey, Http(reqwest::Error), Api { status: u16, message: String }, InvalidResponse(String)}`。
- Produces: `#[async_trait] pub trait Provider { fn name(&self) -> &'static str; fn capability(&self) -> CapabilityProfile; async fn stream_chat(&self, request: ChatRequest) -> Result<BoxStream<'static, Result<StreamEvent, ProviderError>>, ProviderError>; }`。
- Produces: `#[async_trait] pub trait ProviderFactory { async fn build(&self) -> Result<Arc<dyn Provider>, ProviderError>; }` 与 `StaticFactory(pub Arc<dyn Provider>)`。
- Produces: `DeepSeekProvider::new(api_key)` 与 `DeepSeekProvider::with_base_url(api_key, base_url)`。
- Produces: `MockProvider::new(chunks: Vec<String>)`、`MockProvider::last_request() -> Option<ChatRequest>`。
- Produces: `SseDecoder::default()`、`SseDecoder::push(&mut self, bytes: &[u8]) -> Vec<String>`（返回完整的 `data:` 负载，不含前缀）。

- [ ] **Step 1: 写失败的 SSE 解码测试**

```rust
// crates/providers/tests/deepseek.rs
use rustcode_providers::sse::SseDecoder;

#[test]
fn decoder_handles_arbitrary_byte_splits() {
    let body = b"data: {\"a\":\"\xe4\xbd\xa0\"}\n\ndata: [DONE]\n\n";
    let mut decoder = SseDecoder::default();
    let mut payloads = Vec::new();
    for byte in body {
        payloads.extend(decoder.push(&[*byte]));
    }
    assert_eq!(payloads, vec!["{\"a\":\"你\"}", "[DONE]"]);
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test -p rustcode-providers decoder_handles_arbitrary_byte_splits`
Expected: FAIL，包或模块不存在。

- [ ] **Step 3: 实现 SseDecoder**

按字节缓冲，以 `\n\n` 切事件；每个事件逐行取 `data:` 后的内容。保持缓冲区中的原始字节，直到事件完整后再做 UTF-8 转换，避免多字节字符被切断。

- [ ] **Step 4: 写 DeepSeek 流式测试**

用 `wiremock` 启动假服务，返回以下 SSE：

```
data: {"choices":[{"delta":{"content":"你"},"finish_reason":null}]}

data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}

data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}

data: [DONE]

```

断言事件依次为 `TextDelta("你")`、`TextDelta("好")`、`Usage{input_tokens:3, output_tokens:2}`、`Done{EndTurn}`。另写一个 401 测试，断言 `ProviderError::Api { status: 401, .. }`。

- [ ] **Step 5: 运行测试确认失败**

Run: `cargo test -p rustcode-providers`
Expected: FAIL，`DeepSeekProvider` 与 `MockProvider` 未定义。

- [ ] **Step 6: 实现 Provider、DeepSeek 与 Mock**

DeepSeek 请求 `POST {base_url}/chat/completions`，body 包含 `model`、`messages`、`stream: true`、`stream_options: {include_usage: true}`；把 `Message` 的角色与 `text()` 映射成 OpenAI 的 `{role, content}`。使用 `reqwest::Response::bytes_stream()` 驱动 `SseDecoder`。解析 `choices[0].delta.content`、`choices[0].finish_reason`、`usage.prompt_tokens/completion_tokens`；`[DONE]` 发出 `Done`；流结束时若没有 `[DONE]` 也补一个 `Done`。`MockProvider` 按 `chunks` 逐条发出 `TextDelta`，再发 `Usage{0,0}` 和 `Done{EndTurn}`，并把最近一次 `ChatRequest` 存进 `Mutex` 供测试读取。

- [ ] **Step 7: 运行测试确认通过**

Run: `cargo test -p rustcode-providers`
Expected: PASS，SSE、DeepSeek 流式、401 三个测试通过。

- [ ] **Step 8: 提交**

```bash
git add crates/providers
git commit -m "feat: add provider abstraction and DeepSeek SSE adapter"
```

---

### Task 3: SQLite 存储与系统钥匙串

**Files:**
- Create: `crates/storage/Cargo.toml`
- Create: `crates/storage/src/lib.rs`
- Create: `crates/storage/src/models.rs`
- Create: `crates/storage/migrations/0001_init.sql`
- Create: `crates/security/Cargo.toml`
- Create: `crates/security/src/lib.rs`
- Test: `crates/storage/tests/store.rs`
- Test: `crates/security/tests/keystore.rs`

**Interfaces:**
- Produces: `Session { id: Uuid, title: String, created_at: DateTime<Utc>, updated_at: DateTime<Utc> }`（serde）。
- Produces: `SqliteStore::connect(url: &str) -> anyhow::Result<Self>`、`connect_in_memory()`、`migrate()`、`create_session(title: &str)`、`list_sessions()`、`get_session(id: Uuid)`、`append_message(session_id: Uuid, message: &Message)`、`list_messages(session_id: Uuid)`、`touch_session(id: Uuid)`、`set_setting(key: &str, value: &serde_json::Value)`、`get_setting(key: &str) -> Option<serde_json::Value>`。
- Produces: `KeyStore` trait（`set/get/delete`，account 为字符串）、`SystemKeyStore::new(service)`、`MemoryKeyStore`。

- [ ] **Step 1: 写失败的存储测试**

```rust
#[tokio::test]
async fn stores_and_lists_messages_in_order() {
    let store = SqliteStore::connect_in_memory().await.unwrap();
    store.migrate().await.unwrap();
    let session = store.create_session("新会话").await.unwrap();
    store.append_message(session.id, &Message::user("第一句")).await.unwrap();
    store.append_message(session.id, &Message::assistant("第二句")).await.unwrap();

    let messages = store.list_messages(session.id).await.unwrap();
    assert_eq!(
        messages.iter().map(Message::text).collect::<Vec<_>>(),
        vec!["第一句", "第二句"]
    );
    assert_eq!(store.list_sessions().await.unwrap()[0].id, session.id);
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test -p rustcode-storage stores_and_lists_messages_in_order`
Expected: FAIL，包不存在。

- [ ] **Step 3: 实现存储**

建表：

```sql
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  role TEXT NOT NULL,
  parts_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_messages_session_created ON messages(session_id, created_at);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);
```

用 `sqlx::migrate!("./migrations")`。`connect_in_memory` 用 `SqlitePoolOptions::new().max_connections(1)` 连接 `sqlite::memory:`。消息的 `parts` 序列化为 JSON 存 `parts_json`，读取时反序列化。所有时间存 RFC3339。

- [ ] **Step 4: 写钥匙串测试**

```rust
#[test]
fn memory_key_store_round_trips() {
    let store = MemoryKeyStore::default();
    assert_eq!(store.get("deepseek").unwrap(), None);
    store.set("deepseek", "sk-test").unwrap();
    assert_eq!(store.get("deepseek").unwrap().as_deref(), Some("sk-test"));
    store.delete("deepseek").unwrap();
    assert_eq!(store.get("deepseek").unwrap(), None);
}
```

- [ ] **Step 5: 实现 KeyStore**

`SystemKeyStore` 用 `keyring::Entry::new(service, account)` 的 `set_password/get_password/delete_credential`，把 `keyring::Error::NoEntry` 映射为 `Ok(None)`。`MemoryKeyStore` 用 `Mutex<HashMap<String, String>>`。系统钥匙串测试标记 `#[ignore]`，避免 CI 无凭据环境失败。

- [ ] **Step 6: 运行测试确认通过**

Run: `cargo test -p rustcode-storage -p rustcode-security`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add crates/storage crates/security
git commit -m "feat: add SQLite store and keychain-backed key storage"
```

---

### Task 4: Agent 回合循环

**Files:**
- Create: `crates/core/src/agent.rs`
- Modify: `crates/core/src/lib.rs`
- Modify: `crates/core/Cargo.toml`（依赖 `rustcode-providers`、`rustcode-storage`、`async-stream`）
- Test: `crates/core/tests/agent.rs`

**Interfaces:**
- Consumes: `ProviderFactory`、`Provider`、`ChatRequest`、`SqliteStore`、`Message`、`StreamEvent`。
- Produces: `Agent::new(factory: Arc<dyn ProviderFactory>, store: Arc<SqliteStore>) -> Self`。
- Produces: `Agent::run_turn(&self, session_id: Uuid, model: String, user_text: String) -> impl Stream<Item = StreamEvent> + Send + 'static`。
- Produces: 常量 `SYSTEM_PROMPT: &str`。

- [ ] **Step 1: 写失败的 Agent 测试**

```rust
#[tokio::test]
async fn streams_and_persists_a_turn() {
    let store = Arc::new(SqliteStore::connect_in_memory().await.unwrap());
    store.migrate().await.unwrap();
    let session = store.create_session("新会话").await.unwrap();
    let provider = Arc::new(MockProvider::new(vec!["你".into(), "好".into()]));
    let agent = Agent::new(Arc::new(StaticFactory(provider.clone())), store.clone());

    let mut stream = agent.run_turn(session.id, "deepseek-chat".into(), "早上好".into());
    let mut events = Vec::new();
    while let Some(event) = stream.next().await {
        events.push(event);
    }

    assert_eq!(events, vec![
        StreamEvent::TextDelta { text: "你".into() },
        StreamEvent::TextDelta { text: "好".into() },
        StreamEvent::Usage { input_tokens: 0, output_tokens: 0 },
        StreamEvent::Done { stop_reason: StopReason::EndTurn },
    ]);

    let messages = store.list_messages(session.id).await.unwrap();
    assert_eq!(
        messages.iter().map(Message::text).collect::<Vec<_>>(),
        vec!["早上好", "你好"]
    );
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test -p rustcode-core streams_and_persists_a_turn`
Expected: FAIL，`Agent` 未定义。

- [ ] **Step 3: 实现 Agent**

`run_turn` 用 `async_stream::stream!`。流程：读取历史消息；把用户消息落库；`factory.build()`；构造 `ChatRequest`（`system: Some(SYSTEM_PROMPT)`，历史加当前用户消息）；消费 provider 流；把 `TextDelta` 文本累积起来并透传事件；遇到 `ProviderError` 发出 `StreamEvent::Error` 并结束；收到 `Done` 后把助手消息（仅当累积文本非空）落库，再 `touch_session`，最后结束。`factory.build()` 失败时发出 `Error`，不落库助手消息。

- [ ] **Step 4: 写第二个测试：历史会进入下一次请求**

用 `MockProvider::last_request()` 断言第二轮请求的 `messages` 长度为 3（用户、助手、新用户），且 `system` 不为空。

- [ ] **Step 5: 运行测试确认通过**

Run: `cargo test -p rustcode-core`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add crates/core
git commit -m "feat: add agent turn loop with streaming persistence"
```

---

### Task 5: HTTP 服务、令牌鉴权与 SSE

**Files:**
- Create: `crates/server/Cargo.toml`
- Create: `crates/server/src/lib.rs`
- Create: `crates/server/src/state.rs`
- Create: `crates/server/src/auth.rs`
- Create: `crates/server/src/routes.rs`
- Test: `crates/server/tests/api.rs`

**Interfaces:**
- Consumes: `Agent`、`SqliteStore`、`KeyStore`、`ProviderFactory`。
- Produces: `ProviderSettings { provider: String, base_url: String, model: String }`（serde，默认值按约束）。
- Produces: `#[derive(Clone)] AppState { agent: Arc<Agent>, store: Arc<SqliteStore>, keys: Arc<dyn KeyStore>, settings: Arc<tokio::sync::RwLock<ProviderSettings>>, token: String }`。
- Produces: `DeepSeekFactory { keys: Arc<dyn KeyStore>, settings: Arc<RwLock<ProviderSettings>> }`，实现 `ProviderFactory`，读取 `keys.get("deepseek")`；缺失时返回 `ProviderError::MissingApiKey`。
- Produces: `pub fn router(state: AppState) -> axum::Router`。
- 路由：`GET /api/health`（免鉴权）、`GET/POST /api/sessions`、`GET /api/sessions/{id}/messages`、`POST /api/sessions/{id}/messages`（SSE）、`GET/PUT /api/settings`、`PUT/DELETE /api/settings/api-key`。

- [ ] **Step 1: 写失败的鉴权与会话测试**

用 `tower::ServiceExt::oneshot` 请求 `router(state)`：

```rust
#[tokio::test]
async fn requires_bearer_token_for_sessions() {
    let app = test_app().await;
    let response = app.clone().oneshot(
        Request::builder().uri("/api/sessions").body(Body::empty()).unwrap()
    ).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let response = app.oneshot(
        Request::builder()
            .uri("/api/sessions")
            .header("authorization", "Bearer test-token")
            .body(Body::empty()).unwrap()
    ).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test -p rustcode-server requires_bearer_token_for_sessions`
Expected: FAIL，包不存在。

- [ ] **Step 3: 实现状态、鉴权与基础路由**

鉴权中间件从 `Authorization` 头取 `Bearer ` 后的值，常量时间比较（用 `subtle` 或逐字节异或）；失败返回 401 JSON `{"error":"unauthorized"}`。`/api/health` 在同一路由树里，但中间件对这条路径直接放行。`GET /api/sessions` 返回 `Vec<Session>`；`POST /api/sessions` 接受可选 `{"title": "..."}`，默认“新会话”。

- [ ] **Step 4: 写 SSE 与会话持久化测试**

用 MockProvider 构造 Agent，POST `/api/sessions/{id}/messages`，读完整响应体，断言包含 `data: {"type":"text_delta"` 和 `data: {"type":"done"`；随后 GET 消息列表，断言用户与助手各一条，助手文本为 Mock 的拼接结果。

- [ ] **Step 5: 实现消息路由**

`POST /api/sessions/{id}/messages` 校验会话存在（不存在 404），解析 `{"text": "..."}`，把 `agent.run_turn(...)` 映射为 `axum::response::Sse`，每个事件用 `Event::default().json_data(&event)`，映射失败转为 `Error` 事件。

- [ ] **Step 6: 写设置与密钥测试**

GET `/api/settings` 返回 `api_key_set: false`；PUT `/api/settings/api-key` 写入 `{"key":"sk-test"}` 后返回 `api_key_set: true`；两个响应体都不得包含 `sk-test`。PUT `/api/settings` 更新 base URL 与 model，并可通过 GET 读回。

- [ ] **Step 7: 实现设置路由**

`PUT /api/settings` 更新内存中的 `ProviderSettings` 并写入 `store.set_setting("provider", ...)`；`PUT /api/settings/api-key` 调 `keys.set("deepseek", key)`；`DELETE` 调 `keys.delete("deepseek")`。

- [ ] **Step 8: 运行测试确认通过并提交**

Run: `cargo test -p rustcode-server`
Expected: PASS。

```bash
git add crates/server
git commit -m "feat: add local HTTP service with token auth and SSE chat"
```

---

### Task 6: 服务二进制、静态资源与配对链接

**Files:**
- Create: `crates/server/src/main.rs`
- Modify: `crates/server/src/lib.rs`
- Test: `crates/server/tests/static.rs`

**Interfaces:**
- Produces: `ServerConfig { bind: SocketAddr, token: String, ui_dir: Option<PathBuf> }`。
- Produces: `ServerHandle { pub addr: SocketAddr, pub token: String }` 与 `ServerHandle::shutdown(self).await`。
- Produces: `pub async fn start(config: ServerConfig, state: AppState) -> anyhow::Result<ServerHandle>`。
- 二进制环境变量：`RUSTCODE_PORT`（默认 0，绑定 `127.0.0.1`）、`RUSTCODE_BIND`（可选，覆盖完整绑定地址）、`RUSTCODE_TOKEN`（省略则随机生成）、`RUSTCODE_UI_DIR`、`RUSTCODE_DATA_DIR`、`RUSTCODE_PROVIDER`（`deepseek` 或 `mock`）。

- [ ] **Step 1: 写失败的静态资源测试**

用临时目录放 `index.html`，`start` 后请求 `/` 断言返回 index；请求 `/some/spa/path` 断言也返回 index；请求 `/api/unknown` 断言 404 且不是 HTML。

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test -p rustcode-server --test static`
Expected: FAIL，`start` 未定义。

- [ ] **Step 3: 实现 start 与静态回落**

用 `tokio::net::TcpListener::bind(config.bind)`，拿到实际端口。所有 API 挂在 `/api` 下，健康检查由鉴权中间件放行；最后 `fallback_service(ServeDir::new(ui_dir).fallback(ServeFile::new(index.html)))`。`/api` 未匹配路径由 axum 返回 404 JSON，不进入静态回落。`shutdown` 通过 `oneshot` 通知 axum serve 退出，并 await join handle。

- [ ] **Step 4: 实现二进制**

启动时解析环境变量，打开数据目录下的 SQLite 并迁移，加载 provider 设置，构造 `SystemKeyStore`、`DeepSeekFactory`（或 `StaticFactory(MockProvider::new(vec!["你好，".into(), "我是 RustCode。".into()]))`）、`Agent`、`AppState`，然后 `start`。打印：

```
RustCode 服务已启动
配对链接: http://127.0.0.1:<port>/?token=<token>
```

- [ ] **Step 5: 运行测试与二进制冒烟**

Run: `cargo test -p rustcode-server`
Expected: PASS。

Run: `RUSTCODE_PROVIDER=mock RUSTCODE_UI_DIR=ui/dist RUSTCODE_TOKEN=test-token cargo run -p rustcode-server`
Expected: 打印配对链接；`curl -H "Authorization: Bearer test-token" http://127.0.0.1:<port>/api/sessions` 返回 `[]`。

- [ ] **Step 6: 提交**

```bash
git add crates/server
git commit -m "feat: add server binary with static UI serving and pairing URL"
```

---

### Task 7: Tauri 桌面壳

**Files:**
- Create: `apps/desktop/src-tauri/Cargo.toml`
- Create: `apps/desktop/src-tauri/build.rs`
- Create: `apps/desktop/src-tauri/tauri.conf.json`
- Create: `apps/desktop/src-tauri/src/main.rs`

**Interfaces:**
- Consumes: `rustcode_server::{start, ServerConfig, AppState}`、`rustcode_storage::SqliteStore`、`rustcode_security::SystemKeyStore`、`DeepSeekFactory`。
- Produces: 桌面窗口加载 `http://127.0.0.1:<port>/?token=<token>`；窗口关闭时服务退出。

- [ ] **Step 1: 搭 Tauri 工程**

`Cargo.toml` 依赖 `tauri = "2"`，`build-dependencies` 加 `tauri-build = "2"`；`tauri.conf.json` 设 `productName: "RustCode"`、`identifier: "com.rustcode.app"`、`version: "0.1.0"`、`bundle.active: false`、`build.frontendDist: "../../../ui/dist"`、`app.windows: []`。`build.rs` 调 `tauri_build::build()`。

- [ ] **Step 2: 实现启动流程**

在 `setup` 中用 `tauri::async_runtime::block_on` 启动服务：数据目录用 `RUSTCODE_DATA_DIR` 或系统数据目录；`ui_dir` 用 `RUSTCODE_UI_DIR`，否则用 `CARGO_MANIFEST_DIR/../../../ui/dist`；token 随机生成；构造与 Task 6 相同的 `AppState`。拿到 `ServerHandle` 后创建窗口：

```rust
let url: tauri::Url = format!("http://{}/?token={}", handle.addr, handle.token).parse()?;
tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url))
    .title("RustCode")
    .inner_size(1280.0, 800.0)
    .build()?;
app.manage(std::sync::Mutex::new(Some(handle)));
```

在 `RunEvent::Exit` 中取出 handle 并 `block_on(handle.shutdown())`。`app.security.csp` 设为允许 `'self'` 与 `http://127.0.0.1:*`。

- [ ] **Step 3: 编译验证**

Run: `cargo build -p rustcode-desktop`
Expected: 编译通过。

- [ ] **Step 4: 手动冒烟**

先 `npm --prefix ui run build`（若 Task 8–9 尚未完成，可用临时 `ui/dist/index.html` 占位）。运行：

`RUSTCODE_PROVIDER=mock cargo run -p rustcode-desktop`

Expected: 窗口打开并显示 `index.html` 内容；关闭窗口后端口不再监听。

- [ ] **Step 5: 提交**

```bash
git add apps/desktop
git commit -m "feat: add Tauri shell that hosts the local service"
```

---

### Task 8: 前端脚手架、主题 token 与 API 客户端

**Files:**
- Create: `ui/package.json`
- Create: `ui/vite.config.ts`
- Create: `ui/tsconfig.json`
- Create: `ui/index.html`
- Create: `ui/src/main.tsx`
- Create: `ui/src/App.tsx`
- Create: `ui/src/styles.css`
- Create: `ui/src/api/types.ts`
- Create: `ui/src/api/client.ts`
- Create: `ui/src/api/sse.ts`
- Test: `ui/src/api/sse.test.ts`
- Test: `ui/src/api/client.test.ts`

**Interfaces:**
- Produces: 与 Rust 协议一致的 TS 类型 `Session`、`Message`、`StreamEvent`、`Settings`。
- Produces: `resolveBootstrap(): { baseUrl: string; token: string }`；从 URL 的 `token` 参数读取并写入 `localStorage`，随后用 `history.replaceState` 从地址栏移除。
- Produces: `parseSseStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent>`。
- Produces: `ApiClient` 构造 `(baseUrl: string, token: string)`，方法 `listSessions`、`createSession(title?)`、`listMessages(id)`、`streamMessage(id, text)`、`getSettings`、`updateSettings(patch)`、`setApiKey(key)`、`clearApiKey()`。

- [ ] **Step 1: 写失败的 SSE 解析测试**

用 `TextEncoder` 生成 `data: {"type":"text_delta","text":"你"}\n\n`，按字节逐个放进 `ReadableStream`，断言解析出 `{type:"text_delta", text:"你"}`；再测两个事件连在一起、以及 `data:` 行被切开的情况。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/api/sse.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 搭前端与主题 token**

`package.json` 依赖 `react@19`、`react-dom@19`、`zustand`；开发依赖 `vite@8`、`@vitejs/plugin-react@6`、`typescript`、`tailwindcss@4`、`@tailwindcss/vite`、`vitest`、`jsdom`、`@testing-library/react`。`styles.css` 引入 Tailwind 并用 shadcn 式变量定义 `:root` 与 `.dark`（`--background`、`--foreground`、`--card`、`--primary`、`--border`、`--radius`、`--font-sans`、`--font-mono`），通过 `@theme inline` 映射成 Tailwind 颜色与圆角。`App.tsx` 先渲染占位标题“RustCode”。

- [ ] **Step 4: 实现 SSE 解析与 ApiClient**

`parseSseStream` 用 `TextDecoder` 的 `{stream: true}`，按 `\n\n` 切块，逐行取 `data: ` 后 `JSON.parse`。`ApiClient` 统一加 `Authorization: Bearer`；非 2xx 抛 `ApiError(status, body)`；`streamMessage` POST 后把 `response.body` 交给解析器。`resolveBootstrap` 同接口说明。

- [ ] **Step 5: 写失败的 ApiClient 测试**

用 `vi.stubGlobal("fetch", ...)` 断言请求带 `Authorization`、URL 正确、401 时抛错；`streamMessage` 能从假 ReadableStream 产出事件。

- [ ] **Step 6: 运行测试确认通过**

Run: `npm --prefix ui test -- --run`
Expected: PASS。

- [ ] **Step 7: 构建验证**

Run: `npm --prefix ui run build`
Expected: 生成 `ui/dist/index.html` 与资源，无 TypeScript 错误。

- [ ] **Step 8: 提交**

```bash
git add ui
git commit -m "feat: scaffold React UI with theme tokens and streaming API client"
```

---

### Task 9: 前端状态、聊天界面与设置

**Files:**
- Create: `ui/src/state/store.ts`
- Create: `ui/src/components/SessionList.tsx`
- Create: `ui/src/components/ChatPane.tsx`
- Create: `ui/src/components/Composer.tsx`
- Create: `ui/src/components/SettingsDialog.tsx`
- Modify: `ui/src/App.tsx`
- Test: `ui/src/state/store.test.ts`

**Interfaces:**
- Consumes: `ApiClient`、`parseSseStream`、TS 类型。
- Produces: `createAppStore(client: ApiClient)` 返回 Zustand store，供测试注入；`useAppStore` 是用默认 `ApiClient` 创建的单例。状态 `sessions`、`currentId`、`messages`、`streaming`、`error`，动作 `init()`、`openSession(id)`、`createSession()`、`send(text)`、`saveSettings(patch)`、`saveApiKey(key)`。

- [ ] **Step 1: 写失败的 store 测试**

用假 `ApiClient`：`init()` 后 `sessions` 有值；`send("你好")` 后 `messages` 追加用户消息，流式事件把助手文本拼起来，结束后 `streaming === false`，并重新拉取消息。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui test -- --run src/state/store.test.ts`
Expected: FAIL，store 不存在。

- [ ] **Step 3: 实现 store**

`send` 先把用户消息乐观加入列表，调用 `streamMessage`；遇到 `text_delta` 追加到最后一条助手消息；`done` 后调用 `listMessages` 校准；`error` 设置 `error` 并结束 `streaming`。任何异常都要把 `streaming` 置回 false。

- [ ] **Step 4: 实现界面组件**

布局：左侧会话列表（新建按钮、标题、时间），中间对话流（用户/助手气泡、流式光标、错误条），底部输入框（Enter 发送、Shift+Enter 换行、生成中禁用）。设置弹窗包含 base URL、model、API Key 密码框；已配置时显示“已配置”，不回显密钥；保存后清空输入框。

- [ ] **Step 5: 写组件测试**

渲染 `SettingsDialog`，断言不回显传入的密钥；渲染 `ChatPane`，断言用户与助手消息按顺序显示。

- [ ] **Step 6: 运行测试与构建**

Run: `npm --prefix ui test -- --run && npm --prefix ui run build`
Expected: PASS，构建成功。

- [ ] **Step 7: 提交**

```bash
git add ui
git commit -m "feat: add chat UI with session restore and settings"
```

---

### Task 10: 双客户端端到端验收与运行文档

**Files:**
- Create: `ui/playwright.config.ts`
- Create: `ui/e2e/server.mjs`
- Create: `ui/e2e/chat.spec.ts`
- Create: `README.md`

**Interfaces:**
- Consumes: 已构建的 `ui/dist` 与 `rustcode-server`。
- Produces: 可重复的双浏览器端验收测试；桌面端手动检查清单。

- [ ] **Step 1: 写端到端测试**

`ui/e2e/server.mjs` 用 `child_process.spawn` 启动 `cargo run -p rustcode-server`，注入 `RUSTCODE_PROVIDER=mock`、`RUSTCODE_PORT=4317`、`RUSTCODE_TOKEN=test-token`、`RUSTCODE_UI_DIR=ui/dist`。`playwright.config.ts` 的 `webServer.command` 为 `node e2e/server.mjs`，`url` 为 `http://127.0.0.1:4317/?token=test-token`。

测试一：打开配对链接，发送“你好”，断言页面出现 Mock 的流式文本；刷新后断言消息仍在。

测试二：第二个浏览器上下文打开同一链接，断言能看到第一个上下文的会话与消息。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix ui run build && npm --prefix ui exec -- playwright test`
Expected: FAIL，测试文件或服务未就绪。

- [ ] **Step 3: 配置并跑通**

安装 `@playwright/test`，`npm --prefix ui exec -- playwright install chromium`。补 `ui/e2e/chat.spec.ts` 的选择器（会话列表、输入框、发送按钮、消息气泡）。运行：

`npm --prefix ui run build && npm --prefix ui exec -- playwright test`

Expected: PASS，两个用例通过。

- [ ] **Step 4: 写 README 运行说明**

包含：浏览器模式（先构建 `ui`，再 `RUSTCODE_PROVIDER=mock cargo run -p rustcode-server`，打开配对链接）；桌面模式（构建 `ui`，`cargo run -p rustcode-desktop`）；真实 DeepSeek 模式（在设置里填 API Key，或省略 `RUSTCODE_PROVIDER` 默认 deepseek）；测试命令。桌面手动检查清单：窗口打开、发送消息、关闭窗口后端口释放。

- [ ] **Step 5: 桌面手动验收**

Run: `npm --prefix ui run build && cargo run -p rustcode-desktop`
Expected: 窗口打开，能完成多轮对话；关闭窗口后服务退出。

- [ ] **Step 6: 提交**

```bash
git add ui/e2e ui/playwright.config.ts ui/package.json ui/package-lock.json README.md
git commit -m "test: add dual-client end-to-end coverage and run docs"
```

---

## Self-Review

**Spec coverage（M0 范围）：** workspace（Task 1）、本地服务 HTTP + SSE + 令牌（Task 5–6）、Tauri 壳（Task 7）、React 19 + Vite 8 + Tailwind 4（Task 8）、DeepSeek 适配（Task 2）、流式聊天（Task 4、8、9）、会话持久化（Task 3–5）、密钥管理（Task 3、5）、双端验收（Task 10）、本地服务只绑 127.0.0.1（Task 6）、密钥不外泄（Task 5）。主题基础只做 token 脚手架（Task 8），完整 Ztheme 导入在 M4。

**类型一致性：** `Message::text()`、`Session` 字段、`StreamEvent` 标签、`ApiClient` 方法名、路由路径在各任务间保持一致；`ProviderFactory` 为异步 trait，Agent 与 Server 都按 `build().await` 使用。

**审查重点对应：** SSE 分块（Task 2、8）、令牌（Task 5）、持久化幂等（Task 4、5）、上游异常（Task 2、4）、静态/API 优先级（Task 6）均有测试。

**未覆盖：** 工具调用、权限、MCP、插件兼容、Ztheme 导入、打包签名、跨平台构建，均属于后续计划。

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- DeepSeek（或内置 Mock）流式多轮聊天，会话在重启后可恢复（Task 2–5、9）。
- 桌面与浏览器通过配对链接共用同一本地服务（Task 6、10）。
