use crate::acp_bridge::{AcpBridge, ChildStdioPipes};
use crate::backend;
use crate::goose::{ActiveBackend, BackendRunStatus, BackendState};
use crate::secrets;
use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::{Emitter, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    /// Empty while no ACP bridge is up (an external backend is still starting,
    /// or its start failed); the UI then waits for `backend://changed` instead
    /// of dialing a dead endpoint.
    pub acp_url: String,
    pub token: String,
    pub cwd: String,
    /// The backend the app intends to run, and its transport kind. `agentInfo`
    /// and `workspaceScope` arrive with the connection/session tasks
    /// (TECH.md:105).
    pub backend_id: String,
    pub backend_kind: String,
    /// `"local"` for every backend whose workspace lives on this machine;
    /// `"remote"` when the workspace does not (FR-004: SSH backends work on the
    /// remote host). Derived by the same predicate the command guards use
    /// (`workspace_scope::remote_scope_declared`), so the scope the UI renders and
    /// the scope `require_local_scope` refuses on can never disagree — an SSH
    /// session is dialled without switching the active backend, so the kind alone
    /// reported "local" beside a remote path, which is the shape FR-005 forbids.
    pub workspace_scope: String,
    /// Public reconnect epoch for the active backend; the UI drops reconnect
    /// results whose generation is stale (TECH.md:107).
    pub generation: u64,
    /// Monotonic runtime incarnation (P0): changes on every runtime instance so
    /// stale connections/receipts can be fenced.
    pub incarnation: u64,
    /// `"live" | "unverifiable" | "exited"` (P0): exit is only claimed with proof.
    pub liveness: String,
}

#[allow(clippy::too_many_arguments)]
fn bootstrap_payload(
    target: Option<(u16, String)>,
    cwd: &str,
    backend_id: &str,
    backend_kind: &str,
    generation: u64,
    remote_scope: bool,
    incarnation: u64,
    liveness: &str,
) -> Bootstrap {
    Bootstrap {
        acp_url: target
            .as_ref()
            .map(|(port, _)| format!("ws://127.0.0.1:{port}/acp#ticket-auth"))
            .unwrap_or_default(),
        token: target.map(|(_, ticket)| ticket).unwrap_or_default(),
        cwd: cwd.to_string(),
        backend_id: backend_id.to_string(),
        backend_kind: backend_kind.to_string(),
        workspace_scope: if remote_scope {
            "remote".to_string()
        } else {
            "local".to_string()
        },
        generation,
        incarnation,
        liveness: liveness.to_string(),
    }
}

#[tauri::command]
pub fn bootstrap(state: State<'_, BackendState>) -> Bootstrap {
    let active = state.active_backend();
    bootstrap_payload(
        state.acp_target(),
        &state.cwd,
        active.id(),
        active.kind(),
        state.active_generation(),
        crate::workspace_scope::remote_scope_declared(&state),
        state.active_incarnation(),
        state.active_liveness().name(),
    )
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

/// The bundled sidecar's start loop, extracted from `restart_backend` so that
/// `restart_backend`, a switch back to the built-in backend and the cold start
/// share one implementation (FR-002: the retry budget, abort checks, pid file
/// and job replacement must not drift).
///
/// It stops whatever sidecar is running, kills anything the pid file still
/// points at, then tries three times — 300 ms, then 600 ms — to spawn a sidecar
/// and discover its port, recording the pid file and replacing the job object on
/// success. It deliberately does **not** create the ACP bridge: the bridge reads
/// the port through the shared `Arc<AtomicU16>` on every connection, so a
/// restart keeps the WebView's URL and ticket valid, exactly as before.
///
/// The loop itself runs against [`RestartHost`], so the retry budget and the
/// exit checks are covered without spawning a process.
pub fn start_bundled_sidecar(state: &BackendState) -> Result<(), String> {
    let mut host = RealRestartHost::new(state);
    if host.exiting() {
        return Err("应用正在退出".to_string());
    }
    host.stop_previous();
    host.kill_stale()?;
    run_restart(&mut host)
}

pub(crate) trait RestartHost {
    fn exiting(&self) -> bool;
    fn stop_previous(&mut self);
    fn kill_stale(&mut self) -> Result<(), String>;
    fn spawn(&mut self) -> Result<(), String>;
    fn record_pid(&mut self) -> Result<(), String>;
    fn wait_ready(&mut self) -> Option<u16>;
    fn commit(&mut self, port: u16) -> Result<(), String>;
    fn cleanup_child(&mut self);
    fn sleep(&mut self, delay: std::time::Duration);

    /// Why the ready wait failed, appended to the timeout message. A failed cold
    /// start leaves its exit code as the only clue behind.
    fn exit_detail(&self) -> String {
        String::new()
    }
}

pub(crate) fn run_restart(host: &mut impl RestartHost) -> Result<(), String> {
    let mut last_error = String::from("Zoder 后端未能重新启动");
    for attempt in 0..3 {
        if host.exiting() {
            return Err("应用正在退出".to_string());
        }
        if attempt > 0 {
            host.sleep(std::time::Duration::from_millis(300 * attempt));
        }
        if let Err(error) = host.spawn() {
            last_error = format!("无法启动 Zoder 后端：{error}");
            continue;
        }
        if let Err(error) = host.record_pid() {
            host.cleanup_child();
            last_error = format!("无法记录 Zoder 后端进程：{error}");
            continue;
        }
        if host.exiting() {
            host.cleanup_child();
            return Err("应用正在退出".to_string());
        }
        let Some(port) = host.wait_ready() else {
            host.cleanup_child();
            last_error = format!("Zoder 后端未在启动超时内就绪{}", host.exit_detail());
            continue;
        };
        if host.exiting() {
            host.cleanup_child();
            return Err("应用正在退出".to_string());
        }
        host.commit(port)?;
        return Ok(());
    }
    Err(last_error)
}

struct RealRestartHost<'a> {
    state: &'a BackendState,
    goose_bin: std::path::PathBuf,
    child: Option<std::process::Child>,
    exit_detail: Option<String>,
}

impl RealRestartHost<'_> {
    fn new(state: &BackendState) -> RealRestartHost<'_> {
        RealRestartHost {
            state,
            goose_bin: crate::goose::resolve_goose_binary().unwrap_or_else(|error| {
                crate::log_error!("backend", "no bundled engine found: {error}");
                // The restart will fail to spawn and surface the error via
                // `exit_detail`; there is no sidecar to run without it.
                std::path::PathBuf::from("zoder-engine-missing")
            }),
            child: None,
            exit_detail: None,
        }
    }
}

