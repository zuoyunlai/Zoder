use std::fs::File;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const GOOSE_PROVIDER: &str = "zoder-deepseek";
pub const GOOSE_MODEL: &str = "deepseek-flash";

/// Cold starts on encrypted or redirected profiles can take longer than 6s.
pub const SIDECAR_READY_TIMEOUT: Duration = Duration::from_secs(10);

/// The backend the app intends to run. `kind` uses the same strings as
/// `backend::transport_kind`: "stdio" | "websocket" | "ssh".
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ActiveBackend {
    Bundled,
    External { id: String, kind: &'static str },
}

impl ActiveBackend {
    /// `"bundled"` for the built-in sidecar, the profile id otherwise.
    pub fn id(&self) -> &str {
        match self {
            ActiveBackend::Bundled => crate::backend::BUNDLED_ID,
            ActiveBackend::External { id, .. } => id,
        }
    }

    /// `"bundled"` for the built-in sidecar, the transport kind otherwise.
    pub fn kind(&self) -> &'static str {
        match self {
            ActiveBackend::Bundled => "bundled",
            ActiveBackend::External { kind, .. } => kind,
        }
    }

    pub fn is_external(&self) -> bool {
        matches!(self, ActiveBackend::External { .. })
    }
}

/// Runtime health of the active backend, serialized for the UI as
/// `{"state":"starting" | "ready" | "error","reason"?:string}`.
///
/// `reason` is the variant's payload rather than a separate field so the wire
/// shape stays the contract while the code keeps the explanation with the state.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum BackendRunStatus {
    Starting,
    Ready,
    Error { reason: String },
}

impl BackendRunStatus {
    pub fn error(reason: impl Into<String>) -> Self {
        BackendRunStatus::Error {
            reason: reason.into(),
        }
    }

    /// `"starting" | "ready" | "error"`, the same strings serde writes.
    pub fn name(&self) -> &'static str {
        match self {
            BackendRunStatus::Starting => "starting",
            BackendRunStatus::Ready => "ready",
            BackendRunStatus::Error { .. } => "error",
        }
    }

    /// The failure explanation, for the status view's `reason` field.
    pub fn reason(&self) -> Option<&str> {
        match self {
            BackendRunStatus::Error { reason } => Some(reason.as_str()),
            _ => None,
        }
    }
}

/// Everything the desktop backend needs at runtime: the bundled sidecar fields,
/// plus which backend is supposed to run and how healthy it is.
pub struct BackendState {
    pub port: std::sync::Arc<std::sync::atomic::AtomicU16>,
    pub token: String,
    pub broker_url: String,
    pub broker_token: String,
    pub cwd: String,
    pub home: PathBuf,
    pub pid_file: PathBuf,
    pub child: Mutex<Option<Child>>,
    /// Set when the app starts shutting down; in-flight restarts abort.
    pub exiting: std::sync::atomic::AtomicBool,
    /// Keeps the Job Object handle alive so the sidecar dies with the app.
    pub job: Mutex<Option<usize>>,
    /// Per-backend runtime metadata (P0): generation map, incarnation, liveness
    /// and per-backend restart gates.
    pub runtimes: std::sync::Arc<crate::backend_runtime::RuntimeRegistry>,
    /// The public reconnect epoch used to be one global counter; it now lives in
    /// `runtimes` keyed by backend id (`generation(id)` / `bump_generation(id)`).
    /// The private runtime-ownership epoch. Bumped **only** by
    /// `bootstrap::switch_runtime`, under `RUNTIME_APPLY`, at the start of every
    /// switch; read only by that module's apply guard. It exists to invalidate a
    /// startup apply that began before a switch took the runtime over, so a
    /// file-level change to `backends.json` cannot poison an in-flight start.
    /// Never exposed to the UI: `backend_generation` stays the public reconnect
    /// epoch. Initialized to 0.
    pub apply_epoch: std::sync::atomic::AtomicU64,
    /// The backend this process intends to run; initialized from `backends.json`
    /// by startup and changed only by a switch.
    pub active: std::sync::RwLock<ActiveBackend>,
    /// Runtime health of `active`; the UI reads it through `backend_status`.
    pub status: std::sync::RwLock<BackendRunStatus>,
    /// The running stdio backend, if any. Stopping or dropping the supervisor
    /// terminates its process tree (EB T003).
    pub external: Mutex<Option<crate::backend::StdioSupervisor>>,
    /// Extra pooled stdio runtimes keyed by backend id (MultiBackend P1).
    pub extra_external: Mutex<std::collections::HashMap<String, crate::backend::StdioSupervisor>>,
    /// Extra pooled SSH runtimes keyed by backend id (MultiBackend P1).
    pub extra_ssh: Mutex<std::collections::HashMap<String, crate::remote_ssh::SshSupervisor>>,
    /// Remote connection state for the `remote://changed` event (T004).
    pub remote_state: std::sync::RwLock<crate::bootstrap::RemoteConnectionState>,
    /// Human-readable reason for the current remote state (T004).
    pub remote_reason: std::sync::RwLock<Option<String>>,
    /// The running SSH child for remote connections (T004).
    pub remote_ssh_child: Mutex<Option<crate::remote_ssh::SshSupervisor>>,
    /// The profile id of the active remote connection (T004). Set by
    /// `remote_connect` on success, cleared by `remote_disconnect`.
    pub remote_profile_id: std::sync::RwLock<Option<String>>,
    /// Classified SSH error type for UI display (T011). Only meaningful when
    /// `remote_state` is `Error`.
    pub remote_error_type: std::sync::RwLock<Option<String>>,
    /// Sanitized SSH stderr for UI display (T011). Only meaningful when
    /// `remote_state` is `Error`.
    pub remote_error_details: std::sync::RwLock<Option<String>>,
    /// Canonical root of the workspace the UI currently has open (audit S11).
    /// Synchronized by `workspace_set_active`; local file commands compare the
    /// renderer-supplied root against this value. `None` fails closed.
    pub active_workspace: std::sync::RwLock<Option<String>>,
}

impl BackendState {
    /// Records the active local workspace root. `None` clears it (for remote
    /// scopes), which makes local file commands fail closed until a local
    /// workspace is activated again.
    pub fn set_active_workspace(&self, workspace: Option<String>) {
        let normalized = workspace
            .map(|path| crate::workspace_trust::normalize_key(std::path::Path::new(&path)));
        *self
            .active_workspace
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = normalized;
    }

