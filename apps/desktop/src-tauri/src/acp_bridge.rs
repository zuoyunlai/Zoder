use crate::local_http::{
    constant_time_eq, enable_keepalive, header_value, is_websocket_upgrade, query_param,
    read_head_with_limit, respond_empty,
};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use rustls::pki_types::ServerName;
use rustls::{ClientConnection, StreamOwned};
use rustls_platform_verifier::BuilderVerifierExt;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{self, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::process::{ChildStdin, ChildStdout};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use url::Url;

mod ws_protocol;
pub(crate) use ws_protocol::*;
type LineTransform<'a> = &'a (dyn Fn(&str) -> Result<String, String> + Send + Sync);
const MAX_CONNECTIONS: usize = 32;
const MAX_HEAD: usize = 64 * 1024;
/// Reclaim tunnels when neither side sends anything for this long. This is a
/// leak guard in addition to the WebSocket ping sent to the client.
const TUNNEL_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(90);
/// How long a bundled-sidecar tunnel stays open, draining server frames and
/// discarding them, after the WebView disconnected while a server permission
/// request was still unanswered. Within this window a reconnecting client's
/// session/load re-sends the pending request on its own new connection.
const SIDECAR_LINGER_TIMEOUT: Duration = Duration::from_secs(600);
/// One NDJSON line, and one reassembled client message, may not exceed this.
const MAX_STDIO_MESSAGE: usize = 8 * 1024 * 1024;
/// How far a client may run ahead of a child that stopped reading its stdin.
const MAX_STDIO_QUEUE: usize = 4 * 1024 * 1024;
/// Bound on handing the stdin pipe back when a tunnel ends.
const STDIN_HAND_BACK: Duration = Duration::from_secs(2);
/// Readiness poll for the child's stdout: an OS pipe has no read timeout, and
/// the pump must stay interruptible while the child is quiet.
const PIPE_POLL: Duration = Duration::from_millis(10);
/// How long dialing, or the TLS handshake with, a remote upstream may take.
const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// A `rustls` stream cannot be cloned, so one pump thread owns it; this short
/// read timeout is what brings that thread back to flush whatever the client
/// queued while the remote was quiet.
const REMOTE_PUMP_POLL: Duration = Duration::from_millis(100);
/// How far a client may run ahead of a remote upstream that stopped reading.
const MAX_REMOTE_QUEUE: usize = 4 * 1024 * 1024;
/// A non-101 answer from the remote is relayed to the client, but only this
/// much of its body is.
const MAX_REMOTE_BODY: usize = 1024 * 1024;

/// Which backend/host an outbound `session/new` goes to, and where the
/// registry lives (P2 T029). Credentials are looked up only under `host_id`.
#[derive(Clone)]
pub(crate) struct BridgeCredentialContext {
    pub root: std::path::PathBuf,
    pub backend_id: String,
    pub host_id: String,
    pub workspace_id: Option<String>,
    /// Runtime incarnation the injected Zoder MCP caller token is bound to.
    pub incarnation: u64,
}

/// Method-level audit sink for one bridge: backend id plus the optional data
/// root used to persist the aggregate across restarts.
#[derive(Clone)]
struct BridgeAudit {
    backend_id: String,
    root: Option<std::path::PathBuf>,
}

impl BridgeAudit {
    fn for_credentials(context: &BridgeCredentialContext) -> Self {
        Self {
            backend_id: context.backend_id.clone(),
            root: Some(context.root.clone()),
        }
    }

    fn memory(backend_id: &str) -> Self {
        Self {
            backend_id: backend_id.to_string(),
            root: None,
        }
    }

    fn record_line(&self, line: &str) {
        match self.root.as_deref() {
            Some(root) => crate::audit::record_line_persisted(root, &self.backend_id, line),
            None => crate::audit::record_line(&self.backend_id, line),
        }
    }
}

/// A blocking reader that polls a short socket timeout so a teardown flag
/// interrupts it even while the client is idle. Timeouts are retried inside
/// `read` without consuming bytes, so `read_exact` never loses a partial frame.
struct InterruptibleStream {
    inner: TcpStream,
    stop: Arc<AtomicBool>,
}

impl Read for InterruptibleStream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.stop.load(Ordering::SeqCst) {
                return Ok(0);
            }
            match self.inner.read(buffer) {
                Ok(read) => return Ok(read),
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock
                            | io::ErrorKind::TimedOut
                            | io::ErrorKind::Interrupted
                    ) => {}
                Err(error) => return Err(error),
            }
        }
    }
}

fn audited_transform(
    context: Option<&BridgeCredentialContext>,
    audit: &BridgeAudit,
) -> impl Fn(&str) -> Result<String, String> + Send + Sync + 'static {
    let context = context.cloned();
    let audit = audit.clone();
    move |line: &str| {
        audit.record_line(line);
        match context.as_ref() {
            Some(context) => apply_bridge_credentials(line, context),
            None => Ok(line.to_string()),
        }
    }
}

fn bridge_now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Adds the Zoder MCP entry with a fresh short-lived caller token to
/// `session/new` only when this backend holds an explicit current grant.
fn inject_zoder_server(
    line: &str,
    context: &BridgeCredentialContext,
    registry: &crate::mcp_registry::McpRegistryFile,
    grants: &crate::mcp_registry::McpGrantsFile,
) -> Result<String, String> {
    let mut value: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        Err(_) => return Ok(line.to_string()),
    };
    if value.get("method").and_then(Value::as_str) != Some("session/new") {
        return Ok(line.to_string());
    }
    if !crate::features::is_enabled(&context.root, crate::features::ZODER_MCP) {
        return Ok(line.to_string());
    }
    if !crate::zoder_mcp::zoder_grant_present(
        registry,
        grants,
        &context.host_id,
        &context.backend_id,
        context.workspace_id.as_deref(),
    ) {
        return Ok(line.to_string());
    }
    let server = crate::zoder_mcp::global_server()?;
    let thread_id = value
        .pointer("/params/_meta/zoder/threadId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty() && value.len() <= 128)
        .map(str::to_string);
    let Some(entry) = server.injection_for(
        &context.root,
        registry,
        grants,
        &context.host_id,
        &context.backend_id,
        context.incarnation.max(1),
        context.workspace_id.as_deref(),
        thread_id,
        bridge_now_secs(),
    ) else {
        return Ok(line.to_string());
    };
    let Some(params) = value.get_mut("params").and_then(Value::as_object_mut) else {
        return Ok(line.to_string());
    };
    let servers = params
        .entry("mcpServers".to_string())
        .or_insert_with(|| json!([]));
    let Some(list) = servers.as_array_mut() else {
        *servers = json!([entry]);
        return serde_json::to_string(&value)
            .map_err(|error| format!("无法序列化 Zoder MCP 注入请求：{error}"));
    };
    if !list.iter().any(|server| {
        server.get("name").and_then(Value::as_str) == Some(crate::zoder_mcp::ZODER_SERVER_ID)
    }) {
        list.push(entry);
    }
    serde_json::to_string(&value).map_err(|error| format!("无法序列化 Zoder MCP 注入请求：{error}"))
}

/// Rewrites one client JSON-RPC line through `mcp_secrets`; unrelated lines
/// pass through unchanged. Errors name only the server/field.
pub(crate) fn apply_bridge_credentials(
    line: &str,
    context: &BridgeCredentialContext,
) -> Result<String, String> {
    let (registry, grants) = crate::mcp_registry::load_snapshot(&context.root)?;
    let ctx = crate::mcp_secrets::BridgeContext {
        backend_id: context.backend_id.clone(),
        host_id: context.host_id.clone(),
        workspace_id: context.workspace_id.clone(),
    };
    let lookup = |host: &str, server: &str, field: &str| -> Option<String> {
        // Host boundary: never resolve a credential stored for another host.
        if host != context.host_id {
            return None;
        }
        if field == "oauth.token" {
            crate::mcp_oauth::token_for_bridge(host, server)
        } else {
            crate::secrets::get_mcp_secret(host, server, field)
        }
    };
    let rewritten =
        crate::mcp_secrets::rewrite_client_message(line, &ctx, &registry, &grants, &lookup)?;
    inject_zoder_server(&rewritten, context, &registry, &grants)
}

/// Where the bridge sends authorized ACP traffic.
#[derive(Clone)]
enum Upstream {
    /// The bundled goose sidecar: a loopback port that may be swapped by a
    /// restart, plus the run secret the sidecar expects.
    Sidecar {
        port: Arc<AtomicU16>,
        secret: String,
        credentials: Option<Arc<BridgeCredentialContext>>,
        audit: BridgeAudit,
    },
    /// An external ACP agent running as a child process: NDJSON in and out of
    /// its pipes, with the bridge answering the WebSocket handshake itself.
    /// The slot is the single-tunnel lock: a tunnel takes the pipes out, and a
    /// second connection while it runs finds `None` and is refused.
    ChildStdio {
        pipes: Arc<Mutex<Option<ChildStdioPipes>>>,
        pending: Arc<Mutex<Vec<u8>>>,
        credentials: Option<Arc<BridgeCredentialContext>>,
        audit: BridgeAudit,
    },
    /// An external ACP agent reached over a WebSocket: the bridge dials it and
    /// performs the upgrade itself, so the WebView never learns the remote URL
    /// and the token stays in Rust.
    RemoteWs {
        target: RemoteWsTarget,
        token: Option<String>,
        credentials: Option<Arc<BridgeCredentialContext>>,
        audit: BridgeAudit,
    },
}

/// The pipe handles of one stdio child. The supervisor keeps owning the child
/// process, its job object and its stderr; only these two handles move here.
pub(crate) struct ChildStdioPipes {
    pub(crate) stdin: ChildStdin,
    pub(crate) stdout: BufReader<ChildStdout>,
}

/// Loopback WebSocket bridge for the desktop WebView. The UI holds a per-run
/// ticket instead of the sidecar secret, and the bridge only forwards `/acp`.
pub struct AcpBridge {
    pub port: u16,
    pub ticket: String,
    stop: Arc<AtomicBool>,
    _handle: JoinHandle<()>,
}

impl Drop for AcpBridge {
    fn drop(&mut self) {
        // One flag, three readers: the accept loop stops taking new connections,
        // every live tunnel's watchdog sees it and tears that tunnel down, and the
        // `_handle` join is not needed once the loop is woken. The accept loop
        // blocks in accept() so an idle bridge does no polling; a loopback connect
        // wakes it after the flag is set.
        // Before the flag reached the tunnels, dropping the bridge only closed the
        // listener: an established tunnel to an upstream the app never spawned (the
        // WebSocket transport) kept relaying ACP bytes after the runtime was retired.
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect_timeout(
            &SocketAddr::from(([127, 0, 0, 1], self.port)),
            Duration::from_millis(100),
        );
    }
}

impl AcpBridge {
    pub fn start(port: Arc<AtomicU16>, secret: String) -> io::Result<Self> {
        Self::start_with(
            Upstream::Sidecar {
                port,
                secret,
                credentials: None,
                audit: BridgeAudit::memory("bundled"),
            },
            HEARTBEAT_INTERVAL,
            HEARTBEAT_TIMEOUT,
        )
    }

    /// Bundled sidecar bridge with the MCP credential hook enabled (P2 T029).
    pub fn start_with_credentials(
        port: Arc<AtomicU16>,
        secret: String,
        credentials: BridgeCredentialContext,
    ) -> io::Result<Self> {
        let audit = BridgeAudit::for_credentials(&credentials);
        Self::start_with(
            Upstream::Sidecar {
                port,
                secret,
                credentials: Some(Arc::new(credentials)),
                audit,
            },
            HEARTBEAT_INTERVAL,
            HEARTBEAT_TIMEOUT,
        )
    }

    /// Serves an external ACP agent that speaks NDJSON over the given child
    /// pipes. EB T008/T009 construct it from a `backend::StdioSupervisor`.
    // Only tests construct the bridge without the credential hook now; keep the
    // helper out of the production dead-code surface without a `cfg(test)`
    // marker (source-inspection tests slice production code at that marker).
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn start_child_stdio(pipes: ChildStdioPipes) -> io::Result<Self> {
        Self::start_with(
            Upstream::ChildStdio {
                pipes: Arc::new(Mutex::new(Some(pipes))),
                pending: Arc::new(Mutex::new(Vec::new())),
                credentials: None,
                audit: BridgeAudit::memory("unknown"),
            },
            HEARTBEAT_INTERVAL,
            HEARTBEAT_TIMEOUT,
        )
    }

    /// Child stdio with the MCP credential hook enabled (P2 T029).
    pub(crate) fn start_child_stdio_with_credentials(
        pipes: ChildStdioPipes,
        credentials: BridgeCredentialContext,
    ) -> io::Result<Self> {
        let audit = BridgeAudit::for_credentials(&credentials);
        Self::start_with(
            Upstream::ChildStdio {
                pipes: Arc::new(Mutex::new(Some(pipes))),
                pending: Arc::new(Mutex::new(Vec::new())),
                credentials: Some(Arc::new(credentials)),
                audit,
            },
            HEARTBEAT_INTERVAL,
            HEARTBEAT_TIMEOUT,
        )
    }

    /// Serves an external ACP agent reachable over `ws://` or `wss://`. The URL
    /// policy is applied here, once, so no connection can be opened to an
    /// endpoint the user never could have configured. EB T008/T009 supply the
    /// resolved token (EB T019 supplies the value; until then it is `None`).
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn start_remote_ws(url: &str, token: Option<String>) -> io::Result<Self> {
        Self::start_remote_ws_inner(url, token, None)
    }

    /// Remote WebSocket bridge with the MCP credential hook enabled (P2 T029).
    pub(crate) fn start_remote_ws_with_credentials(
        url: &str,
        token: Option<String>,
        credentials: BridgeCredentialContext,
    ) -> io::Result<Self> {
        Self::start_remote_ws_inner(url, token, Some(Arc::new(credentials)))
    }

    fn start_remote_ws_inner(
        url: &str,
        token: Option<String>,
        credentials: Option<Arc<BridgeCredentialContext>>,
    ) -> io::Result<Self> {
        let target = validate_remote_ws(url)
            .map_err(|message| io::Error::new(io::ErrorKind::InvalidInput, message))?;
        let token = token.filter(|token| !token.is_empty());
        if let Some(token) = token.as_deref() {
            // The token is written into a header; a line break in it would be an
            // injection, and a credential never needs one.
            if token.contains(['\r', '\n']) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "backend token contains a control character",
                ));
            }
        }
        let audit = credentials
            .as_deref()
            .map(BridgeAudit::for_credentials)
            .unwrap_or_else(|| BridgeAudit::memory("unknown"));
        Self::start_with(
            Upstream::RemoteWs {
                target,
                token,
                credentials,
                audit,
            },
            HEARTBEAT_INTERVAL,
            HEARTBEAT_TIMEOUT,
        )
    }

    fn start_with(
        upstream: Upstream,
        heartbeat_interval: Duration,
        heartbeat_timeout: Duration,
    ) -> io::Result<Self> {
        let ticket = crate::goose::generate_token();
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(false)?;
        let port = listener.local_addr()?.port();
        let stop = Arc::new(AtomicBool::new(false));
        let accept_stop = Arc::clone(&stop);
        let accept_ticket = ticket.clone();
        let active = Arc::new(AtomicUsize::new(0));
        let handle = thread::spawn(move || {
            while !accept_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if accept_stop.load(Ordering::SeqCst) {
                            break;
                        }
                        // Accepted sockets inherit the listener's nonblocking
                        // mode on Windows; blocking is required for timeouts.
                        if let Err(error) = stream.set_nonblocking(false) {
                            crate::log_error!(
                                "acp-proxy",
                                "acp proxy could not make the socket blocking: {error}"
                            );
                            let _ = respond_empty(&mut stream, 500, "Internal Server Error");
                            continue;
                        }
                        if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                            active.fetch_sub(1, Ordering::SeqCst);
                            let _ = respond_empty(&mut stream, 429, "Too Many Requests");
                            continue;
                        }
                        let slot = ActiveSlot(Arc::clone(&active));
                        let ticket = accept_ticket.clone();
                        let upstream = upstream.clone();
                        // The connection thread gets its own handle on the *same*
                        // stop the accept loop reads, so `Drop` reaches a tunnel that
                        // is already established and not only the listener.
                        let conn_stop = Arc::clone(&accept_stop);
                        thread::spawn(move || {
                            let _slot = slot;
                            if let Err(error) = handle_client(
                                stream,
                                &upstream,
                                &ticket,
                                heartbeat_interval,
                                heartbeat_timeout,
                                conn_stop,
                            ) {
                                crate::log_error!(
                                    "acp-proxy",
                                    "acp proxy connection failed: {error}"
                                );
                            }
                        });
                    }
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::ConnectionAborted | io::ErrorKind::Interrupted
                        ) =>
                    {
                        // A queued connection can be reset before accept; the
                        // listener itself is still healthy.
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => {
                        crate::log_error!("acp-proxy", "acp proxy stopped accepting: {error}");
                        break;
                    }
                }
            }
        });
        Ok(Self {
            port,
            ticket,
            stop,
            _handle: handle,
        })
    }
}

struct ActiveSlot(Arc<AtomicUsize>);

