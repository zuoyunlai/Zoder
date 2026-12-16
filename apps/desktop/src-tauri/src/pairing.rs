use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::net::{IpAddr, Shutdown, TcpListener, TcpStream, UdpSocket};

use crate::query::decode_query_value;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::goose::{ActiveBackend, BackendState};

const MAX_PAIRING_CONNECTIONS: usize = 64;
const MAX_FAILED_PAIR_ATTEMPTS: u32 = 5;
const MAX_TRACKED_PEERS: usize = 256;
const PEER_IDLE_RESET: Duration = Duration::from_secs(600);
const MAX_RUNTIME_CONFIG_BYTES: u64 = 16 * 1024;
const MAX_RUNTIME_FEATURES: usize = 64;
const MAX_BRANDING_CHARS: usize = 64;
const MAX_HTTP_BODY: usize = 8 * 1024;
/// Draft attachments carry data URLs (up to 12 MB per session), so the
/// draft routes get their own body cap instead of the pairing handshake's.
const MAX_DRAFT_BODY: usize = 16 * 1024 * 1024;

struct ConnectionSlot(Arc<AtomicUsize>);

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

struct PairFailure {
    failures: u32,
    blocked_until: Option<Instant>,
    last_seen: Instant,
}

#[cfg(windows)]
fn enable_keepalive(stream: &TcpStream, idle_secs: u32, interval_secs: u32) {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{tcp_keepalive, WSAIoctl, SIO_KEEPALIVE_VALS};

    let alive = tcp_keepalive {
        onoff: 1,
        keepalivetime: idle_secs * 1000,
        keepaliveinterval: interval_secs * 1000,
    };
    let mut returned = 0u32;
    // SAFETY: the socket handle is live, `alive` matches tcp_keepalive with its
    // exact size, and all out-pointers are valid for the call.
    unsafe {
        WSAIoctl(
            stream.as_raw_socket() as _,
            SIO_KEEPALIVE_VALS,
            &alive as *const _ as *const _,
            std::mem::size_of::<tcp_keepalive>() as u32,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
            None,
        );
    }
}

#[cfg(not(windows))]
fn enable_keepalive(_stream: &TcpStream, _idle_secs: u32, _interval_secs: u32) {}

pub struct PairingState {
    server: Mutex<Option<PairingServer>>,
}