    pub fn active_workspace(&self) -> Option<String> {
        self.active_workspace
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn active_backend(&self) -> ActiveBackend {
        self.active
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn set_active(&self, active: ActiveBackend) -> u64 {
        let id = active.id().to_string();
        let kind = active.kind().to_string();
        self.runtimes.ensure(&id);
        self.runtimes.set_kind(&id, &kind);
        // Entering an active backend starts a new runtime instance; every
        // transition bumps the incarnation so stale bindings/回执 can be fenced.
        let incarnation = self.runtimes.begin_incarnation(&id);
        *self
            .active
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = active;
        incarnation
    }

    /// Makes an already-running pooled runtime active again without starting
    /// a new runtime instance: the incarnation, liveness and bridge stay as
    /// they are so credentials, caller tokens and pooled connections remain
    /// valid (FR-001 / FR-003).
    pub fn activate_existing(&self, active: ActiveBackend) {
        let id = active.id().to_string();
        let kind = active.kind().to_string();
        self.runtimes.ensure(&id);
        self.runtimes.set_kind(&id, &kind);
        *self
            .active
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = active;
    }

    /// Incarnation to bind a bridge started by [`apply_external`]. A switch
    /// already bumped it through `set_active`; a cold startup starts at 0 and
    /// bumps here so the registry value and bridge credentials always agree.
    pub fn ensure_started_incarnation(&self, backend_id: &str, kind: &str) -> u64 {
        self.runtimes.ensure(backend_id);
        self.runtimes.set_kind(backend_id, kind);
        let current = self.runtimes.incarnation(backend_id);
        if current == 0 {
            self.runtimes.begin_incarnation(backend_id)
        } else {
            current
        }
    }

    /// Always starts a new runtime incarnation, used by remote SSH dials that
    /// bypass `set_active`.
    pub fn begin_runtime_incarnation(&self, backend_id: &str, kind: &str) -> u64 {
        self.runtimes.ensure(backend_id);
        self.runtimes.set_kind(backend_id, kind);
        self.runtimes.begin_incarnation(backend_id)
    }

    pub fn run_status(&self) -> BackendRunStatus {
        self.status
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn set_status(&self, status: BackendRunStatus) {
        let id = self.active_backend().id().to_string();
        match status {
            BackendRunStatus::Starting => {
                self.runtimes.ensure(&id);
                self.runtimes
                    .set_liveness(&id, crate::backend_runtime::Liveness::Unverifiable);
            }
            BackendRunStatus::Ready => {
                self.runtimes.ensure(&id);
                self.runtimes
                    .set_liveness(&id, crate::backend_runtime::Liveness::Live);
            }
            BackendRunStatus::Error { .. } => {}
        }
        *self
            .status
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = status;
    }

    /// Public reconnect generation for one backend (P0 T003), via
    /// [`RuntimeRegistry::generation`].
    pub fn bump_generation(&self, backend_id: &str) -> u64 {
        self.runtimes.bump_generation(backend_id)
    }

    /// Generation of the backend currently marked active.
    pub fn active_generation(&self) -> u64 {
        let id = self.active_backend().id().to_string();
        self.runtimes.generation(&id)
    }

    pub fn active_incarnation(&self) -> u64 {
        let id = self.active_backend().id().to_string();
        self.runtimes.incarnation(&id)
    }

    pub fn active_liveness(&self) -> crate::backend_runtime::Liveness {
        let id = self.active_backend().id().to_string();
        self.runtimes.liveness(&id)
    }

    pub fn mark_active_liveness(&self, liveness: crate::backend_runtime::Liveness) {
        let id = self.active_backend().id().to_string();
        self.runtimes.set_liveness(&id, liveness);
    }

    /// Fencing predicate for receipts (P0 T004): a receipt naming a backend and
    /// incarnation is accepted only while that incarnation is still current.
    #[cfg(test)]
    pub fn accepts_receipt(&self, backend_id: &str, incarnation: u64) -> bool {
        self.runtimes.incarnation(backend_id) == incarnation
    }

    pub fn runtime_snapshot(&self, backend_id: &str) -> crate::backend_runtime::RuntimeSnapshot {
        self.runtimes.snapshot(backend_id)
    }

    pub fn try_enter_restart(
        &self,
        backend_id: &str,
    ) -> Option<crate::backend_runtime::RestartGuard> {
        self.runtimes.try_enter(backend_id)
    }

    /// The loopback port of the active runtime's bridge, when one is up.
    pub fn proxy_port(&self) -> Option<u16> {
        let id = self.active_backend().id().to_string();
        self.runtimes.proxy_port(&id)
    }

    /// What the WebView dials: the bridge port plus its per-run ticket.
    pub fn acp_target(&self) -> Option<(u16, String)> {
        let id = self.active_backend().id().to_string();
        self.runtimes.proxy_target(&id)
    }

    pub fn set_proxy(&self, bridge: Option<crate::acp_bridge::AcpBridge>) {
        if bridge.is_some() {
            self.mark_active_liveness(crate::backend_runtime::Liveness::Live);
        }
        let id = self.active_backend().id().to_string();
        self.runtimes.set_proxy(&id, bridge);
    }

    /// Takes the active runtime's bridge out; dropping it stops the loopback
    /// listener and with it every tunnel that pointed at the old upstream.
    pub fn take_proxy(&self) -> Option<crate::acp_bridge::AcpBridge> {
        let id = self.active_backend().id().to_string();
        self.runtimes.take_proxy(&id)
    }

    /// Stops every pooled runtime and drops all bridges; used on exit so no
    /// child or loopback listener outlives Zoder (NFR-002).
    pub fn shutdown_all_runtimes(&self) {
        drop(self.take_proxy());
        let external = {
            let mut guard = self
                .external
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.take()
        };
        if let Some(mut supervisor) = external {
            supervisor.stop();
        }
        let extra_external: Vec<_> = {
            let mut guard = self
                .extra_external
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.drain().map(|(_, supervisor)| supervisor).collect()
        };
        for mut supervisor in extra_external {
            supervisor.stop();
        }
        let extra_ssh: Vec<_> = {
            let mut guard = self
                .extra_ssh
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.drain().map(|(_, child)| child).collect()
        };
        for mut child in extra_ssh {
            child.stop();
        }
        let remote_ssh = self
            .remote_ssh_child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(mut child) = remote_ssh {
            child.stop();
        }
        self.runtimes.drop_all_proxies();
    }
}

use rand::TryRngCore;

pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng
        .try_fill_bytes(&mut bytes)
        .expect("OS RNG unavailable");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn sweep_stale_temps(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().ends_with(".tmp") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

pub const MAX_GOOSE_CONFIG_BYTES: usize = 1024 * 1024;

fn read_config_text(path: &Path) -> io::Result<String> {
    match crate::fsutil::read_capped(path, MAX_GOOSE_CONFIG_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => String::from_utf8(bytes)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error)),
        Ok(crate::fsutil::CappedRead::TooLarge) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "配置文件超过 1 MiB",
        )),
        Ok(crate::fsutil::CappedRead::Missing) => {
            Err(io::Error::new(io::ErrorKind::NotFound, "配置文件不存在"))
        }
        Err(error) => Err(error),
    }
}