impl Drop for ActiveSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn handle_client(
    mut client: TcpStream,
    upstream: &Upstream,
    ticket: &str,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    client.set_nonblocking(false)?;
    client.set_read_timeout(Some(Duration::from_secs(10)))?;
    client.set_write_timeout(Some(Duration::from_secs(30)))?;
    let head = read_head_with_limit(&mut client, MAX_HEAD)?;
    if head.is_empty() {
        return Ok(());
    }

    let request = head.lines().next().unwrap_or_default();
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "GET" {
        return respond_empty(&mut client, 405, "Method Not Allowed");
    }
    if target.split('?').next() != Some("/acp") {
        return respond_empty(&mut client, 404, "Not Found");
    }
    if !is_websocket_upgrade(&head) {
        return respond_empty(&mut client, 400, "Bad Request");
    }
    let presented =
        crate::query::decode_query_value(query_param(target, "token").unwrap_or_default());
    let protocol_ticket = ticket_from_protocol(&head);
    let (authorized, strip_protocol) = match protocol_ticket {
        Some((ticket_value, protocol)) if constant_time_eq(ticket_value, ticket) => {
            (true, Some(protocol))
        }
        _ => (constant_time_eq(&presented, ticket), None),
    };
    if !authorized {
        return respond_empty(&mut client, 403, "Forbidden");
    }

    match upstream {
        Upstream::Sidecar {
            port,
            secret,
            credentials,
            audit,
        } => relay_sidecar(
            client,
            port,
            secret,
            credentials.as_deref(),
            audit,
            &head,
            strip_protocol,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        ),
        Upstream::ChildStdio {
            pipes,
            pending,
            credentials,
            audit,
        } => relay_child_stdio(
            client,
            pipes,
            pending,
            credentials.as_ref(),
            audit,
            &head,
            strip_protocol,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        ),
        Upstream::RemoteWs {
            target,
            token,
            credentials,
            audit,
        } => relay_remote_ws(
            client,
            target,
            token.as_deref(),
            credentials.as_deref(),
            audit,
            &head,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        ),
    }
}

/// Reads masked client WebSocket frames and forwards them upstream through
/// `forward`, applying the MCP credential transform to text frames. A transform
/// error is answered to the client as a JSON-RPC error frame matching the
/// request id, and the failing line is not forwarded (P2 T029).
fn pump_ws_client_frames<R: Read>(
    reader: &mut R,
    forward: &mut dyn FnMut(u8, &[u8]) -> io::Result<()>,
    client_writer: &Mutex<TcpStream>,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
    transform: Option<LineTransform<'_>>,
    defer_client_close: Option<&(dyn Fn() -> bool + Send + Sync)>,
) -> io::Result<()> {
    let mut frames = ClientFrames::new(reader);
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        let frame = match frames.next_frame() {
            Ok(frame) => frame,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::UnexpectedEof
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) =>
            {
                return Ok(())
            }
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        };
        if let Ok(mut last) = activity.lock() {
            *last = Instant::now();
        }
        match frame {
            ClientFrame::Text(payload) => {
                let text = std::str::from_utf8(&payload).map_err(|_| {
                    io::Error::new(io::ErrorKind::InvalidData, "client message is not UTF-8")
                })?;
                let forwarded = match transform {
                    Some(transform) => match transform(text) {
                        Ok(rewritten) => rewritten.into_bytes(),
                        Err(message) => {
                            let id = serde_json::from_str::<serde_json::Value>(text)
                                .ok()
                                .and_then(|value| value.get("id").cloned())
                                .unwrap_or(serde_json::Value::Null);
                            let error = serde_json::json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": { "code": -32602, "message": message }
                            })
                            .to_string();
                            let mut guard = client_writer
                                .lock()
                                .map_err(|_| io::Error::other("client writer poisoned"))?;
                            write_server_text_frame(&mut *guard, error.as_bytes())?;
                            guard.flush()?;
                            continue;
                        }
                    },
                    None => payload,
                };
                forward(0x1, &forwarded)?;
            }
            ClientFrame::Ping(payload) => forward(0x9, &payload)?,
            ClientFrame::Pong => forward(0xa, &[])?,
            ClientFrame::Close(payload) => {
                // A permission request is a server→client request still waiting
                // for the browser's answer. Forwarding the Close frame would
                // make goose fail that request and cancel the pending
                // confirmation, so the bundled sidecar keeps the tunnel open
                // instead and lets the reconnect's session/load re-send it.
                if defer_client_close.is_some_and(|defer| defer()) {
                    return Ok(());
                }
                let _ = forward(0x8, &payload);
                return Ok(());
            }
        }
    }
}

/// Relay for the bundled sidecar, which is itself a WebSocket server: the bridge
/// forwards the (rewritten) handshake and then tunnels bytes in both directions.
#[allow(clippy::too_many_arguments)] // the tunnel's whole vocabulary; see relay_* callers
fn relay_sidecar(
    mut client: TcpStream,
    upstream_port: &Arc<AtomicU16>,
    secret: &str,
    credentials: Option<&BridgeCredentialContext>,
    audit: &BridgeAudit,
    head: &str,
    strip_protocol: Option<&str>,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    let port = upstream_port.load(Ordering::SeqCst);
    if port == 0 {
        return respond_empty(&mut client, 503, "Service Unavailable");
    }
    let mut sidecar = match TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_secs(5),
    ) {
        Ok(stream) => stream,
        Err(_) => return respond_empty(&mut client, 503, "Service Unavailable"),
    };
    // A restart may have swapped the sidecar while we were connecting; never
    // hand the secret to a port that is no longer the current backend.
    if upstream_port.load(Ordering::SeqCst) != port {
        let _ = sidecar.shutdown(Shutdown::Both);
        return respond_empty(&mut client, 503, "Service Unavailable");
    }
    sidecar.set_write_timeout(Some(Duration::from_secs(30)))?;
    sidecar.set_read_timeout(Some(Duration::from_secs(10)))?;
    enable_keepalive(&sidecar, 60, 10);

    let rewritten = rewrite_head(head, port, secret, strip_protocol);
    sidecar.write_all(rewritten.as_bytes())?;
    sidecar.flush()?;

    let response = read_head_with_limit(&mut sidecar, MAX_HEAD)?;
    if response.is_empty() {
        return Ok(());
    }
    let response = match strip_protocol {
        Some(protocol) if response.starts_with("HTTP/1.1 101") => {
            with_subprotocol(&response, protocol)
        }
        _ => response,
    };
    client.write_all(response.as_bytes())?;
    client.flush()?;
    if !response.starts_with("HTTP/1.1 101") {
        let _ = io::copy(&mut sidecar, &mut client);
        return Ok(());
    }
    client.set_read_timeout(Some(REMOTE_PUMP_POLL))?;
    sidecar.set_read_timeout(None)?;

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let (done_tx, done_rx) = mpsc::channel();
    // Server `session/request_permission` requests still waiting for the
    // browser's answer (JSON-RPC ids). While non-empty, a client disconnect
    // keeps the sidecar tunnel open so goose does not resolve the pending
    // confirmation as cancelled; the reconnect's session/load re-sends it on
    // its own connection (upstream `resend_pending_tool_permissions`).
    let pending_permissions: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
    let linger = Arc::new(AtomicBool::new(false));

    let client_reader = client.try_clone()?;
    let mut sidecar_writer = sidecar.try_clone()?;
    let upstream_done = done_tx.clone();
    let upstream_activity = Arc::clone(&activity);
    let upstream_done_flag = Arc::clone(&done);
    let upstream_client_writer = Arc::clone(&client_writer);
    let upstream_pending = Arc::clone(&pending_permissions);
    let upstream_bridge_stop = Arc::clone(&bridge_stop);
    let transform = audited_transform(credentials, audit);
    let upstream_linger = Arc::clone(&linger);
    let to_upstream = thread::spawn(move || {
        let mut client_reader = InterruptibleStream {
            inner: client_reader,
            stop: Arc::clone(&upstream_done_flag),
        };
        let track_transform = |line: &str| {
            note_client_permission_answer(line, &upstream_pending);
            transform(line)
        };
        let defer_close = || {
            upstream_pending
                .lock()
                .map(|pending| !pending.is_empty())
                .unwrap_or(false)
                && !upstream_bridge_stop.load(Ordering::SeqCst)
        };
        let _ = pump_ws_client_frames(
            &mut client_reader,
            &mut |opcode, payload| {
                let frame = encode_client_masked_frame(opcode, payload)?;
                sidecar_writer.write_all(&frame)
            },
            &upstream_client_writer,
            &upstream_activity,
            &upstream_done_flag,
            Some(&track_transform),
            Some(&defer_close),
        );
        let keep_open_for_replay = !upstream_done_flag.load(Ordering::SeqCst)
            && !upstream_bridge_stop.load(Ordering::SeqCst)
            && upstream_pending
                .lock()
                .map(|pending| !pending.is_empty())
                .unwrap_or(false);
        if keep_open_for_replay {
            // Do not send FIN or a Close frame upstream: leave the WebSocket
            // open while the drain side keeps reading (and discarding) frames.
            upstream_linger.store(true, Ordering::SeqCst);
            let _ = upstream_done.send(());
            return;
        }
        let _ = sidecar_writer.shutdown(Shutdown::Write);
        upstream_done_flag.store(true, Ordering::SeqCst);
        let _ = upstream_done.send(());
    });

    let upstream_reader = BufReader::new(sidecar.try_clone()?);
    let client_done = done_tx.clone();
    let client_done_flag = Arc::clone(&done);
    let relay_writer = Arc::clone(&client_writer);
    let relay_activity = Arc::clone(&activity);
    let server_pending = Arc::clone(&pending_permissions);
    let server_linger = Arc::clone(&linger);
    let to_client = thread::spawn(move || {
        let _ = relay_server_frames(
            upstream_reader,
            relay_writer,
            relay_activity,
            Some(server_pending),
            Some(server_linger),
        );
        client_done_flag.store(true, Ordering::SeqCst);
        let _ = client_done.send(());
    });

    spawn_keepalive(
        Arc::clone(&client_writer),
        Arc::clone(&activity),
        Arc::clone(&done),
        vec![client.try_clone()?, sidecar.try_clone()?],
        None,
        heartbeat_interval,
        heartbeat_timeout,
        Arc::clone(&bridge_stop),
    );

    drop(done_tx);
    let _ = done_rx.recv();
    if linger.load(Ordering::SeqCst)
        && !done.load(Ordering::SeqCst)
        && !bridge_stop.load(Ordering::SeqCst)
    {
        // The WebView went away while a permission request was unanswered.
        // Stop talking to the client, stop the idle watchdog from reaping the
        // silent tunnel, and keep draining the sidecar socket. A reconnecting
        // client loads the session on a fresh connection; goose re-sends the
        // pending request there. Once the grace window ends (or the backend
        // stops) the sidecar connection closes and goose cancels the request.
        let _ = client.shutdown(Shutdown::Both);
        done.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + SIDECAR_LINGER_TIMEOUT;
        while Instant::now() < deadline
            && !bridge_stop.load(Ordering::SeqCst)
            && !to_client.is_finished()
        {
            thread::sleep(Duration::from_millis(50));
        }
        let _ = sidecar.shutdown(Shutdown::Both);
        let _ = to_upstream.join();
        let _ = to_client.join();
        return Ok(());
    }
    // Whichever side stops first, tear down both directions so the other
    // copy cannot block forever on a half-closed socket.
    done.store(true, Ordering::SeqCst);
    Ok(())
}

/// Which side ended a stdio tunnel first, so only a real upstream exit is
/// reported as one.
enum TunnelStop {
    Client,
    Upstream,
}

/// Classifies a child-side pump stop (stdout pump, stdin writer). A stop with
/// the shared `done` flag already set is this tunnel being torn down — the
/// watchdog reaped it, or another pump reported first — not the child dying, so
/// it has to stay neutral instead of logging an upstream exit.
fn classify_child_stop(done: bool, result: io::Result<()>) -> (TunnelStop, io::Result<()>) {
    if done {
        (TunnelStop::Client, Ok(()))
    } else {
        (TunnelStop::Upstream, result)
    }
}

/// Classifies a client-side pump stop. A queue overflow or a closed stdin is the
/// child's failure and has to be reported as an upstream exit; anything after
/// the tunnel was already asked to stop is neutral, which is what the sidecar
/// path does when the watchdog closes its sockets.
fn classify_client_stop(done: bool, result: io::Result<()>) -> (TunnelStop, io::Result<()>) {
    if done {
        return (TunnelStop::Client, Ok(()));
    }
    match &result {
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::BrokenPipe
            ) =>
        {
            (TunnelStop::Upstream, result)
        }
        _ => (TunnelStop::Client, result),
    }
}

/// Keeps the child's pipes recoverable: however this tunnel ends, the handles it
/// still owns go back into the slot, so the next connection can re-attach to a
/// child that is still running. Killing the child is the supervisor's job.
struct PipeReservation {
    slot: Arc<Mutex<Option<ChildStdioPipes>>>,
    pipes: Option<ChildStdioPipes>,
}

impl PipeReservation {
    fn take(&mut self) -> Option<ChildStdioPipes> {
        self.pipes.take()
    }

    fn restore(&mut self, pipes: ChildStdioPipes) {
        self.pipes = Some(pipes);
    }
}

impl Drop for PipeReservation {
    fn drop(&mut self) {
        let Some(pipes) = self.pipes.take() else {
            return;
        };
        match self.slot.lock() {
            Ok(mut slot) if slot.is_none() => *slot = Some(pipes),
            Ok(_) => crate::log_warn!("acp-proxy", "stdio upstream pipes were already restored"),
            Err(_) => crate::log_warn!("acp-proxy", "stdio upstream pipe slot was poisoned"),
        }
    }
}

/// Relay for an external stdio agent. A pipe has no HTTP server, so the bridge
/// terminates the WebSocket handshake itself and then pumps one NDJSON line per
/// WebSocket text message in both directions. Nothing here logs payloads: an
/// NDJSON line carries session and prompt content, so diagnostics stay counts
/// and reasons.
#[allow(clippy::too_many_arguments)]
fn relay_child_stdio(
    mut client: TcpStream,
    pipes: &Arc<Mutex<Option<ChildStdioPipes>>>,
    pending: &Arc<Mutex<Vec<u8>>>,
    credentials: Option<&Arc<BridgeCredentialContext>>,
    audit: &BridgeAudit,
    head: &str,
    strip_protocol: Option<&str>,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    let Some(key) = header_value(head, "sec-websocket-key").filter(|key| is_valid_ws_key(key))
    else {
        return respond_empty(&mut client, 400, "Bad Request");
    };
    // Single tunnel: a second client would steal half of the child's lines.
    let Some(taken) = pipes.lock().ok().and_then(|mut slot| slot.take()) else {
        return respond_empty(&mut client, 503, "Service Unavailable");
    };
    let mut reservation = PipeReservation {
        slot: Arc::clone(pipes),
        pipes: Some(taken),
    };

    let mut response = String::with_capacity(192);
    response.push_str("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ");
    response.push_str(&accept_key(key));
    response.push_str("\r\n");
    // Mirrors `with_subprotocol`: a ticket that arrived as a protocol item is
    // echoed back so the WebView knows it was understood.
    if let Some(protocol) = strip_protocol {
        response.push_str("Sec-WebSocket-Protocol: ");
        response.push_str(protocol);
        response.push_str("\r\n");
    }
    response.push_str("\r\n");
    client.write_all(response.as_bytes())?;
    client.flush()?;
    client.set_read_timeout(Some(TUNNEL_IDLE_TIMEOUT))?;

    // Fallible setup happens while the reservation still holds the pipes.
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let client_reader = client.try_clone()?;
    let watchdog_client = client.try_clone()?;
    let ChildStdioPipes { stdin, stdout } = reservation.take().expect("pipes were reserved above");

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let (stop_tx, stop_rx) = mpsc::channel::<(TunnelStop, io::Result<()>)>();

    // Child stdin writer: one NDJSON line per queued message, and the pipe goes
    // back to the tunnel when the queue closes so a later client can reuse it.
    let (queue_tx, queue_rx) = mpsc::channel::<Vec<u8>>();
    let queued = Arc::new(AtomicUsize::new(0));
    let (stdin_tx, stdin_rx) = mpsc::channel::<ChildStdin>();
    let writer_queued = Arc::clone(&queued);
    let writer_finish = stop_tx.clone();
    let writer_done = Arc::clone(&done);
    let stdin_writer = thread::spawn(move || {
        let (stdin, result) = write_child_stdin(stdin, queue_rx, writer_queued);
        if let Err(error) = result {
            let stop = classify_child_stop(writer_done.load(Ordering::SeqCst), Err(error));
            let _ = writer_finish.send(stop);
        }
        let _ = stdin_tx.send(stdin);
    });

    // Child stdout pump: `pipe_has_data` keeps the read interruptible, and the
    // pump hands the pipe back as its join value.
    let stdout_writer = Arc::clone(&client_writer);
    let stdout_activity = Arc::clone(&activity);
    let stdout_done = Arc::clone(&done);
    let stdout_finish = stop_tx.clone();
    let stdout_pending = Arc::clone(pending);
    let stdout_pump = thread::spawn(move || {
        let mut stdout = stdout;
        let result = pump_child_lines(
            &mut stdout,
            &stdout_writer,
            &stdout_done,
            &stdout_activity,
            pipe_has_data,
            &stdout_pending,
        );
        let stop = classify_child_stop(stdout_done.load(Ordering::SeqCst), result);
        let _ = stdout_finish.send(stop);
        stdout
    });

    let reader_writer = Arc::clone(&client_writer);
    let reader_activity = Arc::clone(&activity);
    let reader_done = Arc::clone(&done);
    let reader_finish = stop_tx.clone();
    let queue = WriteQueue {
        sender: queue_tx.clone(),
        queued: Arc::clone(&queued),
    };
    let credentials = credentials.cloned();
    let audit = audit.clone();
    let client_reader_thread = thread::spawn(move || {
        let mut frames = ClientFrames::new(client_reader);
        let transform = move |line: &str| {
            audit.record_line(line);
            match credentials.as_deref() {
                Some(context) => apply_bridge_credentials(line, context),
                None => Ok(line.to_string()),
            }
        };
        let result = pump_client_frames_with_transform(
            &mut frames,
            &reader_writer,
            &queue,
            &reader_activity,
            &reader_done,
            &transform,
        );
        // A queue overflow or a closed stdin is the child's failure, not the
        // client's: it has to be reported as an upstream exit. A teardown that
        // already happened is neutral.
        let stop = classify_client_stop(reader_done.load(Ordering::SeqCst), result);
        let _ = reader_finish.send(stop);
    });

    spawn_keepalive(
        Arc::clone(&client_writer),
        Arc::clone(&activity),
        Arc::clone(&done),
        vec![watchdog_client],
        None,
        heartbeat_interval,
        heartbeat_timeout,
        bridge_stop,
    );

    drop(stop_tx);
    let (stop, outcome) = stop_rx.recv().unwrap_or((TunnelStop::Client, Ok(())));
    done.store(true, Ordering::SeqCst);
    if matches!(stop, TunnelStop::Upstream) {
        // Say goodbye before the socket closes, so the WebView sees a clean
        // close instead of a reset.
        if let Ok(mut guard) = client_writer.lock() {
            let _ = guard.write_all(&[0x88, 0x00]).and_then(|()| guard.flush());
        }
    }
    let _ = client.shutdown(Shutdown::Both);
    drop(queue_tx);
    let _ = client_reader_thread.join();
    let stdin = stdin_rx.recv_timeout(STDIN_HAND_BACK).ok();
    let stdout = stdout_pump.join().ok();
    match (stdin, stdout) {
        (Some(stdin), Some(stdout)) => {
            let _ = stdin_writer.join();
            reservation.restore(ChildStdioPipes { stdin, stdout });
        }
        // A child that stopped reading its stdin keeps the writer blocked in a
        // pipe write; the handles are then gone and the tunnel is not reusable.
        _ => crate::log_warn!(
            "acp-proxy",
            "stdio upstream pipes were not returned; the child cannot be re-attached"
        ),
    }

    match stop {
        TunnelStop::Upstream => Err(match outcome {
            Ok(()) => io::Error::new(io::ErrorKind::BrokenPipe, "stdio upstream exited"),
            Err(error) => io::Error::new(error.kind(), format!("stdio upstream exited: {error}")),
        }),
        TunnelStop::Client => outcome,
    }
}

