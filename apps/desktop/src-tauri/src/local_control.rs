use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_HEADER: usize = 16 * 1024;
const MAX_BODY: usize = 1024 * 1024;
const MAX_CONNECTIONS: usize = 16;
const UI_TIMEOUT: Duration = Duration::from_secs(30);
const DISCOVERY_FILE: &str = "local-control.json";
const TOKEN_FILE: &str = "local-control.token";
const MAX_TOKEN_FILE_BYTES: usize = 4 * 1024;
const MAX_DISCOVERY_FILE_BYTES: usize = 64 * 1024;
const VERSION: &str = env!("CARGO_PKG_VERSION");
const EVENT_CAPACITY: usize = 2000;
const EVENT_SCHEMA: u32 = 1;
const MAX_EVENT_DATA_BYTES: usize = 4096;
const EVENT_KINDS: [&str; 5] = ["turn.start", "turn.end", "tool.start", "tool.end", "error"];

#[derive(Debug, Clone, PartialEq)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RpcFault {
    pub code: i64,
    pub message: String,
}

impl RpcFault {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MethodSpec {
    pub name: &'static str,
    pub group: &'static str,
    pub read_only: bool,
    pub destructive: bool,
    pub description: &'static str,
}

pub const METHODS: [MethodSpec; 8] = [
    MethodSpec {
        name: "app.version",
        group: "app",
        read_only: true,
        destructive: false,
        description: "Return the running application version.",
    },
    MethodSpec {
        name: "local-control.capabilities",
        group: "app",
        read_only: true,
        destructive: false,
        description: "Return the local-control mode and method catalogue.",
    },
    MethodSpec {
        name: "events.poll",
        group: "events",
        read_only: true,
        destructive: false,
        description: "Poll sequenced turn/tool events after a sequence number.",
    },
    MethodSpec {
        name: "session.list",
        group: "sessions",
        read_only: true,
        destructive: false,
        description: "List known sessions.",
    },
    MethodSpec {
        name: "session.open",
        group: "sessions",
        read_only: false,
        destructive: false,
        description: "Select a session in the desktop window.",
    },
    MethodSpec {
        name: "prompt.send",
        group: "prompts",
        read_only: false,
        destructive: true,
        description: "Send a prompt to the agent.",
    },
    MethodSpec {
        name: "permission.answer",
        group: "permissions",
        read_only: false,
        destructive: true,
        description: "Answer a pending permission request.",
    },
    MethodSpec {
        name: "schedule.run",
        group: "schedules",
        read_only: false,
        destructive: true,
        description: "Run a scheduled prompt immediately.",
    },
];

fn method_spec(name: &str) -> Option<&'static MethodSpec> {
    METHODS.iter().find(|spec| spec.name == name)
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalControlMode {
    pub read_only: bool,
    #[serde(default)]
    pub groups: Vec<String>,
}

fn normalize_groups(groups: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let Some(groups) = groups else {
        return Ok(Vec::new());
    };
    let known: Vec<&str> = METHODS
        .iter()
        .map(|spec| spec.group)
        .filter(|group| *group != "app")
        .collect();
    let mut normalized = Vec::new();
    for group in groups {
        let group = group.trim().to_ascii_lowercase();
        if group.is_empty() {
            continue;
        }
        if !known.contains(&group.as_str()) {
            return Err(format!("未知的能力分组：{group}"));
        }
        if !normalized.contains(&group) {
            normalized.push(group);
        }
    }
    Ok(normalized)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventRecord {
    pub seq: u64,
    pub schema: u32,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub at: u64,
    #[serde(skip_serializing_if = "Value::is_null")]
    pub data: Value,
}

struct EventLog {
    capacity: usize,
    next_seq: u64,
    events: VecDeque<EventRecord>,
}

impl Default for EventLog {
    fn default() -> Self {
        Self {
            capacity: EVENT_CAPACITY,
            next_seq: 0,
            events: VecDeque::new(),
        }
    }
}

impl EventLog {
    #[cfg(test)]
    fn with_capacity(capacity: usize) -> Self {
        Self {
            capacity,
            ..Self::default()
        }
    }

    fn push(
        &mut self,
        kind: &str,
        session_id: Option<String>,
        data: Value,
    ) -> Result<EventRecord, String> {
        if !EVENT_KINDS.contains(&kind) {
            return Err(format!("未知事件类型：{kind}"));
        }
        self.next_seq += 1;
        let event = EventRecord {
            seq: self.next_seq,
            schema: EVENT_SCHEMA,
            kind: kind.to_string(),
            session_id,
            at: now_ms(),
            data,
        };
        self.events.push_back(event.clone());
        while self.events.len() > self.capacity {
            self.events.pop_front();
        }
        Ok(event)
    }

    fn poll(&self, params: &Value) -> Value {
        let current = self.next_seq;
        let Some(after) = params.get("after").and_then(Value::as_u64) else {
            return json!({
                "schema": EVENT_SCHEMA,
                "seq": current,
                "events": [],
                "resync": false,
            });
        };
        let session = params
            .get("session")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty());
        let limit = params
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(200)
            .clamp(1, 1000) as usize;
        if after > current {
            return json!({
                "schema": EVENT_SCHEMA,
                "seq": current,
                "events": [],
                "resync": true,
            });
        }
        let oldest = self
            .events
            .front()
            .map(|event| event.seq)
            .unwrap_or(current + 1);
        if after + 1 < oldest && after < current {
            return json!({
                "schema": EVENT_SCHEMA,
                "seq": current,
                "events": [],
                "resync": true,
            });
        }
        let events: Vec<&EventRecord> = self
            .events
            .iter()
            .filter(|event| event.seq > after)
            .filter(|event| {
                session.is_none_or(|session| event.session_id.as_deref() == Some(session))
            })
            .take(limit)
            .collect();
        json!({
            "schema": EVENT_SCHEMA,
            "seq": current,
            "events": events,
            "resync": false,
        })
    }
}

fn redact_value(value: Value) -> Value {
    match value {
        Value::String(text) => Value::String(crate::redaction::redact(&text)),
        Value::Array(items) => Value::Array(items.into_iter().map(redact_value).collect()),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(key, value)| (key, redact_value(value)))
                .collect(),
        ),
        other => other,
    }
}