struct PairingServer {
    link: String,
    stop: Arc<AtomicBool>,
    tokens: Arc<TokenStore>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingClient {
    pub id: u64,
    pub label: String,
    pub created_at: u64,
    pub connections: usize,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RuntimeConfigFile {
    features: BTreeMap<String, bool>,
    branding: Option<RuntimeBrandingFile>,
}

#[derive(Debug, Deserialize)]
struct RuntimeBrandingFile {
    name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeBranding {
    name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeConfigResponse {
    version: &'static str,
    read_only: bool,
    branding: RuntimeBranding,
    features: BTreeMap<String, bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace: Option<String>,
}

struct ClientInfo {
    id: u64,
    label: String,
    created_at: u64,
    read_only: bool,
    streams: HashMap<u64, TcpStream>,
}

#[derive(Default)]
struct TokenStore {
    tokens: Mutex<HashMap<String, ClientInfo>>,
    next_id: AtomicU64,
}

impl TokenStore {
    fn issue(&self, label: &str, read_only: bool) -> String {
        let token = crate::goose::generate_token();
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        if let Ok(mut tokens) = self.tokens.lock() {
            const MAX_IDLE_CLIENTS: usize = 32;
            if tokens.len() >= MAX_IDLE_CLIENTS {
                let oldest = tokens
                    .iter()
                    .filter(|(_, info)| info.streams.is_empty())
                    .min_by_key(|(_, info)| info.created_at)
                    .map(|(token, _)| token.clone());
                if let Some(oldest) = oldest {
                    tokens.remove(&oldest);
                }
            }
            tokens.insert(
                token.clone(),
                ClientInfo {
                    id,
                    label: label.to_string(),
                    created_at: now_secs(),
                    read_only,
                    streams: HashMap::new(),
                },
            );
        }
        token
    }

    fn is_read_only(&self, token: &str) -> bool {
        self.tokens
            .lock()
            .ok()
            .and_then(|tokens| tokens.get(token).map(|info| info.read_only))
            .unwrap_or(false)
    }

    fn contains(&self, token: &str) -> bool {
        self.tokens
            .lock()
            .map(|tokens| tokens.contains_key(token))
            .unwrap_or(false)
    }

    fn add_stream(&self, token: &str, stream: TcpStream) -> Option<u64> {
        let stream_id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let mut tokens = self.tokens.lock().ok()?;
        let info = tokens.get_mut(token)?;
        info.streams.insert(stream_id, stream);
        Some(stream_id)
    }

    fn remove_stream(&self, token: &str, stream_id: u64) {
        if let Ok(mut tokens) = self.tokens.lock() {
            if let Some(info) = tokens.get_mut(token) {
                info.streams.remove(&stream_id);
            }
        }
    }

    fn list(&self) -> Vec<PairingClient> {
        let mut clients: Vec<PairingClient> = self
            .tokens
            .lock()
            .map(|tokens| {
                tokens
                    .values()
                    .map(|info| PairingClient {
                        id: info.id,
                        label: info.label.clone(),
                        created_at: info.created_at,
                        connections: info.streams.len(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        clients.sort_by_key(|client| (client.created_at, client.id));
        clients
    }

    fn revoke(&self, id: u64) -> bool {
        let Ok(mut tokens) = self.tokens.lock() else {
            return false;
        };
        let Some(token) = tokens
            .iter()
            .find(|(_, info)| info.id == id)
            .map(|(token, _)| token.clone())
        else {
            return false;
        };
        if let Some(info) = tokens.remove(&token) {
            for (_, stream) in info.streams {
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
        true
    }

    fn shutdown_all(&self) {
        let Ok(mut tokens) = self.tokens.lock() else {
            return;
        };
        let drained: Vec<ClientInfo> = tokens.drain().map(|(_, info)| info).collect();
        drop(tokens);
        for info in drained {
            for (_, stream) in info.streams {
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

impl PairingState {
    pub fn new() -> Self {
        Self {
            server: Mutex::new(None),
        }
    }

    fn status(&self) -> Option<String> {
        self.server
            .lock()
            .ok()?
            .as_ref()
            .map(|server| server.link.clone())
    }

    fn stop(&self) {
        if let Some(server) = self.server.lock().ok().and_then(|mut slot| slot.take()) {
            server.stop.store(true, Ordering::SeqCst);
            server.tokens.shutdown_all();
        }
    }

    fn clients(&self) -> Vec<PairingClient> {
        self.server
            .lock()
            .ok()
            .and_then(|server| server.as_ref().map(|server| server.tokens.list()))
            .unwrap_or_default()
    }

    fn revoke(&self, id: u64) -> bool {
        self.server
            .lock()
            .ok()
            .and_then(|server| server.as_ref().map(|server| server.tokens.revoke(id)))
            .unwrap_or(false)
    }
}

#[derive(Clone)]
struct Gateway {
    acp_port: std::sync::Arc<std::sync::atomic::AtomicU16>,
    pair_port: u16,
    pair_token: String,
    goose_token: String,
    lan_ip: String,
    cwd: String,
    config_path: PathBuf,
    tokens: Arc<TokenStore>,
    pair_failures: Arc<Mutex<HashMap<IpAddr, PairFailure>>>,
    read_only: bool,
}

/// The gateway proxies `/acp` into the bundled sidecar's loopback port, so a
/// pairing session only makes sense while that sidecar is the active backend.
///
/// With an external backend active the shared port is 0 and the proxy would dial
/// a dead loopback address, so the request is refused (EB T011). Reworking the
/// gateway for external upstreams is out of scope; the check runs before
/// `pairing.stop()`, so a refused request changes nothing. A session that was
/// started while bundled keeps running after a switch: its proxy then hits port 0
/// and fails closed, and the user stops or restarts pairing (automatic
/// stop-on-switch belongs to T021/T022).
fn ensure_pairing_backend(active: &ActiveBackend) -> Result<(), String> {
    if active.is_external() {
        return Err("当前活动后端不是内置后端，无法开始配对".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn start_pairing(
    app: AppHandle,
    goose: tauri::State<'_, BackendState>,
    pairing: tauri::State<'_, PairingState>,
    read_only: Option<bool>,
) -> Result<String, String> {
    ensure_pairing_backend(&goose.active_backend())?;
    let read_only = read_only.unwrap_or(false);
    pairing.stop();

    // Bind the address advertised in the pairing link instead of every
    // interface, so pairing does not expose a listener on unrelated adapters.
    let ip = lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
    let listener =
        TcpListener::bind((ip.as_str(), 0)).map_err(|error| format!("无法监听 {ip}：{error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let acp_port = std::sync::Arc::clone(&goose.port);
    let pair_token = crate::goose::generate_token();
    let goose_token = goose.token.clone();
    let cwd = goose.cwd.clone();
    let config_path = goose
        .home
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| goose.home.clone())
        .join("config.json");
    let stop = Arc::new(AtomicBool::new(false));
    let tokens = Arc::new(TokenStore::default());
    let gateway = Gateway {
        acp_port,
        pair_port: port,
        pair_token: pair_token.clone(),
        goose_token,
        lan_ip: ip.clone(),
        cwd,
        config_path,
        tokens: tokens.clone(),
        pair_failures: Arc::new(Mutex::new(HashMap::new())),
        read_only,
    };

    let handle = app.clone();
    let accept_stop = stop.clone();
    let active = Arc::new(AtomicUsize::new(0));
    thread::spawn(move || {
        while !accept_stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, addr)) => {
                    if active.fetch_add(1, Ordering::SeqCst) >= MAX_PAIRING_CONNECTIONS {
                        active.fetch_sub(1, Ordering::SeqCst);
                        drop(stream);
                        continue;
                    }
                    let slot = ConnectionSlot(active.clone());
                    let _ = stream.set_nonblocking(false);
                    enable_keepalive(&stream, 60, 10);
                    let peer = addr.ip();
                    let connection_app = handle.clone();
                    let connection_gateway = gateway.clone();
                    thread::spawn(move || {
                        let _slot = slot;
                        let _ =
                            handle_connection(stream, peer, &connection_app, &connection_gateway);
                    });
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(100));
                }
                Err(_) => break,
            }
        }
    });

    let link = build_link(&ip, port, &pair_token, &goose.cwd, read_only);
    *pairing
        .server
        .lock()
        .map_err(|_| "配对状态不可用".to_string())? = Some(PairingServer {
        link: link.clone(),
        stop,
        tokens,
    });
    Ok(link)
}

#[tauri::command]
pub fn pairing_status(pairing: tauri::State<'_, PairingState>) -> Option<String> {
    pairing.status()
}

#[tauri::command]
pub fn stop_pairing(pairing: tauri::State<'_, PairingState>) {
    pairing.stop();
}

#[tauri::command]
pub fn pairing_clients(pairing: tauri::State<'_, PairingState>) -> Vec<PairingClient> {
    pairing.clients()
}

#[tauri::command]
pub fn revoke_pairing_client(pairing: tauri::State<'_, PairingState>, id: u64) -> bool {
    pairing.revoke(id)
}

fn build_link(ip: &str, port: u16, token: &str, cwd: &str, read_only: bool) -> String {
    format!(
        "http://{ip}:{port}/#acp=ws://{ip}:{port}/acp&token={}&cwd={}{}",
        encode(token),
        encode(cwd),
        if read_only { "&readonly=1" } else { "" }
    )
}

fn lan_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    Some(socket.local_addr().ok()?.ip().to_string())
}

fn handle_connection(
    mut client: TcpStream,
    peer: IpAddr,
    app: &AppHandle,
    gateway: &Gateway,
) -> std::io::Result<()> {
    client.set_read_timeout(Some(Duration::from_secs(10)))?;
    client.set_write_timeout(Some(Duration::from_secs(30)))?;
    let head = read_head(&mut client)?;
    if head.is_empty() {
        return Ok(());
    }

    let first_line = head.lines().next().unwrap_or_default();
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or("/");
    let path = target.split('?').next().unwrap_or("/");

    if method == "POST" && path == "/pair" {
        return handle_pair_request(client, peer, &head, gateway);
    }

    if path.starts_with("/draft/") {
        let state = app.state::<crate::drafts::DraftsState>();
        let root = match crate::data_root() {
            Ok(root) => root,
            Err(_) => {
                return write_response(&mut client, 500, "text/plain", b"Internal Server Error")
            }
        };
        return handle_draft_request(&mut client, method, path, &head, gateway, &state, &root);
    }

    if method != "GET" {
        return write_response(&mut client, 405, "text/plain", b"Method Not Allowed");
    }

    if path == "/acp" {
        if !is_websocket_upgrade(&head) {
            return write_response(&mut client, 400, "text/plain", b"Bad Request");
        }
        if !origin_allowed(&head, &gateway.lan_ip, gateway.pair_port) {
            return write_response(&mut client, 403, "text/plain", b"Forbidden");
        }
        let Some((client_token, upstream_target)) =
            authorize_ws_target(target, &gateway.tokens, &gateway.goose_token)
        else {
            return write_response(&mut client, 403, "text/plain", b"Forbidden");
        };
        client.set_read_timeout(None)?;
        return proxy_websocket(client, &head, &upstream_target, &client_token, gateway);
    }

    if path == "/config.json" {
        let include_workspace = header_value(&head, "authorization")
            .and_then(bearer_token)
            .is_some_and(|token| gateway.tokens.contains(token));
        return write_config_response(&mut client, &runtime_config(gateway, include_workspace));
    }

    let Some(relative) = safe_asset_path(path) else {
        return write_response(&mut client, 404, "text/plain", b"Not Found");
    };

    let resolver = app.asset_resolver();
    let asset = resolver.get(relative.clone()).or_else(|| {
        if Path::new(&relative).extension().is_none() {
            resolver.get("index.html".to_string())
        } else {
            None
        }
    });

    match asset {
        Some(asset) => write_response(&mut client, 200, &asset.mime_type, &asset.bytes),
        None => write_response(&mut client, 404, "text/plain", b"Not Found"),
    }
}

/// Only plain relative paths may reach the asset resolver. Tauri's dev-mode
/// resolver joins the request path onto the frontend directory, so `..`,
/// rooted paths and Windows prefixes would escape it.
fn safe_asset_path(path: &str) -> Option<String> {
    let relative = path.trim_start_matches('/');
    if relative.is_empty() {
        return Some("index.html".to_string());
    }
    if relative.contains('\0')
        || relative.contains('\\')
        || relative.contains(':')
        || relative.contains('%')
    {
        return None;
    }
    let components: Vec<Component<'_>> = Path::new(relative).components().collect();
    if components.is_empty()
        || !components
            .iter()
            .all(|component| matches!(component, Component::Normal(_)))
    {
        return None;
    }
    Some(relative.to_string())
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    let left = left.as_bytes();
    let right = right.as_bytes();
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

fn pair_attempt_allowed(gateway: &Gateway, peer: IpAddr) -> bool {
    gateway
        .pair_failures
        .lock()
        .ok()
        .and_then(|failures| failures.get(&peer).and_then(|state| state.blocked_until))
        .is_none_or(|deadline| Instant::now() >= deadline)
}

fn failure_delay(failures: u32) -> Option<Duration> {
    if failures < MAX_FAILED_PAIR_ATTEMPTS {
        return None;
    }
    let shift = (failures - MAX_FAILED_PAIR_ATTEMPTS).min(5);
    Some(Duration::from_secs(1u64 << shift))
}

fn record_pair_failure(gateway: &Gateway, peer: IpAddr) {
    let Ok(mut failures) = gateway.pair_failures.lock() else {
        return;
    };
    if failures.len() >= MAX_TRACKED_PEERS {
        failures.retain(|_, state| state.last_seen.elapsed() < PEER_IDLE_RESET);
    }
    if failures.len() >= MAX_TRACKED_PEERS {
        failures.clear();
    }
    let now = Instant::now();
    let state = failures.entry(peer).or_insert(PairFailure {
        failures: 0,
        blocked_until: None,
        last_seen: now,
    });
    state.failures += 1;
    state.last_seen = now;
    if let Some(delay) = failure_delay(state.failures) {
        state.blocked_until = Some(now + delay);
    }
}

fn record_pair_success(gateway: &Gateway, peer: IpAddr) {
    if let Ok(mut failures) = gateway.pair_failures.lock() {
        failures.remove(&peer);
    }
}

fn handle_pair_request(
    mut client: TcpStream,
    peer: IpAddr,
    head: &str,
    gateway: &Gateway,
) -> std::io::Result<()> {
    let content_type = header_value(head, "content-type").unwrap_or_default();
    let is_json = content_type
        .split(';')
        .next()
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"));
    if !is_json {
        return write_response(&mut client, 415, "text/plain", b"Unsupported Media Type");
    }
    if !pair_attempt_allowed(gateway, peer) {
        return write_response(&mut client, 429, "text/plain", b"Too Many Requests");
    }
    let Ok(body) = read_body(&mut client, head, MAX_HTTP_BODY) else {
        return write_response(&mut client, 400, "text/plain", b"Bad Request");
    };
    let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    let provided = parsed
        .get("token")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    if !constant_time_eq(provided, &gateway.pair_token) {
        record_pair_failure(gateway, peer);
        return write_response(&mut client, 403, "text/plain", b"Forbidden");
    }
    record_pair_success(gateway, peer);

    let label = header_value(head, "user-agent")
        .filter(|value| !value.is_empty())
        .unwrap_or("browser")
        .to_string();
    let token = gateway.tokens.issue(&label, gateway.read_only);
    let body = format!("{{\"token\":\"{token}\"}}");
    write_json_response(&mut client, 200, body.as_bytes())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftSetRequest {
    session_id: String,
    text: String,
    seq: u64,
    #[serde(default)]
    attachments: Vec<crate::drafts::DraftAttachment>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftDeleteRequest {
    session_id: String,
}

/// Draft routes for the served pairing page. Unlike `/pair`, their bodies can
/// exceed the 8 KB handshake cap, so this route reads its own (larger) limit
/// after checking the issued client token.
fn handle_draft_request(
    client: &mut TcpStream,
    method: &str,
    path: &str,
    head: &str,
    gateway: &Gateway,
    state: &crate::drafts::DraftsState,
    data_root: &Path,
) -> std::io::Result<()> {
    let Some(token) = header_value(head, "authorization")
        .and_then(bearer_token)
        .filter(|token| gateway.tokens.contains(token))
    else {
        return write_response(client, 403, "text/plain", b"Forbidden");
    };
    if header_value(head, "origin").is_some()
        && !origin_allowed(head, &gateway.lan_ip, gateway.pair_port)
    {
        return write_response(client, 403, "text/plain", b"Forbidden");
    }

    match (method, path) {
        ("GET", "/draft/list") => match crate::drafts::list(state, data_root) {
            Ok(entries) => write_json_response(
                client,
                200,
                &serde_json::to_vec(&entries).unwrap_or_else(|_| b"[]".to_vec()),
            ),
            Err(error) => write_json_error(client, 500, &error),
        },
        ("POST", "/draft/set") => {
            if gateway.read_only || gateway.tokens.is_read_only(token) {
                return write_response(client, 403, "text/plain", b"Forbidden");
            }
            client.set_read_timeout(Some(Duration::from_secs(30)))?;
            let body = match read_body(client, head, MAX_DRAFT_BODY) {
                Ok(body) => body,
                Err(_) => return write_response(client, 413, "text/plain", b"Payload Too Large"),
            };
            let Ok(request) = serde_json::from_slice::<DraftSetRequest>(&body) else {
                return write_json_error(client, 400, "invalid draft body");
            };
            match crate::drafts::set(
                state,
                data_root,
                &request.session_id,
                &request.text,
                request.seq,
                request.attachments,
            ) {
                Ok(result) => write_json_response(
                    client,
                    200,
                    &serde_json::to_vec(&result).unwrap_or_else(|_| b"{}".to_vec()),
                ),
                Err(error) => write_json_error(client, 400, &error),
            }
        }
        ("POST", "/draft/delete") => {
            if gateway.read_only || gateway.tokens.is_read_only(token) {
                return write_response(client, 403, "text/plain", b"Forbidden");
            }
            client.set_read_timeout(Some(Duration::from_secs(30)))?;
            let body = match read_body(client, head, MAX_DRAFT_BODY) {
                Ok(body) => body,
                Err(_) => return write_response(client, 413, "text/plain", b"Payload Too Large"),
            };
            let Ok(request) = serde_json::from_slice::<DraftDeleteRequest>(&body) else {
                return write_json_error(client, 400, "invalid draft body");
            };
            match crate::drafts::delete(state, data_root, &request.session_id) {
                Ok(()) => write_json_response(client, 200, br#"{"ok":true}"#),
                Err(error) => write_json_error(client, 400, &error),
            }
        }
        _ => write_response(client, 404, "text/plain", b"Not Found"),
    }
}

fn write_json_error(stream: &mut TcpStream, status: u16, message: &str) -> std::io::Result<()> {
    let body = serde_json::json!({ "error": message });
    write_json_response(
        stream,
        status,
        &serde_json::to_vec(&body).unwrap_or_default(),
    )
}

fn read_body(stream: &mut TcpStream, head: &str, max: usize) -> std::io::Result<Vec<u8>> {
    let length = header_value(head, "content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);
    if length == 0 {
        return Ok(Vec::new());
    }
    if length > max {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "request body too large",
        ));
    }
    let mut body = vec![0u8; length];
    stream.read_exact(&mut body)?;
    Ok(body)
}

fn write_json_response(stream: &mut TcpStream, status: u16, body: &[u8]) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        status_reason(status),
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn read_head(stream: &mut TcpStream) -> std::io::Result<String> {
    const MAX_HEAD: usize = 64 * 1024;
    let mut header = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        // Peek first so bytes following the header terminator stay available
        // for the request body.
        let available = stream.peek(&mut chunk)?;
        if available == 0 {
            break;
        }
        let search_from = header.len().saturating_sub(3);
        let appended_at = header.len();
        header.extend_from_slice(&chunk[..available]);
        if let Some(position) = header[search_from..]
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
        {
            let end = search_from + position + 4;
            let consume = end - appended_at;
            let mut scratch = vec![0u8; consume];
            stream.read_exact(&mut scratch)?;
            return Ok(String::from_utf8_lossy(&header[..end]).into_owned());
        }
        stream.read_exact(&mut chunk[..available])?;
        if header.len() > MAX_HEAD {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request head too large",
            ));
        }
    }
    Ok(String::from_utf8_lossy(&header).into_owned())
}

const PAIRING_SECURITY_HEADERS: &str = concat!(
    "X-Content-Type-Options: nosniff\r\n",
    "Referrer-Policy: no-referrer\r\n",
    "X-Frame-Options: DENY\r\n",
    "Cross-Origin-Resource-Policy: same-origin\r\n",
    "Permissions-Policy: camera=(), geolocation=(), microphone=(self)\r\n",
    "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss: https://api.github.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'\r\n",
);

fn write_config_response(
    stream: &mut TcpStream,
    config: &RuntimeConfigResponse,
) -> std::io::Result<()> {
    let body = serde_json::to_vec(config).unwrap_or_else(|_| b"{}".to_vec());
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n{PAIRING_SECURITY_HEADERS}Cache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(&body)?;
    stream.flush()
}

fn write_response(
    stream: &mut TcpStream,
    status: u16,
    mime: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {mime}\r\n{PAIRING_SECURITY_HEADERS}Content-Length: {}\r\nConnection: close\r\n\r\n",
        status_reason(status),
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn status_reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        _ => "Error",
    }
}

fn query_param<'a>(target: &'a str, name: &str) -> Option<&'a str> {
    let (_, query) = target.split_once('?')?;
    for pair in query.split('&') {
        if let Some((key, value)) = pair.split_once('=') {
            if key == name {
                return Some(value);
            }
        }
    }
    None
}

fn header_value<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

fn bearer_token(value: &str) -> Option<&str> {
    let (scheme, token) = value.split_once(' ')?;
    scheme
        .eq_ignore_ascii_case("bearer")
        .then(|| token.trim())
        .filter(|token| !token.is_empty())
}

fn valid_feature_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= MAX_BRANDING_CHARS
        && key
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.'))
}

fn valid_branding_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= MAX_BRANDING_CHARS
        && !name.chars().any(char::is_control)
}

fn parse_runtime_config(text: &str) -> Option<RuntimeConfigFile> {
    let mut config: RuntimeConfigFile = serde_json::from_str(text).ok()?;
    config.features.retain(|key, _| valid_feature_key(key));
    if config.features.len() > MAX_RUNTIME_FEATURES {
        return None;
    }
    if let Some(branding) = config.branding.take() {
        let name = branding.name.trim();
        config.branding = valid_branding_name(name).then(|| RuntimeBrandingFile {
            name: name.to_string(),
        });
    }
    Some(config)
}

fn read_runtime_config(path: &Path) -> RuntimeConfigFile {
    let Ok(file) = std::fs::File::open(path) else {
        return RuntimeConfigFile::default();
    };
    let mut text = String::new();
    let mut reader = file.take(MAX_RUNTIME_CONFIG_BYTES + 1);
    if reader.read_to_string(&mut text).is_err() || text.len() as u64 > MAX_RUNTIME_CONFIG_BYTES {
        return RuntimeConfigFile::default();
    }
    parse_runtime_config(&text).unwrap_or_default()
}

fn runtime_config(gateway: &Gateway, include_workspace: bool) -> RuntimeConfigResponse {
    let config = read_runtime_config(&gateway.config_path);
    let branding = config
        .branding
        .map(|branding| branding.name)
        .unwrap_or_else(|| "Zoder".to_string());
    RuntimeConfigResponse {
        version: env!("CARGO_PKG_VERSION"),
        read_only: gateway.read_only,
        branding: RuntimeBranding { name: branding },
        features: config.features,
        workspace: include_workspace.then(|| gateway.cwd.clone()),
    }
}

fn is_websocket_upgrade(head: &str) -> bool {
    let upgrade =
        header_value(head, "upgrade").is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    let connection = header_value(head, "connection").is_some_and(|value| {
        value
            .split(',')
            .any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
    });
    upgrade && connection
}

/// Rejects cross-site WebSocket hijacking: a browser page on another origin
/// must not be able to open the paired ACP socket, even with a leaked token.
fn origin_allowed(head: &str, lan_ip: &str, pair_port: u16) -> bool {
    let Some(origin) = header_value(head, "origin") else {
        // Browsers always send Origin on WebSocket handshakes. A missing
        // header means the request did not come from the served pairing page.
        return false;
    };
    let origin = origin.trim_end_matches('/');
    let allowed = [
        format!("http://{lan_ip}:{pair_port}"),
        format!("http://127.0.0.1:{pair_port}"),
        format!("http://localhost:{pair_port}"),
    ];
    allowed
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(origin))
}

/// Browsers only ever see the pairing token; the goose token is injected
/// here so a leaked pairing link cannot be replayed against the ACP port.
fn authorize_ws_target(
    target: &str,
    tokens: &TokenStore,
    goose_token: &str,
) -> Option<(String, String)> {
    let token = decode_query_value(query_param(target, "token")?);
    if !tokens.contains(&token) {
        return None;
    }
    Some((token, format!("/acp?token={goose_token}")))
}

pub(crate) fn read_only_allows(method: &str) -> bool {
    matches!(
        method,
        "initialize"
            | "authenticate"
            | "session/list"
            | "session/load"
            | "session/export"
            | "_goose/unstable/session/export"
            | "_goose/unstable/context/report"
            | "_goose/unstable/diagnostics/get"
            | "_goose/unstable/tools/list"
            | "_goose/unstable/agent-mentions/list"
            | "_goose/unstable/dictation/config"
            | "_goose/unstable/schedules/list"
            | "_goose/unstable/schedules/sessions/list"
            | "_goose/unstable/recipes/list"
            | "_goose/unstable/recipes/decode"
            | "_goose/unstable/recipes/encode"
            | "_goose/unstable/recipes/parse"
            | "_goose/unstable/recipes/to-yaml"
            | "_goose/unstable/config/extensions/list"
            | "_goose/unstable/apps/list"
            | "_goose/unstable/apps/export"
            | "_goose/unstable/slash-commands/list"
            | "_goose/unstable/sources/list"
            | "_goose/unstable/sources/export"
    )
}

#[cfg(test)]
pub(crate) fn message_method(payload: &[u8]) -> Option<String> {
    let value: serde_json::Value = serde_json::from_slice(payload).ok()?;
    value
        .get("method")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
}

const MAX_WS_FRAME: usize = 16 * 1024 * 1024;
const MAX_WS_MESSAGE: usize = 16 * 1024 * 1024;

struct WsFrame {
    fin: bool,
    opcode: u8,
    raw: Vec<u8>,
    payload: Vec<u8>,
}

fn push_fragment(
    message: &mut Vec<u8>,
    frames: &mut Vec<Vec<u8>>,
    frame: WsFrame,
    limit: usize,
) -> std::io::Result<()> {
    if message.len().saturating_add(frame.payload.len()) > limit {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "websocket message too large",
        ));
    }
    message.extend_from_slice(&frame.payload);
    frames.push(frame.raw);
    Ok(())
}

fn read_ws_frame<R: Read>(reader: &mut R, expect_mask: bool) -> std::io::Result<Option<WsFrame>> {
    use std::io::ErrorKind;

    let mut header = [0u8; 2];
    match reader.read_exact(&mut header) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    }
    let fin = header[0] & 0x80 != 0;
    let opcode = header[0] & 0x0f;
    let masked = header[1] & 0x80 != 0;
    if masked != expect_mask {
        return Err(std::io::Error::new(
            ErrorKind::InvalidData,
            "unexpected websocket mask bit",
        ));
    }

    let mut length = (header[1] & 0x7f) as usize;
    let mut raw = vec![header[0], header[1]];
    if length == 126 {
        let mut extended = [0u8; 2];
        reader.read_exact(&mut extended)?;
        raw.extend_from_slice(&extended);
        length = u16::from_be_bytes(extended) as usize;
    } else if length == 127 {
        let mut extended = [0u8; 8];
        reader.read_exact(&mut extended)?;
        raw.extend_from_slice(&extended);
        let value = u64::from_be_bytes(extended);
        if value > MAX_WS_FRAME as u64 {
            return Err(std::io::Error::new(
                ErrorKind::InvalidData,
                "frame too large",
            ));
        }
        length = value as usize;
    }
    if length > MAX_WS_FRAME {
        return Err(std::io::Error::new(
            ErrorKind::InvalidData,
            "frame too large",
        ));
    }

    let mut mask = [0u8; 4];
    if masked {
        reader.read_exact(&mut mask)?;
        raw.extend_from_slice(&mask);
    }
    let mut payload = vec![0u8; length];
    reader.read_exact(&mut payload)?;
    raw.extend_from_slice(&payload);
    if masked {
        for (index, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[index % 4];
        }
    }

    Ok(Some(WsFrame {
        fin,
        opcode,
        raw,
        payload,
    }))
}

fn allowed_client_message(payload: &[u8]) -> bool {
    match serde_json::from_slice::<serde_json::Value>(payload) {
        Ok(value) => value
            .get("method")
            .and_then(serde_json::Value::as_str)
            .is_some_and(read_only_allows),
        Err(_) => true,
    }
}

fn read_only_error_frame(id: &serde_json::Value) -> Option<Vec<u8>> {
    let payload = serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": -32000,
            "message": "只读连接不允许该操作"
        }
    })
    .to_string();
    if payload.len() > 125 {
        return None;
    }
    let mut frame = vec![0x81, payload.len() as u8];
    frame.extend_from_slice(payload.as_bytes());
    Some(frame)
}

fn filter_client_stream(
    client: &mut TcpStream,
    upstream: &mut TcpStream,
    client_writer: &Mutex<TcpStream>,
) -> std::io::Result<()> {
    let mut message = Vec::new();
    let mut frames: Vec<Vec<u8>> = Vec::new();
    let mut in_text = false;

    while let Some(frame) = read_ws_frame(client, true)? {
        let fin = frame.fin;
        match frame.opcode {
            0x8 => {
                upstream.write_all(&frame.raw)?;
                break;
            }
            0x9 | 0xA => {
                upstream.write_all(&frame.raw)?;
                continue;
            }
            0x1 => {
                in_text = true;
                message = frame.payload.clone();
                frames = vec![frame.raw];
            }
            0x0 if in_text => {
                push_fragment(&mut message, &mut frames, frame, MAX_WS_MESSAGE)?;
            }
            _ => {
                upstream.write_all(&frame.raw)?;
                continue;
            }
        }
        if !in_text || !fin {
            continue;
        }

        in_text = false;
        if allowed_client_message(&message) {
            for raw in frames.drain(..) {
                upstream.write_all(&raw)?;
            }
        } else if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&message) {
            if value.get("method").is_some() {
                let id = value.get("id").cloned().unwrap_or(serde_json::Value::Null);
                if let Some(frame) = read_only_error_frame(&id) {
                    if let Ok(mut writer) = client_writer.lock() {
                        let _ = writer.write_all(&frame);
                        let _ = writer.flush();
                    }
                }
            }
        }
        message.clear();
        frames.clear();
    }

