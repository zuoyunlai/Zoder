# Skill Trigger Test Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a “test trigger” action to the skill editor that runs the current draft in an isolated second sidecar and reports whether the model loaded the skill before writing code.

**Architecture:** Rust creates a disposable probe home and workspace, copies the app's provider config, disables global skills, starts a second sidecar, and exposes it through its own `AcpProxy` ticket. The UI connects with `connectAcp`, runs one fixed prompt, and classifies `load_skill` versus the first code tool call.

**Tech Stack:** Tauri 2 commands (Rust), React + TypeScript UI, ACP WebSocket client, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-08-skill-trigger-test-design.md`

## Global Constraints

- Windows x64 only; probe engine binds `127.0.0.1` and the UI receives only a proxy ticket, never the sidecar secret.
- Probe env must include `GOOSE_DISABLE_GLOBAL_SKILLS=1`.
- At most 2 concurrent probes; unknown probe ids are ignored by stop.
- Temp probe directories live under the app data root and are deleted on stop; leftovers older than 24 hours are swept.
- Default probe timeout: 60 seconds.
- All user-visible strings go through `ui/src/i18n.ts` with zh/en pairs.

## Review Focus

- The probe engine never becomes ready: `start_skill_probe` must return an error, kill the child, and delete the temp root.
- The editor closes or switches drafts mid-probe: the probe must be stopped and cleaned up, not left running.
- A model turn that never finishes: the UI must stop at the timeout and still call `stop_skill_probe`.
- A skill name with `/`, `\`, spaces, or Unicode: the on-disk skill directory must stay inside the probe workspace.
- The selected provider has no usable key: the prompt fails and the UI shows a failure verdict instead of hanging.

---

### Task 1: Probe layout and config helpers

**Files:**
- Create: `apps/desktop/src-tauri/src/skill_probe.rs`
- Test: same file (`#[cfg(test)] mod tests`)

**Interfaces:**
- Produces:
  - `pub struct ProbePaths { pub root: PathBuf, pub home: PathBuf, pub workspace: PathBuf }`
  - `pub fn probe_paths(base: &Path, probe_id: &str) -> ProbePaths`
  - `pub fn safe_skill_dir(name: &str) -> String`
  - `pub fn write_probe_workspace(workspace: &Path, name: &str, description: &str, content: &str) -> Result<(), String>`
  - `pub fn copy_probe_config(app_home: &Path, probe_home: &Path) -> Result<(), String>`
  - `pub fn sweep_stale_probes(base: &Path, max_age: std::time::Duration)`

- [ ] **Step 1: Write the failing tests**

```rust
#[test]
fn writes_the_draft_skill_inside_the_probe_workspace() {
    let base = unique_root();
    let paths = probe_paths(&base, "p1");
    write_probe_workspace(&paths.workspace, "my skill", "当用户要导出时使用", "先确认格式。").unwrap();

    let text = fs::read_to_string(
        paths.workspace.join(".agents").join("skills").join("my-skill").join("SKILL.md"),
    ).unwrap();
    assert!(text.contains("name: my skill"));
    assert!(text.contains("description: 当用户要导出时使用"));
    assert!(text.contains("先确认格式。"));
    fs::remove_dir_all(base).ok();
}

#[test]
fn keeps_hostile_skill_names_inside_the_workspace() {
    assert_eq!(safe_skill_dir("../a b"), "..-a-b");
    assert_eq!(safe_skill_dir("技能"), "skill");
    assert_eq!(safe_skill_dir(""), "skill");
}

#[test]
fn copies_only_the_engine_config_files() {
    let app = unique_root();
    let home = app.join("goose-home");
    let config = home.join("Block").join("goose").join("config");
    fs::create_dir_all(config.join("custom_providers")).unwrap();
    fs::write(config.join("config.yaml"), "GOOSE_MODEL: deepseek-chat\n").unwrap();
    fs::write(config.join("capabilities.json"), "{}").unwrap();
    fs::write(config.join("AGENTS.md"), "bootstrap").unwrap();
    fs::write(config.join("extensions.yaml"), "ignored").unwrap();

    let probe_home = app.join("probe-home");
    copy_probe_config(&home, &probe_home).unwrap();

    assert!(probe_home.join("Block/goose/config/config.yaml").exists());
    assert!(probe_home.join("Block/goose/config/capabilities.json").exists());
    assert!(probe_home.join("Block/goose/config/AGENTS.md").exists());
    assert!(!probe_home.join("Block/goose/config/extensions.yaml").exists());
    fs::remove_dir_all(app).ok();
}

#[test]
fn sweeps_probe_directories_older_than_the_limit() {
    let base = unique_root();
    let stale = probe_paths(&base, "old");
    fs::create_dir_all(&stale.root).unwrap();
    sweep_stale_probes(&base, std::time::Duration::from_secs(0));
    assert!(!stale.root.exists());
    fs::remove_dir_all(base).ok();
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml skill_probe`
Expected: FAIL — functions and `ProbePaths` not defined.