fn prepare_event_data(data: Value) -> Result<Value, String> {
    let data = redact_value(data);
    let size = serde_json::to_vec(&data)
        .map(|bytes| bytes.len())
        .unwrap_or(usize::MAX);
    if size > MAX_EVENT_DATA_BYTES {
        return Err("事件数据过大".to_string());
    }
    Ok(data)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalControlStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub read_only: bool,
    pub groups: Vec<String>,
}

struct ServerHandle {
    port: u16,
    instance_id: String,
    stop: Arc<AtomicBool>,
    mode: LocalControlMode,
}

type PendingMap = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value, RpcFault>>>>>;

#[derive(Default)]
pub struct LocalControlState {
    server: Mutex<Option<ServerHandle>>,
    pending: PendingMap,
    next_id: Arc<AtomicU64>,
    events: Arc<Mutex<EventLog>>,
}

impl LocalControlState {
    pub fn port(&self) -> Option<u16> {
        self.server
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|handle| handle.port))
    }
}

pub fn token_matches(expected: &str, provided: &str) -> bool {
    if expected.is_empty() || expected.len() != provided.len() {
        return false;
    }
    let mut difference = 0u8;
    for (left, right) in expected.bytes().zip(provided.bytes()) {
        difference |= left ^ right;
    }
    difference == 0
}

