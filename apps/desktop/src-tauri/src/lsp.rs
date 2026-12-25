//! Minimal LSP client used to surface local language-server diagnostics for a
//! single file. Servers are spawned on demand and killed after each query.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::env;
use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

const DEFAULT_TIMEOUT_MS: u64 = 20_000;
const MAX_TIMEOUT_MS: u64 = 120_000;
const QUIET: Duration = Duration::from_millis(500);
const EMPTY_QUIET: Duration = Duration::from_millis(2_000);
const MAX_MESSAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_SOURCE_BYTES: u64 = 1024 * 1024;
const MAX_DIAGNOSTICS: usize = 300;
const CACHE_TTL: Duration = Duration::from_secs(300);
const SERVER_IDLE: Duration = Duration::from_secs(300);
const INIT_ID: i64 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub line: u32,
    pub column: u32,
    pub severity: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsResult {
    pub available: bool,
    pub server: Option<String>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug)]
struct CachedResult {
    length: u64,
    modified: Option<SystemTime>,
    stored: Instant,
    result: DiagnosticsResult,
}

#[derive(Default)]
pub struct LspState {
    cache: Mutex<HashMap<PathBuf, CachedResult>>,
    running: Mutex<HashSet<PathBuf>>,
    servers: Mutex<HashMap<ServerKey, Arc<Mutex<LspSession>>>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ServerKey {
    binary: PathBuf,
    root: PathBuf,
    language_id: &'static str,
}

struct LspSession {
    child: Arc<Mutex<Child>>,
    stdin: Option<ChildStdin>,
    receiver: Receiver<Value>,
    open_uris: HashSet<String>,
    last_used: Instant,
}

impl LspSession {
    fn is_alive(&mut self) -> bool {
        self.child
            .lock()
            .ok()
            .and_then(|mut child| child.try_wait().ok())
            .is_some_and(|status| status.is_none())
    }
}

impl Drop for LspSession {
    fn drop(&mut self) {
        self.stdin.take();
        kill_child(&self.child);
    }
}

struct RunningGuard<'a> {
    state: &'a LspState,
    file: PathBuf,
}

impl Drop for RunningGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut running) = self.state.running.lock() {
            running.remove(&self.file);
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct ServerSpec {
    command: &'static str,
    args: &'static [&'static str],
    language_id: &'static str,
}

fn server_spec(path: &str) -> Option<ServerSpec> {
    let extension = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
    let spec = match extension.as_str() {
        "rs" => ServerSpec {
            command: "rust-analyzer",
            args: &[],
            language_id: "rust",
        },
        "ts" | "mts" | "cts" => ServerSpec {
            command: "typescript-language-server",
            args: &["--stdio"],
            language_id: "typescript",
        },
        "tsx" => ServerSpec {
            command: "typescript-language-server",
            args: &["--stdio"],
            language_id: "typescriptreact",
        },
        "js" | "mjs" | "cjs" => ServerSpec {
            command: "typescript-language-server",
            args: &["--stdio"],
            language_id: "javascript",
        },
        "jsx" => ServerSpec {
            command: "typescript-language-server",
            args: &["--stdio"],
            language_id: "javascriptreact",
        },
        "py" | "pyi" => ServerSpec {
            command: "pyright-langserver",
            args: &["--stdio"],
            language_id: "python",
        },
        "go" => ServerSpec {
            command: "gopls",
            args: &[],
            language_id: "go",
        },
        _ => return None,
    };
    Some(spec)
}

fn find_executable(name: &str) -> Option<PathBuf> {
    find_executable_in(name, env::var_os("PATH"), env::var("PATHEXT").ok())
}

fn find_executable_in(
    name: &str,
    path: Option<OsString>,
    pathext: Option<String>,
) -> Option<PathBuf> {
    let path = path?;
    let extensions: Vec<String> = pathext
        .unwrap_or_else(|| ".EXE;.CMD;.BAT".to_string())
        .split(';')
        .filter(|entry| !entry.is_empty())
        .map(|entry| entry.to_ascii_lowercase())
        .collect();
    for directory in env::split_paths(&path) {
        // npm installs an extensionless sh shim next to the .cmd batch file;
        // the sh shim is not executable on Windows, so prefer PATHEXT first.
        for extension in &extensions {
            let candidate = directory.join(format!("{name}{extension}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        let direct = directory.join(name);
        if direct.is_file() && is_native_executable(&direct, &extensions) {
            return Some(direct);
        }
    }
    None
}

fn is_native_executable(path: &Path, extensions: &[String]) -> bool {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase());
    if let Some(extension) = extension {
        return extensions.iter().any(|item| item == &extension);
    }
    let mut magic = [0u8; 2];
    std::fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut magic))
        .map(|()| &magic == b"MZ")
        .unwrap_or(false)
}