- [ ] **Step 3: Implement the helpers**

- `probe_paths(base, id)`: `root = base.join("probes").join(id)`, `home = root.join("goose-home")`, `workspace = root.join("workspace")`.
- `safe_skill_dir`: keep `[A-Za-z0-9._-]`, replace others with `-`; if the result has no ASCII alphanumeric, return `"skill"`; empty → `"skill"`.
- `write_probe_workspace`: create `.agents/skills/<dir>` and write frontmatter `name`/`description` plus the content.
- `copy_probe_config`: copy `config.yaml`, `capabilities.json`, the `custom_providers/` directory, and `AGENTS.md` if present; copy nothing else. Skip `AGENTS.md` if the app home lacks it.
- `sweep_stale_probes`: remove `base/probes/*` directories whose modified time is older than `max_age`; ignore errors.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml skill_probe`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/skill_probe.rs
git commit -m "feat: add skill probe workspace helpers"
```

---

### Task 2: Probe engine lifecycle and commands

**Files:**
- Modify: `apps/desktop/src-tauri/src/skill_probe.rs`
- Modify: `apps/desktop/src-tauri/src/goose.rs` (make `configure_goose_command` accept extra env)
- Modify: `apps/desktop/src-tauri/src/main.rs` (module, commands, startup sweep, exit stop)

**Interfaces:**
- Consumes: `goose::configure_goose_command`, `goose::wait_for_discovered_sidecar`, `goose::generate_token`, `acp_proxy::AcpProxy`.
- Produces:
  - `#[derive(Deserialize)] #[serde(rename_all = "camelCase")] pub struct SkillProbeRequest { pub name: String, pub description: String, pub content: String, pub prompt: String }`
  - `#[derive(Serialize)] #[serde(rename_all = "camelCase")] pub struct SkillProbeSession { pub probe_id: String, pub acp_url: String, pub ticket: String, pub cwd: String, pub timeout_secs: u64 }`
  - `#[tauri::command(async)] pub fn start_skill_probe(state: State<'_, GooseState>, request: SkillProbeRequest) -> Result<SkillProbeSession, String>`
  - `#[tauri::command(async)] pub fn stop_skill_probe(probe_id: String)`
  - `pub fn stop_all()`
  - `pub fn probe_env() -> Vec<(&'static str, &'static str)>` returning `GOOSE_DISABLE_GLOBAL_SKILLS=1`

- [ ] **Step 1: Write the failing tests**

```rust
#[test]
fn probe_env_disables_global_skills() {
    assert!(probe_env().contains(&("GOOSE_DISABLE_GLOBAL_SKILLS", "1")));
}

#[test]
fn unknown_probe_ids_are_ignored() {
    stop_skill_probe("missing".to_string()); // must not panic
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml skill_probe`
Expected: FAIL — `probe_env` / `stop_skill_probe` not defined.

- [ ] **Step 3: Implement the lifecycle**