fn parse_parts(header_text: &str, body: &[u8]) -> Result<HttpRequest, String> {
    let mut lines = header_text.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| "missing request line".to_string())?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| "missing method".to_string())?
        .to_string();
    if method != "POST" {
        return Err(format!("unsupported method: {method}"));
    }
    let path = parts
        .next()
        .ok_or_else(|| "missing path".to_string())?
        .to_string();
    let version = parts.next().ok_or_else(|| "missing version".to_string())?;
    if !version.starts_with("HTTP/1.") || parts.next().is_some() {
        return Err("malformed request line".to_string());
    }

    let mut headers = Vec::new();
    let mut content_length = None;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let (name, value) = line
            .split_once(':')
            .ok_or_else(|| "malformed header".to_string())?;
        let name = name.trim().to_ascii_lowercase();
        if name.is_empty() {
            return Err("empty header name".to_string());
        }
        let value = value.trim().to_string();
        if name == "content-length" {
            content_length = Some(
                value
                    .parse::<usize>()
                    .map_err(|_| "invalid content-length".to_string())?,
            );
        }
        headers.push((name, value));
    }

    let length = content_length.ok_or_else(|| "missing content-length".to_string())?;
    if length > MAX_BODY {
        return Err("body too large".to_string());
    }
    if body.len() < length {
        return Err("incomplete body".to_string());
    }
    let body = std::str::from_utf8(&body[..length])
        .map_err(|_| "body is not utf-8".to_string())?
        .trim_end()
        .to_string();

    Ok(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

#[cfg(test)]
pub fn parse_http_request(raw: &str) -> Result<HttpRequest, String> {
    let end = raw
        .find("\r\n\r\n")
        .ok_or_else(|| "missing header separator".to_string())?;
    if end > MAX_HEADER {
        return Err("headers too large".to_string());
    }
    parse_parts(&raw[..end], &raw.as_bytes()[end + 4..])
}

fn read_http_request(stream: &mut TcpStream) -> Result<HttpRequest, String> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    let end = loop {
        if let Some(position) = crate::local_http::find_header_end(&buffer) {
            break position;
        }
        if buffer.len() > MAX_HEADER {
            return Err("headers too large".to_string());
        }
        let read = stream
            .read(&mut chunk)
            .map_err(|error| format!("read failed: {error}"))?;
        if read == 0 {
            return Err("connection closed before headers".to_string());
        }
        buffer.extend_from_slice(&chunk[..read]);
    };

    let header_text = String::from_utf8_lossy(&buffer[..end]).to_string();
    let length = {
        let probe = parse_parts(&header_text, &[]);
        match probe {
            Ok(request) => request.body.len(),
            Err(error) if error == "incomplete body" => header_text
                .split("\r\n")
                .skip(1)
                .filter_map(|line| line.split_once(':'))
                .find(|(name, _)| name.trim().eq_ignore_ascii_case("content-length"))
                .and_then(|(_, value)| value.trim().parse::<usize>().ok())
                .ok_or_else(|| "missing content-length".to_string())?,
            Err(error) => return Err(error),
        }
    };
    if length > MAX_BODY {
        return Err("body too large".to_string());
    }

    let mut body = buffer[end + 4..].to_vec();
    while body.len() < length {
        let read = stream
            .read(&mut chunk)
            .map_err(|error| format!("read failed: {error}"))?;
        if read == 0 {
            return Err("connection closed before body".to_string());
        }
        body.extend_from_slice(&chunk[..read]);
        if body.len() > MAX_BODY {
            return Err("body too large".to_string());
        }
    }
    parse_parts(&header_text, &body)
}

pub fn authorize(request: &HttpRequest, token: &str) -> Result<(), (u16, &'static str)> {
    if request.path != "/rpc" {
        return Err((404, "not found"));
    }
    if request
        .headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("origin"))
    {
        return Err((403, "forbidden"));
    }
    let provided = request
        .headers
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("authorization"))
        .and_then(|(_, value)| {
            value
                .strip_prefix("Bearer ")
                .or_else(|| value.strip_prefix("bearer "))
        });
    match provided {
        Some(provided) if token_matches(token, provided.trim()) => Ok(()),
        _ => Err((401, "unauthorized")),
    }
}

pub fn discovery_json(port: u16, instance_id: &str, version: &str) -> Value {
    json!({
        "port": port,
        "instanceId": instance_id,
        "version": version,
    })
}

fn read_small_text(path: &Path, limit: usize) -> Option<String> {
    match crate::fsutil::read_capped(path, limit) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => String::from_utf8(bytes).ok(),
        _ => None,
    }
}

fn load_or_create_token(root: &Path) -> Result<String, String> {
    let path = root.join(TOKEN_FILE);
    if let Some(existing) = read_small_text(&path, MAX_TOKEN_FILE_BYTES) {
        let token = existing.trim();
        if token.len() >= 32 {
            return Ok(token.to_string());
        }
    }
    let token = crate::goose::generate_token();
    std::fs::write(&path, &token).map_err(|error| error.to_string())?;
    Ok(token)
}

fn write_discovery(root: &Path, port: u16, instance_id: &str) -> Result<(), String> {
    let payload = discovery_json(port, instance_id, VERSION);
    let text = serde_json::to_string_pretty(&payload).map_err(|error| error.to_string())?;
    std::fs::write(root.join(DISCOVERY_FILE), text).map_err(|error| error.to_string())
}

fn remove_discovery(root: &Path, instance_id: &str) {
    let path = root.join(DISCOVERY_FILE);
    let ours = read_small_text(&path, MAX_DISCOVERY_FILE_BYTES)
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value["instanceId"].as_str().map(str::to_string))
        .is_some_and(|value| value == instance_id);
    if ours {
        let _ = std::fs::remove_file(path);
    }
}

