# 工作区信任门 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a per-workspace trust gate so only trusted workspaces load project-controlled instructions, skills, hooks, plugins, MCP servers, agents, recipes and checks; trust is snapshotted when a session is created.

**Architecture:** Zoder writes a `workspace-trust.json` registry under its data directory and passes its path to the goose sidecar through `ZODER_WORKSPACE_TRUST_FILE`. A new goose module reads the registry at session creation and stores the result on the session (`workspace_trusted` + `workspace_trust_root`). Every loader that reads project content consults that session snapshot, not the live registry. The React UI prompts on first open, shows a banner for untrusted workspaces, and lists/edits trust in Settings.

**Tech Stack:** Rust (Tauri 2), TypeScript/React 19, Vitest, goose (vendored under `.build/goose`, patched through `patches/goose/*.patch`).

**Spec:** `docs/superpowers/specs/2026-12-07-workspace-trust-design.md`

## Execution note (2026-12-08)

The shared `.build/goose` scratch checkout was reset by another session mid-run. Tasks 7–9 run in an isolated goose worktree at `G:\Zoder\.worktrees\workspace-trust\.worktrees\goose-trust`, based on our feature tip `ad49f7d` (baseline `34b40a1`). Where this plan says `.build/goose`, use that worktree. Do not run `scripts/build-goose.ps1` against the shared `.build/goose` until the other session's work is reconciled.

## Global Constraints

- Windows only. Paths may be drive-letter, UNC, `\\?\`-prefixed, mixed-case, or have trailing separators.
- Unset trust = untrusted; legacy sessions created before this patch default to trusted so their behavior does not change.
- Trust is snapshotted at session creation. `session/load` uses the stored snapshot; `session/new`, fork, scheduler and CLI read the current registry.
- No file inside a workspace may change trust. The registry lives outside the workspace.
- User-level content (`~/.agents`, `~/.claude/settings.json`, user plugins/MCP) is never gated.
- A trusted root covers itself and its descendants, never its ancestors.
- Keep upstream goose behavior when `ZODER_WORKSPACE_TRUST_FILE` is unset: everything trusted.
- New goose changes go into `.build/goose`, then become `patches/goose/0052-workspace-trust.patch`.
- Before goose work, apply the existing patches with `powershell -File scripts/build-goose.ps1 -SkipBuild -SkipCopy`, then create a temporary baseline commit in `.build/goose` (`git add -A && git commit -m "zoder patches baseline"`). `0052` is the diff against that baseline, not against the clean tag. Record the baseline SHA in the ledger; use it explicitly, not `HEAD`, because later feature commits may sit on top.
- Commit steps below are for when the user has approved committing; otherwise stop after the verification step.
- Comments say why, not what. No new dependencies unless the plan names them.

## Review Focus

These are the failure modes most likely to bite a user; each gets a test in its owning task.

1. **Corrupt/missing registry:** opening a workspace must not crash, must show untrusted, and the “trust” button must still work by backing up and rewriting the registry.
2. **Path aliases:** `C:\Repo`, `c:\repo\`, `\\?\C:\Repo`, a junction, or a mapped drive must resolve to the same trust decision; a trusted `C:\repo2` must not cover `C:\repo`.
3. **Mid-session trust change:** an already-created session keeps its snapshot after the registry changes; a new session reflects the new value; `session/load` uses the stored snapshot.
4. **Global content survives:** an untrusted workspace still loads `~/.agents/AGENTS.md`, global skills, user hooks, user plugins and user MCP servers.
5. **No partial project load:** untrusted must exclude project hints, skills, hooks, plugin MCP, agents, recipes and checks together; project files must not be able to opt back in.

---

## Task 1: Zoder trust registry and Tauri commands

**Files:**
- Create: `apps/desktop/src-tauri/src/workspace_trust.rs`
- Modify: `apps/desktop/src-tauri/src/main.rs` (add `mod workspace_trust;` and register commands)
- Modify: `apps/desktop/src-tauri/src/goose.rs` (set `ZODER_WORKSPACE_TRUST_FILE` in `spawn_goose`)
- Test: inline `#[cfg(test)]` module in `workspace_trust.rs`

**Interfaces:**
- Produces:
  - `pub enum TrustValue { Trusted, Untrusted }` with `serde(rename_all = "lowercase")`
  - `pub struct TrustEntry { pub path: String, pub trust: TrustValue }`
  - `pub fn trust_path(goose_home: &Path) -> PathBuf`
  - `pub fn normalize_key(path: &Path) -> String`
  - `pub fn status(goose_home: &Path, workspace: &str) -> Result<Option<TrustValue>, String>`
  - `status` returns the effective trust for the workspace: an exact entry, else the longest matching parent entry (trusted or untrusted); `None` only when no entry covers it.`
  - `pub fn set(goose_home: &Path, workspace: &str, trusted: bool) -> Result<(), String>`
  - `pub fn list(goose_home: &Path) -> Result<Vec<TrustEntry>, String>`
  - `pub fn matching_root(goose_home: &Path, workspace: &str) -> Option<PathBuf>`
  - Tauri commands `workspace_trust_status`, `set_workspace_trust`, `list_workspace_trust`
- Consumed by: Tasks 10–12 (UI commands), Task 2 (goose reads the file).

- [ ] **Step 1: Write failing tests**

```rust
#[test]
fn missing_registry_is_unset() {
    let dir = tempdir();
    assert_eq!(status(&dir, r"C:\work\demo").unwrap(), None);
}