const SKILL_BOOTSTRAP: &str = r#"# 技能使用规则

<EXTREMELY_IMPORTANT>
你有可用的技能（skills）。在开始任何实现、修改文件或执行命令之前，必须先检查是否有适用的技能；只要有 1% 的可能适用，就必须先调用 load_skill 加载它，再行动。

唯一例外：当且仅当用户明确要求改颜色、文案、间距或单个样式值，或做单行修复，并且已经说清要改成什么时，可以直接做，不加载 brainstorm / plan / tdd。不要把这个例外扩大；新功能、重构、调试，以及任何需要判断的任务，仍然按上面的规则先加载技能。

- 新建功能、页面、组件或做设计讨论 → 先加载 brainstorm。
- 测试失败、构建失败或行为异常 → 先加载 debug。
- 重构、多文件改动或需要实现计划 → 先加载 plan。
- 实现功能、修复 bug 或修改行为 → 先加载 tdd。
- 准备声称完成、修好了或测试通过 → 先加载 verify。
- 不要在未加载技能的情况下直接写文件。
- 无论改动大小，声称完成前都要先加载 verify 并实际运行验证。
- 技能列表在你的系统指令中；按名称加载即可。

ZODER_BOOTSTRAP: v4
</EXTREMELY_IMPORTANT>
"#;

fn write_skill_bootstrap(config_dir: &Path) -> io::Result<()> {
    let path = config_dir.join("AGENTS.md");
    if std::env::var("ZODER_DISABLE_SKILL_BOOTSTRAP")
        .ok()
        .as_deref()
        == Some("1")
    {
        let _ = std::fs::remove_file(&path);
        return Ok(());
    }
    crate::fsutil::atomic_write(&path, SKILL_BOOTSTRAP.as_bytes())
}

pub fn prepare_goose_home(root: &Path) -> io::Result<PathBuf> {
    let home = root.join("goose-home");
    let config_dir = home.join("Block").join("goose").join("config");
    let providers_dir = config_dir.join("custom_providers");
    std::fs::create_dir_all(&providers_dir)?;
    sweep_stale_temps(&config_dir);
    sweep_stale_temps(&providers_dir);

    let config_path = config_dir.join("config.yaml");
    if !config_path.exists() {
        crate::fsutil::atomic_write(&config_path, CONFIG_YAML.as_bytes())?;
    }
    ensure_context_files(&config_path)?;
    migrate_config_provider(&config_path)?;

    let capabilities_path = config_dir.join("capabilities.json");
    write_capabilities(&capabilities_path)?;
    write_skill_bootstrap(&config_dir)?;
    // Methodology skills are Zoder product content now; they are delivered as
    // ordinary global skills under the goose config dir instead of compiled
    // built-ins (see skill_pack.rs).
    crate::skill_pack::sync_bundled_skills(&config_dir)?;

    for (file, contents) in PROVIDER_PRESETS {
        write_provider_preset(&providers_dir.join(file), contents)?;
    }

    Ok(home)
}

const RELIABILITY_KEYS: &[&str] = &[
    "timeout_seconds",
    "max_retries",
    "initial_retry_interval_ms",
    "max_retry_interval_ms",
];

fn write_provider_preset(path: &Path, defaults: &str) -> io::Result<()> {
    if !path.exists() {
        return crate::fsutil::atomic_write(path, defaults.as_bytes());
    }

    let text = match read_config_text(path) {
        Ok(text) => text,
        Err(error) => {
            crate::log_error!(
                "goose",
                "failed to read provider preset {}: {error}",
                path.display()
            );
            return Ok(());
        }
    };
    let mut existing = match serde_json::from_str::<serde_json::Value>(&text) {
        Ok(value) => value,
        Err(error) => {
            crate::log_error!(
                "goose",
                "failed to parse provider preset {}: {error}",
                path.display()
            );
            let backup = path.with_extension("corrupt");
            if std::fs::rename(path, &backup).is_ok() {
                crate::fsutil::atomic_write(path, defaults.as_bytes())?;
            }
            return Ok(());
        }
    };
    let default_json: serde_json::Value = match serde_json::from_str(defaults) {
        Ok(value) => value,
        Err(error) => {
            crate::log_error!("goose", "invalid provider preset defaults: {error}");
            return Ok(());
        }
    };
    let (Some(existing), Some(default_json)) = (existing.as_object_mut(), default_json.as_object())
    else {
        return Ok(());
    };

    let mut changed = false;
    if let Some(legacy) = existing
        .get("name")
        .and_then(|name| name.as_str())
        .and_then(|name| name.strip_prefix("rustcode-"))
        .map(str::to_string)
    {
        existing.insert(
            "name".to_string(),
            serde_json::json!(format!("zoder-{legacy}")),
        );
        changed = true;
    }

    for key in RELIABILITY_KEYS {
        if !existing.contains_key(*key) {
            if let Some(value) = default_json.get(*key) {
                existing.insert((*key).to_string(), value.clone());
                changed = true;
            }
        }
    }

    if changed {
        let merged = serde_json::to_string_pretty(&existing)?;
        crate::fsutil::atomic_write(path, format!("{merged}\n").as_bytes())?;
    }
    Ok(())
}

pub fn resolve_goose_binary() -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Ok(path) = std::env::var("ZODER_GOOSE_BIN") {
        let candidate = PathBuf::from(path);
        if candidate.is_file() {
            return Ok(candidate);
        }
        crate::log_error!(
            "goose",
            "ignoring ZODER_GOOSE_BIN={} because it is not a file",
            candidate.display()
        );
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in [
                "zoder-engine-x86_64-pc-windows-msvc.exe",
                "zoder-engine.exe",
                "goose-x86_64-pc-windows-msvc.exe",
                "goose.exe",
            ] {
                let candidate = dir.join(name);
                if candidate.exists() {
                    return Ok(candidate);
                }
            }
        }
    }

    // Audit S5: a bare-name fallback would silently spawn an unpatched goose
    // from PATH while still treating it as the trusted bundled engine.
    Err("未找到 goose（内置）引擎，请重新安装 Zoder 或运行 scripts/build-goose.ps1".to_string())
}

pub fn sidecar_log_path(home: &Path) -> PathBuf {
    home.join("goose-sidecar.log")
}

