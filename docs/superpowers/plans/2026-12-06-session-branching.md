# Session Branching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fork a session at any user or assistant message from the Zoder UI, keeping that message and everything before it, with parent/child branches visible and switchable.

**Architecture:** Upstream ACP already provides `session/fork` (`ForkSessionRequest` with `_meta.conversationBefore`). A small sidecar patch adds a precise `_meta.keepThroughMessageId` (row-id based, keeps the selected message), sets `parent_session_id` on the copy, and exposes `parentSessionId` in session meta. The UI captures ACP chunk message ids, adds a branch action to messages, and a branch chip for switching.

**Tech Stack:** Rust (goose sidecar, sqlx/SQLite, ACP), React/TypeScript, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-06-session-branching-design.md`

## Global Constraints

- Sidecar is pinned to goose `v1.62.0` + patches `0001–0046`; the new change is patch `0047`.
- Rust edition 2021. Do not write goose's SQLite from Tauri; all session changes go through the sidecar.
- Fork keeps the selected message and every message before it; the UI sends the selected message's ACP `messageId`.
- Fork is disabled while the session is streaming or has an active run.
- UI strings are zh/en through `useT()`/`translate()`.
- No new dependencies.

## Review Focus

- Unknown/foreign `keepThroughMessageId`: must return `resource_not_found` and leave no copied session.
- Messages sharing the same second: keep-through must use row `id`, not only `created_timestamp`.
- Sessions without a parent: `parentSessionId` must be absent, and the branch chip must render nothing.
- Streaming/active run: the UI must not call fork.
- Forking a prefix containing tool calls/attachments: copied `content_json`/`metadata_json` unchanged.

---

### Task 1: Sidecar keep-through truncation

**Files:**
- Modify: `crates/goose/src/session/session_manager.rs` (manager near line 628; storage near line 2955; tests module at 3163)
- Test: same file, tests module

**Interfaces:**
- Consumes: `SessionManager::add_message(&self, id: &str, message: &Message) -> Result<()>`
- Produces:
  - `SessionManager::truncate_conversation_after_message(&self, session_id: &str, message_id: &str) -> anyhow::Result<()>`
  - `SessionManager::message_exists(&self, session_id: &str, message_id: &str) -> anyhow::Result<bool>`

- [ ] **Step 1: Write the failing test**

In the tests module, use `SessionManager::new(temp_dir.path().to_path_buf())`, create a session, and add three messages with ids `m1`, `m2`, `m3` and `created` values `100`, `200`, `300`.

```rust
#[tokio::test]
async fn truncate_after_message_keeps_boundary_and_earlier() {
    let temp_dir = TempDir::new().unwrap();
    let manager = SessionManager::new(temp_dir.path().to_path_buf());
    let session = manager
        .create_session(PathBuf::from("/tmp/fork"), "fork".into(), SessionType::User, GooseMode::default())
        .await
        .unwrap();
    for (id, ts) in [("m1", 100), ("m2", 200), ("m3", 300)] {
        let message = Message::new(Role::User, ts, vec![]).with_id(id).with_text(id);
        manager.add_message(&session.id, &message).await.unwrap();
    }
    assert!(manager.message_exists(&session.id, "m2").await.unwrap());
    assert!(!manager.message_exists(&session.id, "missing").await.unwrap());

    manager.truncate_conversation_after_message(&session.id, "m2").await.unwrap();
    let loaded = manager.get_session(&session.id, true).await.unwrap();
    let ids: Vec<_> = loaded.conversation.unwrap().messages().iter().map(|m| m.id.clone()).collect();
    assert_eq!(ids, vec![Some("m1".into()), Some("m2".into())]);
}
```

Also add a same-second case: `m2` and `m3` both at `200`; truncating after `m2` must keep `m2` and drop `m3` (row id ordering).

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test -p goose --lib -- truncate_after_message_keeps_boundary_and_earlier -v`
Expected: FAIL with "no method named `truncate_conversation_after_message`".

- [ ] **Step 3: Implement the manager and storage methods**