/// A remote ACP endpoint, validated once where the bridge is created so the
/// per-connection path never re-parses a user-supplied URL. It deliberately has
/// no `Debug`: it carries nothing secret, but the URL it came from sits next to
/// a token and must not be printable either.
#[derive(Clone)]
pub(crate) struct RemoteWsTarget {
    /// `wss://` when TLS is required.
    tls: bool,
    /// Host as dialing and the TLS server name want it: no IPv6 brackets.
    connect_host: String,
    /// Host as the `Host:` header spells it: an IPv6 address keeps its brackets.
    header_host: String,
    port: u16,
    /// Path and query, always starting with `/`.
    path_and_query: String,
}

impl RemoteWsTarget {
    fn default_port(&self) -> u16 {
        if self.tls {
            443
        } else {
            80
        }
    }

    fn host_header(&self) -> String {
        if self.port == self.default_port() {
            self.header_host.clone()
        } else {
            format!("{}:{}", self.header_host, self.port)
        }
    }

    /// Scheme and authority only. A query string is never logged, and the token
    /// never appears in either.
    fn describe(&self) -> String {
        format!(
            "{}://{}:{}",
            if self.tls { "wss" } else { "ws" },
            self.header_host,
            self.port
        )
    }

    fn server_name(&self) -> io::Result<ServerName<'static>> {
        ServerName::try_from(self.connect_host.clone()).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "remote upstream host is not a valid TLS server name",
            )
        })
    }
}

/// The URL policy for a remote backend: `wss://` anywhere, `ws://` on loopback
/// only. There is no confirmation or override: a plaintext connection to a
/// remote host would put the token on the wire, so it is refused outright.
fn validate_remote_ws(url: &str) -> Result<RemoteWsTarget, String> {
    let parsed = Url::parse(url).map_err(|error| format!("invalid WebSocket URL: {error}"))?;
    let tls = match parsed.scheme() {
        "ws" => false,
        "wss" => true,
        scheme => {
            return Err(format!(
                "unsupported backend URL scheme '{scheme}'; use ws:// or wss://"
            ))
        }
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("backend URL must not contain a username or password".to_string());
    }
    if parsed.fragment().is_some() {
        return Err("backend URL must not contain a fragment".to_string());
    }
    let host = parsed
        .host_str()
        .filter(|host| !host.is_empty())
        .ok_or_else(|| "backend URL has no host".to_string())?;
    // Parsed hosts are lowercase already; the bracket trimming is what turns an
    // IPv6 literal back into the `::1` the loopback policy and dialing expect.
    let connect_host = host.trim_start_matches('[').trim_end_matches(']');
    if parsed.query_pairs().any(|(key, _)| {
        matches!(
            key.to_ascii_lowercase().as_str(),
            "token" | "access_token" | "secret"
        )
    }) {
        return Err(
            "backend URL must not carry the token in a query parameter; the token is stored as a credential"
                .to_string(),
        );
    }
    if !tls && !matches!(connect_host, "127.0.0.1" | "localhost" | "::1") {
        return Err(
            "plaintext WebSocket is only allowed on loopback; use wss:// for remote hosts"
                .to_string(),
        );
    }
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "backend URL has no port".to_string())?;
    let path = match parsed.path() {
        "" | "/" => "/acp",
        path => path,
    };
    let path_and_query = match parsed.query() {
        Some(query) => format!("{path}?{query}"),
        None => path.to_string(),
    };
    Ok(RemoteWsTarget {
        tls,
        connect_host: connect_host.to_string(),
        header_host: host.to_string(),
        port,
        path_and_query,
    })
}

/// Resolves and dials the remote, trying every address the name yields so a
/// host with an unreachable AAAA record still connects over IPv4.
fn dial_remote(target: &RemoteWsTarget) -> io::Result<TcpStream> {
    let address = (target.connect_host.as_str(), target.port).to_socket_addrs()?;
    let mut last = io::Error::new(
        io::ErrorKind::NotFound,
        "remote upstream host did not resolve to an address",
    );
    for candidate in address {
        match TcpStream::connect_timeout(&candidate, REMOTE_CONNECT_TIMEOUT) {
            Ok(stream) => {
                stream.set_nodelay(true)?;
                stream.set_read_timeout(Some(Duration::from_secs(10)))?;
                stream.set_write_timeout(Some(Duration::from_secs(30)))?;
                enable_keepalive(&stream, 60, 10);
                return Ok(stream);
            }
            Err(error) => last = error,
        }
    }
    Err(last)
}

/// TLS for a remote upstream trusts the OS store, so an enterprise TLS
/// interception proxy the machine already trusts works without a second bundle.
///
/// The crypto provider is explicit: this tree compiles both `aws-lc-rs` (what
/// `reqwest`'s rustls path uses) and `ring` (kept by the updater plugin), and
/// `rustls`'s implicit default would then be ambiguous. `aws-lc-rs` is chosen as
/// the provider that path already exercises; no feature flag removes the other.
fn remote_tls_config() -> io::Result<Arc<rustls::ClientConfig>> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| io::Error::other(format!("TLS configuration failed: {error}")))?
        .with_platform_verifier()
        .map_err(|error| io::Error::other(format!("OS trust store unavailable: {error}")))?;
    Ok(Arc::new(builder.with_no_client_auth()))
}

/// Relay for an external ACP server reached over a WebSocket. The WebView only
/// ever speaks to the loopback bridge, so the bridge dials the remote itself and
/// builds the upgrade from the client's own head: same key, remote authority,
/// resolved token. Nothing here logs a header or a payload.
#[allow(clippy::too_many_arguments)]
fn relay_remote_ws(
    mut client: TcpStream,
    target: &RemoteWsTarget,
    token: Option<&str>,
    credentials: Option<&BridgeCredentialContext>,
    audit: &BridgeAudit,
    head: &str,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    // Response splitting: a bare CR inside a client line would reach the remote
    // as a line of its own — a forged `Authorization` ahead of the injected one
    // — so the request is refused before the dial and before any byte is written.
    if !forwarded_head_is_control_free(head) {
        return respond_empty(&mut client, 400, "Bad Request");
    }
    // Without a usable key the remote cannot compute the client's accept, and a
    // dial would only produce a confusing answer.
    if header_value(head, "sec-websocket-key")
        .filter(|key| is_valid_ws_key(key))
        .is_none()
    {
        return respond_empty(&mut client, 400, "Bad Request");
    }
    let socket = match dial_remote(target) {
        Ok(socket) => socket,
        Err(error) => return remote_failure(client, target, "connect", &error),
    };
    if target.tls {
        relay_remote_tls(
            client,
            socket,
            target,
            token,
            credentials,
            audit,
            head,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        )
    } else {
        relay_remote_plain(
            client,
            socket,
            target,
            token,
            credentials,
            audit,
            head,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        )
    }
}

/// A remote that never completed its upgrade produces one sanitized diagnostic
/// and a 502. The target is described by scheme and authority only, and no
/// header — least of all the token — is part of the message.
fn remote_failure(
    mut client: TcpStream,
    target: &RemoteWsTarget,
    stage: &str,
    error: &io::Error,
) -> io::Result<()> {
    crate::log_error!(
        "acp-proxy",
        "remote acp upstream {stage} failed at {}: {error}",
        target.describe()
    );
    respond_empty(&mut client, 502, "Bad Gateway")
}

/// A plaintext (`ws://` loopback) upstream is an ordinary socket, so both
/// directions keep their own thread, exactly like the sidecar tunnel. The bytes
/// are forwarded verbatim: client frames are already masked for a server and
/// remote frames already unmasked for a client.
#[allow(clippy::too_many_arguments)] // the tunnel's whole vocabulary; see relay_* callers
fn relay_remote_plain(
    mut client: TcpStream,
    mut remote: TcpStream,
    target: &RemoteWsTarget,
    token: Option<&str>,
    credentials: Option<&BridgeCredentialContext>,
    audit: &BridgeAudit,
    head: &str,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    match remote_upgrade(&mut client, &mut remote, target, token, head) {
        Ok(true) => {}
        Ok(false) => return Ok(()),
        Err(error) => return remote_failure(client, target, "handshake", &error),
    }
    // Both plain sockets poll on a short timeout so a broker stop or idle
    // reap can retire the tunnel even when the peer never hangs up. The idle
    // decision itself belongs to the watchdog, not to this read timeout.
    // The client side goes through `pump_ws_client_frames`, which needs whole
    // frames; the short timeout wakes the interruptible reader for stop checks.
    client.set_read_timeout(Some(REMOTE_PUMP_POLL))?;
    remote.set_read_timeout(Some(REMOTE_PUMP_POLL))?;

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let boundary = Arc::new(Mutex::new(FrameBoundary::default()));
    let (done_tx, done_rx) = mpsc::channel();

    let client_reader = client.try_clone()?;
    let mut remote_writer = remote.try_clone()?;
    let upstream_done = done_tx.clone();
    let upstream_activity = Arc::clone(&activity);
    let upstream_done_flag = Arc::clone(&done);
    let upstream_client_writer = Arc::clone(&client_writer);
    let transform = audited_transform(credentials, audit);
    let to_remote = thread::spawn(move || {
        let mut client_reader = InterruptibleStream {
            inner: client_reader,
            stop: Arc::clone(&upstream_done_flag),
        };
        let _ = pump_ws_client_frames(
            &mut client_reader,
            &mut |opcode, payload| {
                let frame = encode_client_masked_frame(opcode, payload)?;
                remote_writer.write_all(&frame)
            },
            &upstream_client_writer,
            &upstream_activity,
            &upstream_done_flag,
            Some(&transform),
            None,
        );
        let _ = remote_writer.shutdown(Shutdown::Write);
        upstream_done_flag.store(true, Ordering::SeqCst);
        let _ = upstream_done.send(());
    });

    let mut remote_reader = remote.try_clone()?;
    let client_done = done_tx.clone();
    let client_done_flag = Arc::clone(&done);
    let relay_writer = Arc::clone(&client_writer);
    let relay_activity = Arc::clone(&activity);
    let relay_boundary = Arc::clone(&boundary);
    let to_client = thread::spawn(move || {
        // A broken remote ends the tunnel; there is no second side to report it
        // to, so the result only decides nothing here, as in the sidecar path.
        let _ = ws_protocol::pump_server_frames_redacted(
            &mut remote_reader,
            &relay_writer,
            &relay_boundary,
            &relay_activity,
            &client_done_flag,
        );
        client_done_flag.store(true, Ordering::SeqCst);
        let _ = client_done.send(());
    });

    spawn_keepalive(
        Arc::clone(&client_writer),
        Arc::clone(&activity),
        Arc::clone(&done),
        vec![client.try_clone()?, remote.try_clone()?],
        Some(Arc::clone(&boundary)),
        heartbeat_interval,
        heartbeat_timeout,
        bridge_stop,
    );

    drop(done_tx);
    let _ = done_rx.recv();
    done.store(true, Ordering::SeqCst);
    let _ = client.shutdown(Shutdown::Both);
    let _ = remote.shutdown(Shutdown::Both);
    let _ = to_remote.join();
    let _ = to_client.join();
    Ok(())
}

/// A `rustls` stream cannot be cloned, so one downstream pump thread owns it and
/// every write to the remote. The client's bytes wait in a bounded queue, and
/// the pump's short read timeout is what brings it back to flush them while the
/// remote is quiet.
#[allow(clippy::too_many_arguments)] // the tunnel's whole vocabulary; see relay_* callers
fn relay_remote_tls(
    mut client: TcpStream,
    socket: TcpStream,
    target: &RemoteWsTarget,
    token: Option<&str>,
    credentials: Option<&BridgeCredentialContext>,
    audit: &BridgeAudit,
    head: &str,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    // A second handle on the same socket, so the watchdog can close it even
    // though the socket itself now belongs to the pump thread.
    let watchdog_socket = match socket.try_clone() {
        Ok(socket) => socket,
        Err(error) => return remote_failure(client, target, "setup", &error),
    };
    let config = match remote_tls_config() {
        Ok(config) => config,
        Err(error) => return remote_failure(client, target, "setup", &error),
    };
    let server_name = match target.server_name() {
        Ok(server_name) => server_name,
        Err(error) => return remote_failure(client, target, "setup", &error),
    };
    let conn = match ClientConnection::new(config, server_name) {
        Ok(conn) => conn,
        Err(error) => {
            let error = io::Error::other(format!("TLS setup failed: {error}"));
            return remote_failure(client, target, "setup", &error);
        }
    };
    let mut stream = StreamOwned::new(conn, socket);

    match remote_upgrade(&mut client, &mut stream, target, token, head) {
        Ok(true) => {}
        Ok(false) => return Ok(()),
        Err(error) => return remote_failure(client, target, "handshake", &error),
    }
    client.set_read_timeout(Some(TUNNEL_IDLE_TIMEOUT))?;
    stream.sock.set_read_timeout(Some(REMOTE_PUMP_POLL))?;

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let queue = Arc::new(ByteQueue::default());
    let boundary = Arc::new(Mutex::new(FrameBoundary::default()));
    let (stop_tx, stop_rx) = mpsc::channel::<io::Result<()>>();

    let mut client_reader = client.try_clone()?;
    let reader_queue = Arc::clone(&queue);
    let reader_activity = Arc::clone(&activity);
    let reader_done = Arc::clone(&done);
    let reader_writer = Arc::clone(&client_writer);
    let transform = audited_transform(credentials, audit);
    let client_pump = thread::spawn(move || {
        let transform_ref: LineTransform<'_> = &transform;
        let result = pump_remote_client(
            &mut client_reader,
            &reader_queue,
            &reader_writer,
            &reader_activity,
            &reader_done,
            Some(transform_ref),
        );
        let _ = stop_tx.send(result);
    });

    spawn_keepalive(
        Arc::clone(&client_writer),
        Arc::clone(&activity),
        Arc::clone(&done),
        vec![client.try_clone()?, watchdog_socket],
        Some(Arc::clone(&boundary)),
        heartbeat_interval,
        heartbeat_timeout,
        bridge_stop,
    );

    let outcome = pump_tls_downstream(
        &mut stream,
        &client_writer,
        &queue,
        &boundary,
        &activity,
        &done,
        &stop_rx,
    );
    // However the tunnel ends, the client pump's read has to come back: closing
    // the client socket is what wakes it.
    done.store(true, Ordering::SeqCst);
    let _ = client.shutdown(Shutdown::Both);
    let _ = client_pump.join();
    outcome
}