- `configure_goose_command(..., extra_env: &[(&str, &str)])`: apply `extra_env` after the standard env; `spawn_goose` passes `&[]`; make it `pub(crate)`.
- Global registry: `static PROBES: OnceLock<Mutex<HashMap<String, Probe>>>`, `Probe { child: Child, proxy: AcpProxy, paths: ProbePaths }`.
- `start_skill_probe`:
  - reject when the registry already holds 2 probes;
  - probe id = `goose::generate_token()`;
  - base = `state.home.parent()` (fall back to `state.home`);
  - `probe_paths`; `prepare_goose_home(&paths.root)` then `copy_probe_config(&state.home, &paths.home)`;
  - `write_probe_workspace`;
  - spawn with `configure_goose_command(Command::new(resolve_goose_binary()), &paths.home, token, &state.broker_url, &state.broker_token, probe_env())`;
  - discover the port with `wait_for_discovered_sidecar`; on failure kill the child and remove the root, return an error;
  - start `AcpProxy::start(Arc::new(AtomicU16::new(port)), token.clone())`;
  - return `acp_url = "ws://127.0.0.1:<proxy.port>/acp#ticket-auth"`, `ticket = proxy.ticket`, `cwd = workspace`, `timeout_secs = 60`.
- `stop_skill_probe`: remove the entry, kill the child, drop the proxy, remove the root.
- `stop_all`: drain the registry and stop each.
- `main.rs`: add `mod skill_probe;`, register both commands, call `skill_probe::sweep_stale_probes(&root, Duration::from_secs(24*60*60))` after the data root is known, and `skill_probe::stop_all()` inside `RunEvent::Exit`.

- [ ] **Step 4: Run tests and checks**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml skill_probe`
Expected: PASS (6 tests).
Run: `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check`
Run: `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings`
Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/skill_probe.rs apps/desktop/src-tauri/src/goose.rs apps/desktop/src-tauri/src/main.rs
git commit -m "feat: run skill probes in an isolated sidecar"
```

---

### Task 3: Probe classification and runner

**Files:**
- Create: `ui/src/skillProbe.ts`
- Test: `ui/src/skillProbe.test.ts`

**Interfaces:**
- Produces:
  - `export type SkillProbeVerdict = "before-code" | "after-code" | "missed" | "timeout";`
  - `export interface ProbeProgress { loaded: boolean; firstCode: boolean; }`
  - `export function applyProbeUpdate(progress: ProbeProgress, update: SessionUpdate, skillName: string): ProbeProgress`
  - `export async function runSkillProbe(options: { acpUrl: string; ticket: string; cwd: string; prompt: string; skillName: string; timeoutMs: number; connect?: typeof connectAcp; }): Promise<{ verdict: SkillProbeVerdict; loadedSkills: string[] }>`

- [ ] **Step 1: Write the failing tests**

```ts
it("marks a skill loaded before code", () => {
  let progress: ProbeProgress = { loaded: false, firstCode: false };
  progress = applyProbeUpdate(progress, toolCall("load_skill", { name: "x" }), "x");
  expect(progress.loaded).toBe(true);
  expect(progress.firstCode).toBe(false);
});

it("marks code before the skill", () => {
  let progress: ProbeProgress = { loaded: false, firstCode: false };
  progress = applyProbeUpdate(progress, toolCall("developer__text_editor", { command: "create", path: "a.ts" }), "x");
  progress = applyProbeUpdate(progress, toolCall("load_skill", { name: "x" }), "x");
  expect(progress).toEqual({ loaded: true, firstCode: true });
});
```

Runner tests use a fake `connect` returning a stub connection; resolve the prompt after emitting updates, and assert `before-code` / `after-code` / `missed`; a never-resolving prompt with `timeoutMs: 10` returns `timeout`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix ui test -- --run src/skillProbe.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

- `applyProbeUpdate`: only `sessionUpdate === "tool_call"`; `load_skill` with `rawInput.name === skillName` sets `loaded`; a code tool (toolName contains `write`/`edit`/`apply_patch`, or `kind === "edit"`, or a `shell` command containing `>`) sets `firstCode`.
- `runSkillProbe`: `connect({ acpUrl, token: ticket })`; `initialize`; `onSessionUpdate` → `applyProbeUpdate`; `newSession(cwd)`; race `prompt(sessionId, prompt)` against a timeout; close the connection in `finally`; return `before-code` when loaded && !firstCode, `after-code` when loaded && firstCode, `missed` when the prompt finishes without a load, `timeout` on the timer.