Manager methods delegate to storage. Storage:

```rust
async fn message_exists(&self, session_id: &str, message_id: &str) -> Result<bool> {
    let pool = self.pool().await?;
    let row = sqlx::query_scalar::<_, i64>(
        "SELECT 1 FROM messages WHERE session_id = ? AND message_id = ? LIMIT 1",
    )
    .bind(session_id)
    .bind(message_id)
    .fetch_optional(pool)
    .await?;
    Ok(row.is_some())
}

async fn truncate_conversation_after_message(&self, session_id: &str, message_id: &str) -> Result<()> {
    let pool = self.pool().await?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let boundary = sqlx::query_as::<_, (i64, i64)>(
        "SELECT id, created_timestamp FROM messages WHERE session_id = ? AND message_id = ? ORDER BY created_timestamp, id LIMIT 1",
    )
    .bind(session_id)
    .bind(message_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((boundary_id, boundary_timestamp)) = boundary else {
        anyhow::bail!("message {message_id} not found in session {session_id}");
    };
    sqlx::query(
        "DELETE FROM messages WHERE session_id = ? AND (created_timestamp > ? OR (created_timestamp = ? AND id > ?))",
    )
    .bind(session_id)
    .bind(boundary_timestamp)
    .bind(boundary_timestamp)
    .bind(boundary_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p goose --lib -- truncate_after_message_keeps_boundary_and_earlier -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add crates/goose/src/session/session_manager.rs
git commit -m "feat: keep-through truncation for session forks"
```

### Task 2: Sidecar fork handler and parent metadata

**Files:**
- Modify: `crates/goose/src/acp/server/fork_session.rs`
- Modify: `crates/goose/src/acp/response_builder.rs` (`SessionMeta` at line 31)
- Test: both files' tests modules

**Interfaces:**
- Consumes: Task 1 methods; `SessionManager::update(&self, id) -> SessionUpdateBuilder` with `.parent_session_id(Option<String>)`
- Produces:
  - `fn keep_through_message_id_from_meta(meta: Option<&Meta>) -> Result<Option<&str>, agent_client_protocol::Error>`
  - `SessionMeta.parent_session_id: Option<&'a str>` serialized as `parentSessionId`

- [ ] **Step 1: Write failing tests**

In `fork_session.rs` tests, mirror `conversation_before_from_meta_*`:

```rust
#[test]
fn keep_through_message_id_from_meta_reads_string() {
    let mut meta = Meta::new();
    meta.insert("keepThroughMessageId".into(), serde_json::json!("m2"));
    assert_eq!(keep_through_message_id_from_meta(Some(&meta)).unwrap(), Some("m2"));
}

#[test]
fn keep_through_message_id_from_meta_rejects_non_string() {
    let mut meta = Meta::new();
    meta.insert("keepThroughMessageId".into(), serde_json::json!(3));
    assert!(keep_through_message_id_from_meta(Some(&meta)).is_err());
}
```

In `response_builder.rs` tests, assert `session_meta` includes `parentSessionId` only when set.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p goose --lib -- keep_through_message_id_from_meta -v`
Expected: FAIL with "cannot find function".

- [ ] **Step 3: Implement**

In `handle_fork_session`, after reading `conversation_before`:

```rust
let keep_through = keep_through_message_id_from_meta(args.meta.as_ref())?;
if let Some(message_id) = keep_through {
    if !self.services.session_manager.message_exists(source_session_id, message_id).await.internal_err()? {
        return Err(agent_client_protocol::Error::resource_not_found(Some(message_id.to_string()))
            .data(format!("Message not found in source session: {message_id}")));
    }
}
```

After `copy_session`, if `keep_through` is present use `truncate_conversation_after_message` instead of the timestamp truncation; otherwise keep the existing `conversation_before` behavior. After the copy/truncate, set the parent:

```rust
self.services
    .session_manager
    .update(&new_session_id)
    .parent_session_id(Some(source_session_id.to_string()))
    .apply()
    .await
    .internal_err()?;
