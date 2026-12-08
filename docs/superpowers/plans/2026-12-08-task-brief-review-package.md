# Task Brief and Review Package Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add model-authored task briefs and app-generated review packages to the SDD ledger, with view/generate affordances in `TaskLedger` and a ledger summary in `SubagentPanel`.

**Architecture:** A new Rust module builds review-package Markdown from git (`log`, `stat`, bounded `diff`) and writes it under `.zoder/sdd/reviews/`. The UI reads a task's optional `brief` path and invokes the new command for `base..head` tasks. A shared `useLedger` hook feeds both panels. Builtin `sdd` / `plan` skills document the conventions.

**Tech Stack:** Tauri 2 commands (Rust), React + TypeScript + Zustand UI, Vitest + Testing Library, goose builtin skill patches.

**Spec:** `docs/superpowers/specs/2026-12-08-task-brief-review-package-design.md`

## Global Constraints

- Windows x64 only; commands registered in `apps/desktop/src-tauri/src/main.rs`.
- `base` / `head` must match `^[0-9a-fA-F]{4,40}$`; pass git arguments without a shell.
- Diff cap: 256 KiB (`256 * 1024` bytes), truncate at a char boundary and append a marker.
- Task ids are sanitized to `[A-Za-z0-9._-]`; everything else becomes `-`; empty becomes `task`.
- All user-visible strings go through `ui/src/i18n.ts` with zh/en pairs.
- Do not rewrite `ledger.json` from the app; the model owns it.

## Review Focus

- A multi-megabyte diff must not balloon memory or the main context: the file is capped and the result reports `truncated`.
- A task id containing `/`, `..`, or spaces must never escape `.zoder/sdd/reviews/`.
- A ref beginning with `-` or containing `..` must be rejected before git runs.
- A missing workspace or non-git directory must return a clear error, not a panic.
- A model-supplied `brief` path outside the workspace must be rejected by the existing `read_workspace_file` validation, and the UI must show the error rather than crash.

---

### Task 1: Rust review-package builder

**Files:**
- Create: `apps/desktop/src-tauri/src/review_package.rs`
- Test: same file (`#[cfg(test)] mod tests`)

**Interfaces:**
- Produces:
  - `pub struct ReviewPackage { pub relative: String, pub content: String, pub truncated: bool }`
  - `pub fn review_package(workspace: &Path, task_id: &str, base: &str, head: &str) -> Result<ReviewPackage, String>`
  - `fn review_package_with_limit(workspace: &Path, task_id: &str, base: &str, head: &str, max_diff_bytes: usize) -> Result<ReviewPackage, String>`
  - `pub const MAX_DIFF_BYTES: usize = 256 * 1024;`

- [ ] **Step 1: Write the failing tests**

Create the module file with tests only. Use a helper that creates a temp repo and commits two files:

```rust
pub const MAX_DIFF_BYTES: usize = 256 * 1024;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_root() -> PathBuf {
        std::env::temp_dir().join(format!(
            "zoder-review-package-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ))
    }

    fn git(root: &Path, args: &[&str]) {
        let status = Command::new("git")
            .arg("-C").arg(root)
            .args(["-c", "user.name=Zoder Test", "-c", "user.email=test@zoder.local"])
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {:?} failed", args);
    }

    fn repo_with_two_commits() -> (PathBuf, String, String) {
        let root = unique_root();
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init"]);
        fs::write(root.join("a.txt"), "one\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-m", "first"]);
        let base = String::from_utf8(
            Command::new("git").arg("-C").arg(&root).args(["rev-parse", "HEAD"]).output().unwrap().stdout,
        ).unwrap().trim().to_string();
        fs::write(root.join("a.txt"), "two\n").unwrap();
        git(&root, &["commit", "-am", "second"]);
        let head = String::from_utf8(
            Command::new("git").arg("-C").arg(&root).args(["rev-parse", "HEAD"]).output().unwrap().stdout,
        ).unwrap().trim().to_string();
        (root, base, head)
    }

    #[test]
    fn builds_log_stat_and_diff() {
        let (root, base, head) = repo_with_two_commits();
        let package = review_package(&root, "task-1", &base, &head).unwrap();

        assert_eq!(package.relative, ".zoder/sdd/reviews/task-1.review.md");
        assert!(package.content.contains("second"));
        assert!(package.content.contains("a.txt"));
        assert!(package.content.contains("-one"));
        assert!(package.content.contains("+two"));
        assert!(!package.truncated);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_non_hex_refs() {
        let (root, _base, head) = repo_with_two_commits();
        assert!(review_package(&root, "t", "-n1", &head).is_err());
        assert!(review_package(&root, "t", "HEAD~1..x", &head).is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_a_non_git_workspace() {
        let root = unique_root();
        fs::create_dir_all(&root).unwrap();
        assert!(review_package(&root, "t", "abcdef", "abcdef").is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn truncates_the_diff_at_the_limit() {
        let (root, base, head) = repo_with_two_commits();
        let package = review_package_with_limit(&root, "t", &base, &head, 20).unwrap();
        assert!(package.truncated);
        assert!(package.content.contains("已截断"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn sanitizes_task_ids() {
        assert_eq!(safe_task_id("a/b c"), "a-b-c");
        assert_eq!(safe_task_id("../x"), "..-x");
        assert_eq!(safe_task_id(""), "task");
    }
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml review_package`
Expected: FAIL/compile error — `review_package`, `review_package_with_limit`, `safe_task_id` not defined.

- [ ] **Step 3: Implement the builder**

Implement in `apps/desktop/src-tauri/src/review_package.rs`:

- `safe_task_id`: map `[A-Za-z0-9._-]` unchanged, others to `-`, trim `-`? (keep `..-x` as tested), empty → `task`.
- `is_hex_ref`: 4–40 ASCII hex chars.
- `run_git(workspace, args) -> Result<Output, String>`: `Command::new("git").arg("-C").arg(workspace).args(["-c","core.quotepath=false","-c","core.autocrlf=false"]).args(args)`, env `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1`; non-zero → stderr as error.
- `review_package_with_limit`: validate refs, ensure workspace is a directory, build:

```
# 审查包：<task_id>

- base: <base>
- head: <head>

## 提交
<git log --format=%h %s base..head>

## 变更统计
<git diff --stat base..head>

## 差异
<git diff --no-color --no-ext-diff base..head>
```

- Truncate only the diff section at `max_diff_bytes` bytes on a char boundary, append `\n\n[已截断：diff 超过 {max_diff_bytes} 字节]\n`, set `truncated`.
- `relative = format!(".zoder/sdd/reviews/{}.review.md", safe_task_id(task_id))`.
- `review_package` calls it with `MAX_DIFF_BYTES`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml review_package`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/review_package.rs
git commit -m "feat: build review packages from git"
```

---

### Task 2: Tauri command and registration

**Files:**
- Modify: `apps/desktop/src-tauri/src/review_package.rs`
- Modify: `apps/desktop/src-tauri/src/main.rs` (module list and `invoke_handler`)

**Interfaces:**
- Produces: `#[tauri::command(async)] pub fn write_review_package(workspace: String, task_id: String, base: String, head: String) -> Result<ReviewPackageResult, String>`
- `#[derive(serde::Serialize)] #[serde(rename_all = "camelCase")] pub struct ReviewPackageResult { pub path: String, pub bytes: usize, pub truncated: bool }`
- Internal `fn write_review_package_at(workspace: &Path, task_id: &str, base: &str, head: &str) -> Result<ReviewPackageResult, String>`

- [ ] **Step 1: Write the failing test**

Add to `mod tests`:

```rust
#[test]
fn writes_the_package_under_the_workspace() {
    let (root, base, head) = repo_with_two_commits();
    let result = write_review_package_at(&root, "task 1", &base, &head).unwrap();

    assert_eq!(result.path, ".zoder/sdd/reviews/task-1.review.md");
    assert!(result.bytes > 0);
    let written = fs::read_to_string(root.join(&result.path)).unwrap();
    assert!(written.contains("## 差异"));
    fs::remove_dir_all(root).ok();
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml review_package::tests::writes_the_package_under_the_workspace`
Expected: FAIL — `write_review_package_at` not defined.

- [ ] **Step 3: Implement and register**

- `write_review_package_at`: call `review_package`, `fs::create_dir_all(workspace.join(".zoder/sdd/reviews"))`, write `workspace.join(&package.relative)`, return `ReviewPackageResult { path: package.relative, bytes: package.content.len(), truncated: package.truncated }`.
- Tauri wrapper delegates to it with `Path::new(&workspace)`.
- In `main.rs`: add `mod review_package;` next to the other modules and `review_package::write_review_package,` to the `invoke_handler` list near `workspace::write_workspace_file`.

- [ ] **Step 4: Run tests and fmt/clippy**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml review_package`
Expected: PASS (6 tests).
Run: `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check`
Run: `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings`
Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/review_package.rs apps/desktop/src-tauri/src/main.rs
git commit -m "feat: add the write_review_package command"
```

---

### Task 3: Ledger `brief` field and brief viewer

**Files:**
- Modify: `ui/src/ledger.ts`
- Modify: `ui/src/components/TaskLedger.tsx`
- Modify: `ui/src/i18n.ts`
- Test: `ui/src/ledger.test.ts`, `ui/src/components/TaskLedger.test.tsx`

**Interfaces:**
- `LedgerTask` gains `brief?: string`.
- `TaskLedger` gains a per-task “查看简报” toggle.

- [ ] **Step 1: Write the failing tests**

In `ui/src/ledger.test.ts`, add a task with `brief: ".zoder/sdd/tasks/1.brief.md"` and assert `parseLedger(...)` keeps it; a ledger without `brief` still parses.

In `ui/src/components/TaskLedger.test.tsx`:

```tsx
it("loads and shows a task brief", async () => {
  invokeMock.mockImplementation((command: string, args: { relative?: string }) => {
    if (command === "read_workspace_file" && args.relative === ".zoder/sdd/ledger.json") {
      return Promise.resolve(JSON.stringify({
        version: 1,
        tasks: [{
          id: "1", title: "Task one", status: "in_progress",
          brief: ".zoder/sdd/tasks/1.brief.md",
        }],
      }));
    }
    if (command === "read_workspace_file") return Promise.resolve("Goal: do the thing");
    return Promise.reject(new Error("unexpected"));
  });

  render(<TaskLedger workspace="G:\\work" revision={1} />);
  fireEvent.click(await screen.findByRole("button", { name: "查看简报" }));
  expect(await screen.findByText("Goal: do the thing")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix ui test -- --run ui/src/ledger.test.ts ui/src/components/TaskLedger.test.tsx`
Expected: FAIL — `brief` dropped; button missing.

- [ ] **Step 3: Implement**