/// Drops the `\\?\` verbatim prefix so the path becomes a normal file URI.
fn display_path(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

fn file_uri(path: &Path) -> io::Result<String> {
    url::Url::from_file_path(display_path(path))
        .map(|url| url.to_string())
        .map_err(|()| io::Error::new(io::ErrorKind::InvalidInput, "无法将路径转换为 URI"))
}

fn write_message<W: Write>(writer: &mut W, value: &Value) -> io::Result<()> {
    let body = serde_json::to_vec(value)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    write!(writer, "Content-Length: {}\r\n\r\n", body.len())?;
    writer.write_all(&body)?;
    writer.flush()
}

fn read_line_capped<R: BufRead>(reader: &mut R, limit: usize) -> io::Result<Option<String>> {
    let mut bytes = Vec::new();
    loop {
        let (take, terminated) = {
            let available = reader.fill_buf()?;
            if available.is_empty() {
                return Ok(if bytes.is_empty() {
                    None
                } else {
                    Some(String::from_utf8_lossy(&bytes).into_owned())
                });
            }
            match available.iter().position(|byte| *byte == b'\n') {
                Some(index) => (index + 1, true),
                None => (available.len(), false),
            }
        };
        if bytes.len() + take > limit {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "语言服务器头部过长",
            ));
        }
        {
            let available = reader.fill_buf()?;
            bytes.extend_from_slice(&available[..take]);
        }
        reader.consume(take);
        if terminated {
            return Ok(Some(String::from_utf8_lossy(&bytes).into_owned()));
        }
    }
}

fn read_message<R: BufRead>(reader: &mut R) -> io::Result<Option<Value>> {
    let mut length: Option<usize> = None;
    let mut saw_header = false;
    loop {
        let Some(line) = read_line_capped(reader, MAX_MESSAGE_BYTES)? else {
            return Ok(None);
        };
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            saw_header = true;
            if name.eq_ignore_ascii_case("Content-Length") {
                length = value.trim().parse::<usize>().ok();
            }
        }
    }
    if !saw_header {
        return Ok(None);
    }
    let length =
        length.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "缺少 Content-Length"))?;
    if length > MAX_MESSAGE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "语言服务器消息过大",
        ));
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body)?;
    let value = serde_json::from_slice(&body)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    Ok(Some(value))
}

fn spawn_reader(stdout: ChildStdout) -> Receiver<Value> {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(value)) = read_message(&mut reader) {
            if sender.send(value).is_err() {
                break;
            }
        }
    });
    receiver
}

fn severity_name(severity: Option<&Value>) -> &'static str {
    match severity.and_then(Value::as_u64) {
        Some(1) => "error",
        Some(2) => "warning",
        Some(3) => "info",
        Some(4) => "hint",
        _ => "info",
    }
}

fn severity_rank(severity: &str) -> u8 {
    match severity {
        "error" => 0,
        "warning" => 1,
        "info" => 2,
        _ => 3,
    }
}

fn parse_diagnostics(params: &Value) -> Vec<Diagnostic> {
    let Some(items) = params.get("diagnostics").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut diagnostics = Vec::new();
    for item in items {
        let Some(message) = item.get("message").and_then(Value::as_str) else {
            continue;
        };
        let message = message.trim();
        if message.is_empty() {
            continue;
        }
        let line = item
            .pointer("/range/start/line")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let column = item
            .pointer("/range/start/character")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        diagnostics.push(Diagnostic {
            line: (line.min(u32::MAX as u64) as u32).saturating_add(1),
            column: (column.min(u32::MAX as u64) as u32).saturating_add(1),
            severity: severity_name(item.get("severity")).to_string(),
            message: message.to_string(),
            source: item
                .get("source")
                .and_then(Value::as_str)
                .map(str::to_string),
        });
        if diagnostics.len() >= MAX_DIAGNOSTICS {
            break;
        }
    }
    diagnostics.sort_by(|left, right| {
        left.line
            .cmp(&right.line)
            .then_with(|| left.column.cmp(&right.column))
            .then_with(|| severity_rank(&left.severity).cmp(&severity_rank(&right.severity)))
    });
    diagnostics
}