#[derive(Debug, Deserialize)]
pub struct RpcRequest {
    pub id: Value,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

pub fn parse_rpc_request(body: &str) -> Result<RpcRequest, String> {
    let value: Value = serde_json::from_str(body).map_err(|error| error.to_string())?;
    let object = value
        .as_object()
        .ok_or_else(|| "request must be an object".to_string())?;
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Err("jsonrpc must be 2.0".to_string());
    }
    let id = object
        .get("id")
        .cloned()
        .ok_or_else(|| "missing id".to_string())?;
    let method = object
        .get("method")
        .and_then(Value::as_str)
        .filter(|method| !method.is_empty())
        .ok_or_else(|| "missing method".to_string())?
        .to_string();
    let params = object.get("params").cloned().unwrap_or(Value::Null);
    if !params.is_null() && !params.is_object() && !params.is_array() {
        return Err("params must be an object, array or null".to_string());
    }
    Ok(RpcRequest { id, method, params })
}

#[cfg(test)]
pub fn dispatch_method<F>(
    method: &str,
    params: Value,
    version: &str,
    mode: &LocalControlMode,
    next_request_id: impl FnOnce(Value) -> u64,
    forward: F,
) -> Result<Value, RpcFault>
where
    F: FnOnce(u64, &str, Value) -> Result<Value, RpcFault>,
{
    dispatch_method_with_events(
        method,
        params,
        version,
        mode,
        None,
        next_request_id,
        forward,
    )
}

fn dispatch_method_with_events<F>(
    method: &str,
    params: Value,
    version: &str,
    mode: &LocalControlMode,
    events: Option<&Mutex<EventLog>>,
    next_request_id: impl FnOnce(Value) -> u64,
    forward: F,
) -> Result<Value, RpcFault>
where
    F: FnOnce(u64, &str, Value) -> Result<Value, RpcFault>,
{
    let Some(spec) = method_spec(method) else {
        return Err(RpcFault::new(-32601, format!("unknown method: {method}")));
    };
    if mode.read_only && !spec.read_only {
        return Err(RpcFault::new(
            -32001,
            format!("read-only mode: method {method} is not allowed"),
        ));
    }
    if !mode.groups.is_empty()
        && spec.group != "app"
        && !mode.groups.iter().any(|group| group == spec.group)
    {
        return Err(RpcFault::new(
            -32002,
            format!("group {} is disabled", spec.group),
        ));
    }
    if method == "app.version" {
        return Ok(json!({ "version": version }));
    }
    if method == "local-control.capabilities" {
        return Ok(json!({
            "version": version,
            "readOnly": mode.read_only,
            "groups": mode.groups,
            "methods": METHODS,
        }));
    }
    if method == "events.poll" {
        let Some(events) = events else {
            return Err(RpcFault::new(-32000, "event log unavailable"));
        };
        let log = events
            .lock()
            .map_err(|_| RpcFault::new(-32000, "event log unavailable"))?;
        return Ok(log.poll(&params));
    }
    let request_id = next_request_id(json!({
        "method": method,
        "params": params,
    }));
    forward(request_id, method, params)
}

fn response_body(id: &Value, outcome: Result<Value, RpcFault>) -> String {
    match outcome {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": error.code, "message": error.message },
        }),
    }
    .to_string()
}

fn write_response(stream: &mut TcpStream, status: u16, reason: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn handle_connection(
    mut stream: TcpStream,
    token: &str,
    app: AppHandle,
    pending: PendingMap,
    next_id: Arc<AtomicU64>,
    mode: LocalControlMode,
    events: Arc<Mutex<EventLog>>,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(UI_TIMEOUT + Duration::from_secs(5)));

    let request = match read_http_request(&mut stream) {
        Ok(request) => request,
        Err(error) => {
            write_response(
                &mut stream,
                400,
                "Bad Request",
                &json!({ "error": error }).to_string(),
            );
            return;
        }
    };

    if let Err((status, reason)) = authorize(&request, token) {
        write_response(
            &mut stream,
            status,
            reason,
            &json!({ "error": reason }).to_string(),
        );
        return;
    }

    crate::log_debug!("local-control", "request body {} bytes", request.body.len());

    let rpc = match parse_rpc_request(&request.body) {
        Ok(rpc) => rpc,
        Err(error) => {
            let body = response_body(&Value::Null, Err(RpcFault::new(-32700, error)));
            write_response(&mut stream, 200, "OK", &body);
            return;
        }
    };

    let outcome = dispatch_method_with_events(
        &rpc.method,
        rpc.params,
        VERSION,
        &mode,
        Some(&events),
        |_| next_id.fetch_add(1, Ordering::SeqCst),
        |request_id, method, params| {
            let (sender, receiver) = mpsc::channel();
            if let Ok(mut map) = pending.lock() {
                map.insert(request_id, sender);
            } else {
                return Err(RpcFault::new(-32000, "request bridge unavailable"));
            }
            let payload = json!({
                "requestId": request_id,
                "method": method,
                "params": params,
            });
            if let Err(error) = app.emit("local-control-request", payload) {
                if let Ok(mut map) = pending.lock() {
                    map.remove(&request_id);
                }
                return Err(RpcFault::new(-32000, format!("emit failed: {error}")));
            }
            let result = receiver.recv_timeout(UI_TIMEOUT);
            if let Ok(mut map) = pending.lock() {
                map.remove(&request_id);
            }
            match result {
                Ok(Ok(value)) => Ok(value),
                Ok(Err(fault)) => Err(fault),
                Err(_) => Err(RpcFault::new(-32000, "UI did not answer in time")),
            }
        },
    );

    crate::log_info!(
        "local-control",
        "{} {} (read_only={}, groups={:?})",
        rpc.method,
        if outcome.is_ok() { "ok" } else { "error" },
        mode.read_only,
        mode.groups
    );
    let body = response_body(&rpc.id, outcome);
    write_response(&mut stream, 200, "OK", &body);
}

