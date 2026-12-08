# Attention Queue Implementation Plan

- Spec: `docs/warp-borrowing-report.md` §P0-1
- Branch: `feat/attention-queue`
- Goal: background sessions keep their approval requests, and the UI exposes a cross-session attention inbox.

## Context

Two verified defects block the feature:

1. `onPermissionRequest` cancels any request whose `sessionId` is not current (`ui/src/state/store.ts:674-694`).
2. `openSession` calls `resolveAllPermissions` when switching (`ui/src/state/store.ts:1447`), so even a queued request would be cancelled on navigation.

The fix makes permission resolution session-scoped and adds an attention list for `permission / done / error` items.

## Global Constraints

- Do not copy Warp code; Zoder is MIT and Warp is AGPL.
- Keep existing current-session permission dialog behavior.
- Keep `setWorkspace` and connection-close cancellation global; only session switching and `cancel()` become session-scoped.
- The working tree already contains unrelated in-progress ticket-auth changes in `ui/src/acp/connection.ts` and `ui/src/state/store.ts`. Do not revert or commit them. Ruling: no commits for this plan; leave the working tree for the user to review.
- UI strings use the existing `t("中文")` + `EN` map pattern.

## Task 1: Pure attention model

**Files**

- `ui/src/state/attention.ts` (new)
- `ui/src/state/attention.test.ts` (new)

**API**

```ts
export type AttentionKind = "permission" | "done" | "error";

export interface AttentionItem {
  id: string;
  sessionId: string;
  kind: AttentionKind;
  title: string;
  summary: string;
  createdAt: number;
  read: boolean;
}

export function addAttentionItem(items: AttentionItem[], item: AttentionItem): AttentionItem[];
export function markAttentionRead(items: AttentionItem[], id: string): AttentionItem[];
export function markAllAttentionRead(items: AttentionItem[]): AttentionItem[];
export function removeAttentionItem(items: AttentionItem[], id: string): AttentionItem[];
export function removeAttentionForSession(
  items: AttentionItem[],
  sessionId: string,
  kind?: AttentionKind,
): AttentionItem[];
export function permissionAttentionForSession(
  items: AttentionItem[],
  sessionId: string,
): AttentionItem | undefined;
export function unreadAttentionCount(items: AttentionItem[]): number;
export function attentionKindsBySession(items: AttentionItem[]): Record<string, AttentionKind[]>;
export function loadAttentionItems(storage?: Pick<Storage, "getItem">): AttentionItem[];
export function saveAttentionItems(
  items: AttentionItem[],
  storage?: Pick<Storage, "setItem">,
): void;
```

**Behavior**

- New items go to the front.
- A new `done`/`error` item replaces an existing **unread** item of the same kind for the same session.
- `permission` items are never deduplicated against each other; each request is distinct.
- Persistence drops `permission` items (their Promise cannot survive a reload) and invalid entries.
- `attentionKindsBySession` only includes unread items and returns each kind once per session.

**Steps**

1. Write `attention.test.ts` covering:
   - add at front; replace stale completion; keep distinct permissions
   - mark one/all read; remove by id; remove by session + kind
   - find pending permission; count unread; group unread kinds
   - load drops permission and malformed entries; save omits permission
2. Run `npm --prefix ui test -- --run src/state/attention.test.ts`.
   Expected: fails because `./attention` does not exist.
3. Implement `attention.ts` minimally.
4. Run the same command.
   Expected: all tests pass.

## Task 2: Session-scoped permission queue

**Files**

- `ui/src/state/store.ts`
- `ui/src/state/permission.test.ts`

**Changes**

- `pendingPermissions` entries gain `attentionId` and `sessionId`.
- `syncPermissionState()` projects the first pending permission whose `sessionId === currentId`.
- `onPermissionRequest` validates and enqueues for any session; it no longer cancels non-current sessions.
- Add `resolvePermissionsForSession(sessionId, response)`.
- `answerPermission` / `rejectPermission` resolve the current session's first pending request and remove its attention item.
- `openSession` (both paths) stops calling global cancel; it calls `syncPermissionState()` after switching.
- `cancel()` and `regenerate()` cancel only the current session's pending permissions.
- `deleteSession` cancels that session's permissions and removes its attention items.
- `setWorkspace` and connection close still cancel globally and clear permission attention items.

**Steps**