fn auto_reply<W: Write>(writer: &mut W, message: &Value) {
    if message.get("method").is_none() {
        return;
    }
    let Some(id) = message.get("id") else {
        return;
    };
    let result = match message.get("method").and_then(Value::as_str) {
        Some("workspace/configuration") => {
            let count = message
                .pointer("/params/items")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            Value::Array(vec![Value::Null; count])
        }
        _ => Value::Null,
    };
    let _ = write_message(
        writer,
        &json!({ "jsonrpc": "2.0", "id": id, "result": result }),
    );
}

fn wait_for_response<W: Write>(
    receiver: &Receiver<Value>,
    writer: &mut W,
    id: i64,
    deadline: Instant,
) -> io::Result<()> {
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "语言服务器初始化超时",
            ));
        }
        match receiver.recv_timeout(remaining) {
            Ok(message) => {
                if message.get("id").and_then(Value::as_i64) == Some(id) {
                    if let Some(error) = message.get("error") {
                        return Err(io::Error::other(format!("语言服务器初始化失败：{error}")));
                    }
                    return Ok(());
                }
                auto_reply(writer, &message);
            }
            Err(RecvTimeoutError::Timeout) => {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "语言服务器初始化超时",
                ))
            }
            Err(RecvTimeoutError::Disconnected) => {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "语言服务器已退出",
                ))
            }
        }
    }
}

fn collect_diagnostics<W: Write>(
    receiver: &Receiver<Value>,
    uri: &str,
    deadline: Instant,
    quiet: Duration,
    empty_quiet: Duration,
    writer: &mut W,
) -> Option<Vec<Diagnostic>> {
    let mut latest = Vec::new();
    let mut received_publish = false;
    let mut last_publish_at: Option<Instant> = None;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let quiet_window = if latest.is_empty() {
            empty_quiet
        } else {
            quiet
        };
        let wait = match last_publish_at {
            Some(at) => quiet_window.saturating_sub(at.elapsed()).min(remaining),
            None => remaining,
        };
        if wait.is_zero() {
            break;
        }
        match receiver.recv_timeout(wait) {
            Ok(message) => {
                let is_publish = message.get("method").and_then(Value::as_str)
                    == Some("textDocument/publishDiagnostics");
                if is_publish {
                    if let Some(params) = message.get("params") {
                        if params.get("uri").and_then(Value::as_str) == Some(uri) {
                            latest = parse_diagnostics(params);
                            received_publish = true;
                            last_publish_at = Some(Instant::now());
                        }
                    }
                } else {
                    auto_reply(writer, &message);
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if received_publish {
                    break;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    received_publish.then_some(latest)
}

/// Batch shims installed by npm must run through `cmd.exe`.
fn build_command(binary: &Path, args: &[&str]) -> Command {
    let extension = binary
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase());
    let mut command = if matches!(extension.as_deref(), Some("cmd" | "bat")) {
        let mut command = crate::platform::quiet_command("cmd");
        command.arg("/C").arg(binary);
        command
    } else {
        crate::platform::quiet_command(binary)
    };
    command.args(args);
    command
}

fn start_session(
    binary: &Path,
    spec: ServerSpec,
    root: &Path,
    deadline: Instant,
) -> io::Result<LspSession> {
    let root_uri = file_uri(root)?;
    let workspace_name = root
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "workspace".to_string());
    let child = Arc::new(Mutex::new(
        build_command(binary, spec.args)
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?,
    ));
    let (stdin, stdout) = {
        let mut guard = child
            .lock()
            .map_err(|_| io::Error::other("语言服务器状态不可用"))?;
        (guard.stdin.take(), guard.stdout.take())
    };
    let Some(mut stdin) = stdin else {
        kill_child(&child);
        return Err(io::Error::other("语言服务器缺少 stdin"));
    };
    let Some(stdout) = stdout else {
        kill_child(&child);
        return Err(io::Error::other("语言服务器缺少 stdout"));
    };
    let receiver = spawn_reader(stdout);
    let initialized = (|| -> io::Result<()> {
        write_message(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": INIT_ID,
                "method": "initialize",
                "params": {
                    "processId": null,
                    "clientInfo": { "name": "zoder" },
                    "rootUri": root_uri,
                    "workspaceFolders": [{ "uri": root_uri, "name": workspace_name }],
                    "capabilities": {
                        "workspace": { "workspaceFolders": false, "configuration": false },
                        "textDocument": {
                            "publishDiagnostics": { "relatedInformation": false }
                        },
                        "window": { "workDoneProgress": false }
                    }
                }
            }),
        )?;
        wait_for_response(&receiver, &mut stdin, INIT_ID, deadline)?;
        write_message(
            &mut stdin,
            &json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }),
        )
    })();
    if let Err(error) = initialized {
        kill_child(&child);
        return Err(error);
    }
    Ok(LspSession {
        child,
        stdin: Some(stdin),
        receiver,
        open_uris: HashSet::new(),
        last_used: Instant::now(),
    })
}