- [ ] **Step 4: Run tests**

Run: `npm --prefix ui test -- --run src/skillProbe.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/skillProbe.ts ui/src/skillProbe.test.ts
git commit -m "feat: classify skill probe results"
```

---

### Task 4: Skill editor test-trigger UI

**Files:**
- Modify: `ui/src/components/settings/SkillSettings.tsx`
- Modify: `ui/src/i18n.ts`
- Test: `ui/src/components/settings/SkillSettings.test.tsx`

**Interfaces:**
- Consumes: `start_skill_probe` → `SkillProbeSession`; `stop_skill_probe`; `runSkillProbe`.
- Adds a prompt input and “开始测试” / “取消” controls inside the editor draft form.

- [ ] **Step 1: Write the failing test**

Mock `../../skillProbe` so `runSkillProbe` resolves `{ verdict: "before-code", loadedSkills: ["x"] }`.

```tsx
it("runs a trigger test for the draft", async () => {
  invokeMock.mockResolvedValue({
    probeId: "p1",
    acpUrl: "ws://127.0.0.1:1/acp#ticket-auth",
    ticket: "t",
    cwd: "G:\\probe",
    timeoutSecs: 60,
  });

  render(<SkillSettings />);
  // open the editor for an existing skill, then:
  fireEvent.click(screen.getByRole("button", { name: "开始测试" }));

  expect(await screen.findByText(/写代码前加载/)).toBeInTheDocument();
  expect(invokeMock).toHaveBeenCalledWith("start_skill_probe", expect.objectContaining({ name: "existing" }));
  expect(invokeMock).toHaveBeenCalledWith("stop_skill_probe", { probeId: "p1" });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix ui test -- --run src/components/settings/SkillSettings.test.tsx`
Expected: FAIL — button missing.

- [ ] **Step 3: Implement**

- Draft state gains `probePrompt` with the default `帮我实现一个新功能：给设置页增加一个导出按钮，直接开始写。`.
- On start: `start_skill_probe({ name, description, content, prompt: probePrompt })`; call `runSkillProbe`; store verdict/error; always `stop_skill_probe` in `finally`.
- Render the prompt input and a verdict line: `写代码前加载` / `写代码后加载` / `未加载` / `超时` / `失败` (with error text).
- Disable the button while running; a cancel button stops the probe and shows `已取消`.
- On draft change/unmount, stop the active probe via a ref.
- Add i18n keys for all labels and the default prompt (zh/en).

- [ ] **Step 4: Run tests**

Run: `npm --prefix ui test -- --run src/components/settings/SkillSettings.test.tsx`
Expected: PASS.
Run: `npm --prefix ui run build`
Expected: build succeeds.

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/settings/SkillSettings.tsx ui/src/components/settings/SkillSettings.test.tsx ui/src/i18n.ts
git commit -m "feat: add the skill trigger test button"
```

---

### Task 5: Final verification

- [ ] **Step 1: Run Rust and UI suites**

Run: `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check`
Run: `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings`
Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`
Run: `npm --prefix ui test -- --run`
Run: `npm --prefix ui run build`
Expected: all green.

- [ ] **Step 2: Run presubmit**

Run: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`
Expected: `presubmit passed`.

- [ ] **Step 3: Manual end-to-end**

Open the app, edit a builtin-like skill with the default prompt, click “开始测试”, and confirm the verdict renders and no `probe-*` temp directory remains after the run.

- [ ] **Step 4: Push**

```bash
git push origin feat/preview-ui
```

## 需求追溯

本计划是评测计划（不是功能规格），暂无对应的结构化规格（`docs/specs/<id>/PRODUCT.md`）。若补 PRODUCT，至少需要覆盖以下用户可见行为：

- 在技能编辑器中对当前草稿执行一次隔离的触发测试，报告模型是否先加载技能再写代码（Task 1–4）。
- 测试在独立 sidecar 与一次性探针 home/工作区中运行，结束后不残留临时目录（Task 1–2、5）。