1. Extend `permission.test.ts` with a fake connection that can emit permission requests for an arbitrary session:
   - non-current request is not cancelled and appears in `attention`
   - switching to that session surfaces it in `permission`
   - answering resolves the right Promise and removes the attention item
   - switching away does not cancel it
2. Run `npm --prefix ui test -- --run src/state/permission.test.ts`.
   Expected: the new tests fail (current code cancels).
3. Implement the store changes.
4. Run the same command.
   Expected: all permission tests pass.

## Task 3: Background completion attention

**Files**

- `ui/src/state/store.ts`
- `ui/src/state/store.test.ts`

**Changes**

- In the `session_info_update` handler, when `activeRunId` transitions from a value to empty:
  - cancel that session's pending permissions
  - if the session is not current, add a `done` attention item with the session title
- Add `attention` to `AppState` and expose:
  - `markAttentionRead(id)`
  - `markAllAttentionRead()`
  - `dismissAttention(id)`
  - `activateAttention(id)` (open the session and mark read)
- Load persisted non-permission items at store creation and persist on mutation.
- `setWorkspace` clears attention.

**Steps**

1. Add a store test: start a background run, emit `activeRunId`, then clear it; expect one unread `done` item for that session.
2. Run `npm --prefix ui test -- --run src/state/store.test.ts`.
   Expected: fails because no attention state exists.
3. Implement the state, persistence and transitions.
4. Run the same command.
   Expected: all store tests pass.

## Task 4: Attention center UI and session status

**Files**

- `ui/src/components/AttentionCenter.tsx` (new)
- `ui/src/components/AttentionCenter.test.tsx` (new)
- `ui/src/components/SessionList.tsx`
- `ui/src/App.tsx`
- `ui/src/i18n.ts`

**Changes**

- Bell button with unread badge in the chat header.
- Dropdown lists items newest first, grouped by session; each row shows kind, title, session, time, unread dot, dismiss.
- Clicking a row opens the session; "全部已读" marks all.
- Empty state and Escape/outside-click close.
- `SessionList` gets `attentionBySession` and shows:
  - running spinner (existing)
  - amber dot for pending permission
  - green dot for unread done
  - red dot for error
- Add i18n keys for the new strings.

**Steps**

1. Write `AttentionCenter.test.tsx`: renders badge and items, click calls `onActivate`, mark-all calls handler, dismiss calls handler.
2. Run `npm --prefix ui test -- --run src/components/AttentionCenter.test.tsx`.
   Expected: fails because the component does not exist.
3. Implement the component and wire it into `App.tsx` and `SessionList.tsx`.
4. Run the same command.
   Expected: all tests pass.

## Task 5: Background OS notification

**Files**

- `ui/src/App.tsx`

**Changes**

- Watch `attention`; for new unread `permission` / `done` / `error` items from a non-current session, when the window is unfocused, call `notify_turn_done` once per item.
- Keep the existing current-session completion notification.
- Deduplicate with a ref keyed by attention id.

**Steps**

1. No new unit test is practical for the Tauri invoke; verify by typecheck/build and manual reasoning. Record the limitation in the ledger.
2. Implement the effect.
3. Run `npm --prefix ui run build`.
   Expected: typecheck and build pass.

## Task 6: Full verification

**Commands**

- `npm --prefix ui test -- --run`
- `npm --prefix ui run build`
- `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` (unchanged Rust, but confirm)

**Expected**

- All frontend tests pass.
- TypeScript build passes.
- No new Rust failures.

## 需求追溯

| 规格 | 需求 | 说明 |
| --- | --- | --- |
| `docs/specs/attention-queue/PRODUCT.md` | FR-001, FR-002 | 会话级权限队列：后台审批不因切换会话取消，注意力条目可跳转并完成审批（Task 1–2）。 |
| 同上 | FR-003 | 后台完成/失败生成完成/错误条目（Task 3），窗口失焦时通知（Task 5）。 |
| 同上 | FR-004 | 会话列表未读标记与数量，注意力中心支持标记已读/全部已读/清理已读（Task 4）。 |
| 同上 | FR-005 | 注意力历史持久化，重载后保留且不为历史补发通知（Task 1、3）。 |
| 同上 | NFR-001 | 待审批条目不计入 100 条历史上限、不被历史裁剪（Task 1、4）。 |
| 同上 | NFR-002 | 每个条目最多通知一次（Task 5 按 attention id 去重）。 |