fn query_session(
    session: &mut LspSession,
    spec: ServerSpec,
    file: &Path,
    source: &str,
    timeout: Duration,
    deadline: Instant,
) -> io::Result<Option<Vec<Diagnostic>>> {
    let child = Arc::clone(&session.child);
    let (cancel_tx, cancel_rx) = mpsc::channel::<()>();
    let watchdog = thread::spawn(move || {
        if cancel_rx
            .recv_timeout(timeout + Duration::from_secs(2))
            .is_err()
        {
            kill_child(&child);
        }
    });
    let outcome = (|| -> io::Result<Option<Vec<Diagnostic>>> {
        let file_uri = file_uri(file)?;
        let stdin = session
            .stdin
            .as_mut()
            .ok_or_else(|| io::Error::other("语言服务器缺少 stdin"))?;
        while let Ok(message) = session.receiver.try_recv() {
            auto_reply(stdin, &message);
        }
        if session.open_uris.remove(&file_uri) {
            let _ = write_message(
                stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "method": "textDocument/didClose",
                    "params": { "textDocument": { "uri": file_uri } }
                }),
            );
        }
        write_message(
            stdin,
            &json!({
                "jsonrpc": "2.0",
                "method": "textDocument/didOpen",
                "params": {
                    "textDocument": {
                        "uri": file_uri,
                        "languageId": spec.language_id,
                        "version": 1,
                        "text": source
                    }
                }
            }),
        )?;
        session.open_uris.insert(file_uri.clone());
        session.last_used = Instant::now();
        Ok(collect_diagnostics(
            &session.receiver,
            &file_uri,
            deadline,
            QUIET,
            EMPTY_QUIET,
            stdin,
        ))
    })();
    let _ = cancel_tx.send(());
    let _ = watchdog.join();
    outcome
}

#[cfg(test)]
fn run_lsp(
    binary: &Path,
    spec: ServerSpec,
    root: &Path,
    file: &Path,
    source: &str,
    timeout: Duration,
) -> io::Result<Option<Vec<Diagnostic>>> {
    let deadline = Instant::now() + timeout;
    let mut session = start_session(binary, spec, root, deadline)?;
    query_session(&mut session, spec, file, source, timeout, deadline)
}

fn sweep_servers(state: &LspState) {
    if let Ok(mut servers) = state.servers.lock() {
        servers.retain(|_, entry| match entry.try_lock() {
            Ok(mut session) => session.last_used.elapsed() <= SERVER_IDLE && session.is_alive(),
            Err(_) => true,
        });
    }
}

fn acquire_session(
    state: &LspState,
    key: &ServerKey,
    binary: &Path,
    spec: ServerSpec,
    root: &Path,
    deadline: Instant,
) -> io::Result<Arc<Mutex<LspSession>>> {
    sweep_servers(state);
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| io::Error::other("语言服务器状态不可用"))?;
    if let Some(entry) = servers.get(key) {
        let usable = entry
            .try_lock()
            .map(|mut session| session.is_alive())
            .unwrap_or(true);
        if usable {
            return Ok(Arc::clone(entry));
        }
        servers.remove(key);
    }
    let session = start_session(binary, spec, root, deadline)?;
    let entry = Arc::new(Mutex::new(session));
    servers.insert(key.clone(), Arc::clone(&entry));
    Ok(entry)
}