/// Client → queue pump for the TLS tunnel. Pushing is bounded, so a remote that
/// stopped reading ends the tunnel instead of making this buffer grow.
fn pump_remote_client(
    reader: &mut TcpStream,
    queue: &ByteQueue,
    client_writer: &Mutex<TcpStream>,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
    transform: Option<LineTransform<'_>>,
) -> io::Result<()> {
    let Some(transform) = transform else {
        let mut buffer = [0u8; 8192];
        loop {
            if stop.load(Ordering::SeqCst) {
                return Ok(());
            }
            let read = match reader.read(&mut buffer) {
                Ok(read) => read,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::UnexpectedEof
                            | io::ErrorKind::WouldBlock
                            | io::ErrorKind::TimedOut
                    ) =>
                {
                    return Ok(())
                }
                Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
                Err(error) => return Err(error),
            };
            if read == 0 {
                return Ok(());
            }
            queue.push(&buffer[..read])?;
            if let Ok(mut last) = activity.lock() {
                *last = Instant::now();
            }
        }
    };
    pump_ws_client_frames(
        reader,
        &mut |opcode, payload| {
            let frame = encode_client_masked_frame(opcode, payload)?;
            queue.push(&frame)
        },
        client_writer,
        activity,
        stop,
        Some(transform),
        None,
    )
}