#[allow(clippy::too_many_arguments)]
fn accept_loop(
    listener: TcpListener,
    token: String,
    app: AppHandle,
    pending: PendingMap,
    next_id: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    mode: LocalControlMode,
    events: Arc<Mutex<EventLog>>,
) {
    let connections = Arc::new(AtomicUsize::new(0));
    for incoming in listener.incoming() {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let Ok(stream) = incoming else {
            continue;
        };
        if connections.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            connections.fetch_sub(1, Ordering::SeqCst);
            let mut stream = stream;
            write_response(
                &mut stream,
                503,
                "Service Unavailable",
                "{\"error\":\"busy\"}",
            );
            continue;
        }
        let token = token.clone();
        let app = app.clone();
        let pending = pending.clone();
        let next_id = next_id.clone();
        let connections = connections.clone();
        let mode = mode.clone();
        let events = events.clone();
        std::thread::spawn(move || {
            handle_connection(stream, &token, app, pending, next_id, mode, events);
            connections.fetch_sub(1, Ordering::SeqCst);
        });
    }
}

fn status(state: &LocalControlState) -> LocalControlStatus {
    let server = state.server.lock().ok();
    let handle = server.as_ref().and_then(|guard| guard.as_ref());
    LocalControlStatus {
        running: handle.is_some(),
        port: handle.map(|handle| handle.port),
        read_only: handle.map(|handle| handle.mode.read_only).unwrap_or(false),
        groups: handle
            .map(|handle| handle.mode.groups.clone())
            .unwrap_or_default(),
    }
}