fn kill_child(child: &Arc<Mutex<Child>>) {
    if let Ok(mut guard) = child.lock() {
        let _ = guard.kill();
        let _ = guard.wait();
    }
}

fn unavailable() -> DiagnosticsResult {
    DiagnosticsResult {
        available: false,
        server: None,
        diagnostics: Vec::new(),
    }
}

fn cached_result(
    state: &LspState,
    file: &Path,
    length: u64,
    modified: Option<SystemTime>,
) -> Option<DiagnosticsResult> {
    let guard = state.cache.lock().ok()?;
    let entry = guard.get(file)?;
    if entry.length != length || entry.modified != modified || entry.stored.elapsed() > CACHE_TTL {
        return None;
    }
    Some(entry.result.clone())
}

fn store_result(
    state: &LspState,
    file: &Path,
    length: u64,
    modified: Option<SystemTime>,
    result: &DiagnosticsResult,
) {
    if let Ok(mut guard) = state.cache.lock() {
        if guard.len() > 64 {
            guard.retain(|_, entry| entry.stored.elapsed() <= CACHE_TTL);
        }
        guard.insert(
            file.to_path_buf(),
            CachedResult {
                length,
                modified,
                stored: Instant::now(),
                result: result.clone(),
            },
        );
    }
}

fn clear_cache(state: &LspState) {
    if let Ok(mut cache) = state.cache.lock() {
        cache.clear();
    }
}

#[tauri::command]
pub fn lsp_invalidate_cache(state: tauri::State<'_, LspState>) -> Result<(), String> {
    // R5 F3: unguarded on purpose; the cache holds entries this app already diagnosed
    // locally, and refusing to drop them under a remote scope strands them.
    clear_cache(state.inner());
    Ok(())
}

fn diagnose(
    state: &LspState,
    workspace: &str,
    path: &str,
    timeout_ms: Option<u64>,
    force: bool,
) -> Result<DiagnosticsResult, String> {
    let root = PathBuf::from(workspace);
    let file = crate::workspace::resolve_within(&root, path).map_err(|error| error.to_string())?;
    {
        let mut running = state
            .running
            .lock()
            .map_err(|_| "LSP 状态不可用".to_string())?;
        if !running.insert(file.clone()) {
            return Ok(unavailable());
        }
    }
    let _running = RunningGuard {
        state,
        file: file.clone(),
    };
    let handle = match crate::platform::open_file_within(&file, &root) {
        Ok(handle) => handle,
        Err(_) => return Ok(unavailable()),
    };
    let metadata = handle.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_SOURCE_BYTES {
        return Ok(unavailable());
    }
    let Some(spec) = server_spec(path) else {
        return Ok(unavailable());
    };
    let Some(binary) = find_executable(spec.command) else {
        return Ok(unavailable());
    };
    let modified = metadata.modified().ok();
    if !force {
        if let Some(cached) = cached_result(state, &file, metadata.len(), modified) {
            return Ok(cached);
        }
    }
    let bytes = match crate::fsutil::read_open_file_capped(handle, MAX_SOURCE_BYTES as usize) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        Ok(crate::fsutil::CappedRead::TooLarge | crate::fsutil::CappedRead::Missing) => {
            return Ok(unavailable())
        }
        Err(error) => return Err(error.to_string()),
    };
    let source = String::from_utf8_lossy(&bytes).into_owned();
    let timeout = Duration::from_millis(
        timeout_ms
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(1_000, MAX_TIMEOUT_MS),
    );
    let key = ServerKey {
        binary: binary.clone(),
        root: root.clone(),
        language_id: spec.language_id,
    };
    let deadline = Instant::now() + timeout;
    let session = match acquire_session(state, &key, &binary, spec, &root, deadline) {
        Ok(session) => session,
        Err(error) => {
            crate::log_debug!("lsp", "{}: {}", path, error);
            return Ok(unavailable());
        }
    };
    let outcome = match session.lock() {
        Ok(mut session) => query_session(&mut session, spec, &file, &source, timeout, deadline),
        Err(_) => Err(io::Error::other("语言服务器状态不可用")),
    };
    let diagnostics = match outcome {
        Ok(Some(diagnostics)) => diagnostics,
        Ok(None) => return Ok(unavailable()),
        Err(error) => {
            if let Ok(mut servers) = state.servers.lock() {
                if servers
                    .get(&key)
                    .is_some_and(|entry| Arc::ptr_eq(entry, &session))
                {
                    servers.remove(&key);
                }
            }
            drop(session);
            crate::log_debug!("lsp", "{}: {}", path, error);
            return Ok(unavailable());
        }
    };
    let result = DiagnosticsResult {
        available: true,
        server: Some(spec.command.to_string()),
        diagnostics,
    };
    store_result(state, &file, metadata.len(), modified, &result);
    Ok(result)
}