    upstream.flush()
}

fn proxy_websocket(
    mut client: TcpStream,
    head: &str,
    upstream_target: &str,
    client_token: &str,
    gateway: &Gateway,
) -> std::io::Result<()> {
    let acp_port = gateway.acp_port.load(std::sync::atomic::Ordering::SeqCst);
    let pair_port = gateway.pair_port;
    let mut upstream = TcpStream::connect(("127.0.0.1", acp_port))?;
    upstream.set_write_timeout(Some(Duration::from_secs(30)))?;
    upstream.set_read_timeout(Some(Duration::from_secs(10)))?;
    enable_keepalive(&upstream, 60, 10);

    let mut rewritten = String::new();
    for (index, line) in head.lines().enumerate() {
        if index == 0 {
            rewritten.push_str("GET ");
            rewritten.push_str(upstream_target);
            rewritten.push_str(" HTTP/1.1\r\n");
            continue;
        }
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("origin:") {
            rewritten.push_str(&format!("Origin: http://127.0.0.1:{pair_port}\r\n"));
        } else if lower.starts_with("host:") {
            rewritten.push_str(&format!("Host: 127.0.0.1:{acp_port}\r\n"));
        } else {
            rewritten.push_str(line);
            rewritten.push_str("\r\n");
        }
    }
    rewritten.push_str("\r\n");

    upstream.write_all(rewritten.as_bytes())?;
    upstream.flush()?;

    let response = read_head(&mut upstream)?;
    if response.is_empty() {
        return Ok(());
    }
    client.write_all(response.as_bytes())?;
    client.flush()?;

    if !response.starts_with("HTTP/1.1 101") {
        std::io::copy(&mut upstream, &mut client)?;
        return Ok(());
    }
    upstream.set_read_timeout(None)?;

    let Some(stream_id) = gateway.tokens.add_stream(client_token, client.try_clone()?) else {
        let _ = client.shutdown(Shutdown::Both);
        return Ok(());
    };

    if gateway.tokens.is_read_only(client_token) {
        let writer = Arc::new(Mutex::new(client.try_clone()?));
        let mut client_reader = client.try_clone()?;
        let mut upstream_writer = upstream.try_clone()?;
        let filter_writer = writer.clone();
        let filter_thread = thread::spawn(move || {
            let _ = filter_client_stream(&mut client_reader, &mut upstream_writer, &filter_writer);
            let _ = upstream_writer.shutdown(Shutdown::Both);
            let _ = client_reader.shutdown(Shutdown::Both);
        });

        let mut upstream_reader = upstream.try_clone()?;
        let forward_writer = writer.clone();
        let forward_thread = thread::spawn(move || {
            while let Ok(Some(frame)) = read_ws_frame(&mut upstream_reader, false) {
                let Ok(mut stream) = forward_writer.lock() else {
                    break;
                };
                if stream.write_all(&frame.raw).is_err() {
                    break;
                }
            }
        });

        let _ = filter_thread.join();
        let _ = forward_thread.join();
        gateway.tokens.remove_stream(client_token, stream_id);
        return Ok(());
    }

    let mut client_reader = client.try_clone()?;
    let mut upstream_writer = upstream.try_clone()?;
    let client_to_upstream = thread::spawn(move || {
        let _ = std::io::copy(&mut client_reader, &mut upstream_writer);
        let _ = upstream_writer.shutdown(Shutdown::Write);
    });

    let mut upstream_reader = upstream.try_clone()?;
    let mut client_writer = client.try_clone()?;
    let upstream_to_client = thread::spawn(move || {
        let _ = std::io::copy(&mut upstream_reader, &mut client_writer);
        let _ = client_writer.shutdown(Shutdown::Write);
    });

    let _ = client_to_upstream.join();
    let _ = upstream_to_client.join();
    gateway.tokens.remove_stream(client_token, stream_id);
    Ok(())
}