#[tauri::command]
pub fn start_local_control(
    app: AppHandle,
    read_only: Option<bool>,
    groups: Option<Vec<String>>,
) -> Result<LocalControlStatus, String> {
    crate::features::require(crate::features::LOCAL_CONTROL)?;
    let state = app.state::<LocalControlState>();
    let mut guard = state.server.lock().map_err(|error| error.to_string())?;
    if let Some(server) = guard.as_ref() {
        return Ok(LocalControlStatus {
            running: true,
            port: Some(server.port),
            read_only: server.mode.read_only,
            groups: server.mode.groups.clone(),
        });
    }
    let mode = LocalControlMode {
        read_only: read_only.unwrap_or(false),
        groups: normalize_groups(groups)?,
    };
    let root = crate::data_root()?;
    let token = load_or_create_token(&root)?;
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("无法监听本地控制端口：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let instance_id = crate::goose::generate_token();
    write_discovery(&root, port, &instance_id)?;
    let stop = Arc::new(AtomicBool::new(false));
    let pending = state.pending.clone();
    let next_id = state.next_id.clone();
    let events = state.events.clone();
    let app_handle = app.clone();
    let thread_stop = stop.clone();
    let thread_mode = mode.clone();
    std::thread::spawn(move || {
        accept_loop(
            listener,
            token,
            app_handle,
            pending,
            next_id,
            thread_stop,
            thread_mode,
            events,
        )
    });
    *guard = Some(ServerHandle {
        port,
        instance_id,
        stop,
        mode: mode.clone(),
    });
    Ok(LocalControlStatus {
        running: true,
        port: Some(port),
        read_only: mode.read_only,
        groups: mode.groups,
    })
}

#[tauri::command]
pub fn stop_local_control(app: AppHandle) -> Result<LocalControlStatus, String> {
    let state = app.state::<LocalControlState>();
    let mut guard = state.server.lock().map_err(|error| error.to_string())?;
    if let Some(server) = guard.take() {
        server.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", server.port));
        if let Ok(root) = crate::data_root() {
            remove_discovery(&root, &server.instance_id);
        }
    }
    drop(guard);
    Ok(status(&state))
}

#[tauri::command]
pub fn local_control_status(app: AppHandle) -> LocalControlStatus {
    status(&app.state::<LocalControlState>())
}

#[tauri::command]
pub fn local_control_respond(
    state: State<'_, LocalControlState>,
    request_id: u64,
    result: Option<Value>,
    error: Option<String>,
    error_code: Option<i64>,
) -> Result<(), String> {
    let sender = state
        .pending
        .lock()
        .map_err(|error| error.to_string())?
        .remove(&request_id)
        .ok_or_else(|| "unknown request".to_string())?;
    let outcome = match (result, error) {
        (_, Some(message)) => Err(RpcFault::new(error_code.unwrap_or(-32000), message)),
        (Some(value), None) => Ok(value),
        (None, None) => Ok(Value::Null),
    };
    sender.send(outcome).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn local_control_publish(
    state: State<'_, LocalControlState>,
    session_id: Option<String>,
    kind: String,
    data: Option<Value>,
) -> Result<(), String> {
    let data = prepare_event_data(data.unwrap_or(Value::Null))?;
    let mut log = state.events.lock().map_err(|error| error.to_string())?;
    log.push(&kind, session_id, data)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_tokens_without_prefix_shortcuts() {
        assert!(token_matches("abc123", "abc123"));
        assert!(!token_matches("abc123", "abc124"));
        assert!(!token_matches("abc123", "abc12"));
        assert!(!token_matches("abc123", ""));
        assert!(!token_matches("", ""));
    }

    #[test]
    fn parses_a_post_request_with_a_body() {
        let raw = "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer abc\r\nContent-Length: 9\r\n\r\n{\"a\":1}  ";
        let request = parse_http_request(raw).unwrap();
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/rpc");
        assert_eq!(request.body, "{\"a\":1}");
        assert_eq!(
            request
                .headers
                .iter()
                .find(|(name, _)| name == "authorization")
                .map(|(_, value)| value.as_str()),
            Some("Bearer abc")
        );
    }

    #[test]
    fn rejects_malformed_requests() {
        assert!(parse_http_request("").is_err());
        assert!(parse_http_request("GET /rpc HTTP/1.1\r\n\r\n").is_err());
        assert!(parse_http_request("POST /rpc HTTP/1.1\r\n\r\n{}").is_err());
        assert!(parse_http_request("POST /rpc HTTP/1.1\r\nContent-Length: 99\r\n\r\n{}").is_err());
        assert!(parse_http_request("POST /rpc HTTP/1.1\r\nContent-Length: abc\r\n\r\n{}").is_err());
    }

    #[test]
    fn rejects_browser_and_unauthenticated_requests() {
        let token = "secret";
        let mut request = HttpRequest {
            method: "POST".into(),
            path: "/rpc".into(),
            headers: vec![("authorization".into(), "Bearer secret".into())],
            body: "{}".into(),
        };
        assert_eq!(authorize(&request, token), Ok(()));

        request.path = "/other".into();
        assert_eq!(authorize(&request, token), Err((404, "not found")));

        request.path = "/rpc".into();
        request.headers = vec![("authorization".into(), "Bearer nope".into())];
        assert_eq!(authorize(&request, token), Err((401, "unauthorized")));

        request.headers = vec![
            ("authorization".into(), "Bearer secret".into()),
            ("origin".into(), "https://evil.example".into()),
        ];
        assert_eq!(authorize(&request, token), Err((403, "forbidden")));
    }

    #[test]
    fn discovery_file_never_contains_the_token() {
        let payload = discovery_json(4242, "instance-1", "0.1.0");
        assert_eq!(
            payload,
            json!({"port": 4242, "instanceId": "instance-1", "version": "0.1.0"})
        );
        assert!(!payload.to_string().contains("token"));
    }

    #[test]
    fn answers_app_version_without_the_ui() {
        let mode = LocalControlMode::default();
        let value = dispatch_method(
            "app.version",
            Value::Null,
            "0.1.0",
            &mode,
            |_| 1,
            |_, _, _| panic!("app.version must not reach the UI"),
        )
        .unwrap();
        assert_eq!(value, json!({"version": "0.1.0"}));
    }

    #[test]
    fn forwards_ui_methods_with_their_request_id() {
        let mode = LocalControlMode::default();
        let value = dispatch_method(
            "session.list",
            Value::Null,
            "0.1.0",
            &mode,
            |payload| {
                assert_eq!(payload["method"], "session.list");
                assert_eq!(payload["params"], Value::Null);
                7
            },
            |request_id, method, params| {
                assert_eq!(request_id, 7);
                assert_eq!(method, "session.list");
                assert_eq!(params, Value::Null);
                Ok(json!([]))
            },
        )
        .unwrap();
        assert_eq!(value, json!([]));
    }

    #[test]
    fn rejects_unknown_methods() {
        let mode = LocalControlMode::default();
        let fault = dispatch_method(
            "nope",
            Value::Null,
            "0.1.0",
            &mode,
            |_| 1,
            |_, _, _| panic!("unknown method must not reach the UI"),
        )
        .unwrap_err();
        assert_eq!(fault.code, -32601);
    }

    #[test]
    fn read_only_allows_listing_but_rejects_writes() {
        let mode = LocalControlMode {
            read_only: true,
            ..Default::default()
        };
        let list = dispatch_method(
            "session.list",
            Value::Null,
            "0.1.0",
            &mode,
            |_| 1,
            |_, _, _| Ok(json!([])),
        );
        assert!(list.is_ok());

        let fault = dispatch_method(
            "prompt.send",
            json!({ "text": "hello" }),
            "0.1.0",
            &mode,
            |_| 1,
            |_, _, _| panic!("read-only writes must not reach the UI"),
        )
        .unwrap_err();
        assert_eq!(fault.code, -32001);
        assert!(fault.message.contains("read-only"));
    }

    #[test]
    fn groups_restrict_methods_but_keep_app_methods() {
        let mode = LocalControlMode {
            groups: vec!["sessions".into()],
            ..Default::default()
        };
        assert!(dispatch_method(
            "session.list",
            Value::Null,
            "0.1.0",
            &mode,
            |_| 1,
            |_, _, _| Ok(json!([])),
        )
        .is_ok());

        let fault = dispatch_method(
            "prompt.send",
            json!({ "text": "hello" }),
            "0.1.0",
            &mode,
            |_| 1,
            |_, _, _| panic!("disabled groups must not reach the UI"),
        )
        .unwrap_err();
        assert_eq!(fault.code, -32002);
        assert!(fault.message.contains("prompts"));

        assert!(dispatch_method(
            "app.version",
            Value::Null,
            "0.1.0",
            &mode,
            |_| 1,
            |_, _, _| panic!("app.version must not reach the UI"),
        )
        .is_ok());
    }

    #[test]
    fn normalizes_groups_and_rejects_unknown_ones() {
        assert_eq!(normalize_groups(None).unwrap(), Vec::<String>::new());
        assert_eq!(
            normalize_groups(Some(vec![
                "sessions".into(),
                "sessions".into(),
                "prompts".into()
            ]))
            .unwrap(),
            vec!["sessions".to_string(), "prompts".to_string()]
        );
        assert!(normalize_groups(Some(vec!["unknown".into()])).is_err());
    }

    #[test]
    fn reports_capabilities_without_the_ui() {
        let mode = LocalControlMode {
            read_only: true,
            ..Default::default()
        };
        let value = dispatch_method(
            "local-control.capabilities",
            Value::Null,
            "0.1.0",
            &mode,
            |_| 1,
            |_, _, _| panic!("capabilities must not reach the UI"),
        )
        .unwrap();

        assert_eq!(value["readOnly"], true);
        assert_eq!(value["version"], "0.1.0");
        let methods = value["methods"].as_array().unwrap();
        let list = methods
            .iter()
            .find(|method| method["name"] == "session.list")
            .unwrap();
        assert_eq!(list["readOnly"], true);
        let send = methods
            .iter()
            .find(|method| method["name"] == "prompt.send")
            .unwrap();
        assert_eq!(send["readOnly"], false);
        assert_eq!(send["destructive"], true);
    }

    #[test]
    fn reads_a_request_streamed_over_tcp() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let writer = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(address).unwrap();
            stream
                .write_all(b"POST /rpc HTTP/1.1\r\nContent-Length: 7\r\n\r\n")
                .unwrap();
            stream.write_all(b"{\"a\":1}").unwrap();
        });
        let (mut stream, _) = listener.accept().unwrap();
        let request = read_http_request(&mut stream).unwrap();
        assert_eq!(request.path, "/rpc");
        assert_eq!(request.body, "{\"a\":1}");
        writer.join().unwrap();
    }

    #[test]
    fn parses_json_rpc_requests() {
        let request =
            parse_rpc_request("{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"app.version\"}").unwrap();
        assert_eq!(request.id, json!(3));
        assert_eq!(request.method, "app.version");

        assert!(parse_rpc_request("not json").is_err());
        assert!(parse_rpc_request("{\"jsonrpc\":\"2.0\"}").is_err());
        assert!(
            parse_rpc_request("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"x\",\"params\":3}")
                .is_err()
        );
    }

    #[test]
    fn events_poll_without_after_returns_hello() {
        let mut log = EventLog::default();
        log.push(
            "turn.start",
            Some("s1".to_string()),
            json!({ "runId": "r1" }),
        )
        .unwrap();

        let value = log.poll(&json!({}));
        assert_eq!(value["schema"], EVENT_SCHEMA);
        assert_eq!(value["seq"], 1);
        assert_eq!(value["resync"], false);
        assert!(value["events"].as_array().unwrap().is_empty());
    }

    #[test]
    fn events_poll_replays_after_seq_and_filters_session() {
        let mut log = EventLog::default();
        log.push("turn.start", Some("s1".to_string()), json!({}))
            .unwrap();
        log.push("tool.start", Some("s2".to_string()), json!({}))
            .unwrap();
        log.push("turn.end", Some("s1".to_string()), json!({}))
            .unwrap();

        let replay = log.poll(&json!({ "after": 0 }));
        assert_eq!(replay["events"].as_array().unwrap().len(), 3);

        let filtered = log.poll(&json!({ "after": 0, "session": "s1" }));
        assert_eq!(filtered["events"].as_array().unwrap().len(), 2);

        let later = log.poll(&json!({ "after": 2 }));
        let events = later["events"].as_array().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["seq"], 3);
        assert_eq!(events[0]["type"], "turn.end");
    }

    #[test]
    fn events_poll_requires_resync_after_overflow() {
        let mut log = EventLog::with_capacity(2);
        log.push("turn.start", None, json!({})).unwrap();
        log.push("tool.start", None, json!({})).unwrap();
        log.push("turn.end", None, json!({})).unwrap();

        let stale = log.poll(&json!({ "after": 0 }));
        assert_eq!(stale["resync"], true);
        assert!(stale["events"].as_array().unwrap().is_empty());

        let fine = log.poll(&json!({ "after": 2 }));
        assert_eq!(fine["resync"], false);
        assert_eq!(fine["events"][0]["seq"], 3);
    }

    #[test]
    fn rejects_unknown_event_kinds_and_oversized_data() {
        let mut log = EventLog::default();
        assert!(log.push("unknown", None, json!({})).is_err());

        let secret = "sk-AbCdEfGhIjKlMnOpQrStUvWxYz012345";
        let data = prepare_event_data(json!({ "title": secret })).unwrap();
        assert!(!data["title"].as_str().unwrap().contains(secret));
        assert!(prepare_event_data(json!({ "text": "x".repeat(MAX_EVENT_DATA_BYTES) })).is_err());
    }

    #[test]
    fn events_poll_is_allowed_in_read_only_mode() {
        let mut log = EventLog::default();
        log.push("turn.start", Some("s1".to_string()), json!({}))
            .unwrap();
        let events = Mutex::new(log);
        let value = dispatch_method_with_events(
            "events.poll",
            json!({ "after": 0 }),
            "test",
            &LocalControlMode {
                read_only: true,
                groups: vec!["events".to_string()],
            },
            Some(&events),
            |_| 1,
            |_, _, _| panic!("events.poll must not reach the UI"),
        )
        .unwrap();
        assert_eq!(value["events"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn events_poll_respects_group_filters() {
        let events = Mutex::new(EventLog::default());
        let fault = dispatch_method_with_events(
            "events.poll",
            json!({}),
            "test",
            &LocalControlMode {
                read_only: false,
                groups: vec!["sessions".to_string()],
            },
            Some(&events),
            |_| 1,
            |_, _, _| panic!("disabled group must not reach the UI"),
        )
        .unwrap_err();
        assert_eq!(fault.code, -32002);
    }

    #[test]
    fn replaces_an_oversized_token_file_instead_of_reading_it() {
        let root = std::env::temp_dir().join(format!(
            "zoder-local-control-{}-{}",
            std::process::id(),
            crate::goose::generate_token()
        ));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(TOKEN_FILE), vec![b'x'; MAX_TOKEN_FILE_BYTES + 1]).unwrap();
        let token = load_or_create_token(&root).unwrap();
        assert!(token.len() >= 32 && token.len() < MAX_TOKEN_FILE_BYTES);
        std::fs::remove_dir_all(root).ok();
    }
}