/// Audit S3: language servers run inside the workspace, so a workspace must
/// be explicitly trusted before one is spawned for it.
fn diagnostics_trusted(backend: &crate::goose::BackendState, workspace: &str) -> bool {
    crate::workspace_trust::is_trusted(&backend.home, workspace)
}

#[tauri::command]
pub async fn lsp_diagnostics(
    app: tauri::AppHandle,
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    path: String,
    timeout_ms: Option<u64>,
    force: Option<bool>,
) -> Result<DiagnosticsResult, String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    if !diagnostics_trusted(&backend, &workspace) {
        // Audit S3: starting rust-analyzer / tsserver inside an untrusted
        // workspace lets repo config execute code (build.rs, tsconfig plugins).
        return Ok(unavailable());
    }
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<LspState>();
        diagnose(
            &state,
            &workspace,
            &path,
            timeout_ms,
            force.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;
    use std::sync::mpsc;

    fn read_all(mut bytes: &[u8]) -> Vec<Value> {
        let mut values = Vec::new();
        while let Some(value) = read_message(&mut bytes).expect("frame") {
            values.push(value);
        }
        values
    }

    #[test]
    fn rejects_oversized_header_lines() {
        let mut reader = &b"X-Long: 123456789012345\r\n\r\n"[..];
        assert!(read_line_capped(&mut reader, 8).is_err());
    }

    #[test]
    fn writes_and_reads_lsp_frames() {
        let value = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize" });
        let mut buffer = Vec::new();
        write_message(&mut buffer, &value).unwrap();
        assert!(buffer.starts_with(b"Content-Length: "));

        let mut cursor = Cursor::new(buffer);
        let parsed = read_message(&mut cursor).unwrap().unwrap();
        assert_eq!(parsed, value);
    }

    #[test]
    fn reads_frames_with_extra_headers() {
        let body = br#"{"jsonrpc":"2.0","method":"initialized"}"#;
        let mut frame = format!(
            "Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: {}\r\n\r\n",
            body.len()
        )
        .into_bytes();
        frame.extend_from_slice(body);

        let mut cursor = Cursor::new(frame);
        let parsed = read_message(&mut cursor).unwrap().unwrap();
        assert_eq!(parsed["method"], "initialized");
    }

    #[test]
    fn rejects_oversized_frames() {
        let mut frame = b"Content-Length: 999999999\r\n\r\n".to_vec();
        frame.extend_from_slice(b"{}");
        let mut cursor = Cursor::new(frame);
        assert!(read_message(&mut cursor).is_err());
    }

    #[test]
    fn clearing_the_cache_drops_stored_results() {
        let state = LspState::default();
        let file = PathBuf::from("C:\\work\\src\\main.rs");
        let result = DiagnosticsResult {
            available: true,
            server: Some("rust-analyzer".to_string()),
            diagnostics: Vec::new(),
        };
        store_result(&state, &file, 10, None, &result);

        assert!(cached_result(&state, &file, 10, None).is_some());
        clear_cache(&state);
        assert!(cached_result(&state, &file, 10, None).is_none());
    }

    #[test]
    fn maps_lsp_severities() {
        assert_eq!(severity_name(Some(&json!(1))), "error");
        assert_eq!(severity_name(Some(&json!(2))), "warning");
        assert_eq!(severity_name(Some(&json!(3))), "info");
        assert_eq!(severity_name(Some(&json!(4))), "hint");
        assert_eq!(severity_name(Some(&json!(9))), "info");
        assert_eq!(severity_name(None), "info");
    }

    #[test]
    fn parses_publish_diagnostics_with_one_based_positions() {
        let params = json!({
            "uri": "file:///a.rs",
            "diagnostics": [
                {
                    "range": { "start": { "line": 4, "character": 2 } },
                    "severity": 1,
                    "message": "mismatched types",
                    "source": "rustc"
                },
                {
                    "range": { "start": { "line": 1, "character": 0 } },
                    "severity": 2,
                    "message": "unused variable"
                },
                {
                    "range": { "start": { "line": 9, "character": 0 } },
                    "severity": 1,
                    "message": "   "
                }
            ]
        });

        assert_eq!(
            parse_diagnostics(&params),
            vec![
                Diagnostic {
                    line: 2,
                    column: 1,
                    severity: "warning".to_string(),
                    message: "unused variable".to_string(),
                    source: None,
                },
                Diagnostic {
                    line: 5,
                    column: 3,
                    severity: "error".to_string(),
                    message: "mismatched types".to_string(),
                    source: Some("rustc".to_string()),
                },
            ]
        );
    }

    #[test]
    fn selects_server_by_extension() {
        assert_eq!(server_spec("src/main.rs").unwrap().command, "rust-analyzer");
        assert_eq!(server_spec("src/app.ts").unwrap().language_id, "typescript");
        assert_eq!(
            server_spec("src/App.tsx").unwrap().language_id,
            "typescriptreact"
        );
        assert_eq!(
            server_spec("src/app.jsx").unwrap().language_id,
            "javascriptreact"
        );
        assert_eq!(server_spec("tool.py").unwrap().language_id, "python");
        assert_eq!(server_spec("main.go").unwrap().language_id, "go");
        assert!(server_spec("README.md").is_none());
    }

    #[test]
    fn finds_executables_on_path() {
        let dir = std::env::temp_dir().join(format!("zoder-lsp-find-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fake-lsp.exe"), b"").unwrap();

        let path = std::env::join_paths([dir.as_os_str()]).unwrap();
        assert_eq!(
            find_executable_in("fake-lsp", Some(path.clone()), Some(".EXE".to_string())),
            Some(dir.join("fake-lsp.exe"))
        );
        assert!(find_executable_in("missing-lsp", Some(path), Some(".EXE".to_string())).is_none());

        std::fs::write(dir.join("shim-lsp"), b"#!/bin/sh\n").unwrap();
        std::fs::write(dir.join("shim-lsp.cmd"), b"").unwrap();
        let path = std::env::join_paths([dir.as_os_str()]).unwrap();
        assert_eq!(
            find_executable_in("shim-lsp", Some(path), Some(".EXE;.CMD".to_string())),
            Some(dir.join("shim-lsp.cmd"))
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wraps_batch_servers_in_cmd() {
        let command = build_command(
            Path::new(r"C:\tools\typescript-language-server.cmd"),
            &["--stdio"],
        );
        assert_eq!(command.get_program(), std::ffi::OsStr::new("cmd"));
        let args: Vec<std::ffi::OsString> =
            command.get_args().map(|arg| arg.to_os_string()).collect();
        assert_eq!(
            args,
            vec![
                std::ffi::OsString::from("/C"),
                std::ffi::OsString::from(r"C:\tools\typescript-language-server.cmd"),
                std::ffi::OsString::from("--stdio"),
            ]
        );
        assert_eq!(
            build_command(Path::new(r"C:\bin\gopls.exe"), &[]).get_program(),
            std::ffi::OsStr::new(r"C:\bin\gopls.exe")
        );
    }

    #[test]
    fn encodes_file_uris_from_windows_paths() {
        assert_eq!(
            file_uri(Path::new(r"C:\work space\src\a.rs")).unwrap(),
            "file:///C:/work%20space/src/a.rs"
        );
        assert_eq!(
            file_uri(Path::new(r"\\?\C:\work space\a.rs")).unwrap(),
            "file:///C:/work%20space/a.rs"
        );
    }

    #[test]
    fn collects_diagnostics_and_answers_server_requests() {
        let (tx, rx) = mpsc::channel();
        tx.send(json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "client/registerCapability",
            "params": { "registrations": [] }
        }))
        .unwrap();
        tx.send(json!({
            "jsonrpc": "2.0",
            "method": "textDocument/publishDiagnostics",
            "params": {
                "uri": "file:///a.rs",
                "diagnostics": [{
                    "range": { "start": { "line": 0, "character": 0 } },
                    "severity": 1,
                    "message": "boom"
                }]
            }
        }))
        .unwrap();
        drop(tx);

        let mut replies = Vec::new();
        let found = collect_diagnostics(
            &rx,
            "file:///a.rs",
            Instant::now() + Duration::from_secs(5),
            Duration::from_millis(30),
            Duration::from_millis(30),
            &mut replies,
        )
        .expect("diagnostics");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].message, "boom");

        let replies = read_all(&replies);
        assert_eq!(replies.len(), 1);
        assert_eq!(replies[0]["id"], 7);
        assert_eq!(replies[0]["result"], Value::Null);
    }

    #[test]
    fn speaks_lsp_to_a_child_process() {
        const FAKE_SERVER: &str = r#"
let buffer = Buffer.alloc(0);
function send(value) {
  const body = Buffer.from(JSON.stringify(value));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}
function handle(message) {
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
  } else if (message.method === "initialized") {
    send({ jsonrpc: "2.0", id: 99, method: "client/registerCapability", params: { registrations: [] } });
  } else if (message.method === "textDocument/didOpen") {
    send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: {
      uri: message.params.textDocument.uri,
      diagnostics: [{
        range: { start: { line: 2, character: 1 } },
        severity: 2,
        message: "fake warning",
        source: "fake"
      }]
    } });
  } else if (message.method === "shutdown") {
    send({ jsonrpc: "2.0", id: message.id, result: null });
  } else if (message.method === "exit") {
    process.exit(0);
  }
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) return;
    const header = buffer.subarray(0, headerEnd).toString();
    const match = /Content-Length:\s*(\d+)/i.exec(header);
    if (!match) { buffer = buffer.subarray(headerEnd + 4); continue; }
    const length = Number(match[1]);
    if (buffer.length < headerEnd + 4 + length) return;
    const body = JSON.parse(buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString());
    buffer = buffer.subarray(headerEnd + 4 + length);
    handle(body);
  }
});
"#;

        if find_executable("node").is_none() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("zoder-lsp-fake-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("server.mjs"), FAKE_SERVER).unwrap();
        let source = "line one\nline two\nline three\n";
        std::fs::write(dir.join("sample.txt"), source).unwrap();

        let spec = ServerSpec {
            command: "node",
            args: &["server.mjs"],
            language_id: "plaintext",
        };
        let diagnostics = run_lsp(
            Path::new("node"),
            spec,
            &dir,
            &dir.join("sample.txt"),
            source,
            Duration::from_secs(10),
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(
            diagnostics.expect("diagnostics"),
            vec![Diagnostic {
                line: 3,
                column: 2,
                severity: "warning".to_string(),
                message: "fake warning".to_string(),
                source: Some("fake".to_string()),
            }]
        );
    }

    #[test]
    #[ignore = "spawns rust-analyzer; run manually"]
    fn rust_analyzer_reports_type_errors() {
        if find_executable("rust-analyzer").is_none() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("zoder-lsp-fixture-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(
            dir.join("Cargo.toml"),
            "[package]\nname = \"lsp-fixture\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        )
        .unwrap();
        let source = "fn main() {\n    let value: i32 = \"text\";\n    println!(\"{value}\");\n}\n";
        std::fs::write(dir.join("src/main.rs"), source).unwrap();

        let spec = server_spec("src/main.rs").unwrap();
        let binary = find_executable(spec.command).unwrap();
        let diagnostics = run_lsp(
            &binary,
            spec,
            &dir,
            &dir.join("src/main.rs"),
            source,
            Duration::from_secs(90),
        )
        .unwrap()
        .expect("diagnostics");

        let _ = std::fs::remove_dir_all(&dir);
        assert!(
            diagnostics
                .iter()
                .any(|diagnostic| diagnostic.severity == "error" && diagnostic.line == 2),
            "diagnostics: {diagnostics:?}"
        );
    }
}
