use crate::backend;
use crate::goose::GooseState;
use crate::secrets;
use serde::Serialize;
use tauri::{Emitter, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub acp_url: String,
    pub token: String,
    pub cwd: String,
}

#[tauri::command]
pub fn bootstrap(state: State<'_, GooseState>) -> Bootstrap {
    Bootstrap {
        acp_url: format!("ws://127.0.0.1:{}/acp#ticket-auth", state.proxy.port),
        token: state.proxy.ticket.clone(),
        cwd: state.cwd.clone(),
    }
}

#[tauri::command]
pub fn set_provider_key(provider: String, key: String) -> Result<(), String> {
    secrets::set_provider_key(&provider, &key)
}

#[tauri::command]
pub fn has_provider_key(provider: String) -> bool {
    secrets::get_provider_key(&provider).is_some()
}

#[tauri::command]
pub fn clear_provider_key(provider: String) -> Result<(), String> {
    secrets::clear_provider_key(&provider)
}

static RESTART_IN_PROGRESS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

struct RestartGuard;

impl Drop for RestartGuard {
    fn drop(&mut self) {
        RESTART_IN_PROGRESS.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

// Blocking process control runs on Tauri's blocking pool, not an async worker.
#[tauri::command(async)]
pub fn restart_backend(state: State<'_, GooseState>) -> Result<(), String> {
    if RESTART_IN_PROGRESS
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_err()
    {
        return Err("后端正在重启，请稍候".to_string());
    }
    let _restart_guard = RestartGuard;
    fn aborting(state: &GooseState) -> bool {
        state.exiting.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn abort_restart(state: &GooseState, child: &mut std::process::Child) -> Result<(), String> {
        let _ = child.kill();
        let _ = child.wait();
        crate::platform::clear_sidecar_pid(&state.pid_file);
        Err("应用正在退出".to_string())
    }

    if aborting(&state) {
        return Err("应用正在退出".to_string());
    }

    // Stop handing the sidecar secret to a port that is about to be reused.
    state.port.store(0, std::sync::atomic::Ordering::SeqCst);
    let previous = {
        let mut guard = state
            .child
            .lock()
            .map_err(|_| "后端进程状态不可用".to_string())?;
        guard.take()
    };
    if let Some(mut child) = previous {
        let _ = child.kill();
        let _ = child.wait();
    }
    crate::platform::kill_stale_sidecar(&state.pid_file).map_err(|error| error.to_string())?;

    let goose_bin = crate::goose::resolve_goose_binary();
    let mut last_error = String::from("Zoder 后端未能重新启动");
    for attempt in 0..3 {
        if aborting(&state) {
            return Err("应用正在退出".to_string());
        }
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(300 * attempt));
        }
        let mut child = match crate::goose::spawn_goose(
            &state.home,
            &state.token,
            &state.broker_url,
            &state.broker_token,
        ) {
            Ok(child) => child,
            Err(error) => {
                last_error = format!("无法启动 Zoder 后端：{error}");
                continue;
            }
        };
        if let Err(error) = crate::platform::record_sidecar_pid(&state.pid_file, &child, &goose_bin)
        {
            let _ = child.kill();
            let _ = child.wait();
            crate::platform::clear_sidecar_pid(&state.pid_file);
            last_error = format!("无法记录 Zoder 后端进程：{error}");
            continue;
        }
        if aborting(&state) {
            return abort_restart(&state, &mut child);
        }
        let Some(port) = crate::goose::wait_for_discovered_sidecar(
            &mut child,
            &state.token,
            crate::goose::SIDECAR_READY_TIMEOUT,
        ) else {
            let _ = child.kill();
            let _ = child.wait();
            crate::platform::clear_sidecar_pid(&state.pid_file);
            last_error = "Zoder 后端未在启动超时内就绪".to_string();
            continue;
        };
        if aborting(&state) {
            return abort_restart(&state, &mut child);
        }
        state.port.store(port, std::sync::atomic::Ordering::SeqCst);

        let job = crate::platform::keep_sidecar_alive_with_app(&child);
        let old_job = {
            let mut guard = state
                .job
                .lock()
                .map_err(|_| "后端进程状态不可用".to_string())?;
            std::mem::replace(&mut *guard, job)
        };
        crate::platform::close_sidecar_job(old_job);
        let mut guard = state
            .child
            .lock()
            .map_err(|_| "后端进程状态不可用".to_string())?;
        *guard = Some(child);
        return Ok(());
    }

    Err(last_error)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub version: String,
    pub platform: String,
    pub data_dir: String,
    pub goose_home: String,
    pub sidecar_log: String,
}

#[tauri::command]
pub fn app_diagnostics(state: State<'_, GooseState>) -> Diagnostics {
    Diagnostics {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        data_dir: crate::data_root()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        goose_home: state.home.to_string_lossy().into_owned(),
        sidecar_log: crate::goose::sidecar_log_path(&state.home)
            .to_string_lossy()
            .into_owned(),
    }
}

/// Emitted after a successful profile save/delete/select. The payload is exactly
/// [`BackendStatusView`], so the UI can refresh its status from one event.
pub const BACKEND_CHANGED_EVENT: &str = "backend://changed";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendListView {
    pub version: u32,
    pub active_id: String,
    pub profiles: Vec<backend::BackendProfile>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendStatusView {
    pub generation: u64,
    pub active_id: String,
    /// `"bundled" | "stdio" | "websocket" | "ssh"`.
    pub kind: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendTestView {
    pub ok: bool,
    pub problems: Vec<String>,
    pub resolved: Option<String>,
}

fn load_backends() -> Result<backend::BackendsFile, String> {
    backend::load(&crate::data_root()?)
}

fn list_view(file: backend::BackendsFile) -> BackendListView {
    BackendListView {
        version: file.version,
        active_id: file.active_id,
        profiles: file.profiles,
    }
}

fn status_view(state: &GooseState, file: &backend::BackendsFile) -> BackendStatusView {
    BackendStatusView {
        generation: state
            .backend_generation
            .load(std::sync::atomic::Ordering::SeqCst),
        active_id: file.active_id.clone(),
        kind: backend::active_kind(file).to_string(),
    }
}

fn emit_changed(app: &tauri::AppHandle, status: &BackendStatusView) {
    if let Err(error) = app.emit(BACKEND_CHANGED_EVENT, status) {
        crate::log_warn!("backend", "failed to emit {BACKEND_CHANGED_EVENT}: {error}");
    }
}

/// The runtime identity of the active backend. Any change invalidates a
/// reconnect that started against the previous one.
fn effective_backend(file: &backend::BackendsFile) -> (String, Option<backend::BackendTransport>) {
    // The bundled sidecar has no profile entry, and an unknown id falls back to
    // it, so both resolve to "no transport".
    let transport = if file.active_id == backend::BUNDLED_ID {
        None
    } else {
        file.profiles
            .iter()
            .find(|profile| profile.id == file.active_id)
            .map(|profile| profile.transport.clone())
    };
    (file.active_id.clone(), transport)
}

/// Every mutation reads the whole file and writes it back, so two invokes racing
/// would lose one of the two edits; serialize them in this process (the same
/// pattern the workspace-trust registry uses).
static BACKENDS_MUTATE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Applies `edit` to the file on disk under the mutation lock and hands back what
/// was written plus whether the effective backend changed (see
/// [`effective_backend`]). Both identities are taken inside the lock, so the flag
/// can never describe a state another mutation already replaced; the lock is
/// released before the caller emits, so a webview listener can never block the
/// next mutation.
fn mutate_backends(
    edit: impl FnOnce(&mut backend::BackendsFile) -> Result<(), String>,
) -> Result<(backend::BackendsFile, bool), String> {
    let _guard = BACKENDS_MUTATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let root = crate::data_root()?;
    let mut file = backend::load(&root)?;
    let before = effective_backend(&file);
    edit(&mut file)?;
    let changed = before != effective_backend(&file);
    backend::save(&root, &file)?;
    Ok((file, changed))
}

/// Reads the profile file from disk on every call: the file stays the single
/// source of truth, so an external edit is picked up without a cached copy.
#[tauri::command]
pub fn backend_list() -> Result<BackendListView, String> {
    Ok(list_view(load_backends()?))
}

/// Validates, then replaces the profile with the same id or appends it. Nothing
/// in memory is updated before the file is written, so a rejected profile leaves
/// both the file and the running backend untouched.
///
/// Saving a new transport for the *active* profile changes the effective backend,
/// so it bumps `backend_generation` before the event: a reconnect still in flight
/// against the replaced transport is dropped instead of applied.
#[tauri::command]
pub fn backend_save(
    profile: backend::BackendProfile,
    app: tauri::AppHandle,
    state: State<'_, GooseState>,
) -> Result<BackendListView, String> {
    let (file, changed) = mutate_backends(|file| backend::upsert_profile(file, profile))?;
    if changed {
        state
            .backend_generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    emit_changed(&app, &status_view(&state, &file));
    Ok(list_view(file))
}

/// Deleting the active profile falls back to the bundled backend inside
/// [`backend::delete_profile`]; the event tells the UI to rebuild.
///
/// That fallback changes the effective backend, so it bumps `backend_generation`
/// before the event, exactly like a select: a reconnect that started against the
/// deleted backend must not be applied to the bundled one.
#[tauri::command]
pub fn backend_delete(
    id: String,
    app: tauri::AppHandle,
    state: State<'_, GooseState>,
) -> Result<BackendListView, String> {
    let (file, changed) = mutate_backends(|file| backend::delete_profile(file, &id))?;
    if changed {
        state
            .backend_generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    emit_changed(&app, &status_view(&state, &file));
    Ok(list_view(file))
}

/// Persists the new `active_id`, bumps `backend_generation` and emits
/// `backend://changed`.
///
/// It deliberately starts and stops nothing: the safe switch (confirmation,
/// stopping the old upstream, terminating the child, creating the new bridge
/// upstream) lands in EB T009, so until then a select only records the intent.
/// The bump here stays unconditional, and T009 owns the switch itself: it must
/// keep exactly one bump on this path and not add a second one for the same
/// switch.
#[tauri::command]
pub fn backend_select(
    id: String,
    app: tauri::AppHandle,
    state: State<'_, GooseState>,
) -> Result<BackendListView, String> {
    // The `changed` flag is ignored on purpose: a select always bumps.
    let (file, _) = mutate_backends(|file| backend::select_profile(file, &id))?;
    state
        .backend_generation
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    emit_changed(&app, &status_view(&state, &file));
    Ok(list_view(file))
}

#[tauri::command]
pub fn backend_status(state: State<'_, GooseState>) -> Result<BackendStatusView, String> {
    let file = load_backends()?;
    Ok(status_view(&state, &file))
}

/// Static validation only (FR-012): it never spawns, dials or reads a secret, so
/// it is safe to run before the user has confirmed anything. A live connection
/// test is EB T018.
#[tauri::command]
pub fn backend_test(profile: backend::BackendProfile) -> BackendTestView {
    let problems = backend::validate_profile(&profile);
    let resolved = if problems.is_empty() {
        Some(backend::resolved_description(&profile))
    } else {
        None
    };
    BackendTestView {
        ok: problems.is_empty(),
        problems,
        resolved,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{BackendProfile, BackendTransport};
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-bootstrap-{}-{}-{name}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn system32(name: &str) -> PathBuf {
        PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string()))
            .join("System32")
            .join(name)
    }

    fn profile(id: &str, transport: BackendTransport) -> BackendProfile {
        BackendProfile {
            id: id.to_string(),
            name: "测试后端".to_string(),
            transport,
            trusted_hash: None,
        }
    }

    /// The command's arguments would create a marker file if anything spawned it,
    /// so the marker's absence is real evidence that `backend_test` only looked
    /// at the profile.
    #[test]
    fn backend_test_is_static_and_spawns_nothing() {
        let root = temp_root("static");
        let marker = root.join("spawned.txt");
        let report = backend_test(profile(
            "static",
            BackendTransport::Stdio {
                command: system32("cmd.exe").to_string_lossy().into_owned(),
                args: vec![
                    "/d".to_string(),
                    "/c".to_string(),
                    format!("echo ran> {}", marker.display()),
                ],
                cwd: root.to_string_lossy().into_owned(),
                env_names: vec!["GOOSE_MODE".to_string()],
            },
        ));

        assert!(report.ok, "{:?}", report.problems);
        assert!(report.problems.is_empty(), "{:?}", report.problems);
        let resolved = report.resolved.expect("a valid profile is resolved");
        assert!(
            resolved.to_lowercase().ends_with("cmd.exe"),
            "the command was not resolved: {resolved}"
        );
        assert!(
            PathBuf::from(&resolved).is_absolute(),
            "the resolved command must be absolute: {resolved}"
        );
        assert!(
            !marker.exists(),
            "backend_test spawned the profile command: {} appeared",
            marker.display()
        );

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn backend_test_reports_problems_and_no_resolved_target() {
        let report = backend_test(profile(
            "Broken Id",
            BackendTransport::Stdio {
                command: "   ".to_string(),
                args: Vec::new(),
                cwd: String::new(),
                env_names: Vec::new(),
            },
        ));

        assert!(!report.ok);
        assert!(!report.problems.is_empty());
        assert!(report.resolved.is_none());
    }

    /// A token pasted into the profile must never come back through the view.
    #[test]
    fn backend_test_never_echoes_a_token() {
        let report = backend_test(profile(
            "remote",
            BackendTransport::WebSocket {
                url: "wss://agent.example.com/acp?token=supersecretvalue".to_string(),
                token_ref: Some("supersecretvalue".to_string()),
            },
        ));

        assert!(!report.ok);
        assert!(
            report.resolved.is_none(),
            "an invalid profile must not be resolved"
        );
        for problem in &report.problems {
            assert!(!problem.contains("supersecretvalue"), "{problem}");
        }
    }

    // ---- EB T007 fix round 1: the effective backend identity ----------------

    fn backends_file(active_id: &str, profiles: Vec<BackendProfile>) -> backend::BackendsFile {
        backend::BackendsFile {
            version: backend::BACKENDS_VERSION,
            active_id: active_id.to_string(),
            profiles,
        }
    }

    fn stdio(command: &str) -> BackendTransport {
        BackendTransport::Stdio {
            command: command.to_string(),
            args: vec!["acp".to_string()],
            cwd: "C:\\work".to_string(),
            env_names: Vec::new(),
        }
    }

    #[test]
    fn deleting_the_active_profile_changes_the_effective_backend() {
        let mut file = backends_file(
            "local",
            vec![
                profile("local", stdio("goose.exe")),
                profile("other", stdio("other.exe")),
            ],
        );
        assert_eq!(
            effective_backend(&file),
            ("local".to_string(), Some(stdio("goose.exe")))
        );

        backend::delete_profile(&mut file, "local").unwrap();

        assert_eq!(
            effective_backend(&file),
            (backend::BUNDLED_ID.to_string(), None)
        );
    }

    #[test]
    fn deleting_another_profile_keeps_the_effective_backend() {
        let mut file = backends_file(
            "local",
            vec![
                profile("local", stdio("goose.exe")),
                profile("other", stdio("other.exe")),
            ],
        );
        let before = effective_backend(&file);

        backend::delete_profile(&mut file, "other").unwrap();

        assert_eq!(effective_backend(&file), before);
    }

    #[test]
    fn saving_the_active_profile_with_a_new_transport_changes_the_effective_backend() {
        let mut file = backends_file("local", vec![profile("local", stdio("goose.exe"))]);
        let before = effective_backend(&file);

        backend::upsert_profile(&mut file, profile("local", stdio("goose2.exe"))).unwrap();
        assert_ne!(effective_backend(&file), before);

        // Re-saving the transport the profile already has changes nothing.
        let current = effective_backend(&file);
        backend::upsert_profile(&mut file, profile("local", stdio("goose2.exe"))).unwrap();
        assert_eq!(effective_backend(&file), current);
    }

    #[test]
    fn saving_a_non_active_profile_keeps_the_effective_backend() {
        let mut file = backends_file("local", vec![profile("local", stdio("goose.exe"))]);
        let before = effective_backend(&file);

        backend::upsert_profile(&mut file, profile("other", stdio("other.exe"))).unwrap();
        assert_eq!(effective_backend(&file), before);

        // Neither the bundled id nor an unknown one carries a transport.
        file.active_id = backend::BUNDLED_ID.to_string();
        assert_eq!(
            effective_backend(&file),
            (backend::BUNDLED_ID.to_string(), None)
        );
        file.active_id = "ghost".to_string();
        assert_eq!(effective_backend(&file), ("ghost".to_string(), None));
    }
}