fn sidecar_health_ok(port: u16, token: &str) -> bool {
    // Readiness rides on an upstream route that already validates the secret
    // (the MCP app proxy shell), so Zoder needs no `/ready` patch in goose.
    // A random local process returning 200 on the unauthenticated `/health`
    // cannot produce this page for the right token.
    if token.is_empty() || token.contains(['\r', '\n', '&', '#', ' ']) {
        return false;
    }
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(200)) else {
        return false;
    };
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let request = format!(
        "GET /mcp-app-proxy?secret={token} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = Vec::new();
    let mut buffer = [0u8; 512];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                response.extend_from_slice(&buffer[..count]);
                if response.len() > 4096 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&response);
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    head.starts_with("HTTP/1.1 200") && body.contains("MCP App Sandbox")
}

#[cfg(test)]
pub fn wait_for_ready_sidecar(
    child: &mut Child,
    port: u16,
    token: &str,
    timeout: Duration,
) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if child.try_wait().ok().flatten().is_some() {
            return false;
        }
        if sidecar_health_ok(port, token) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The sidecar is started with `--port 0`, so the OS picks a free port. Looking
/// it up from the child's PID avoids the race of binding a port here, releasing
/// it, and hoping nothing else takes it before the sidecar binds.
pub fn wait_for_discovered_sidecar(
    child: &mut Child,
    token: &str,
    timeout: Duration,
) -> Option<u16> {
    let deadline = Instant::now() + timeout;
    let pid = child.id();
    loop {
        if child.try_wait().ok().flatten().is_some() {
            return None;
        }
        if let Some(port) = crate::platform::find_listening_ports(pid)
            .into_iter()
            .find(|port| sidecar_health_ok(*port, token))
        {
            return Some(port);
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn open_sidecar_log(home: &Path) -> Option<File> {
    let primary = sidecar_log_path(home);
    match File::options().create(true).append(true).open(&primary) {
        Ok(file) => Some(file),
        Err(error) => {
            crate::log_error!(
                "goose",
                "failed to open sidecar log {}: {error}; falling back to temp",
                primary.display()
            );
            let fallback = std::env::temp_dir().join("zoder-goose-sidecar.log");
            match File::options().create(true).append(true).open(&fallback) {
                Ok(mut file) => {
                    let _ = writeln!(
                        file,
                        "\n--- fallback log; {} cannot be opened: {error} ---",
                        primary.display()
                    );
                    Some(file)
                }
                Err(fallback_error) => {
                    crate::log_error!(
                        "goose",
                        "failed to open fallback sidecar log {}: {fallback_error}",
                        fallback.display()
                    );
                    None
                }
            }
        }
    }
}

pub fn spawn_goose(
    home: &Path,
    token: &str,
    broker_url: &str,
    broker_token: &str,
) -> io::Result<Child> {
    let stderr = match open_sidecar_log(home) {
        Some(mut file) => {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_secs())
                .unwrap_or(0);
            let _ = writeln!(file, "\n--- sidecar start ts={stamp} port=auto ---");
            Stdio::from(file)
        }
        None => Stdio::null(),
    };

    let goose_binary = resolve_goose_binary().map_err(io::Error::other)?;
    let mut command = configure_goose_command(
        Command::new(goose_binary),
        home,
        token,
        broker_url,
        broker_token,
        &[],
    );
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    command.spawn()
}

#[cfg(windows)]
fn git_shell_dirs() -> Vec<PathBuf> {
    let mut command = crate::platform::git_command();
    command.arg("--exec-path");
    let output = crate::platform::run_command_capped(
        command,
        64 * 1024,
        64 * 1024,
        // Startup path: a hung git must not block the sidecar spawn (audit S10).
        Instant::now() + Duration::from_secs(5),
    )
    .ok()
    .filter(|output| output.status.success());
    let Some(output) = output else {
        return Vec::new();
    };
    let exec_path = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if exec_path.is_empty() {
        return Vec::new();
    }
    git_shell_dirs_from_exec_path(Path::new(&exec_path))
}

#[cfg(windows)]
fn git_shell_dirs_from_exec_path(exec_path: &Path) -> Vec<PathBuf> {
    let Some(root) = exec_path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
    else {
        return Vec::new();
    };
    ["usr/bin", "bin"]
        .into_iter()
        .map(|relative| root.join(relative))
        .filter(|path| path.is_dir())
        .collect()
}

#[cfg(windows)]
fn hook_shell_path() -> Option<std::ffi::OsString> {
    let dirs = git_shell_dirs();
    if dirs.is_empty() {
        return None;
    }
    let mut parts = dirs;
    if let Some(existing) = std::env::var_os("PATH") {
        parts.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(parts).ok()
}

pub(crate) fn configure_goose_command(
    mut command: Command,
    home: &Path,
    token: &str,
    broker_url: &str,
    broker_token: &str,
    extra_env: &[(&str, &str)],
) -> Command {
    command
        .args([
            "serve",
            "--host",
            "127.0.0.1",
            "--port",
            "0",
            "--enable-scheduler",
        ])
        // Never start inside a workspace: the sidecar's cwd must not be
        // mistaken for a session's project.
        .current_dir(home)
        .env("APPDATA", home)
        .env("GOOSE_DISABLE_TELEMETRY", "1")
        .env("GOOSE_SERVER__SECRET_KEY", token)
        .env("GOOSE_PROVIDER", GOOSE_PROVIDER)
        .env("GOOSE_MODEL", GOOSE_MODEL)
        .env(
            "ZODER_WORKSPACE_TRUST_FILE",
            crate::workspace_trust::trust_path(home),
        );

    #[cfg(windows)]
    command.env("GOOSE_SHELL", "powershell");

    // Claude plugin hooks assume a bash shell. Without `sh` on PATH, goose
    // falls back to PowerShell and breaks quoted commands such as
    // `"tool.exe" arg`. Point the sidecar at Git's shell instead of WSL's
    // bash, which cannot read `C:/...` paths.
    #[cfg(windows)]
    {
        if let Some(path) = hook_shell_path() {
            command.env("PATH", path);
        }
    }

    let mut secret_names = crate::provider_models::all_env_names();
    secret_names.push("OPENAI_API_KEY".to_string());
    secret_names.push("GOOSE_SERVER__SECRET_KEY".to_string());
    secret_names.push("ZODER_SECRET_BROKER_TOKEN".to_string());
    command.env("ZODER_SECRET_ENV_NAMES", secret_names.join(","));
    command.env("ZODER_SECRET_BROKER_URL", broker_url);
    command.env("ZODER_SECRET_BROKER_TOKEN", broker_token);
    for (key, value) in extra_env {
        command.env(key, value);
    }
    command
}

const CONTEXT_FILE_NAMES_LINE: &str =
    "CONTEXT_FILE_NAMES: [\".goosehints\", \"AGENTS.md\", \"CLAUDE.md\"]\n";

const PROVIDER_ID_RENAMES: &[(&str, &str)] = &[
    ("rustcode-deepseek", "zoder-deepseek"),
    ("rustcode-qwen", "zoder-qwen"),
    ("rustcode-glm", "zoder-glm"),
    ("rustcode-kimi", "zoder-kimi"),
    ("rustcode-doubao", "zoder-doubao"),
    ("rustcode-minimax", "zoder-minimax"),
];

fn migrate_config_provider(path: &Path) -> io::Result<()> {
    let text = match read_config_text(path) {
        Ok(text) => text,
        Err(error) => {
            crate::log_error!("goose", "failed to read config {}: {error}", path.display());
            return Ok(());
        }
    };
    if !PROVIDER_ID_RENAMES
        .iter()
        .any(|(old, _)| text.contains(old))
    {
        return Ok(());
    }
    let mut migrated = text;
    for (old, new) in PROVIDER_ID_RENAMES {
        migrated = migrated.replace(old, new);
    }
    crate::fsutil::atomic_write(path, migrated.as_bytes())
}

fn yaml_list_names(content: &str) -> Vec<String> {
    let content = content.trim();
    let content = content.strip_prefix('[').unwrap_or(content);
    let content = content.strip_suffix(']').unwrap_or(content);
    content
        .split(',')
        .map(|item| {
            item.trim()
                .trim_matches('"')
                .trim_matches('\'')
                .trim()
                .to_string()
        })
        .filter(|name| !name.is_empty())
        .collect()
}

fn ensure_context_files(path: &Path) -> io::Result<()> {
    let text = read_config_text(path)?;
    let required = [".goosehints", "AGENTS.md", "CLAUDE.md"];
    let mut changed = false;
    let mut found = false;
    let mut out = String::with_capacity(text.len() + CONTEXT_FILE_NAMES_LINE.len());
    let mut lines = text.split_inclusive('\n').peekable();

    while let Some(line) = lines.next() {
        let trimmed = line.trim_start();
        if found || !trimmed.starts_with("CONTEXT_FILE_NAMES") {
            out.push_str(line);
            continue;
        }

        found = true;
        let after_colon = trimmed.split_once(':').map(|(_, rest)| rest).unwrap_or("");
        let mut names = yaml_list_names(after_colon);

        // goose rewrites this key as a block list; drop its item lines instead
        // of leaving orphan `- name` entries behind.
        while let Some(next) = lines.peek() {
            let next = next.trim_start();
            let Some(name) = next.strip_prefix("- ") else {
                break;
            };
            names.push(
                name.trim()
                    .trim_matches('"')
                    .trim_matches('\'')
                    .trim()
                    .to_string(),
            );
            lines.next();
            changed = true;
        }

        for name in required {
            if !names.iter().any(|existing| existing == name) {
                names.push(name.to_string());
                changed = true;
            }
        }
        let mut deduped: Vec<String> = Vec::new();
        for name in names {
            if !deduped.contains(&name) {
                deduped.push(name);
            }
        }

        let line_out = format!(
            "CONTEXT_FILE_NAMES: [{}]",
            deduped
                .iter()
                .map(|name| format!("\"{name}\""))
                .collect::<Vec<_>>()
                .join(", ")
        );
        if line.trim_end_matches(['\r', '\n']) != line_out {
            changed = true;
        }
        let ending = if line.ends_with("\r\n") { "\r\n" } else { "\n" };
        out.push_str(&line_out);
        out.push_str(ending);
    }

    if !found {
        if !text.is_empty() && !text.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(CONTEXT_FILE_NAMES_LINE);
        return crate::fsutil::atomic_write(path, out.as_bytes());
    }

    if changed {
        crate::fsutil::atomic_write(path, out.as_bytes())
    } else {
        Ok(())
    }
}

const CONFIG_YAML: &str =
    "GOOSE_PROVIDER: zoder-deepseek\nGOOSE_MODEL: deepseek-flash\nGOOSE_MODE: auto\nCONTEXT_FILE_NAMES: [\".goosehints\", \"AGENTS.md\", \"CLAUDE.md\"]\n";

const DEEPSEEK_PROVIDER_JSON: &str = r#"{
  "name": "zoder-deepseek",
  "engine": "openai",
  "display_name": "DeepSeek",
  "description": "DeepSeek OpenAI-compatible endpoint",
  "api_key_env": "DEEPSEEK_API_KEY",
  "base_url": "https://api.deepseek.com/v1/chat/completions",
  "models": [
    { "name": "deepseek-flash", "context_limit": 1048576 },
    { "name": "deepseek-v4-pro", "context_limit": 1048576 }
  ],
  "supports_streaming": true,
  "requires_auth": true,
  "timeout_seconds": 600,
  "max_retries": 3,
  "initial_retry_interval_ms": 1000,
  "max_retry_interval_ms": 30000
}
"#;

const QWEN_PROVIDER_JSON: &str = r#"{
  "name": "zoder-qwen",
  "engine": "openai",
  "display_name": "通义千问",
  "description": "DashScope OpenAI-compatible endpoint",
  "api_key_env": "DASHSCOPE_API_KEY",
  "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  "models": [
    { "name": "qwen-max", "context_limit": 32768 },
    { "name": "qwen-plus", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true,
  "timeout_seconds": 600,
  "max_retries": 3,
  "initial_retry_interval_ms": 1000,
  "max_retry_interval_ms": 30000
}
"#;

const GLM_PROVIDER_JSON: &str = r#"{
  "name": "zoder-glm",
  "engine": "openai",
  "display_name": "智谱 GLM",
  "description": "Zhipu OpenAI-compatible endpoint",
  "api_key_env": "ZHIPU_API_KEY",
  "base_url": "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  "models": [
    { "name": "glm-4.5", "context_limit": 131072 },
    { "name": "glm-4-plus", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true,
  "timeout_seconds": 600,
  "max_retries": 3,
  "initial_retry_interval_ms": 1000,
  "max_retry_interval_ms": 30000
}
"#;

const KIMI_PROVIDER_JSON: &str = r#"{
  "name": "zoder-kimi",
  "engine": "openai",
  "display_name": "Kimi",
  "description": "Moonshot OpenAI-compatible endpoint",
  "api_key_env": "MOONSHOT_API_KEY",
  "base_url": "https://api.moonshot.cn/v1/chat/completions",
  "models": [
    { "name": "kimi-k2-0711-preview", "context_limit": 131072 },
    { "name": "moonshot-v1-128k", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true,
  "timeout_seconds": 600,
  "max_retries": 3,
  "initial_retry_interval_ms": 1000,
  "max_retry_interval_ms": 30000
}
"#;

const DOUBAO_PROVIDER_JSON: &str = r#"{
  "name": "zoder-doubao",
  "engine": "openai",
  "display_name": "豆包（火山方舟）",
  "description": "Volcengine Ark endpoint; model must be an inference endpoint id",
  "api_key_env": "ARK_API_KEY",
  "base_url": "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
  "models": [
    { "name": "ep-xxxxxxxx", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true,
  "timeout_seconds": 600,
  "max_retries": 3,
  "initial_retry_interval_ms": 1000,
  "max_retry_interval_ms": 30000
}
"#;

const MINIMAX_PROVIDER_JSON: &str = r#"{
  "name": "zoder-minimax",
  "engine": "openai",
  "display_name": "MiniMax（编程套餐）",
  "description": "MiniMax M Plan subscription endpoint; use an sk-cp- key",
  "api_key_env": "MINIMAX_API_KEY",
  "base_url": "https://api.minimax.cn/v1/chat/completions",
  "models": [
    { "name": "MiniMax-M4", "context_limit": 1048576 },
    { "name": "MiniMax-M3.1-Flash", "context_limit": 1048576 },
    { "name": "MiniMax-M3", "context_limit": 1048576 }
  ],
  "supports_streaming": true,
  "requires_auth": true,
  "timeout_seconds": 600,
  "max_retries": 3,
  "initial_retry_interval_ms": 1000,
  "max_retry_interval_ms": 30000
}
"#;

const PROVIDER_PRESETS: &[(&str, &str)] = &[
    ("deepseek.json", DEEPSEEK_PROVIDER_JSON),
    ("qwen.json", QWEN_PROVIDER_JSON),
    ("glm.json", GLM_PROVIDER_JSON),
    ("kimi.json", KIMI_PROVIDER_JSON),
    ("doubao.json", DOUBAO_PROVIDER_JSON),
    ("minimax.json", MINIMAX_PROVIDER_JSON),
];

const CAPABILITIES_JSON: &str = r#"{
  "models": {
    "deepseek-flash": { "strict_arguments": true, "one_tool_per_turn": false, "plain_text_fallback": true },
    "deepseek-v4-pro": { "strict_arguments": true, "one_tool_per_turn": false, "plain_text_fallback": true },
    "qwen-max": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "qwen-plus": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "glm-4.5": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "glm-4-plus": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "kimi-k2-0711-preview": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "moonshot-v1-128k": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "ep-xxxxxxxx": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "MiniMax-M4": { "strict_arguments": true, "one_tool_per_turn": false, "plain_text_fallback": true },
    "MiniMax-M3.1-Flash": { "strict_arguments": true, "one_tool_per_turn": false, "plain_text_fallback": true },
    "MiniMax-M3": { "strict_arguments": true, "one_tool_per_turn": false, "plain_text_fallback": true }
  }
}
"#;

fn write_capabilities(path: &Path) -> io::Result<()> {
    if !path.exists() {
        return crate::fsutil::atomic_write(path, CAPABILITIES_JSON.as_bytes());
    }

    let text = match read_config_text(path) {
        Ok(text) => text,
        Err(error) => {
            crate::log_error!(
                "goose",
                "failed to read capabilities {}: {error}",
                path.display()
            );
            return Ok(());
        }
    };
    let mut existing = match serde_json::from_str::<serde_json::Value>(&text) {
        Ok(value) => value,
        Err(error) => {
            crate::log_error!(
                "goose",
                "failed to parse capabilities {}: {error}",
                path.display()
            );
            let backup = path.with_extension("corrupt");
            if std::fs::rename(path, &backup).is_ok() {
                crate::fsutil::atomic_write(path, CAPABILITIES_JSON.as_bytes())?;
            }
            return Ok(());
        }
    };
    let defaults: serde_json::Value = match serde_json::from_str(CAPABILITIES_JSON) {
        Ok(value) => value,
        Err(error) => {
            crate::log_error!("goose", "invalid capability defaults: {error}");
            return Ok(());
        }
    };
    let Some(existing_models) = existing
        .get_mut("models")
        .and_then(|value| value.as_object_mut())
    else {
        return Ok(());
    };
    let Some(default_models) = defaults["models"].as_object() else {
        crate::log_error!("goose", "capability defaults have no models");
        return Ok(());
    };

    let mut changed = false;
    for (model, profile) in default_models {
        if !existing_models.contains_key(model) {
            existing_models.insert(model.clone(), profile.clone());
            changed = true;
        }
    }

    if changed {
        let merged = serde_json::to_string_pretty(&existing)?;
        crate::fsutil::atomic_write(path, format!("{merged}\n").as_bytes())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[cfg(windows)]
    use std::net::TcpListener;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zoder-goose-test-{}", generate_token()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(windows)]
    #[test]
    fn derives_git_shell_dirs_from_exec_path() {
        let root = temp_root();
        fs::create_dir_all(root.join("ucrt64").join("libexec").join("git-core")).unwrap();
        fs::create_dir_all(root.join("usr").join("bin")).unwrap();
        let exec = root.join("ucrt64").join("libexec").join("git-core");

        assert_eq!(
            git_shell_dirs_from_exec_path(&exec),
            vec![root.join("usr").join("bin")]
        );
        assert!(git_shell_dirs_from_exec_path(Path::new("git-core")).is_empty());
    }

    #[test]
    fn writes_skill_bootstrap_into_app_config() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let path = home
            .join("Block")
            .join("goose")
            .join("config")
            .join("AGENTS.md");

        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("ZODER_BOOTSTRAP: v4"));
        assert!(text.contains("load_skill"));
        assert!(text.contains("当且仅当"));
        assert!(text.contains("verify"));

        prepare_goose_home(&root).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert_eq!(text.matches("ZODER_BOOTSTRAP: v4").count(), 1);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn sweeps_stale_temp_files_on_startup() {
        let root = temp_root();
        let config = root
            .join("goose-home")
            .join("Block")
            .join("goose")
            .join("config");
        let providers = config.join("custom_providers");
        fs::create_dir_all(&providers).unwrap();
        fs::write(config.join("config.yaml.123.tmp"), "stale").unwrap();
        fs::write(providers.join("demo.json.123.tmp"), "stale").unwrap();

        prepare_goose_home(&root).unwrap();

        assert!(!config.join("config.yaml.123.tmp").exists());
        assert!(!providers.join("demo.json.123.tmp").exists());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn builtin_presets_and_capabilities_parse() {
        for (file, contents) in PROVIDER_PRESETS {
            serde_json::from_str::<serde_json::Value>(contents)
                .unwrap_or_else(|error| panic!("{file}: {error}"));
        }
        let capabilities: serde_json::Value =
            serde_json::from_str(CAPABILITIES_JSON).expect("capabilities JSON");
        assert!(capabilities["models"].is_object());
    }

    #[test]
    fn writes_bundled_methodology_skills_as_global_skills() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let skills = home
            .join("Block")
            .join("goose")
            .join("config")
            .join("skills");
        for (name, content) in crate::skill_pack::BUNDLED_SKILLS {
            let path = skills.join(name).join("SKILL.md");
            assert_eq!(fs::read_to_string(&path).unwrap(), content, "{name}");
        }
        let manifest = fs::read_to_string(skills.join(".zoder-manifest.json")).unwrap();
        assert!(manifest.contains("\"plan\""));
    }

    #[test]
    fn keeps_user_edited_methodology_skill_on_next_prepare() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let plan = home
            .join("Block")
            .join("goose")
            .join("config")
            .join("skills")
            .join("plan")
            .join("SKILL.md");
        fs::write(&plan, "custom plan skill").unwrap();
        prepare_goose_home(&root).unwrap();
        assert_eq!(fs::read_to_string(&plan).unwrap(), "custom plan skill");
    }

    #[test]
    fn writes_default_provider_and_config_once() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let config_dir = home.join("Block").join("goose").join("config");

        let config = fs::read_to_string(config_dir.join("config.yaml")).unwrap();
        assert!(config.contains("GOOSE_PROVIDER: zoder-deepseek"));
        assert!(config.contains("GOOSE_MODEL: deepseek-flash"));
        assert!(config.contains("GOOSE_MODE: auto"));
        assert!(config.contains("CONTEXT_FILE_NAMES"));
        assert!(config.contains("CLAUDE.md"));

        let capabilities: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(config_dir.join("capabilities.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(capabilities["models"]["qwen-max"]["strict_arguments"], true);
        assert_eq!(
            capabilities["models"]["qwen-max"]["one_tool_per_turn"],
            true
        );
        assert_eq!(
            capabilities["models"]["deepseek-flash"]["strict_arguments"],
            true
        );
        assert_eq!(
            capabilities["models"]["deepseek-v4-pro"]["strict_arguments"],
            true
        );
        assert!(capabilities["models"].get("deepseek-chat").is_none());
        assert!(capabilities["models"]["glm-4.5"].is_object());
        assert!(capabilities["models"]["kimi-k2-0711-preview"].is_object());
        assert_eq!(
            capabilities["models"]["MiniMax-M4"]["strict_arguments"],
            true
        );

        let provider: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(config_dir.join("custom_providers/deepseek.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(provider["name"], "zoder-deepseek");
        assert_eq!(provider["api_key_env"], "DEEPSEEK_API_KEY");
        assert_eq!(
            provider["base_url"],
            "https://api.deepseek.com/v1/chat/completions"
        );
        let models = provider["models"].as_array().unwrap();
        for name in ["deepseek-flash", "deepseek-v4-pro"] {
            let model = models
                .iter()
                .find(|entry| entry["name"] == name)
                .unwrap_or_else(|| panic!("missing preset model {name}"));
            assert_eq!(model["context_limit"], 1_048_576);
        }
        assert!(!models.iter().any(|entry| entry["name"] == "deepseek-chat"));
        assert_eq!(provider["timeout_seconds"], 600);
        assert_eq!(provider["max_retries"], 3);
        assert_eq!(provider["initial_retry_interval_ms"], 1000);
        assert_eq!(provider["max_retry_interval_ms"], 30000);

        for (file, name, env_var) in [
            ("qwen.json", "zoder-qwen", "DASHSCOPE_API_KEY"),
            ("glm.json", "zoder-glm", "ZHIPU_API_KEY"),
            ("kimi.json", "zoder-kimi", "MOONSHOT_API_KEY"),
            ("doubao.json", "zoder-doubao", "ARK_API_KEY"),
            ("minimax.json", "zoder-minimax", "MINIMAX_API_KEY"),
        ] {
            let value: serde_json::Value = serde_json::from_str(
                &fs::read_to_string(config_dir.join("custom_providers").join(file)).unwrap(),
            )
            .unwrap();
            assert_eq!(value["name"], name);
            assert_eq!(value["api_key_env"], env_var);
            assert!(value["base_url"].as_str().unwrap().starts_with("https://"));
        }

        fs::write(
            config_dir.join("custom_providers/qwen.json"),
            "{\"custom\":true}\n",
        )
        .unwrap();

        fs::write(config_dir.join("config.yaml"), "CUSTOM: yes\n").unwrap();
        prepare_goose_home(&root).unwrap();
        let config = fs::read_to_string(config_dir.join("config.yaml")).unwrap();
        assert!(config.contains("CUSTOM: yes"));
        assert!(config.contains("CONTEXT_FILE_NAMES"));
        assert_eq!(config.matches("CONTEXT_FILE_NAMES").count(), 1);
        let custom_qwen: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(config_dir.join("custom_providers/qwen.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(custom_qwen["custom"], true);
        assert_eq!(custom_qwen["max_retries"], 3);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn merges_missing_capabilities_without_overwriting_custom_entries() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let config_dir = home.join("Block").join("goose").join("config");
        let path = config_dir.join("capabilities.json");

        let mut value: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        value["models"]["MiniMax-M4"] = serde_json::json!({ "strict_arguments": false });
        value["models"]
            .as_object_mut()
            .unwrap()
            .remove("MiniMax-M3");
        fs::write(&path, serde_json::to_string_pretty(&value).unwrap()).unwrap();

        prepare_goose_home(&root).unwrap();

        let merged: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(merged["models"]["MiniMax-M4"]["strict_arguments"], false);
        assert_eq!(merged["models"]["MiniMax-M3"]["strict_arguments"], true);
        assert_eq!(merged["models"]["deepseek-flash"]["strict_arguments"], true);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn upgrades_context_file_names_to_include_claude_md() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let config_path = home
            .join("Block")
            .join("goose")
            .join("config")
            .join("config.yaml");

        fs::write(
            &config_path,
            "CUSTOM: yes\nCONTEXT_FILE_NAMES: [\".goosehints\", \"AGENTS.md\"]\n",
        )
        .unwrap();

        prepare_goose_home(&root).unwrap();

        let config = fs::read_to_string(&config_path).unwrap();
        assert!(config.contains("CUSTOM: yes"));
        assert_eq!(config.matches("CONTEXT_FILE_NAMES").count(), 1);
        assert!(config.contains("CLAUDE.md"));
        assert!(config.contains("AGENTS.md"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rewrites_block_style_context_file_names_without_orphans() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let config_path = home
            .join("Block")
            .join("goose")
            .join("config")
            .join("config.yaml");

        fs::write(
            &config_path,
            "GOOSE_MODE: auto\nCONTEXT_FILE_NAMES:\n- .goosehints\n- AGENTS.md\nextensions:\n  todo:\n    enabled: false\n",
        )
        .unwrap();

        prepare_goose_home(&root).unwrap();

        let config = fs::read_to_string(&config_path).unwrap();
        assert_eq!(
            config
                .lines()
                .filter(|line| line.starts_with("CONTEXT_FILE_NAMES"))
                .count(),
            1
        );
        assert!(
            config.contains("CONTEXT_FILE_NAMES: [\".goosehints\", \"AGENTS.md\", \"CLAUDE.md\"]")
        );
        assert!(!config.contains("- .goosehints"));
        assert!(config.contains("GOOSE_MODE: auto"));
        assert!(config.contains("extensions:"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn removes_orphaned_block_items_after_corrupted_merge() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let config_path = home
            .join("Block")
            .join("goose")
            .join("config")
            .join("config.yaml");

        fs::write(
            &config_path,
            "CONTEXT_FILE_NAMES: [\".goosehints\", \"AGENTS.md\", \"CLAUDE.md\"]\n- .goosehints\n- AGENTS.md\n- CLAUDE.md\nextensions:\n  todo:\n    enabled: false\n",
        )
        .unwrap();

        prepare_goose_home(&root).unwrap();

        let config = fs::read_to_string(&config_path).unwrap();
        assert!(!config.contains("- .goosehints"));
        assert!(!config.contains("- AGENTS.md"));
        assert!(config.contains("extensions:"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn migrates_legacy_provider_ids_in_all_references() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let config_path = home
            .join("Block")
            .join("goose")
            .join("config")
            .join("config.yaml");
        fs::write(
            &config_path,
            "GOOSE_PROVIDER: rustcode-deepseek\nproviders:\n  rustcode-deepseek:\n    model: deepseek-chat\nactive_provider: rustcode-deepseek\ncustom_model: rustcode-custom\n",
        )
        .unwrap();

        prepare_goose_home(&root).unwrap();

        let config = fs::read_to_string(&config_path).unwrap();
        assert!(config.contains("GOOSE_PROVIDER: zoder-deepseek"));
        assert!(config.contains("  zoder-deepseek:"));
        assert!(config.contains("active_provider: zoder-deepseek"));
        assert!(config.contains("custom_model: rustcode-custom"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn preserves_custom_reliability_values_when_merging() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let config_dir = home.join("Block").join("goose").join("config");
        let path = config_dir.join("custom_providers/deepseek.json");

        let mut value: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        value["max_retries"] = serde_json::json!(0);
        value["max_retry_interval_ms"] = serde_json::json!(5000);
        fs::write(&path, serde_json::to_string_pretty(&value).unwrap()).unwrap();

        prepare_goose_home(&root).unwrap();

        let merged: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(merged["max_retries"], 0);
        assert_eq!(merged["max_retry_interval_ms"], 5000);
        assert_eq!(merged["initial_retry_interval_ms"], 1000);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn sidecar_command_starts_in_the_goose_home() {
        let home = temp_root();
        let command = configure_goose_command(Command::new("goose"), &home, "token", "", "", &[]);

        assert_eq!(command.get_current_dir(), Some(home.as_path()));

        fs::remove_dir_all(home).ok();
    }

    #[test]
    fn token_is_64_hex_and_unique() {
        let first = generate_token();
        let second = generate_token();

        assert_eq!(first.len(), 64);
        assert!(first.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(first, second);
    }

    #[cfg(windows)]
    #[test]
    fn discovery_fails_fast_when_child_exits() {
        let mut child = std::process::Command::new("cmd")
            .args(["/c", "exit", "1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();

        let started = std::time::Instant::now();
        assert!(
            wait_for_discovered_sidecar(&mut child, "test-token", Duration::from_secs(2)).is_none()
        );
        assert!(started.elapsed() < Duration::from_secs(1));
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn readiness_fails_fast_when_child_exits() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let mut child = std::process::Command::new("cmd")
            .args(["/c", "exit", "1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();

        let started = std::time::Instant::now();
        assert!(!wait_for_ready_sidecar(
            &mut child,
            port,
            "test-token",
            Duration::from_secs(2)
        ));
        assert!(started.elapsed() < Duration::from_secs(1));
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn readiness_times_out_for_live_child_and_closed_port() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let mut child = std::process::Command::new("cmd")
            .args(["/c", "ping", "-n", "30", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();

        let started = std::time::Instant::now();
        assert!(!wait_for_ready_sidecar(
            &mut child,
            port,
            "test-token",
            Duration::from_millis(300)
        ));
        assert!(started.elapsed() >= Duration::from_millis(250));
        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn readiness_succeeds_for_live_child_and_open_port() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let _server = std::thread::spawn(move || {
            for _ in 0..5 {
                let Ok((mut socket, _)) = listener.accept() else {
                    break;
                };
                let mut request = [0u8; 512];
                let count = socket.read(&mut request).unwrap_or(0);
                let text = String::from_utf8_lossy(&request[..count]);
                let response: &[u8] = if text.contains("GET /mcp-app-proxy?secret=test-token ") {
                    b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n<html><title>MCP App Sandbox</title></html>"
                } else {
                    b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                };
                let _ = socket.write_all(response);
            }
        });
        let mut child = std::process::Command::new("cmd")
            .args(["/c", "ping", "-n", "30", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();

        assert!(wait_for_ready_sidecar(
            &mut child,
            port,
            "test-token",
            Duration::from_secs(1)
        ));
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn readiness_rejects_a_wrong_token() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let Ok((mut socket, _)) = listener.accept() else {
                return;
            };
            let mut request = [0u8; 512];
            let _ = socket.read(&mut request);
            let _ = socket.write_all(
                b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
        });

        assert!(!sidecar_health_ok(port, "wrong-token"));
        let _ = server.join();
    }

    #[test]
    fn readiness_rejects_a_port_that_is_not_the_health_endpoint() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let Ok((mut socket, _)) = listener.accept() else {
                return;
            };
            let mut request = [0u8; 512];
            let _ = socket.read(&mut request);
            let _ = socket.write_all(
                b"HTTP/1.1 404 Not Found\r\nContent-Length: 3\r\nConnection: close\r\n\r\nno!",
            );
        });

        assert!(!sidecar_health_ok(port, "test-token"));
        let _ = server.join();
    }

    #[test]
    fn readiness_rejects_a_plain_ok_page_from_another_process() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let Ok((mut socket, _)) = listener.accept() else {
                return;
            };
            let mut request = [0u8; 512];
            let _ = socket.read(&mut request);
            let _ = socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
        });

        assert!(!sidecar_health_ok(port, "test-token"));
        let _ = server.join();
    }

    #[test]
    fn rejects_an_oversized_goose_config_file() {
        let root = temp_root();
        let path = root.join("config.yaml");
        fs::write(&path, vec![b'x'; MAX_GOOSE_CONFIG_BYTES + 1]).unwrap();
        assert!(ensure_context_files(&path).is_err());
        fs::remove_dir_all(root).ok();
    }
}