/// The single thread that owns the TLS stream: it flushes what the client
/// queued, forwards what the remote sent, and reports the first real failure.
fn pump_tls_downstream(
    stream: &mut (impl Read + Write),
    client_writer: &Mutex<TcpStream>,
    queue: &ByteQueue,
    boundary: &Mutex<FrameBoundary>,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
    client_stop: &mpsc::Receiver<io::Result<()>>,
) -> io::Result<()> {
    let mut buffer = [0u8; 8192];
    let mut redactor = ws_protocol::ServerFrameRedactor::new();
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        // Whatever the client queued goes out before the read that may block:
        // the short read timeout is what keeps this loop turning.
        let pending = queue.take();
        if !pending.is_empty() {
            stream.write_all(&pending).and_then(|()| stream.flush())?;
            queue.written(pending.len());
            if let Ok(mut last) = activity.lock() {
                *last = Instant::now();
            }
        }
        match client_stop.try_recv() {
            // The client is gone, or its queue overflowed: nothing more to send.
            Ok(result) => return result,
            Err(mpsc::TryRecvError::Empty) => {}
            Err(mpsc::TryRecvError::Disconnected) => return Ok(()),
        }
        match stream.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(read) => {
                let frames = redactor.feed(&buffer[..read])?;
                if !frames.is_empty() {
                    let mut guard = client_writer
                        .lock()
                        .map_err(|_| io::Error::other("client writer poisoned"))?;
                    for frame in &frames {
                        guard.write_all(frame)?;
                        // Tracked under the writer's lock, which the ping thread
                        // also holds before it writes: a heartbeat never lands
                        // inside this frame, however the remote split it across
                        // reads.
                        if let Ok(mut boundary) = boundary.lock() {
                            boundary.feed(frame);
                        }
                    }
                    guard.flush()?;
                    drop(guard);
                }
                if let Ok(mut last) = activity.lock() {
                    *last = Instant::now();
                }
            }
            // A quiet remote is not an error: the read timeout is the poll.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) => {}
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn read_test_head(stream: &mut TcpStream) -> String {
        let mut bytes = Vec::new();
        let mut byte = [0u8; 1];
        while !bytes.ends_with(b"\r\n\r\n") {
            stream.read_exact(&mut byte).unwrap();
            bytes.push(byte[0]);
        }
        String::from_utf8(bytes).unwrap()
    }

    fn handshake(port: u16, ticket: &str) -> String {
        format!(
            "GET /acp?token={ticket} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        )
    }

    fn server_frame(payload: &[u8]) -> Vec<u8> {
        assert!(payload.len() < 126);
        let mut frame = vec![0x81, payload.len() as u8];
        frame.extend_from_slice(payload);
        frame
    }

    fn read_server_frame(stream: &mut TcpStream) -> Vec<u8> {
        let mut header = [0u8; 2];
        stream.read_exact(&mut header).unwrap();
        assert_eq!(header[0], 0x81);
        let mut payload = vec![0u8; header[1] as usize];
        stream.read_exact(&mut payload).unwrap();
        payload
    }

    fn read_masked_text_frame(stream: &mut TcpStream) -> Vec<u8> {
        let mut header = [0u8; 2];
        stream.read_exact(&mut header).unwrap();
        assert_eq!(header[0], 0x81);
        assert!(header[1] & 0x80 != 0);
        let length = (header[1] & 0x7f) as usize;
        let mut mask = [0u8; 4];
        stream.read_exact(&mut mask).unwrap();
        let mut payload = vec![0u8; length];
        stream.read_exact(&mut payload).unwrap();
        for (index, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[index % 4];
        }
        payload
    }

    #[test]
    fn forwards_handshake_with_the_sidecar_secret() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_in_thread = Arc::clone(&seen);
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            *seen_in_thread.lock().unwrap() = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            assert_eq!(read_masked_text_frame(&mut conn), b"ping");
            conn.write_all(&server_frame(b"pong")).unwrap();
            conn.flush().unwrap();
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        client.write_all(&client_frame(0x1, true, b"ping")).unwrap();
        assert_eq!(read_server_frame(&mut client), b"pong");
        server.join().unwrap();

        let head = seen.lock().unwrap().clone();
        assert!(
            head.starts_with("GET /acp?token=sidecar-secret HTTP/1.1"),
            "{head}"
        );
        assert!(
            head.contains(&format!("Host: 127.0.0.1:{upstream_port}")),
            "{head}"
        );
        assert!(!head.contains(&proxy.ticket), "{head}");
    }

    #[test]
    fn keeps_the_tunnel_open_across_idle_gaps() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            for _ in 0..2 {
                assert_eq!(read_masked_text_frame(&mut conn), b"ping");
                conn.write_all(&server_frame(b"pong")).unwrap();
                conn.flush().unwrap();
            }
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");

        client.write_all(&client_frame(0x1, true, b"ping")).unwrap();
        assert_eq!(read_server_frame(&mut client), b"pong");

        // Regression guard: accepted sockets must not inherit the listener's
        // nonblocking mode, which made an idle gap tear down the tunnel.
        thread::sleep(Duration::from_millis(400));
        client.write_all(&client_frame(0x1, true, b"ping")).unwrap();
        assert_eq!(read_server_frame(&mut client), b"pong");
        server.join().unwrap();
    }

    /// Regression: the bundled sidecar must not see a disconnect while a
    /// server permission request is unanswered, otherwise the upstream maps
    /// the failed send to `Permission::Cancel` and the pending approval is gone.
    #[test]
    fn keeps_the_sidecar_tunnel_open_when_a_permission_is_pending_and_the_client_leaves() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let closed = Arc::new(AtomicBool::new(false));
        let upstream_closed = Arc::clone(&closed);
        let unexpected = Arc::new(Mutex::new(Vec::<u8>::new()));
        let unexpected_in = Arc::clone(&unexpected);
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            conn.write_all(&server_frame(
                br#"{"jsonrpc":"2.0","id":7,"method":"session/request_permission","params":{}}"#,
            ))
            .unwrap();
            conn.flush().unwrap();
            conn.set_read_timeout(Some(Duration::from_millis(50)))
                .unwrap();
            let mut buffer = [0u8; 256];
            loop {
                match conn.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(read) => unexpected_in
                        .lock()
                        .unwrap()
                        .extend_from_slice(&buffer[..read]),
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::WouldBlock
                                | io::ErrorKind::TimedOut
                                | io::ErrorKind::Interrupted
                        ) => {}
                    Err(_) => break,
                }
            }
            upstream_closed.store(true, Ordering::SeqCst);
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        let frame = read_server_frame(&mut client);
        assert!(
            String::from_utf8_lossy(&frame).contains("request_permission"),
            "expected the permission request to reach the client"
        );

        // The WebView leaves while the permission request is still unanswered.
        client.write_all(&client_frame(0x8, true, b"")).unwrap();
        client.flush().unwrap();
        let _ = client.shutdown(Shutdown::Both);

        thread::sleep(Duration::from_millis(700));
        assert!(
            !closed.load(Ordering::SeqCst),
            "the sidecar tunnel was closed although a permission request was still pending"
        );
        assert!(
            unexpected.lock().unwrap().is_empty(),
            "a client Close frame or half-close leaked upstream while a permission was pending"
        );

        proxy.stop.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !closed.load(Ordering::SeqCst) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(
            closed.load(Ordering::SeqCst),
            "stopping the bridge must end the lingering tunnel"
        );
        server.join().unwrap();
    }

    /// Without a pending permission the established behaviour is unchanged:
    /// a client disconnect tears the sidecar tunnel down immediately.
    #[test]
    fn closes_the_sidecar_tunnel_on_client_disconnect_without_a_pending_permission() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let closed = Arc::new(AtomicBool::new(false));
        let upstream_closed = Arc::clone(&closed);
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            conn.flush().unwrap();
            conn.set_read_timeout(Some(Duration::from_millis(50)))
                .unwrap();
            let mut buffer = [0u8; 256];
            loop {
                match conn.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(_) => {}
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::WouldBlock
                                | io::ErrorKind::TimedOut
                                | io::ErrorKind::Interrupted
                        ) => {}
                    Err(_) => break,
                }
            }
            upstream_closed.store(true, Ordering::SeqCst);
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        let _ = client.shutdown(Shutdown::Both);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !closed.load(Ordering::SeqCst) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(
            closed.load(Ordering::SeqCst),
            "without a pending permission the tunnel should close on client disconnect"
        );
        server.join().unwrap();
        drop(proxy);
    }

    #[test]
    fn accepts_the_ticket_from_a_subprotocol_and_strips_it() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_in_thread = Arc::clone(&seen);
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let head = read_test_head(&mut conn);
            *seen_in_thread.lock().unwrap() = head;
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        let request = format!(
            "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: zoder-ticket.{}\r\n\r\n",
            proxy.port, proxy.ticket
        );
        client.write_all(request.as_bytes()).unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        server.join().unwrap();

        let head = seen.lock().unwrap().clone();
        assert!(
            head.starts_with("GET /acp?token=sidecar-secret HTTP/1.1"),
            "{head}"
        );
        assert!(
            !head.to_ascii_lowercase().contains("zoder-ticket"),
            "{head}"
        );
        assert!(!head.contains(&proxy.ticket), "{head}");
    }

    #[test]
    fn echoes_the_ticket_subprotocol_back_to_the_client() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        let protocol = format!("zoder-ticket.{}", proxy.ticket);
        let request = format!(
            "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {protocol}\r\n\r\n",
            proxy.port
        );
        client.write_all(request.as_bytes()).unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert!(
            response.to_ascii_lowercase().contains(&format!(
                "sec-websocket-protocol: {}",
                protocol.to_ascii_lowercase()
            )),
            "{response}"
        );
        server.join().unwrap();
    }

    #[test]
    fn pings_the_client_and_closes_an_unresponsive_tunnel() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            let mut byte = [0u8; 1];
            let _ = conn.read(&mut byte);
        });

        let proxy = AcpBridge::start_with(
            Upstream::Sidecar {
                port: Arc::new(AtomicU16::new(upstream_port)),
                secret: "sidecar-secret".to_string(),
                credentials: None,
                audit: BridgeAudit::memory("bundled"),
            },
            Duration::from_millis(50),
            Duration::from_millis(200),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut saw_ping = false;
        let mut buffer = [0u8; 16];
        loop {
            match client.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    if read >= 2 && buffer[0] == 0x89 {
                        saw_ping = true;
                    }
                }
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                    ) =>
                {
                    if Instant::now() >= deadline {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        assert!(saw_ping, "proxy never sent a WebSocket ping");
        server.join().unwrap();
    }

    #[test]
    fn rejects_a_bad_ticket_before_reaching_upstream() {
        let proxy =
            AcpBridge::start(Arc::new(AtomicU16::new(1)), "sidecar-secret".to_string()).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, "wrong").as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    }

    #[test]
    fn rejects_plain_http_requests() {
        let proxy =
            AcpBridge::start(Arc::new(AtomicU16::new(1)), "sidecar-secret".to_string()).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /acp?token={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                    proxy.ticket, proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");
    }

    #[test]
    fn lifts_task_execution_into_a_native_session_event() {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "t1",
                    "status": "in_progress",
                    "_meta": {
                        "toolNotification": {
                            "type": "message",
                            "params": {
                                "data": {
                                    "type": "task_execution",
                                    "subtype": "tasks_update",
                                    "stats": { "total": 1, "completed": 0 },
                                    "tasks": []
                                }
                            }
                        }
                    }
                }
            }
        })
        .to_string();

        let (message, native) = lift_subagent_task(&payload).expect("lifted");
        let message: Value = serde_json::from_str(&message).unwrap();
        assert!(message
            .pointer("/params/update/_meta/toolNotification")
            .is_none());

        let native: Value = serde_json::from_str(&native.expect("native event")).unwrap();
        assert_eq!(native["method"], "_goose/unstable/session/update");
        assert_eq!(native["params"]["update"]["sessionUpdate"], "subagent_task");
        assert_eq!(native["params"]["update"]["parentToolCallId"], "t1");
        assert_eq!(
            native["params"]["update"]["event"]["subtype"],
            "tasks_update"
        );
    }

    #[test]
    fn leaves_other_tool_notifications_alone() {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "t1",
                    "_meta": {
                        "toolNotification": {
                            "type": "message",
                            "params": {
                                "data": { "type": "subagent_tool_request" }
                            }
                        }
                    }
                }
            }
        })
        .to_string();

        assert!(lift_subagent_task(&payload).is_none());
    }

    fn hex(bytes: &[u8]) -> String {
        use std::fmt::Write as _;
        let mut text = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            let _ = write!(text, "{byte:02x}");
        }
        text
    }

    #[test]
    fn sha1_matches_the_public_vectors() {
        assert_eq!(hex(&sha1(b"")), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(
            hex(&sha1(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            hex(&sha1(
                b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
            )),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );
    }

    #[test]
    fn accept_key_matches_the_rfc_6455_vector() {
        assert_eq!(
            accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
        assert!(is_valid_ws_key("dGhlIHNhbXBsZSBub25jZQ=="));
        // Not base64, and not 16 bytes once decoded.
        assert!(!is_valid_ws_key("not base64!"));
        assert!(!is_valid_ws_key("YWJj"));
    }

    const TEST_MASK: [u8; 4] = [0x37, 0xfa, 0x21, 0x3d];

    fn client_frame(opcode: u8, fin: bool, payload: &[u8]) -> Vec<u8> {
        let mut frame = vec![(if fin { 0x80 } else { 0x00 }) | opcode];
        match payload.len() {
            length if length < 126 => frame.push(0x80 | length as u8),
            length if length <= u16::MAX as usize => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(length as u16).to_be_bytes());
            }
            length => {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(length as u64).to_be_bytes());
            }
        }
        frame.extend_from_slice(&TEST_MASK);
        frame.extend(
            payload
                .iter()
                .enumerate()
                .map(|(index, byte)| byte ^ TEST_MASK[index % 4]),
        );
        frame
    }

    /// A frame header with an arbitrary 64-bit length and no payload at all: the
    /// decoder has to judge it from the header alone.
    fn header_only_frame(opcode: u8, fin: bool, length: u64) -> Vec<u8> {
        let mut frame = vec![(if fin { 0x80 } else { 0x00 }) | opcode, 0x80 | 127];
        frame.extend_from_slice(&length.to_be_bytes());
        frame.extend_from_slice(&TEST_MASK);
        frame
    }

    fn decode_frames(bytes: &[u8]) -> io::Result<Vec<ClientFrame>> {
        let mut frames = ClientFrames::new(std::io::Cursor::new(bytes.to_vec()));
        let mut decoded = Vec::new();
        loop {
            match frames.next_frame() {
                Ok(frame) => decoded.push(frame),
                Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(decoded),
                Err(error) => return Err(error),
            }
        }
    }

    fn run_client_pump(bytes: &[u8]) -> (io::Result<()>, Vec<u8>, mpsc::Receiver<Vec<u8>>) {
        let mut frames = ClientFrames::new(std::io::Cursor::new(bytes.to_vec()));
        let writer = Mutex::new(Vec::new());
        let (sender, receiver) = mpsc::channel();
        let queue = WriteQueue {
            sender,
            queued: Arc::new(AtomicUsize::new(0)),
        };
        let result = pump_client_frames(
            &mut frames,
            &writer,
            &queue,
            &Mutex::new(Instant::now()),
            &AtomicBool::new(false),
        );
        (result, writer.into_inner().unwrap(), receiver)
    }

    fn run_child_pump_with_pending(
        bytes: &[u8],
        pending: &Mutex<Vec<u8>>,
    ) -> (io::Result<()>, Vec<u8>) {
        let mut reader = std::io::Cursor::new(bytes.to_vec());
        let writer = Mutex::new(Vec::new());
        let result = pump_child_lines(
            &mut reader,
            &writer,
            &AtomicBool::new(false),
            &Mutex::new(Instant::now()),
            |_| Ok(true),
            pending,
        );
        (result, writer.into_inner().unwrap())
    }

    fn run_child_pump(bytes: &[u8]) -> (io::Result<()>, Vec<u8>) {
        run_child_pump_with_pending(bytes, &Mutex::new(Vec::new()))
    }

    #[test]
    fn decodes_a_masked_text_frame() {
        let decoded = decode_frames(&client_frame(0x1, true, br#"{"id":1}"#)).unwrap();

        assert_eq!(decoded, vec![ClientFrame::Text(br#"{"id":1}"#.to_vec())]);
    }

    #[test]
    fn reassembles_a_fragmented_message() {
        let mut bytes = client_frame(0x1, false, b"{\"id\"");
        // A control frame may cut into a fragmented message.
        bytes.extend(client_frame(0x9, true, b"keep"));
        bytes.extend(client_frame(0x0, false, b":1,"));
        bytes.extend(client_frame(0x0, true, b"\"x\":2}"));

        let decoded = decode_frames(&bytes).unwrap();

        assert_eq!(
            decoded,
            vec![
                ClientFrame::Ping(b"keep".to_vec()),
                ClientFrame::Text(b"{\"id\":1,\"x\":2}".to_vec()),
            ]
        );
    }

    #[test]
    fn rejects_binary_frames() {
        let error = decode_frames(&client_frame(0x2, true, b"x")).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("binary"), "{error}");
    }

    #[test]
    fn rejects_reserved_bits() {
        let mut bytes = client_frame(0x1, true, b"x");
        bytes[0] |= 0x40;

        let error = decode_frames(&bytes).unwrap_err();

        assert!(error.to_string().contains("reserved bits"), "{error}");
    }

    #[test]
    fn rejects_unmasked_client_frames() {
        // A client frame without the mask bit, as an HTTP client would send it.
        let error = decode_frames(&[0x81, 0x02, b'h', b'i']).unwrap_err();

        assert!(error.to_string().contains("not masked"), "{error}");
    }

    #[test]
    fn rejects_an_orphan_continuation() {
        let error = decode_frames(&client_frame(0x0, true, b"x")).unwrap_err();

        assert!(error.to_string().contains("continuation"), "{error}");
    }

    #[test]
    fn rejects_a_message_over_the_cap_without_reading_it() {
        // Header only: the cap has to be enforced from the length field, before
        // the 8 MiB payload would be allocated.
        let mut bytes = vec![0x81, 0x80 | 127];
        bytes.extend_from_slice(&(MAX_STDIO_MESSAGE as u64 + 1).to_be_bytes());
        bytes.extend_from_slice(&TEST_MASK);

        let error = decode_frames(&bytes).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("8 MiB"), "{error}");
    }

    #[test]
    fn rejects_a_fragment_whose_length_overflows_the_message_cap() {
        // One byte of text, then a continuation claiming 2^64 - 1 bytes: the
        // running total must not wrap into a "small enough" message. §5.2
        // rejects that length from its own top bit, before any arithmetic.
        let mut bytes = client_frame(0x1, false, b"{");
        bytes.extend(header_only_frame(0x0, false, u64::MAX));

        let error = decode_frames(&bytes).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(
            error.to_string().contains("most significant length bit"),
            "{error}"
        );
    }

    #[test]
    fn rejects_a_fragment_length_over_the_cap_with_the_top_bit_clear() {
        // The largest length §5.2 allows is still far past the message cap, and
        // is refused from the header alone, before any allocation.
        let mut bytes = client_frame(0x1, false, b"{");
        bytes.extend(header_only_frame(0x0, false, u64::MAX >> 1));

        let error = decode_frames(&bytes).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("8 MiB"), "{error}");
    }

    #[test]
    fn rejects_a_fragmented_message_that_just_exceeds_the_cap() {
        // The same wrap-free total, but only one byte over: the cap is exact.
        let mut bytes = client_frame(0x1, false, &vec![b'x'; MAX_STDIO_MESSAGE]);
        bytes.extend(header_only_frame(0x0, true, 2));

        let error = decode_frames(&bytes).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("8 MiB"), "{error}");
    }

    #[test]
    fn rejects_a_64_bit_length_with_the_top_bit_set() {
        // RFC 6455 §5.2: the 64-bit length form must have its MSB clear.
        let error =
            decode_frames(&header_only_frame(0x1, true, 0x8000_0000_0000_0000)).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(
            error.to_string().contains("most significant length bit"),
            "{error}"
        );
    }

    #[test]
    fn answers_a_ping_and_echoes_the_close() {
        let mut bytes = client_frame(0x9, true, b"hi");
        bytes.extend(client_frame(0x8, true, b"\x03\xe8"));

        let (result, written, queue) = run_client_pump(&bytes);

        result.unwrap();
        assert_eq!(
            written,
            vec![0x8a, 0x02, b'h', b'i', 0x88, 0x02, 0x03, 0xe8]
        );
        assert!(queue.try_recv().is_err(), "a control frame queued a line");
    }

    #[test]
    fn queues_one_line_per_message() {
        let mut bytes = client_frame(0x1, true, br#"{"jsonrpc":"2.0"}"#);
        // One trailing newline is tolerated on the wire.
        bytes.extend(client_frame(0x1, true, b"{\"id\":1}\r\n"));

        let (result, _, queue) = run_client_pump(&bytes);

        result.unwrap();
        // Queued lines carry their terminator, ready for the stdin writer.
        assert_eq!(
            queue.try_recv().unwrap(),
            b"{\"jsonrpc\":\"2.0\"}\n".to_vec()
        );
        assert_eq!(queue.try_recv().unwrap(), b"{\"id\":1}\n".to_vec());
        assert!(queue.try_recv().is_err());
    }

    #[test]
    fn rejects_a_message_that_is_several_lines() {
        let (result, _, _) = run_client_pump(&client_frame(0x1, true, b"{\"a\":1}\n{\"b\":2}\n"));

        let error = result.unwrap_err();

        assert!(error.to_string().contains("single NDJSON line"), "{error}");
    }

    #[test]
    fn writes_one_line_per_message_to_the_child() {
        let mut bytes = client_frame(0x1, true, br#"{"jsonrpc":"2.0"}"#);
        bytes.extend(client_frame(0x1, true, b"{\"id\":1}"));
        let mut frames = ClientFrames::new(std::io::Cursor::new(bytes));
        let writer = Mutex::new(Vec::new());
        let (sender, receiver) = mpsc::channel();
        let queued = Arc::new(AtomicUsize::new(0));
        let queue = WriteQueue {
            sender,
            queued: Arc::clone(&queued),
        };
        pump_client_frames(
            &mut frames,
            &writer,
            &queue,
            &Mutex::new(Instant::now()),
            &AtomicBool::new(false),
        )
        .unwrap();
        drop(queue);

        let (stdin, result) = write_child_stdin(Vec::new(), receiver, Arc::clone(&queued));

        result.unwrap();
        assert_eq!(stdin, b"{\"jsonrpc\":\"2.0\"}\n{\"id\":1}\n");
        assert_eq!(queued.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn rejects_a_write_queue_over_the_cap() {
        let (sender, _receiver) = mpsc::channel();
        let queue = WriteQueue {
            sender,
            queued: Arc::new(AtomicUsize::new(0)),
        };
        // Each queued line also carries its newline, so three quarters fit and
        // the fourth does not.
        let chunk = vec![b'x'; MAX_STDIO_QUEUE / 4];
        for _ in 0..3 {
            queue.push(chunk.clone()).unwrap();
        }

        let error = queue.push(chunk).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
        assert!(error.to_string().contains("4 MiB"), "{error}");
    }

    #[test]
    fn forwards_a_single_message_over_the_queue_cap() {
        let (sender, receiver) = mpsc::channel();
        let queued = Arc::new(AtomicUsize::new(0));
        let queue = WriteQueue {
            sender,
            queued: Arc::clone(&queued),
        };
        // A legal 5 MiB message on an empty queue is backlog, not overflow: the
        // cap bounds how far a client may run ahead of a stalled child, and the
        // per-message budget is what bounds one line.
        let line = vec![b'x'; MAX_STDIO_QUEUE + MAX_STDIO_QUEUE / 4];
        assert!(line.len() <= MAX_STDIO_MESSAGE);
        queue.push(line.clone()).unwrap();
        assert_eq!(receiver.try_recv().unwrap().len(), line.len() + 1);

        // Backlog past the cap still tears the tunnel down.
        let error = queue.push(vec![b'y']).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
        assert!(error.to_string().contains("4 MiB"), "{error}");
        assert_eq!(queued.load(Ordering::SeqCst), line.len() + 1);
    }

    #[test]
    fn a_reap_is_not_an_upstream_exit() {
        // The stdout pump and the stdin writer only blame the child when the
        // tunnel was not already being torn down.
        assert!(matches!(
            classify_child_stop(false, Ok(())).0,
            TunnelStop::Upstream
        ));
        let (stop, outcome) = classify_child_stop(true, Err(invalid_data("socket gone")));
        assert!(matches!(stop, TunnelStop::Client));
        assert!(outcome.is_ok());

        // Queue overflow and closed stdin are still upstream failures...
        let overflow = Err(io::Error::new(io::ErrorKind::WouldBlock, "queue full"));
        assert!(matches!(
            classify_client_stop(false, overflow).0,
            TunnelStop::Upstream
        ));
        // ...but a stop after the watchdog fired is neutral, which is how the
        // sidecar path ends.
        let shutdown = Err(io::Error::new(io::ErrorKind::ConnectionAborted, "closed"));
        let (stop, outcome) = classify_client_stop(true, shutdown);
        assert!(matches!(stop, TunnelStop::Client));
        assert!(outcome.is_ok());
    }

    #[test]
    fn forwards_lines_and_skips_the_noise() {
        let (result, written) = run_child_pump(b"one\r\n\n two\n");

        result.unwrap();
        assert_eq!(
            written,
            [0x81, 3, b'o', b'n', b'e', 0x81, 4, b' ', b't', b'w', b'o']
        );
    }

    #[test]
    fn resumes_a_partial_line_after_pump_restart() {
        let pending = Mutex::new(Vec::new());
        let (result, first) = run_child_pump_with_pending(b"done\n{\"id\":1", &pending);
        result.unwrap();
        assert_eq!(first, [0x81, 4, b'd', b'o', b'n', b'e']);
        assert_eq!(
            pending.lock().unwrap().as_slice(),
            br#"{"id":1"#,
            "the unread half line stays buffered for the next tunnel"
        );

        let (result, second) = run_child_pump_with_pending(b"}\nnext\n", &pending);
        result.unwrap();
        let mut expected = vec![0x81, 8];
        expected.extend_from_slice(br#"{"id":1}"#);
        expected.extend_from_slice(&[0x81, 4]);
        expected.extend_from_slice(b"next");
        assert_eq!(second, expected);
        assert!(pending.lock().unwrap().is_empty());
    }

    #[test]
    fn drops_a_half_line_at_eof() {
        let (result, written) = run_child_pump(b"done\n{\"partial\"");

        result.unwrap();
        assert_eq!(written, [0x81, 4, b'd', b'o', b'n', b'e']);
    }

    #[test]
    fn rejects_a_line_over_the_cap() {
        let bytes = vec![b'x'; MAX_STDIO_MESSAGE + 1];

        let (result, _) = run_child_pump(&bytes);

        let error = result.unwrap_err();
        assert!(error.to_string().contains("8 MiB"), "{error}");
    }

    /// The stdio tests need a real Windows child; `cmd.exe` built-ins write
    /// their output straight to the pipe, without the line buffering `findstr`
    /// and friends add when their stdout is redirected.
    #[cfg(windows)]
    fn spawn_child(arguments: &[&str]) -> (std::process::Child, ChildStdioPipes) {
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let mut child = std::process::Command::new(format!(r"{system_root}\System32\cmd.exe"))
            .args(arguments)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("cmd.exe");
        let pipes = ChildStdioPipes {
            stdin: child.stdin.take().expect("stdin pipe"),
            stdout: BufReader::new(child.stdout.take().expect("stdout pipe")),
        };
        (child, pipes)
    }

    /// Reads one line from stdin and echoes it, then exits.
    #[cfg(windows)]
    fn echo_child() -> (std::process::Child, ChildStdioPipes) {
        spawn_child(&["/v:on", "/d", "/c", "set /p line=& echo(!line!"])
    }

    /// Stays alive without ever writing to the child's stdin.
    #[cfg(windows)]
    fn quiet_child() -> (std::process::Child, ChildStdioPipes) {
        spawn_child(&["/d", "/c", "ping", "-n", "30", "127.0.0.1"])
    }

    /// Stays alive and never writes a byte, so nothing but a teardown can end an
    /// idle tunnel on it.
    #[cfg(windows)]
    fn silent_child() -> (std::process::Child, ChildStdioPipes) {
        spawn_child(&["/d", "/c", "ping -n 30 127.0.0.1 >nul"])
    }

    #[cfg(windows)]
    #[test]
    fn answers_the_handshake_and_pumps_a_line_each_way() {
        let (mut child, pipes) = echo_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();

        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert!(
            response.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="),
            "{response}"
        );

        // The tunnel owns the child: a second authorized client is refused.
        let mut second = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        second
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let refused = read_test_head(&mut second);
        assert!(refused.starts_with("HTTP/1.1 503"), "{refused}");

        let line = br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
        client.write_all(&client_frame(0x1, true, line)).unwrap();
        assert_eq!(read_server_frame(&mut client), line);

        // The child exits right after echoing, so the bridge owes the client a
        // close frame instead of a reset.
        let mut goodbye = [0u8; 2];
        client.read_exact(&mut goodbye).unwrap();
        assert_eq!(goodbye, [0x88, 0x00]);

        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn rejects_a_child_stdio_handshake_without_a_key() {
        let (mut child, pipes) = echo_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /acp?token={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n\r\n",
                    proxy.ticket, proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");

        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /acp?token={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: not-a-key\r\nSec-WebSocket-Version: 13\r\n\r\n",
                    proxy.ticket, proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");

        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn echoes_the_ticket_subprotocol_on_a_child_stdio_handshake() {
        let (mut child, pipes) = echo_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let protocol = format!("zoder-ticket.{}", proxy.ticket);
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {protocol}\r\n\r\n",
                    proxy.port
                )
                .as_bytes(),
            )
            .unwrap();

        let response = read_test_head(&mut client);

        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert!(
            response.contains(&format!("Sec-WebSocket-Protocol: {protocol}")),
            "{response}"
        );
        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn a_reconnecting_client_finds_the_same_child() {
        let (mut child, pipes) = quiet_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let mut first = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        first
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        assert!(read_test_head(&mut first).starts_with("HTTP/1.1 101"));
        drop(first);

        // The tunnel has to notice the disconnect and put the pipes back before
        // the next client can attach to the child that is still running.
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            client
                .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
                .unwrap();
            let response = read_test_head(&mut client);
            if response.starts_with("HTTP/1.1 101") {
                break;
            }
            assert!(response.starts_with("HTTP/1.1 503"), "{response}");
            assert!(
                Instant::now() < deadline,
                "the child's pipes were never handed back"
            );
            thread::sleep(Duration::from_millis(50));
        }

        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn a_frame_length_overflow_ends_the_tunnel_and_frees_the_pipes() {
        let (mut child, pipes) = silent_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        assert!(read_test_head(&mut client).starts_with("HTTP/1.1 101"));

        // A fragmented message whose continuation claims 2^64 - 1 bytes: it has
        // to be refused from the header alone, without allocating and without
        // wedging the tunnel with the pipes still reserved.
        let mut bytes = client_frame(0x1, false, b"{");
        bytes.extend(header_only_frame(0x0, false, u64::MAX));
        client.write_all(&bytes).unwrap();

        let mut sink = Vec::new();
        let _ = client.read_to_end(&mut sink);

        // The pipes have to be back in the slot; otherwise every later
        // connection is refused with 503 forever.
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let mut second = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
            second
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            second
                .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
                .unwrap();
            let response = read_test_head(&mut second);
            if response.starts_with("HTTP/1.1 101") {
                break;
            }
            assert!(response.starts_with("HTTP/1.1 503"), "{response}");
            assert!(
                Instant::now() < deadline,
                "the child's pipes were never handed back"
            );
            thread::sleep(Duration::from_millis(50));
        }

        let _ = child.kill();
        let _ = child.wait();
    }

    fn accepted(url: &str) -> RemoteWsTarget {
        validate_remote_ws(url)
            .unwrap_or_else(|error| panic!("an acceptable URL was rejected: {error}"))
    }

    /// The rejection message for a URL the policy must refuse. The target has no
    /// `Debug` on purpose, and a failing assertion prints the reason rather than
    /// the URL, so no fixture credential can end up in a test message.
    fn rejection(url: &str) -> String {
        match validate_remote_ws(url) {
            Ok(_) => panic!("a URL the policy must refuse was accepted"),
            Err(error) => error,
        }
    }

    /// A head with its Authorization value removed: even a fake token is not
    /// worth printing in a failure message.
    fn redacted(head: &str) -> String {
        head.lines()
            .map(|line| {
                if line.to_ascii_lowercase().starts_with("authorization:") {
                    "Authorization: <redacted>".to_string()
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\r\n")
    }

    /// A client upgrade whose ticket arrived as a query parameter; `extra` is
    /// appended as further header lines.
    fn remote_client_head(extra: &str) -> String {
        format!(
            "GET /acp?token=ticket-value HTTP/1.1\r\nHost: 127.0.0.1:1234\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n{extra}\r\n"
        )
    }

    #[test]
    fn accepts_loopback_plaintext_and_remote_tls() {
        let local = accepted("ws://127.0.0.1:8080");
        assert!(!local.tls);
        assert_eq!(local.port, 8080);
        assert_eq!(local.host_header(), "127.0.0.1:8080");
        assert_eq!(local.path_and_query, "/acp");

        let named = accepted("ws://localhost/acp");
        assert_eq!(named.port, 80);
        assert_eq!(named.host_header(), "localhost");

        let v6 = accepted("ws://[::1]:9000");
        assert_eq!(v6.connect_host, "::1");
        assert_eq!(v6.header_host, "[::1]");
        assert_eq!(v6.host_header(), "[::1]:9000");

        let remote = accepted("wss://example.com/acp");
        assert!(remote.tls);
        assert_eq!(remote.port, 443);
        assert_eq!(remote.path_and_query, "/acp");
        assert_eq!(remote.host_header(), "example.com");
        // An empty path defaults to the ACP endpoint.
        assert_eq!(accepted("wss://example.com").path_and_query, "/acp");
        assert_eq!(
            accepted("wss://example.com:8443/x?y=1").path_and_query,
            "/x?y=1"
        );
        assert_eq!(
            accepted("wss://example.com:8443/x?y=1").host_header(),
            "example.com:8443"
        );
    }

    #[test]
    fn rejects_plaintext_to_a_remote_host() {
        for url in [
            "ws://example.com",
            "ws://192.168.1.10:1234",
            "ws://10.0.0.2",
        ] {
            let error = rejection(url);
            assert!(
                error.contains("plaintext WebSocket is only allowed on loopback"),
                "{error}"
            );
            assert!(error.contains("use wss://"), "{error}");
        }
    }

    #[test]
    fn rejects_other_schemes_and_credentials() {
        for url in ["https://example.com", "ftp://x", "http://127.0.0.1:8080"] {
            let error = rejection(url);
            assert!(error.contains("unsupported backend URL scheme"), "{error}");
        }
        let error = rejection("ws://user:s3cret@127.0.0.1");
        assert!(error.contains("username or password"), "{error}");
        assert!(!error.contains("s3cret"), "{error}");
    }

    #[test]
    fn rejects_a_token_in_the_query_a_fragment_and_an_empty_host() {
        for url in [
            "wss://example.com/acp?token=abc",
            "wss://example.com/acp?access_token=abc",
            "wss://example.com/acp?secret=abc",
            "wss://example.com/acp?TOKEN=abc",
        ] {
            let error = rejection(url);
            assert!(error.contains("query parameter"), "{error}");
            assert!(!error.contains("abc"), "{error}");
        }
        let error = rejection("wss://example.com/acp#frag");
        assert!(error.contains("fragment"), "{error}");
        // An authority with no host at all does not even parse.
        for url in ["ws://", "wss://", "ws://:8080/acp"] {
            let error = rejection(url);
            assert!(error.contains("invalid WebSocket URL"), "{error}");
        }
    }

    #[test]
    fn builds_a_remote_head_with_the_token_and_the_clients_key() {
        let target = accepted("wss://example.com/acp");
        let head = remote_client_head("Authorization: Bearer stale\r\n");
        let built = build_remote_head(&head, &target, Some("resolved-token"));

        assert!(
            built.starts_with("GET /acp HTTP/1.1\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(
            built.contains("\r\nHost: example.com\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(
            built.contains("\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(
            built.contains("\r\nSec-WebSocket-Version: 13\r\n"),
            "{}",
            redacted(&built)
        );
        // The client's own Authorization is replaced, never duplicated.
        assert_eq!(
            built.matches("Authorization:").count(),
            1,
            "{}",
            redacted(&built)
        );
        assert!(
            built.contains("Authorization: Bearer resolved-token\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(!built.contains("stale"), "{}", redacted(&built));
        // The token is only ever in that header: the request line is the
        // target's path, and the bridge ticket stays behind.
        let request_line = built.lines().next().unwrap();
        assert_eq!(request_line, "GET /acp HTTP/1.1");
        assert!(!request_line.contains("resolved-token"), "{request_line}");
        assert!(!built.contains("ticket-value"), "{}", redacted(&built));
    }

    #[test]
    fn strips_the_ticket_protocol_and_keeps_the_others() {
        let target = accepted("wss://example.com/acp");
        let head =
            remote_client_head("Sec-WebSocket-Protocol: zoder-ticket.ticket-value, acp.v1\r\n");
        let built = build_remote_head(&head, &target, None);
        assert!(
            built.contains("\r\nSec-WebSocket-Protocol: acp.v1\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(
            !built.to_ascii_lowercase().contains("zoder-ticket"),
            "{}",
            redacted(&built)
        );
        assert!(!built.contains("ticket-value"), "{}", redacted(&built));

        let only_ticket =
            remote_client_head("Sec-WebSocket-Protocol: zoder-ticket.ticket-value\r\n");
        let built = build_remote_head(&only_ticket, &target, None);
        assert!(
            !built
                .to_ascii_lowercase()
                .contains("sec-websocket-protocol"),
            "{}",
            redacted(&built)
        );
    }

    #[test]
    fn omits_authorization_without_a_token() {
        let target = accepted("wss://example.com/acp");
        let head = remote_client_head("Authorization: Basic bG9jYWw=\r\n");
        let built = build_remote_head(&head, &target, None);
        assert!(
            !built.to_ascii_lowercase().contains("authorization:"),
            "{}",
            redacted(&built)
        );
        assert!(!built.contains("bG9jYWw="), "{}", redacted(&built));
    }

    #[test]
    fn builds_the_host_header_for_default_and_custom_ports() {
        for (url, expected) in [
            ("wss://example.com/acp", "example.com"),
            ("wss://example.com:8443/acp", "example.com:8443"),
            ("ws://127.0.0.1:8080", "127.0.0.1:8080"),
            ("ws://localhost/acp", "localhost"),
        ] {
            let built = build_remote_head(&remote_client_head(""), &accepted(url), None);
            assert!(
                built.contains(&format!("\r\nHost: {expected}\r\n")),
                "{url}: {built}"
            );
        }
    }

    #[test]
    fn builds_a_tls_config_on_the_platform_trust_store() {
        // No network here: this only proves the crypto provider choice is
        // unambiguous and the OS trust store loads. The wss round trip is manual.
        assert!(remote_tls_config().is_ok());
    }

    #[test]
    fn rejects_a_remote_queue_over_the_cap() {
        let queue = ByteQueue::default();
        let chunk = vec![b'x'; MAX_REMOTE_QUEUE / 2];
        queue.push(&chunk).unwrap();
        queue.push(&chunk).unwrap();

        let error = queue.push(b"x").unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("4 MiB"), "{error}");
        // Taking the bytes gives that room back to the queue.
        assert_eq!(queue.take().len(), MAX_REMOTE_QUEUE);
        queue.written(MAX_REMOTE_QUEUE);
        queue.push(&chunk).unwrap();
    }

    #[test]
    fn tracks_where_a_remote_frame_ends() {
        let mut boundary = FrameBoundary::default();
        assert!(boundary.between_frames());

        // A whole frame delivered one byte at a time: only its last byte leaves
        // the stream between frames.
        let frame = server_frame(b"hi!");
        for (index, byte) in frame.iter().enumerate() {
            boundary.feed(&[*byte]);
            assert_eq!(
                boundary.between_frames(),
                index + 1 == frame.len(),
                "byte {index}"
            );
        }

        // A 16-bit length header and its payload in one chunk.
        let mut long = vec![0x82, 126, 0x01, 0x00];
        long.extend(std::iter::repeat_n(0u8, 256));
        boundary.feed(&long);
        assert!(boundary.between_frames());

        // Two frames in one chunk still end between frames.
        let mut pair = server_frame(b"a");
        pair.extend(server_frame(b"b"));
        boundary.feed(&pair);
        assert!(boundary.between_frames());

        // Half a payload: a heartbeat must not be written here.
        let mut split = vec![0x81, 126, 0x00, 0x82];
        split.extend(std::iter::repeat_n(b'x', 100));
        boundary.feed(&split);
        assert!(!boundary.between_frames());
    }

    #[test]
    fn relays_a_plain_remote_upgrade_and_one_frame() {
        let remote = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let remote_port = remote.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_in_thread = Arc::clone(&seen);
        let line = br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
        let server = thread::spawn(move || {
            let (mut conn, _) = remote.accept().unwrap();
            let head = read_test_head(&mut conn);
            *seen_in_thread.lock().unwrap() = head;
            let response = format!(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
                accept_key("dGhlIHNhbXBsZSBub25jZQ==")
            );
            conn.write_all(response.as_bytes()).unwrap();
            // The client's frame is re-encoded masked for the upstream.
            assert_eq!(read_masked_text_frame(&mut conn), line);
            conn.write_all(&server_frame(line)).unwrap();
            conn.flush().unwrap();
            // Stay open long enough that the echo is not raced by the teardown
            // the dropped socket would cause.
            thread::sleep(Duration::from_millis(200));
        });

        let proxy = AcpBridge::start_remote_ws(
            &format!("ws://127.0.0.1:{remote_port}"),
            Some("resolved-token".to_string()),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let protocol = format!("zoder-ticket.{}, acp.v1", proxy.ticket);
        client
            .write_all(
                format!(
                    "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {protocol}\r\nAuthorization: Bearer client-secret\r\nX-Zoder-Test: keep-me\r\n\r\n",
                    proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert!(
            response.contains(&format!(
                "Sec-WebSocket-Accept: {}",
                accept_key("dGhlIHNhbXBsZSBub25jZQ==")
            )),
            "{response}"
        );
        // The token is a Rust-side secret: it never reaches the WebView, not in
        // the head and not in the frames it will read.
        assert!(!response.contains("resolved-token"), "{response}");

        client.write_all(&client_frame(0x1, true, line)).unwrap();
        assert_eq!(read_server_frame(&mut client), line);
        server.join().unwrap();

        let head = seen.lock().unwrap().clone();
        assert!(head.starts_with("GET /acp HTTP/1.1"), "{}", redacted(&head));
        assert!(
            head.contains(&format!("Host: 127.0.0.1:{remote_port}")),
            "{}",
            redacted(&head)
        );
        assert!(
            head.contains("Authorization: Bearer resolved-token"),
            "{}",
            redacted(&head)
        );
        // The client's own Authorization is replaced, not added to: exactly one
        // travels upstream. And its other headers survive unchanged.
        assert_eq!(
            head.matches("Authorization:").count(),
            1,
            "{}",
            redacted(&head)
        );
        assert!(!head.contains("client-secret"), "{}", redacted(&head));
        assert!(
            head.contains("\r\nX-Zoder-Test: keep-me\r\n"),
            "{}",
            redacted(&head)
        );
        // Nothing is a line break except the CRLFs the bridge itself wrote.
        assert!(
            head.lines().all(|line| !line.contains('\r')),
            "{}",
            redacted(&head)
        );
        assert!(
            !head.to_ascii_lowercase().contains("zoder-ticket"),
            "{}",
            redacted(&head)
        );
        assert!(!head.contains(&proxy.ticket), "{}", redacted(&head));
        assert!(!head.contains("token="), "{}", redacted(&head));
    }

    #[test]
    fn rejects_a_bare_cr_in_a_forwarded_line_without_dialling() {
        // A live listener, so a dial would succeed and show up here: the point is
        // that no connection is ever attempted.
        let remote = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        remote.set_nonblocking(true).unwrap();
        let remote_port = remote.local_addr().unwrap().port();
        let proxy = AcpBridge::start_remote_ws(
            &format!("ws://127.0.0.1:{remote_port}"),
            Some("resolved-token".to_string()),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let protocol = format!("zoder-ticket.{}", proxy.ticket);
        // The bare CR would split this line upstream, forging a second
        // Authorization ahead of the one the bridge injects.
        client
            .write_all(
                format!(
                    "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {protocol}\r\nX-Ignore: a\rAuthorization: Bearer evil\r\n\r\n",
                    proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");

        // Long enough that a dial, were there one, would have landed.
        thread::sleep(Duration::from_millis(300));
        match remote.accept() {
            Err(error) => assert_eq!(error.kind(), io::ErrorKind::WouldBlock, "{error}"),
            Ok(_) => panic!("the bridge dialled the remote for a rejected head"),
        }
    }

    #[test]
    fn answers_502_when_the_remote_refuses_the_connection() {
        // Bind and drop: the port is closed, so the dial is refused.
        let closed = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = closed.local_addr().unwrap().port();
        drop(closed);

        let proxy = AcpBridge::start_remote_ws(&format!("ws://127.0.0.1:{port}"), None).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 502"), "{response}");
    }

    #[cfg(windows)]
    #[test]
    fn a_watchdog_reap_ends_the_tunnel_without_an_upstream_exit() {
        let (mut child, pipes) = silent_child();
        let slot = Arc::new(Mutex::new(Some(pipes)));
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let request = format!(
            "GET /acp?token=t HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
            addr.port()
        );
        // A client that handshakes and then says nothing, and does not even
        // read: only the watchdog can end this tunnel, and the child stays alive
        // and quiet throughout.
        let client = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).unwrap();
            client.write_all(request.as_bytes()).unwrap();
            thread::sleep(Duration::from_secs(2));
            // A real client drops the socket as soon as the tunnel closes; a
            // pending recv on Windows only ends when the peer does.
            drop(client);
        });

        let (mut server, _) = listener.accept().unwrap();
        let head = read_test_head(&mut server);
        let started = Instant::now();
        let result = relay_child_stdio(
            server,
            &slot,
            &Arc::new(Mutex::new(Vec::new())),
            None,
            &BridgeAudit::memory("test"),
            &head,
            None,
            Duration::from_millis(50),
            Duration::from_millis(150),
            // A bridge that was never dropped: this case is about the idle reap.
            Arc::new(AtomicBool::new(false)),
        );

        // A reaped idle tunnel is a clean end, not "stdio upstream exited".
        assert!(
            result.is_ok(),
            "a reaped idle tunnel was reported as a failure: {:?}",
            result.err()
        );
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the reaped tunnel did not end"
        );
        assert!(
            slot.lock().unwrap().is_some(),
            "the child's pipes were not handed back"
        );

        client.join().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }

    /// R1 finding 4, with the premise corrected by measurement: `Drop` used to set a
    /// flag the accept loop alone read, so dropping the bridge closed the listener
    /// and left every established tunnel running. Where the upstream is a child this
    /// app spawned, the kill that follows closes that hole by other means; where it
    /// is not -- the WebSocket transport dials an agent nobody here owns, so no
    /// `supervisor.stop()` or `child.kill()` can reach it -- the tunnel was simply
    /// unbounded. This case pins the flag itself onto the tunnel's existing teardown.
    ///
    /// The timings carry the causal claim, and they are what separates this from
    /// "`the upstream died`": the idle reap cannot fire before `heartbeat_timeout`
    /// (10s) of silence, the child is a live `ping` for the whole test, and nothing
    /// here kills it -- so a tunnel that ends at roughly one watchdog tick
    /// (`heartbeat_timeout / 3`, ~3.3s) can only have been stopped by the bridge.
    #[cfg(windows)]
    #[test]
    fn the_bridge_stop_ends_a_live_tunnel_and_returns_the_pipes() {
        let (mut child, pipes) = silent_child();
        let slot = Arc::new(Mutex::new(Some(pipes)));
        let bridge_stop = Arc::new(AtomicBool::new(false));
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let request = format!(
            "GET /acp?token=t HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
            addr.port()
        );

        // Handshakes, waits for the 101 -- the tunnel is live and holds the pipes --
        // and only then raises the flag a bridge `Drop` would raise. Then it blocks
        // on the socket: the peer going away is the observable end of the tunnel.
        let stop = Arc::clone(&bridge_stop);
        let client = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            client.write_all(request.as_bytes()).unwrap();
            let head = read_test_head(&mut client);
            stop.store(true, Ordering::SeqCst);
            client
                .set_read_timeout(Some(Duration::from_secs(6)))
                .unwrap();
            let mut sink = [0u8; 8];
            let closed = client.read(&mut sink);
            (head, closed.map(|read| read as u8))
        });

        let (mut server, _) = listener.accept().unwrap();
        let head = read_test_head(&mut server);
        let started = Instant::now();
        let result = relay_child_stdio(
            server,
            &slot,
            &Arc::new(Mutex::new(Vec::new())),
            None,
            &BridgeAudit::memory("test"),
            &head,
            None,
            Duration::from_secs(10),
            Duration::from_secs(10),
            Arc::clone(&bridge_stop),
        );
        let elapsed = started.elapsed();

        assert!(
            result.is_ok(),
            "a bridge-stopped tunnel was reported as a failure: {:?}",
            result.err()
        );
        assert!(
            elapsed < Duration::from_secs(6),
            "the tunnel only ended after {elapsed:?}; the idle reap is parked at 10s, \
             so anything later than one watchdog tick is not the bridge stop"
        );
        assert!(
            slot.lock().unwrap().is_some(),
            "the child's pipes were not handed back when the bridge stopped"
        );

        let (head, closed) = client.join().unwrap();
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        assert!(
            matches!(closed, Ok(0) | Err(_)),
            "the client socket stayed open after the bridge stopped: {closed:?}"
        );

        // Still alive: the tunnel ended because the bridge said so, not because the
        // upstream went away.
        assert_eq!(child.try_wait().unwrap(), None);
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn rewrite_head_drops_webview_origin_and_rewrites_host_and_token() {
        let head = "GET /acp?token=ticket HTTP/1.1\r\nHost: 127.0.0.1:4000\r\nOrigin: http://tauri.localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: acp, zoder-ticket.abc\r\n\r\n";
        let rewritten = rewrite_head(head, 7000, "secret-token", Some("zoder-ticket.abc"));
        assert!(rewritten.starts_with("GET /acp?token=secret-token HTTP/1.1\r\n"));
        assert!(rewritten.contains("Host: 127.0.0.1:7000\r\n"));
        assert!(!rewritten.to_ascii_lowercase().contains("origin:"));
        assert!(rewritten.contains("Upgrade: websocket\r\n"));
        assert!(rewritten.contains("Sec-WebSocket-Protocol: acp\r\n"));
    }

    /// The module body without its test section, so the scans below cannot match the
    /// literals they look for inside their own assertions. Same idiom as the structural
    /// locks in `remote_ssh.rs` and `remote_fs.rs`.
    fn production_source(source: &str) -> String {
        match source.find("#[cfg(test)]") {
            Some(cut) => source[..cut].to_string(),
            None => source.to_string(),
        }
    }

    /// A2b P2, the other half: `relay_remote_tls` is reached the same way and tears down
    /// through the same shared watchdog, but no behavioral case can drive it —
    /// `remote_tls_config` verifies against the OS trust store, so a loopback upstream
    /// would need a trusted certificate this repo will not add (no new dependencies, no
    /// key material on disk). What the fix changed is one condition in `spawn_keepalive`,
    /// and each branch has to reach it, so this pins that both relay branches hand the
    /// flag to the watchdog and that the watchdog still reads it.
    #[test]
    fn both_ws_relay_branches_hand_the_bridge_stop_to_the_watchdog() {
        let source = production_source(concat!(
            include_str!("acp_bridge/ws_protocol.rs"),
            include_str!("acp_bridge.rs")
        ));
        for relay in ["fn relay_remote_plain(", "fn relay_remote_tls("] {
            let start = source
                .find(relay)
                .unwrap_or_else(|| panic!("{relay} is gone"));
            let call = source[start..]
                .find("spawn_keepalive(")
                .unwrap_or_else(|| panic!("{relay} spawns no keepalive"));
            let arguments = &source[start + call..];
            let arguments = &arguments[..arguments.find(");").expect("unterminated call")];
            assert!(
                arguments.contains("bridge_stop"),
                "{relay} no longer hands the bridge stop flag to the watchdog"
            );
        }

        let watchdog = &source[source
            .find("fn spawn_keepalive(")
            .expect("spawn_keepalive is gone")..];
        assert!(
            watchdog.contains("idle >= heartbeat_timeout || bridge_stop.load"),
            "the stop flag is no longer a reason to reap a live tunnel, which is the \
             only mechanism a retired runtime has against a WebSocket upstream"
        );
    }

    /// A2b P2: both cases above drive `relay_child_stdio`, where the stop flag is only
    /// the *second* thing that could end a tunnel -- killing the child closes it too.
    /// The WebSocket transport is the branch `91f359c` exists for: `bootstrap.rs:1119`
    /// stores a bridge and nothing else, so there is no supervisor to `stop()` and no
    /// child to `kill()`, and `bridge_stop` is the only mechanism that reaches a live
    /// WS tunnel. This drives `relay_remote_ws` itself against a loopback upstream that
    /// keeps sending, so the tunnel is provably alive when the flag goes up and the idle
    /// reap has no reason to fire before `heartbeat_timeout` (9s). The timed claim is the
    /// client-facing close: `shutdown(Both)` sends the FIN, so a tunnel that stops at one
    /// watchdog tick (`heartbeat_timeout / 3` = 3s) was stopped by the bridge, and there
    /// is no upstream process here for anyone else to have killed. Measured while writing
    /// this: with the flag removed the same fixture is never reaped at all -- a busy
    /// upstream keeps `activity` fresh, so the bound is "until the peer gives up", exactly
    /// the hole `91f359c` closed. The relay's *return* is also timed while the peer
    /// stays connected: both plain pumps poll on a short read timeout, so the stop is
    /// observed without waiting for a peer hangup.
    #[test]
    fn the_bridge_stop_ends_a_live_ws_tunnel() {
        // An upstream that completes the upgrade and then keeps the tunnel *busy*: a
        // frame every 250 ms, so `activity` stays fresh and only the flag can end this.
        // It stops writing when the watchdog closes the socket, which is the count the
        // test reports as "the tunnel really was relaying".
        let remote = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let remote_port = remote.local_addr().unwrap().port();
        let stop_sending = Arc::new(AtomicBool::new(false));
        let upstream_stop = Arc::clone(&stop_sending);
        let upstream = thread::spawn(move || {
            let (mut conn, _) = remote.accept().unwrap();
            let head = read_test_head(&mut conn);
            assert!(head.starts_with("GET /acp HTTP/1.1"), "{}", redacted(&head));
            conn.write_all(
                format!(
                    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
                    accept_key("dGhlIHNhbXBsZSBub25jZQ==")
                )
                .as_bytes(),
            )
            .unwrap();
            let began = Instant::now();
            let mut sent = 0usize;
            while !upstream_stop.load(Ordering::SeqCst) && began.elapsed() < Duration::from_secs(30)
            {
                if conn.write_all(&server_frame(b"tick")).is_err() || conn.flush().is_err() {
                    break;
                }
                sent += 1;
                thread::sleep(Duration::from_millis(250));
            }
            sent
        });

        // The WebView half: `relay_remote_ws` owns the accepted end, this test reads
        // the other one, so a relayed frame and the eventual closure are both visible.
        let webview = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = webview.local_addr().unwrap();
        let mut probe = TcpStream::connect(addr).unwrap();
        probe
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        let (client, _) = webview.accept().unwrap();
        let head = format!(
            "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
            addr.port()
        );
        let bridge_stop = Arc::new(AtomicBool::new(false));
        let target = accepted(&format!("ws://127.0.0.1:{remote_port}"));
        let (outcome_tx, outcome_rx) = mpsc::channel();
        let relay_stop = Arc::clone(&bridge_stop);
        let relay = thread::spawn(move || {
            let result = relay_remote_ws(
                client,
                &target,
                Some("resolved-token"),
                None,
                &BridgeAudit::memory("test"),
                &head,
                Duration::from_secs(9),
                Duration::from_secs(9),
                relay_stop,
            );
            let _ = outcome_tx.send(result);
        });

        // Live, and relaying: the upgrade reached the client and an upstream frame came
        // back through the tunnel.
        let response = read_test_head(&mut probe);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert_eq!(read_server_frame(&mut probe), b"tick");

        // The premise of the whole case: had the tunnel already been over, the flag
        // would prove nothing. Nothing here has raised it yet.
        assert!(
            matches!(outcome_rx.try_recv(), Err(mpsc::TryRecvError::Empty)),
            "the WS tunnel ended on its own before the bridge was stopped"
        );

        bridge_stop.store(true, Ordering::SeqCst);
        let started = Instant::now();
        // Deterministic wait, no polling: the watchdog's `shutdown(Both)` sends the FIN,
        // so the client's own blocking read ends. Bytes already in the kernel buffer may
        // still be read first, so only the end of the stream (or an error) closes this.
        let mut ended = None;
        let mut buffer = [0u8; 64];
        while ended.is_none() && started.elapsed() < Duration::from_secs(20) {
            match probe.read(&mut buffer) {
                Ok(0) => ended = Some("eof"),
                Ok(_) => {}
                Err(_) => ended = Some("error"),
            }
        }
        let elapsed = started.elapsed();

        assert!(
            elapsed < Duration::from_secs(5),
            "the client side of the WS tunnel only closed after {elapsed:?} ({}); \
             one watchdog tick is 3s and the silent-connection reap is 9s, so a close \
             this late was not the bridge stop",
            ended.unwrap_or("still open")
        );

        // The relay's own return: the peer is still connected here, so a prompt
        // return can only come from the plain pumps seeing the stop through the
        // short read poll, not from a hangup waking a blocking recv.
        stop_sending.store(true, Ordering::SeqCst);
        let result = match outcome_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(result) => result,
            Err(_) => panic!("relay_remote_ws never returned after the bridge stopped"),
        };
        drop(probe);
        assert!(
            result.is_ok(),
            "a bridge-stopped WS tunnel was reported as a failure: {:?}",
            result.err()
        );

        let frames = upstream.join().unwrap();
        assert!(
            frames >= 2,
            "the upstream never kept the tunnel busy: {frames}"
        );
        let _ = relay.join();
    }

    fn echo_upstream(tag: &'static [u8]) -> (u16, thread::JoinHandle<String>) {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = upstream.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let head = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            assert_eq!(read_masked_text_frame(&mut conn), b"ping");
            conn.write_all(&server_frame(tag)).unwrap();
            conn.flush().unwrap();
            head
        });
        (port, handle)
    }

    #[test]
    fn two_bridges_serve_independent_ports_tickets_and_upstreams() {
        let (alpha_port, alpha_server) = echo_upstream(b"alpha");
        let (beta_port, beta_server) = echo_upstream(b"beta");
        let alpha = AcpBridge::start(
            Arc::new(AtomicU16::new(alpha_port)),
            "alpha-secret".to_string(),
        )
        .unwrap();
        let beta = AcpBridge::start(
            Arc::new(AtomicU16::new(beta_port)),
            "beta-secret".to_string(),
        )
        .unwrap();
        assert_ne!(
            alpha.port, beta.port,
            "each runtime gets its own bridge port"
        );
        assert_ne!(
            alpha.ticket, beta.ticket,
            "each runtime gets its own ticket"
        );

        for (bridge, tag) in [(&alpha, b"alpha".as_slice()), (&beta, b"beta".as_slice())] {
            let mut client = TcpStream::connect(("127.0.0.1", bridge.port)).unwrap();
            client
                .write_all(handshake(bridge.port, &bridge.ticket).as_bytes())
                .unwrap();
            let response = read_test_head(&mut client);
            assert!(response.starts_with("HTTP/1.1 101"), "{response}");
            client.write_all(&client_frame(0x1, true, b"ping")).unwrap();
            assert_eq!(
                read_server_frame(&mut client),
                tag,
                "wrong upstream relayed"
            );
        }
        let alpha_head = alpha_server.join().unwrap();
        let beta_head = beta_server.join().unwrap();
        assert!(alpha_head.contains("alpha-secret"), "{alpha_head}");
        assert!(!alpha_head.contains("beta-secret"), "{alpha_head}");
        assert!(beta_head.contains("beta-secret"), "{beta_head}");
        assert!(!beta_head.contains("alpha-secret"), "{beta_head}");
    }

    #[test]
    fn transformed_client_pump_rewrites_or_answers_with_jsonrpc_error() {
        use crate::acp_bridge::ws_protocol::{pump_client_frames_with_transform, WriteQueue};

        let request = r#"{"jsonrpc":"2.0","id":7,"method":"session/new","params":{}}"#;
        let mut bytes = client_frame(0x1, true, request.as_bytes());
        // Append an empty close frame so the pump ends like a normal client.
        bytes.extend_from_slice(&client_frame(0x8, true, &[]));
        let mut frames = ClientFrames::new(std::io::Cursor::new(bytes));
        let writer = Mutex::new(Vec::<u8>::new());
        let (sender, receiver) = mpsc::channel::<Vec<u8>>();
        let queue = WriteQueue {
            sender,
            queued: Arc::new(AtomicUsize::new(0)),
        };
        let activity = Mutex::new(Instant::now());
        let stop = AtomicBool::new(false);

        let result = pump_client_frames_with_transform(
            &mut frames,
            &writer,
            &queue,
            &activity,
            &stop,
            &|line| {
                if line.contains("session/new") {
                    Err("缺少 MCP 凭据：Files header.X-Key".to_string())
                } else {
                    Ok(line.to_string())
                }
            },
        );
        assert!(result.is_ok());
        assert!(
            receiver.try_recv().is_err(),
            "a rejected line must not reach the upstream queue"
        );
        let written = writer.lock().unwrap().clone();
        assert_eq!(written[0], 0x81, "server text frame");
        let payload = String::from_utf8_lossy(&written[1..]);
        assert!(payload.contains("\"id\":7"), "{payload}");
        assert!(payload.contains("-32602"), "{payload}");
        assert!(
            payload.contains("缺少 MCP 凭据：Files header.X-Key"),
            "{payload}"
        );

        // A transform that succeeds forwards the rewritten line.
        let request = r#"{"jsonrpc":"2.0","id":8,"method":"session/new","params":{}}"#;
        let mut bytes = client_frame(0x1, true, request.as_bytes());
        bytes.extend_from_slice(&client_frame(0x8, true, &[]));
        let mut frames = ClientFrames::new(std::io::Cursor::new(bytes));
        let writer = Mutex::new(Vec::<u8>::new());
        let (sender, receiver) = mpsc::channel::<Vec<u8>>();
        let queue = WriteQueue {
            sender,
            queued: Arc::new(AtomicUsize::new(0)),
        };
        let result = pump_client_frames_with_transform(
            &mut frames,
            &writer,
            &queue,
            &activity,
            &stop,
            &|line| Ok(line.replace("session/new", "session/load")),
        );
        assert!(result.is_ok());
        let forwarded = receiver.try_recv().expect("rewritten line queued");
        assert!(String::from_utf8_lossy(&forwarded).contains("session/load"));
    }

    #[test]
    fn sidecar_credentials_transform_rejects_missing_secret_without_forwarding() {
        let root = std::env::temp_dir().join(format!(
            "zoder-bridge-creds-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let entry = crate::mcp_registry::McpRegistryEntry {
            server_id: "files".to_string(),
            host_id: "test-host".to_string(),
            name: "Files".to_string(),
            transport: "stdio".to_string(),
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "srv".to_string()],
            cwd: String::new(),
            url: String::new(),
            env_names: vec!["API_KEY".to_string()],
            header_names: Vec::new(),
            workspace_overrides: Vec::new(),
            status: "ok".to_string(),
            oauth: false,
            source: "manual".to_string(),
        };
        crate::mcp_registry::upsert_entry(&root, entry).unwrap();
        crate::mcp_registry::grant_set(&root, "test-host", "bundled", None, "files", None).unwrap();

        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            conn.set_read_timeout(Some(Duration::from_millis(500)))
                .unwrap();
            let mut buffer = [0u8; 256];
            let read = conn.read(&mut buffer);
            assert!(
                matches!(read, Ok(0) | Err(_)),
                "the rejected request must not reach the upstream"
            );
        });
        let credentials = BridgeCredentialContext {
            root: root.clone(),
            backend_id: "bundled".to_string(),
            host_id: "test-host".to_string(),
            workspace_id: None,
            incarnation: 1,
        };
        let proxy = AcpBridge::start_with_credentials(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
            credentials,
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let request = json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "session/new",
            "params": {
                "mcpServers": [{
                    "name": "Files",
                    "command": "npx",
                    "args": ["-y", "srv"],
                    "env": [{"name": "API_KEY", "value": "${secret:API_KEY}"}]
                }]
            }
        })
        .to_string();
        client
            .write_all(&client_frame(0x1, true, request.as_bytes()))
            .unwrap();
        let reply = read_server_frame(&mut client);
        let parsed: serde_json::Value = serde_json::from_slice(&reply).unwrap();
        assert_eq!(parsed["id"], 7);
        assert_eq!(parsed["error"]["code"], -32602);
        assert!(parsed["error"]["message"]
            .as_str()
            .unwrap_or_default()
            .contains("Files"));
        server.join().unwrap();
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn t038_bridge_injects_zoder_mcp_entry_only_when_granted() {
        let root = std::env::temp_dir().join(format!(
            "zoder-bridge-zoder-mcp-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let entry = crate::mcp_registry::McpRegistryEntry {
            server_id: crate::zoder_mcp::ZODER_SERVER_ID.to_string(),
            host_id: "local".to_string(),
            name: "Zoder".to_string(),
            transport: "http".to_string(),
            command: String::new(),
            args: Vec::new(),
            cwd: String::new(),
            url: "http://127.0.0.1:1/mcp".to_string(),
            env_names: Vec::new(),
            header_names: Vec::new(),
            workspace_overrides: Vec::new(),
            status: "ok".to_string(),
            oauth: false,
            source: "manual".to_string(),
        };
        crate::mcp_registry::upsert_entry(&root, entry).unwrap();
        let context = BridgeCredentialContext {
            root: root.clone(),
            backend_id: "bundled".to_string(),
            host_id: "local".to_string(),
            workspace_id: None,
            incarnation: 7,
        };
        let request = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "session/new",
            "params": { "mcpServers": [] }
        })
        .to_string();
        // Without a grant the line passes through unchanged.
        let unchanged = apply_bridge_credentials(&request, &context).unwrap();
        assert_eq!(unchanged, request);
        assert!(!unchanged.contains(crate::zoder_mcp::ZODER_SERVER_ID));

        crate::mcp_registry::grant_set(
            &root,
            "local",
            "bundled",
            None,
            crate::zoder_mcp::ZODER_SERVER_ID,
            None,
        )
        .unwrap();
        let threaded = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "session/new",
            "params": {
                "mcpServers": [],
                "_meta": { "zoder": { "threadId": "t-meta-1" } }
            }
        })
        .to_string();
        // Feature flag off: a grant alone must not inject Zoder MCP.
        let feature_off = apply_bridge_credentials(&threaded, &context).unwrap();
        let off_parsed: serde_json::Value = serde_json::from_str(&feature_off).unwrap();
        assert!(off_parsed["params"]["mcpServers"]
            .as_array()
            .unwrap()
            .is_empty());
        crate::features::set_flags(
            &root,
            std::collections::BTreeMap::from([(crate::features::ZODER_MCP.to_string(), true)]),
        )
        .unwrap();
        let injected = apply_bridge_credentials(&threaded, &context).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&injected).unwrap();
        let servers = parsed["params"]["mcpServers"].as_array().unwrap();
        let zoder = servers
            .iter()
            .find(|server| server["name"] == crate::zoder_mcp::ZODER_SERVER_ID)
            .expect("granted backend receives the Zoder MCP entry");
        let url = zoder["url"].as_str().unwrap();
        let port: u16 = url
            .trim_start_matches("http://127.0.0.1:")
            .split('/')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let token = zoder["headers"][0]["value"].as_str().unwrap();
        let scope = crate::zoder_mcp::global_server()
            .unwrap()
            .token_scope(token)
            .expect("injected token is issued by the global server");
        assert_eq!(scope.thread_id.as_deref(), Some("t-meta-1"));
        assert_eq!(scope.backend_id, "bundled");
        assert_eq!(scope.incarnation, 7);

        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let body = r#"{"jsonrpc":"2.0","id":9,"method":"tools/list"}"#;
        let http = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Zoder-Ticket: {token}\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(http.as_bytes()).unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).unwrap();
        assert!(reply.starts_with("HTTP/1.1 200"), "{reply}");
        assert!(reply.contains("delegate_task"));
        std::fs::remove_dir_all(root).ok();
    }

    fn read_ws_server_json(stream: &mut TcpStream) -> serde_json::Value {
        let mut header = [0u8; 2];
        stream.read_exact(&mut header).unwrap();
        let opcode = header[0] & 0x0f;
        let mut length = (header[1] & 0x7f) as u64;
        if length == 126 {
            let mut ext = [0u8; 2];
            stream.read_exact(&mut ext).unwrap();
            length = u16::from_be_bytes(ext) as u64;
        } else if length == 127 {
            let mut ext = [0u8; 8];
            stream.read_exact(&mut ext).unwrap();
            length = u64::from_be_bytes(ext);
        }
        let mut payload = vec![0u8; length as usize];
        stream.read_exact(&mut payload).unwrap();
        if opcode == 0x1 {
            serde_json::from_slice(&payload).unwrap_or(serde_json::Value::Null)
        } else {
            serde_json::Value::Null
        }
    }

    #[test]
    #[ignore = "manual NFR-007 latency sampling; requires real goose provider config"]
    fn bench_current_bridge_with_real_goose() {
        let mut child = std::process::Command::new("goose")
            .arg("acp")
            .env("GOOSE_DISABLE_TELEMETRY", "1")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn goose acp");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let bridge = AcpBridge::start_child_stdio(ChildStdioPipes {
            stdin,
            stdout: BufReader::new(stdout),
        })
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", bridge.port)).unwrap();
        client
            .write_all(handshake(bridge.port, &bridge.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        client
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        let samples = std::env::var("ZODER_BRIDGE_BENCH_SAMPLES")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(20);
        let mut next_id = 1i64;
        let mut rpc = |client: &mut TcpStream, method: &str, params: serde_json::Value| {
            let id = next_id;
            next_id += 1;
            let request = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
            client
                .write_all(&client_frame(0x1, true, request.to_string().as_bytes()))
                .unwrap();
            loop {
                let message = read_ws_server_json(client);
                if message.get("id").and_then(|value| value.as_i64()) == Some(id) {
                    return message;
                }
            }
        };
        let init = rpc(
            &mut client,
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
                "clientInfo": { "name": "Zoder-Bridge-Bench", "version": "0.3.1" }
            }),
        );
        assert!(init.get("result").is_some(), "{init}");
        let created = rpc(
            &mut client,
            "session/new",
            json!({ "cwd": "C:\\", "mcpServers": [] }),
        );
        let session_id = created["result"]["sessionId"].as_str().unwrap().to_string();
        let mut first_chunks = Vec::new();
        let mut totals = Vec::new();
        for _ in 0..samples {
            let id = next_id;
            next_id += 1;
            let started = Instant::now();
            let request = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "session/prompt",
                "params": { "sessionId": session_id, "prompt": [{ "type": "text", "text": "Reply with exactly: ok" }] }
            });
            client
                .write_all(&client_frame(0x1, true, request.to_string().as_bytes()))
                .unwrap();
            let mut first = None;
            loop {
                let message = read_ws_server_json(&mut client);
                if message.get("id").and_then(|value| value.as_i64()) == Some(id) {
                    let ended = started.elapsed().as_secs_f64() * 1000.0;
                    totals.push(ended);
                    first_chunks.push(first.unwrap_or(ended));
                    assert!(message.get("result").is_some(), "{message}");
                    break;
                }
                if message
                    .pointer("/params/update/sessionUpdate")
                    .and_then(|v| v.as_str())
                    == Some("agent_message_chunk")
                    && first.is_none()
                {
                    first = Some(started.elapsed().as_secs_f64() * 1000.0);
                }
            }
        }
        drop(bridge);
        let _ = child.kill();
        let _ = child.wait();
        let percentile = |values: &mut Vec<f64>, p: f64| -> f64 {
            values.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let index = ((p * values.len() as f64).ceil() as usize).saturating_sub(1);
            values[index.min(values.len() - 1)]
        };
        let first_p50 = percentile(&mut first_chunks, 0.5);
        let first_p95 = percentile(&mut first_chunks, 0.95);
        let total_p50 = percentile(&mut totals, 0.5);
        let total_p95 = percentile(&mut totals, 0.95);
        println!(
            "BRIDGE_BENCH {}",
            json!({
                "samples": samples,
                "firstChunkP50": first_p50,
                "firstChunkP95": first_p95,
                "totalP50": total_p50,
                "totalP95": total_p95
            })
        );
    }

    #[test]
    #[ignore = "manual paired NFR-007 latency sampling; requires real goose provider config"]
    fn bench_current_bridge_paired_with_direct_goose() {
        use std::io::BufRead as _;
        fn spawn_goose() -> std::process::Child {
            std::process::Command::new("goose")
                .arg("acp")
                .env("GOOSE_DISABLE_TELEMETRY", "1")
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .spawn()
                .expect("spawn goose acp")
        }
        let mut direct_child = spawn_goose();
        let direct_stdin = direct_child.stdin.take().unwrap();
        let direct_stdout = BufReader::new(direct_child.stdout.take().unwrap());
        let mut bridge_child = spawn_goose();
        let bridge_stdin = bridge_child.stdin.take().unwrap();
        let bridge_stdout = BufReader::new(bridge_child.stdout.take().unwrap());
        let bridge = AcpBridge::start_child_stdio(ChildStdioPipes {
            stdin: bridge_stdin,
            stdout: bridge_stdout,
        })
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", bridge.port)).unwrap();
        client
            .write_all(handshake(bridge.port, &bridge.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        client
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();

        let mut direct_writer = direct_stdin;
        let mut direct_reader = direct_stdout;
        let mut direct_id = 1i64;
        let init_params = json!({
            "protocolVersion": 1,
            "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
            "clientInfo": { "name": "Zoder-Paired-Bench", "version": "0.3.1" }
        });
        let mut direct_rpc = |method: &str,
                              params: serde_json::Value|
         -> (serde_json::Value, Option<Duration>, Option<Duration>) {
            let id = direct_id;
            direct_id += 1;
            let started = Instant::now();
            let request = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
            direct_writer
                .write_all(format!("{request}\n").as_bytes())
                .unwrap();
            direct_writer.flush().unwrap();
            let mut first = None;
            loop {
                let mut line = String::new();
                direct_reader.read_line(&mut line).unwrap();
                let Ok(message) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if message.get("id").and_then(|v| v.as_i64()) == Some(id) {
                    let ended = started.elapsed();
                    return (message, Some(ended), first);
                }
                if message
                    .pointer("/params/update/sessionUpdate")
                    .and_then(|v| v.as_str())
                    == Some("agent_message_chunk")
                    && first.is_none()
                {
                    first = Some(started.elapsed());
                }
            }
        };
        let mut bridge_id = 1i64;
        let mut bridge_rpc = |client: &mut TcpStream,
                              method: &str,
                              params: serde_json::Value|
         -> (serde_json::Value, Option<Duration>, Option<Duration>) {
            let id = bridge_id;
            bridge_id += 1;
            let started = Instant::now();
            let request = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
            client
                .write_all(&client_frame(0x1, true, request.to_string().as_bytes()))
                .unwrap();
            let mut first = None;
            loop {
                let message = read_ws_server_json(client);
                if message.get("id").and_then(|v| v.as_i64()) == Some(id) {
                    let ended = started.elapsed();
                    return (message, Some(ended), first);
                }
                if message
                    .pointer("/params/update/sessionUpdate")
                    .and_then(|v| v.as_str())
                    == Some("agent_message_chunk")
                    && first.is_none()
                {
                    first = Some(started.elapsed());
                }
            }
        };

        let (init, _, _) = direct_rpc("initialize", init_params.clone());
        assert!(init.get("result").is_some(), "{init}");
        let (init, _, _) = bridge_rpc(&mut client, "initialize", init_params);
        assert!(init.get("result").is_some(), "{init}");
        let (created, _, _) = direct_rpc("session/new", json!({ "cwd": "C:\\", "mcpServers": [] }));
        let direct_session = created["result"]["sessionId"].as_str().unwrap().to_string();
        let (created, _, _) = bridge_rpc(
            &mut client,
            "session/new",
            json!({ "cwd": "C:\\", "mcpServers": [] }),
        );
        let bridge_session = created["result"]["sessionId"].as_str().unwrap().to_string();

        let pairs = std::env::var("ZODER_PAIRED_BENCH_PAIRS")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(12);
        let mut direct_first = Vec::new();
        let mut direct_total = Vec::new();
        let mut bridge_first = Vec::new();
        let mut bridge_total = Vec::new();
        for index in 0..pairs {
            let prompt_params = |session: &str| {
                json!({
                    "sessionId": session,
                    "prompt": [{ "type": "text", "text": "Reply with exactly: ok" }]
                })
            };
            let mut run_direct = || {
                let (message, ended, first) =
                    direct_rpc("session/prompt", prompt_params(&direct_session));
                assert!(message.get("result").is_some(), "{message}");
                let ended = ended.unwrap().as_secs_f64() * 1000.0;
                let first = first.map(|d| d.as_secs_f64() * 1000.0).unwrap_or(ended);
                (first, ended)
            };
            let mut run_bridge = |client: &mut TcpStream| {
                let (message, ended, first) =
                    bridge_rpc(client, "session/prompt", prompt_params(&bridge_session));
                assert!(message.get("result").is_some(), "{message}");
                let ended = ended.unwrap().as_secs_f64() * 1000.0;
                let first = first.map(|d| d.as_secs_f64() * 1000.0).unwrap_or(ended);
                (first, ended)
            };
            let (direct_values, bridge_values) = if index % 2 == 0 {
                (run_direct(), run_bridge(&mut client))
            } else {
                let bridge_values = run_bridge(&mut client);
                (run_direct(), bridge_values)
            };
            direct_first.push(direct_values.0);
            direct_total.push(direct_values.1);
            bridge_first.push(bridge_values.0);
            bridge_total.push(bridge_values.1);
        }
        drop(bridge);
        let _ = direct_child.kill();
        let _ = bridge_child.kill();
        let _ = direct_child.wait();
        let _ = bridge_child.wait();
        let percentile = |values: &mut Vec<f64>, p: f64| -> f64 {
            values.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let index = ((p * values.len() as f64).ceil() as usize).saturating_sub(1);
            values[index.min(values.len() - 1)]
        };
        let df = percentile(&mut direct_first, 0.5);
        let dt = percentile(&mut direct_total, 0.5);
        let bf = percentile(&mut bridge_first, 0.5);
        let bt = percentile(&mut bridge_total, 0.5);
        println!(
            "PAIRED_BENCH {}",
            json!({
                "pairs": pairs,
                "directFirstP50": df,
                "bridgeFirstP50": bf,
                "firstRatio": bf / df,
                "directTotalP50": dt,
                "bridgeTotalP50": bt,
                "totalRatio": bt / dt
            })
        );
    }

    #[test]
    fn granted_session_new_mcp_entry_roundtrips_through_bridge_to_upstream() {
        let root = std::env::temp_dir().join(format!(
            "zoder-bridge-mcp-forward-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let entry = crate::mcp_registry::McpRegistryEntry {
            server_id: "files".to_string(),
            host_id: "local".to_string(),
            name: "Files".to_string(),
            transport: "stdio".to_string(),
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "srv".to_string()],
            cwd: String::new(),
            url: String::new(),
            env_names: Vec::new(),
            header_names: Vec::new(),
            workspace_overrides: Vec::new(),
            status: "ok".to_string(),
            oauth: false,
            source: "manual".to_string(),
        };
        crate::mcp_registry::upsert_entry(&root, entry).unwrap();
        crate::mcp_registry::grant_set(&root, "local", "bundled", None, "files", None).unwrap();

        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let (seen_tx, seen_rx) = mpsc::channel();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            conn.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut frames = ClientFrames::new(conn);
            let frame = frames.next_frame().unwrap();
            let seen = match frame {
                ClientFrame::Text(payload) => serde_json::from_slice::<serde_json::Value>(&payload)
                    .unwrap_or(serde_json::Value::Null),
                _ => serde_json::Value::Null,
            };
            let _ = seen_tx.send(seen);
        });
        let credentials = BridgeCredentialContext {
            root: root.clone(),
            backend_id: "bundled".to_string(),
            host_id: "local".to_string(),
            workspace_id: None,
            incarnation: 5,
        };
        let proxy = AcpBridge::start_with_credentials(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
            credentials,
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        let request = json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "session/new",
            "params": {
                "cwd": "C:\\work",
                "mcpServers": [{
                    "name": "Files",
                    "command": "npx",
                    "args": ["-y", "srv"],
                    "env": []
                }]
            }
        })
        .to_string();
        client
            .write_all(&client_frame(0x1, true, request.as_bytes()))
            .unwrap();
        let seen = seen_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let servers = seen["params"]["mcpServers"].as_array().unwrap();
        assert_eq!(servers[0]["name"], "Files");
        assert_eq!(servers[0]["command"], "npx");
        assert!(servers.iter().all(|server| server["name"] != "Zoder"));
        drop(proxy);
        server.join().unwrap();
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn credential_less_bridge_still_records_method_audit() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            let mut buffer = [0u8; 4096];
            let _ = conn.read(&mut buffer);
            thread::sleep(Duration::from_millis(500));
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        let line = r#"{"jsonrpc":"2.0","id":1,"method":"audit/no-credentials","params":{"secret":"never-store"}}"#;
        client
            .write_all(&client_frame(0x1, true, line.as_bytes()))
            .unwrap();

        let recorded = (0..100).any(|_| {
            let found = crate::audit::stats().iter().any(|row| {
                row.backend_id == "bundled"
                    && row
                        .methods
                        .iter()
                        .any(|method| method.method == "audit/no-credentials" && method.count > 0)
            });
            if !found {
                thread::sleep(Duration::from_millis(20));
            }
            found
        });
        assert!(recorded, "credential-less tunnel did not record the method");
        let serialized = serde_json::to_string(&crate::audit::stats()).unwrap();
        assert!(!serialized.contains("never-store"));
        assert!(!serialized.contains("params"));
        drop(client);
        server.join().ok();
    }

    #[test]
    fn audited_transform_persists_method_stats_without_params() {
        use std::fs;

        let root = std::env::temp_dir().join(format!(
            "zoder-bridge-audit-{}-{}",
            std::process::id(),
            bridge_now_secs()
        ));
        fs::create_dir_all(&root).unwrap();
        let backend = format!("bridge-audit-{}", bridge_now_secs());
        let audit = BridgeAudit {
            backend_id: backend.clone(),
            root: Some(root.clone()),
        };
        let transform = audited_transform(None, &audit);
        let line =
            r#"{"jsonrpc":"2.0","id":2,"method":"session/prompt","params":{"apiKey":"sk-hidden"}}"#;
        assert_eq!(transform(line).unwrap(), line);
        let persisted = crate::audit::load_persisted(&root).unwrap();
        let row = persisted
            .iter()
            .find(|row| row.backend_id == backend)
            .expect("persisted audit row");
        assert_eq!(row.total, 1);
        assert_eq!(row.methods[0].method, "session/prompt");
        let raw = fs::read_to_string(root.join(crate::audit::AUDIT_FILE)).unwrap();
        assert!(!raw.contains("sk-hidden"));
        assert!(!raw.contains("params"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn bridge_display_redaction_masks_tokens_and_leaves_plain_frames_alone() {
        let plain = br#"{"jsonrpc":"2.0","method":"session/update","params":{"text":"hello"}}"#;
        assert!(ws_protocol::transform_server_payload(plain).is_none());

        let token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";
        let line = format!(
            r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"text":"{token}"}}}}"#
        );
        let redacted = ws_protocol::transform_server_payload(line.as_bytes()).expect("changed");
        let redacted_text = String::from_utf8(redacted).unwrap();
        assert!(!redacted_text.contains(token));
        let parsed: serde_json::Value = serde_json::from_str(&redacted_text).unwrap();
        assert_eq!(parsed["method"], "session/update");
        assert!(ws_protocol::transform_server_payload(&[0xff, 0xfe]).is_none());
    }

    #[test]
    fn frame_redactor_handles_split_frames_and_preserves_control_frames() {
        let token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";
        let text = format!(r#"{{"method":"session/update","text":"{token}"}}"#);
        let mut text_frame = vec![0x81, text.len() as u8];
        text_frame.extend_from_slice(text.as_bytes());
        let ping = vec![0x89, 0x02, b'h', b'i'];
        let mut input = text_frame.clone();
        input.extend_from_slice(&ping);

        let mut redactor = ws_protocol::ServerFrameRedactor::new();
        assert!(redactor.feed(&input[..3]).unwrap().is_empty());
        let frames = redactor.feed(&input[3..]).unwrap();
        assert_eq!(frames.len(), 2);
        let redacted_text = String::from_utf8_lossy(&frames[0]).to_string();
        assert!(!redacted_text.contains(token));
        assert_eq!(frames[1], ping);
    }
}