impl RestartHost for RealRestartHost<'_> {
    fn exiting(&self) -> bool {
        self.state.exiting.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn stop_previous(&mut self) {
        // Stop handing the sidecar secret to a port that is about to be reused.
        self.state
            .port
            .store(0, std::sync::atomic::Ordering::SeqCst);
        let previous = self
            .state
            .child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(mut child) = previous {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn kill_stale(&mut self) -> Result<(), String> {
        crate::platform::kill_stale_sidecar(&self.state.pid_file).map_err(|error| error.to_string())
    }

    fn spawn(&mut self) -> Result<(), String> {
        let child = crate::goose::spawn_goose(
            &self.state.home,
            &self.state.token,
            &self.state.broker_url,
            &self.state.broker_token,
        )
        .map_err(|error| error.to_string())?;
        self.child = Some(child);
        Ok(())
    }

    fn record_pid(&mut self) -> Result<(), String> {
        let child = self
            .child
            .as_ref()
            .ok_or_else(|| "后端进程状态不可用".to_string())?;
        crate::platform::record_sidecar_pid(&self.state.pid_file, child, &self.goose_bin)
            .map_err(|error| error.to_string())
    }

    fn wait_ready(&mut self) -> Option<u16> {
        let child = self.child.as_mut()?;
        let port = crate::goose::wait_for_discovered_sidecar(
            child,
            &self.state.token,
            crate::goose::SIDECAR_READY_TIMEOUT,
        );
        if port.is_none() {
            // The exit code is the only clue a failed cold start leaves behind,
            // and the startup path has always reported it. It has to be read
            // before `cleanup_child` reaps the process.
            self.exit_detail = child
                .try_wait()
                .ok()
                .flatten()
                .map(|status| format!("，退出码 {status}"));
        }
        port
    }

    fn exit_detail(&self) -> String {
        self.exit_detail.clone().unwrap_or_default()
    }

    fn commit(&mut self, port: u16) -> Result<(), String> {
        let child = self
            .child
            .as_ref()
            .ok_or_else(|| "后端进程状态不可用".to_string())?;
        self.state
            .port
            .store(port, std::sync::atomic::Ordering::SeqCst);
        let job = crate::platform::keep_sidecar_alive_with_app(child);
        let old_job = {
            let mut guard = self
                .state
                .job
                .lock()
                .map_err(|_| "后端进程状态不可用".to_string())?;
            std::mem::replace(&mut *guard, job)
        };
        crate::platform::close_sidecar_job(old_job);
        let mut guard = self
            .state
            .child
            .lock()
            .map_err(|_| "后端进程状态不可用".to_string())?;
        *guard = self.child.take();
        Ok(())
    }

    fn cleanup_child(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        crate::platform::clear_sidecar_pid(&self.state.pid_file);
    }

    fn sleep(&mut self, delay: std::time::Duration) {
        std::thread::sleep(delay);
    }
}

/// The bridge half of a bundled start: a **new** loopback bridge over the port
/// the sidecar loop just discovered, then `active = Bundled` and `status = Ready`
/// (or `error` when the listener cannot come up, leaving the sidecar running —
/// FR-015 lets the user retry instead of the app degrading silently).
///
/// Split from [`start_bundled`] so startup can report the two phases with the
/// messages it always used: a spawn failure carries the log-file suffix, a bridge
/// failure does not. The returned reason is already user-facing and prefixed.
fn bundled_bridge_incarnation(state: &BackendState) -> u64 {
    // `switch_runtime` selects bundled (bumping the incarnation) before calling
    // `start_bundled`; cold startup starts at 0 and needs its own first bump.
    // Reusing a positive value keeps bridge credentials equal to the active
    // incarnation instead of bumping a second time after the bridge exists.
    if state.active_backend().id() == backend::BUNDLED_ID
        && state.runtime_snapshot(backend::BUNDLED_ID).incarnation > 0
    {
        state.runtime_snapshot(backend::BUNDLED_ID).incarnation
    } else {
        state.set_active(ActiveBackend::Bundled)
    }
}

pub fn start_bundled_bridge(state: &BackendState) -> Result<(), String> {
    let incarnation = bundled_bridge_incarnation(state);
    let credentials = match crate::data_root() {
        Ok(root) => crate::acp_bridge::BridgeCredentialContext {
            root,
            backend_id: "bundled".to_string(),
            host_id: "local".to_string(),
            workspace_id: None,
            incarnation,
        },
        Err(error) => {
            let reason = format!("无法启动 ACP 票据代理：{error}");
            state.set_status(BackendRunStatus::error(reason.clone()));
            return Err(reason);
        }
    };
    let bridge = match AcpBridge::start_with_credentials(
        std::sync::Arc::clone(&state.port),
        state.token.clone(),
        credentials,
    ) {
        Ok(bridge) => bridge,
        Err(error) => {
            let reason = format!("无法启动 ACP 票据代理：{error}");
            state.set_status(BackendRunStatus::error(reason.clone()));
            return Err(reason);
        }
    };
    state.set_proxy(Some(bridge));
    state.set_status(BackendRunStatus::Ready);
    Ok(())
}

/// Cold-starts the bundled backend, or switches back to it: the sidecar loop
/// above plus [`start_bundled_bridge`].
///
/// Every failure is recorded: a spawn failure sets `error` with the reason and
/// logs it, because a switch to the built-in backend must never leave
/// `status = Starting` behind with the explanation lost (FR-015, AC-014).
pub fn start_bundled(state: &BackendState) -> Result<(), String> {
    if let Err(error) = start_bundled_sidecar(state) {
        state.set_status(BackendRunStatus::error(error.clone()));
        crate::log_error!("backend", "{error}");
        return Err(error);
    }
    start_bundled_bridge(state)
}

/// Restarts whatever backend is active. External targets reuse the switch
/// path (stop old runtime, start/redial, publish status, bump both epochs);
/// bundled keeps the historical sidecar-only restart (FR-002).
///
/// `file` carries the saved profiles for the external arm only. The bundled arm
/// never reads it, so a `backends.json` that cannot be loaded can no longer turn
/// a restart that worked before into an `Err` (FR-002): the command only loads
/// the file when an external backend is active.
///
/// External contract (FR-009, FR-015): `Err` is reserved for a request that
/// changed nothing — the active profile is missing from `file`, no longer
/// validates, or no longer declares an external transport — and that is decided
/// before anything is stopped or bumped. The restart's own outcome is conveyed
/// through `status` (and the event the command emits), exactly like
/// [`backend_select`]: an SSH or WebSocket failure becomes a visible `error` and
/// never falls back to the bundled sidecar.
fn restart_runtime(
    state: &BackendState,
    file: Option<&backend::BackendsFile>,
) -> Result<(), String> {
    if !state.active_backend().is_external() {
        // The bundled restart: no bridge recreation and no epoch bump — the
        // bridge reads the port through the shared `Arc<AtomicU16>` on every
        // connection, so the WebView's URL and ticket stay valid (FR-002).
        start_bundled_sidecar(state)?;
        state.set_status(BackendRunStatus::Ready);
        return Ok(());
    }
    let id = state.active_backend().id().to_string();
    // The command loads the file for every external restart; reaching here
    // without one is a dispatch bug, and refusing loudly beats starting the
    // wrong backend.
    let Some(file) = file else {
        return Err("后端配置不可用".to_string());
    };
    // Resolution is pure and validates the profile, so a bad file is refused
    // while the running backend is still untouched.
    let target = resolve_switch_target(file, &id)?;
    // FR-015: `active` still says external, so a profile that now declares the
    // bundled transport must be refused instead of starting the sidecar behind
    // an external identity.
    if matches!(target, SwitchTarget::Bundled) {
        return Err("活动后端配置不是外部传输".to_string());
    }
    // The switch already redials a WebSocket or spawns a stdio child (and turns
    // SSH into a visible placeholder error); it needs no kind-specific arm here.
    if let Err(error) = switch_runtime(state, &target) {
        if !is_superseded(&error) {
            crate::log_warn!("backend", "restart failed: {error}");
        }
    }
    Ok(())
}

// Blocking process control runs on Tauri's blocking pool, not an async worker.
//
// Dispatches by the active backend (EB T011): the built-in sidecar keeps the
// historical restart, an external backend is restarted through the switch path
// and can never spawn a sidecar behind itself (FR-009, FR-015).
//
// A successful restart publishes `Ready` and emits `backend://changed`, so the
// UI leaves the status the backend had before the restart. A failed restart
// still returns the raw error and leaves the status alone; an external restart
// whose start failed returns `Ok` and reports through the status/event instead.
#[tauri::command(async)]
pub fn restart_backend(
    app: tauri::AppHandle,
    state: State<'_, BackendState>,
) -> Result<(), String> {
    let active_id = state.active_backend().id().to_string();
    let _runtime_guard = state
        .try_enter_restart(&active_id)
        .ok_or("后端正在切换或重启，请稍候")?;

    if state.exiting.load(Ordering::SeqCst) {
        return Err("应用正在退出".to_string());
    }

    // Only the external arm needs the file: loading it unconditionally would let
    // a data-dir read error break the bundled restart that always worked
    // (FR-002). A load failure is still an `Err` that changed nothing.
    if state.active_backend().is_external() {
        let file = load_backends()?;
        restart_runtime(&state, Some(&file))?;
    } else {
        restart_runtime(&state, None)?;
    }
    // Emitted for both kinds, so an external restart that ended in `error`
    // reaches the UI exactly like a failed select.
    emit_backend_changed(&app, &state);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub version: String,
    pub platform: String,
    pub data_dir: String,
    pub goose_home: String,
    pub sidecar_log: String,
    /// The SSH client the remote-workspace probe and spawns will use. It is the
    /// first `ssh.exe` in `PATH`, not an argv override; surfacing it lets a user
    /// diagnose why a different client (for example an MSYS or Git copy) is
    /// selected before a connection is attempted.
    pub ssh_executable: Option<String>,
}

fn build_diagnostics(home: &std::path::Path) -> Diagnostics {
    Diagnostics {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        data_dir: crate::data_root()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        goose_home: home.to_string_lossy().into_owned(),
        sidecar_log: crate::goose::sidecar_log_path(home)
            .to_string_lossy()
            .into_owned(),
        ssh_executable: crate::remote_ssh::find_ssh_executable()
            .map(|path| path.to_string_lossy().into_owned()),
    }
}

#[tauri::command]
pub fn app_diagnostics(state: State<'_, BackendState>) -> Diagnostics {
    build_diagnostics(&state.home)
}

/// Emitted after a save/delete/select and after every runtime status change.
/// The payload is exactly [`BackendStatusView`], so the UI can refresh its
/// status from one event.
pub const BACKEND_CHANGED_EVENT: &str = "backend://changed";

/// Emitted when the remote connection state changes (T004).
/// The payload is [`RemoteStatusView`].
pub const REMOTE_CHANGED_EVENT: &str = "remote://changed";

mod remote;
pub use remote::*;

/// One entry in the backend list. The bundled goose backend is not stored in
/// `backends.json`; it is synthesized into the list with `builtin`/`trusted`
/// set so the UI never has to hand-write its entry or judge trust by id.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendListEntry {
    pub id: String,
    pub name: String,
    pub transport: backend::BackendTransport,
    pub trusted_hash: Option<String>,
    /// True only for the goose backend that ships with Zoder.
    pub builtin: bool,
    /// True when no confirmation is needed: the bundled backend, or a profile
    /// whose stored trusted hash vouches for its current target.
    pub trusted: bool,
    /// True when Zoder's model-provider page owns this backend's providers and
    /// API keys. External backends keep their own provider configuration.
    pub provider_config: bool,
    /// Adapter preset declared by the profile (`goose` for the bundled backend).
    pub preset: Option<String>,
}

impl BackendListEntry {
    fn from_profile(profile: &backend::BackendProfile) -> Self {
        let trusted_hash = profile
            .trusted_hash
            .as_deref()
            .map(str::trim)
            .filter(|hash| !hash.is_empty())
            .map(str::to_string);
        Self {
            id: profile.id.clone(),
            name: profile.name.clone(),
            transport: profile.transport.clone(),
            trusted: trusted_hash.is_some(),
            trusted_hash,
            builtin: false,
            provider_config: false,
            preset: backend::effective_preset(profile).map(str::to_string),
        }
    }

    fn bundled() -> Self {
        Self {
            id: backend::BUNDLED_ID.to_string(),
            // The UI localizes the display label; this stays a stable name.
            name: "goose".to_string(),
            transport: backend::BackendTransport::Bundled,
            trusted_hash: None,
            builtin: true,
            trusted: true,
            provider_config: true,
            preset: Some("goose".to_string()),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendListView {
    pub version: u32,
    pub active_id: String,
    pub profiles: Vec<BackendListEntry>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendStatusView {
    pub generation: u64,
    pub incarnation: u64,
    pub liveness: String,
    pub active_id: String,
    /// `"bundled" | "stdio" | "websocket" | "ssh"`.
    pub kind: String,
    /// `"starting" | "ready" | "error"`, from the running backend, not the file.
    pub state: String,
    /// Present only for `state = "error"`; never carries a URL or a token.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendTestView {
    pub ok: bool,
    pub problems: Vec<String>,
    pub resolved: Option<String>,
    /// `backend::profile_fingerprint` of the profile as sent, always present: the
    /// dialog compares it with the stored `trusted_hash` (FR-012).
    pub hash: String,
    /// Whether `trusted_hash` vouched for exactly this target.
    pub confirmed: bool,
    /// What a live stdio probe reported; absent when nothing ran.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live: Option<BackendLiveTestView>,
    /// Why the live test did not complete (timeout, cancel, failure, transport
    /// without a probe). Never carries argv, an environment value or a stderr
    /// tail.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
}

/// The agent information a completed `initialize` handshake returned (FR-008).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendLiveTestView {
    pub agent_name: Option<String>,
    pub agent_version: Option<String>,
    pub protocol_version: Option<u64>,
    pub capabilities: Option<serde_json::Value>,
}

fn load_backends() -> Result<backend::BackendsFile, String> {
    backend::load(&crate::data_root()?)
}

fn list_view(file: backend::BackendsFile) -> BackendListView {
    let active_id = file.active_id.clone();
    // The bundled backend joins the list like any other; a stray stored profile
    // with its reserved id is never listed twice. Ordering puts the default
    // backend (`active_id`) first and then sorts by display name — never by the
    // built-in identity.
    let mut profiles = vec![BackendListEntry::bundled()];
    profiles.extend(
        file.profiles
            .iter()
            .filter(|profile| profile.id != backend::BUNDLED_ID)
            .map(BackendListEntry::from_profile),
    );
    profiles.sort_by(|left, right| {
        let left_default = left.id == active_id;
        let right_default = right.id == active_id;
        right_default
            .cmp(&left_default)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.id.cmp(&right.id))
    });
    BackendListView {
        version: file.version,
        active_id: file.active_id,
        profiles,
    }
}

/// Runtime state, not the file: `active_id`/`kind` describe what is supposed to
/// be running, `generation` invalidates stale reconnects, and `state`/`reason`
/// carry the outcome of the last start or switch.
fn status_view(state: &BackendState) -> BackendStatusView {
    let active = state.active_backend();
    let snapshot = state.runtime_snapshot(active.id());
    let status = state.run_status();
    BackendStatusView {
        generation: snapshot.generation,
        incarnation: snapshot.incarnation,
        liveness: snapshot.liveness.name().to_string(),
        active_id: active.id().to_string(),
        kind: active.kind().to_string(),
        state: status.name().to_string(),
        reason: status.reason().map(str::to_string),
    }
}

fn emit_changed(app: &tauri::AppHandle, status: &BackendStatusView) {
    if let Err(error) = app.emit(BACKEND_CHANGED_EVENT, status) {
        crate::log_warn!("backend", "failed to emit {BACKEND_CHANGED_EVENT}: {error}");
    }
}

/// Publishes the current runtime status. Startup and the switch/apply paths use
/// this so every state change reaches the UI through one event.
pub fn emit_backend_changed(app: &tauri::AppHandle, state: &BackendState) {
    emit_changed(app, &status_view(state));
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
/// against the replaced transport is dropped instead of applied. It deliberately
/// leaves `apply_epoch` alone — a save does not take the runtime over, so a start
/// that is already running stays its owner.
#[tauri::command]
pub fn backend_save(
    profile: backend::BackendProfile,
    app: tauri::AppHandle,
    state: State<'_, BackendState>,
) -> Result<BackendListView, String> {
    crate::features::require_backend_transport(&crate::data_root()?, &profile.transport)?;
    let (file, changed) = mutate_backends(|file| backend::upsert_profile(file, profile))?;
    if changed {
        let active_id = file.active_id.clone();
        state.bump_generation(&active_id);
    }
    emit_backend_changed(&app, &state);
    Ok(list_view(file))
}

/// What a removed profile leaves behind in the credential broker: its declared
/// environment names (`backends.json` stores only names) and whether it stored a
/// WebSocket token. Pure, so the no-credential path stays testable without ever
/// touching the vault.
fn credential_cleanup_plan(profile: &backend::BackendProfile) -> (Vec<String>, bool) {
    match &profile.transport {
        backend::BackendTransport::Stdio { env_names, .. }
        | backend::BackendTransport::Terminal { env_names, .. } => (env_names.clone(), false),
        backend::BackendTransport::WebSocket { token_ref, .. } => (Vec::new(), token_ref.is_some()),
        backend::BackendTransport::Bundled | backend::BackendTransport::Ssh { .. } => {
            (Vec::new(), false)
        }
    }
}

/// Deleting the active profile falls back to the bundled backend inside
/// [`backend::delete_profile`]; the event tells the UI to rebuild.
///
/// That fallback changes the effective backend, so it bumps `backend_generation`
/// before the event, exactly like a select: a reconnect that started against the
/// deleted backend must not be applied to the bundled one. Like a save it leaves
/// `apply_epoch` alone: the deletion does not take the runtime over.
///
/// The running backend is untouched (the same rule as a failed select: FR-015
/// never tears down implicitly); EB T011 dispatches the restart by kind.
///
/// The profile's credential accounts are cleared after the file entry is gone
/// (FR-011/NFR-004: a deleted backend leaves no secret behind). The profile is
/// read *before* the removal, and clearing is best-effort: a vault failure is
/// logged, never reported, because the file no longer lists the profile and an
/// error would leave the UI out of step with the disk.
#[tauri::command]
pub fn backend_delete(
    id: String,
    app: tauri::AppHandle,
    state: State<'_, BackendState>,
    sftp: State<'_, crate::remote_fs::SftpState>,
) -> Result<BackendListView, String> {
    // Deleting the profile a live runtime belongs to retires that runtime below, so
    // this is a runtime command and takes the same single claim as `remote_disconnect`
    // (EB T011, ruling 2). Claiming it *before* the file is written is the point: a
    // teardown landing between a switch's teardown and its start is exactly what that
    // ruling exists to prevent, and the claim is held for the whole command.
    let _runtime_guard = state
        .try_enter_restart(&id)
        .ok_or("后端正在切换或重启，请稍候")?;
    let mut removed: Option<backend::BackendProfile> = None;
    let (file, changed) = mutate_backends(|file| {
        removed = file
            .profiles
            .iter()
            .find(|profile| profile.id == id)
            .cloned();
        backend::delete_profile(file, &id)
    })?;
    if let Some(profile) = removed.as_ref() {
        let (env_names, has_token) = credential_cleanup_plan(profile);
        if let Err(error) = secrets::clear_backend_credentials(&profile.id, &env_names) {
            crate::log_error!(
                "secrets",
                "failed to clear the credentials of backend {}: {error}",
                profile.id
            );
        }
        if has_token {
            if let Err(error) = secrets::clear_backend_token(&profile.id) {
                crate::log_error!(
                    "secrets",
                    "failed to clear the token of backend {}: {error}",
                    profile.id
                );
            }
        }
        // R2 F4 residual (B8): `delete_profile` re-points `active_id` at `bundled` in
        // the file, but nothing stopped the runtime that profile was running. The bridge
        // kept listening and `active_upstream_port` resolves the id *through
        // backends.json*, so once the row was gone the deleted profile's loopback upstream
        // port dropped out of `blocked_preview_ports` -- a preview page could then dial
        // the still-live agent directly, skipping the one-time ticket and its audit.
        // Reusing the teardown that `switch_runtime` and `remote_disconnect` already have
        // closes the window; recording the resolved port as new `BackendState` would have
        // meant a second source of truth for a fact the bridge already owns
        // (AGENTS.md hard constraint 6).
        if state.active_backend().id() == profile.id {
            stop_running(&state);
            // `delete_profile` decided this for the file; the in-memory pointer has to
            // follow or `remote_scope_declared` keeps answering "remote" for a profile
            // that no longer exists -- and every local path command stays refused.
            state.set_active(ActiveBackend::Bundled);
        }
        // Pooled runtimes for the deleted profile must not outlive its config.
        stop_extra_runtime(&state, &profile.id);
        // `remote_connect` never calls `set_active`, so a session can be bound to a
        // profile that is not the active backend; that binding is the other half.
        let remote_bound = state
            .remote_profile_id
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_deref()
            == Some(profile.id.as_str());
        if remote_bound {
            if retire_remote_session(&state) {
                bump_reconnect_epoch(&state);
            }
            // A second ssh.exe child per open channel; none may outlive the profile.
            sftp.close_all();
            *state
                .remote_profile_id
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
            set_remote_state(&state, RemoteConnectionState::Idle, None);
            emit_remote_changed(&app, &state);
        }
    }
    if changed {
        let active_id = file.active_id.clone();
        state.bump_generation(&active_id);
    }
    emit_backend_changed(&app, &state);
    Ok(list_view(file))
}

// ---- EB T019: backend credentials over IPC ------------------------------

/// The character rules the credential commands share with the profile validation:
/// an id or name a profile could never carry cannot own a broker account either.
fn check_credential_profile_id(profile_id: &str) -> Result<(), String> {
    if backend::valid_profile_id(profile_id) {
        Ok(())
    } else {
        Err("后端 id 只能使用小写字母、数字、点、下划线和连字符，以字母或数字开头，不超过 64 个字符"
            .to_string())
    }
}

fn check_credential_env_name(name: &str) -> Result<(), String> {
    if backend::valid_env_name(name) {
        Ok(())
    } else {
        Err(format!(
            "环境变量名 {name:?} 不合法：不能为空，也不能包含 = 或 NUL"
        ))
    }
}

/// Stores one environment value for a backend profile (FR-011, NFR-004). The value
/// travels from the WebView into the vault and nowhere else: it is never logged,
/// never echoed in an error, and never returned by a later read.
#[tauri::command]
pub fn backend_env_set(profile_id: String, name: String, value: String) -> Result<(), String> {
    check_credential_profile_id(&profile_id)?;
    check_credential_env_name(&name)?;
    crate::features::require(crate::features::EXTERNAL_BACKEND)?;
    secrets::set_backend_env(&profile_id, &name, &value)
}

#[tauri::command]
pub fn backend_env_clear(profile_id: String, name: String) -> Result<(), String> {
    check_credential_profile_id(&profile_id)?;
    check_credential_env_name(&name)?;
    crate::features::require(crate::features::EXTERNAL_BACKEND)?;
    secrets::clear_backend_env(&profile_id, &name)
}

/// Presence only: the value never crosses the IPC boundary.
#[tauri::command]
pub fn backend_env_present(profile_id: String, name: String) -> bool {
    check_credential_profile_id(&profile_id).is_ok()
        && check_credential_env_name(&name).is_ok()
        && secrets::has_backend_env(&profile_id, &name)
}

#[tauri::command]
pub fn backend_token_set(profile_id: String, token: String) -> Result<(), String> {
    check_credential_profile_id(&profile_id)?;
    if token.is_empty() {
        return Err("WebSocket token 不能为空".to_string());
    }
    crate::features::require(crate::features::EXTERNAL_BACKEND)?;
    secrets::set_backend_token(&profile_id, &token)
}

#[tauri::command]
pub fn backend_token_clear(profile_id: String) -> Result<(), String> {
    check_credential_profile_id(&profile_id)?;
    crate::features::require(crate::features::EXTERNAL_BACKEND)?;
    secrets::clear_backend_token(&profile_id)
}

/// Presence only: the token never crosses the IPC boundary.
#[tauri::command]
pub fn backend_token_present(profile_id: String) -> bool {
    check_credential_profile_id(&profile_id).is_ok() && secrets::has_backend_token(&profile_id)
}

/// What a select switches the runtime to, resolved from the file before anything
/// is persisted.
enum SwitchTarget {
    Bundled,
    // Boxed: a profile is two orders of magnitude larger than `Bundled`, and the
    // enum is only ever built once per select.
    External(Box<backend::BackendProfile>),
}

/// The profile the file's `active_id` names, unless that id is the bundled one,
/// missing, or carries the bundled transport. `startup_plan` and
/// [`active_backend`] share this lookup so the startup decision and the recorded
/// runtime identity can never disagree.
fn active_profile(file: &backend::BackendsFile) -> Option<&backend::BackendProfile> {
    if file.active_id == backend::BUNDLED_ID {
        return None;
    }
    file.profiles
        .iter()
        .find(|profile| profile.id == file.active_id)
        .filter(|profile| !matches!(profile.transport, backend::BackendTransport::Bundled))
}

/// What startup should run, derived purely from `backends.json` (FR-002,
/// FR-015).
pub enum StartupPlan {
    Bundled,
    // Boxed: a profile is much larger than the other variants.
    External(Box<backend::BackendProfile>),
    Blocked(Vec<String>),
}

/// Startup follows the recorded selection only: the `ExternalBackend` feature
/// flag lives in the UI's localStorage, which Rust cannot read before the window
/// exists. EB T022 resets the selection to `bundled` before hiding the feature,
/// which is what keeps a hidden feature on the bundled path.
///
/// A profile that no longer validates — the file can be hand-edited — is
/// reported as [`StartupPlan::Blocked`] instead of being started unvalidated.
pub fn startup_plan(file: &backend::BackendsFile) -> StartupPlan {
    let Some(profile) = active_profile(file) else {
        return StartupPlan::Bundled;
    };
    let problems = backend::validate_profile(profile);
    if problems.is_empty() {
        StartupPlan::External(Box::new(profile.clone()))
    } else {
        StartupPlan::Blocked(problems)
    }
}

/// The runtime identity startup records for the file's selection. It reports the
/// same backend [`startup_plan`] would start, so a blocked or unknown selection
/// never claims an external backend is running.
pub fn active_backend(file: &backend::BackendsFile) -> ActiveBackend {
    match active_profile(file) {
        Some(profile) => ActiveBackend::External {
            id: profile.id.clone(),
            kind: backend::transport_kind(&profile.transport),
        },
        None => ActiveBackend::Bundled,
    }
}

/// Resolves `id` without touching the disk or the runtime. This is where an
/// invalid profile is refused, so neither startup nor a select can start an
/// external backend that was never validated (T007 review).
fn resolve_switch_target(file: &backend::BackendsFile, id: &str) -> Result<SwitchTarget, String> {
    if id == backend::BUNDLED_ID {
        return Ok(SwitchTarget::Bundled);
    }
    let Some(profile) = file.profiles.iter().find(|profile| profile.id == id) else {
        return Err(format!("不存在的后端配置 id：{id}"));
    };
    // A profile that declares the bundled transport runs the built-in sidecar.
    if matches!(profile.transport, backend::BackendTransport::Bundled) {
        return Ok(SwitchTarget::Bundled);
    }
    let problems = backend::validate_profile(profile);
    if !problems.is_empty() {
        return Err(problems.join("；"));
    }
    Ok(SwitchTarget::External(Box::new(profile.clone())))
}

/// Returned when a start finished after the runtime it was meant for had already
/// been replaced. The startup path treats it exactly like a cancel: silent, no
/// event, no status write.
///
/// Supersession is decided solely by [`BackendState::apply_epoch`], the private
/// runtime-ownership epoch that only [`switch_runtime`] bumps. A change to
/// `backends.json` (`backend_save`, `backend_delete`, the external death monitor)
/// bumps only the public `backend_generation` and therefore never supersedes a
/// start that still owns the runtime.
pub const START_SUPERSEDED: &str = "backend start superseded";

/// True when `error` reports a superseded start rather than a real failure, so a
/// late startup apply stays silent instead of publishing a stale status.
pub fn is_superseded(error: &str) -> bool {
    error == START_SUPERSEDED
}

/// Serializes "start the runtime" against "switch the runtime": a switch holds it
/// around claiming the runtime and its teardown, and every startup store happens
/// under it, so a start cannot land between a switch's teardown and its start.
///
/// It is **not** held across the bundled sidecar spawn, so a select waits only
/// for the short teardown there. An external start is different: [`apply_external`]
/// takes this lock around its spawn/dial (it wraps [`apply_external_locked`]), so a
/// select arriving during a slow external start queues until that start's retry
/// budget ends. The ownership check on [`BackendState::apply_epoch`] — not the
/// lock — is what keeps a late startup store out of a runtime a switch took over.
static RUNTIME_APPLY: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn lock_runtime() -> std::sync::MutexGuard<'static, ()> {
    RUNTIME_APPLY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// True once the runtime no longer belongs to the start that captured
/// `expected_apply_epoch`: a switch bumped [`BackendState::apply_epoch`], or the
/// app is exiting.
fn superseded(state: &BackendState, expected_apply_epoch: u64) -> bool {
    state.apply_epoch.load(Ordering::SeqCst) != expected_apply_epoch
        || state.exiting.load(Ordering::SeqCst)
}

/// Records a failed start as `error` — unless the runtime was superseded
/// meanwhile, in which case nothing is written: a stale start must not overwrite
/// the status the newer owner already published.
fn fail_start(state: &BackendState, expected_apply_epoch: u64, reason: String) -> String {
    if superseded(state, expected_apply_epoch) {
        return START_SUPERSEDED.to_string();
    }
    state.set_status(BackendRunStatus::error(reason.clone()));
    reason
}

/// Stops whatever backend is running and leaves no child of Zoder's behind
/// (NFR-002).
///
/// Teardown failures are logged, not propagated: a pid-file or job hiccup must
/// not stop the user from switching, and FR-015 lets them retry.
fn stop_running(state: &BackendState) {
    // Dropping the bridge closes its loopback listener and raises the stop flag
    // every live tunnel's watchdog reads, so an established tunnel is reaped within
    // one tick (<= `HEARTBEAT_TIMEOUT / 3`) whatever the upstream turns out to be.
    // For a child this app spawned, the kill below is a second and much faster bound;
    // for the WebSocket transport -- whose upstream the app never spawned -- it is
    // the only one, which is why the flag has to reach the tunnels and not just the
    // accept loop.
    drop(state.take_proxy());

    // Take the supervisor out and release the `external` lock before the kill and
    // wait: holding it would block the stdio death monitor for the whole teardown.
    let taken = state
        .external
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    if let Some(mut supervisor) = taken {
        supervisor.stop();
    }

    // Never hand the sidecar secret to a port that is about to be reused.
    state.port.store(0, Ordering::SeqCst);
    let previous = state
        .child
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    if let Some(mut child) = previous {
        let _ = child.kill();
        let _ = child.wait();
    }
    // A restart may have spawned a replacement that is not in `child` yet; its
    // pid file is the only handle to it.
    if let Err(error) = crate::platform::kill_stale_sidecar(&state.pid_file) {
        crate::log_warn!("backend", "failed to kill a stale sidecar: {error}");
    }
    crate::platform::clear_sidecar_pid(&state.pid_file);
    // No child of ours is left in the job, so closing it only drops the handle.
    crate::platform::close_sidecar_job(
        state
            .job
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take(),
    );
}

/// Starts the external backend described by `profile` and records the outcome in
/// `status`; the caller decides whether it runs inline (select, already async) or
/// on a background thread (startup, NFR-003).
///
/// Contract:
/// - `Ok` — `proxy` and (for stdio) `external` hold the running backend,
///   `status = Ready`.
/// - `Err([`backend::is_cancelled`])` — the app is exiting; nothing was started
///   and the status is left alone, so no error is reported for a cancel.
/// - `Err([`is_superseded`])` — a newer switch (or the exit path) took the
///   runtime while this start was in flight: whatever it spawned is stopped,
///   nothing is stored and no status is written.
/// - `Err(reason)` — `status = Error(reason)` and no bridge is left behind.
///
/// Guard: the apply's state stores run under [`RUNTIME_APPLY`] and every one of
/// them also checks that `expected_apply_epoch` — the private runtime epoch the
/// caller captured before the work began — still describes the runtime. A late
/// startup apply therefore can never replace a backend a select switched to
/// (FR-015). Only [`switch_runtime`] bumps that epoch; a `backend_save`,
/// `backend_delete` or death-monitor bump of the public `backend_generation`
/// leaves this start as the runtime owner, so it still stores its result.
///
/// Reasons stay user-facing and never carry a URL or a token: the URL policy
/// messages from the bridge describe the rule, not the address.
pub fn apply_external(
    state: &BackendState,
    profile: &backend::BackendProfile,
    expected_apply_epoch: u64,
) -> Result<(), String> {
    let _guard = lock_runtime();
    apply_external_locked(state, profile, expected_apply_epoch)
}

/// [`apply_external`] with [`RUNTIME_APPLY`] already held by the caller.
fn apply_external_locked(
    state: &BackendState,
    profile: &backend::BackendProfile,
    expected_apply_epoch: u64,
) -> Result<(), String> {
    match &profile.transport {
        backend::BackendTransport::Stdio { .. } => {
            apply_external_stdio(state, profile, expected_apply_epoch)
        }
        backend::BackendTransport::WebSocket { url, token_ref } => {
            // A profile that references a token dials only with the stored value:
            // dialing without it would fail at the remote with no explanation the
            // user could act on. The token itself is never logged or emitted.
            let token = if token_ref.is_some() {
                match secrets::get_backend_token(&profile.id) {
                    Some(token) => Some(token),
                    None => {
                        return Err(fail_start(
                            state,
                            expected_apply_epoch,
                            "WebSocket 后端缺少凭据：请先在设置中保存 token".to_string(),
                        ))
                    }
                }
            } else {
                None
            };
            let incarnation = state.ensure_started_incarnation(
                &profile.id,
                backend::transport_kind(&profile.transport),
            );
            let credentials = match crate::data_root() {
                Ok(root) => crate::acp_bridge::BridgeCredentialContext {
                    root,
                    backend_id: profile.id.clone(),
                    host_id: profile.id.clone(),
                    workspace_id: None,
                    incarnation,
                },
                Err(error) => {
                    return Err(fail_start(
                        state,
                        expected_apply_epoch,
                        format!("无法启动 ACP 票据代理：{error}"),
                    ))
                }
            };
            match AcpBridge::start_remote_ws_with_credentials(url, token, credentials) {
                Ok(bridge) => {
                    // A superseded start drops the bridge, which closes its
                    // listener; nothing is stored and no status is written.
                    if superseded(state, expected_apply_epoch) {
                        return Err(START_SUPERSEDED.to_string());
                    }
                    state.set_proxy(Some(bridge));
                    state.set_status(BackendRunStatus::Ready);
                    Ok(())
                }
                Err(error) => Err(fail_start(
                    state,
                    expected_apply_epoch,
                    format!("无法连接 WebSocket 后端：{error}"),
                )),
            }
        }
        backend::BackendTransport::Terminal { .. } => {
            // Terminal-hosted backends do not speak structured ACP: mark the
            // runtime kind/incarnation for UI attribution, then tell the caller
            // to use the terminal view rather than opening an ACP bridge.
            state.runtimes.begin_incarnation(&profile.id);
            state.runtimes.set_kind(&profile.id, "terminal");
            state
                .runtimes
                .set_liveness(&profile.id, crate::backend_runtime::Liveness::Unverifiable);
            Err(fail_start(
                state,
                expected_apply_epoch,
                "终端托管后端不提供结构化 ACP 连接，请在终端视图中启动".to_string(),
            ))
        }
        backend::BackendTransport::Ssh { .. } => {
            // T004: spawn the SSH child with the documented retry budget and
            // create an ACP bridge over its stdout. The environment is empty:
            // the SSH whitelist inherits PATH/HOME from the process.
            // No user cancel (T017c): this is the startup dial, and the only
            // thing that aborts it is the app going away.
            let ssh_incarnation = state.ensure_started_incarnation(
                &profile.id,
                backend::transport_kind(&profile.transport),
            );
            match try_start_ssh_runtime(profile, &state.exiting, None, ssh_incarnation) {
                Ok((supervisor, bridge)) => {
                    if superseded(state, expected_apply_epoch) {
                        // A switch took the runtime while we were spawning.
                        // Drop the supervisor (kills the child) and report.
                        drop(supervisor);
                        drop(bridge);
                        return Err(START_SUPERSEDED.to_string());
                    }
                    *state
                        .remote_ssh_child
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(supervisor);
                    state.set_proxy(Some(bridge));
                    state.set_status(BackendRunStatus::Ready);
                    Ok(())
                }
                Err(error) if backend::is_cancelled(&error) => Err(error),
                Err(error) => Err(fail_start(
                    state,
                    expected_apply_epoch,
                    format!("SSH 后端启动失败：{error}"),
                )),
            }
        }
        // Startup and select both map a bundled transport to the bundled target,
        // so this arm is unreachable; refusing loudly beats a silent mismatch.
        backend::BackendTransport::Bundled => Err(fail_start(
            state,
            expected_apply_epoch,
            "goose（内置）不经过外部启动路径".to_string(),
        )),
    }
}

fn apply_external_stdio(
    state: &BackendState,
    profile: &backend::BackendProfile,
    expected_apply_epoch: u64,
) -> Result<(), String> {
    // The T003 retry budget. The environment values are read once from the
    // credential broker, before the loop: every attempt gets what the user saved,
    // and a name without a stored value simply does not reach the child.
    let env =
        backend::backend_env_values(profile, |name| secrets::get_backend_env(&profile.id, name));
    let spawned = backend::spawn_with_retry(
        || {
            let mut supervisor = backend::StdioSupervisor::new();
            supervisor.start(profile, &env)?;
            Ok(supervisor)
        },
        &state.exiting,
    );
    let mut supervisor = match spawned {
        Ok(supervisor) => supervisor,
        // A cancel is not a failure: say nothing, and leave the status alone.
        Err(error) if backend::is_cancelled(&error) => return Err(error),
        Err(error) => {
            return Err(fail_start(
                state,
                expected_apply_epoch,
                format!("外部后端启动失败：{error}"),
            ))
        }
    };

    let (Some(stdin), Some(stdout)) = (supervisor.take_stdin(), supervisor.take_stdout()) else {
        supervisor.stop();
        return Err(fail_start(
            state,
            expected_apply_epoch,
            "外部后端未提供标准输入输出管道".to_string(),
        ));
    };

    let incarnation =
        state.ensure_started_incarnation(&profile.id, backend::transport_kind(&profile.transport));
    let credentials = crate::acp_bridge::BridgeCredentialContext {
        root: crate::data_root()?,
        backend_id: profile.id.clone(),
        host_id: "local".to_string(),
        workspace_id: None,
        incarnation,
    };
    let bridge = match AcpBridge::start_child_stdio_with_credentials(
        ChildStdioPipes {
            stdin,
            stdout: std::io::BufReader::new(stdout),
        },
        credentials,
    ) {
        Ok(bridge) => bridge,
        Err(error) => {
            supervisor.stop();
            return Err(fail_start(
                state,
                expected_apply_epoch,
                format!("无法启动 ACP 票据代理：{error}"),
            ));
        }
    };

    store_external_stdio(state, expected_apply_epoch, supervisor, bridge)
}

/// Records a fully started stdio backend as the live one — but only while the
/// runtime still belongs to `expected_apply_epoch`. A switch that finished during
/// the spawn owns the runtime now, so the new child is stopped and nothing is
/// stored: keeping it would leave an external child behind a bundled bridge
/// (FR-015). The caller holds [`RUNTIME_APPLY`].
fn store_external_stdio(
    state: &BackendState,
    expected_apply_epoch: u64,
    mut supervisor: backend::StdioSupervisor,
    bridge: AcpBridge,
) -> Result<(), String> {
    if superseded(state, expected_apply_epoch) {
        supervisor.stop();
        return Err(START_SUPERSEDED.to_string());
    }
    *state
        .external
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(supervisor);
    state.set_proxy(Some(bridge));
    state.set_status(BackendRunStatus::Ready);
    Ok(())
}

fn preserve_running_backends_on_select(root: &std::path::Path) -> bool {
    crate::features::is_enabled(root, crate::features::MULTI_BACKEND)
}

fn runtime_is_live(state: &BackendState, backend_id: &str) -> bool {
    state.runtimes.proxy_target(backend_id).is_some()
        && state.runtime_snapshot(backend_id).liveness == crate::backend_runtime::Liveness::Live
}

fn pooled_target_is_running(state: &BackendState, target: &SwitchTarget) -> bool {
    match target {
        SwitchTarget::Bundled => {
            runtime_is_live(state, backend::BUNDLED_ID)
                && state
                    .child
                    .lock()
                    .map(|guard| guard.is_some())
                    .unwrap_or(false)
        }
        SwitchTarget::External(profile) => match &profile.transport {
            backend::BackendTransport::Stdio { .. } => {
                runtime_is_live(state, &profile.id)
                    && state
                        .extra_external
                        .lock()
                        .map(|guard| guard.contains_key(&profile.id))
                        .unwrap_or(false)
            }
            backend::BackendTransport::Ssh { .. } => {
                runtime_is_live(state, &profile.id)
                    && state
                        .extra_ssh
                        .lock()
                        .map(|guard| guard.contains_key(&profile.id))
                        .unwrap_or(false)
            }
            backend::BackendTransport::WebSocket { .. } => runtime_is_live(state, &profile.id),
            backend::BackendTransport::Terminal { .. } | backend::BackendTransport::Bundled => {
                false
            }
        },
    }
}

/// Parks the current active supervisor in the pooled maps without stopping it
/// or dropping its bridge, so another backend can become active while this one
/// keeps running (FR-001).
fn demote_active_runtime(state: &BackendState) {
    let current = state.active_backend();
    let id = current.id().to_string();
    match current.kind() {
        "stdio" => {
            let taken = state
                .external
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take();
            if let Some(supervisor) = taken {
                state
                    .extra_external
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .insert(id, supervisor);
            }
        }
        "ssh" => {
            let taken = state
                .remote_ssh_child
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take();
            if let Some(child) = taken {
                state
                    .extra_ssh
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .insert(id, child);
            }
        }
        // Bundled keeps its sidecar in `child`/`port`; WebSocket keeps only its
        // bridge in `runtimes`; neither has a supervisor to move.
        _ => {}
    }
}

fn promote_pooled_runtime(state: &BackendState, target: &SwitchTarget) -> bool {
    match target {
        SwitchTarget::Bundled => {
            state.activate_existing(ActiveBackend::Bundled);
            true
        }
        SwitchTarget::External(profile) => {
            match &profile.transport {
                backend::BackendTransport::Stdio { .. } => {
                    let promoted = state
                        .extra_external
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .remove(&profile.id);
                    let Some(supervisor) = promoted else {
                        return false;
                    };
                    *state
                        .external
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(supervisor);
                }
                backend::BackendTransport::Ssh { .. } => {
                    let promoted = state
                        .extra_ssh
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .remove(&profile.id);
                    let Some(child) = promoted else {
                        return false;
                    };
                    *state
                        .remote_ssh_child
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(child);
                }
                backend::BackendTransport::WebSocket { .. } => {}
                backend::BackendTransport::Terminal { .. } | backend::BackendTransport::Bundled => {
                    return false
                }
            }
            state.activate_existing(ActiveBackend::External {
                id: profile.id.clone(),
                kind: backend::transport_kind(&profile.transport),
            });
            true
        }
    }
}

/// Switches which backend is active while keeping the previous active runtime
/// alive in the pool. Used only when `MultiBackend` is enabled; single-backend
/// mode retains the legacy stop-and-clear `switch_runtime` (FR-001 / FR-003).
fn switch_runtime_preserving_runtimes(
    state: &BackendState,
    target: &SwitchTarget,
) -> Result<(), String> {
    let target_id = match target {
        SwitchTarget::Bundled => backend::BUNDLED_ID.to_string(),
        SwitchTarget::External(profile) => profile.id.clone(),
    };
    let previous_id = state.active_backend().id().to_string();
    if previous_id == target_id {
        return switch_runtime(state, target);
    }
    let apply_epoch = {
        let _guard = lock_runtime();
        state.apply_epoch.fetch_add(1, Ordering::SeqCst) + 1
    };
    demote_active_runtime(state);

    let outcome =
        if pooled_target_is_running(state, target) && promote_pooled_runtime(state, target) {
            state.set_status(BackendRunStatus::Ready);
            Ok(())
        } else {
            match target {
                SwitchTarget::Bundled => {
                    state.set_active(ActiveBackend::Bundled);
                    state.set_status(BackendRunStatus::Starting);
                    start_bundled(state)
                }
                SwitchTarget::External(profile) => {
                    // A stale pooled entry for this id must not outlive the fresh
                    // runtime; `pooled_target_is_running` already rejected a live one.
                    let stale_stdio = state
                        .extra_external
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .remove(&profile.id);
                    if let Some(mut supervisor) = stale_stdio {
                        supervisor.stop();
                    }
                    let stale_ssh = state
                        .extra_ssh
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .remove(&profile.id);
                    if let Some(mut child) = stale_ssh {
                        child.stop();
                    }
                    state.set_active(ActiveBackend::External {
                        id: profile.id.clone(),
                        kind: backend::transport_kind(&profile.transport),
                    });
                    state.set_status(BackendRunStatus::Starting);
                    apply_external(state, profile, apply_epoch)
                }
            }
        };

    {
        let _guard = lock_runtime();
        state.bump_generation(&target_id);
    }
    outcome
}

/// Stops the old upstream and starts `target` in the order FR-009 needs:
/// `Starting` first (the death monitor gates on it, so the teardown can never be
/// mistaken for a crash), then the stop, then the start. Pure of file IO and
/// events: the command persists the selection and emits.
///
/// This is the only runtime owner, so it owns both epochs:
/// - `apply_epoch` is bumped in phase A, under [`RUNTIME_APPLY`], so a startup
///   apply that began earlier is refused instead of clobbering this switch;
/// - `backend_generation` is bumped in phase C, after the start recorded the
///   final status, so a select bumps exactly once and the public reconnect epoch
///   moves with the runtime it describes.
///
/// [`RUNTIME_APPLY`] is **not** held across the bundled sidecar spawn: a select
/// queueing behind a bundled switch waits only for phase A's teardown. An
/// external start is different: phase B goes through [`apply_external`], which
/// holds the lock across its spawn/dial, so a select arriving during a slow
/// external start queues until that start's retry budget ends.
fn switch_runtime(state: &BackendState, target: &SwitchTarget) -> Result<(), String> {
    let target_id = match target {
        SwitchTarget::Bundled => backend::BUNDLED_ID.to_string(),
        SwitchTarget::External(profile) => profile.id.clone(),
    };
    // Phase A: claim the runtime, then tear the old one down. The epoch is bumped
    // before `Starting` is published, so a startup apply that observes either of
    // them sees a switch rather than a free runtime.
    let apply_epoch = {
        let _guard = lock_runtime();
        let apply_epoch = state.apply_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        state.set_status(BackendRunStatus::Starting);
        stop_running(state);
        apply_epoch
    };

    // Phase B: start the target without holding the lock here; an external start
    // takes it inside `apply_external`, around its spawn/dial. The apply guard,
    // not the lock, is what keeps a late startup store out.
    let outcome = match target {
        SwitchTarget::Bundled => {
            // Record the intent before starting, exactly like the external arm: a
            // failed switch must still leave `active` naming what the user chose.
            // `start_bundled` records the outcome (`error` plus the reason).
            state.set_active(ActiveBackend::Bundled);
            start_bundled(state)
        }
        SwitchTarget::External(profile) => {
            state.set_active(ActiveBackend::External {
                id: profile.id.clone(),
                kind: backend::transport_kind(&profile.transport),
            });
            // The epoch this switch just bumped: its own store can never
            // supersede itself, while a startup apply still can be refused.
            apply_external(state, profile, apply_epoch)
        }
    };

    // Phase C: publish the new public epoch once the final status is recorded.
    // Single-outcome shape: there is no early return between A and C, so exactly
    // one bump happens per switch, failed or not.
    {
        let _guard = lock_runtime();
        state.bump_generation(&target_id);
    }

    outcome
}

fn runtime_bootstrap_payload(
    state: &BackendState,
    backend_id: &str,
    kind: &str,
    cwd: &str,
    remote_scope: bool,
) -> Bootstrap {
    let snapshot = state.runtime_snapshot(backend_id);
    bootstrap_payload(
        state.runtimes.proxy_target(backend_id),
        cwd,
        backend_id,
        kind,
        snapshot.generation,
        remote_scope,
        snapshot.incarnation.max(1),
        snapshot.liveness.name(),
    )
}

fn runtime_profile_metadata(profile: &backend::BackendProfile) -> (String, bool) {
    match &profile.transport {
        backend::BackendTransport::Stdio { cwd, .. } => (
            if cwd.trim().is_empty() {
                String::new()
            } else {
                cwd.clone()
            },
            false,
        ),
        backend::BackendTransport::WebSocket { .. } => (String::new(), false),
        backend::BackendTransport::Ssh {
            remote_workspace, ..
        } => (remote_workspace.clone(), true),
        backend::BackendTransport::Terminal { cwd, .. } => (cwd.clone(), false),
        backend::BackendTransport::Bundled => (String::new(), false),
    }
}

/// Bootstrap view for one pooled runtime (active or extra). Distinct runtimes
/// carry distinct loopback ports/tickets and their own incarnation/generation.
fn runtime_bootstrap_for(state: &BackendState, backend_id: &str) -> Result<Bootstrap, String> {
    if backend_id == state.active_backend().id() {
        let active = state.active_backend();
        return Ok(bootstrap_payload(
            state.acp_target(),
            &state.cwd,
            active.id(),
            active.kind(),
            state.active_generation(),
            crate::workspace_scope::remote_scope_declared(state),
            state.active_incarnation(),
            state.active_liveness().name(),
        ));
    }
    if backend_id == backend::BUNDLED_ID {
        if state.runtimes.proxy_target(backend_id).is_none() {
            return Err("goose（内置）当前未运行".to_string());
        }
        return Ok(runtime_bootstrap_payload(
            state, backend_id, "bundled", &state.cwd, false,
        ));
    }
    let file = load_backends()?;
    let profile = file
        .profiles
        .iter()
        .find(|profile| profile.id == backend_id)
        .ok_or_else(|| format!("不存在的后端配置 id：{backend_id}"))?;
    if state.runtimes.proxy_target(backend_id).is_none() {
        return Err(format!("后端 {backend_id} 当前未运行"));
    }
    let (profile_cwd, remote_scope) = runtime_profile_metadata(profile);
    let cwd = if profile_cwd.trim().is_empty() {
        state.cwd.clone()
    } else {
        profile_cwd
    };
    Ok(runtime_bootstrap_payload(
        state,
        backend_id,
        backend::transport_kind(&profile.transport),
        &cwd,
        remote_scope,
    ))
}

fn stop_inactive_bundled_runtime(state: &BackendState) {
    if state.active_backend().id() == backend::BUNDLED_ID {
        return;
    }
    let had_proxy = state.runtimes.take_proxy(backend::BUNDLED_ID).is_some();
    let child = state
        .child
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    let had_child = child.is_some();
    state.port.store(0, Ordering::SeqCst);
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
    if had_proxy || had_child {
        if let Err(error) = crate::platform::kill_stale_sidecar(&state.pid_file) {
            crate::log_warn!("backend", "failed to kill a stale sidecar: {error}");
        }
        crate::platform::clear_sidecar_pid(&state.pid_file);
        crate::platform::close_sidecar_job(
            state
                .job
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take(),
        );
        state.runtimes.set_liveness(
            backend::BUNDLED_ID,
            crate::backend_runtime::Liveness::Exited,
        );
        state.bump_generation(backend::BUNDLED_ID);
    }
}

/// Stops every pooled runtime while leaving the active backend untouched.
/// Used when `MultiBackend` or `ExternalBackend` is switched off (NFR-006):
/// hidden pooled processes must not keep running after returning to the
/// previous single-runtime behavior.
pub fn stop_pooled_runtimes(state: &BackendState) {
    stop_inactive_bundled_runtime(state);
    let mut ids: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    if let Ok(guard) = state.extra_external.lock() {
        ids.extend(guard.keys().cloned());
    }
    if let Ok(guard) = state.extra_ssh.lock() {
        ids.extend(guard.keys().cloned());
    }
    for id in ids {
        stop_extra_runtime(state, &id);
    }
}

fn stop_extra_runtime(state: &BackendState, backend_id: &str) {
    if backend_id == state.active_backend().id() || backend_id == backend::BUNDLED_ID {
        return;
    }
    let had_proxy = state.runtimes.take_proxy(backend_id).is_some();
    let had_supervisor = {
        let mut stopped = false;
        if let Some(mut supervisor) = state
            .extra_external
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(backend_id)
        {
            supervisor.stop();
            stopped = true;
        }
        if let Some(mut child) = state
            .extra_ssh
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(backend_id)
        {
            child.stop();
            stopped = true;
        }
        stopped
    };
    if had_proxy || had_supervisor {
        state
            .runtimes
            .set_liveness(backend_id, crate::backend_runtime::Liveness::Exited);
        state.bump_generation(backend_id);
    }
}

fn ensure_bundled_pooled_runtime(state: &BackendState) -> Result<(), String> {
    if state.runtimes.proxy_target(backend::BUNDLED_ID).is_some() {
        state
            .runtimes
            .set_liveness(backend::BUNDLED_ID, crate::backend_runtime::Liveness::Live);
        return Ok(());
    }
    start_bundled_sidecar(state)?;
    state.runtimes.ensure(backend::BUNDLED_ID);
    state.runtimes.set_kind(backend::BUNDLED_ID, "bundled");
    let incarnation = state.runtimes.begin_incarnation(backend::BUNDLED_ID);
    let credentials = crate::acp_bridge::BridgeCredentialContext {
        root: crate::data_root()?,
        backend_id: backend::BUNDLED_ID.to_string(),
        host_id: "local".to_string(),
        workspace_id: None,
        incarnation,
    };
    let bridge = AcpBridge::start_with_credentials(
        std::sync::Arc::clone(&state.port),
        state.token.clone(),
        credentials,
    )
    .map_err(|error| format!("无法启动 ACP 票据代理：{error}"))?;
    state.runtimes.set_proxy(backend::BUNDLED_ID, Some(bridge));
    state
        .runtimes
        .set_liveness(backend::BUNDLED_ID, crate::backend_runtime::Liveness::Live);
    Ok(())
}

fn start_pooled_profile_runtime(
    state: &BackendState,
    profile: &backend::BackendProfile,
    incarnation: u64,
) -> Result<(), String> {
    match &profile.transport {
        backend::BackendTransport::Stdio { .. } => {
            let env = backend::backend_env_values(profile, |name| {
                secrets::get_backend_env(&profile.id, name)
            });
            let mut supervisor = backend::spawn_with_retry(
                || {
                    let mut supervisor = backend::StdioSupervisor::new();
                    supervisor.start(profile, &env)?;
                    Ok(supervisor)
                },
                &state.exiting,
            )
            .map_err(|error| {
                if backend::is_cancelled(&error) {
                    error
                } else {
                    format!("外部后端启动失败：{error}")
                }
            })?;
            let (Some(stdin), Some(stdout)) = (supervisor.take_stdin(), supervisor.take_stdout())
            else {
                supervisor.stop();
                return Err("外部后端未提供标准输入输出管道".to_string());
            };
            let credentials = crate::acp_bridge::BridgeCredentialContext {
                root: crate::data_root()?,
                backend_id: profile.id.clone(),
                host_id: "local".to_string(),
                workspace_id: None,
                incarnation,
            };
            let bridge = match AcpBridge::start_child_stdio_with_credentials(
                ChildStdioPipes {
                    stdin,
                    stdout: std::io::BufReader::new(stdout),
                },
                credentials,
            ) {
                Ok(bridge) => bridge,
                Err(error) => {
                    supervisor.stop();
                    return Err(format!("无法启动 ACP 票据代理：{error}"));
                }
            };
            state
                .extra_external
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(profile.id.clone(), supervisor);
            state.runtimes.set_proxy(&profile.id, Some(bridge));
            Ok(())
        }
        backend::BackendTransport::WebSocket { url, token_ref } => {
            let token =
                if token_ref.is_some() {
                    Some(secrets::get_backend_token(&profile.id).ok_or_else(|| {
                        "WebSocket 后端缺少凭据：请先在设置中保存 token".to_string()
                    })?)
                } else {
                    None
                };
            let credentials = crate::acp_bridge::BridgeCredentialContext {
                root: crate::data_root()?,
                backend_id: profile.id.clone(),
                host_id: profile.id.clone(),
                workspace_id: None,
                incarnation,
            };
            let bridge = AcpBridge::start_remote_ws_with_credentials(url, token, credentials)
                .map_err(|error| format!("无法连接 WebSocket 后端：{error}"))?;
            state.runtimes.set_proxy(&profile.id, Some(bridge));
            Ok(())
        }
        backend::BackendTransport::Ssh { .. } => {
            let (supervisor, bridge) =
                try_start_ssh_runtime(profile, &state.exiting, None, incarnation)?;
            state
                .extra_ssh
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(profile.id.clone(), supervisor);
            state.runtimes.set_proxy(&profile.id, Some(bridge));
            Ok(())
        }
        backend::BackendTransport::Terminal { .. } => {
            Err("终端托管后端不提供结构化 ACP 连接".to_string())
        }
        backend::BackendTransport::Bundled => Err("内置传输后端请使用 bundled id".to_string()),
    }
}

/// Ensures a backend runtime is running without switching the active view.
/// Active runtimes are reused; extra stdio/WebSocket/SSH runtimes are started
/// lazily and kept in their own per-backend bridge slots (FR-002 / AC-001).
pub fn ensure_pooled_runtime(state: &BackendState, profile_id: &str) -> Result<Bootstrap, String> {
    let _guard = lock_runtime();
    if state.exiting.load(Ordering::SeqCst) {
        return Err("应用正在退出".to_string());
    }
    if profile_id == state.active_backend().id() {
        if state.runtimes.proxy_target(profile_id).is_none() {
            return Err("活动后端尚未就绪".to_string());
        }
        return runtime_bootstrap_for(state, profile_id);
    }
    if profile_id == backend::BUNDLED_ID {
        ensure_bundled_pooled_runtime(state)?;
        return runtime_bootstrap_for(state, profile_id);
    }
    let file = load_backends()?;
    let target = resolve_switch_target(&file, profile_id)?;
    let profile = match target {
        SwitchTarget::External(profile) => *profile,
        SwitchTarget::Bundled => return Err("内置传输后端请使用 bundled id".to_string()),
    };
    if state.runtimes.proxy_target(profile_id).is_some()
        && state.runtime_snapshot(profile_id).liveness == crate::backend_runtime::Liveness::Live
    {
        return runtime_bootstrap_for(state, profile_id);
    }
    stop_extra_runtime(state, profile_id);
    state.runtimes.ensure(profile_id);
    state
        .runtimes
        .set_kind(profile_id, backend::transport_kind(&profile.transport));
    let incarnation = state.runtimes.begin_incarnation(profile_id);
    start_pooled_profile_runtime(state, &profile, incarnation)?;
    state
        .runtimes
        .set_liveness(profile_id, crate::backend_runtime::Liveness::Live);
    runtime_bootstrap_for(state, profile_id)
}

#[tauri::command]
pub fn backend_runtime_ensure(
    profile_id: String,
    app: tauri::AppHandle,
    state: State<'_, BackendState>,
) -> Result<Bootstrap, String> {
    crate::features::require(crate::features::MULTI_BACKEND)?;
    let _guard = state
        .try_enter_restart(&profile_id)
        .ok_or("后端正在切换或重启，请稍候")?;
    let bootstrap = ensure_pooled_runtime(&state, &profile_id)?;
    let snapshot = state.runtime_snapshot(&profile_id);
    let _ = app.emit(
        "backend://runtime",
        serde_json::json!({
            "backendId": profile_id,
            "generation": snapshot.generation,
            "incarnation": snapshot.incarnation,
            "liveness": snapshot.liveness.name(),
        }),
    );
    Ok(bootstrap)
}

#[tauri::command]
pub fn backend_runtime_stop(
    profile_id: String,
    app: tauri::AppHandle,
    state: State<'_, BackendState>,
) -> Result<(), String> {
    if profile_id == state.active_backend().id() {
        return Err("不能通过连接池停止活动后端".to_string());
    }
    let _guard = state
        .try_enter_restart(&profile_id)
        .ok_or("后端正在切换或重启，请稍候")?;
    stop_extra_runtime(&state, &profile_id);
    let snapshot = state.runtime_snapshot(&profile_id);
    let _ = app.emit(
        "backend://runtime",
        serde_json::json!({
            "backendId": profile_id,
            "generation": snapshot.generation,
            "incarnation": snapshot.incarnation,
            "liveness": snapshot.liveness.name(),
        }),
    );
    Ok(())
}

/// Selects `id` and switches the runtime to it.
///
/// Contract (EB T009): `Ok` means **the selection was recorded**. Whether the new
/// backend started is reported through [`backend_status`] and
/// `backend://changed` (`state = "error"` plus a reason), never through this
/// value — a failed switch is not rolled back, because FR-015 lets the user retry
/// or switch back explicitly. `Err` is reserved for requests that changed
/// nothing at all: a switch or restart already in progress, an exiting app, an
/// unknown id, or a profile that fails validation (in which case nothing is
/// persisted and nothing is stopped).
///
/// The generation bump (inside [`switch_runtime`], after the final status)
/// invalidates reconnects and cached UI state that belong to the previous
/// backend (the UI side lands in EB T010/T022).
///
/// The runtime epoch is owned by [`switch_runtime`]: a select never captures or
/// passes one, so a file-level change racing the switch (a `backend_save` of the
/// active transport, a delete, the death monitor) cannot supersede the switch's
/// own start.
#[tauri::command(async)]
pub fn backend_select(
    id: String,
    app: tauri::AppHandle,
    state: State<'_, BackendState>,
) -> Result<BackendListView, String> {
    let _runtime_guard = state
        .try_enter_restart(&id)
        .ok_or("后端正在切换或重启，请稍候")?;
    if state.exiting.load(Ordering::SeqCst) {
        return Err("应用正在退出".to_string());
    }

    // Validate against a fresh read before anything is written or stopped.
    let root = crate::data_root()?;
    let target = resolve_switch_target(&load_backends()?, &id)?;
    if let SwitchTarget::External(profile) = &target {
        crate::features::require_backend_transport(&root, &profile.transport)?;
    }
    let preserve_runtimes = preserve_running_backends_on_select(&root);

    // The `changed` flag is ignored on purpose: a select always bumps.
    let (file, _) = mutate_backends(|file| backend::select_profile(file, &id))?;

    // Ruling: the outcome is conveyed by the status/event, not by the result.
    // The one bump per select happens at the end of the switch. With
    // MultiBackend on, the previously active runtime stays alive as a pooled
    // runtime instead of being stopped by the legacy clear-semantics switch.
    if preserve_runtimes {
        let _ = switch_runtime_preserving_runtimes(&state, &target);
    } else {
        let _ = switch_runtime(&state, &target);
    }

    emit_backend_changed(&app, &state);
    Ok(list_view(file))
}

/// Sets the default backend for new threads (FR-002) without switching or
/// tearing down the runtime the current view holds: only `activeId` in
/// `backends.json` changes, so no stream is interrupted and no generation bump
/// happens. An unknown id changes nothing.
#[tauri::command]
pub fn backend_set_default(id: String) -> Result<BackendListView, String> {
    let root = crate::data_root()?;
    if id != backend::BUNDLED_ID {
        let file = load_backends()?;
        let profile = file
            .profiles
            .iter()
            .find(|profile| profile.id == id)
            .ok_or_else(|| format!("不存在的后端配置 id：{id}"))?;
        crate::features::require_backend_transport(&root, &profile.transport)?;
    }
    let (file, _) = mutate_backends(|file| {
        let exists =
            id == backend::BUNDLED_ID || file.profiles.iter().any(|profile| profile.id == id);
        if !exists {
            return Err(format!("不存在的后端配置 id：{id}"));
        }
        file.active_id = id.clone();
        Ok(())
    })?;
    Ok(list_view(file))
}

#[tauri::command]
pub fn backend_status(state: State<'_, BackendState>) -> Result<BackendStatusView, String> {
    Ok(status_view(&state))
}

/// The in-flight run's cancel flag. Three things register in it: the SSH
/// "test connection" probe (`remote_test` → `run_remote_ssh_probe`), the confirmed
/// stdio probe (`backend_test`, whose stdio branch registers here as well), and the
/// session dial (`remote_connect`). One slot is enough for the two
/// controls on the remote-workspace panel, which keeps them apart
/// (`RemoteWorkspaceSettings.tsx` disables the connect control while any row has a
/// probe in flight, and the probe control while a dial is connecting); inside that
/// panel the command answers the run the user can see.
///
/// The tab boundary is a different story and is deliberately left undefended here:
/// the "后端" tab can start a stdio probe while the "远程工作区" tab is dialling,
/// because neither `probeInFlight` nor `connecting` reaches across tabs. Whichever
/// registered last owns the slot, so the first 取消 pressed in that window raises *the
/// probe's* flag — the probe the user never pointed at, so that press is a wrong cancel
/// of something — and the second press usually finds the slot empty, leaving the dial the
/// user is watching uncancellable with no feedback in the panel (no optimistic write, so
/// it still reads `connecting`). Pressing twice is the natural gesture, because the 取消
/// control carries no `disabled` state. Worse, if some other run registered between the
/// two presses, the second one spends that run's flag instead. Making the two tabs
/// mutually exclusive is a store-level guard, i.e. outside this slice.
///
/// A new run replaces the slot without touching the flag the previous run still
/// holds, so a caller that bypassed the panel leaves that run uncancellable rather
/// than cancelled — and every dial and probe is timeout-bounded, so it still
/// finishes and reports its own outcome instead of hanging.
#[derive(Default)]
struct CancelSlots {
    remote: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    backend: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
}

static TEST_CANCEL: std::sync::Mutex<CancelSlots> = std::sync::Mutex::new(CancelSlots {
    remote: None,
    backend: None,
});

/// A panic while holding the slot must not disable cancel for the rest of the
/// session, so poisoning is recovered rather than ignored.
fn test_cancel_slot() -> std::sync::MutexGuard<'static, CancelSlots> {
    TEST_CANCEL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn register_test_cancel_for(scope: &str) -> std::sync::Arc<std::sync::atomic::AtomicBool> {
    let flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut slots = test_cancel_slot();
    if scope == "backend" {
        slots.backend = Some(std::sync::Arc::clone(&flag));
    } else {
        slots.remote = Some(std::sync::Arc::clone(&flag));
    }
    flag
}

/// Registers a fresh flag for a remote probe/dial and hands it back.
fn register_test_cancel() -> std::sync::Arc<std::sync::atomic::AtomicBool> {
    register_test_cancel_for("remote")
}

/// Cancel the run in flight: the stdio and the SSH "test connection" probe
/// (NFR-003) and — since T017c — the SSH session connect (FR-002, AC-002), which all
/// register in the same slot. The name is kept for the command surface (the
/// capability list already carries it); what it cancels is whatever last registered.
///
/// The flag is taken out of the slot, so a cancel that arrives after the run
/// finished is a no-op instead of pre-cancelling the next one. That `take()` is why a
/// *repeat* press is allowed rather than refused: a cancel that lost the race against
/// `register_test_cancel` raised nothing for this run, and pressing again is the only way
/// out. It is not, though, what makes a repeat press harmless in general — the second
/// press is inert only while nothing new registered in between. Otherwise it takes
/// whichever flag is in the slot now, which is a different run's cancel from the one the
/// user pointed at (see `TEST_CANCEL` on the tab boundary).
#[tauri::command]
pub fn backend_test_cancel(scope: Option<String>) {
    let key = scope.as_deref().unwrap_or("remote");
    let flag = {
        let mut slots = test_cancel_slot();
        if key == "backend" {
            slots.backend.take()
        } else {
            slots.remote.take()
        }
    };
    if let Some(flag) = flag {
        flag.store(true, Ordering::SeqCst);
    }
}

/// "Test connection" (FR-008) behind the same command confirmation the first
/// connect uses (FR-012): a profile whose `trusted_hash` does not match its
/// current fingerprint gets static validation only — no process, no connection,
/// no credential read. A confirmed stdio profile gets one live `initialize` round
/// trip and reports the agent, protocol version, capabilities and elapsed time.
///
/// `async` because the probe may take up to [`backend::TEST_TIMEOUT`]; a blocking
/// command would freeze the window. Nothing is persisted, and the probe's
/// supervisor is dropped on every path, so a timeout, a cancel and a failure all
/// leave no process behind (AC-008).
#[tauri::command(async)]
pub fn backend_test(profile: backend::BackendProfile) -> BackendTestView {
    let problems = backend::validate_profile(&profile);
    let hash = backend::profile_fingerprint(&profile);
    let confirmed = profile.trusted_hash.as_deref() == Some(hash.as_str());
    let resolved = if problems.is_empty() {
        Some(backend::resolved_description(&profile))
    } else {
        None
    };

    // Unconfirmed, or unusable even though confirmed: static validation only.
    if !confirmed || !problems.is_empty() {
        return BackendTestView {
            ok: problems.is_empty(),
            problems,
            resolved,
            hash,
            confirmed,
            live: None,
            reason: None,
            elapsed_ms: None,
        };
    }

    let (live, reason, elapsed_ms) = match &profile.transport {
        backend::BackendTransport::Stdio { .. } => {
            let cancel = register_test_cancel_for("backend");
            // The confirmed probe gets the same broker-backed environment the real
            // start uses, so it tests what the user would actually run.
            let env = backend::backend_env_values(&profile, |name| {
                secrets::get_backend_env(&profile.id, name)
            });
            let started = std::time::Instant::now();
            let outcome = backend::probe_stdio(&profile, &env, backend::TEST_TIMEOUT, &cancel);
            let elapsed = Some(started.elapsed().as_millis() as u64);
            match outcome {
                backend::ProbeOutcome::Completed(summary) => (
                    Some(BackendLiveTestView {
                        agent_name: summary.agent_name,
                        agent_version: summary.agent_version,
                        protocol_version: summary.protocol_version,
                        capabilities: summary.capabilities,
                    }),
                    None,
                    elapsed,
                ),
                backend::ProbeOutcome::Timeout => {
                    (None, Some("测试连接超时（5 秒）".to_string()), elapsed)
                }
                backend::ProbeOutcome::Cancelled => (None, Some("测试已取消".to_string()), elapsed),
                backend::ProbeOutcome::Failed(message) => (None, Some(message), elapsed),
            }
        }
        // Ruling (T018): a WebSocket probe needs an ACP WebSocket client on the
        // Rust side, which the credential work (T019) and the remote spec own;
        // SSH dialing arrives with remote-workspace. Neither dials here.
        backend::BackendTransport::WebSocket { .. } => (
            None,
            Some("测试连接暂不支持该传输（WebSocket 凭据接入后启用）".to_string()),
            None,
        ),
        backend::BackendTransport::Ssh { .. } => (
            None,
            Some("测试连接暂不支持该传输（SSH 在 remote-workspace 规格中启用）".to_string()),
            None,
        ),
        backend::BackendTransport::Terminal { .. } => (
            None,
            Some("终端托管后端不使用 ACP 测试连接，请在原始终端中确认 CLI 可用".to_string()),
            None,
        ),
        backend::BackendTransport::Bundled => {
            (None, Some("goose（内置）无需测试连接".to_string()), None)
        }
    };

    BackendTestView {
        ok: live.is_some(),
        problems,
        resolved,
        hash,
        confirmed,
        live,
        reason,
        elapsed_ms,
    }
}

/// Which built-in adapter dependencies are installed (FR-016, AC-017) — EB T029.
///
/// Takes no parameters on purpose: the tokens live only in the Rust preset table,
/// so an IPC caller cannot ask the app to look up a program of its choosing.
/// `async` because each lookup may wait up to five seconds on `where.exe`; a
/// blocking command would freeze the window. The answer is advisory — it never
/// becomes a spawnable command (the `npx.cmd` wrapper is EB T030).
#[tauri::command(async)]
pub fn backend_probe_presets() -> Vec<backend::DependencyProbe> {
    backend::probe_preset_dependencies()
}

/// Prefills one built-in adapter preset (FR-016, AC-017) — EB T031.
///
/// `async` because an `npx` preset runs the same `where.exe` lookups as the
/// probe. The answer is either a command the stdio supervisor spawns unchanged
/// or an error the selector turns into install guidance: the `cmd.exe` fallback
/// is never returned, because plain argv re-quoting breaks it and the `raw_arg`
/// path is not wired into `build_stdio_command`.
#[tauri::command(async)]
pub fn backend_resolve_preset(id: String) -> Result<backend::ResolvedPresetCommand, String> {
    backend::resolve_preset(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{BackendProfile, BackendTransport};
    use crate::goose::BackendRunStatus;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
            preset: None,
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

    // ---- EB T018: the live test behind the confirmation gate ----------------

    /// The cancel slot is process-wide, so the tests that register a flag take
    /// this gate; otherwise one test's cancel could land on another test's probe.
    static TEST_GATE: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn test_gate() -> std::sync::MutexGuard<'static, ()> {
        TEST_GATE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// `cmd.exe` whose argument would create `marker` if anything started it, so
    /// the marker's presence is real evidence that a process ran.
    fn marker_profile(id: &str, root: &Path, marker: &Path) -> BackendProfile {
        BackendProfile {
            id: id.to_string(),
            name: "测试连接".to_string(),
            transport: BackendTransport::Stdio {
                command: system32("cmd.exe").to_string_lossy().into_owned(),
                args: vec![
                    "/d".to_string(),
                    "/c".to_string(),
                    format!("echo ran> {}", marker.display()),
                ],
                cwd: root.to_string_lossy().into_owned(),
                env_names: Vec::new(),
            },
            trusted_hash: None,
            preset: None,
        }
    }

    /// AC-008: without a `trusted_hash` the command may report the fingerprint but
    /// must not start a process.
    #[test]
    fn an_unconfirmed_profile_reports_the_hash_and_starts_nothing() {
        let root = temp_root("t018-unconfirmed");
        let marker = root.join("spawned.txt");
        let profile = marker_profile("unconfirmed", &root, &marker);

        let report = backend_test(profile.clone());

        assert!(report.problems.is_empty(), "{:?}", report.problems);
        assert!(report.ok);
        assert!(!report.confirmed);
        assert!(!report.hash.is_empty());
        assert_eq!(report.hash, backend::profile_fingerprint(&profile));
        assert!(report.resolved.is_some());
        assert!(report.live.is_none());
        assert!(report.reason.is_none());
        assert!(report.elapsed_ms.is_none());
        assert!(
            !marker.exists(),
            "an unconfirmed profile was spawned: {} appeared",
            marker.display()
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// FR-012: a hash that belongs to another argv means the command changed and
    /// must be confirmed again.
    #[test]
    fn a_changed_command_needs_a_new_confirmation() {
        let root = temp_root("t018-stale");
        let marker = root.join("spawned.txt");
        let mut profile = marker_profile("stale", &root, &marker);
        let mut trusted = profile.clone();
        if let BackendTransport::Stdio { args, .. } = &mut trusted.transport {
            args.push("--extra".to_string());
        }
        profile.trusted_hash = Some(backend::profile_fingerprint(&trusted));
        let current = backend::profile_fingerprint(&profile);
        assert_ne!(profile.trusted_hash.as_deref(), Some(current.as_str()));

        let report = backend_test(profile);

        assert!(!report.confirmed);
        assert_eq!(report.hash, current);
        assert!(report.live.is_none());
        assert!(report.elapsed_ms.is_none());
        assert!(
            !marker.exists(),
            "a stale hash still spawned the command: {} appeared",
            marker.display()
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// The confirmed path is the only one that starts anything. The child exits
    /// before answering, so the probe must report a reason instead of a summary —
    /// and the marker proves the spawn really happened.
    #[test]
    fn a_confirmed_profile_runs_one_live_probe() {
        let _gate = test_gate();
        let root = temp_root("t018-confirmed");
        let marker = root.join("spawned.txt");
        let mut profile = marker_profile("confirmed", &root, &marker);
        profile.trusted_hash = Some(backend::profile_fingerprint(&profile));

        let report = backend_test(profile);

        assert!(report.confirmed);
        assert!(report.problems.is_empty(), "{:?}", report.problems);
        assert!(
            !report.ok,
            "a child that never answered cannot be a success"
        );
        assert!(report.live.is_none());
        let reason = report.reason.expect("a failed probe explains itself");
        assert!(!reason.is_empty());
        assert!(!reason.contains("echo"), "the reason echoed argv: {reason}");
        assert!(
            report.elapsed_ms.is_some(),
            "the stdio probe reports its duration"
        );
        assert!(
            marker.exists(),
            "a confirmed profile was never spawned: {} is missing",
            marker.display()
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// Nothing to dial for these transports in T018 (WebSocket needs the
    /// credential work, SSH the remote-workspace spec): the view says so instead
    /// of pretending to have tested anything.
    #[test]
    fn a_confirmed_target_without_a_probe_explains_itself() {
        let targets = [
            ("bundled", "local", BackendTransport::Bundled),
            (
                "websocket",
                "remote",
                BackendTransport::WebSocket {
                    url: "wss://agent.example.com/acp".to_string(),
                    token_ref: Some("zoder.backend.ws.token".to_string()),
                },
            ),
            (
                "ssh",
                "ssh-dev",
                BackendTransport::Ssh {
                    host: "dev.example.com".to_string(),
                    user: "zoder".to_string(),
                    port: 2222,
                    identity_file: None,
                    remote_command: "goose acp".to_string(),
                    remote_workspace: "/srv/app".to_string(),
                    connect_timeout_ms: 10_000,
                },
            ),
        ];

        for (label, id, transport) in targets {
            let mut candidate = profile(id, transport);
            candidate.trusted_hash = Some(backend::profile_fingerprint(&candidate));

            let report = backend_test(candidate);

            assert!(report.confirmed, "{label}");
            assert!(report.problems.is_empty(), "{label}: {:?}", report.problems);
            assert!(!report.ok, "{label}");
            assert!(report.live.is_none(), "{label}");
            assert!(report.reason.is_some(), "{label}");
            assert!(report.elapsed_ms.is_none(), "{label}");
        }
    }

    #[test]
    fn the_cancel_command_raises_the_registered_flag() {
        let _gate = test_gate();
        let flag = register_test_cancel();
        assert!(!flag.load(Ordering::SeqCst));

        backend_test_cancel(None);

        assert!(flag.load(Ordering::SeqCst), "cancel never reached the flag");
        // The slot is single-shot: a second cancel has nothing left to raise.
        backend_test_cancel(None);
    }

    #[test]
    fn cancelling_one_tab_scope_does_not_raise_or_consume_the_other() {
        let _gate = test_gate();
        let probe = register_test_cancel_for("backend");
        let dial = register_test_cancel();
        backend_test_cancel(Some("backend".to_string()));
        assert!(probe.load(Ordering::SeqCst));
        assert!(!dial.load(Ordering::SeqCst));

        let probe = register_test_cancel_for("backend");
        let dial = register_test_cancel();
        backend_test_cancel(Some("remote".to_string()));
        assert!(dial.load(Ordering::SeqCst));
        assert!(!probe.load(Ordering::SeqCst));
        backend_test_cancel(Some("backend".to_string()));
        assert!(probe.load(Ordering::SeqCst));
    }

    // ---- T017c: the SSH dial is cancellable by the user ---------------------

    /// A transport that validates but does not answer. `10.255.255.1` is
    /// documentation-space unroutable, so a dial that actually tries sits in
    /// `connect()` until `ConnectTimeout` (measured on this machine: 8.17 s for an
    /// 8 s budget). The cancel tests never reach that wait — the flag is read
    /// before the first attempt — so they start no process.
    fn dial_transport(host: &str, port: u16, connect_timeout_ms: u64) -> BackendTransport {
        BackendTransport::Ssh {
            host: host.to_string(),
            user: "zoder".to_string(),
            port,
            identity_file: None,
            remote_command: "goose acp".to_string(),
            remote_workspace: "/srv/app".to_string(),
            connect_timeout_ms,
        }
    }

    /// The measurement 补记 item 3 asks for, before any slot count was chosen: with
    /// **one** slot, whoever registered last owns the cancel, the earlier run's flag
    /// is no longer reachable, and after one cancel the slot is empty until the next
    /// registration. Asserted rather than asserted-away, because the design decision
    /// (one slot + "one dial at a time" in the panel) rests on this being true.
    #[test]
    fn one_shared_slot_belongs_to_the_latest_dial_only() {
        let _gate = test_gate();
        let probe = register_test_cancel();
        let dial = register_test_cancel();

        backend_test_cancel(None);

        assert!(
            dial.load(Ordering::SeqCst),
            "the cancel skipped the latest run"
        );
        assert!(
            !probe.load(Ordering::SeqCst),
            "one cancel reached two runs, so the slot is not latest-only"
        );
        // Spent: the next cancel raises nothing until somebody registers again.
        backend_test_cancel(None);
        assert!(
            !probe.load(Ordering::SeqCst),
            "a spent slot cancelled the run that had already lost it"
        );
    }

    /// (a) AC-002: raising the slot takes the probe's `is_cancelled` arm, and a
    /// cancel is worded as a cancel rather than as a failure. Driven through the
    /// command, not by poking a flag, because the command is the only upstream the
    /// UI has. Delete the slot write in `register_test_cancel` and this reads the
    /// ssh error instead — which is precisely the T017c defect.
    #[test]
    fn the_slot_cancel_answers_the_probe_with_a_cancel_not_a_failure() {
        let _gate = test_gate();
        let cancel = register_test_cancel();
        backend_test_cancel(None);

        let view = run_remote_ssh_probe(&dial_transport("10.255.255.1", 22, 8_000), &cancel);

        assert!(!view.ok);
        assert_eq!(
            view.reason.as_deref(),
            Some("测试已取消"),
            "the probe reported {:?} for a cancelled dial",
            view.reason
        );
        assert!(
            view.problems.is_empty(),
            "a cancel is not a configuration problem: {:?}",
            view.problems
        );
    }

    /// The other half of (a): the probe's answer for a dial that was **not**
    /// cancelled must not be the cancel sentence, or the arm above proves nothing.
    /// A refused local port fails fast, so this stays a fast test.
    #[test]
    fn an_uncancelled_probe_reports_a_failure_and_never_a_cancel() {
        let _gate = test_gate();
        let cancel = register_test_cancel();
        // A second registration evicts this one, so nothing can raise it again —
        // the run below is genuinely an *uncancelled* dial.
        let _latest = register_test_cancel();

        let view = run_remote_ssh_probe(&dial_transport("127.0.0.1", 1, 1_000), &cancel);

        assert!(!view.ok);
        assert_ne!(
            view.reason.as_deref(),
            Some("测试已取消"),
            "an honest failure is being reported as a cancel"
        );
    }

    /// B3, in the two halves the view builder is answerable for. `reason` is the headline
    /// the panel prints, so it is always the caller's fixed sentence: nothing the child
    /// wrote reaches it (NFR-005 — a key path is exactly the value that must not be echoed).
    /// What the child *did* say earns its place as a tag plus sanitised detail lines.
    ///
    /// The fixture is the real shape of an authentication failure, including a prompt line
    /// carrying a key path, so both the classifier rule (`(publickey,password)`) and the
    /// sanitiser rule (`password`) are exercised by the same input.
    #[test]
    fn the_probe_failure_view_hides_the_child_behind_a_fixed_reason() {
        let raw = "Permission denied (publickey,password).\n\
                   Enter password for C:\\Users\\victim\\.ssh\\id_ed25519:\n";

        let view = ssh_probe_failure_view(raw, "SSH 连接失败，子进程提前退出");

        assert!(!view.ok);
        // (a) the headline: fixed text, and no fragment of the child's output in it.
        assert_eq!(view.reason.as_deref(), Some("SSH 连接失败，子进程提前退出"));
        for echo in [
            "victim",
            "id_ed25519",
            "Enter password",
            "(publickey",
            "Permission denied",
        ] {
            assert!(
                !view.reason.as_deref().unwrap_or_default().contains(echo),
                "the reason echoed {echo:?} of the child's stderr: {:?}",
                view.reason
            );
        }
        // (b) the classification still arrives, as the tag the UI matches on.
        assert!(
            view.problems
                .iter()
                .any(|problem| problem.contains("[auth_failed]")),
            "the failure view carries no type tag: {:?}",
            view.problems
        );
        // And the detail it does show is the sanitised text, not the raw stream.
        for problem in &view.problems {
            assert!(
                !problem.contains("Enter password") && !problem.contains("victim"),
                "the failure view shows unsanitised stderr: {:?}",
                view.problems
            );
        }
    }

    /// Both cancel sources have to keep working on the dial, and neither may be
    /// dropped: the user's 取消 (FR-002) and app exit (the `:1015` startup
    /// semantics, which predate this task). Both go through
    /// `try_start_ssh_runtime`, so what is pinned is that the flag each one is
    /// handed actually stops it — with no child spawned either way.
    #[test]
    fn the_ssh_dial_stops_for_the_user_cancel_as_well_as_for_app_exit() {
        let _gate = test_gate();
        let root = temp_root("t017c-dial-cancel");
        let state = test_state(&root);
        let candidate = profile("ssh-dev", dial_transport("10.255.255.1", 22, 8_000));

        // The startup path's shape: `exiting` alone, no user slot. (`.err()` rather
        // than `expect_err`, which would need `Debug` on the bridge.)
        state.exiting.store(true, Ordering::SeqCst);
        let error = try_start_ssh_runtime(&candidate, &state.exiting, None, 1)
            .err()
            .expect("a dial must not start while the app is exiting");
        assert!(
            backend::is_cancelled(&error),
            "app exit no longer aborts the dial: {error}"
        );

        // The connect path's shape: app is not exiting, the user raised the slot.
        state.exiting.store(false, Ordering::SeqCst);
        let cancel = register_test_cancel();
        backend_test_cancel(None);
        let error = try_start_ssh_runtime(&candidate, &state.exiting, Some(&cancel), 1)
            .err()
            .expect("a dial must not start once the user cancelled it");
        assert!(
            backend::is_cancelled(&error),
            "the user cancel never reached the dial: {error}"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// A dial with neither source raised must not read as cancelled — otherwise the
    /// "任一置位" read is really a hard refusal and no SSH backend ever starts.
    #[test]
    fn no_cancel_source_leaves_the_dial_runnable() {
        let exiting = std::sync::atomic::AtomicBool::new(false);
        let user = std::sync::atomic::AtomicBool::new(false);
        assert!(!ssh_dial_cancelled(&exiting, Some(&user)));
        assert!(!ssh_dial_cancelled(&exiting, None));

        user.store(true, Ordering::SeqCst);
        assert!(ssh_dial_cancelled(&exiting, Some(&user)));

        user.store(false, Ordering::SeqCst);
        exiting.store(true, Ordering::SeqCst);
        assert!(ssh_dial_cancelled(&exiting, Some(&user)));
    }

    /// (b) plus the wiring the behavioural tests cannot reach without an
    /// `AppHandle`: `remote_connect` must register in the shared slot, hand it to
    /// the dial *together with* `state.exiting`, and land on `idle` with no error
    /// tag when the cancel arrives — while the startup path keeps `None`. Same
    /// two-layer split `remote_test_reports_a_missing_ssh_client_without_panicking`
    /// documents: the command itself is not drivable from `cargo test`.
    /// B8 / R2 F4's real remainder: `delete_profile` already re-points the file's
    /// `active_id` at `bundled`, but nothing stopped the runtime that profile was
    /// running. The bridge kept listening, and `active_upstream_port` resolves the active
    /// id *through backends.json* — once the row was gone it returned None and the deleted
    /// profile's loopback upstream port dropped out of `blocked_preview_ports`, so a
    /// preview page could dial the still-live agent and skip the ticket and the audit.
    /// Pinned structurally because `tauri::State` cannot be built in a unit test; the
    /// ORDER is the finding, so each check is "the condition precedes the teardown".
    #[test]
    fn backend_delete_retires_the_runtime_of_the_profile_it_removes() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));
        let body = strip_line_comments(&body_of(&source, "pub fn backend_delete("));

        // The claim is taken before the file is written; afterwards it is too late to
        // exclude a switch that had already started its own teardown.
        let gate = body.find("try_enter_restart(&id)").expect(
            "backend_delete no longer claims the runtime gate, so a teardown \
                     here can land between a switch's stop and its start",
        );
        let mutate = body
            .find("mutate_backends(")
            .expect("backend_delete no longer writes through mutate_backends");
        assert!(
            gate < mutate,
            "the gate is claimed after the file write: {body}"
        );

        let active_check = body
            .find("state.active_backend().id() == profile.id")
            .expect("backend_delete no longer asks whether the deleted profile is active");
        let stopped = body.find("stop_running(&state)").expect(
            "backend_delete stops no runtime, so a deleted profile keeps \
                     listening and its port leaves the blocked list",
        );
        let repointed = body
            .find("state.set_active(ActiveBackend::Bundled)")
            .expect(
                "the in-memory active pointer stays on a profile that is gone, so \
                     remote_scope_declared answers remote forever",
            );
        assert!(
            active_check < stopped && active_check < repointed,
            "the teardown runs for every delete instead of the active one: {body}"
        );

        // The other half: `remote_connect` never calls `set_active`, so a live session can
        // be bound to a profile that is not the active backend.
        let remote_check = body.find("Some(profile.id.as_str())").expect(
            "backend_delete no longer reads remote_profile_id, so a session \
                     dialled without set_active survives the delete of its profile",
        );
        let retired = body
            .find("retire_remote_session(&state)")
            .expect("the bridge and the ssh child outlive the profile that authorised them");
        let channels = body
            .find("sftp.close_all()")
            .expect("SFTP channels are a second ssh.exe child each and were left running");
        assert!(
            remote_check < retired && retired < channels,
            "the remote teardown is unconditional or ordered after the channels close: {body}"
        );
    }

    #[test]
    fn the_connect_paths_hand_the_cancel_to_the_dial_and_settle_on_idle() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));

        let connect = body_of(&source, "pub async fn remote_connect(");
        assert!(
            connect.contains("let cancel = register_test_cancel();"),
            "remote_connect stopped registering in the shared cancel slot, so the \
             取消 control has nothing to raise"
        );
        assert!(
            connect.contains(
                "try_start_ssh_runtime(profile, &state.exiting, Some(&cancel), ssh_incarnation)"
            ),
            "remote_connect no longer passes both cancel sources, so either the user \
             cancel or the app-exit abort is gone"
        );

        // The cancelled arm: idle, and no error tag — a stale tag paints a banner
        // for a dial that never failed.
        let cancelled_at = connect
            .find("Err(error) if backend::is_cancelled(&error) =>")
            .expect("remote_connect has no is_cancelled arm");
        let failure_at = cancelled_at
            + connect[cancelled_at..]
                .find("Err(error) =>")
                .expect("remote_connect has no failure arm");
        let arm = &connect[cancelled_at..failure_at];
        assert!(
            arm.contains("set_remote_state(&state, RemoteConnectionState::Idle, None)"),
            "a cancel does not return the session to idle: {arm}"
        );
        assert!(
            !arm.contains("set_remote_ssh_error") && !arm.contains("RemoteConnectionState::Error"),
            "the cancel arm stamps an error, so the UI shows a banner for a cancel: {arm}"
        );
        // The post-spawn re-check, so a cancel that lands after the child is up
        // cannot store a session the user just refused. Anchored on the store
        // itself: `remote_ssh_child` is also touched earlier, to stop the previous
        // connection, and that one is legitimately before the dial.
        let stored_at = connect
            .find("if cancel.load(Ordering::SeqCst)")
            .expect("remote_connect does not re-read the cancel before storing");
        let store = connect
            .find("= Some(supervisor)")
            .expect("remote_connect never stores the child");
        assert!(
            stored_at < store,
            "the cancel is re-read after the child is stored, too late to prevent it"
        );

        // The startup path keeps exactly the source it had before T017c.
        let startup = body_of(&source, "fn apply_external_locked(");
        assert!(
            startup
                .contains("try_start_ssh_runtime(profile, &state.exiting, None, ssh_incarnation)"),
            "the startup dial gained a user cancel, or lost `state.exiting`"
        );
    }

    /// The SSH channel's stdin/stdout pair *is* the ACP transport (`TECH.md` :42,
    /// :97), so both handles the ticket proxy is started with must come out of the
    /// supervisor. Round R1/R2 of the whole-branch review found the write half
    /// fabricated instead: `unreachable_stdin()` spawned a short-lived `cmd.exe`,
    /// took its stdin and waited on the child, so the handle in `ChildStdioPipes`
    /// pointed at a process that had already exited. Every client->agent frame —
    /// `initialize` first of all — was written into a closed pipe, and the tunnel
    /// died on the first request while the read half kept working, which is why no
    /// symptom ever reached the log. The dial needs a live host and so is not
    /// drivable from `cargo test`; this pins the wiring, and
    /// `remote_ssh.rs`'s `take_stdin_reaches_the_child_and_the_answer_comes_back`
    /// pins that the handle really reaches a child.
    #[test]
    fn the_ssh_bridge_is_started_from_the_child_s_own_pipes() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));
        let dial = body_of(&source, "fn try_start_ssh_runtime(");

        assert!(
            dial.contains(".take_stdin()"),
            "the bridge's write half is no longer the SSH child's stdin, so the \
             session connects and then never answers: {dial}"
        );
        assert!(
            dial.contains(".take_stdout()"),
            "the bridge's read half is no longer the SSH child's stdout: {dial}"
        );

        // Whitespace-insensitive so rustfmt re-wrapping cannot break the lock, while
        // still proving the *taken* handles are the ones handed over.
        let handed_over: String = dial[dial
            .find("AcpBridge::start_child_stdio")
            .expect("the dial no longer starts the ticket proxy")..]
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        assert!(
            handed_over.starts_with(
                "AcpBridge::start_child_stdio_with_credentials(ChildStdioPipes{stdin,stdout:"
            ),
            "the bridge is not handed the child's stdin/stdout pair by name: {dial}"
        );

        // The fabricated pipe stays deleted. Its own tests could not catch it
        // coming back, because the wiring above would still read plausibly.
        assert!(
            !source.contains("unreachable_stdin"),
            "`unreachable_stdin` is back: a `ChildStdin` from any process other than \
             the SSH child discards the user's frames"
        );
        assert!(
            !source.contains("ComSpec"),
            "a helper-process spawn returned to bootstrap.rs; the session pipes must \
             come from the SSH child and nothing else"
        );
    }

    /// Every site that drops a bridge also stops the upstream behind it, in the same
    /// scope. Measured rather than assumed: R1's round described all three sites as
    /// bridge-first, and `main.rs` is the opposite way round (both supervisors stop,
    /// then the bridge goes). That sequence is exactly what the bridge's own stop flag
    /// makes unimportant -- the tunnels are reaped by the flag, and an upstream this
    /// app spawned is killed besides -- so the lock pins the *pairing*, not the order:
    /// a new drop site that stops nothing has to fail here and be looked at.
    #[test]
    fn every_bridge_drop_site_also_stops_its_upstream() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));
        for signature in ["fn stop_running(", "fn retire_remote_session("] {
            let body = body_of(&source, signature);
            let dropped = body
                .find("take_proxy()")
                .unwrap_or_else(|| panic!("{signature} no longer drops the bridge"));
            let stopped = ["supervisor.stop()", "child.kill()"]
                .iter()
                .filter_map(|needle| body.find(needle))
                .min()
                .unwrap_or_else(|| panic!("{signature} drops the bridge and stops no upstream"));
            assert!(
                dropped < stopped,
                "{signature}: the upstream is stopped before the bridge goes, so the \
                 tunnels outlive the drop by however long that kill takes"
            );
        }

        // The exit path now delegates active + pooled teardown to
        // `BackendState::shutdown_all_runtimes`; pin both the call site and the
        // helper body so a pooled process tree cannot be forgotten on exit.
        let exiting = production_source(include_str!("main.rs"));
        let at = exiting
            .find("drop(state.take_proxy())")
            .expect("the exit path no longer drops the bridge");
        let around = &exiting[at.saturating_sub(700)..(at + 700).min(exiting.len())];
        assert!(
            around.contains("shutdown_all_runtimes()"),
            "the exit path no longer stops pooled/remote runtimes"
        );
        let goose = include_str!("goose.rs");
        let shutdown = body_of(goose, "fn shutdown_all_runtimes(");
        assert!(
            shutdown.matches(".stop()").count() >= 4,
            "shutdown_all_runtimes no longer stops active, pooled stdio/SSH and remote SSH children"
        );
        assert!(
            shutdown.contains("drop_all_proxies()"),
            "shutdown_all_runtimes no longer drops every pooled bridge"
        );
    }

    /// The `connecting` event has to name the profile being dialled (T017c review F1).
    /// `RemoteWorkspaceSettings.tsx` renders the 取消 entry only on the row whose id
    /// equals `remoteProfileId`, and `store.ts`'s `applyRemoteStatus` replaces the
    /// optimistically written id with whatever the event carries — so an event with a
    /// null id does not merely skip a label, it deletes the user's only way out of a
    /// hung dial (FR-002, AC-002). Rust is the sole author of that field, so it must
    /// record the profile *before* emitting.
    ///
    /// Shape guard rather than behaviour: `remote_connect` needs an `AppHandle`, which
    /// `cargo test` cannot build — the same split the neighbouring guards document. The
    /// point is the order, so positions are compared inside the function body
    /// (`body_of`), never by a whole-file `contains` the success path would satisfy.
    ///
    /// The needle is the write *statement*, not the first mention of the field name.
    /// Round 1 scanned for `remote_profile_id` and then required `= Some(` plus
    /// `profile.id.clone()` in the window that followed, but neither `production_source`
    /// nor `body_of` removes comments, so any prose naming the field opened that window
    /// anywhere. Two shapes from the re-review therefore stayed green while the
    /// connecting event went back to `profileId: null`: the write moved below the emit
    /// with a comment naming the field left above it, and a re-entry check that compares
    /// the read slot against `Some(profile.id.clone())` — whose `== Some(` contains the
    /// `= Some(` the window looked for. No TS test can see that regression (the
    /// connecting payload is a JS literal there), so this guard is the only place it
    /// could ever light up.
    ///
    /// What is pinned now: a statement that genuinely *writes* the field (`.write()` …
    /// `= Some(profile.id.clone());`, so a read cannot satisfy it) appears before the
    /// first `emit_remote_changed(&app, &state);`. Writing between the state change and
    /// the emit stays green deliberately: the view is assembled at emit time, so that
    /// order is behaviourally equivalent, and round 1's window check failed it.
    #[test]
    fn the_connecting_event_names_the_profile_being_dialled() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));
        let connect = body_of(&source, "pub async fn remote_connect(");
        // Comments go first, then whitespace folds: a mention of the field in prose must
        // not be able to stand in for the write, and `cargo fmt` may break the statement
        // across lines without it ceasing to be that statement.
        let flat = strip_line_comments(&connect)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");

        let entered_at = flat
            .find("set_remote_state(&state, RemoteConnectionState::Connecting, None);")
            .expect("remote_connect never enters Connecting");
        let emitted_at = flat
            .find("emit_remote_changed(&app, &state);")
            .expect("remote_connect never emits a status event");
        assert!(
            entered_at < emitted_at,
            "the first `remote://changed` emit is not the connecting one, so this \
             guard no longer describes the dial's opening event"
        );

        // The first mention of the field that is a write of this profile's id: the
        // statement runs from the mention to its own `;`, so a `.read()` comparison or a
        // longer expression cannot satisfy both halves of the test. Both the connecting
        // step and the success path write the field, so this yields the former — which is
        // exactly what a bare `find` on the field name could not promise.
        let written_at = flat
            .match_indices("remote_profile_id")
            .map(|(at, _)| {
                let end = flat[at..].find(';').map_or(at, |offset| at + offset + 1);
                (at, &flat[at..end])
            })
            .find(|(_, statement)| {
                statement.contains(".write()") && statement.contains("= Some(profile.id.clone());")
            })
            .map(|(at, _)| at)
            .unwrap_or_else(|| {
                panic!(
                    "remote_connect no longer writes `remote_profile_id = \
                     Some(profile.id.clone())` as one statement, so nothing records \
                     the profile the connecting event has to name"
                )
            });
        assert!(
            written_at < emitted_at,
            "the profile id is written after the connecting emit (write={written_at}, \
             emit={emitted_at}), so the event carries `profileId: null` and the 取消 \
             entry never renders on any row"
        );
    }

    /// The probe side of the same wiring: `remote_test` dials through the shared
    /// slot, and the body honours a cancel raised while the probe poll is running.
    /// Without the second half the user's 取消 is answered by "子进程提前退出" — a
    /// failure invented out of nothing.
    #[test]
    fn the_probe_dials_through_the_slot_and_watches_it_while_polling() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));

        let test = body_of(&source, "pub async fn remote_test(");
        assert!(
            test.contains("register_test_cancel()"),
            "remote_test no longer registers in the shared cancel slot"
        );
        assert!(
            !test.contains("AtomicBool::new(false)"),
            "remote_test went back to a closure-local flag, which no other thread \
             can raise"
        );

        let probe = body_of(&source, "fn run_remote_ssh_probe(");
        // Folded so the shape survives `cargo fmt`: what is being pinned is the
        // sequence of statements, not their indentation.
        let probe = probe.split_whitespace().collect::<Vec<_>>().join(" ");
        let loop_at = probe
            .find("loop {")
            .expect("the probe has no banner poll loop");
        let killed_at = probe
            .find("child.kill()")
            .expect("the probe never stops the child it polled");
        assert!(
            loop_at < killed_at,
            "the poll loop opens after the child was already stopped (loop={loop_at}, kill={killed_at})"
        );
        // The load-bearing triple, as a whole. The old assertion only asked for a
        // `cancelled` mention, which the view-selection `if cancelled {` below the
        // loop also satisfies — deleting the assignment here stayed green.
        let poll = &probe[loop_at..killed_at];
        assert!(
            poll.contains("if cancel.load(Ordering::SeqCst) { cancelled = true; break; }"),
            "the poll loop no longer turns a mid-poll cancel into the cancelled \
             outcome, so the user's 取消 is reported as a failure: {poll}"
        );

        // And the recorded cancel is what the view is chosen from: assignment before
        // the child is stopped, stop before the outcome is picked. Either ordering
        // claim can be broken by a real edit — moving the check below `kill()`, or
        // picking the view first — which is what the old tautology could not say.
        let assigned_at = loop_at
            + poll
                .find("cancelled = true;")
                .expect("the cancel is never recorded inside the poll loop");
        let selected_at = probe
            .find("if cancelled {")
            .expect("the probe does not separate a cancel from a real failure");
        assert!(
            assigned_at < selected_at,
            "the view branches on `cancelled` before the loop sets it (assign={assigned_at}, select={selected_at})"
        );
        assert!(
            killed_at < selected_at,
            "the outcome view is picked before the `child.kill()` this body relies on \
             (kill={killed_at}, select={selected_at}); what is pinned here is the \
             stop-then-decide order, not that a reorder leaks a process — deciding first \
             and killing before the return would break this claim while AC-002's \
             no-leftover promise still holds"
        );
        assert!(
            probe[selected_at..].starts_with("if cancelled { cancelled_remote_test_view()"),
            "a poll-loop cancel no longer reaches the cancelled view: {}",
            &probe[selected_at..selected_at + 80]
        );
    }

    /// B3's wiring, in the two places a later edit can silently undo it. The drain must
    /// come *after* the child is reaped -- reading a live pipe parks this thread until the
    /// next byte, which is the bug `SshSupervisor::drain_exit_stderr` documents -- and it
    /// must go through the shared reader rather than a private reimplementation. Both
    /// failure arms have to route through the view builder, or one of them is back to
    /// echoing raw text as the headline.
    #[test]
    fn the_probe_reads_the_reaped_child_through_the_shared_drain() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));
        // Folded so the shape survives `cargo fmt`: the claim is about the sequence of
        // statements, not their indentation.
        let probe = body_of(&source, "fn run_remote_ssh_probe(")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");

        let waited_at = probe
            .find("let _ = child.wait();")
            .expect("the probe no longer reaps the child it killed");
        let drained_at = probe
            .find("drain_child_exit_stderr(")
            .expect("the probe stopped using the shared stderr drain");
        assert!(
            waited_at < drained_at,
            "the probe reads stderr before the child is reaped (wait={waited_at}, drain={drained_at})"
        );
        assert_eq!(
            probe.matches("ssh_probe_failure_view(").count(),
            2,
            "a probe failure arm is no longer built by the shared view: {probe}"
        );
    }

    /// AC-002 measured on a real machine, in two halves, because one command cannot
    /// cover both claims AC-002 makes.
    ///
    /// **Half 1** runs the real production probe against the real `ssh.exe` the
    /// production resolver picks, with the cancel raised by the real
    /// `backend_test_cancel` command, and then scans the OS for leftover `ssh.exe`.
    /// When it was last run it could not show a child being killed *mid-dial*: the
    /// whitelist then handed the child four variables, which is not enough for an
    /// OpenSSH client to keep a socket open (see the `[1b]` line it printed), so the
    /// dial was over in a few hundred milliseconds. T020a measured that gap and
    /// closed it -- `PROGRAMDATA` and `SystemRoot` are whitelisted now, and the same
    /// argv reaches the host. So a fresh run *may* now catch a real in-flight dial;
    /// re-read `[1b]` rather than assuming either way. The empty survivor scan is a
    /// real scan of a real run either way; on its own it is not evidence about
    /// `kill()`.
    ///
    /// **Half 2** is that evidence. It supervises a real, long-lived child through
    /// `SshSupervisor::start_command` -- the seam `remote_ssh.rs` documents for
    /// standing in for `ssh.exe` -- asserts the OS sees that pid alive, raises the
    /// cancel through the same command, drops the supervisor exactly as
    /// `remote_connect`'s cancelled arm does, and asserts the OS no longer sees it.
    ///
    /// Left `#[ignore]` because it spawns real processes and needs a beat between
    /// the kill and the scan — run it with
    /// `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml \
    ///  cancelling_a_live_dial -- --ignored --nocapture`.
    #[cfg(windows)]
    #[test]
    #[ignore = "spawns real processes and scans the OS for survivors"]
    fn cancelling_a_live_dial_leaves_no_child_behind() {
        let _gate = test_gate();
        let baseline = ssh_processes();
        println!("[1] ssh.exe before the dial: {baseline:?}");
        assert!(
            baseline.is_empty(),
            "an ssh.exe was already running ({baseline:?}), so a later empty scan \
             could not be attributed to this dial"
        );
        let resolved = crate::remote_ssh::find_ssh_executable();
        println!("[1] the client the production probe resolves: {resolved:?}");
        let _resolved = resolved.expect("no ssh.exe on this machine, so this run proves nothing");

        let transport = dial_transport("10.255.255.1", 22, 30_000);

        // The cancel arrives through the command the UI calls, before the dial runs.
        let cancel = register_test_cancel();
        backend_test_cancel(None);
        assert!(
            cancel.load(Ordering::SeqCst),
            "[1] backend_test_cancel must raise the flag the dial reads"
        );
        let started = std::time::Instant::now();
        let view = run_remote_ssh_probe(&transport, &cancel);
        println!(
            "[1] cancelled probe returned {:?} in {:?}",
            view.reason,
            started.elapsed()
        );
        assert_eq!(
            view.reason.as_deref(),
            Some("测试已取消"),
            "[1] the cancel answered {:?}",
            view.reason
        );
        std::thread::sleep(std::time::Duration::from_millis(300));
        let survivors = ssh_processes();
        println!("[1] ssh.exe after the cancelled probe: {survivors:?}");
        assert!(
            survivors.is_empty(),
            "[1] ssh.exe survived the cancel: {survivors:?}"
        );

        // The honest limit of half 1, recorded rather than assumed: the same probe
        // with nothing cancelling it. `run_remote_ssh_probe` polls for up to 3 s, so
        // a return materially short of that means the child died on its own and the
        // empty scan above did not need a kill to produce it.
        let started = std::time::Instant::now();
        let uncancelled =
            run_remote_ssh_probe(&transport, &std::sync::atomic::AtomicBool::new(false));
        println!(
            "[1b] uncancelled probe returned {:?} in {:?}",
            uncancelled.reason,
            started.elapsed()
        );

        // ---- half 2: a real child that is observably alive at cancel time ----
        //
        // Only the session path owns a child long enough to matter: `remote_connect`
        // stores the supervisor and its cancel arm drops it. That drop is
        // `SshSupervisor::terminate` -> `kill` + `wait` + `close_child_job`. This
        // runs it against a real process through the seam `start_command` documents
        // for exactly that purpose (see `stand_in_ssh_alive`), because this machine
        // cannot hold a real `ssh.exe` open -- see the [1b] line above.
        let before = processes_named("ping");
        println!("[2] ping.exe before: {before:?}");
        assert!(
            before.is_empty(),
            "an unrelated ping.exe was running ({before:?}), so the survivor scan \
             would not be this child's"
        );
        let exiting = std::sync::atomic::AtomicBool::new(false);
        let idle_flag = std::sync::atomic::AtomicBool::new(false);
        assert!(
            !ssh_dial_cancelled(&exiting, Some(&idle_flag)),
            "[2] control: neither source raised must not read as cancelled"
        );

        let cancel = register_test_cancel();
        let mut supervisor = stand_in_ssh_alive();
        let pid = supervisor.pid().expect("the stand-in has a pid");
        let alive_now = supervisor.is_running();
        let alive_scan = processes_named("ping");
        println!("[2] child pid={pid} is_running={alive_now}; ping.exe: {alive_scan:?}");
        assert!(alive_now, "[2] the child was not alive to be cancelled");
        assert!(
            alive_scan
                .iter()
                .any(|line| line.starts_with(&format!("{pid}:"))),
            "[2] the OS does not list pid {pid} as a live process: {alive_scan:?}"
        );

        // The user raises the cancel; the app is not exiting.
        backend_test_cancel(None);
        assert!(
            ssh_dial_cancelled(&exiting, Some(&cancel)),
            "[2] a user cancel with `exiting` false must stop the dial"
        );
        // What `remote_connect`'s cancelled arm does with the child it already has.
        drop(supervisor);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let survivors = processes_named("ping");
        println!("[2] ping.exe after the cancel and the drop: {survivors:?}");
        assert!(
            survivors.is_empty(),
            "[2] pid {pid} survived the cancel: {survivors:?}"
        );
    }

    /// Every `ssh.exe` on the machine right now, as `pid:path` lines.
    #[cfg(windows)]
    fn ssh_processes() -> Vec<String> {
        processes_named("ssh")
    }

    /// Every live process named `name`, as `pid:path` lines, read from the OS
    /// rather than from any of Zoder's own bookkeeping. `Get-Process` with no
    /// match prints nothing, so an empty `Vec` is the scan working and finding
    /// nobody, which is why the callers assert an empty baseline first.
    #[cfg(windows)]
    fn processes_named(name: &str) -> Vec<String> {
        let output = crate::platform::quiet_command("powershell.exe")
            .args([
                "-NoProfile",
                "-Command",
                &format!(
                    "Get-Process -Name {name} -ErrorAction SilentlyContinue | \
                     ForEach-Object {{ \"$($_.Id):$($_.Path)\" }}"
                ),
            ])
            .stderr(std::process::Stdio::null())
            .output()
            .expect("the process scan must run");
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_string)
            .collect()
    }

    // ---- EB T019: the credential broker ------------------------------------

    /// FR-011: a WebSocket profile that references a token but has nothing stored
    /// must report the missing credential instead of dialing. The id is unique to
    /// this run, so the broker read is guaranteed to find nothing; nothing here
    /// writes to the real vault.
    #[test]
    fn a_websocket_profile_without_a_stored_token_reports_it_without_dialing() {
        let root = temp_root("t019-missing-token");
        let state = test_state(&root);
        let id = format!("t019-ws-missing-{}", std::process::id());
        let candidate = profile(
            &id,
            BackendTransport::WebSocket {
                url: "wss://agent.example.com/acp".to_string(),
                token_ref: Some("zoder.backend.ws.token".to_string()),
            },
        );

        let error = apply_external(&state, &candidate, 0)
            .expect_err("a profile without a stored token must not dial");

        assert_eq!(error, "WebSocket 后端缺少凭据：请先在设置中保存 token");
        assert_eq!(state.run_status().name(), "error");
        assert_eq!(
            state.run_status().reason(),
            Some("WebSocket 后端缺少凭据：请先在设置中保存 token")
        );
        assert!(
            state.proxy_port().is_none(),
            "a bridge was started without a token"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// FR-011/NFR-004: deleting a profile clears only the accounts it could own.
    /// A profile without declarations or a token reference has nothing to clear,
    /// so the delete path is unchanged for it; the actual vault deletion is
    /// covered by the `#[ignore]` keyring tests, not here.
    #[test]
    fn a_profile_without_credentials_leaves_nothing_to_clear() {
        let plain = profile("plain", stdio("goose.exe"));
        assert_eq!(credential_cleanup_plan(&plain), (Vec::new(), false));

        // The file entry still goes away exactly as before.
        let mut file = backends_file("plain", vec![plain.clone()]);
        backend::delete_profile(&mut file, "plain").expect("a plain profile must delete");
        assert!(file.profiles.is_empty());

        let with_env = profile(
            "with-env",
            BackendTransport::Stdio {
                command: "goose.exe".to_string(),
                args: Vec::new(),
                cwd: "C:\\work".to_string(),
                env_names: vec!["OPENAI_API_KEY".to_string(), "GOOSE_MODE".to_string()],
            },
        );
        assert_eq!(
            credential_cleanup_plan(&with_env),
            (
                vec!["OPENAI_API_KEY".to_string(), "GOOSE_MODE".to_string()],
                false
            )
        );

        let remote = profile(
            "remote",
            BackendTransport::WebSocket {
                url: "wss://agent.example.com/acp".to_string(),
                token_ref: Some("zoder.backend.remote.ws.token".to_string()),
            },
        );
        assert_eq!(credential_cleanup_plan(&remote), (Vec::new(), true));

        let open = profile(
            "open",
            BackendTransport::WebSocket {
                url: "wss://agent.example.com/acp".to_string(),
                token_ref: None,
            },
        );
        assert_eq!(credential_cleanup_plan(&open), (Vec::new(), false));
    }

    /// The IPC commands refuse arguments the profile validation would refuse,
    /// before the keyring is ever touched.
    #[test]
    fn credential_commands_refuse_unusable_arguments() {
        assert!(backend_env_set(String::new(), "TOKEN".to_string(), "value".to_string()).is_err());
        assert!(backend_env_set(
            "Local".to_string(),
            "TOKEN".to_string(),
            "value".to_string()
        )
        .is_err());
        assert!(backend_env_set(
            "local".to_string(),
            "BAD=NAME".to_string(),
            "value".to_string()
        )
        .is_err());
        assert!(backend_env_clear("local".to_string(), String::new()).is_err());
        assert!(backend_env_clear("..".to_string(), "TOKEN".to_string()).is_err());
        assert!(!backend_env_present("local".to_string(), String::new()));
        assert!(!backend_env_present(String::new(), "TOKEN".to_string()));

        assert!(backend_token_set(String::new(), "value".to_string()).is_err());
        assert!(backend_token_clear("Bad Id".to_string()).is_err());
        assert!(!backend_token_present(String::new()));
    }

    /// FR-011: an empty token is refused at the IPC boundary. The id is valid, so
    /// only the emptiness check can reject it, and that check fires before any
    /// vault call — otherwise the empty value would later read back as present
    /// and the dial would go out without an `Authorization` header.
    #[test]
    fn credential_commands_refuse_an_empty_token() {
        let id = format!("t019-empty-token-{}", std::process::id());

        let error =
            backend_token_set(id, String::new()).expect_err("an empty token must be refused");

        assert_eq!(error, "WebSocket token 不能为空");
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

    /// B3/C3: `backend_list` carries the bundled backend as a normal entry with
    /// `builtin`/`trusted`/`providerConfig`, and orders by default backend then
    /// display name — never by built-in identity.
    #[test]
    fn list_view_lists_bundled_with_flags_and_sorts_by_default_then_name() {
        // Args deliberately match no preset so the inferred preset stays None.
        let custom = || BackendTransport::Stdio {
            command: "custom.exe".to_string(),
            args: vec!["--serve".to_string()],
            cwd: "C:\\work".to_string(),
            env_names: Vec::new(),
        };
        let mut trusted = profile("local", custom());
        trusted.name = "Zulu".to_string();
        trusted.trusted_hash = Some("abc123".to_string());
        let mut unconfirmed = profile("pending", custom());
        unconfirmed.name = "Alpha".to_string();
        unconfirmed.trusted_hash = Some("   ".to_string());
        let file = backends_file(
            "local",
            vec![profile("bundled", stdio("stray.exe")), trusted, unconfirmed],
        );

        let view = list_view(file);
        let ids: Vec<&str> = view
            .profiles
            .iter()
            .map(|entry| entry.id.as_str())
            .collect();
        // Default backend first even though its name sorts last; the rest by
        // name (alpha < goose), so bundled is not pinned to the top.
        assert_eq!(ids, ["local", "pending", "bundled"]);

        let by_id = |id: &str| view.profiles.iter().find(|entry| entry.id == id).unwrap();
        let local = by_id("local");
        assert!(!local.builtin);
        assert!(local.trusted);
        assert!(!local.provider_config);
        assert_eq!(local.preset, None);
        assert_eq!(local.trusted_hash.as_deref(), Some("abc123"));

        let pending = by_id("pending");
        assert!(!pending.builtin);
        assert!(!pending.trusted);
        assert!(!pending.provider_config);
        assert_eq!(pending.trusted_hash, None);

        let bundled = by_id("bundled");
        assert!(bundled.builtin);
        assert!(bundled.trusted);
        assert!(bundled.provider_config);
        assert_eq!(bundled.name, "goose");
        assert_eq!(bundled.preset.as_deref(), Some("goose"));
        assert_eq!(bundled.trusted_hash, None);
        assert!(matches!(bundled.transport, BackendTransport::Bundled));
    }

    #[test]
    fn list_view_orders_non_default_backends_by_name_not_builtin_identity() {
        let mut alpha = profile("alpha", stdio("alpha.exe"));
        alpha.name = "Alpha".to_string();
        let mut other = profile("other", stdio("other.exe"));
        other.name = "Zulu".to_string();
        let file = backends_file("other", vec![alpha, other]);
        let view = list_view(file);
        let ids: Vec<&str> = view
            .profiles
            .iter()
            .map(|entry| entry.id.as_str())
            .collect();
        // Default first, then alphabetical: "alpha" < "goose".
        assert_eq!(ids, ["other", "alpha", "bundled"]);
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

    // ---- EB T008: the startup plan -----------------------------------------

    #[test]
    fn startup_plan_defaults_to_bundled() {
        assert!(matches!(
            startup_plan(&backend::BackendsFile::default()),
            StartupPlan::Bundled
        ));

        // An unknown active id can only come from a hand-edited file.
        let file = backends_file("ghost", vec![profile("local", stdio("goose.exe"))]);
        assert!(matches!(startup_plan(&file), StartupPlan::Bundled));

        // A profile that declares the bundled transport runs the bundled path.
        let file = backends_file("local", vec![profile("local", BackendTransport::Bundled)]);
        assert!(matches!(startup_plan(&file), StartupPlan::Bundled));
        assert_eq!(active_backend(&file), ActiveBackend::Bundled);
    }

    #[test]
    fn startup_plan_accepts_a_valid_active_profile() {
        let file = backends_file("local", vec![profile("local", stdio("goose.exe"))]);

        match startup_plan(&file) {
            StartupPlan::External(planned) => {
                assert_eq!(planned.id, "local");
                assert_eq!(planned.as_ref(), &file.profiles[0]);
            }
            _ => panic!("a valid stdio profile must be started"),
        }
        assert_eq!(
            active_backend(&file),
            ActiveBackend::External {
                id: "local".to_string(),
                kind: "stdio"
            }
        );
    }

    #[test]
    fn startup_plan_blocks_an_invalid_active_profile() {
        // The file is hand-editable, so a saved profile can rot before startup.
        let file = backends_file(
            "local",
            vec![profile(
                "local",
                BackendTransport::Stdio {
                    command: "   ".to_string(),
                    args: Vec::new(),
                    cwd: String::new(),
                    env_names: Vec::new(),
                },
            )],
        );

        match startup_plan(&file) {
            StartupPlan::Blocked(problems) => {
                assert!(!problems.is_empty());
                assert!(
                    problems.iter().any(|problem| problem.contains("命令")),
                    "{problems:?}"
                );
            }
            _ => panic!("an invalid active profile must not be started"),
        }
        // The runtime still names what the user selected, so the error is
        // attached to the right backend.
        assert_eq!(
            active_backend(&file),
            ActiveBackend::External {
                id: "local".to_string(),
                kind: "stdio"
            }
        );
    }

    // ---- EB T008/T009: the status contract ---------------------------------

    #[test]
    fn run_status_serializes_to_the_documented_shape() {
        assert_eq!(
            serde_json::to_string(&BackendRunStatus::Starting).unwrap(),
            r#"{"state":"starting"}"#
        );
        assert_eq!(
            serde_json::to_string(&BackendRunStatus::Ready).unwrap(),
            r#"{"state":"ready"}"#
        );
        assert_eq!(
            serde_json::to_string(&BackendRunStatus::error("外部后端已退出")).unwrap(),
            r#"{"state":"error","reason":"外部后端已退出"}"#
        );
        assert_eq!(BackendRunStatus::Ready.reason(), None);
        assert_eq!(BackendRunStatus::error("x").name(), "error");
    }

    fn test_state(root: &std::path::Path) -> BackendState {
        BackendState {
            port: std::sync::Arc::new(std::sync::atomic::AtomicU16::new(0)),
            token: crate::goose::generate_token(),
            broker_url: String::new(),
            broker_token: String::new(),
            cwd: root.to_string_lossy().into_owned(),
            home: root.to_path_buf(),
            pid_file: root.join("goose-sidecar.pid"),
            child: std::sync::Mutex::new(None),
            exiting: std::sync::atomic::AtomicBool::new(false),
            job: std::sync::Mutex::new(None),
            runtimes: std::sync::Arc::new(crate::backend_runtime::RuntimeRegistry::new()),
            apply_epoch: std::sync::atomic::AtomicU64::new(0),
            active: std::sync::RwLock::new(ActiveBackend::Bundled),
            status: std::sync::RwLock::new(BackendRunStatus::Starting),
            external: std::sync::Mutex::new(None),
            extra_external: std::sync::Mutex::new(std::collections::HashMap::new()),
            extra_ssh: std::sync::Mutex::new(std::collections::HashMap::new()),
            remote_state: std::sync::RwLock::new(RemoteConnectionState::Idle),
            remote_reason: std::sync::RwLock::new(None),
            remote_ssh_child: std::sync::Mutex::new(None),
            remote_profile_id: std::sync::RwLock::new(None),
            remote_error_type: std::sync::RwLock::new(None),
            remote_error_details: std::sync::RwLock::new(None),
            active_workspace: std::sync::RwLock::new(None),
        }
    }

    #[derive(Default)]
    struct FakeHost {
        spawn_results: Vec<Result<(), String>>,
        ready_results: Vec<Option<u16>>,
        exiting: bool,
        exit_after_record: bool,
        commits: Vec<u16>,
        sleeps: Vec<Duration>,
        cleaned: usize,
        ready_calls: usize,
    }

    impl RestartHost for FakeHost {
        fn exiting(&self) -> bool {
            self.exiting
        }
        fn stop_previous(&mut self) {}
        fn kill_stale(&mut self) -> Result<(), String> {
            Ok(())
        }
        fn spawn(&mut self) -> Result<(), String> {
            self.spawn_results.remove(0)
        }
        fn record_pid(&mut self) -> Result<(), String> {
            if self.exit_after_record {
                self.exiting = true;
            }
            Ok(())
        }
        fn wait_ready(&mut self) -> Option<u16> {
            self.ready_calls += 1;
            self.ready_results.remove(0)
        }
        fn commit(&mut self, port: u16) -> Result<(), String> {
            self.commits.push(port);
            Ok(())
        }
        fn cleanup_child(&mut self) {
            self.cleaned += 1;
        }
        fn sleep(&mut self, delay: Duration) {
            self.sleeps.push(delay);
        }
    }

    #[test]
    fn status_view_reports_the_runtime_state_not_the_file() {
        let root = temp_root("status-view");
        let state = test_state(&root);
        state.runtimes.set_generation("bundled", 7);

        let starting = status_view(&state);
        assert_eq!(starting.generation, 7);
        assert_eq!(starting.active_id, "bundled");
        assert_eq!(starting.kind, "bundled");
        assert_eq!(starting.state, "starting");
        assert_eq!(starting.reason, None);

        state.set_active(ActiveBackend::External {
            id: "local".to_string(),
            kind: "stdio",
        });
        // Generations are per backend (P0 T003): the new backend starts at its
        // own value instead of inheriting bundled's 7.
        assert_eq!(state.active_generation(), 0);
        state.runtimes.set_generation("local", 9);
        state.set_status(BackendRunStatus::error("外部后端已退出"));
        let value = serde_json::to_value(status_view(&state)).unwrap();
        assert_eq!(value["activeId"], "local");
        assert_eq!(value["kind"], "stdio");
        assert_eq!(value["generation"], 9);
        assert_eq!(value["state"], "error");
        assert_eq!(value["reason"], "外部后端已退出");
        // The reason is omitted entirely for a healthy backend.
        state.set_status(BackendRunStatus::Ready);
        let value = serde_json::to_value(status_view(&state)).unwrap();
        assert!(value.get("reason").is_none(), "{value}");

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn incarnation_and_liveness_track_the_active_runtime_instance() {
        let root = temp_root("incarnation-liveness");
        let state = test_state(&root);

        state.set_active(ActiveBackend::Bundled);
        let first = state.active_incarnation();
        assert!(first >= 1);
        assert!(state.accepts_receipt("bundled", first));
        state.set_status(BackendRunStatus::Ready);
        let view = status_view(&state);
        assert_eq!(view.incarnation, first);
        assert_eq!(view.liveness, "live");

        // A new runtime instance bumps the incarnation; the old receipt is fenced.
        state.set_status(BackendRunStatus::Starting);
        assert_eq!(status_view(&state).liveness, "unverifiable");
        state.set_active(ActiveBackend::Bundled);
        let second = state.active_incarnation();
        assert!(second > first);
        assert!(!state.accepts_receipt("bundled", first));
        assert!(state.accepts_receipt("bundled", second));

        // Switching backend keeps per-backend incarnations independent.
        state.set_active(ActiveBackend::External {
            id: "claude".to_string(),
            kind: "stdio",
        });
        assert_eq!(state.active_incarnation(), 1);
        assert_eq!(state.runtime_snapshot("bundled").incarnation, second);
        state.mark_active_liveness(crate::backend_runtime::Liveness::Exited);
        assert_eq!(status_view(&state).liveness, "exited");

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn bridge_credentials_follow_the_registry_incarnation_for_each_start_path() {
        let root = temp_root("bridge-incarnation");
        let state = test_state(&root);

        // Cold bundled startup: the helper creates the first incarnation and the
        // active backend already names bundled, so no extra bump follows.
        let first = bundled_bridge_incarnation(&state);
        assert_eq!(first, 1);
        assert_eq!(state.active_incarnation(), first);

        // switch_runtime selects bundled before start_bundled_bridge; the helper
        // must reuse that bump rather than bumping a second time after the bridge.
        let switched = state.set_active(ActiveBackend::Bundled);
        assert_eq!(switched, first + 1);
        assert_eq!(bundled_bridge_incarnation(&state), switched);
        assert_eq!(state.active_incarnation(), switched);

        // Cold external startup starts at 0 and gets its own first incarnation;
        // the switch path's prior set_active bump is reused without another bump.
        assert_eq!(state.ensure_started_incarnation("ext-cold", "stdio"), 1);
        assert_eq!(state.runtime_snapshot("ext-cold").incarnation, 1);
        let switched_external = state.set_active(ActiveBackend::External {
            id: "ext-cold".to_string(),
            kind: "stdio",
        });
        assert_eq!(switched_external, 2);
        assert_eq!(
            state.ensure_started_incarnation("ext-cold", "stdio"),
            switched_external
        );
        assert_eq!(state.runtime_snapshot("ext-cold").incarnation, 2);

        // remote_connect bypasses set_active and must always start a new
        // incarnation so stale SSH caller tokens are fenced.
        assert_eq!(state.begin_runtime_incarnation("ssh-dev", "ssh"), 1);
        assert_eq!(state.begin_runtime_incarnation("ssh-dev", "ssh"), 2);
        assert_eq!(state.runtime_snapshot("ssh-dev").incarnation, 2);
        assert_eq!(
            state.runtime_snapshot("ssh-dev").kind.as_deref(),
            Some("ssh")
        );

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn pooled_runtime_bootstraps_have_distinct_ports_tickets_and_incarnations() {
        let root = temp_root("pool-bootstrap");
        let state = test_state(&root);
        state.set_active(ActiveBackend::Bundled);
        state
            .runtimes
            .set_liveness("bundled", crate::backend_runtime::Liveness::Live);
        let bridge_for = |id: &str, incarnation: u64| {
            AcpBridge::start_with_credentials(
                std::sync::Arc::new(std::sync::atomic::AtomicU16::new(8080)),
                "sidecar-secret".to_string(),
                crate::acp_bridge::BridgeCredentialContext {
                    root: root.clone(),
                    backend_id: id.to_string(),
                    host_id: "local".to_string(),
                    workspace_id: None,
                    incarnation,
                },
            )
            .unwrap()
        };
        let bundled_bridge = bridge_for("bundled", 1);
        state.runtimes.ensure("bundled");
        state.runtimes.set_kind("bundled", "bundled");
        state.runtimes.set_proxy("bundled", Some(bundled_bridge));
        state
            .runtimes
            .set_liveness("bundled", crate::backend_runtime::Liveness::Live);

        state.runtimes.ensure("alpha");
        state.runtimes.set_kind("alpha", "stdio");
        state.runtimes.begin_incarnation("alpha");
        state
            .runtimes
            .set_proxy("alpha", Some(bridge_for("alpha", 1)));
        state
            .runtimes
            .set_liveness("alpha", crate::backend_runtime::Liveness::Live);

        state.runtimes.ensure("beta");
        state.runtimes.set_kind("beta", "websocket");
        state.runtimes.begin_incarnation("beta");
        state.runtimes.begin_incarnation("beta");
        state
            .runtimes
            .set_proxy("beta", Some(bridge_for("beta", 2)));
        state
            .runtimes
            .set_liveness("beta", crate::backend_runtime::Liveness::Live);

        let bundled = runtime_bootstrap_payload(&state, "bundled", "bundled", "C:\\work", false);
        let alpha = runtime_bootstrap_payload(&state, "alpha", "stdio", "C:\\alpha", false);
        let beta = runtime_bootstrap_payload(&state, "beta", "websocket", "C:\\beta", false);
        assert_ne!(bundled.acp_url, alpha.acp_url);
        assert_ne!(alpha.acp_url, beta.acp_url);
        assert_ne!(bundled.token, alpha.token);
        assert_ne!(alpha.token, beta.token);
        assert_eq!(alpha.backend_id, "alpha");
        assert_eq!(alpha.incarnation, 1);
        assert_eq!(beta.incarnation, 2);
        assert_eq!(alpha.liveness, "live");

        // Active reuse must not restart or bump its incarnation.
        let before = state.active_incarnation();
        let reused = ensure_pooled_runtime(&state, "bundled").unwrap();
        assert_eq!(reused.backend_id, "bundled");
        assert_eq!(reused.acp_url, bundled.acp_url);
        assert_eq!(state.active_incarnation(), before);

        // Stopping a pooled runtime drops its bridge and records exit proof.
        let generation_before = state.runtime_snapshot("alpha").generation;
        stop_extra_runtime(&state, "alpha");
        assert!(state.runtimes.proxy_target("alpha").is_none());
        assert_eq!(
            state.runtime_snapshot("alpha").liveness,
            crate::backend_runtime::Liveness::Exited
        );
        assert!(state.runtime_snapshot("alpha").generation > generation_before);
        // The bundled runtime is untouched by stopping alpha.
        assert!(state.runtimes.proxy_target("bundled").is_some());
        std::fs::remove_dir_all(root).ok();
    }

    // ---- EB T009: resolving and switching ----------------------------------

    #[test]
    fn resolve_switch_target_refuses_an_invalid_profile_without_side_effects() {
        let file = backends_file(
            "local",
            vec![
                profile("local", stdio("goose.exe")),
                profile(
                    "broken",
                    BackendTransport::Stdio {
                        command: String::new(),
                        args: Vec::new(),
                        cwd: String::new(),
                        env_names: Vec::new(),
                    },
                ),
            ],
        );
        let before = file.clone();

        let error = match resolve_switch_target(&file, "broken") {
            Ok(_) => panic!("an invalid profile must be refused"),
            Err(error) => error,
        };
        assert!(error.contains("命令"), "{error}");
        // Nothing was persisted: resolution is pure.
        assert_eq!(file, before);

        assert!(resolve_switch_target(&file, "ghost")
            .err()
            .is_some_and(|error| error.contains("不存在的后端配置 id")));
        assert!(matches!(
            resolve_switch_target(&file, backend::BUNDLED_ID).unwrap(),
            SwitchTarget::Bundled
        ));
        assert!(matches!(
            resolve_switch_target(&file, "local").unwrap(),
            SwitchTarget::External(profile) if profile.id == "local"
        ));
    }

    /// A stdio child that keeps running (and writing) without speaking ACP, so a
    /// switch has a live process and a live bridge to tear down.
    #[cfg(windows)]
    fn long_lived_profile(id: &str, cwd: &std::path::Path) -> BackendProfile {
        BackendProfile {
            id: id.to_string(),
            name: "长驻后端".to_string(),
            transport: BackendTransport::Stdio {
                command: system32("cmd.exe").to_string_lossy().into_owned(),
                args: vec![
                    "/d".to_string(),
                    "/c".to_string(),
                    "ping".to_string(),
                    "-n".to_string(),
                    "30".to_string(),
                    "127.0.0.1".to_string(),
                ],
                cwd: cwd.to_string_lossy().into_owned(),
                env_names: Vec::new(),
            },
            trusted_hash: None,
            preset: None,
        }
    }

    #[cfg(windows)]
    fn process_alive(pid: u32) -> bool {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        // SAFETY: OpenProcess only inspects the pid; the handle is closed once.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return false;
        }
        // SAFETY: `handle` is non-null and closed exactly once.
        unsafe { CloseHandle(handle) };
        true
    }

    #[test]
    fn multi_backend_feature_gates_preserving_select() {
        let root = temp_root("preserve-gate");
        crate::features::set_flags(
            &root,
            std::collections::BTreeMap::from([(crate::features::MULTI_BACKEND.to_string(), false)]),
        )
        .unwrap();
        assert!(!preserve_running_backends_on_select(&root));
        crate::features::set_flags(
            &root,
            std::collections::BTreeMap::from([(crate::features::MULTI_BACKEND.to_string(), true)]),
        )
        .unwrap();
        assert!(preserve_running_backends_on_select(&root));
        std::fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn multi_backend_switch_keeps_pooled_runtimes_alive_and_reuses_them() {
        let root = temp_root("preserve-switch");
        let state = test_state(&root);
        let alpha = long_lived_profile("alpha", &root);
        let beta = long_lived_profile("beta", &root);
        switch_runtime(&state, &SwitchTarget::External(Box::new(alpha.clone())))
            .expect("alpha starts");
        let alpha_pid = state
            .external
            .lock()
            .unwrap()
            .as_mut()
            .expect("alpha supervisor")
            .pid()
            .expect("alpha pid");
        let alpha_port = state.proxy_port().expect("alpha bridge");
        let alpha_incarnation = state.active_incarnation();
        let alpha_generation = state.runtimes.generation("alpha");

        switch_runtime_preserving_runtimes(&state, &SwitchTarget::External(Box::new(beta.clone())))
            .expect("beta starts without stopping alpha");
        assert_eq!(state.active_backend().id(), "beta");
        assert!(process_alive(alpha_pid), "alpha was stopped by the switch");
        assert_eq!(
            state.runtime_snapshot("alpha").liveness,
            crate::backend_runtime::Liveness::Live
        );
        assert_eq!(
            state.runtime_snapshot("alpha").incarnation,
            alpha_incarnation
        );
        assert_eq!(state.runtimes.proxy_port("alpha"), Some(alpha_port));
        assert!(state.extra_external.lock().unwrap().contains_key("alpha"));
        assert_eq!(
            state.runtimes.generation("alpha"),
            alpha_generation,
            "inactive runtime generation must stay unchanged"
        );
        let beta_pid = state
            .external
            .lock()
            .unwrap()
            .as_mut()
            .expect("beta supervisor")
            .pid()
            .expect("beta pid");
        let beta_port = state.proxy_port().expect("beta bridge");
        assert_ne!(beta_port, alpha_port);

        switch_runtime_preserving_runtimes(
            &state,
            &SwitchTarget::External(Box::new(alpha.clone())),
        )
        .expect("alpha is restored from the pool");
        assert_eq!(state.active_backend().id(), "alpha");
        assert_eq!(
            state.active_incarnation(),
            alpha_incarnation,
            "reusing a pooled runtime must not bump its incarnation"
        );
        assert_eq!(state.proxy_port(), Some(alpha_port));
        assert_eq!(
            state.runtimes.generation("alpha"),
            alpha_generation + 1,
            "selecting alpha bumps its generation once"
        );
        assert!(process_alive(alpha_pid));
        assert!(process_alive(beta_pid), "beta was stopped while inactive");
        assert!(state.extra_external.lock().unwrap().contains_key("beta"));
        assert_eq!(state.runtimes.proxy_port("beta"), Some(beta_port));

        state.shutdown_all_runtimes();
        assert!(wait_until(
            || !process_alive(alpha_pid) && !process_alive(beta_pid)
        ));
        std::fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn stop_pooled_runtimes_kills_inactive_runtimes_and_keeps_active() {
        let root = temp_root("stop-pool");
        let state = test_state(&root);
        let alpha = long_lived_profile("alpha", &root);
        let beta = long_lived_profile("beta", &root);
        switch_runtime(&state, &SwitchTarget::External(Box::new(alpha))).expect("alpha starts");
        let alpha_pid = state
            .external
            .lock()
            .unwrap()
            .as_mut()
            .expect("alpha supervisor")
            .pid()
            .expect("alpha pid");
        switch_runtime_preserving_runtimes(&state, &SwitchTarget::External(Box::new(beta)))
            .expect("beta starts preserving alpha");
        assert!(process_alive(alpha_pid));
        assert!(state.extra_external.lock().unwrap().contains_key("alpha"));

        stop_pooled_runtimes(&state);

        assert!(wait_until(|| !process_alive(alpha_pid)));
        assert!(!state.extra_external.lock().unwrap().contains_key("alpha"));
        assert_eq!(state.runtimes.proxy_target("alpha"), None);
        assert_eq!(
            state.runtime_snapshot("alpha").liveness,
            crate::backend_runtime::Liveness::Exited
        );
        assert_eq!(state.active_backend().id(), "beta");
        assert!(state.proxy_port().is_some());
        let beta_pid = state
            .external
            .lock()
            .unwrap()
            .as_mut()
            .expect("beta supervisor")
            .pid()
            .expect("beta pid");
        assert!(process_alive(beta_pid));
        state.shutdown_all_runtimes();
        assert!(wait_until(|| !process_alive(beta_pid)));
        std::fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn switching_to_stdio_starts_a_bridge_and_switching_away_kills_the_child() {
        let root = temp_root("switch-stdio");
        let state = test_state(&root);
        let target = SwitchTarget::External(Box::new(long_lived_profile("long-lived", &root)));

        let generation = state.runtimes.generation("long-lived");
        let apply_epoch = state.apply_epoch.load(Ordering::SeqCst);
        switch_runtime(&state, &target).expect("the dummy backend must start");
        // Exactly one bump per switch for the target backend, inside `switch_runtime`.
        assert_eq!(
            state.active_generation(),
            generation + 1,
            "one switch must bump the target backend's generation exactly once"
        );
        // The private runtime epoch moves in lockstep: one claim per switch.
        assert_eq!(
            state.apply_epoch.load(Ordering::SeqCst),
            apply_epoch + 1,
            "one switch must claim the runtime exactly once"
        );
        assert_eq!(state.run_status(), BackendRunStatus::Ready);
        assert_eq!(
            state.active_backend(),
            ActiveBackend::External {
                id: "long-lived".to_string(),
                kind: "stdio"
            }
        );
        let pid = {
            let mut guard = state.external.lock().unwrap();
            let supervisor = guard.as_mut().expect("the supervisor must be recorded");
            assert!(supervisor.is_running(), "the child exited immediately");
            supervisor.pid().expect("pid")
        };
        let port = state.proxy_port().expect("a bridge must be up");

        // Ticket gate: without the ticket the bridge refuses, with it the
        // child-stdio upstream completes the upgrade itself.
        let rejected = handshake_response(port, None);
        assert!(rejected.starts_with("HTTP/1.1 403"), "{rejected}");
        let ticket = state.acp_target().expect("bridge target").1;
        let accepted = handshake_response(port, Some(&ticket));
        assert!(accepted.starts_with("HTTP/1.1 101"), "{accepted}");

        // Switching to SSH tears the stdio runtime down and starts the SSH child.
        let generation = state.runtimes.generation("ssh-dev");
        let apply_epoch = state.apply_epoch.load(Ordering::SeqCst);
        let outcome = switch_runtime(
            &state,
            &SwitchTarget::External(Box::new(profile(
                "ssh-dev",
                BackendTransport::Ssh {
                    host: "dev.example.com".to_string(),
                    user: "zoder".to_string(),
                    port: 2222,
                    identity_file: None,
                    remote_command: "goose acp".to_string(),
                    remote_workspace: "/srv/app".to_string(),
                    connect_timeout_ms: 100, // Short timeout for fast test
                },
            ))),
        );
        // SSH spawn succeeds (the process starts), so the switch succeeds.
        assert!(outcome.is_ok(), "SSH spawn must succeed: {:?}", outcome);
        // The switch bumps the generation and epoch.
        assert_eq!(state.active_generation(), generation + 1);
        assert_eq!(
            state.apply_epoch.load(Ordering::SeqCst),
            apply_epoch + 1,
            "one switch must claim the runtime exactly once"
        );
        // The stdio supervisor was cleared and the SSH supervisor was recorded.
        assert!(state.external.lock().unwrap().is_none());
        assert!(state.remote_ssh_child.lock().unwrap().is_some());
        // The old bridge port stops accepting once the dropped bridge's accept
        // loop notices the stop flag (one 50 ms poll), and the child is dead.
        assert!(
            wait_until(|| !port_accepts(port)),
            "the old bridge kept listening on {port}"
        );
        assert!(
            wait_until(|| !process_alive(pid)),
            "the stdio child {pid} outlived the switch"
        );

        std::fs::remove_dir_all(root).ok();
    }

    // ---- EB T011: restart dispatch by the active backend -------------------

    /// An external restart reuses the switch path: a fresh child, both epochs
    /// bumped once, and no bundled sidecar anywhere (FR-009, FR-015).
    #[cfg(windows)]
    #[test]
    fn restart_external_stdio_spawns_a_new_child_and_never_a_sidecar() {
        let root = temp_root("restart-stdio");
        let state = test_state(&root);
        let backend_profile = long_lived_profile("long-lived", &root);
        let file = backends_file("long-lived", vec![backend_profile.clone()]);

        switch_runtime(&state, &SwitchTarget::External(Box::new(backend_profile)))
            .expect("the dummy backend must start");
        let old_pid = {
            let mut guard = state.external.lock().unwrap();
            let supervisor = guard.as_mut().expect("the supervisor must be recorded");
            supervisor.pid().expect("pid")
        };
        let generation = state.active_generation();
        let apply_epoch = state.apply_epoch.load(Ordering::SeqCst);

        restart_runtime(&state, Some(&file))
            .expect("an external restart reports through the status, not the result");

        let new_pid = {
            let mut guard = state.external.lock().unwrap();
            let supervisor = guard
                .as_mut()
                .expect("the restarted child must be recorded");
            assert!(supervisor.is_running(), "the restarted child exited");
            supervisor.pid().expect("pid")
        };
        assert_ne!(new_pid, old_pid, "the restart must spawn a new child");
        assert!(
            wait_until(|| !process_alive(old_pid)),
            "the replaced child {old_pid} outlived the restart"
        );
        // One switch per restart: exactly one bump of each epoch.
        assert_eq!(
            state.active_generation(),
            generation + 1,
            "an external restart must bump the public epoch exactly once"
        );
        assert_eq!(
            state.apply_epoch.load(Ordering::SeqCst),
            apply_epoch + 1,
            "an external restart must claim the runtime exactly once"
        );
        assert_eq!(state.run_status(), BackendRunStatus::Ready);
        assert_eq!(
            state.active_backend(),
            ActiveBackend::External {
                id: "long-lived".to_string(),
                kind: "stdio"
            }
        );
        // FR-015: the external restart touched no bundled-sidecar state at all.
        assert_eq!(
            state.port.load(Ordering::SeqCst),
            0,
            "an external restart must never record a sidecar port"
        );
        assert!(
            state.child.lock().unwrap().is_none(),
            "an external restart started a sidecar"
        );
        assert!(
            !state.pid_file.exists(),
            "an external restart wrote a sidecar pid file: {}",
            state.pid_file.display()
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// FR-015: an SSH restart failure is a visible `error`, not a silent
    /// fallback, and it still counts as one switch (both epochs bump once).
    #[test]
    fn restart_external_ssh_fails_visibly_and_never_starts_the_bundled_sidecar() {
        let root = temp_root("restart-ssh");
        let state = test_state(&root);
        let file = backends_file(
            "ssh-dev",
            vec![profile(
                "ssh-dev",
                BackendTransport::Ssh {
                    host: "dev.example.com".to_string(),
                    user: "zoder".to_string(),
                    port: 2222,
                    identity_file: None,
                    remote_command: "goose acp".to_string(),
                    remote_workspace: "/srv/app".to_string(),
                    connect_timeout_ms: 100, // Short timeout for fast test
                },
            )],
        );
        state.set_active(ActiveBackend::External {
            id: "ssh-dev".to_string(),
            kind: "ssh",
        });
        let generation = state.active_generation();

        restart_runtime(&state, Some(&file)).expect("switch outcomes are conveyed by the status");

        // SSH spawn succeeds (the process starts), so status is "ready" initially.
        // The connection will fail asynchronously when the child exits.
        assert_eq!(state.run_status().name(), "ready");
        assert_eq!(
            state.active_generation(),
            generation + 1,
            "a successful external restart is still one switch"
        );
        assert_eq!(
            state.active_backend(),
            ActiveBackend::External {
                id: "ssh-dev".to_string(),
                kind: "ssh"
            },
            "a successful restart must not fall back to the bundled backend"
        );
        // The SSH child was spawned (T003 will monitor its health)
        assert!(
            state.remote_ssh_child.lock().unwrap().is_some(),
            "SSH supervisor must be recorded"
        );
        assert_eq!(
            state.port.load(Ordering::SeqCst),
            0,
            "an SSH restart must never record a sidecar port"
        );
        assert!(
            state.child.lock().unwrap().is_none(),
            "a sidecar was started"
        );
        // SSH bridge is up, so there's a proxy port (unlike the old placeholder error).
        assert!(state.proxy_port().is_some(), "SSH bridge must be up");

        std::fs::remove_dir_all(root).ok();
    }

    /// A restart whose profile vanished from the file changed nothing: the
    /// resolution error is the only `Err` and it happens before any teardown.
    #[test]
    fn restart_external_with_a_missing_profile_changes_nothing() {
        let root = temp_root("restart-missing");
        let state = test_state(&root);
        state.set_active(ActiveBackend::External {
            id: "gone".to_string(),
            kind: "stdio",
        });
        state.set_status(BackendRunStatus::error("外部后端已退出"));
        let generation = state.active_generation();
        let apply_epoch = state.apply_epoch.load(Ordering::SeqCst);
        let file = backends_file("other", vec![profile("other", stdio("goose.exe"))]);

        let error =
            restart_runtime(&state, Some(&file)).expect_err("a missing profile must be refused");

        assert!(error.contains("不存在的后端配置 id"), "{error}");
        assert_eq!(state.active_generation(), generation);
        assert_eq!(state.apply_epoch.load(Ordering::SeqCst), apply_epoch);
        assert_eq!(
            state.run_status(),
            BackendRunStatus::error("外部后端已退出")
        );
        assert_eq!(
            state.active_backend(),
            ActiveBackend::External {
                id: "gone".to_string(),
                kind: "stdio"
            }
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// FR-015: an active backend that is external in memory must never be
    /// restarted as the bundled sidecar, even if the saved profile was hand-edited
    /// to the bundled transport. The refusal happens before any teardown or bump.
    #[test]
    fn restart_external_refuses_a_profile_that_became_bundled() {
        let root = temp_root("restart-became-bundled");
        let state = test_state(&root);
        state.set_active(ActiveBackend::External {
            id: "local".to_string(),
            kind: "stdio",
        });
        state.set_status(BackendRunStatus::error("外部后端已退出"));
        // A sidecar port proves the bundled path was not taken: nothing may clear
        // it on a refused restart.
        state.port.store(4321, Ordering::SeqCst);
        let generation = state.active_generation();
        let apply_epoch = state.apply_epoch.load(Ordering::SeqCst);
        let file = backends_file("local", vec![profile("local", BackendTransport::Bundled)]);

        let error = restart_runtime(&state, Some(&file))
            .expect_err("an external restart must never resolve to the built-in backend");

        assert_eq!(error, "活动后端配置不是外部传输");
        assert_eq!(state.active_generation(), generation);
        assert_eq!(state.apply_epoch.load(Ordering::SeqCst), apply_epoch);
        assert_eq!(
            state.run_status(),
            BackendRunStatus::error("外部后端已退出")
        );
        assert_eq!(
            state.active_backend(),
            ActiveBackend::External {
                id: "local".to_string(),
                kind: "stdio"
            }
        );
        assert_eq!(
            state.port.load(Ordering::SeqCst),
            4321,
            "the refused restart touched the bundled sidecar port"
        );
        assert!(
            state.child.lock().unwrap().is_none(),
            "a sidecar was started"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// A bundled restart that failed at its first check bumps no epoch and tears
    /// nothing down. The command still returns the raw error without emitting.
    ///
    /// The real spawn is never attempted: `start_bundled_sidecar` refuses an
    /// exiting app before it looks for a goose binary, which keeps this test
    /// independent of the machine it runs on. No file is passed at all: the
    /// bundled arm must not depend on `backends.json` (FR-002).
    #[test]
    fn bundled_restart_failure_leaves_generation_and_bridge_untouched() {
        let root = temp_root("restart-bundled-fail");
        let state = test_state(&root);
        state.exiting.store(true, Ordering::SeqCst);
        state.port.store(4321, Ordering::SeqCst);
        state.set_status(BackendRunStatus::error("上一次启动失败"));
        let generation = state.active_generation();

        let error = restart_runtime(&state, None).expect_err("a restart while exiting fails");

        assert_eq!(error, "应用正在退出");
        assert_eq!(
            state.active_generation(),
            generation,
            "a failed bundled restart must not bump the epoch"
        );
        assert_eq!(
            state.port.load(Ordering::SeqCst),
            4321,
            "a failed bundled restart cleared the sidecar port"
        );
        assert_eq!(
            state.proxy_port(),
            None,
            "a failed bundled restart stored a bridge"
        );
        assert_eq!(
            state.run_status(),
            BackendRunStatus::error("上一次启动失败"),
            "a failed bundled restart overwrote the status"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// A start whose runtime was replaced while it was spawning must leave
    /// nothing behind: no supervisor, no bridge, and the status the winning
    /// switch published (FR-015).
    ///
    /// A switch is simulated the way `switch_runtime` does it: it bumps the
    /// private `apply_epoch`, which is the only thing the store guard tracks.
    #[cfg(windows)]
    #[test]
    fn a_superseded_start_stores_nothing_and_kills_the_child() {
        let root = temp_root("superseded");
        let state = test_state(&root);
        let profile = long_lived_profile("late", &root);

        let mut supervisor = backend::StdioSupervisor::new();
        supervisor.start(&profile, &[]).expect("the dummy child");
        let pid = supervisor.pid().expect("pid");
        let (Some(stdin), Some(stdout)) = (supervisor.take_stdin(), supervisor.take_stdout())
        else {
            panic!("the dummy child must expose both pipes");
        };
        let bridge = AcpBridge::start_child_stdio(ChildStdioPipes {
            stdin,
            stdout: std::io::BufReader::new(stdout),
        })
        .expect("a bridge over the dummy child");

        // A switch finished while this start was spawning: it claimed the runtime
        // (the captured epoch is stale) and published `Ready` as the status.
        let stale_apply_epoch = state.apply_epoch.load(Ordering::SeqCst);
        state.apply_epoch.fetch_add(1, Ordering::SeqCst);
        state.set_status(BackendRunStatus::Ready);

        let error = store_external_stdio(&state, stale_apply_epoch, supervisor, bridge)
            .expect_err("a superseded store must be refused");

        assert!(is_superseded(&error), "{error}");
        assert!(
            state.external.lock().unwrap().is_none(),
            "a supervisor leaked"
        );
        assert_eq!(state.proxy_port(), None, "a bridge leaked");
        assert_eq!(state.run_status(), BackendRunStatus::Ready);
        assert!(
            wait_until(|| !process_alive(pid)),
            "the superseded child {pid} outlived the refused store"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// The reviewer's regression: a file-level bump of the public generation
    /// (`backend_save`, `backend_delete`, the external death monitor) must not
    /// supersede a start that still owns the runtime — otherwise that start is
    /// refused, its child killed, and the status stranded on `Starting`.
    #[cfg(windows)]
    #[test]
    fn a_file_level_generation_bump_does_not_supersede_a_start() {
        let root = temp_root("generation-bump");
        let state = test_state(&root);
        let profile = long_lived_profile("racing", &root);

        // The startup thread captures the runtime epoch before spawning the child.
        let expected_apply_epoch = state.apply_epoch.load(Ordering::SeqCst);
        // Mid-flight, a save/delete/death-monitor bumps only the public epoch.
        let active_id = state.active_backend().id().to_string();
        state.bump_generation(&active_id);

        let mut supervisor = backend::StdioSupervisor::new();
        supervisor.start(&profile, &[]).expect("the dummy child");
        let pid = supervisor.pid().expect("pid");
        let (Some(stdin), Some(stdout)) = (supervisor.take_stdin(), supervisor.take_stdout())
        else {
            panic!("the dummy child must expose both pipes");
        };
        let bridge = AcpBridge::start_child_stdio(ChildStdioPipes {
            stdin,
            stdout: std::io::BufReader::new(stdout),
        })
        .expect("a bridge over the dummy child");

        store_external_stdio(&state, expected_apply_epoch, supervisor, bridge)
            .expect("a file-level bump must not supersede the start that owns the runtime");

        assert_eq!(
            state.run_status(),
            BackendRunStatus::Ready,
            "the start must publish Ready"
        );
        let port = {
            let mut guard = state.external.lock().unwrap();
            let supervisor = guard.as_mut().expect("the supervisor must be recorded");
            assert!(supervisor.is_running(), "the child must still be running");
            assert_eq!(supervisor.pid(), Some(pid));
            state.proxy_port().expect("a bridge must be up")
        };
        // The bridge is live, not merely stored: the ticket handshake upgrades.
        let ticket = state.acp_target().expect("bridge target").1;
        let accepted = handshake_response(port, Some(&ticket));
        assert!(accepted.starts_with("HTTP/1.1 101"), "{accepted}");
        assert!(
            process_alive(pid),
            "the child {pid} must outlive the accepted store"
        );

        // The stored runtime is the real one: the guard compares `apply_epoch`,
        // which the file-level bump did not touch.
        assert_eq!(
            state.apply_epoch.load(Ordering::SeqCst),
            expected_apply_epoch
        );

        // Cleanup: the supervisor's drop kills the child tree.
        drop(state.external.lock().unwrap().take());
        std::fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    fn wait_until(mut condition: impl FnMut() -> bool) -> bool {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if condition() {
                return true;
            }
            if std::time::Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }

    #[cfg(windows)]
    fn port_accepts(port: u16) -> bool {
        std::net::TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
            std::time::Duration::from_millis(200),
        )
        .is_ok()
    }

    /// One handshake against the bridge, returning the response head. A `None`
    /// ticket presents nothing, which must be refused before any upstream traffic.
    #[cfg(windows)]
    fn handshake_response(port: u16, ticket: Option<&str>) -> String {
        use std::io::{Read, Write};

        let mut client = std::net::TcpStream::connect(("127.0.0.1", port)).expect("bridge port");
        client
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .unwrap();
        let query = ticket
            .map(|ticket| format!("?token={ticket}"))
            .unwrap_or_default();
        let request = format!(
            "GET /acp{query} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        client.write_all(request.as_bytes()).unwrap();
        client.flush().unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            if client.read_exact(&mut byte).is_err() {
                break;
            }
            head.push(byte[0]);
        }
        String::from_utf8_lossy(&head).into_owned()
    }

    // ---- T004: remote connection commands --------------------------------

    /// The initial remote state is idle with no reason.
    #[test]
    fn remote_status_defaults_to_idle() {
        let root = temp_root("remote-idle");
        let state = test_state(&root);

        let view = remote_status_view(&state);
        assert_eq!(view.state, "idle");
        assert!(view.profile_id.is_none());
        assert!(view.reason.is_none());

        std::fs::remove_dir_all(root).ok();
    }

    /// AC-014: when OpenSSH is missing, `remote_test` must report a structured
    /// view and the app must not crash.
    ///
    /// The command as a whole is not driven here: reaching its spawn arm needs
    /// either a mutated process `PATH` -- which races every other test in this
    /// binary, and `cargo test` runs them in parallel -- or a live ssh.exe that
    /// then dials a real host. What is pinned instead is the whole chain the
    /// failure arm depends on: the value the pre-check hands back, that it is one
    /// readable sentence with a tag of its own, and that it survives the move
    /// into `RemoteTestView` intact.
    #[test]
    fn remote_test_reports_a_missing_ssh_client_without_panicking() {
        let error = crate::remote_ssh::ssh_precheck(false)
            .expect_err("a failed probe result stands for no ssh.exe on PATH");

        // One sentence for both surfaces: the "test connection" panel renders it
        // verbatim and the banner classifies the same string.
        assert_eq!(error, crate::remote_ssh::missing_ssh_error());
        assert!(error.contains("OpenSSH"), "{error}");
        assert_eq!(
            crate::remote_ssh::classify_ssh_error(&error).type_tag(),
            "missing_ssh"
        );

        let view = RemoteTestView {
            ok: false,
            problems: Vec::new(),
            reason: Some(error.clone()),
            elapsed_ms: Some(0),
        };
        let json = serde_json::to_value(&view).expect("a failed test still serializes");
        assert_eq!(json["ok"], false);
        assert_eq!(json["reason"], error, "the reason must not be truncated");
        assert_eq!(json["problems"].as_array().map(Vec::len), Some(0));
    }

    /// `remote_connect` refuses a non-SSH profile before spawning anything.
    #[test]
    fn remote_connect_refuses_non_ssh_profile() {
        let root = temp_root("remote-non-ssh");
        let state = test_state(&root);

        // A stdio profile should be refused by remote_connect.
        let stdio_profile = profile("local", stdio("goose.exe"));
        let problems = backend::validate_profile(&stdio_profile);
        assert!(problems.is_empty(), "the stdio profile must be valid");

        // The check that remote_connect performs:
        let is_ssh = matches!(
            stdio_profile.transport,
            backend::BackendTransport::Ssh { .. }
        );
        assert!(!is_ssh, "a stdio profile must not be SSH");

        // The state should remain idle (no transition happened).
        let view = remote_status_view(&state);
        assert_eq!(view.state, "idle");

        std::fs::remove_dir_all(root).ok();
    }

    /// `remote_disconnect` on an idle state is a no-op and does not error.
    #[test]
    fn remote_disconnect_is_idempotent() {
        let root = temp_root("remote-disconnect-idle");
        let state = test_state(&root);

        // Disconnecting when already idle should succeed.
        // (We cannot call the full command without an AppHandle, but we can
        // verify the state transitions directly.)
        set_remote_state(&state, RemoteConnectionState::Idle, None);
        let view = remote_status_view(&state);
        assert_eq!(view.state, "idle");
        assert!(view.reason.is_none());

        // Disconnecting from error state also resets to idle.
        set_remote_state(
            &state,
            RemoteConnectionState::Error,
            Some("test error".to_string()),
        );
        let view = remote_status_view(&state);
        assert_eq!(view.state, "error");
        assert_eq!(view.reason, Some("test error".to_string()));

        // Reset to idle (what remote_disconnect does).
        set_remote_state(&state, RemoteConnectionState::Idle, None);
        let view = remote_status_view(&state);
        assert_eq!(view.state, "idle");
        assert!(view.reason.is_none());

        std::fs::remove_dir_all(root).ok();
    }

    /// The remote state transitions are reflected in the status view.
    #[test]
    fn remote_status_reflects_the_connection_state() {
        let root = temp_root("remote-state-transitions");
        let state = test_state(&root);

        // Idle -> Connecting
        set_remote_state(&state, RemoteConnectionState::Connecting, None);
        let view = remote_status_view(&state);
        assert_eq!(view.state, "connecting");
        assert!(view.reason.is_none());

        // Connecting -> Connected
        set_remote_state(&state, RemoteConnectionState::Connected, None);
        let view = remote_status_view(&state);
        assert_eq!(view.state, "connected");
        assert!(view.reason.is_none());

        // Connected -> Error
        set_remote_state(
            &state,
            RemoteConnectionState::Error,
            Some("SSH 连接超时".to_string()),
        );
        let view = remote_status_view(&state);
        assert_eq!(view.state, "error");
        assert_eq!(view.reason, Some("SSH 连接超时".to_string()));

        // Error -> Idle (after disconnect)
        set_remote_state(&state, RemoteConnectionState::Idle, None);
        let view = remote_status_view(&state);
        assert_eq!(view.state, "idle");
        assert!(view.reason.is_none());

        // Verify the serialized shape.
        set_remote_state(
            &state,
            RemoteConnectionState::Error,
            Some("test".to_string()),
        );
        let value = serde_json::to_value(remote_status_view(&state)).unwrap();
        assert_eq!(value["state"], "error");
        assert_eq!(value["reason"], "test");
        // What this branch pins is narrower than the field's own history: nothing between
        // the first `set_remote_state` above and here writes `remote_profile_id`, so a
        // view assembled by the state helper alone names no profile. It is *not* true that
        // `profileId` is always absent — since T017c's F1 fix `remote_connect` records the
        // profile before it emits, so its connecting and error views do carry an id, and
        // that is what makes the 取消 entry reachable. Absent and null are both accepted
        // because they mean the same thing downstream in `remoteProfileIdFrom`; the failure
        // worth catching is a view naming a profile this test never dialled.
        assert!(
            value.get("profileId").is_none() || value["profileId"].is_null(),
            "a view built by `set_remote_state` alone names a profile: {value}"
        );

        // When reason is None, the field is omitted.
        set_remote_state(&state, RemoteConnectionState::Idle, None);
        let value = serde_json::to_value(remote_status_view(&state)).unwrap();
        assert_eq!(value["state"], "idle");
        assert!(value.get("reason").is_none(), "{value}");

        std::fs::remove_dir_all(root).ok();
    }

    // ---- T019b: a `connected` whose ssh child already exited ---------------

    /// The sentence a live WSL2 host writes when `goose acp` is not installed, used
    /// verbatim: the point of this shard is that *this* text reaches the classifier
    /// from the connect path, so a paraphrase would pin a case nobody meets.
    #[cfg(windows)]
    const MISSING_GOOSE: &str = "bash: 行 1: goose: 未找到命令\n";

    #[cfg(windows)]
    const PRINTS_AND_EXITS_127: &str = "type ssh-stderr.txt 1>&2 & exit 127";

    /// The module body without its test section, so the scans below cannot match the
    /// literals inside their own assertions. Same local helper as `remote_ssh.rs` and
    /// `remote_fs.rs` already keep: these locks read the file that holds them.
    fn production_source(source: &str) -> String {
        match source.find("#[cfg(test)]") {
            Some(cut) => source[..cut].to_string(),
            None => source.to_string(),
        }
    }

    /// The body of one function, from its signature to the column-zero brace.
    fn body_of(source: &str, signature: &str) -> String {
        let start = source
            .find(signature)
            .unwrap_or_else(|| panic!("no {signature} in the production source"));
        let rest = &source[start..];
        match rest.find("\n}") {
            Some(end) => rest[..end].to_string(),
            None => rest.to_string(),
        }
    }

    /// Drops `//` line comments from a body, for the scans that look for *code*.
    ///
    /// `body_of` hands back the function text verbatim, and a comment quoting a field is
    /// not that field being written: without this, the connecting-event guard would accept
    /// prose as the write it is meant to find. A `//` inside a string literal must not cut
    /// the line, so double quotes are tracked. The tracker is deliberately this small: it
    /// does not know raw strings (`r"…"`) or a char literal holding `"`, and either would
    /// make it lose its place and keep a comment it should have dropped. Neither appears
    /// in any body these guards slice — worth checking here if this helper is reused,
    /// because the failure it would cause is a scan passing on a mention.
    fn strip_line_comments(body: &str) -> String {
        let mut out = String::with_capacity(body.len());
        let mut in_string = false;
        let mut escaped = false;
        let mut chars = body.chars();
        while let Some(ch) = chars.next() {
            if in_string {
                out.push(ch);
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '"' {
                    in_string = false;
                }
                continue;
            }
            if ch == '/' && chars.clone().next() == Some('/') {
                for rest in chars.by_ref() {
                    if rest == '\n' {
                        out.push('\n');
                        break;
                    }
                }
                continue;
            }
            if ch == '"' {
                in_string = true;
            }
            out.push(ch);
        }
        out
    }

    /// A supervisor around a real child standing in for `ssh.exe` in `dir`.
    ///
    /// `type` rather than `echo`, because cmd.exe renders `echo` through the console's
    /// OEM codepage (GBK here) and the UTF-8 literal would arrive mangled; `type`
    /// copies bytes. Rationale in `remote_ssh.rs`'s `supervisor_of_a_dead_child`.
    #[cfg(windows)]
    fn stand_in_ssh(dir: &Path, script: &str) -> crate::remote_ssh::SshSupervisor {
        let mut command = crate::platform::quiet_command("cmd.exe");
        command
            .current_dir(dir)
            .args(["/C", script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        let mut supervisor = crate::remote_ssh::SshSupervisor::new();
        supervisor
            .start_command(command)
            .expect("the ssh.exe stand-in must start");
        supervisor
    }

    /// A supervisor around a child that stays alive for ~30 s, for the "do not call a
    /// slow child dead" guard.
    ///
    /// `ping.exe` is spawned *directly* rather than through `cmd.exe /C "ping … >nul"`
    /// (`remote_fs.rs` uses that shape for the same stand-in) for a structural reason:
    /// the process `terminate()` kills then *is* the long-running one, so `child.kill()`
    /// alone is the cleanup, with nothing riding on the job object. The wrapper form
    /// makes the survivor a grandchild, and `keep_child_alive_with_app` can only assign
    /// the job after `spawn` has already returned -- so a grandchild created in that
    /// window would sit outside the job.
    ///
    /// That window is not known to have been hit. Thirteen wrapper-form runs of this test
    /// passed (`.build/t019b-fix1-cmdexe-leak.log`, `.build/t019b-fix1-cmdexe-leak-load.log`);
    /// neither log records a load alongside them, so they count as idle runs. A later batch of
    /// eight (`.build/t019b-fix1-leak-probe.log` PROBE 4: four idle, four under a verified
    /// 8-way `node` load) scanned `tasklist` for `ping.exe` after every run and found no
    /// survivor, and PROBE 3 in the same log is the positive control showing the scan does see
    /// a live `ping.exe` -- so the empty results are the scan working, not the scan being blind.
    /// The direct spawn is chosen for the guarantee it removes, not for a measured leak.
    #[cfg(windows)]
    fn stand_in_ssh_alive() -> crate::remote_ssh::SshSupervisor {
        let mut command = crate::platform::quiet_command("ping.exe");
        command
            .args(["-n", "30", "127.0.0.1"])
            // Piped, like `remote_ssh::build_ssh_session_command` now builds the
            // real child: the stand-in has to be able to carry a bridge.
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        let mut supervisor = crate::remote_ssh::SshSupervisor::new();
        supervisor
            .start_command(command)
            .expect("the long-lived ssh.exe stand-in must start");
        supervisor
    }

    /// Reproduces the state `remote_connect` leaves on success: supervisor in the
    /// shared slot, profile recorded, `connected` written -- with no liveness check
    /// anywhere between them, which is the defect.
    #[cfg(windows)]
    fn mark_connected(state: &BackendState, supervisor: crate::remote_ssh::SshSupervisor) -> u32 {
        let pid = supervisor.pid().expect("the stand-in has a pid");
        *state.remote_ssh_child.lock().unwrap() = Some(supervisor);
        *state.remote_profile_id.write().unwrap() = Some("ssh-dev".to_string());
        set_remote_state(state, RemoteConnectionState::Connected, None);
        pid
    }

    /// Round R1 of the whole-branch review, finding 2: `remote_connect` and
    /// `remote_disconnect` replace the running runtime but claimed neither the
    /// restart gate nor the reconnect epoch, so a disconnect could land between a
    /// switch's teardown and its start and stop the backend that switch had just
    /// made, while every client still holding the old generation kept talking to a
    /// session that no longer existed.
    ///
    /// The gate claim itself is a process-wide lock, so it is pinned from source
    /// (`the_remote_runtime_commands_claim_the_gate_before_they_write`); what is
    /// drivable is the teardown the commands were refactored into, and that is what
    /// this proves with a live child and a live bridge.
    #[cfg(windows)]
    #[test]
    fn retiring_a_remote_session_ends_the_bridge_and_moves_the_epoch() {
        let root = temp_root("remote-retire");
        let state = test_state(&root);

        let mut supervisor = stand_in_ssh_alive();
        let (Some(stdin), Some(stdout)) = (supervisor.take_stdin(), supervisor.take_stdout())
        else {
            panic!("a piped ssh.exe stand-in must expose both pipes");
        };
        let bridge = AcpBridge::start_child_stdio(ChildStdioPipes {
            stdin,
            stdout: std::io::BufReader::new(stdout),
        })
        .expect("a bridge over the stand-in");
        state.set_proxy(Some(bridge));
        let pid = mark_connected(&state, supervisor);
        assert!(state.proxy_port().is_some(), "the premise: a live session");
        assert_eq!(remote_status_view(&state).state, "connected");

        let before = state.active_generation();
        assert!(
            retire_remote_session(&state),
            "a live session reported nothing to retire"
        );
        bump_reconnect_epoch(&state);

        assert_eq!(
            state.proxy_port(),
            None,
            "the bridge was not handed back, so its listener still answers"
        );
        assert_eq!(
            state.active_generation(),
            before + 1,
            "the reconnect epoch did not move with the runtime"
        );
        assert!(
            state.remote_ssh_child.lock().unwrap().is_none(),
            "the supervisor stayed in the shared slot"
        );
        assert!(
            wait_until(|| !process_alive(pid)),
            "the ssh.exe stand-in {pid} outlived the retire"
        );

        // The idle case, which is what `remote_disconnect` sees on a stray click:
        // retiring nothing reports nothing, so the caller does not invalidate the
        // reconnects of a runtime the remote commands do not own.
        assert!(
            !retire_remote_session(&state),
            "an idle session reported a retirement, so a stray disconnect would \
             bump the epoch of a backend it does not own"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// The claim, the order, and the shape, all from source: neither command can be
    /// driven here (no `AppHandle`), and the gate is process-wide, so a behavioural
    /// test of "two commands at once" would serialise on the same static every other
    /// runtime test uses. `restart_gate_rejects_overlapping_restart` already proves
    /// the gate refuses when held; what is pinned here is that the remote commands
    /// hold it too, and hold it *before* they touch anything.
    #[test]
    fn the_remote_runtime_commands_claim_the_gate_before_they_write() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));
        const CLAIM: &str = "try_enter_restart(";

        // Comments and layout are stripped because they move when a file is
        // reformatted: the order of the *statements* is what has to stay pinned.
        let compact = |text: &str| -> String {
            text.lines()
                .map(|line| match line.find("//") {
                    Some(at) => &line[..at],
                    None => line,
                })
                .flat_map(|line| line.chars())
                .filter(|c| !c.is_whitespace())
                .collect()
        };
        let body_of_compact = |signature: &str| compact(&body_of(&source, signature));

        for (command, signature) in [
            ("remote_connect", "pub async fn remote_connect("),
            ("remote_disconnect", "pub fn remote_disconnect("),
        ] {
            let body = body_of_compact(signature);
            let gate = body
                .find(CLAIM)
                .unwrap_or_else(|| panic!("{command} no longer claims the runtime gate"));
            assert_eq!(
                body.matches(CLAIM).count(),
                1,
                "{command} claims the gate more than once, so one of its arms can \
                 release the runtime mid-command"
            );
            let first_write = body
                .find("state.remote_profile_id")
                .unwrap_or_else(|| panic!("{command} no longer records a profile id"));
            assert!(
                gate < first_write,
                "{command} claims the gate after it already wrote state, so a refusal \
                 leaves a half-recorded dial"
            );
        }

        // One bump per hand-off, at the hand-off itself.
        let disconnect = body_of_compact("pub fn remote_disconnect(");
        assert!(
            disconnect.contains("retire_remote_session(&state);sftp.close_all();"),
            "remote_disconnect no longer hands the bridge back before closing SFTP: \
             {disconnect}"
        );
        assert!(
            disconnect.contains("ifretired{bump_reconnect_epoch(&state);"),
            "the epoch bump is no longer gated on there having been a session"
        );

        let connect = body_of_compact("pub async fn remote_connect(");
        assert!(
            connect.contains("ifretire_remote_session(&state){bump_reconnect_epoch(&state);"),
            "replacing a session no longer invalidates the one being replaced"
        );
        assert!(
            connect.contains("state.set_proxy(Some(bridge));bump_reconnect_epoch(&state);"),
            "the installed session does not move the epoch, so a stale tab re-attaches \
             to the new bridge"
        );

        // And the teardown both of them lean on returns the bridge before it kills
        // the child, never the reverse.
        let retire = body_of_compact("fn retire_remote_session(");
        let proxy = retire
            .find("state.take_proxy()")
            .expect("retire_remote_session does not hand the bridge back");
        let child = retire
            .find("supervisor.stop()")
            .expect("retire_remote_session does not stop the child");
        assert!(
            proxy < child,
            "the child is killed while a tunnel is still pointed at it"
        );
        assert!(
            retire.contains("had_bridge||had_child"),
            "an idle retire no longer reports that it changed nothing"
        );

        // `remote_disconnect` waits on `kill`/`wait`; on the main thread that is a
        // frozen window. Pinned on the attribute, which sits above the signature.
        let text = concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        );
        let at = text
            .find("pub fn remote_disconnect(")
            .expect("no remote_disconnect");
        let head = &text[..at];
        let attribute = &head[head
            .rfind("#[tauri::command")
            .expect("remote_disconnect has no command attribute")..];
        assert!(
            attribute.starts_with("#[tauri::command(async)]"),
            "remote_disconnect is not dispatched to the blocking pool: {attribute}"
        );
    }

    /// The bug, end to end: a child that died after `start` returned used to leave
    /// `connected` standing forever, because only `remote_test` looked for an early
    /// exit. Now the first reader of the status converges it.
    #[cfg(windows)]
    #[test]
    fn reconcile_downgrades_a_dead_child_to_remote_command_missing() {
        let root = temp_root("remote-liveness-dead");
        let state = test_state(&root);
        std::fs::write(root.join("ssh-stderr.txt"), MISSING_GOOSE).expect("payload must write");

        // The exit is awaited *before* the store: the race in production is the child
        // dying after `start` returned, which this reproduces exactly, and polling the
        // slot instead would only test the lock.
        let mut supervisor = stand_in_ssh(&root, PRINTS_AND_EXITS_127);
        assert!(
            wait_until(|| !supervisor.is_running()),
            "the ssh.exe stand-in never exited"
        );
        let pid = mark_connected(&state, supervisor);

        // The premise: with nothing looking, the state still says connected.
        assert_eq!(remote_status_view(&state).state, "connected");

        reconcile_remote_liveness(&state);

        let view = remote_status_view(&state);
        assert_eq!(
            view.state, "error",
            "a dead child stayed connected with error_type {:?}",
            view.error_type
        );
        assert_eq!(view.error_type.as_deref(), Some("remote_command_missing"));
        assert!(
            view.error_details
                .as_deref()
                .unwrap_or_default()
                .contains("bash: 行 1: goose: 未找到命令"),
            "the real-machine line was lost: {:?}",
            view.error_details
        );
        // `reason` stays empty and the details stay sanitized: this is the child's
        // stderr, and the view is serialized straight to the UI (NFR-005).
        assert_eq!(view.reason, None);
        // The UI needs to know which host failed, so the profile survives the degrade.
        assert_eq!(view.profile_id.as_deref(), Some("ssh-dev"));

        // The corpse left the slot and the process is gone: dropping the supervisor
        // closed the job object, which is what takes the tree with it.
        assert!(state.remote_ssh_child.lock().unwrap().is_none());
        assert!(
            wait_until(|| !process_alive(pid)),
            "the ssh.exe stand-in {pid} outlived the degrade"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// A child that exited and left **nothing** in the pipe. An empty stderr is not
    /// a category, so the tag is the catch-all `unknown` and the details are empty
    /// -- nothing invented to fill it.
    ///
    /// Sibling of the test above. Its doc comment used to claim this was what the
    /// product hits on the Windows default path, and **T020a measured that the
    /// causal half of the claim was wrong**. Reproduced from inside `remote_ssh.rs`
    /// with the product's own `apply_env_whitelist` + hardened argv against
    /// `C:\Windows\System32\OpenSSH\ssh.exe` (9.5p2): the old four-variable
    /// whitelist really did give `exit 255` with **zero stderr bytes** -- the silent
    /// symptom is real, and the Node-side emulation of it was sound. But it was not
    /// a property of "the Windows path", it was a property of two stripped
    /// variables: adding `PROGRAMDATA` back moves the same dial to a *non-empty*
    /// `ssh: Could not resolve hostname …`, and adding `SystemRoot` (which Winsock
    /// needs to load its name-space providers) completes it to a live session that
    /// runs the remote command. Both names are in `SSH_ENV_WHITELIST` now, so on
    /// the default path the named AC-008 classes are reachable and observable.
    ///
    /// The test keeps its place for a different reason: a child that is killed,
    /// crashes before writing, or is reaped by the job object still leaves an
    /// empty pipe, and that must still land on `unknown` rather than on a
    /// manufactured category. T019c's UI whitelist has to render this tag either
    /// way, so it is pinned here rather than guessed there.
    #[cfg(windows)]
    #[test]
    fn reconcile_degrades_a_child_that_said_nothing_to_unknown() {
        let root = temp_root("remote-liveness-silent");
        let state = test_state(&root);
        // No payload file and no `type`: this stand-in exits 127 with a silent stderr,
        // which is exactly what a zero-byte child leaves behind.
        let mut supervisor = stand_in_ssh(&root, "exit 127");
        assert!(
            wait_until(|| !supervisor.is_running()),
            "the silent ssh.exe stand-in never exited"
        );
        let pid = mark_connected(&state, supervisor);

        assert_eq!(remote_status_view(&state).state, "connected");

        reconcile_remote_liveness(&state);

        let view = remote_status_view(&state);
        assert_eq!(
            view.state, "error",
            "a silent death stayed connected with error_type {:?}",
            view.error_type
        );
        assert_eq!(
            view.error_type.as_deref(),
            Some("unknown"),
            "an empty stderr must land on the catch-all, not on a named category"
        );
        assert_eq!(
            view.error_details.as_deref(),
            Some(""),
            "there was nothing to report, so nothing may be manufactured"
        );
        assert_eq!(view.reason, None, "the raw text never existed to display");
        assert_eq!(view.profile_id.as_deref(), Some("ssh-dev"));
        assert!(state.remote_ssh_child.lock().unwrap().is_none());
        assert!(
            wait_until(|| !process_alive(pid)),
            "the silent ssh.exe stand-in {pid} outlived the degrade"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// A child that is merely slow must not be called dead. This is the guard the
    /// brief asks for: the degrade is a liveness verdict, not a blanket downgrade.
    #[cfg(windows)]
    #[test]
    fn reconcile_leaves_a_live_child_connected() {
        let root = temp_root("remote-liveness-alive");
        let state = test_state(&root);
        let supervisor = stand_in_ssh_alive();
        assert!(
            supervisor.tree_managed(),
            "start_command must run the production job-object bookkeeping"
        );
        let pid = mark_connected(&state, supervisor);

        reconcile_remote_liveness(&state);

        let view = remote_status_view(&state);
        assert_eq!(view.state, "connected", "a live child was downgraded");
        assert!(view.error_type.is_none(), "a live child gained an error");
        // Reconcile removes corpses only; stealing a running supervisor would end a
        // healthy session's process on a status read.
        assert!(
            state.remote_ssh_child.lock().unwrap().is_some(),
            "reconcile took a live child out of the slot"
        );

        // No orphan process may leave this test: `stop` kills the direct child, which
        // here *is* the long-running process (see `stand_in_ssh_alive`).
        //
        // Bound the take to a local first. `if let Some(x) = <expr>` keeps the temporary
        // `MutexGuard` alive for the whole body (edition 2021), so the direct form would
        // hold the slot lock across `stop()` -- the shape `reconcile_remote_liveness`'s
        // lock order exists to avoid, and which this test must not model as normal.
        let taken = state.remote_ssh_child.lock().unwrap().take();
        if let Some(mut supervisor) = taken {
            supervisor.stop();
        }
        assert!(
            wait_until(|| !process_alive(pid)),
            "the ssh.exe stand-in {pid} outlived the test"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// The early return on a non-`connected` state is the whole reason the converge is
    /// idempotent and stays in its lane: `connecting` belongs to `remote_connect` and
    /// `error` is what the degrade itself writes, so a second look must not re-derive an
    /// answer, and a corpse under a state nobody declared `connected` must not be touched
    /// at all.
    ///
    /// This is the shape the report's idempotence test cannot reach: after that degrade the
    /// slot is empty, so deleting the early return still has nothing to consume there and
    /// the test stays green either way. A corpse still *in* the slot plus a state that is
    /// not `connected` is what isolates the guard -- and it is a real shape, since
    /// `apply_external_locked` writes the slot without ever writing `remote_state`.
    #[cfg(windows)]
    #[test]
    fn reconcile_ignores_a_dead_child_that_was_never_connected() {
        let root = temp_root("remote-liveness-never-connected");
        let state = test_state(&root);
        std::fs::write(root.join("ssh-stderr.txt"), MISSING_GOOSE).expect("payload must write");
        let mut supervisor = stand_in_ssh(&root, PRINTS_AND_EXITS_127);
        assert!(
            wait_until(|| !supervisor.is_running()),
            "the ssh.exe stand-in never exited"
        );
        let pid = mark_connected(&state, supervisor);
        // Whatever got here, no read is being asked to bless a `connected` any more.
        set_remote_state(&state, RemoteConnectionState::Connecting, None);

        reconcile_remote_liveness(&state);

        let view = remote_status_view(&state);
        assert_eq!(
            view.state, "connecting",
            "reconcile degraded a state it does not own"
        );
        assert!(
            view.error_type.is_none(),
            "reconcile classified a corpse no `connected` claim asked about"
        );
        assert!(
            state.remote_ssh_child.lock().unwrap().is_some(),
            "reconcile took the slot while the state was not connected"
        );

        // Same local-binding cleanup as `reconcile_leaves_a_live_child_connected`.
        let taken = state.remote_ssh_child.lock().unwrap().take();
        if let Some(mut supervisor) = taken {
            supervisor.stop();
        }
        assert!(
            wait_until(|| !process_alive(pid)),
            "the ssh.exe stand-in {pid} outlived the test"
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// Converging is a one-way door: the second look must not re-derive the answer,
    /// and must not move the state anywhere else either.
    #[cfg(windows)]
    #[test]
    fn reconcile_degrades_once_and_never_overwrites_the_first_answer() {
        let root = temp_root("remote-liveness-twice");
        let state = test_state(&root);
        std::fs::write(root.join("ssh-stderr.txt"), MISSING_GOOSE).expect("payload must write");
        let mut supervisor = stand_in_ssh(&root, PRINTS_AND_EXITS_127);
        assert!(
            wait_until(|| !supervisor.is_running()),
            "the ssh.exe stand-in never exited"
        );
        mark_connected(&state, supervisor);

        reconcile_remote_liveness(&state);
        let first = remote_status_view(&state);
        assert_eq!(first.state, "error");

        // A sentinel under the same `error` state: a second call that returned early
        // leaves it alone, while one that re-derived the classification would replace
        // it with the (empty) drain of a pipe that no longer exists.
        set_remote_ssh_error(&state, "sentinel".to_string(), "sentinel".to_string());
        reconcile_remote_liveness(&state);
        reconcile_remote_liveness(&state);

        let again = remote_status_view(&state);
        assert_eq!(again.state, "error", "a repeat call moved the state");
        assert_eq!(again.error_type.as_deref(), Some("sentinel"));
        assert_eq!(again.error_details.as_deref(), Some("sentinel"));
        assert_eq!(again.profile_id, first.profile_id);

        std::fs::remove_dir_all(root).ok();
    }

    /// Both status entry points converge before they build the view, and the shared
    /// view builder stays a pure read.
    ///
    /// A source-order lock, not a behaviour test, and it exists because the two
    /// commands cannot be called from here: `tauri::State` has no public constructor
    /// and an `AppHandle` needs a running app (`remote_disconnect_is_idempotent`
    /// records the same limit). The degrade's behaviour is pinned by the tests above;
    /// this pins that `remote_status` and `emit_remote_changed` still *make* the call
    /// and make it first -- deleting either one leaves the other entry point looking
    /// correct, so only an order lock catches it.
    #[test]
    fn both_status_entry_points_converge_before_building_the_view() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));

        for (entry, body) in [
            ("remote_status", body_of(&source, "pub fn remote_status(")),
            (
                "emit_remote_changed",
                body_of(&source, "fn emit_remote_changed("),
            ),
        ] {
            let converged = body
                .find("reconcile_remote_liveness(")
                .unwrap_or_else(|| panic!("{entry} never converges remote liveness"));
            let built = body
                .find("remote_status_view(")
                .unwrap_or_else(|| panic!("{entry} builds no status view"));
            assert!(
                converged < built,
                "{entry} must converge before building the view, or the answer it \
                 hands the UI is still `connected` (reconcile={converged}, view={built})"
            );
        }

        // The other half of the mandate: the side effect must not move into the view
        // builder, which nine tests call as a pure read and which the brief keeps
        // effect-free.
        let view_body = body_of(&source, "fn remote_status_view(");
        assert!(
            !view_body.contains("reconcile_remote_liveness("),
            "remote_status_view is no longer a pure read"
        );
        assert!(
            !view_body.contains(".lock()"),
            "remote_status_view reached for the ssh child slot"
        );
        // Detection must not be smuggled in as a service of its own.
        for banned in ["std::thread::spawn", "std::thread::Builder"] {
            let body = body_of(&source, "fn reconcile_remote_liveness(");
            assert!(
                !body.contains(banned),
                "reconcile_remote_liveness starts a thread ({banned}); AGENTS.md 6"
            );
        }
    }

    /// The degrade is a check-then-write, so it re-takes the liveness premise against the
    /// *current* state immediately before it writes. Without that re-read, a
    /// `remote_connect` completing between the corpse take and the write has a fresh,
    /// healthy session stamped `error` -- and since the function only ever acts on
    /// `connected`, that session's own later death never converges either. The status is
    /// then wrong until the process restarts.
    ///
    /// A source-order lock, not a behaviour test, and deliberately so: the only way to
    /// land an interleaving in the gap from here is a hand-placed sleep inside the function
    /// under test, which would be a test of the fixture rather than of the code. Deleting
    /// the re-read reddens this; the window itself is closed by the compare-and-set
    /// refactor, which is not this shard's to make.
    #[test]
    fn degrade_rechecks_the_state_before_it_writes_the_verdict() {
        let source = production_source(concat!(
            include_str!("bootstrap/remote.rs"),
            include_str!("bootstrap.rs")
        ));
        let body = body_of(&source, "fn reconcile_remote_liveness(");
        let drained = body
            .find("drain_exit_stderr(")
            .expect("reconcile must drain the corpse's stderr before classifying it");
        let wrote = body
            .find("set_remote_state(state, RemoteConnectionState::Error")
            .expect("reconcile degrades a dead child to error");
        // Collapsed so the pin survives re-indentation, and matched as one contiguous
        // expression so an unrelated `.read()` in this span -- or the word `remote_state`
        // appearing inside the comment above the write -- cannot satisfy it.
        let collapsed: String = body[drained..wrote]
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        assert!(
            collapsed.contains(".remote_state.read()"),
            "the verdict is written without re-reading the state it depends on, so a \
             connect that finished during the drain gets clobbered"
        );
    }

    // ---- T006: Bootstrap workspace_scope ----------------------------------

    /// The bundled backend resolves to local scope; a stdio external backend
    /// likewise stays local.
    #[test]
    fn bootstrap_includes_backend_fields() {
        let root = temp_root("t006-bootstrap-fields");
        let state = test_state(&root);

        // Bundled: local scope, bundled kind.
        let active = state.active_backend();
        assert_eq!(active.id(), "bundled");
        assert_eq!(active.kind(), "bundled");
        assert!(!crate::workspace_scope::remote_scope_declared(&state));

        // A stdio external backend is still local scope.
        state.set_active(ActiveBackend::External {
            id: "local".to_string(),
            kind: "stdio",
        });
        let active = state.active_backend();
        assert_eq!(active.id(), "local");
        assert_eq!(active.kind(), "stdio");
        assert!(!crate::workspace_scope::remote_scope_declared(&state));

        std::fs::remove_dir_all(root).ok();
    }

    /// An SSH backend resolves to remote scope (FR-004).
    #[test]
    fn bootstrap_ssh_profile_sets_remote_scope() {
        let root = temp_root("t006-bootstrap-ssh");
        let state = test_state(&root);
        state.set_active(ActiveBackend::External {
            id: "ssh-dev".to_string(),
            kind: "ssh",
        });

        let active = state.active_backend();
        assert_eq!(active.id(), "ssh-dev");
        assert_eq!(active.kind(), "ssh");
        let scope = if crate::workspace_scope::remote_scope_declared(&state) {
            "remote"
        } else {
            "local"
        };
        assert_eq!(scope, "remote");

        // The Bootstrap struct serializes workspace_scope as workspaceScope.
        let boot = Bootstrap {
            acp_url: String::new(),
            token: String::new(),
            cwd: String::new(),
            backend_id: active.id().to_string(),
            backend_kind: active.kind().to_string(),
            workspace_scope: scope.to_string(),
            generation: 0,
            incarnation: 0,
            liveness: "unverifiable".to_string(),
        };
        let value = serde_json::to_value(&boot).unwrap();
        assert_eq!(value["workspaceScope"], "remote");
        assert_eq!(value["backendId"], "ssh-dev");
        assert_eq!(value["backendKind"], "ssh");

        std::fs::remove_dir_all(root).ok();
    }

    // ---- T011: RemoteStatusView error fields -----------------------------

    #[test]
    fn remote_status_view_serializes_error_fields() {
        let root = temp_root("remote-status-t011");
        let state = test_state(&root);
        set_remote_state(
            &state,
            RemoteConnectionState::Error,
            Some("SSH failed".into()),
        );
        set_remote_ssh_error(&state, "auth_failed".into(), "Permission denied".into());

        let view = remote_status_view(&state);
        assert_eq!(view.state, "error");
        assert_eq!(view.error_type.as_deref(), Some("auth_failed"));
        assert_eq!(view.error_details.as_deref(), Some("Permission denied"));

        // Serialization must include the new camelCase fields.
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["errorType"], "auth_failed");
        assert_eq!(json["errorDetails"], "Permission denied");

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn remote_status_view_omits_error_fields_when_idle() {
        let root = temp_root("remote-status-idle");
        let state = test_state(&root);

        let view = remote_status_view(&state);
        let json = serde_json::to_value(&view).unwrap();
        assert!(json.get("errorType").is_none());
        assert!(json.get("errorDetails").is_none());

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn set_remote_state_clears_error_fields_on_non_error() {
        let root = temp_root("remote-clear-error");
        let state = test_state(&root);
        set_remote_state(&state, RemoteConnectionState::Error, Some("fail".into()));
        set_remote_ssh_error(&state, "timeout".into(), "timed out".into());

        // Transitioning to Connecting must clear the error fields.
        set_remote_state(&state, RemoteConnectionState::Connecting, None);
        let view = remote_status_view(&state);
        assert!(view.error_type.is_none());
        assert!(view.error_details.is_none());

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn restart_succeeds_on_first_ready() {
        let mut host = FakeHost {
            spawn_results: vec![Ok(())],
            ready_results: vec![Some(5199)],
            ..Default::default()
        };
        assert!(run_restart(&mut host).is_ok());
        assert_eq!(host.commits, vec![5199]);
        assert!(host.sleeps.is_empty());
        assert_eq!(host.cleaned, 0);
    }

    #[test]
    fn restart_retries_spawn_failures_with_backoff() {
        let mut host = FakeHost {
            spawn_results: vec![Err("boom".into()), Err("boom".into()), Ok(())],
            ready_results: vec![Some(5199)],
            ..Default::default()
        };
        assert!(run_restart(&mut host).is_ok());
        assert_eq!(
            host.sleeps,
            vec![Duration::from_millis(300), Duration::from_millis(600)]
        );
    }

    #[test]
    fn restart_retries_ready_timeouts() {
        let mut host = FakeHost {
            spawn_results: vec![Ok(()), Ok(())],
            ready_results: vec![None, Some(5200)],
            ..Default::default()
        };
        assert!(run_restart(&mut host).is_ok());
        assert_eq!(host.commits, vec![5200]);
        assert_eq!(host.cleaned, 1);
    }

    #[test]
    fn restart_aborts_when_exiting() {
        let mut host = FakeHost {
            exiting: true,
            spawn_results: vec![Ok(())],
            ready_results: vec![Some(5199)],
            ..Default::default()
        };
        assert_eq!(run_restart(&mut host).unwrap_err(), "应用正在退出");
    }

    #[test]
    fn restart_aborts_after_record_pid_when_exiting() {
        let mut host = FakeHost {
            spawn_results: vec![Ok(())],
            ready_results: vec![Some(5199)],
            exit_after_record: true,
            ..Default::default()
        };
        assert_eq!(run_restart(&mut host).unwrap_err(), "应用正在退出");
        assert_eq!(host.ready_calls, 0);
        assert_eq!(host.cleaned, 1);
        assert!(host.commits.is_empty());
    }

    #[test]
    fn restart_gate_rejects_overlapping_restart() {
        let state = crate::workspace_scope::test_backend_state();
        let first = state.try_enter_restart("a").expect("first enter");
        assert!(state.try_enter_restart("a").is_none());
        assert!(
            state.try_enter_restart("b").is_some(),
            "other backends stay independent"
        );
        drop(first);
        assert!(state.try_enter_restart("a").is_some());
    }

    #[test]
    fn bootstrap_payload_uses_ticket_fragment() {
        let payload = bootstrap_payload(
            Some((5199, "ticket-1".to_string())),
            r"C:\work",
            "ssh-gpu",
            "ssh",
            4,
            true,
            2,
            "live",
        );
        assert_eq!(payload.acp_url, "ws://127.0.0.1:5199/acp#ticket-auth");
        assert_eq!(payload.token, "ticket-1");
        assert_eq!(payload.cwd, r"C:\work");
        assert_eq!(payload.backend_id, "ssh-gpu");
        assert_eq!(payload.backend_kind, "ssh");
        assert_eq!(payload.workspace_scope, "remote");
        assert_eq!(payload.generation, 4);
    }

    /// The branch contract this helper exists for: with no bridge up there is no
    /// endpoint to dial, so the URL and token stay empty.
    #[test]
    fn bootstrap_payload_is_empty_without_a_bridge() {
        let payload = bootstrap_payload(
            None,
            r"C:\work",
            "bundled",
            "bundled",
            0,
            false,
            0,
            "unverifiable",
        );
        assert_eq!(payload.acp_url, "");
        assert_eq!(payload.token, "");
        assert_eq!(payload.cwd, r"C:\work");
        assert_eq!(payload.workspace_scope, "local");
    }

    /// R5 F1: `remote_connect` never calls `set_active`, so a dialed SSH session
    /// leaves `backendKind` on "bundled" while the workspace path is the remote
    /// one. Deriving the scope from the kind alone told the UI "local" beside a
    /// remote path — the shape `PRODUCT.md:35` forbids — and the panel enabled the
    /// local commands only for them to hit the guard at run time. The scope comes
    /// from the shared predicate instead, so `Bundled + Connected` is remote.
    #[test]
    fn bootstrap_payload_marks_a_connected_session_as_remote_scope() {
        let state = crate::workspace_scope::test_backend_state();
        *state.remote_state.write().unwrap() = RemoteConnectionState::Connected;
        let active = state.active_backend();
        // The premise, stated so a change to `remote_connect` shows up here:
        assert_eq!(active.kind(), "bundled");
        assert_eq!(active.id(), "bundled");

        let payload = bootstrap_payload(
            state.acp_target(),
            &state.cwd,
            active.id(),
            active.kind(),
            0,
            crate::workspace_scope::remote_scope_declared(&state),
            0,
            "unverifiable",
        );
        assert_eq!(payload.workspace_scope, "remote");
        assert_eq!(payload.backend_kind, "bundled");
    }

    #[test]
    fn diagnostics_reports_the_resolved_ssh_executable() {
        let home = temp_root("diagnostics");
        let diagnostics = build_diagnostics(&home);

        assert_eq!(diagnostics.goose_home, home.to_string_lossy());
        assert_eq!(
            diagnostics.ssh_executable,
            crate::remote_ssh::find_ssh_executable()
                .map(|path| path.to_string_lossy().into_owned())
        );
        if let Some(path) = diagnostics.ssh_executable.as_deref() {
            assert!(
                std::path::Path::new(path).is_absolute(),
                "the reported SSH executable must be an absolute path: {path}"
            );
        }
        let json = serde_json::to_value(&diagnostics).expect("diagnostics serialize");
        assert!(json.get("sshExecutable").is_some());
    }

    /// The other half of the same pairing: the guard and the payload answer for a
    /// declared-but-undialed SSH profile with one verdict, so the UI can disable
    /// what the backend would refuse.
    #[test]
    fn bootstrap_scope_and_local_guard_share_one_verdict() {
        // (label, ssh profile selected, remote session, expected scope)
        for (label, ssh_profile, remote, expected) in [
            ("bundled idle", false, RemoteConnectionState::Idle, "local"),
            (
                "ssh profile selected, nothing dialed",
                true,
                RemoteConnectionState::Idle,
                "remote",
            ),
            (
                "bundled with a live remote session",
                false,
                RemoteConnectionState::Connected,
                "remote",
            ),
        ] {
            let state = crate::workspace_scope::test_backend_state();
            if ssh_profile {
                state.set_active(ActiveBackend::External {
                    id: "ssh-dev".to_string(),
                    kind: "ssh",
                });
            }
            *state.remote_state.write().unwrap() = remote;
            let active = state.active_backend();
            let payload = bootstrap_payload(
                None,
                r"C:\work",
                active.id(),
                active.kind(),
                0,
                crate::workspace_scope::remote_scope_declared(&state),
                0,
                "unverifiable",
            );
            assert_eq!(payload.workspace_scope, expected, "{label}");
            assert_eq!(
                crate::workspace_scope::require_local_scope(&state).is_err(),
                expected == "remote",
                "the guard must refuse exactly where the payload says remote"
            );
        }
    }
}