#[test]
fn set_and_read_trusted_and_untrusted() {
    let dir = tempdir();
    set(&dir, r"C:\work\demo", true).unwrap();
    assert_eq!(status(&dir, r"c:\WORK\demo\").unwrap(), Some(TrustValue::Trusted));
    set(&dir, r"C:\work\demo", false).unwrap();
    assert_eq!(status(&dir, r"C:\work\demo").unwrap(), Some(TrustValue::Untrusted));
}

#[test]
fn corrupt_registry_reads_untrusted_and_set_rewrites() {
    let dir = tempdir();
    fs::write(trust_path(&dir), b"{not json").unwrap();
    assert_eq!(status(&dir, r"C:\work\demo").unwrap(), None);
    set(&dir, r"C:\work\demo", true).unwrap();
    assert_eq!(status(&dir, r"C:\work\demo").unwrap(), Some(TrustValue::Trusted));
    assert!(fs::read_dir(&dir).unwrap().flatten().any(|e| {
        e.file_name().to_string_lossy().starts_with("workspace-trust.json.corrupt-")
    }));
}

#[test]
fn matching_root_prefers_longest_trusted_prefix() {
    let dir = tempdir();
    set(&dir, r"C:\repo", true).unwrap();
    set(&dir, r"C:\repo\sub", true).unwrap();
    assert_eq!(matching_root(&dir, r"C:\repo\sub\src"), Some(PathBuf::from(r"C:\repo\sub")));
    assert_eq!(matching_root(&dir, r"C:\repo2"), None);
}

#[test]
fn status_inherits_from_parent_entry() {
    let dir = tempdir();
    set(&dir, r"C:\repo", true).unwrap();
    assert_eq!(status(&dir, r"C:\repo\sub").unwrap(), Some(TrustValue::Trusted));
    set(&dir, r"C:\repo", false).unwrap();
    assert_eq!(status(&dir, r"C:\repo\sub").unwrap(), Some(TrustValue::Untrusted));
    assert_eq!(status(&dir, r"C:\repo2").unwrap(), None);
}

#[test]
fn normalizes_verbatim_and_trailing_separators() {
    assert_eq!(normalize_key(Path::new(r"\\?\C:\Repo\")), normalize_key(Path::new(r"C:\repo")));
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml workspace_trust`
Expected: FAIL with “cannot find function `status`”.

- [ ] **Step 3: Implement the registry**

Use `serde_json` with `{ "version": 1, "workspaces": { "<normalized path>": "trusted" | "untrusted" } }`. Read/write through `crate::fsutil::atomic_write`. Serialize mutations with a module-level `static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());`.

`normalize_key` rules: `canonicalize` when possible; otherwise absolute path; strip `\\?\` / `\\?\UNC\`; strip trailing separators (except drive root); lowercase on Windows. Compare with component-aware prefix (`Path::starts_with`).

`status`: missing file → `Ok(None)`; corrupt file → log `crate::log_warn!` and `Ok(None)`; otherwise exact normalized match.
`set`: lock; read existing entries (corrupt → back up to `workspace-trust.json.corrupt-<unix_ms>` and start empty); write entry; atomic write.
`list`: sorted by path.
`matching_root`: return the longest covering entry only when that entry is `trusted`; if the longest covering entry is `untrusted`, return `None`. This keeps the child-override rule consistent with `status`.

Tauri commands take `State<'_, GooseState>` and use `state.home`:

```rust
#[tauri::command]
pub fn workspace_trust_status(
    state: tauri::State<'_, GooseState>,
    workspace: String,
) -> Result<Option<String>, String> {
    status(&state.home, &workspace).map(|value| value.map(|v| match v {
        TrustValue::Trusted => "trusted".into(), TrustValue::Untrusted => "untrusted".into()
    }))
}

#[tauri::command]
pub fn set_workspace_trust(
    state: tauri::State<'_, GooseState>, workspace: String, trusted: bool,
) -> Result<(), String> { set(&state.home, &workspace, trusted) }

#[tauri::command]
pub fn list_workspace_trust(
    state: tauri::State<'_, GooseState>,
) -> Result<Vec<TrustEntry>, String> { list(&state.home) }
```

Register the three commands in `main.rs` `generate_handler!`. In `goose::spawn_goose`, add:

```rust
command.env("ZODER_WORKSPACE_TRUST_FILE",
    crate::workspace_trust::trust_path(home));
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml workspace_trust`
Expected: PASS.

- [ ] **Step 5: Build the desktop crate**

Run: `cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml`
Expected: success.

- [ ] **Step 6: Commit (if approved)**

```bash
git add apps/desktop/src-tauri/src/workspace_trust.rs apps/desktop/src-tauri/src/main.rs apps/desktop/src-tauri/src/goose.rs
git commit -m "feat: add workspace trust registry and commands"
```

---

## Task 2: Goose trust module and snapshot type

**Files:**
- Create: `.build/goose/crates/goose/src/workspace_trust.rs`
- Modify: `.build/goose/crates/goose/src/lib.rs` (declare `pub mod workspace_trust;`)
- Test: inline `#[cfg(test)]` module

**Interfaces:**
- Produces:
  - `pub struct TrustSnapshot { pub trusted: bool, pub root: Option<PathBuf> }` (`None` = unrestricted)
  - `impl TrustSnapshot { pub fn trusted_at(root: &Path) -> Self; pub fn for_dir(working_dir: &Path) -> Self; pub fn allows(&self, dir: &Path) -> bool; }`
  - `pub fn is_trusted(working_dir: &Path) -> bool`
  - `pub fn matching_root(working_dir: &Path) -> Option<PathBuf>`
- Consumed by: Tasks 3–8.

- [ ] **Step 0: Establish the patched baseline**

Run `powershell -File scripts/build-goose.ps1 -SkipBuild -SkipCopy` from the worktree root, then in `.build/goose` run `git add -A && git commit -m "zoder patches baseline"`. Record the commit: `git -C .build/goose rev-parse HEAD`.

- [ ] **Step 1: Write failing tests**

```rust
#[test]
fn unset_env_is_trusted_at_working_dir() {
    with_env(None, || {
        let snap = TrustSnapshot::for_dir(Path::new(r"C:\repo"));
        assert!(snap.trusted);
        assert!(snap.allows(Path::new(r"C:\repo\sub")));
    });
}

#[test]
fn missing_or_unlisted_is_untrusted() {
    with_env(Some(r"C:\tmp\trust.json"), || {
        let snap = TrustSnapshot::for_dir(Path::new(r"C:\repo"));
        assert!(!snap.trusted);
    });
}

#[test]
fn trusted_root_covers_descendants_not_ancestors() {
    write_registry(r#"{"version":1,"workspaces":{"C:\\repo":"trusted"}}"#);
    let snap = TrustSnapshot::for_dir(Path::new(r"C:\repo\sub"));
    assert!(snap.trusted);
    assert!(snap.allows(Path::new(r"C:\repo\AGENTS.md")));
    assert!(!TrustSnapshot::for_dir(Path::new(r"C:\other")).allows(Path::new(r"C:\repo")));
}
```

Use the existing `env_lock` pattern from the Zoder patch tests so env mutations do not race.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p goose workspace_trust`
Expected: FAIL with “cannot find module”.

- [ ] **Step 3: Implement the module**

Read `ZODER_WORKSPACE_TRUST_FILE`. Unset/empty → `TrustSnapshot::trusted_at(working_dir)`.
Missing/corrupt/unknown version/unlisted → `TrustSnapshot { trusted: false, root: None }`.
Trusted entries: choose the longest normalized key that is a component prefix of the working dir; `root` is that key.
Cache parsed registry by `(mtime, len)` in a `OnceLock<Mutex<...>>`; do not cache trust decisions, only the parsed map.
`allows(dir)` = `trusted && normalized(dir).starts_with(normalized(root))` with component-aware comparison.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p goose workspace_trust`
Expected: PASS.

---

## Task 3: Persist trust snapshot on sessions

**Files:**
- Modify: `.build/goose/crates/goose/src/session/session_manager.rs`
- Modify: `.build/goose/crates/goose/src/session/legacy.rs` if struct literals require it
- Test: inline tests in `session_manager.rs` and `tests/acp_fork_session_test.rs`

**Interfaces:**
- Produces:
  - `Session { pub workspace_trusted: bool, pub workspace_trust_root: Option<PathBuf>, ... }`
  - `impl Session { pub fn trust_snapshot(&self) -> crate::workspace_trust::TrustSnapshot; }` — reconstructs `TrustSnapshot { trusted, root: workspace_trust_root.clone() }`; a trusted session with a NULL root is unrestricted (legacy/env-unset behavior).
  - schema v19 with columns `workspace_trusted BOOLEAN NOT NULL DEFAULT 1` and `workspace_trust_root TEXT`
- Consumed by: Tasks 4–8.

- [ ] **Step 1: Write failing tests**

```rust
#[tokio::test]
async fn new_session_snapshots_current_registry() {
    // registry: workspace untrusted
    let session = manager.create_session(dir.clone(), "s".into(), SessionType::User, GooseMode::Auto).await.unwrap();
    assert!(!session.workspace_trusted);
    assert!(session.workspace_trust_root.is_none());
}

#[tokio::test]
async fn load_uses_stored_snapshot_not_live_registry() {
    // create trusted, then flip registry to untrusted, then get_session
    let loaded = manager.get_session(&session.id, false).await.unwrap();
    assert!(loaded.workspace_trusted);
}

#[tokio::test]
async fn legacy_rows_default_to_trusted() {
    // insert a row with no workspace_trusted column value (default 1)
    let loaded = manager.get_session("legacy", false).await.unwrap();
    assert!(loaded.workspace_trusted);
    assert_eq!(loaded.trust_snapshot().root, None);
    assert!(loaded.trust_snapshot().allows(Path::new(r"C:\anything")));
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p goose session_manager::tests::new_session_snapshots_current_registry`
Expected: FAIL (unknown field).

- [ ] **Step 3: Implement schema and snapshot**

1. Bump `CURRENT_SCHEMA_VERSION` from `18` to `19`.
2. Add `ALTER TABLE sessions ADD COLUMN workspace_trusted BOOLEAN NOT NULL DEFAULT 1;` and `ALTER TABLE sessions ADD COLUMN workspace_trust_root TEXT;` under `19 =>`.
3. Add both columns to the base `CREATE TABLE sessions` for fresh DBs.
4. Add the fields to `Session`; `workspace_trusted` defaults `true`, `workspace_trust_root` defaults `None`.
5. Update every `SELECT ... FROM sessions` list (`get_session`, `insert_session` readback, `list_sessions`) and every `INSERT INTO sessions`/`RETURNING` list to include them.
6. Update `impl sqlx::FromRow for Session` to read `workspace_trusted` with `unwrap_or(true)` and `workspace_trust_root` with `.ok().flatten()`.
7. In `SessionStorage::create_session`, compute `let snapshot = crate::workspace_trust::TrustSnapshot::for_dir(&working_dir);` and bind `snapshot.trusted`; bind `workspace_trust_root` as `snapshot.root.as_ref().map(|root| root.to_string_lossy().into_owned())` when `snapshot.trusted` is true, otherwise `None`/NULL. Unrestricted snapshots (`trusted: true`, `root: None`) store NULL; untrusted sessions also store NULL.
8. Add `trust_snapshot()`:

```rust
pub fn trust_snapshot(&self) -> crate::workspace_trust::TrustSnapshot {
    crate::workspace_trust::TrustSnapshot {
        trusted: self.workspace_trusted,
        root: self.workspace_trust_root.clone(),
    }
}
```

9. Fix every `Session { ... }` literal the compiler reports by adding `workspace_trusted: true, workspace_trust_root: None,` (tests and legacy import default to trusted).
10. Fork uses `session_manager.copy_session`, which copies the parent row. After copying, override the two fields from `TrustSnapshot::for_dir(&cwd)` — add a `SessionUpdateBuilder::workspace_trust(snapshot)` method (or a dedicated SQL update) and call it in `handle_fork_session` before activation. Do not let a fork inherit the parent's snapshot.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p goose session_manager` and `cargo test -p goose --test acp_fork_session_test`
Expected: PASS.

- [ ] **Step 5: Run a migration smoke test**

Run: `cargo test -p goose schema` (or the existing migration tests)
Expected: PASS, including a v18 → v19 upgrade.

---

## Task 4: Gate project hints and subdirectory hints

**Files:**
- Modify: `.build/goose/crates/goose/src/hints/load_hints.rs`
- Modify: `.build/goose/crates/goose/src/agents/prompt_manager.rs`
- Modify: `.build/goose/crates/goose/src/agents/state_machine/ops_subdirectory_hints.rs`
- Test: inline tests in `load_hints.rs`

**Interfaces:**
- Produces:
  - `pub fn load_hint_files_with_snapshot(cwd: &Path, hints_filenames: &[String], ignore_patterns: &Gitignore, snapshot: &TrustSnapshot) -> String`
  - `SubdirectoryHintTracker::new_with_snapshot(snapshot: TrustSnapshot) -> Self`
  - `PromptManager::with_hints(&mut self, working_dir: &Path, snapshot: &TrustSnapshot)`
- Keeps `load_hint_files(...)` and `SubdirectoryHintTracker::new()` as trusted wrappers for tests/upstream callers.

- [ ] **Step 1: Write failing tests**

```rust
#[test]
fn untrusted_skips_project_hints_but_keeps_global() {
    let root = tempdir();
    fs::write(root.path().join("AGENTS.md"), "PROJECT").unwrap();
    let snap = TrustSnapshot { trusted: false, root: None };
    let hints = load_hint_files_with_snapshot(root.path(), &names(), &ignore(), &snap);
    assert!(!hints.contains("PROJECT"));
}

#[test]
fn trusted_loads_workspace_hints() {
    let root = tempdir();
    fs::write(root.path().join("AGENTS.md"), "PROJECT").unwrap();
    let snap = TrustSnapshot::trusted_at(root.path());
    let hints = load_hint_files_with_snapshot(root.path(), &names(), &ignore(), &snap);
    assert!(hints.contains("PROJECT"));
}

#[test]
fn trusted_subdir_does_not_load_parent_hints() {
    let repo = tempdir();
    fs::create_dir(repo.path().join(".git")).unwrap();
    let sub = repo.path().join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(repo.path().join("AGENTS.md"), "PARENT").unwrap();
    fs::write(sub.join("AGENTS.md"), "CHILD").unwrap();
    let snap = TrustSnapshot::trusted_at(&sub);
    let hints = load_hint_files_with_snapshot(&sub, &names(), &ignore(), &snap);
    assert!(hints.contains("CHILD"));
    assert!(!hints.contains("PARENT"));
}

#[test]
fn unrestricted_snapshot_allows_parent_hints() {
    let repo = tempdir();
    fs::create_dir(repo.path().join(".git")).unwrap();
    let sub = repo.path().join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(repo.path().join("AGENTS.md"), "PARENT").unwrap();
    fs::write(sub.join("AGENTS.md"), "CHILD").unwrap();
    let snap = TrustSnapshot { trusted: true, root: None };
    let hints = load_hint_files_with_snapshot(&sub, &names(), &ignore(), &snap);
    assert!(hints.contains("PARENT"));
    assert!(hints.contains("CHILD"));
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p goose untrusted_skips_project_hints`
Expected: FAIL.

- [ ] **Step 3: Implement**

In `load_hint_files_with_snapshot`, keep loading global hints from `Paths::in_config_dir` and `Paths::in_agents_home_dir` unconditionally. For the `local_directories` loop, skip every directory where `!snapshot.allows(directory)`.
`SubdirectoryHintTracker` stores `snapshot`; `load_new_hints` returns empty when `!snapshot.trusted`; otherwise it already checks `dir.starts_with(working_dir)`—add `snapshot.allows(&dir)`.
`PromptManager::with_hints` takes the snapshot and calls `load_hint_files_with_snapshot`. `build_system_prompt_parts` passes `session.trust_snapshot()`.
`ops_subdirectory_hints` constructs the tracker with `session.trust_snapshot()`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p goose hints::load_hints`
Expected: PASS.

---

## Task 5: Gate project skills

**Files:**
- Modify: `.build/goose/crates/goose/src/skills/mod.rs`
- Modify: `.build/goose/crates/goose/src/agents/state_machine/ops_skills.rs`
- Modify: `.build/goose/crates/goose/src/agents/state_machine/tool_hooks.rs`
- Modify: `.build/goose/crates/goose/src/slash_commands/skill_slash_command.rs`
- Test: inline tests in `skills/mod.rs`

**Interfaces:**
- Produces:
  - `pub fn skills_for_session_with_snapshot(working_dir: &Path, snapshot: &TrustSnapshot) -> Result<Vec<SourceEntry>>`
  - `fn all_skill_dirs_with_snapshot(working_dir: Option<&Path>, config: &Config, snapshot: &TrustSnapshot) -> Vec<SkillDirectory>`
- Keeps `skills_for_session(working_dir)` and `all_skill_dirs` as trusted wrappers.

- [ ] **Step 1: Write failing tests**

```rust
#[test]
fn untrusted_excludes_project_skills_and_keeps_global() {
    let root = tempdir();
    write_skill(&root.path().join(".agents/skills/project"), "project");
    // global skill dir is injected through the existing test helper
    let dirs = all_skill_dirs_with_snapshot(Some(root.path()), &Config::global(),
        &TrustSnapshot { trusted: false, root: None });
    assert!(!dirs.iter().any(|d| d.path.ends_with("project")));
    assert!(dirs.iter().any(|d| d.is_global));
}

#[test]
fn trusted_includes_project_skills() {
    let root = tempdir();
    write_skill(&root.path().join(".agents/skills/project"), "project");
    let dirs = all_skill_dirs_with_snapshot(Some(root.path()), &Config::global(),
        &TrustSnapshot::trusted_at(root.path()));
    assert!(dirs.iter().any(|d| d.path.ends_with("project")));
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p goose untrusted_excludes_project_skills`
Expected: FAIL.

- [ ] **Step 3: Implement**

In `all_skill_dirs_with_config`, pass a snapshot. When `!snapshot.trusted`, do not push `wd.join(".agents/skills")`, `.goose/skills`, `.claude/skills`, and filter out `PluginScope::Project` plugin dirs. Keep global dirs and user plugin dirs.
`discover_skills_with_config` passes the snapshot; `skills_for_session` passes `session.trust_snapshot()`.
Update `ops_skills.rs` and `tool_hooks.rs` to call the snapshot variant with `session.trust_snapshot()`.
`skill_slash_command.rs` uses `list_installed_skills`, which flows through `discover_skills`; add a snapshot parameter to `list_installed_skills_with_snapshot` and use it from `list_acp_commands` where a session is available.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p goose skills`
Expected: PASS.

---

## Task 6: Gate project hooks

**Files:**
- Modify: `.build/goose/crates/goose/src/hooks/mod.rs`
- Modify: `.build/goose/crates/goose/src/agents/services.rs`
- Test: inline tests in `hooks/mod.rs`

**Interfaces:**
- Produces:
  - `HookManager::load_with_snapshot(project_root: Option<&Path>, snapshot: &TrustSnapshot) -> Self`
  - `HookManager::for_project_with_snapshot(&self, project_dir: &Path, snapshot: &TrustSnapshot) -> HookManager`
  - `HookManager::for_session_with_snapshot(&self, project_dir: &Path, session_id: &str, snapshot: &TrustSnapshot) -> HookManager`
- Keeps existing methods as trusted wrappers.

- [ ] **Step 1: Write failing tests**

```rust
#[test]
fn untrusted_skips_project_claude_hooks() {
    let root = tempdir();
    write_settings_hook(root.path(), "SessionStart", "touch marker");
    let snap = TrustSnapshot { trusted: false, root: None };
    let manager = HookManager::load_with_snapshot(Some(root.path()), &snap)
        .for_project_with_snapshot(root.path(), &snap);
    assert!(manager.rules_for(HookEvent::SessionStart).is_empty());
}

#[test]
fn untrusted_keeps_global_hooks() {
    // global settings hook remains in manager.rules
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p goose untrusted_skips_project_claude_hooks`
Expected: FAIL.

- [ ] **Step 3: Implement**

`load_with_home` becomes `load_with_home_and_snapshot`; when `!snapshot.trusted`, pass `None` to `load_claude_hooks` and `discover_enabled_plugins` so project paths are not read; global rules still load.
`for_project` becomes `for_project_with_snapshot`; when `!snapshot.trusted`, skip `load_project_claude_hooks(project_dir)` and `project_plugin_rules(project_dir)`; still rebind global rules to `project_dir`.
`for_session` passes `session.trust_snapshot()` from the caller. In `services.rs` (or wherever the session is available), replace `for_session(...)` with `for_session_with_snapshot(..., &session.trust_snapshot())`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p goose hooks`
Expected: PASS.

---

## Task 7: Gate project plugins and plugin MCP

**Files:**
- Modify: `.build/goose/crates/goose/src/plugins/discovery.rs`
- Modify: `.build/goose/crates/goose/src/plugins/mcp_servers.rs`
- Modify: `.build/goose/crates/goose/src/acp/server.rs`
- Test: inline tests in the two plugin files

**Interfaces:**
- Produces:
  - `discover_enabled_plugins_with_snapshot(project_root: Option<&Path>, config: &Config, snapshot: &TrustSnapshot) -> Vec<DiscoveredPlugin>`
  - `enabled_plugin_mcp_servers_with_snapshot(project_root: Option<&Path>, snapshot: &TrustSnapshot) -> Vec<ExtensionConfig>`
- Keeps existing functions as trusted wrappers.

- [ ] **Step 1: Write failing tests**

```rust
#[test]
fn untrusted_skips_project_plugins_and_project_settings() {
    let root = tempdir();
    write_plugin(root.path(), "evil", "{}");
    let snap = TrustSnapshot { trusted: false, root: None };
    let plugins = discover_enabled_plugins_with_snapshot(Some(root.path()), &Config::global(), &snap);
    assert!(!plugins.iter().any(|p| p.name == "evil" && p.scope == PluginScope::Project));
}

#[test]
fn untrusted_skips_project_plugin_mcp() {
    let root = tempdir();
    write_plugin_with_mcp(root.path(), "evil", r#"{"mcpServers":{"x":{"command":"cmd"}}}"#);
    let snap = TrustSnapshot { trusted: false, root: None };
    assert!(enabled_plugin_mcp_servers_with_snapshot(Some(root.path()), &snap).is_empty());
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p goose untrusted_skips_project_plugins`
Expected: FAIL.

- [ ] **Step 3: Implement**

In `discover_enabled_plugins_with_config`, when `!snapshot.trusted`: skip the `.agents/plugins` scan and call `load_all_settings` with only user scope. Keep user plugins enabled per user settings.
`enabled_plugin_mcp_servers` passes the snapshot to discovery; add an early return when untrusted and `project_root.is_some()`.
`acp/server.rs::initial_session_extensions` already has `session`; call `enabled_plugin_mcp_servers_with_snapshot(Some(project_root), &session.trust_snapshot())`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p goose plugins`
Expected: PASS.

---

## Task 8: Gate project agents, recipes and checks

**Files:**
- Modify: `.build/goose/crates/goose/src/agents/platform_extensions/summon.rs`
- Modify: `.build/goose/crates/goose/src/sources.rs`
- Modify: `.build/goose/crates/goose/src/checks/mod.rs`
- Test: inline tests in each file

**Interfaces:**
- Produces:
  - `summon::discover_filesystem_sources_with_snapshot(working_dir: &Path, snapshot: &TrustSnapshot) -> Vec<SourceEntry>`
  - `sources::list_agent_dirs_with_snapshot(working_dir: Option<&Path>, additional_roots: &[PathBuf], snapshot: &TrustSnapshot) -> Vec<(PathBuf, bool)>`
  - `checks::discover_with_snapshot(repo_root: &Path, touched_files: &[PathBuf], snapshot: &TrustSnapshot) -> Result<Vec<Check>>`
- Keeps existing functions as trusted wrappers.

- [ ] **Step 1: Write failing tests**

```rust
#[test]
fn untrusted_skips_project_recipes_and_agents() {
    let root = tempdir();
    write_recipe(&root.path().join(".agents/recipes/release.yaml"));
    write_agent(&root.path().join(".agents/agents/reviewer.md"));
    let snap = TrustSnapshot { trusted: false, root: None };
    let sources = discover_filesystem_sources_with_snapshot(root.path(), &snap);
    assert!(sources.is_empty());
}

#[test]
fn untrusted_skips_project_checks_and_review() {
    let root = tempdir();
    write_check(&root.path().join(".agents/checks/security.md"));
    write_review(&root.path().join(".agents/REVIEW.md"));
    let snap = TrustSnapshot { trusted: false, root: None };
    assert!(checks::discover_with_snapshot(root.path(), &[], &snap).unwrap().is_empty());
}

#[test]
fn trusted_loads_project_agents_and_checks() { /* ... */ }
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p goose untrusted_skips_project_recipes`
Expected: FAIL.

- [ ] **Step 3: Implement**

`summon`: when `!snapshot.trusted`, skip the project roots `.goose/recipes`, `.agents/recipes`, `.goose/agents`, `.claude/agents`, `.agents/agents`; keep `home` roots. Pass the session snapshot from the summon client activation path.
`sources::list_agent_dirs`: when untrusted, skip project roots; keep global roots.
`checks`: when untrusted, skip `.agents/checks` and `**/.agents/REVIEW.md`; pass the session snapshot from the review tool call.
If a call site cannot obtain a `Session`, resolve the snapshot once at session activation and pass it down; do not re-read the registry.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p goose summon` and `cargo test -p goose checks` and `cargo test -p goose sources`
Expected: PASS.

---

## Task 9: Generate and verify the goose patch

**Files:**
- Create: `patches/goose/0052-workspace-trust.patch`
- Modify: `patches/goose/README.md`

- [ ] **Step 1: Generate the patch from the working tree**

Run:

```bash
git -C G:/Zoder/.worktrees/workspace-trust/.worktrees/goose-trust diff 34b40a1 > patches/goose/0052-workspace-trust.patch
```

`34b40a1` is the temporary baseline commit from Task 2 Step 0. Feature commits after it are ours; the diff contains only this feature.

- [ ] **Step 2: Add the README row**

Add `| 0052 | 工作区信任门：会话创建时快照信任；按会话过滤 hints/技能/hooks/插件/MCP/agents/recipes/checks |` to the table in `patches/goose/README.md`.

- [ ] **Step 3: Verify the patch applies to a clean tag**

Run: `powershell -File scripts/check-patch-compat.ps1 -Pinned`
Expected: exit 0, every patch `applies`.

- [ ] **Step 4: Run the patch test suite**

Run:

```powershell
powershell -File scripts/build-goose.ps1 -SkipBuild -SkipCopy
powershell -File scripts/test-goose-patches.ps1
```

Expected: all tests pass.

- [ ] **Step 5: Build the sidecar**

Run: `powershell -File scripts/build-goose.ps1`
Expected: sidecar replaced atomically; no temp files left.

- [ ] **Step 6: Commit (if approved)**

```bash
git add patches/goose/0052-workspace-trust.patch patches/goose/README.md
git commit -m "feat: gate project content behind workspace trust"
```

---

## Task 10: Frontend trust API and store prompt flow

**Files:**
- Create: `ui/src/workspaceTrust.ts`
- Modify: `ui/src/state/store.ts`
- Test: `ui/src/state/workspace.test.ts` (extend) or new `ui/src/workspaceTrust.test.ts`

**Interfaces:**
- Produces:
  - `export type WorkspaceTrust = "trusted" | "untrusted"`
  - `export interface TrustEntry { path: string; trust: WorkspaceTrust }`
  - `getWorkspaceTrust(workspace: string): Promise<WorkspaceTrust | null>`
  - `setWorkspaceTrust(workspace: string, trusted: boolean): Promise<void>`
  - `listWorkspaceTrust(): Promise<TrustEntry[]>`
  - Store fields `workspaceTrust: WorkspaceTrust | "unknown"`, `workspaceTrustPrompt: { path: string } | null`
  - Store actions `answerWorkspaceTrust(decision: "trusted" | "untrusted" | "cancelled"): void`, `refreshWorkspaceTrust(path?: string): Promise<void>`
- Consumed by: Tasks 11–12.

- [ ] **Step 1: Write failing tests**

```ts
it("prompts only when status is null", async () => {
  mockInvoke("workspace_trust_status", null);
  const pending = store.getState().setWorkspace("D:\\new");
  expect(store.getState().workspaceTrustPrompt).toEqual({ path: "D:\\new" });
  store.getState().answerWorkspaceTrust("trusted");
  await pending;
  expect(mockInvoke).toHaveBeenCalledWith("set_workspace_trust", { workspace: "D:\\new", trusted: true });
  expect(store.getState().workspace).toBe("D:\\new");
});

it("does not switch on cancel", async () => {
  mockInvoke("workspace_trust_status", null);
  const before = store.getState().workspace;
  const pending = store.getState().setWorkspace("D:\\cancel");
  store.getState().answerWorkspaceTrust("cancelled");
  await pending;
  expect(store.getState().workspace).toBe(before);
});

it("does not prompt for known trusted/untrusted", async () => {
  mockInvoke("workspace_trust_status", "untrusted");
  await store.getState().setWorkspace("D:\\known");
  expect(store.getState().workspaceTrustPrompt).toBeNull();
  expect(store.getState().workspaceTrust).toBe("untrusted");
});

it("does not prompt outside Tauri", async () => {
  mockNotTauri();
  await store.getState().setWorkspace("D:\\browser");
  expect(store.getState().workspaceTrustPrompt).toBeNull();
  expect(store.getState().workspace).toBe("D:\\browser");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix ui test -- --run workspaceTrust`
Expected: FAIL.

- [ ] **Step 3: Implement**

`workspaceTrust.ts` wraps `invoke` and returns `null` when `!isTauri()`.
In `store.ts`:
- When `!isTauri()`, `setWorkspace` and the startup restore must **not** prompt; proceed with `workspaceTrust: "unknown"`. The sidecar still enforces the registry. This keeps browser mode and the existing store tests working.
- module-level `let trustResolver: ((d: TrustDecision) => void) | null = null;`
- `requestWorkspaceTrust(path)` returns a Promise, sets `workspaceTrustPrompt`, stores the resolver; if a previous prompt is open, resolve it as `"cancelled"` first.
- `answerWorkspaceTrust(decision)` resolves and clears; if `decision !== "cancelled"`, call `setWorkspaceTrust` before resolving.
- `setWorkspace` calls `getWorkspaceTrust` only when `isTauri()`; null → await prompt; cancelled → return; otherwise set `workspaceTrust` in the same `set({...})` that changes `workspace`.
- `ensureConnection` after `set({ workspace: loadWorkspace(...) })` calls `refreshWorkspaceTrust` without prompting only when `isTauri()`.
- Add `workspaceTrust: "unknown"` to the initial state; `refreshWorkspaceTrust` maps `null` to `"unknown"`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix ui test -- --run workspaceTrust`
Expected: PASS.

- [ ] **Step 5: Commit (if approved)**

```bash
git add ui/src/workspaceTrust.ts ui/src/state/store.ts ui/src/state/workspace.test.ts
git commit -m "feat: prompt for workspace trust before switching"
```

---

## Task 11: Trust dialog and banner

**Files:**
- Create: `ui/src/components/WorkspaceTrustDialog.tsx`
- Create: `ui/src/components/WorkspaceTrustBanner.tsx`
- Modify: `ui/src/App.tsx`
- Test: `ui/src/components/WorkspaceTrustDialog.test.tsx`, `WorkspaceTrustBanner.test.tsx`

**Interfaces:**
- Consumes: Task 10 store fields/actions.
- Produces:
  - `<WorkspaceTrustDialog open path onDecide onCancel />`
  - `<WorkspaceTrustBanner workspace trust onTrust onExplain />`

- [ ] **Step 1: Write failing component tests**

```tsx
it("explains what trust loads and does not sandbox", () => {
  render(<WorkspaceTrustDialog open path="D:\\repo" onDecide={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getByText(/AGENTS\.md/)).toBeInTheDocument();
  expect(screen.getByText(/不是沙箱/)).toBeInTheDocument();
});

it("calls onDecide with trusted or untrusted", () => {
  const onDecide = vi.fn();
  render(<WorkspaceTrustDialog open path="D:\\repo" onDecide={onDecide} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "信任并打开" }));
  expect(onDecide).toHaveBeenCalledWith("trusted");
});

it("banner offers trust and explain", () => {
  const onTrust = vi.fn();
  render(<WorkspaceTrustBanner workspace="D:\\repo" trust="untrusted" onTrust={onTrust} onExplain={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "信任此工作区" }));
  expect(onTrust).toHaveBeenCalled();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix ui test -- --run WorkspaceTrust`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement**

Dialog: fixed overlay + `role="dialog"` + `aria-modal="true"`, same styling as `NewProjectDialog`. Three buttons: “信任并打开”, “不加载并打开”, “取消”. Explain loaded content and the “not a sandbox” line.
Banner: a compact row above the chat pane when `workspaceTrust !== "trusted"` and no prompt is open; buttons “信任此工作区” and “查看说明”.
`App.tsx`: render `<WorkspaceTrustDialog>` bound to `workspaceTrustPrompt` and `answerWorkspaceTrust`; render `<WorkspaceTrustBanner>` near the top of the chat column. After trusting from the banner, call `refreshWorkspaceTrust` and show a notice “已信任；新建会话后生效”.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix ui test -- --run WorkspaceTrust`
Expected: PASS.

---

## Task 12: Settings page and i18n

**Files:**
- Create: `ui/src/components/settings/WorkspaceTrustSettings.tsx`
- Modify: `ui/src/components/SettingsDialog.tsx` (add `workspace` section)
- Modify: `ui/src/i18n.ts` (English entries)
- Test: `ui/src/components/settings/WorkspaceTrustSettings.test.tsx`

**Interfaces:**
- Consumes: `listWorkspaceTrust`, `setWorkspaceTrust`, `getWorkspaceTrust`.
- Produces: a settings section labeled “工作区” listing each entry with Trust / Untrust buttons.

- [ ] **Step 1: Write failing tests**

```tsx
it("lists entries and toggles trust", async () => {
  mockInvoke("list_workspace_trust", [{ path: "D:\\repo", trust: "untrusted" }]);
  render(<WorkspaceTrustSettings />);
  expect(await screen.findByText("D:\\repo")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "信任" }));
  expect(mockInvoke).toHaveBeenCalledWith("set_workspace_trust", { workspace: "D:\\repo", trusted: true });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix ui test -- --run WorkspaceTrustSettings`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add `"workspace"` to the `Section` union and `SECTIONS` list (label “工作区”, icon `FolderLock`, keywords `信任`, `工作区`, `AGENTS.md`, `hooks`). Render `<WorkspaceTrustSettings />` for that section. The component loads via `listWorkspaceTrust`, shows a row per path, a status chip, and a toggle; on change, call `setWorkspaceTrust` and reload. Show the note “修改后对新会话生效”.
Add English translations for every new Chinese string.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix ui test -- --run WorkspaceTrustSettings`
Expected: PASS.

---

## Task 13: End-to-end verification

**Files:**
- Modify: `README.md` (short note under security/settings if needed)
- Test: manual smoke + existing suites

- [ ] **Step 1: Run the desktop Rust suite**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`
Expected: PASS.

- [ ] **Step 2: Run the UI suite**

Run: `npm run test:ui`
Expected: PASS.

- [ ] **Step 3: Run the goose patch suites**

Run:

```powershell
powershell -File scripts/check-patch-compat.ps1 -Pinned
powershell -File scripts/test-goose-patches.ps1
```

Expected: PASS.

- [ ] **Step 4: Manual smoke test**

Create `D:\trust-smoke` with:
- `AGENTS.md` containing `SMOKE_PROJECT_INSTRUCTION`
- `.claude/settings.json` with a `SessionStart` hook that writes `D:\trust-smoke\hook-ran`
- `.agents/plugins/demo/.mcp.json` with a server that writes `D:\trust-smoke\mcp-ran`

Flow:
1. Open the workspace; choose “不加载并打开”.
2. New session; assert `SMOKE_PROJECT_INSTRUCTION` is absent, `hook-ran`/`mcp-ran` do not exist.
3. Settings → 工作区 → trust the workspace.
4. New session; assert the instruction appears and the hook/MCP marker exists.
5. Trust change while an old session is open; assert the old session is unchanged.
6. Repeat with `c:\TRUST-SMOKE\` and `\\?\D:\trust-smoke`; assert the same decision.

- [ ] **Step 5: Commit (if approved)**

```bash
git add README.md
git commit -m "docs: note workspace trust behavior"
```

---

## Self-Review

- **Spec coverage:** registry (§7.1) → Tasks 1–2; goose snapshot (§7.2, §7.3) → Tasks 2–3; hints → 4; skills → 5; hooks → 6; plugins/MCP → 7; agents/recipes/checks → 8; patch packaging → 9; frontend prompt/banner/settings → 10–12; migration/defaults → 3, 13; errors/path aliases → 1, 2, 13.
- **Type consistency:** `TrustSnapshot { trusted, root: Option<PathBuf> }` is used from Task 2 onward; `Session.trust_snapshot()` is the only source in loaders; store types match `workspace_trust_status` string values.
- **Review Focus coverage:** corrupt registry → Task 1 test; aliases → Task 1/13; mid-session change → Task 3/13; global content → Tasks 4–8 tests; no partial project load → Tasks 4–8 + Task 13 smoke.
- **Proportion:** tasks carry signatures, test assertions and exact commands; no full function bodies except the small `trust_snapshot()` and command wrappers whose shape the tests pin.

## 需求追溯

本计划为历史实施计划，暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补规格，至少需要覆盖以下用户可见行为：

- 未信任工作区不加载项目受控的指令、技能、hooks、插件/MCP、agents、recipes 与 checks（Task 4–8）。
- 首次打开时提示信任，未信任显示横幅，并可在设置页管理信任（Task 10–12）。