```

In `SessionMeta`, add the field and the `From` mapping:

```rust
#[serde(skip_serializing_if = "Option::is_none")]
parent_session_id: Option<&'a str>,
// ...
parent_session_id: session.parent_session_id.as_deref(),
```

- [ ] **Step 4: Run tests**

Run: `cargo test -p goose --lib -- keep_through_message_id_from_meta -v`
Run: `cargo test -p goose --lib -- session_meta -v`
Expected: PASS. Also run `cargo check -p goose --lib` to catch handler type errors.

- [ ] **Step 5: Commit**

```bash
git add crates/goose/src/acp/server/fork_session.rs crates/goose/src/acp/response_builder.rs
git commit -m "feat: fork sessions at a message id with parent metadata"
```

### Task 3: Generate and verify patch 0047

**Files:**
- Create: `patches/goose/0047-session-fork-branch.patch`
- Modify: `patches/goose/README.md` (table row after 0046)
- Modify: `scripts/test-goose-patches.ps1` only if the new tests are not covered by `-Full` (they are)

**Interfaces:**
- Consumes: the three edited files from Tasks 1–2
- Produces: a patch that applies on top of `0046`

- [ ] **Step 1: Build a clean 46-patch baseline**

Run: `powershell -File scripts/check-patch-compat.ps1 -Pinned -RepoUrl G:/Zoder/.build/goose -WorkDir G:/Zoder/.build/patch-compat-0047 -Keep`
Expected: `ok=46 failed=0`, clone kept at `.build/patch-compat-0047/source-v1.62.0`.

- [ ] **Step 2: Generate the patch**

Diff the baseline's three files against `.build/goose`'s edited files (use the same `difflib` approach as patches 0043–0046), write CRLF to `patches/goose/0047-session-fork-branch.patch`, and add the README row:

`| 0047 | ACP session/fork：按 keepThroughMessageId 精确分支并写 parent_session_id |`

- [ ] **Step 3: Verify application and tests**

Run: `powershell -File scripts/check-patch-compat.ps1 -Pinned`
Expected: `ok=47 failed=0`.

Run: `powershell -File scripts/test-goose-patches.ps1 -Full`
Expected: `goose patch tests passed`; the full suite is 2208+ tests.

- [ ] **Step 4: Commit**

```bash
git add patches/goose/0047-session-fork-branch.patch patches/goose/README.md
git commit -m "feat: add the session fork patch"
```

### Task 4: UI transcript captures message ids

**Files:**
- Modify: `ui/src/acp/transcript.ts`
- Test: `ui/src/acp/transcript.test.ts`

**Interfaces:**
- Produces: `TranscriptItem` user/assistant/thought items gain `messageId?: string` and `created?: number`
- Produces: `function gooseMessageMeta(update: { _meta?: { [key: string]: unknown } | null }): { messageId?: string; created?: number }`

- [ ] **Step 1: Write failing test**

```ts
it("captures goose message ids from chunks", () => {
  const items = applyUpdate([], {
    sessionId: "s1",
    update: {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "hi" },
      _meta: { goose: { messageId: "m1", created: 123 } },
    },
  } as never);
  expect(items[0]).toMatchObject({ kind: "assistant", text: "hi", messageId: "m1", created: 123 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix ui test -- --run -t "captures goose message ids"`
Expected: FAIL (property undefined).

- [ ] **Step 3: Implement**

Add the helper reading `_meta.goose.messageId`/`created`; set the fields when creating user/assistant/thought items, and preserve them in the tool-update path where an existing item is replaced.

- [ ] **Step 4: Run tests**

Run: `npm --prefix ui test -- --run transcript`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/acp/transcript.ts ui/src/acp/transcript.test.ts
git commit -m "feat: capture ACP message ids in the transcript"
```

### Task 5: UI connection forkSession

**Files:**
- Modify: `ui/src/acp/connection.ts`
- Test: `ui/src/acp/connection.test.ts`

**Interfaces:**
- Produces: `AcpConnection.forkSession?: (sessionId: string, cwd: string, keepThroughMessageId?: string) => Promise<ForkSessionResponse>`
- Wrapper calls `conn.unstable_forkSession({ sessionId, cwd, ...(keepThroughMessageId ? { _meta: { keepThroughMessageId } } : {}) })`

- [ ] **Step 1: Write failing test**

Assert the outgoing frame has method `session/fork`, `params.sessionId`, `params.cwd`, and `params._meta.keepThroughMessageId`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix ui test -- --run connection -t "fork"`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add the interface method and the wrapper in `createAcpConnection`; import `ForkSessionResponse` from the SDK if needed.

- [ ] **Step 4: Run test**

Run: `npm --prefix ui test -- --run connection -t "fork"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/acp/connection.ts ui/src/acp/connection.test.ts
git commit -m "feat: expose ACP session fork in the connection"
```

### Task 6: UI store fork action and branch helpers

**Files:**
- Modify: `ui/src/state/store.ts`
- Test: `ui/src/state/store.test.ts` (or a new `ui/src/state/branch.test.ts`)

**Interfaces:**
- Produces:
  - `forkFromMessage(itemId: string): Promise<void>`
  - `branchParentId(session: SessionInfo): string | undefined`
  - `branchSiblings(sessionId: string): SessionInfo[]`
- Consumes: Task 4's `messageId`, Task 5's `conn.forkSession`, `cwdForSession`, `loadSessions`, `openSession`, `conn.renameSession`

- [ ] **Step 1: Write failing tests**

Use the existing store test harness/fake connection. Cover:
- fork calls `forkSession(currentId, cwd, item.messageId)`, then opens the returned session, and renames it to `<source> · 分支 1`;
- a streaming/active-run session does not call fork;
- `branchParentId` reads `_meta.parentSessionId`; `branchSiblings` returns sessions with the same parent.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix ui test -- --run branch`
Expected: FAIL.

- [ ] **Step 3: Implement**

`forkFromMessage`:
```ts
const item = get().items.find((i) => i.id === itemId);
if (!item || (item.kind !== "user" && item.kind !== "assistant") || !item.messageId) return;
const currentId = get().currentId;
if (!currentId || get().status === "streaming" || activeRunBySession.has(currentId)) return;
const conn = await ensureConnection();
if (!conn.forkSession) return;
const cwd = cwdForSession(currentId);
const forked = await conn.forkSession(currentId, cwd, item.messageId);
await loadSessions(conn);
const source = get().sessions.find((s) => s.sessionId === currentId);
const branchCount = get().sessions.filter((s) => branchParentId(s) === currentId).length;
const name = `${source?.title ?? t("会话")} · ${t("分支")} ${branchCount + 1}`;
if (conn.renameSession) await conn.renameSession(forked.sessionId, name);
await loadSessions(conn);
await get().openSession(forked.sessionId);
set({ notice: t("已创建分支") });
```

- [ ] **Step 4: Run tests**

Run: `npm --prefix ui test -- --run branch`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/state/store.ts ui/src/state/store.test.ts
git commit -m "feat: fork sessions from a message in the store"
```

### Task 7: Message branch action

**Files:**
- Modify: `ui/src/components/MessageBubble.tsx`, `ui/src/components/ChatPane.tsx`
- Test: `ui/src/components/MessageBubble.test.tsx`, `ChatPane.test.tsx`

**Interfaces:**
- `MessageBubble` prop: `onBranch?: () => void`
- `ChatPane` prop: `onBranch?: (itemId: string) => void`

- [ ] **Step 1: Write failing tests**

- user and assistant bubbles render a button named `分支`; clicking calls `onBranch`;
- thought/error items render no branch button;
- ChatPane passes `onBranch` only for user/assistant items with a `messageId`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix ui test -- --run MessageBubble` and `npm --prefix ui test -- --run ChatPane`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add a `GitBranch` lucide button beside copy/quote in the user and assistant layouts, gated by `onBranch`; in ChatPane, pass `onBranch ? () => onBranch(item.id) : undefined` for user/assistant items with `messageId`.

- [ ] **Step 4: Run tests**

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/MessageBubble.tsx ui/src/components/MessageBubble.test.tsx ui/src/components/ChatPane.tsx ui/src/components/ChatPane.test.tsx
git commit -m "feat: add a branch action to messages"
```

### Task 8: Branch chip and App wiring

**Files:**
- Create: `ui/src/components/SessionBranchChip.tsx`
- Test: `ui/src/components/SessionBranchChip.test.tsx`
- Modify: `ui/src/App.tsx`, `ui/src/i18n.ts`

**Interfaces:**
- `SessionBranchChip({ session, sessions, onOpen }: { session: SessionInfo; sessions: SessionInfo[]; onOpen: (id: string) => void })`
- Renders `分支自 {parentName}` with a dropdown of `branchSiblings(session.sessionId)` plus the current session; clicking a sibling calls `onOpen`.

- [ ] **Step 1: Write failing tests**

- parent present → renders the parent name and siblings; clicking a sibling calls `onOpen`;
- no parent → renders nothing.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix ui test -- --run SessionBranchChip`
Expected: FAIL.

- [ ] **Step 3: Implement**

Use the store's `branchParentId`/`branchSiblings` helpers (or compute in the component from `_meta.parentSessionId`). In App, render it in the header when the current session has a parent; pass `onOpen={openSession}` and `onBranch={forkFromMessage}` to ChatPane, disabling branch while streaming.

- [ ] **Step 4: Run tests + typecheck**

Run: `npm --prefix ui test -- --run SessionBranchChip`, `npm --prefix ui run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/SessionBranchChip.tsx ui/src/components/SessionBranchChip.test.tsx ui/src/App.tsx ui/src/i18n.ts
git commit -m "feat: switch between session branches"
```

### Task 9: Fake agent and e2e

**Files:**
- Modify: `ui/e2e/fake-agent.mjs`
- Create: `ui/e2e/branch.spec.ts`

**Interfaces:**
- Fake agent handles `session/fork` and returns `{ sessionId: "fork-1", ... }`; `session/load` for `fork-1` replays the prefix; `session/list` returns the fork with `_meta.parentSessionId`.
- Fake agent adds `_meta.goose = { messageId, created }` to user/assistant chunks.

- [ ] **Step 1: Write the failing e2e**

```ts
test("forks a chat from a user message and switches back", async ({ page }) => {
  // start a chat, send "hello"
  // click the branch action on the user message
  // expect a new session and the prefix message
  // click the branch chip and switch back to the source
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm --prefix ui run test:e2e -- branch.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the fake-agent support and e2e**

- [ ] **Step 4: Run it**

Run: `npm --prefix ui run test:e2e`
Expected: all specs pass.

- [ ] **Step 5: Commit**

```bash
git add ui/e2e/fake-agent.mjs ui/e2e/branch.spec.ts
git commit -m "test: cover session branching end to end"
```

### Task 10: Build and verify

**Files:** none (verification)

- [ ] **Step 1: Run all tests**

Run: `npm --prefix ui test -- --run`
Run: `npm --prefix ui run test:e2e`
Run: `powershell -File scripts/test-goose-patches.ps1 -Full`
Expected: all pass.

- [ ] **Step 2: Rebuild the sidecar with 47 patches**

Run: `powershell -File scripts/build-goose.ps1`
Expected: `goose fork ready`, `--version` 1.62.0.

- [ ] **Step 3: Rebuild the app and verify manually**

Run: `npm --prefix ui run build`
Run: `cargo build --release --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml`
Stop the old app, copy the sidecar to `target/release/zoder-engine.exe`, start the app.
Manual check: open a session, click 分支 on a message, verify the new session contains the prefix, the header shows 分支自, and the chip switches back.

- [ ] **Step 4: Commit any remaining changes**

```bash
git status --short
git add <only the files this feature touched>
git commit -m "feat: session branching"
```

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- 在任意用户/助手消息处分叉会话，保留该消息及其之前的历史（Task 1–3）。
- 展示并可切换父/子分支（Task 4–8）。