fn encode(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_lan_pairing_link() {
        let link = build_link("192.168.0.5", 51789, "abc123", "G:\\work", false);
        assert_eq!(
            link,
            "http://192.168.0.5:51789/#acp=ws://192.168.0.5:51789/acp&token=abc123&cwd=G%3A%5Cwork"
        );
    }

    #[test]
    fn failure_delay_grows_then_caps() {
        assert_eq!(failure_delay(4), None);
        assert_eq!(failure_delay(5), Some(Duration::from_secs(1)));
        assert_eq!(failure_delay(6), Some(Duration::from_secs(2)));
        assert_eq!(failure_delay(10), Some(Duration::from_secs(32)));
        assert_eq!(failure_delay(11), Some(Duration::from_secs(32)));
    }

    #[test]
    fn backoff_is_tracked_per_peer() {
        fn gateway() -> Gateway {
            Gateway {
                acp_port: std::sync::Arc::new(std::sync::atomic::AtomicU16::new(0)),
                pair_port: 51789,
                pair_token: "pair".to_string(),
                goose_token: "goose".to_string(),
                lan_ip: "127.0.0.1".to_string(),
                cwd: "G:\\work".to_string(),
                config_path: std::env::temp_dir().join("zoder-missing-config.json"),
                tokens: Arc::new(TokenStore::default()),
                pair_failures: Arc::new(Mutex::new(HashMap::new())),
                read_only: false,
            }
        }

        let gateway = gateway();
        let blocked: IpAddr = "192.168.0.2".parse().unwrap();
        let other: IpAddr = "192.168.0.3".parse().unwrap();
        for _ in 0..5 {
            record_pair_failure(&gateway, blocked);
        }

        assert!(!pair_attempt_allowed(&gateway, blocked));
        assert!(pair_attempt_allowed(&gateway, other));

        record_pair_success(&gateway, blocked);
        assert!(pair_attempt_allowed(&gateway, blocked));
    }

    #[test]
    fn websocket_upgrade_requires_both_headers() {
        assert!(is_websocket_upgrade(
            "GET /acp HTTP/1.1\r\nUpgrade: WebSocket\r\nConnection: keep-alive, Upgrade\r\n\r\n"
        ));
        assert!(!is_websocket_upgrade(
            "GET /acp HTTP/1.1\r\nUpgrade: WebSocket\r\n\r\n"
        ));
        assert!(!is_websocket_upgrade(
            "GET /acp HTTP/1.1\r\nConnection: Upgrade\r\n\r\n"
        ));
    }

    #[test]
    fn ws_target_requires_an_issued_client_token() {
        let tokens = TokenStore::default();
        assert_eq!(
            authorize_ws_target("/acp?token=pair", &tokens, "goose"),
            None
        );
        assert_eq!(authorize_ws_target("/acp", &tokens, "goose"), None);

        let token = tokens.issue("test", false);
        assert_eq!(
            authorize_ws_target(&format!("/acp?foo=1&token={token}"), &tokens, "goose"),
            Some((token, "/acp?token=goose".to_string()))
        );
    }

    #[test]
    fn ws_target_decodes_a_percent_encoded_token() {
        let tokens = TokenStore::default();
        let token = tokens.issue("test", false);
        let mut encoded = String::new();
        for (index, ch) in token.chars().enumerate() {
            if index == 0 {
                encoded.push_str(&format!("%{:02X}", ch as u32));
            } else {
                encoded.push(ch);
            }
        }
        assert_eq!(
            authorize_ws_target(&format!("/acp?token={encoded}"), &tokens, "goose"),
            Some((token, "/acp?token=goose".to_string()))
        );
    }

    #[test]
    fn token_store_lists_and_revokes_clients() {
        let tokens = TokenStore::default();
        let first = tokens.issue("phone", false);
        let second = tokens.issue("tablet", false);

        let clients = tokens.list();
        assert_eq!(clients.len(), 2);
        assert_eq!(clients[0].label, "phone");
        assert_eq!(clients[1].label, "tablet");
        let first_id = clients[0].id;

        assert!(tokens.contains(&first));
        assert!(tokens.revoke(first_id));
        assert!(!tokens.contains(&first));
        assert!(tokens.contains(&second));
        assert_eq!(tokens.list().len(), 1);
        assert!(!tokens.revoke(first_id));
    }

    #[test]
    fn token_store_tracks_connections() {
        let tokens = TokenStore::default();
        let token = tokens.issue("phone", false);
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let stream = TcpStream::connect(listener.local_addr().unwrap()).unwrap();

        let stream_id = tokens.add_stream(&token, stream).unwrap();
        assert_eq!(tokens.list()[0].connections, 1);

        tokens.remove_stream(&token, stream_id);
        assert_eq!(tokens.list()[0].connections, 0);
    }

    #[test]
    fn origin_validation_rejects_foreign_sites() {
        let request =
            |origin: &str| format!("GET /acp?token=pair HTTP/1.1\r\nOrigin: {origin}\r\n");

        assert!(origin_allowed(
            &request("http://192.168.0.5:51789"),
            "192.168.0.5",
            51789
        ));
        assert!(origin_allowed(
            &request("http://localhost:51789"),
            "192.168.0.5",
            51789
        ));
        assert!(!origin_allowed(
            &request("http://evil.example:51789"),
            "192.168.0.5",
            51789
        ));
        assert!(!origin_allowed(
            &request("http://192.168.0.5:4444"),
            "192.168.0.5",
            51789
        ));
        assert!(!origin_allowed(
            "GET /acp?token=pair HTTP/1.1\r\n",
            "192.168.0.5",
            51789
        ));
    }

    #[test]
    fn constant_time_comparison_matches_string_equality() {
        assert!(constant_time_eq("abc", "abc"));
        assert!(!constant_time_eq("abc", "abd"));
        assert!(!constant_time_eq("abc", "ab"));
        assert!(!constant_time_eq("", "x"));
        assert!(constant_time_eq("", ""));
    }

    #[test]
    fn read_head_leaves_the_body_in_the_stream() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let client = thread::spawn(move || {
            let mut stream = TcpStream::connect(address).unwrap();
            stream
                .write_all(b"POST /pair HTTP/1.1\r\nContent-Length: 7\r\n\r\n{\"a\":1}")
                .unwrap();
            stream.flush().unwrap();
        });

        let (mut server, _) = listener.accept().unwrap();
        let head = read_head(&mut server).unwrap();
        assert!(head.ends_with("\r\n\r\n"));
        assert_eq!(
            read_body(&mut server, &head, MAX_HTTP_BODY).unwrap(),
            b"{\"a\":1}"
        );
        client.join().unwrap();
    }

    fn draft_gateway() -> Gateway {
        Gateway {
            acp_port: Arc::new(std::sync::atomic::AtomicU16::new(0)),
            pair_port: 51789,
            pair_token: "pair".to_string(),
            goose_token: "goose".to_string(),
            lan_ip: "127.0.0.1".to_string(),
            cwd: "G:\\work".to_string(),
            config_path: std::env::temp_dir().join("zoder-missing-config.json"),
            tokens: Arc::new(TokenStore::default()),
            pair_failures: Arc::new(Mutex::new(HashMap::new())),
            read_only: false,
        }
    }

    fn draft_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-pairing-drafts-{}-{}",
            std::process::id(),
            crate::goose::generate_token()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn draft_request(
        gateway: &Gateway,
        state: &crate::drafts::DraftsState,
        root: &Path,
        request: String,
    ) -> String {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let client = thread::spawn(move || {
            let mut stream = TcpStream::connect(address).unwrap();
            // The route may answer before the body is written (for example an
            // auth rejection), so a reset here is expected.
            let _ = stream.write_all(request.as_bytes());
            let _ = stream.flush();
            let mut response = String::new();
            let _ = stream.read_to_string(&mut response);
            response
        });

        let (mut server, _) = listener.accept().unwrap();
        let head = read_head(&mut server).unwrap();
        let first = head.lines().next().unwrap_or_default();
        let mut parts = first.split_whitespace();
        let method = parts.next().unwrap_or_default();
        let target = parts.next().unwrap_or("/");
        let path = target.split('?').next().unwrap_or("/");
        handle_draft_request(&mut server, method, path, &head, gateway, state, root).unwrap();
        drop(server);
        client.join().unwrap()
    }

    #[test]
    fn draft_routes_require_an_issued_token() {
        let gateway = draft_gateway();
        let state = crate::drafts::DraftsState::default();
        let root = draft_root();
        let response = draft_request(
            &gateway,
            &state,
            &root,
            "GET /draft/list HTTP/1.1\r\n\r\n".to_string(),
        );

        assert!(response.starts_with("HTTP/1.1 403"), "{response}");
        assert!(crate::drafts::list(&state, &root).unwrap().is_empty());
    }

    #[test]
    fn draft_routes_round_trip_beyond_the_pair_body_limit() {
        let gateway = draft_gateway();
        let state = crate::drafts::DraftsState::default();
        let root = draft_root();
        let token = gateway.tokens.issue("browser", false);
        let text = "x".repeat(20_000);
        let body = serde_json::json!({
            "sessionId": "web-1",
            "text": text,
            "seq": 10,
            "attachments": [],
        })
        .to_string();
        let response = draft_request(
            &gateway,
            &state,
            &root,
            format!(
                "POST /draft/set HTTP/1.1\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            ),
        );
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        let stored = crate::drafts::list(&state, &root).unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].text.len(), 20_000);

        let response = draft_request(
            &gateway,
            &state,
            &root,
            format!("GET /draft/list HTTP/1.1\r\nAuthorization: Bearer {token}\r\n\r\n"),
        );
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        assert!(response.contains("web-1"), "{response}");

        let delete = r#"{"sessionId":"web-1"}"#;
        let response = draft_request(
            &gateway,
            &state,
            &root,
            format!(
                "POST /draft/delete HTTP/1.1\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{}",
                delete.len(),
                delete
            ),
        );
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        assert!(crate::drafts::list(&state, &root).unwrap().is_empty());
    }

    #[test]
    fn read_only_draft_tokens_cannot_write() {
        let gateway = draft_gateway();
        let state = crate::drafts::DraftsState::default();
        let root = draft_root();
        let token = gateway.tokens.issue("readonly", true);
        let body = r#"{"sessionId":"s1","text":"hello","seq":1}"#;
        let response = draft_request(
            &gateway,
            &state,
            &root,
            // The server rejects a read-only token before reading the body
            // (handle_draft_request), so sending the bytes would race its close:
            // unread data turns the close into a reset that can discard the 403.
            // Declaring Content-Length without sending the body keeps the write
            // intent and makes the rejection deterministic, like the sibling
            // unauthenticated_large_body_is_rejected_without_draining test.
            format!(
                "POST /draft/set HTTP/1.1\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n",
                body.len()
            ),
        );
        assert!(response.starts_with("HTTP/1.1 403"), "{response}");
        assert!(crate::drafts::list(&state, &root).unwrap().is_empty());

        let response = draft_request(
            &gateway,
            &state,
            &root,
            format!("GET /draft/list HTTP/1.1\r\nAuthorization: Bearer {token}\r\n\r\n"),
        );
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    }

    #[test]
    fn draft_bodies_are_capped() {
        let gateway = draft_gateway();
        let state = crate::drafts::DraftsState::default();
        let root = draft_root();
        let token = gateway.tokens.issue("browser", false);
        let response = draft_request(
            &gateway,
            &state,
            &root,
            format!(
                "POST /draft/set HTTP/1.1\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n",
                MAX_DRAFT_BODY + 1
            ),
        );

        assert!(response.starts_with("HTTP/1.1 413"), "{response}");
        assert!(crate::drafts::list(&state, &root).unwrap().is_empty());
    }

    #[test]
    fn unauthenticated_large_body_is_rejected_without_draining() {
        let gateway = draft_gateway();
        let state = crate::drafts::DraftsState::default();
        let root = draft_root();
        let started = Instant::now();
        let response = draft_request(
            &gateway,
            &state,
            &root,
            format!("POST /draft/set HTTP/1.1\r\nContent-Length: {MAX_DRAFT_BODY}\r\n\r\n"),
        );

        assert!(response.starts_with("HTTP/1.1 403"), "{response}");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "unauthenticated rejection took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn websocket_fragments_are_capped() {
        let mut message = vec![0u8; 4];
        let mut frames = Vec::new();
        let frame = WsFrame {
            fin: false,
            opcode: 0,
            raw: vec![0u8; 6],
            payload: vec![0u8; 5],
        };

        let error = push_fragment(&mut message, &mut frames, frame, 8).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
        assert_eq!(message.len(), 4);
        assert!(frames.is_empty());
    }

    #[test]
    fn pairing_state_starts_idle() {
        assert!(PairingState::new().status().is_none());
    }

    /// The gateway proxies into the bundled sidecar's port, so pairing must be
    /// refused for every external transport instead of dialing port 0.
    #[test]
    fn pairing_is_only_allowed_on_the_bundled_backend() {
        assert_eq!(ensure_pairing_backend(&ActiveBackend::Bundled), Ok(()));

        for kind in ["stdio", "websocket", "ssh"] {
            let active = ActiveBackend::External {
                id: "remote".to_string(),
                kind,
            };
            assert_eq!(
                ensure_pairing_backend(&active),
                Err("当前活动后端不是内置后端，无法开始配对".to_string()),
                "{kind} must be refused"
            );
        }
    }

    #[test]
    fn rejects_asset_paths_that_escape_the_bundle() {
        assert_eq!(safe_asset_path("/"), Some("index.html".to_string()));
        assert_eq!(
            safe_asset_path("/assets/app.js"),
            Some("assets/app.js".to_string())
        );
        assert_eq!(safe_asset_path("/../main.rs"), None);
        assert_eq!(safe_asset_path("/assets/../main.rs"), None);
        assert_eq!(safe_asset_path(r"/..\main.rs"), None);
        assert_eq!(safe_asset_path("/C:/Windows/win.ini"), None);
        assert_eq!(safe_asset_path("/C:%5CWindows"), None);
        assert_eq!(safe_asset_path("/./app.js"), None);
        assert_eq!(safe_asset_path("/app.js\0.png"), None);
        assert_eq!(safe_asset_path("/..%2FREADME.md"), None);
        assert_eq!(safe_asset_path("/%2e%2e/README.md"), None);
        assert_eq!(safe_asset_path("/C:%5CWindows"), None);
    }

    #[test]
    fn responses_carry_security_headers() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let client = thread::spawn(move || {
            let mut stream = TcpStream::connect(address).unwrap();
            let mut response = String::new();
            let _ = stream.read_to_string(&mut response);
            response
        });

        let (mut server, _) = listener.accept().unwrap();
        write_response(&mut server, 200, "text/html", b"<html></html>").unwrap();
        drop(server);

        let response = client.join().unwrap();
        assert!(response.contains("X-Content-Type-Options: nosniff"));
        assert!(response.contains("Referrer-Policy: no-referrer"));
        assert!(response.contains("X-Frame-Options: DENY"));
        assert!(response.contains("Cross-Origin-Resource-Policy: same-origin"));
        assert!(response.contains("microphone=(self)"));
        assert!(response.contains("Content-Security-Policy:"));
        assert!(response.contains("frame-ancestors 'none'"));
    }

    fn runtime_gateway() -> Gateway {
        Gateway {
            acp_port: Arc::new(std::sync::atomic::AtomicU16::new(0)),
            pair_port: 51789,
            pair_token: "pair".to_string(),
            goose_token: "goose".to_string(),
            lan_ip: "127.0.0.1".to_string(),
            cwd: "G:\\work".to_string(),
            config_path: std::env::temp_dir().join(format!(
                "zoder-runtime-config-{}.json",
                crate::goose::generate_token()
            )),
            tokens: Arc::new(TokenStore::default()),
            pair_failures: Arc::new(Mutex::new(HashMap::new())),
            read_only: false,
        }
    }

    #[test]
    fn runtime_config_hides_workspace_without_a_client_token() {
        let gateway = runtime_gateway();
        let public = serde_json::to_value(runtime_config(&gateway, false)).unwrap();
        assert_eq!(public["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(public["readOnly"], false);
        assert_eq!(public["branding"]["name"], "Zoder");
        assert_eq!(public["features"], serde_json::json!({}));
        assert!(public.get("workspace").is_none());

        let private = serde_json::to_value(runtime_config(&gateway, true)).unwrap();
        assert_eq!(private["workspace"], "G:\\work");
    }

    #[test]
    fn runtime_config_reads_features_and_branding_from_the_optional_file() {
        let gateway = runtime_gateway();
        std::fs::write(
            &gateway.config_path,
            r#"{"branding":{"name":"  Team Zoder  "},"features":{"Preview":false,"bad key":true}}"#,
        )
        .unwrap();

        let config = runtime_config(&gateway, false);
        assert_eq!(config.branding.name, "Team Zoder");
        assert_eq!(config.features.get("Preview"), Some(&false));
        assert!(!config.features.contains_key("bad key"));

        std::fs::write(
            &gateway.config_path,
            r#"{"branding":{"name":"Renamed"},"features":{"Preview":true}}"#,
        )
        .unwrap();
        let updated = runtime_config(&gateway, false);
        assert_eq!(updated.branding.name, "Renamed");
        assert_eq!(updated.features.get("Preview"), Some(&true));

        std::fs::remove_file(&gateway.config_path).unwrap();
    }

    #[test]
    fn runtime_config_ignores_an_invalid_branding_name() {
        let config = parse_runtime_config(r#"{"branding":{"name":"   "}}"#).unwrap();
        assert!(config.branding.is_none());
    }

    #[test]
    fn runtime_config_response_is_not_cached() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let client = thread::spawn(move || {
            let mut stream = TcpStream::connect(address).unwrap();
            let mut response = String::new();
            let _ = stream.read_to_string(&mut response);
            response
        });

        let (mut server, _) = listener.accept().unwrap();
        write_config_response(&mut server, &runtime_config(&runtime_gateway(), false)).unwrap();
        drop(server);

        let response = client.join().unwrap();
        assert!(response.contains("Content-Type: application/json"));
        assert!(response.contains("Cache-Control: no-store"));
        assert!(response.contains("X-Content-Type-Options: nosniff"));
    }
}

#[cfg(test)]
mod read_only_tests {
    use super::*;

    #[test]
    fn read_only_link_carries_the_flag() {
        let read_only = build_link("192.168.0.5", 51789, "abc123", "G:\\work", true);
        assert!(read_only.contains("readonly=1"));
        let writable = build_link("192.168.0.5", 51789, "abc123", "G:\\work", false);
        assert!(!writable.contains("readonly=1"));
    }

    #[test]
    fn read_only_allows_read_methods_and_blocks_mutations() {
        for method in [
            "initialize",
            "session/list",
            "session/load",
            "_goose/unstable/context/report",
            "_goose/unstable/diagnostics/get",
            "_goose/unstable/tools/list",
            "_goose/unstable/session/export",
        ] {
            assert!(read_only_allows(method), "{method} should be allowed");
        }
        for method in [
            "session/prompt",
            "session/cancel",
            "session/new",
            "session/set_mode",
            "session/set_config_option",
            "_goose/unstable/session/steer",
            "_goose/unstable/schedules/run-now",
            "_goose/unstable/tools/permissions/set",
            "_goose/unstable/config/extensions/set-enabled",
        ] {
            assert!(!read_only_allows(method), "{method} should be blocked");
        }
    }

    fn masked_text_frame(text: &str) -> Vec<u8> {
        let payload = text.as_bytes();
        let mask = [1u8, 2, 3, 4];
        let mut frame = vec![0x81, 0x80 | payload.len() as u8];
        frame.extend_from_slice(&mask);
        for (index, byte) in payload.iter().enumerate() {
            frame.push(byte ^ mask[index % 4]);
        }
        frame
    }

    #[test]
    fn reads_masked_client_frames() {
        let text = br#"{"jsonrpc":"2.0","id":1,"method":"session/list"}"#;
        let mut reader =
            std::io::Cursor::new(masked_text_frame(std::str::from_utf8(text).unwrap()));
        let frame = read_ws_frame(&mut reader, true).unwrap().unwrap();
        assert!(frame.fin);
        assert_eq!(frame.opcode, 0x1);
        assert_eq!(frame.payload, text);
        assert_eq!(
            message_method(&frame.payload).as_deref(),
            Some("session/list")
        );
    }

    #[test]
    fn extracts_methods_from_client_messages() {
        assert_eq!(
            message_method(br#"{"jsonrpc":"2.0","id":1,"method":"session/list"}"#).as_deref(),
            Some("session/list")
        );
        assert_eq!(
            message_method(br#"{"jsonrpc":"2.0","id":1,"result":{}}"#),
            None
        );
        assert_eq!(message_method(b"not json"), None);
    }
}