- `ledger.ts`: add `brief?: string` and `brief: readString(task.brief) ?? undefined`.
- `TaskLedger.tsx`: add a small `TaskBrief` component that renders a button `t("查看简报")`, saves the fetched text, toggles to `t("收起简报")`, renders `<pre>` with the text; on failure renders `t("读取简报失败")`. Render it when `task.brief` is set.
- `i18n.ts`: add zh/en pairs for `查看简报`, `收起简报`, `读取简报失败`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix ui test -- --run ui/src/ledger.test.ts ui/src/components/TaskLedger.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/ledger.ts ui/src/ledger.test.ts ui/src/components/TaskLedger.tsx ui/src/components/TaskLedger.test.tsx ui/src/i18n.ts
git commit -m "feat: show task briefs from the ledger"
```

---

### Task 4: Generate review packages from the ledger

**Files:**
- Modify: `ui/src/components/TaskLedger.tsx`
- Modify: `ui/src/i18n.ts`
- Test: `ui/src/components/TaskLedger.test.tsx`

**Interfaces:**
- Consumes: `write_review_package` returning `{ path: string; bytes: number; truncated: boolean }`.
- Adds a per-task “生成审查包” button when `base` and `head` are set.

- [ ] **Step 1: Write the failing test**

```tsx
it("generates a review package for a task with a range", async () => {
  invokeMock.mockImplementation((command: string, args: Record<string, string>) => {
    if (command === "read_workspace_file" && args.relative === ".zoder/sdd/ledger.json") {
      return Promise.resolve(JSON.stringify({
        version: 1,
        tasks: [{ id: "1", title: "Task one", status: "done", base: "abc1234", head: "def5678" }],
      }));
    }
    if (command === "write_review_package") {
      return Promise.resolve({ path: ".zoder/sdd/reviews/1.review.md", bytes: 120, truncated: true });
    }
    return Promise.reject(new Error("unexpected"));
  });

  render(<TaskLedger workspace="G:\\work" revision={1} />);
  fireEvent.click(await screen.findByRole("button", { name: "生成审查包" }));

  expect(await screen.findByText(".zoder/sdd/reviews/1.review.md")).toBeInTheDocument();
  expect(screen.getByText(/已截断/)).toBeInTheDocument();
  expect(invokeMock).toHaveBeenCalledWith("write_review_package", {
    workspace: "G:\\work", taskId: "1", base: "abc1234", head: "def5678",
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix ui test -- --run ui/src/components/TaskLedger.test.tsx`
Expected: FAIL — button missing.

- [ ] **Step 3: Implement**

- Add a `TaskReview` component: button `t("生成审查包")`, invokes the command, stores `{path, truncated}` or an error, renders the path in monospace and `t("审查包已截断（超过 256 KiB）")` when `truncated`, `t("生成审查包失败")` on error.
- Render when `task.base && task.head`.
- `i18n.ts`: add `生成审查包`, `审查包已生成`, `审查包已截断（超过 256 KiB）`, `生成审查包失败`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix ui test -- --run ui/src/components/TaskLedger.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/TaskLedger.tsx ui/src/components/TaskLedger.test.tsx ui/src/i18n.ts
git commit -m "feat: generate review packages from the task ledger"
```

---

### Task 5: Shared ledger hook and SubagentPanel summary

**Files:**
- Create: `ui/src/useLedger.ts`
- Modify: `ui/src/components/TaskLedger.tsx`
- Modify: `ui/src/components/SubagentPanel.tsx`
- Modify: `ui/src/components/ChatPane.tsx`
- Modify: `ui/src/i18n.ts`
- Test: `ui/src/components/SubagentPanel.test.tsx`

**Interfaces:**
- `export function useLedger(workspace: string | null, revision = 0): { ledger: Ledger | null; error: string | null }`
- `SubagentPanelProps` gains `workspace?: string | null` and `revision?: number`.

- [ ] **Step 1: Write the failing test**

```tsx
it("shows ledger tasks beside subagent progress", async () => {
  invokeMock.mockResolvedValue(JSON.stringify({
    version: 1,
    tasks: [{ id: "1", title: "Ledger task", status: "done", review: "clean" }],
  }));

  render(<SubagentPanel items={items} workspace="G:\\work" revision={1} />);
  expect(await screen.findByText("Ledger task")).toBeInTheDocument();
  expect(screen.getByText(/通过/)).toBeInTheDocument();
});
```

Add the `invoke` mock to the test file and clear it between tests.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix ui test -- --run ui/src/components/SubagentPanel.test.tsx`
Expected: FAIL — no ledger section.

- [ ] **Step 3: Implement**

- `useLedger.ts`: move the effect from `TaskLedger` into the hook; translate the parse error inside it with `useT`.
- `TaskLedger.tsx`: replace its effect with `useLedger(workspace, revision)`.
- `SubagentPanel.tsx`: call `useLedger(workspace, revision)`; show the panel when `runs.length > 0 || ledger?.tasks.length`; keep the feature gate. After the subagent list, render a `details` section titled `t("SDD 任务")` with task title, status label, and review label (reuse the same label maps; module-level constants are fine).
- `ChatPane.tsx`: pass `workspace` and `revision={items.length}` to `SubagentPanel`.
- `i18n.ts`: add `SDD 任务`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix ui test -- --run ui/src/components/SubagentPanel.test.tsx ui/src/components/TaskLedger.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/useLedger.ts ui/src/components/TaskLedger.tsx ui/src/components/SubagentPanel.tsx ui/src/components/SubagentPanel.test.tsx ui/src/components/ChatPane.tsx ui/src/i18n.ts
git commit -m "feat: surface ledger tasks in the subagent panel"
```

---

### Task 6: Document the conventions in the builtin skills

**Files:**
- Modify: `patches/goose/0058-sdd-ledger-skill.patch`
- Modify: `patches/goose/0059-plan-sdd-reference.patch`
- Modify: `patches/goose/README.md` (only if the descriptions need a brief note)

**Interfaces:**
- No code interface; the skill text instructs the model to write briefs, record `base`/`head`, and send reviewers to the generated package.

- [ ] **Step 1: Add the brief/review rules to `sdd.md` in patch 0058**

Append to the skill body:

```markdown
## 任务简报

开始一个任务前，把该任务写成 `.zoder/sdd/tasks/<id>.brief.md`：目标、涉及文件、
接口/类型、验收标准、验证命令。派发实现者时只给这个文件路径，不粘贴整份计划；
账本任务加上 `"brief": ".zoder/sdd/tasks/<id>.brief.md"`。

## 审查包

实现完成后，把 `base` / `head` commit 写进账本任务；在 Zoder 的任务账本里点
“生成审查包”，应用会写出 `.zoder/sdd/reviews/<id>.review.md`。审查者只读该文件，
不要把 diff 贴回主上下文。审查结论写入账本 `review` 字段。
```

- [ ] **Step 2: Add one line to `plan.md` in patch 0059**

Add: 每个任务的输出必须包含一份可直接落成 `.zoder/sdd/tasks/<id>.brief.md` 的简报。

- [ ] **Step 3: Rebuild and test**

Run: `powershell -NoProfile -File scripts/build-goose.ps1`
Expected: applies all patches through `0068`, builds, prints `goose fork ready`.
Run: `powershell -NoProfile -File scripts/test-goose-patches.ps1 -Full`
Expected: `goose patch tests passed`.

- [ ] **Step 4: Commit**

```bash
git add patches/goose/0058-sdd-ledger-skill.patch patches/goose/0059-plan-sdd-reference.patch patches/goose/README.md
git commit -m "docs: document task briefs and review packages in the SDD skills"
```

---

### Task 7: Final verification

- [ ] **Step 1: Run the full presubmit**

Run: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`
Expected: `presubmit passed`.

- [ ] **Step 2: Confirm the UI build**

Run: `npm --prefix ui run build`
Expected: build succeeds.

- [ ] **Step 3: Commit any generated docs**

If presubmit rewrote `docs/engine-settings.md`, commit it; otherwise skip.

- [ ] **Step 4: Push**

```bash
git push origin feat/preview-ui
```

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- 在 `TaskLedger` 查看 / 生成模型撰写的任务简报（Task 3）。
- 生成审查包 Markdown（`.zoder/sdd/reviews/`），并在 `SubagentPanel` 显示 ledger 摘要（Task 1–5）。
