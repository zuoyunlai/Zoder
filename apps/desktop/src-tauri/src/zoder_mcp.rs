//! Zoder MCP foundation (P2 T035 / FR-013).
//!
//! A loopback-only HTTP JSON-RPC endpoint protected by a per-run ticket, plus
//! the versioned `zoder_guide` tool. Backends only receive the `zoder` server
//! entry when the user grants it explicitly; the Library stub skill is
//! projected only for backends that hold that grant.

#![allow(dead_code)]

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};

pub const GUIDE_VERSION: &str = "1.0.0";
pub const ZODER_SERVER_ID: &str = "zoder";
pub const ZODER_TOOL_NAME: &str = "zoder_guide";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Guide {
    pub version: &'static str,
    pub markdown: String,
}

/// Versioned guide for `zoder_guide`. The version string also appears in the
/// stub skill, so both are generated from this single function.
pub fn guide() -> Guide {
    let markdown = format!(
        "# Zoder guide (v{GUIDE_VERSION})\n\n\
         Zoder shares skills from `.zoder/library/skills` and host-level MCP servers with every backend.\n\
         Use the `zoder_guide` tool for current capabilities, library locations and delegation rules.\n\
         Permission approvals are always asked to the user in Zoder; MCP tools never approve on their own.\n"
    );
    Guide {
        version: GUIDE_VERSION,
        markdown,
    }
}

pub const TOOL_NAMES: [&str; 14] = [
    "list_backends",
    "orchestrator_capabilities",
    "delegate_task",
    "task_status",
    "task_cancel",
    "task_ask",
    "task_gate_create",
    "task_gate_resolve",
    "worker_done",
    "thread_list",
    "thread_read",
    "thread_send",
    "thread_interrupt",
    "zoder_guide",
];

/// Default short-lived token lifetime for injected Zoder MCP entries (T038).
pub const CALLER_TOKEN_TTL_SECS: u64 = 10 * 60;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CallerScope {
    pub backend_id: String,
    pub incarnation: u64,
    /// Thread that owns this injected entry, when known.
    pub thread_id: Option<String>,
    /// Cross-backend thread operations require a separate explicit grant.
    pub cross_backend: bool,
}

#[derive(Clone, Debug)]
struct TokenEntry {
    scope: CallerScope,
    expires_at: u64,
    /// Bound injected tokens carry the host/workspace so every request can
    /// re-check the grant and its trusted hash (runtime_ensure).
    host_id: Option<String>,
    workspace_id: Option<String>,
    root: Option<std::path::PathBuf>,
}

#[derive(Debug, Default)]
pub struct CallerTokens {
    tokens: HashMap<String, TokenEntry>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

impl CallerTokens {
    pub fn issue(&mut self, scope: CallerScope, now: u64, ttl_secs: u64) -> String {
        let token = crate::goose::generate_token();
        self.tokens.insert(
            token.clone(),
            TokenEntry {
                scope,
                expires_at: now.saturating_add(ttl_secs.max(1)),
                host_id: None,
                workspace_id: None,
                root: None,
            },
        );
        token
    }

    fn issue_bound(
        &mut self,
        scope: CallerScope,
        root: &std::path::Path,
        host_id: &str,
        workspace_id: Option<&str>,
        now: u64,
        ttl_secs: u64,
    ) -> String {
        let token = crate::goose::generate_token();
        self.tokens.insert(
            token.clone(),
            TokenEntry {
                scope,
                expires_at: now.saturating_add(ttl_secs.max(1)),
                host_id: Some(host_id.to_string()),
                workspace_id: workspace_id.map(str::to_string),
                root: Some(root.to_path_buf()),
            },
        );
        token
    }

    pub fn validate(&mut self, token: &str, now: u64) -> Option<CallerScope> {
        match self.tokens.get(token) {
            Some(entry) if entry.expires_at > now => Some(entry.scope.clone()),
            Some(_) => {
                self.tokens.remove(token);
                None
            }
            None => None,
        }
    }

    /// Per-request `runtime_ensure` for tokens issued by injection: verifies
    /// expiry and re-checks the persisted grant/trusted_hash before dispatch.
    fn validate_request(
        &mut self,
        token: &str,
        now: u64,
    ) -> Option<(CallerScope, Option<PathBuf>)> {
        let (scope, host_id, workspace_id, root) = {
            let entry = self.tokens.get(token)?;
            if entry.expires_at <= now {
                self.tokens.remove(token);
                return None;
            }
            (
                entry.scope.clone(),
                entry.host_id.clone(),
                entry.workspace_id.clone(),
                entry.root.clone(),
            )
        };
        if let Some(host_id) = host_id {
            let root_path = root.as_deref()?;
            if !crate::features::is_enabled(root_path, crate::features::ZODER_MCP) {
                self.tokens.remove(token);
                return None;
            }
            let (registry, grants) = crate::mcp_registry::load_snapshot(root_path).ok()?;
            if !zoder_grant_present(
                &registry,
                &grants,
                &host_id,
                &scope.backend_id,
                workspace_id.as_deref(),
            ) {
                self.tokens.remove(token);
                return None;
            }
        }
        Some((scope, root))
    }

    pub fn revoke(&mut self, token: &str) {
        self.tokens.remove(token);
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.tokens.len()
    }
}

/// Fingerprint the non-secret Zoder MCP target a grant confirms.
pub fn zoder_trusted_hash(host_id: &str, backend_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("zoder-mcp:{host_id}:{backend_id}").as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn expected_zoder_hash(
    registry: &crate::mcp_registry::McpRegistryFile,
    host_id: &str,
    backend_id: &str,
) -> Option<String> {
    registry
        .entries
        .iter()
        .find(|entry| entry.host_id == host_id && entry.server_id == ZODER_SERVER_ID)
        .map(|entry| crate::mcp_registry::trusted_hash_for(entry, backend_id))
}

/// True when the backend holds an explicit, current grant for the Zoder MCP
/// entry on this host/workspace and the entry's non-secret target still hashes
/// to the grant's `trusted_hash`. There is no default injection.
pub fn zoder_grant_present(
    registry: &crate::mcp_registry::McpRegistryFile,
    grants: &crate::mcp_registry::McpGrantsFile,
    host_id: &str,
    backend_id: &str,
    workspace_id: Option<&str>,
) -> bool {
    let Some(expected) = expected_zoder_hash(registry, host_id, backend_id) else {
        return false;
    };
    grants.grants.iter().any(|grant| {
        grant.state == "on"
            && grant.host_id == host_id
            && grant.backend_id == backend_id
            && grant.server_id == ZODER_SERVER_ID
            && grant.trusted_hash == expected
            && (grant.workspace_id.is_none() || grant.workspace_id.as_deref() == workspace_id)
    })
}

/// Issues a short-lived caller token and returns the ACP `mcpServers` entry for
/// one backend. Returns `None` (no injection) unless an explicit Zoder MCP
/// grant exists for that host/backend/workspace.
#[allow(clippy::too_many_arguments)]
pub fn injection_entry(
    root: &std::path::Path,
    registry: &crate::mcp_registry::McpRegistryFile,
    grants: &crate::mcp_registry::McpGrantsFile,
    tokens: &mut CallerTokens,
    port: u16,
    host_id: &str,
    backend_id: &str,
    incarnation: u64,
    workspace_id: Option<&str>,
    thread_id: Option<String>,
    now: u64,
) -> Option<Value> {
    if incarnation == 0 || !zoder_grant_present(registry, grants, host_id, backend_id, workspace_id)
    {
        return None;
    }
    let token = tokens.issue_bound(
        CallerScope {
            backend_id: backend_id.to_string(),
            incarnation,
            thread_id,
            cross_backend: false,
        },
        root,
        host_id,
        workspace_id,
        now,
        CALLER_TOKEN_TTL_SECS,
    );
    Some(json!({
        "type": "http",
        "name": ZODER_SERVER_ID,
        "url": format!("http://127.0.0.1:{port}/mcp"),
        "headers": [{ "name": "X-Zoder-Ticket", "value": token }]
    }))
}

/// `runtime_ensure`: validates a caller token (backend + incarnation + expiry)
/// and re-checks that its grant still exists with the expected trusted hash.
#[allow(clippy::too_many_arguments)]
pub fn runtime_ensure(
    registry: &crate::mcp_registry::McpRegistryFile,
    grants: &crate::mcp_registry::McpGrantsFile,
    tokens: &mut CallerTokens,
    token: &str,
    host_id: &str,
    backend_id: &str,
    incarnation: u64,
    workspace_id: Option<&str>,
    now: u64,
) -> Result<CallerScope, String> {
    let scope = tokens
        .validate(token, now)
        .ok_or_else(|| "调用者令牌无效或已过期".to_string())?;
    if scope.backend_id != backend_id || scope.incarnation != incarnation || incarnation == 0 {
        return Err("调用者令牌与当前运行时 incarnation 不匹配".to_string());
    }
    if !zoder_grant_present(registry, grants, host_id, backend_id, workspace_id) {
        return Err("Zoder MCP 授权已撤销或 trusted_hash 不匹配".to_string());
    }
    Ok(scope)
}

#[tauri::command]
pub fn zoder_mcp_status() -> Value {
    json!({
        "serverId": ZODER_SERVER_ID,
        "guideVersion": GUIDE_VERSION,
        "tools": TOOL_NAMES,
        "defaultInjected": false
    })
}

fn tool_descriptor(name: &str) -> Value {
    let description = if name == ZODER_TOOL_NAME {
        "Return Zoder's versioned capability guide.".to_string()
    } else {
        format!("Zoder orchestration tool: {name}")
    };
    json!({
        "name": name,
        "description": description,
        "inputSchema": { "type": "object", "properties": {} }
    })
}

/// Pure JSON-RPC dispatch for the loopback server (testable without sockets).
pub fn handle_rpc(body: &str) -> Option<Value> {
    let scope = CallerScope {
        backend_id: "master".to_string(),
        incarnation: 1,
        thread_id: None,
        cross_backend: true,
    };
    let context = ServiceContext::new(
        std::path::PathBuf::new(),
        Vec::new(),
        &now_secs().to_string(),
    );
    handle_rpc_with_service(body, &scope, &context)
}

/// JSON-RPC dispatch bound to one caller scope and service context (T039/T041/T042).
pub fn handle_rpc_with_service(
    body: &str,
    scope: &CallerScope,
    context: &ServiceContext,
) -> Option<Value> {
    let request: Value = serde_json::from_str(body).ok()?;
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let result = match method {
        "initialize" => json!({
            "protocolVersion": "2025-06-18",
            "serverInfo": { "name": "zoder", "version": env!("CARGO_PKG_VERSION") },
            "capabilities": { "tools": {} }
        }),
        "tools/list" => {
            let tools: Vec<Value> = TOOL_NAMES
                .iter()
                .map(|name| tool_descriptor(name))
                .collect();
            json!({ "tools": tools })
        }
        "tools/call" => {
            let name = request
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            if !TOOL_NAMES.contains(&name) {
                return Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32602, "message": "unknown tool" }
                }));
            }
            let arguments = request
                .pointer("/params/arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match call_tool(context, scope, name, &arguments) {
                Ok(value) => {
                    if name == ZODER_TOOL_NAME {
                        json!({
                            "content": [{ "type": "text", "text": guide().markdown }]
                        })
                    } else {
                        json!({
                            "content": [{ "type": "text", "text": value.to_string() }],
                            "structuredContent": value
                        })
                    }
                }
                Err(message) => {
                    return Some(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32602, "message": message }
                    }))
                }
            }
        }
        _ => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": "method not found" }
            }))
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

fn read_request(stream: &mut TcpStream) -> Option<(String, String, String)> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut header_end = None;
    let mut content_length = 0usize;
    loop {
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.len() > 64 * 1024 {
            return None;
        }
        if header_end.is_none() {
            if let Some(pos) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let head = String::from_utf8_lossy(&buffer[..pos]).into_owned();
                for line in head.lines().skip(1) {
                    if let Some((name, value)) = line.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            content_length = value.trim().parse().unwrap_or(0);
                        }
                    }
                }
            }
        }
        if let Some(end) = header_end {
            if content_length > 64 * 1024 {
                return None;
            }
            let body_end = end.checked_add(content_length)?;
            if buffer.len() >= body_end {
                break;
            }
        }
    }
    let end = header_end?;
    let head = String::from_utf8_lossy(&buffer[..end - 4]).into_owned();
    let mut lines = head.lines();
    let request_line = lines.next()?.to_string();
    let ticket = lines
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("x-zoder-ticket")
                .then(|| value.trim().to_string())
        })
        .unwrap_or_default();
    let body = String::from_utf8_lossy(&buffer[end..end + content_length.min(buffer.len() - end)])
        .into_owned();
    Some((request_line, ticket, body))
}

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
}

/// Loopback HTTP server bound to a random port; dropping it stops the loop.
pub struct ZoderMcpServer {
    pub port: u16,
    pub ticket: String,
    tokens: Arc<std::sync::Mutex<CallerTokens>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

fn serve_connection(
    mut stream: TcpStream,
    accept_tokens: Arc<std::sync::Mutex<CallerTokens>>,
    accept_ticket: String,
    fixed_root: Option<PathBuf>,
    accept_stop: Arc<AtomicBool>,
) {
    if accept_stop.load(Ordering::SeqCst) {
        return;
    }
    let Some((request_line, presented, body)) = read_request(&mut stream) else {
        respond(&mut stream, "400 Bad Request", "{}");
        return;
    };
    let is_master = constant_time_eq(presented.as_bytes(), accept_ticket.as_bytes());
    let (caller, caller_root) = if is_master {
        (
            CallerScope {
                backend_id: "master".to_string(),
                incarnation: 1,
                thread_id: None,
                cross_backend: true,
            },
            None,
        )
    } else {
        let Some((scope, root)) = accept_tokens
            .lock()
            .ok()
            .and_then(|mut tokens| tokens.validate_request(&presented, now_secs()))
        else {
            respond(&mut stream, "401 Unauthorized", "{}");
            return;
        };
        (scope, root)
    };
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "POST" || target != "/mcp" {
        respond(&mut stream, "404 Not Found", "{}");
        return;
    }
    // Bound tokens carry the data root they were injected from; the master
    // ticket falls back to the server root. Targets are always re-read from the
    // policy file so edits take effect without restarting the server.
    let root = caller_root
        .or(fixed_root)
        .unwrap_or_else(|| crate::data_root().unwrap_or_default());
    let context = ServiceContext::new(
        root.clone(),
        load_delegate_targets(&root),
        &now_secs().to_string(),
    );
    match handle_rpc_with_service(&body, &caller, &context) {
        Some(response) => respond(&mut stream, "200 OK", &response.to_string()),
        None => respond(&mut stream, "400 Bad Request", "{}"),
    }
}

impl ZoderMcpServer {
    pub fn start() -> std::io::Result<Self> {
        Self::start_inner(None)
    }

    /// Test/integration constructor with a fixed data root. Requests still load
    /// the delegation policy through the same per-request loader as production.
    #[cfg(test)]
    pub fn start_with_root(root: std::path::PathBuf) -> std::io::Result<Self> {
        Self::start_inner(Some(root))
    }

    fn start_inner(fixed_root: Option<PathBuf>) -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        let ticket = crate::goose::generate_token();
        let stop = Arc::new(AtomicBool::new(false));
        let accept_stop = Arc::clone(&stop);
        let accept_ticket = ticket.clone();
        let accept_tokens = Arc::new(std::sync::Mutex::new(CallerTokens::default()));
        let server_tokens = Arc::clone(&accept_tokens);
        let handle = thread::spawn(move || {
            while !accept_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let tokens = Arc::clone(&accept_tokens);
                        let ticket = accept_ticket.clone();
                        let fixed = fixed_root.clone();
                        let conn_stop = Arc::clone(&accept_stop);
                        thread::spawn(move || {
                            serve_connection(stream, tokens, ticket, fixed, conn_stop);
                        });
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            port,
            ticket,
            tokens: server_tokens,
            stop,
            handle: Some(handle),
        })
    }
}

impl ZoderMcpServer {
    #[cfg(test)]
    pub(crate) fn token_scope(&self, token: &str) -> Option<CallerScope> {
        self.tokens
            .lock()
            .ok()
            .and_then(|tokens| tokens.tokens.get(token).map(|entry| entry.scope.clone()))
    }

    pub fn issue_caller(&self, scope: CallerScope, now: u64, ttl_secs: u64) -> String {
        self.tokens
            .lock()
            .map(|mut tokens| tokens.issue(scope, now, ttl_secs))
            .unwrap_or_default()
    }

    /// Issues a short-lived caller token and builds the ACP entry for this
    /// server when the backend holds a current Zoder MCP grant.
    #[allow(clippy::too_many_arguments)]
    pub fn injection_for(
        &self,
        root: &std::path::Path,
        registry: &crate::mcp_registry::McpRegistryFile,
        grants: &crate::mcp_registry::McpGrantsFile,
        host_id: &str,
        backend_id: &str,
        incarnation: u64,
        workspace_id: Option<&str>,
        thread_id: Option<String>,
        now: u64,
    ) -> Option<Value> {
        let mut tokens = self.tokens.lock().ok()?;
        injection_entry(
            root,
            registry,
            grants,
            &mut tokens,
            self.port,
            host_id,
            backend_id,
            incarnation,
            workspace_id,
            thread_id,
            now,
        )
    }
}

/// Process-wide Zoder MCP loopback server, started lazily on first injection.
pub fn global_server() -> Result<Arc<ZoderMcpServer>, String> {
    static SERVER: std::sync::OnceLock<std::sync::Mutex<Option<Arc<ZoderMcpServer>>>> =
        std::sync::OnceLock::new();
    let cell = SERVER.get_or_init(|| std::sync::Mutex::new(None));
    let mut guard = cell
        .lock()
        .map_err(|_| "Zoder MCP 服务锁不可用".to_string())?;
    if let Some(server) = guard.as_ref() {
        return Ok(Arc::clone(server));
    }
    let server = Arc::new(ZoderMcpServer::start().map_err(|error| error.to_string())?);
    *guard = Some(Arc::clone(&server));
    Ok(server)
}

impl Drop for ZoderMcpServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], self.port)),
            Duration::from_millis(100),
        );
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

// ---- P3 T039/T041/T042 service layer -------------------------------------

pub const MAX_CHILDREN: usize = 8;
pub const MAX_DEPTH: usize = 2;
pub const MAX_CONCURRENCY: usize = 4;
pub const MAX_SYNC_BUDGET_SECS: u64 = 30;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DelegateTarget {
    pub backend_id: String,
    pub trusted: bool,
    pub enabled: bool,
    pub delegable: bool,
    pub models: Vec<String>,
}

/// Loads the delegation allowlist (`orchestration-policy.json`). Missing or
/// malformed files yield an empty list, so nothing becomes delegable by default.
pub fn load_delegate_targets(root: &std::path::Path) -> Vec<DelegateTarget> {
    let Ok(file) = crate::orchestration::load_policy(root) else {
        return Vec::new();
    };
    file.targets
        .into_iter()
        .map(|target| DelegateTarget {
            backend_id: target.backend_id,
            trusted: target.trusted,
            enabled: target.enabled,
            delegable: target.delegable,
            models: target.models,
        })
        .collect()
}

#[derive(Clone, Debug)]
pub struct ServiceContext {
    pub root: std::path::PathBuf,
    pub targets: Vec<DelegateTarget>,
    pub limits: crate::orchestration::DelegateLimits,
    pub allow_cross_backend_threads: bool,
    pub parent_busy: bool,
    pub requires_human: bool,
    pub now_iso: String,
}

impl ServiceContext {
    pub fn new(root: std::path::PathBuf, targets: Vec<DelegateTarget>, now_iso: &str) -> Self {
        let policy = crate::orchestration::load_policy(&root).ok();
        let limits = policy
            .as_ref()
            .map(|policy| policy.limits.clone())
            .unwrap_or_default();
        let allow_cross_backend_threads = policy
            .map(|policy| policy.allow_cross_backend_threads)
            .unwrap_or(false);
        Self {
            root,
            targets,
            limits,
            allow_cross_backend_threads,
            parent_busy: false,
            requires_human: false,
            now_iso: now_iso.to_string(),
        }
    }
}

fn cross_backend_allowed(context: &ServiceContext, scope: &CallerScope) -> bool {
    scope.cross_backend || context.allow_cross_backend_threads
}

fn arg_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("缺少参数：{key}"))
}

/// Wake/answer bodies are worker-controlled content; cap what can be injected
/// into a parent thread's context (audit S7/S9).
const MAX_WAKE_RESULT_CHARS: usize = 2_000;
const MAX_BODY_CHARS: usize = 2_000;
const MAX_SPEC_CHARS: usize = 4_000;

fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    let mut truncated: String = value.chars().take(max_chars).collect();
    truncated.push('\u{2026}');
    truncated
}

fn opt_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn permission_rank(mode: Option<&str>) -> i32 {
    match mode.map(str::trim) {
        None | Some("default") | Some("ask") => 1,
        Some("read-only") | Some("plan") => 0,
        Some("accept-edits") | Some("workspace-write") => 2,
        _ => 3,
    }
}

fn descendants(
    threads: &[crate::thread_store::ZoderThread],
    root: &str,
    out: &mut Vec<crate::thread_store::ZoderThread>,
) {
    if let Some(thread) = threads.iter().find(|thread| thread.thread_id == root) {
        if !out.iter().any(|seen| seen.thread_id == thread.thread_id) {
            out.push(thread.clone());
        }
    }
    for child in threads
        .iter()
        .filter(|thread| thread.parent_thread_id.as_deref() == Some(root))
    {
        if out.iter().any(|seen| seen.thread_id == child.thread_id) {
            continue;
        }
        out.push(child.clone());
        descendants(threads, &child.thread_id, out);
    }
}

fn visible_threads(
    context: &ServiceContext,
    scope: &CallerScope,
) -> Result<Vec<crate::thread_store::ZoderThread>, String> {
    let caller_thread = scope
        .thread_id
        .as_deref()
        .ok_or_else(|| "调用者令牌缺少线程作用域".to_string())?;
    let threads = crate::thread_store::load(&context.root)?.threads;
    let mut all = Vec::new();
    descendants(&threads, caller_thread, &mut all);
    let allow_cross_backend = cross_backend_allowed(context, scope);
    Ok(all
        .into_iter()
        .filter(|thread| thread.backend_id == scope.backend_id || allow_cross_backend)
        .collect())
}

fn authorize_thread(
    context: &ServiceContext,
    scope: &CallerScope,
    thread_id: &str,
) -> Result<crate::thread_store::ZoderThread, String> {
    visible_threads(context, scope)?
        .into_iter()
        .find(|thread| thread.thread_id == thread_id)
        .ok_or_else(|| "线程不存在或无权访问".to_string())
}

fn authorize_worker(
    root: &std::path::Path,
    scope: &CallerScope,
    task_id: &str,
    dispatch_id: &str,
) -> Result<crate::orchestration::Dispatch, String> {
    let file = crate::orchestration::load(root)?;
    let dispatch = file
        .dispatches
        .iter()
        .find(|dispatch| dispatch.dispatch_id == dispatch_id && dispatch.task_id == task_id)
        .ok_or_else(|| "dispatch 不存在或不属于该任务".to_string())?;
    if scope.thread_id.as_deref() != Some(dispatch.thread_id.as_str())
        || scope.backend_id != dispatch.backend_id
    {
        return Err("越权：调用者不是该 dispatch 的 worker".to_string());
    }
    Ok(dispatch.clone())
}

fn authorize_coordinator(
    root: &std::path::Path,
    scope: &CallerScope,
    task_id: &str,
) -> Result<crate::orchestration::Task, String> {
    let file = crate::orchestration::load(root)?;
    let task = file
        .tasks
        .iter()
        .find(|task| task.task_id == task_id)
        .ok_or_else(|| format!("任务不存在：{task_id}"))?;
    match task.parent_thread_id.as_deref() {
        Some(parent) if scope.thread_id.as_deref() == Some(parent) => Ok(task.clone()),
        None if scope.thread_id.is_none() => Ok(task.clone()),
        _ => Err("越权：只有协调者线程可以执行该操作".to_string()),
    }
}

fn thread_depth(threads: &[crate::thread_store::ZoderThread], thread_id: &str) -> usize {
    let mut depth = 0;
    let mut current = threads
        .iter()
        .find(|thread| thread.thread_id == thread_id)
        .and_then(|thread| thread.parent_thread_id.as_deref());
    while let Some(parent) = current {
        depth += 1;
        if depth > 16 {
            break;
        }
        current = threads
            .iter()
            .find(|thread| thread.thread_id == parent)
            .and_then(|thread| thread.parent_thread_id.as_deref());
    }
    depth
}

fn delivery_mode(context: &ServiceContext, parent_thread_id: Option<&str>) -> &'static str {
    let Some(parent) = parent_thread_id else {
        return "query_only";
    };
    let exists = crate::thread_store::load(&context.root)
        .map(|file| file.threads.iter().any(|thread| thread.thread_id == parent))
        .unwrap_or(false);
    if !exists {
        return "query_only";
    }
    if context.parent_busy {
        "queued"
    } else {
        "prompt"
    }
}

#[allow(clippy::too_many_arguments)]
fn tool_delegate_task(
    context: &ServiceContext,
    scope: &CallerScope,
    args: &Value,
) -> Result<Value, String> {
    let caller_thread = scope
        .thread_id
        .as_deref()
        .ok_or_else(|| "调用者令牌缺少线程作用域".to_string())?;
    let task_id = arg_str(args, "taskId")?;
    let dispatch_id = arg_str(args, "dispatchId")?;
    let spec = arg_str(args, "spec")?;
    if spec.chars().count() > MAX_SPEC_CHARS {
        return Err("任务描述过长".to_string());
    }
    let backend_id = arg_str(args, "backendId")?;
    let target = context
        .targets
        .iter()
        .find(|target| target.backend_id == backend_id)
        .filter(|target| target.trusted && target.enabled && target.delegable)
        .ok_or_else(|| "目标后端未被信任、未启用或不允许被委派".to_string())?;
    let requested_model = opt_str(args, "model");
    if let Some(model) = requested_model.as_deref() {
        if !target.models.iter().any(|candidate| candidate == model) {
            return Err("目标后端未声明该模型".to_string());
        }
    }
    let threads = crate::thread_store::load(&context.root)?.threads;
    let parent = threads
        .iter()
        .find(|thread| thread.thread_id == caller_thread)
        .ok_or_else(|| "父线程不存在".to_string())?
        .clone();
    if parent.backend_id != scope.backend_id {
        return Err("越权：调用者与父线程后端不一致".to_string());
    }
    let requested_permission = opt_str(args, "permissionMode");
    if permission_rank(requested_permission.as_deref())
        > permission_rank(parent.permission_mode.as_deref())
    {
        return Err("权限不得宽于父线程".to_string());
    }
    let effective_permission = requested_permission
        .clone()
        .or_else(|| parent.permission_mode.clone());
    let children = threads
        .iter()
        .filter(|thread| thread.parent_thread_id.as_deref() == Some(caller_thread))
        .count();
    if children >= context.limits.max_children {
        return Err(format!(
            "超过子线程数量上限（{}）",
            context.limits.max_children
        ));
    }
    if thread_depth(&threads, caller_thread) >= context.limits.max_depth {
        return Err(format!("超过委派深度上限（{}）", context.limits.max_depth));
    }
    let file = crate::orchestration::load(&context.root)?;
    // Audit S8: only dispatched work occupies a concurrency slot. Pending and
    // ready tasks never persist after the delegation became transactional, so
    // counting them would only re-charge the parent for orphaned history.
    let active = file
        .tasks
        .iter()
        .filter(|task| task.parent_thread_id.as_deref() == Some(caller_thread))
        .filter(|task| task.status == crate::orchestration::TaskStatus::Dispatched)
        .count();
    if active >= context.limits.max_concurrency {
        return Err(format!(
            "超过并发委派上限（{}）",
            context.limits.max_concurrency
        ));
    }
    let mode = opt_str(args, "mode").unwrap_or_else(|| "async".to_string());
    if mode != "async" && mode != "sync" {
        return Err("委派模式只能是 async 或 sync".to_string());
    }
    let mut wait_budget_secs = 0u64;
    if mode == "sync" {
        wait_budget_secs = args
            .get("waitBudgetSecs")
            .and_then(Value::as_u64)
            .unwrap_or(MAX_SYNC_BUDGET_SECS);
        if wait_budget_secs > MAX_SYNC_BUDGET_SECS {
            return Err(format!("同步等待预算不能超过 {MAX_SYNC_BUDGET_SECS} 秒"));
        }
    }
    let child_thread_id =
        opt_str(args, "childThreadId").unwrap_or_else(|| format!("{task_id}-child"));
    let requested = json!({
        "backendId": target.backend_id,
        "model": requested_model,
        "permissionMode": requested_permission,
    });
    let effective = json!({
        "backendId": target.backend_id,
        "model": requested_model,
        "permissionMode": effective_permission,
    });
    let idempotency_key =
        opt_str(args, "idempotencyKey").unwrap_or_else(|| format!("{task_id}:{dispatch_id}"));
    // Audit S8: one persisted mutation. A failed dispatch no longer leaves a
    // permanent `ready` orphan behind.
    crate::orchestration::create_dispatched_task(
        &context.root,
        task_id,
        spec,
        Some(caller_thread.to_string()),
        dispatch_id,
        target.backend_id.as_str(),
        &child_thread_id,
        &idempotency_key,
        Some(requested.to_string()),
        Some(effective.to_string()),
        &context.now_iso,
    )?;
    let title: String = spec.chars().take(80).collect();
    let child = crate::thread_store::ZoderThread {
        thread_id: child_thread_id.clone(),
        backend_id: target.backend_id.clone(),
        acp_session_id: None,
        workspace: parent.workspace.clone(),
        workspace_scope: parent.workspace_scope.clone(),
        host_id: parent.host_id.clone(),
        title,
        relation: crate::thread_store::ThreadRelation::Delegated,
        parent_thread_id: Some(caller_thread.to_string()),
        permission_mode: effective_permission,
        isolation: Some(crate::thread_store::ThreadIsolation::Shared),
        handoff: None,
        created_at: context.now_iso.clone(),
        updated_at: context.now_iso.clone(),
    };
    crate::thread_store::upsert(&context.root, child)?;
    if mode == "sync" {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(wait_budget_secs);
        loop {
            let file = crate::orchestration::load(&context.root)?;
            if let Some(task) = file.tasks.iter().find(|task| task.task_id == task_id) {
                let finished = matches!(
                    task.status,
                    crate::orchestration::TaskStatus::Completed
                        | crate::orchestration::TaskStatus::Failed
                        | crate::orchestration::TaskStatus::Blocked
                );
                if finished {
                    let status = match task.status {
                        crate::orchestration::TaskStatus::Completed => "completed",
                        crate::orchestration::TaskStatus::Failed => "failed",
                        crate::orchestration::TaskStatus::Blocked => "blocked",
                        _ => "dispatched",
                    };
                    let mut receipt = json!({
                        "taskId": task_id,
                        "dispatchId": dispatch_id,
                        "threadId": child_thread_id,
                        "mode": mode,
                        "status": status,
                        "taskState": status,
                        "waitTimeout": false,
                        "requested": requested,
                        "effective": effective,
                    });
                    if let Some(result) = task.result.as_deref() {
                        receipt["result"] = Value::String(result.to_string());
                    }
                    if let Some(reason) = task.failure_reason.as_deref() {
                        receipt["failureReason"] = Value::String(reason.to_string());
                    }
                    if let Some(reason) = task.blocked_reason.as_deref() {
                        receipt["blockedReason"] = Value::String(reason.to_string());
                    }
                    return Ok(receipt);
                }
            }
            let now = std::time::Instant::now();
            if now >= deadline {
                break;
            }
            let remaining = deadline.saturating_duration_since(now);
            std::thread::sleep(std::cmp::min(
                remaining,
                std::time::Duration::from_millis(20),
            ));
        }
        return Ok(json!({
            "taskId": task_id,
            "dispatchId": dispatch_id,
            "threadId": child_thread_id,
            "mode": mode,
            "status": "pending",
            "taskState": "dispatched",
            "waitTimeout": true,
            "requested": requested,
            "effective": effective,
        }));
    }
    Ok(json!({
        "taskId": task_id,
        "dispatchId": dispatch_id,
        "threadId": child_thread_id,
        "mode": mode,
        "status": "dispatched",
        "taskState": "dispatched",
        "waitTimeout": false,
        "requested": requested,
        "effective": effective,
    }))
}

fn tool_worker_done(
    context: &ServiceContext,
    scope: &CallerScope,
    args: &Value,
) -> Result<Value, String> {
    let task_id = arg_str(args, "taskId")?;
    let dispatch_id = arg_str(args, "dispatchId")?;
    authorize_worker(&context.root, scope, task_id, dispatch_id)?;
    let outcome = match arg_str(args, "outcome")? {
        "succeeded" => crate::orchestration::DispatchOutcome::Succeeded,
        "failed" => crate::orchestration::DispatchOutcome::Failed,
        _ => return Err("outcome 只能是 succeeded 或 failed".to_string()),
    };
    // Worker output is stored and replayed; cap it at the source so neither
    // the task record nor the wake can grow without bound (audit S9).
    let result = opt_str(args, "result").map(|value| truncate_chars(&value, MAX_WAKE_RESULT_CHARS));
    let task = crate::orchestration::complete_dispatch(
        &context.root,
        task_id,
        dispatch_id,
        outcome,
        result.clone(),
        &context.now_iso,
    )?;
    let delivery = delivery_mode(context, task.parent_thread_id.as_deref());
    let mut response = json!({
        "taskId": task_id,
        "dispatchId": dispatch_id,
        "status": task.status,
        "delivery": delivery,
    });
    if delivery == "prompt" || delivery == "queued" {
        // Audit S7: worker output is untrusted content, not system text. The
        // wake names its source, quotes the result and caps its size instead of
        // presenting it with a `[system]` authority marker and no limit.
        let wake = format!(
            "委派任务回报（来源：子线程 {}，任务 {}，结果 {}）\n> {}",
            scope.thread_id.as_deref().unwrap_or(""),
            task_id,
            if outcome == crate::orchestration::DispatchOutcome::Succeeded {
                "succeeded"
            } else {
                "failed"
            },
            truncate_chars(&result.unwrap_or_default(), MAX_WAKE_RESULT_CHARS)
        );
        let message_id = format!("wake-{task_id}-{dispatch_id}");
        let _ = crate::orchestration::record_message(
            &context.root,
            crate::orchestration::Message {
                message_id,
                dispatch_id: Some(dispatch_id.to_string()),
                task_id: Some(task_id.to_string()),
                kind: "wake".to_string(),
                body: wake.clone(),
                answer: None,
                answered_by: None,
                parent_thread_id: task.parent_thread_id.clone(),
                delivery_state: Some("pending".to_string()),
                delivery_attempts: None,
                delivered_at: None,
            },
        )?;
        response["wakePrompt"] = Value::String(wake);
    }
    Ok(response)
}

fn tool_task_ask(
    context: &ServiceContext,
    scope: &CallerScope,
    args: &Value,
) -> Result<Value, String> {
    let dispatch_id = arg_str(args, "dispatchId")?;
    let task_id = arg_str(args, "taskId")?;
    let message_id = arg_str(args, "messageId")?;
    let body = truncate_chars(arg_str(args, "body")?, MAX_BODY_CHARS);
    authorize_worker(&context.root, scope, task_id, dispatch_id)?;
    crate::orchestration::record_message(
        &context.root,
        crate::orchestration::Message {
            message_id: message_id.to_string(),
            dispatch_id: Some(dispatch_id.to_string()),
            task_id: Some(task_id.to_string()),
            kind: "ask".to_string(),
            body: body.to_string(),
            answer: None,
            answered_by: None,
            parent_thread_id: crate::orchestration::load(&context.root)
                .ok()
                .and_then(|file| {
                    file.tasks
                        .iter()
                        .find(|task| task.task_id == task_id)
                        .and_then(|task| task.parent_thread_id.clone())
                }),
            delivery_state: None,
            delivery_attempts: None,
            delivered_at: None,
        },
    )?;
    let delivery = if context.parent_busy || context.requires_human {
        "ui_card"
    } else {
        "parent_thread"
    };
    Ok(json!({ "messageId": message_id, "delivery": delivery, "kind": "ask" }))
}

fn tool_task_gate_create(
    context: &ServiceContext,
    scope: &CallerScope,
    args: &Value,
) -> Result<Value, String> {
    let task_id = arg_str(args, "taskId")?;
    authorize_coordinator(&context.root, scope, task_id)?;
    let gate_id = arg_str(args, "gateId")?;
    let question = arg_str(args, "question")?;
    let options = args
        .get("options")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let gate = crate::orchestration::create_gate(
        &context.root,
        crate::orchestration::Gate {
            gate_id: gate_id.to_string(),
            task_id: task_id.to_string(),
            question: question.to_string(),
            options,
            resolution: None,
            answered_by: None,
        },
    )?;
    Ok(json!({ "gateId": gate.gate_id, "taskId": gate.task_id, "options": gate.options }))
}

fn tool_task_gate_resolve(
    context: &ServiceContext,
    scope: &CallerScope,
    args: &Value,
) -> Result<Value, String> {
    let gate_id = arg_str(args, "gateId")?;
    let answer = arg_str(args, "answer")?;
    let file = crate::orchestration::load(&context.root)?;
    let gate = file
        .gates
        .iter()
        .find(|gate| gate.gate_id == gate_id)
        .ok_or_else(|| format!("决策门不存在：{gate_id}"))?;
    authorize_coordinator(&context.root, scope, &gate.task_id)?;
    let answered_by = format!(
        "{}:{}",
        scope.backend_id,
        scope.thread_id.as_deref().unwrap_or("coordinator")
    );
    let gate = crate::orchestration::resolve_gate(&context.root, gate_id, answer, &answered_by)?;
    Ok(json!({
        "gateId": gate.gate_id,
        "resolution": gate.resolution,
        "answeredBy": gate.answered_by,
    }))
}

fn tool_task_status(
    context: &ServiceContext,
    scope: &CallerScope,
    args: &Value,
) -> Result<Value, String> {
    let task_id = arg_str(args, "taskId")?;
    let file = crate::orchestration::load(&context.root)?;
    let task = file
        .tasks
        .iter()
        .find(|task| task.task_id == task_id)
        .ok_or_else(|| format!("任务不存在：{task_id}"))?;
    let dispatches: Vec<_> = file
        .dispatches
        .iter()
        .filter(|dispatch| dispatch.task_id == task_id)
        .cloned()
        .collect();
    let authorized = match scope.thread_id.as_deref() {
        None => true,
        Some(thread) => {
            task.parent_thread_id.as_deref() == Some(thread)
                || dispatches.iter().any(|dispatch| {
                    dispatch.thread_id == thread && dispatch.backend_id == scope.backend_id
                })
        }
    };
    if !authorized {
        return Err("任务不存在或无权访问".to_string());
    }
    Ok(json!({ "task": task, "dispatches": dispatches }))
}

fn tool_task_cancel(
    context: &ServiceContext,
    scope: &CallerScope,
    args: &Value,
) -> Result<Value, String> {
    let task_id = arg_str(args, "taskId")?;
    authorize_coordinator(&context.root, scope, task_id)?;
    let task = crate::orchestration::cancel_task(&context.root, task_id, &context.now_iso)?;
    Ok(json!({ "taskId": task.task_id, "status": task.status, "reason": task.blocked_reason }))
}

/// Dispatches one Zoder MCP tool call under `scope`. Permission approvals have
/// no tool here and are explicitly refused.
pub fn call_tool(
    context: &ServiceContext,
    scope: &CallerScope,
    tool: &str,
    args: &Value,
) -> Result<Value, String> {
    if tool.to_ascii_lowercase().contains("permission")
        || tool.to_ascii_lowercase().contains("approve")
    {
        return Err("权限审批只能由用户在 UI 回答，Zoder MCP 不提供代答工具".to_string());
    }
    match tool {
        "zoder_guide" => Ok(json!({
            "content": [{ "type": "text", "text": guide().markdown }],
            "version": GUIDE_VERSION
        })),
        "orchestrator_capabilities" => Ok(json!({
            "tools": TOOL_NAMES,
            "limits": {
                "maxChildren": context.limits.max_children,
                "maxDepth": context.limits.max_depth,
                "maxConcurrency": context.limits.max_concurrency
            },
            "asyncByDefault": true,
            "syncBudgetMaxSecs": MAX_SYNC_BUDGET_SECS,
            "crossBackendThreads": context.allow_cross_backend_threads,
            "permissionApprovalViaMcp": false
        })),
        "list_backends" => {
            let rows: Vec<Value> = context
                .targets
                .iter()
                .filter(|target| target.trusted && target.enabled && target.delegable)
                .map(|target| json!({ "backendId": target.backend_id, "models": target.models }))
                .collect();
            Ok(json!({ "backends": rows }))
        }
        "delegate_task" => tool_delegate_task(context, scope, args),
        "worker_done" => tool_worker_done(context, scope, args),
        "task_ask" => tool_task_ask(context, scope, args),
        "task_gate_create" => tool_task_gate_create(context, scope, args),
        "task_gate_resolve" => tool_task_gate_resolve(context, scope, args),
        "task_status" => tool_task_status(context, scope, args),
        "task_cancel" => tool_task_cancel(context, scope, args),
        "thread_list" => {
            let rows: Vec<Value> = visible_threads(context, scope)?
                .into_iter()
                .map(|thread| {
                    json!({
                        "threadId": thread.thread_id,
                        "backendId": thread.backend_id,
                        "title": thread.title,
                        "parentThreadId": thread.parent_thread_id
                    })
                })
                .collect();
            Ok(json!({ "threads": rows }))
        }
        "thread_read" => {
            let thread_id = arg_str(args, "threadId")?;
            let thread = authorize_thread(context, scope, thread_id)?;
            Ok(json!({
                "threadId": thread.thread_id,
                "backendId": thread.backend_id,
                "title": thread.title,
                "parentThreadId": thread.parent_thread_id
            }))
        }
        "thread_send" => {
            let thread_id = arg_str(args, "threadId")?;
            let message_id = arg_str(args, "messageId")?;
            let body = truncate_chars(arg_str(args, "body")?, MAX_BODY_CHARS);
            let thread = authorize_thread(context, scope, thread_id)?;
            if thread.backend_id != scope.backend_id && !cross_backend_allowed(context, scope) {
                return Err("线程不存在或无权访问".to_string());
            }
            crate::orchestration::record_message(
                &context.root,
                crate::orchestration::Message {
                    message_id: message_id.to_string(),
                    dispatch_id: None,
                    task_id: None,
                    kind: "thread_send".to_string(),
                    body: format!(
                        "[Zoder MCP thread message from {}]\n{body}",
                        scope.thread_id.as_deref().unwrap_or("unknown")
                    ),
                    answer: None,
                    answered_by: None,
                    parent_thread_id: Some(thread_id.to_string()),
                    delivery_state: Some("pending".to_string()),
                    delivery_attempts: None,
                    delivered_at: None,
                },
            )?;
            Ok(json!({
                "threadId": thread_id,
                "messageId": message_id,
                "queued": true,
                "deliveryState": "pending"
            }))
        }
        "thread_interrupt" => {
            let thread_id = arg_str(args, "threadId")?;
            let thread = authorize_thread(context, scope, thread_id)?;
            if thread.backend_id != scope.backend_id && !cross_backend_allowed(context, scope) {
                return Err("线程不存在或无权访问".to_string());
            }
            let message_id = format!("interrupt-{}", crate::goose::generate_token());
            crate::orchestration::record_message(
                &context.root,
                crate::orchestration::Message {
                    message_id: message_id.clone(),
                    dispatch_id: None,
                    task_id: None,
                    kind: "thread_interrupt".to_string(),
                    body: format!(
                        "interrupt requested by {}",
                        scope.thread_id.as_deref().unwrap_or("unknown")
                    ),
                    answer: None,
                    answered_by: None,
                    parent_thread_id: Some(thread_id.to_string()),
                    delivery_state: Some("pending".to_string()),
                    delivery_attempts: None,
                    delivered_at: None,
                },
            )?;
            Ok(json!({
                "threadId": thread_id,
                "messageId": message_id,
                "queued": true,
                "deliveryState": "pending"
            }))
        }
        other => Err(format!("未知工具：{other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn post(port: u16, ticket: &str, body: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let request = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Zoder-Ticket: {ticket}\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(request.as_bytes()).unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    #[test]
    fn rejects_an_overflowing_content_length_without_panicking() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let writer = thread::spawn(move || {
            let mut stream = TcpStream::connect(address).unwrap();
            stream
                .write_all(
                    b"POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 18446744073709551615\r\n\r\n",
                )
                .unwrap();
            stream.flush().unwrap();
        });
        let (mut stream, _) = listener.accept().unwrap();
        assert!(read_request(&mut stream).is_none());
        writer.join().unwrap();
    }

    #[test]
    fn loopback_server_requires_ticket_and_serves_guide() {
        let server = ZoderMcpServer::start().unwrap();
        let unauthorized = post(
            server.port,
            "wrong",
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#,
        );
        assert!(unauthorized.starts_with("HTTP/1.1 401"));

        let tools = post(
            server.port,
            &server.ticket,
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#,
        );
        assert!(tools.contains(ZODER_TOOL_NAME));

        let call = post(
            server.port,
            &server.ticket,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"zoder_guide"}}"#,
        );
        assert!(call.contains(GUIDE_VERSION));
        assert!(call.contains("zoder_guide"));
    }

    #[test]
    fn rpc_rejects_unknown_tools_and_methods() {
        let unknown_tool = handle_rpc(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"other"}}"#,
        )
        .unwrap();
        assert_eq!(unknown_tool["error"]["code"], -32602);
        let unknown_method = handle_rpc(r#"{"jsonrpc":"2.0","id":4,"method":"x"}"#).unwrap();
        assert_eq!(unknown_method["error"]["code"], -32601);
    }

    #[test]
    fn t038_default_no_injection_then_grant_and_short_lived_token_validation() {
        use crate::mcp_registry::{
            grant_clear, grant_set, load_grants, load_registry, upsert_entry, McpRegistryEntry,
        };
        let root = std::env::temp_dir().join(format!(
            "zoder-zoder-mcp-{}-{}",
            std::process::id(),
            now_secs()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let entry = McpRegistryEntry {
            server_id: ZODER_SERVER_ID.to_string(),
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
        upsert_entry(&root, entry).unwrap();
        let registry = load_registry(&root).unwrap();
        let mut tokens = CallerTokens::default();
        // Default: nothing is injected.
        let grants = load_grants(&root).unwrap();
        assert!(injection_entry(
            &root,
            &registry,
            &grants,
            &mut tokens,
            4321,
            "local",
            "claude-code",
            3,
            None,
            None,
            100
        )
        .is_none());
        assert_eq!(tokens.len(), 0);

        grant_set(&root, "local", "claude-code", None, ZODER_SERVER_ID, None).unwrap();
        let grants = load_grants(&root).unwrap();
        assert!(!zoder_grant_present(
            &registry,
            &grants,
            "remote",
            "claude-code",
            None
        ));
        assert!(!zoder_grant_present(
            &registry, &grants, "local", "codex", None
        ));
        let injected = injection_entry(
            &root,
            &registry,
            &grants,
            &mut tokens,
            4321,
            "local",
            "claude-code",
            3,
            None,
            Some("t1".to_string()),
            100,
        )
        .expect("granted backend receives an entry");
        assert_eq!(injected["name"], ZODER_SERVER_ID);
        assert_eq!(injected["url"], "http://127.0.0.1:4321/mcp");
        let token = injected["headers"][0]["value"]
            .as_str()
            .unwrap()
            .to_string();

        let scope = runtime_ensure(
            &registry,
            &grants,
            &mut tokens,
            &token,
            "local",
            "claude-code",
            3,
            None,
            101,
        )
        .unwrap();
        assert_eq!(scope.backend_id, "claude-code");
        assert_eq!(scope.incarnation, 3);
        assert_eq!(scope.thread_id.as_deref(), Some("t1"));
        // Wrong incarnation and expired token are rejected.
        assert!(runtime_ensure(
            &registry,
            &grants,
            &mut tokens,
            &token,
            "local",
            "claude-code",
            4,
            None,
            101,
        )
        .is_err());
        assert!(runtime_ensure(
            &registry,
            &grants,
            &mut tokens,
            &token,
            "local",
            "claude-code",
            3,
            None,
            100 + CALLER_TOKEN_TTL_SECS + 1,
        )
        .is_err());

        // Re-issue, then revoke the grant: runtime_ensure rejects it.
        let injected = injection_entry(
            &root,
            &registry,
            &grants,
            &mut tokens,
            4321,
            "local",
            "claude-code",
            3,
            None,
            None,
            200,
        )
        .unwrap();
        let token2 = injected["headers"][0]["value"]
            .as_str()
            .unwrap()
            .to_string();
        grant_clear(&root, "local", "claude-code", None, ZODER_SERVER_ID).unwrap();
        let revoked = load_grants(&root).unwrap();
        assert!(runtime_ensure(
            &registry,
            &revoked,
            &mut tokens,
            &token2,
            "local",
            "claude-code",
            3,
            None,
            201,
        )
        .is_err());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn t038_server_accepts_issued_caller_token_and_rejects_expired_or_unknown() {
        let server = ZoderMcpServer::start().unwrap();
        let token = server.issue_caller(
            CallerScope {
                backend_id: "claude-code".to_string(),
                incarnation: 2,
                thread_id: Some("t1".to_string()),
                cross_backend: false,
            },
            now_secs(),
            60,
        );
        let tools = post(
            server.port,
            &token,
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#,
        );
        assert!(tools.contains("delegate_task"));
        assert!(tools.contains(ZODER_TOOL_NAME));
        let rejected = post(
            server.port,
            "unknown-token",
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#,
        );
        assert!(rejected.starts_with("HTTP/1.1 401"));
    }

    #[test]
    fn bound_caller_token_is_revalidated_against_grant_and_trusted_hash_per_request() {
        use crate::mcp_registry::{
            grant_clear, grant_set, load_grants, load_registry, upsert_entry, McpRegistryEntry,
        };
        let root = std::env::temp_dir().join(format!(
            "zoder-zoder-mcp-ensure-{}-{}",
            std::process::id(),
            now_secs()
        ));
        std::fs::create_dir_all(&root).unwrap();
        crate::thread_store::upsert(&root, test_thread("p1", "claude-code", None, "Parent"))
            .unwrap();
        let entry = McpRegistryEntry {
            server_id: ZODER_SERVER_ID.to_string(),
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
        upsert_entry(&root, entry.clone()).unwrap();
        grant_set(&root, "local", "claude-code", None, ZODER_SERVER_ID, None).unwrap();
        crate::features::set_flags(
            &root,
            std::collections::BTreeMap::from([(crate::features::ZODER_MCP.to_string(), true)]),
        )
        .unwrap();
        let server = ZoderMcpServer::start_with_root(root.clone()).unwrap();
        let registry = load_registry(&root).unwrap();
        let grants = load_grants(&root).unwrap();
        let injected = server
            .injection_for(
                &root,
                &registry,
                &grants,
                "local",
                "claude-code",
                3,
                None,
                Some("p1".to_string()),
                now_secs(),
            )
            .expect("granted backend receives an entry");
        let token = injected["headers"][0]["value"]
            .as_str()
            .unwrap()
            .to_string();

        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"thread_list","arguments":{}}}"#;
        let allowed = post(server.port, &token, body);
        assert!(allowed.starts_with("HTTP/1.1 200"), "{allowed}");
        let parsed: Value =
            serde_json::from_str(allowed.split("\r\n\r\n").nth(1).unwrap_or("{}")).unwrap();
        assert_eq!(
            parsed["result"]["structuredContent"]["threads"][0]["threadId"],
            "p1"
        );

        // Changing the confirmed target hash invalidates the bound token.
        let mut changed = entry.clone();
        changed.url = "http://127.0.0.1:2/mcp".to_string();
        upsert_entry(&root, changed).unwrap();
        let rejected = post(server.port, &token, body);
        assert!(rejected.starts_with("HTTP/1.1 401"), "{rejected}");

        // Re-issue after restoring the target, then revoke the grant.
        let mut restored = entry;
        restored.url = "http://127.0.0.1:1/mcp".to_string();
        upsert_entry(&root, restored).unwrap();
        // Target edits revoke grants; restoring the target needs fresh confirmation.
        assert!(load_grants(&root).unwrap().grants.is_empty());
        grant_set(&root, "local", "claude-code", None, ZODER_SERVER_ID, None).unwrap();
        let registry = load_registry(&root).unwrap();
        let grants = load_grants(&root).unwrap();
        let injected = server
            .injection_for(
                &root,
                &registry,
                &grants,
                "local",
                "claude-code",
                3,
                None,
                Some("p1".to_string()),
                now_secs(),
            )
            .unwrap();
        let token2 = injected["headers"][0]["value"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(post(server.port, &token2, body).starts_with("HTTP/1.1 200"));
        // Turning the ZoderMcp feature off invalidates bound tokens immediately.
        crate::features::set_flags(
            &root,
            std::collections::BTreeMap::from([(crate::features::ZODER_MCP.to_string(), false)]),
        )
        .unwrap();
        let feature_off = post(server.port, &token2, body);
        assert!(feature_off.starts_with("HTTP/1.1 401"), "{feature_off}");
        crate::features::set_flags(
            &root,
            std::collections::BTreeMap::from([(crate::features::ZODER_MCP.to_string(), true)]),
        )
        .unwrap();
        let registry = load_registry(&root).unwrap();
        let grants = load_grants(&root).unwrap();
        let injected = server
            .injection_for(
                &root,
                &registry,
                &grants,
                "local",
                "claude-code",
                3,
                None,
                Some("p1".to_string()),
                now_secs(),
            )
            .unwrap();
        let token3 = injected["headers"][0]["value"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(post(server.port, &token3, body).starts_with("HTTP/1.1 200"));
        grant_clear(&root, "local", "claude-code", None, ZODER_SERVER_ID).unwrap();
        let revoked = post(server.port, &token2, body);
        assert!(revoked.starts_with("HTTP/1.1 401"), "{revoked}");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn policy_file_gates_delegate_task_until_explicitly_delegable() {
        let root = std::env::temp_dir().join(format!(
            "zoder-zoder-mcp-policy-{}-{}",
            std::process::id(),
            now_secs()
        ));
        std::fs::create_dir_all(&root).unwrap();
        crate::thread_store::upsert(&root, test_thread("p1", "claude-code", None, "Parent"))
            .unwrap();
        let policy_target = |delegable: bool| {
            vec![crate::orchestration::DelegatePolicyTarget {
                backend_id: "codex".to_string(),
                trusted: true,
                enabled: true,
                delegable,
                models: vec!["gpt-5".to_string()],
            }]
        };
        crate::orchestration::save_policy(&root, policy_target(false)).unwrap();
        let server = ZoderMcpServer::start_with_root(root.clone()).unwrap();
        let token = server.issue_caller(
            CallerScope {
                backend_id: "claude-code".to_string(),
                incarnation: 1,
                thread_id: Some("p1".to_string()),
                cross_backend: false,
            },
            now_secs(),
            300,
        );
        let call = |arguments: Value| -> Value {
            let body = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "delegate_task", "arguments": arguments }
            })
            .to_string();
            let reply = post(server.port, &token, &body);
            let json_body = reply.split("\r\n\r\n").nth(1).unwrap_or("{}");
            serde_json::from_str(json_body).unwrap_or_else(|_| serde_json::json!({}))
        };
        let denied = call(serde_json::json!({
            "taskId": "t1",
            "dispatchId": "d1",
            "spec": "Inspect the repo",
            "backendId": "codex",
            "model": "gpt-5"
        }));
        assert!(
            denied["error"].is_object(),
            "undelegable target must be rejected: {denied}"
        );

        // The policy file is read per request, so enabling delegation takes effect
        // on the running production server without restarting it.
        crate::orchestration::save_policy(&root, policy_target(true)).unwrap();
        let allowed = call(serde_json::json!({
            "taskId": "t2",
            "dispatchId": "d2",
            "spec": "Inspect the repo",
            "backendId": "codex",
            "model": "gpt-5"
        }));
        assert_eq!(
            allowed["result"]["structuredContent"]["status"], "dispatched",
            "policy update was not picked up by the running server: {allowed}"
        );
        assert!(crate::orchestration::load(&root)
            .unwrap()
            .dispatches
            .iter()
            .any(|dispatch| dispatch.dispatch_id == "d2"));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn production_bridge_and_global_server_use_bound_root_and_live_policy() {
        let root = std::env::temp_dir().join(format!(
            "zoder-zoder-mcp-production-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        crate::thread_store::upsert(&root, test_thread("p1", "claude-code", None, "Parent"))
            .unwrap();
        let entry = crate::mcp_registry::McpRegistryEntry {
            server_id: ZODER_SERVER_ID.to_string(),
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
        crate::mcp_registry::grant_set(&root, "local", "claude-code", None, ZODER_SERVER_ID, None)
            .unwrap();
        crate::features::set_flags(
            &root,
            std::collections::BTreeMap::from([(crate::features::ZODER_MCP.to_string(), true)]),
        )
        .unwrap();
        let policy_target = |delegable: bool| {
            vec![crate::orchestration::DelegatePolicyTarget {
                backend_id: "codex".to_string(),
                trusted: true,
                enabled: true,
                delegable,
                models: vec!["gpt-5".to_string()],
            }]
        };
        crate::orchestration::save_policy(&root, policy_target(false)).unwrap();

        let context = crate::acp_bridge::BridgeCredentialContext {
            root: root.clone(),
            backend_id: "claude-code".to_string(),
            host_id: "local".to_string(),
            workspace_id: None,
            incarnation: 4,
        };
        let request = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "session/new",
            "params": {
                "mcpServers": [],
                "_meta": { "zoder": { "threadId": "p1" } }
            }
        })
        .to_string();
        let injected = crate::acp_bridge::apply_bridge_credentials(&request, &context).unwrap();
        let parsed: Value = serde_json::from_str(&injected).unwrap();
        let zoder = parsed["params"]["mcpServers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|server| server["name"] == ZODER_SERVER_ID)
            .expect("bridge injects the Zoder MCP entry");
        let url = zoder["url"].as_str().unwrap();
        let port: u16 = url
            .trim_start_matches("http://127.0.0.1:")
            .split('/')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let token = zoder["headers"][0]["value"].as_str().unwrap();

        let call = |name: &str, arguments: Value| -> Value {
            let body = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": name, "arguments": arguments }
            })
            .to_string();
            let reply = post(port, token, &body);
            let json_body = reply.split("\r\n\r\n").nth(1).unwrap_or("{}");
            serde_json::from_str(json_body).unwrap_or_else(|_| serde_json::json!({}))
        };

        // The global production server reads threads from the token's bound root
        // (the temp root), not from whatever root happened to start the process.
        let listed = call("thread_list", serde_json::json!({}));
        let listed_ids: Vec<&str> = listed["result"]["structuredContent"]["threads"]
            .as_array()
            .expect("thread_list returns rows")
            .iter()
            .map(|row| row["threadId"].as_str().unwrap_or_default())
            .collect();
        assert_eq!(listed_ids, vec!["p1"]);

        // Policy is loaded from the same bound root on every request.
        let denied = call(
            "delegate_task",
            serde_json::json!({
                "taskId": "t-prod-1",
                "dispatchId": "d-prod-1",
                "spec": "Inspect the repo",
                "backendId": "codex",
                "model": "gpt-5"
            }),
        );
        assert!(denied["error"].is_object(), "{denied}");
        crate::orchestration::save_policy(&root, policy_target(true)).unwrap();
        let allowed = call(
            "delegate_task",
            serde_json::json!({
                "taskId": "t-prod-2",
                "dispatchId": "d-prod-2",
                "spec": "Inspect the repo",
                "backendId": "codex",
                "model": "gpt-5"
            }),
        );
        assert_eq!(
            allowed["result"]["structuredContent"]["status"], "dispatched",
            "{allowed}"
        );
        assert!(crate::orchestration::load(&root)
            .unwrap()
            .dispatches
            .iter()
            .any(|dispatch| dispatch.dispatch_id == "d-prod-2"));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn sync_delegate_task_waits_for_concurrent_worker_done_until_completion() {
        let root = std::env::temp_dir().join(format!(
            "zoder-zoder-mcp-sync-{}-{}",
            std::process::id(),
            now_secs()
        ));
        std::fs::create_dir_all(&root).unwrap();
        crate::thread_store::upsert(&root, test_thread("p1", "claude-code", None, "Parent"))
            .unwrap();
        crate::orchestration::save_policy(
            &root,
            vec![crate::orchestration::DelegatePolicyTarget {
                backend_id: "codex".to_string(),
                trusted: true,
                enabled: true,
                delegable: true,
                models: vec!["gpt-5".to_string()],
            }],
        )
        .unwrap();
        let server = ZoderMcpServer::start_with_root(root.clone()).unwrap();
        let parent_token = server.issue_caller(
            CallerScope {
                backend_id: "claude-code".to_string(),
                incarnation: 1,
                thread_id: Some("p1".to_string()),
                cross_backend: false,
            },
            now_secs(),
            300,
        );
        let worker_token = server.issue_caller(
            CallerScope {
                backend_id: "codex".to_string(),
                incarnation: 2,
                thread_id: Some("sync-child".to_string()),
                cross_backend: false,
            },
            now_secs(),
            300,
        );
        let worker_root = root.clone();
        let worker = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            loop {
                let exists = crate::orchestration::load(&worker_root)
                    .map(|file| {
                        file.dispatches.iter().any(|dispatch| {
                            dispatch.dispatch_id == "d1" && dispatch.thread_id == "sync-child"
                        })
                    })
                    .unwrap_or(false);
                if exists || std::time::Instant::now() >= deadline {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            std::thread::sleep(std::time::Duration::from_millis(60));
            let body = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "worker_done",
                    "arguments": {
                        "taskId": "t1",
                        "dispatchId": "d1",
                        "outcome": "succeeded",
                        "result": "finished in time"
                    }
                }
            })
            .to_string();
            post(server.port, &worker_token, &body)
        });
        let body = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "delegate_task",
                "arguments": {
                    "taskId": "t1",
                    "dispatchId": "d1",
                    "spec": "Inspect the repo",
                    "backendId": "codex",
                    "model": "gpt-5",
                    "mode": "sync",
                    "waitBudgetSecs": 5,
                    "childThreadId": "sync-child"
                }
            }
        })
        .to_string();
        let reply = post(server.port, &parent_token, &body);
        assert!(reply.starts_with("HTTP/1.1 200"), "{reply}");
        let parsed: Value =
            serde_json::from_str(reply.split("\r\n\r\n").nth(1).unwrap_or("{}")).unwrap();
        let receipt = &parsed["result"]["structuredContent"];
        assert_eq!(receipt["status"], "completed", "{parsed}");
        assert_eq!(receipt["taskState"], "completed");
        assert_eq!(receipt["waitTimeout"], false);
        assert_eq!(receipt["result"], "finished in time");
        let worker_reply = worker.join().unwrap();
        assert!(worker_reply.starts_with("HTTP/1.1 200"), "{worker_reply}");
        std::fs::remove_dir_all(root).ok();
    }

    fn test_thread(
        thread_id: &str,
        backend_id: &str,
        parent: Option<&str>,
        title: &str,
    ) -> crate::thread_store::ZoderThread {
        crate::thread_store::ZoderThread {
            thread_id: thread_id.to_string(),
            backend_id: backend_id.to_string(),
            acp_session_id: None,
            workspace: "C:\\work".to_string(),
            workspace_scope: "local".to_string(),
            host_id: "local".to_string(),
            title: title.to_string(),
            relation: if parent.is_some() {
                crate::thread_store::ThreadRelation::Delegated
            } else {
                crate::thread_store::ThreadRelation::Main
            },
            parent_thread_id: parent.map(str::to_string),
            permission_mode: None,
            isolation: Some(crate::thread_store::ThreadIsolation::Shared),
            handoff: None,
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        }
    }

    fn service_root(
        label: &str,
        threads: &[crate::thread_store::ZoderThread],
    ) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-svc-{label}-{}-{}",
            std::process::id(),
            now_secs()
        ));
        std::fs::create_dir_all(&root).unwrap();
        for thread in threads {
            crate::thread_store::upsert(&root, thread.clone()).unwrap();
        }
        root
    }

    fn test_targets() -> Vec<DelegateTarget> {
        vec![
            DelegateTarget {
                backend_id: "codex".to_string(),
                trusted: true,
                enabled: true,
                delegable: true,
                models: vec!["gpt-5".to_string()],
            },
            DelegateTarget {
                backend_id: "untrusted".to_string(),
                trusted: false,
                enabled: true,
                delegable: true,
                models: vec!["m".to_string()],
            },
            DelegateTarget {
                backend_id: "not-delegable".to_string(),
                trusted: true,
                enabled: true,
                delegable: false,
                models: vec!["m".to_string()],
            },
        ]
    }

    fn parent_scope() -> CallerScope {
        CallerScope {
            backend_id: "claude-code".to_string(),
            incarnation: 1,
            thread_id: Some("p1".to_string()),
            cross_backend: false,
        }
    }

    #[test]
    fn t039_thread_scope_caps_backends_and_refuses_permission_tools() {
        let root = service_root(
            "scope",
            &[
                test_thread("p1", "claude-code", None, "Parent"),
                test_thread("c1", "codex", Some("p1"), "Secret child title"),
                test_thread("o1", "codex", None, "Hidden other"),
            ],
        );
        let context = ServiceContext::new(root.clone(), test_targets(), "10");
        let scope = parent_scope();

        let backend_rows = call_tool(&context, &scope, "list_backends", &json!({})).unwrap();
        let ids: Vec<&str> = backend_rows["backends"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["backendId"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["codex"]);

        let listed = call_tool(&context, &scope, "thread_list", &json!({})).unwrap();
        let listed_ids: Vec<&str> = listed["threads"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["threadId"].as_str().unwrap())
            .collect();
        assert_eq!(listed_ids, vec!["p1"]);

        let read_err =
            call_tool(&context, &scope, "thread_read", &json!({"threadId": "c1"})).unwrap_err();
        assert!(!read_err.contains("Secret child title"));
        assert!(call_tool(&context, &scope, "thread_read", &json!({"threadId": "o1"})).is_err());
        assert!(call_tool(
            &context,
            &scope,
            "thread_send",
            &json!({"threadId": "c1", "messageId": "m1", "body": "hi"})
        )
        .is_err());
        assert!(call_tool(
            &context,
            &scope,
            "thread_interrupt",
            &json!({"threadId": "c1"})
        )
        .is_err());

        let cross_scope = CallerScope {
            cross_backend: true,
            ..scope.clone()
        };
        assert!(call_tool(
            &context,
            &cross_scope,
            "thread_read",
            &json!({"threadId": "c1"})
        )
        .is_ok());
        assert!(call_tool(
            &context,
            &cross_scope,
            "thread_send",
            &json!({"threadId": "c1", "messageId": "m2", "body": "hi"})
        )
        .unwrap()["queued"]
            .as_bool()
            .unwrap());

        // A worker only sees its own subtree, not ancestors or siblings.
        let worker = CallerScope {
            backend_id: "codex".to_string(),
            incarnation: 2,
            thread_id: Some("c1".to_string()),
            cross_backend: true,
        };
        let worker_list = call_tool(&context, &worker, "thread_list", &json!({})).unwrap();
        let worker_ids: Vec<&str> = worker_list["threads"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["threadId"].as_str().unwrap())
            .collect();
        assert_eq!(worker_ids, vec!["c1"]);
        assert!(call_tool(&context, &worker, "thread_read", &json!({"threadId": "p1"})).is_err());

        let caps = call_tool(&context, &scope, "orchestrator_capabilities", &json!({})).unwrap();
        assert_eq!(caps["limits"]["maxChildren"], MAX_CHILDREN);
        assert_eq!(caps["permissionApprovalViaMcp"], false);
        assert!(TOOL_NAMES.contains(&"delegate_task"));
        assert!(!TOOL_NAMES.iter().any(|name| name.contains("permission")));
        assert!(call_tool(
            &context,
            &scope,
            "session/request_permission",
            &json!({"approve": true})
        )
        .is_err());
        assert!(call_tool(&context, &scope, "approve_permission", &json!({})).is_err());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn cross_backend_thread_operations_require_explicit_policy_opt_in() {
        let root = service_root(
            "cross-thread-policy",
            &[
                test_thread("p1", "claude-code", None, "Parent"),
                test_thread("c1", "codex", Some("p1"), "Cross child"),
                test_thread("other", "codex", None, "Unrelated"),
            ],
        );
        let scope = parent_scope();
        let context = ServiceContext::new(root.clone(), test_targets(), "27");
        assert!(!context.allow_cross_backend_threads);
        let listed = call_tool(&context, &scope, "thread_list", &json!({})).unwrap();
        let ids: Vec<&str> = listed["threads"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["threadId"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["p1"]);
        assert!(call_tool(&context, &scope, "thread_read", &json!({"threadId": "c1"})).is_err());
        assert!(call_tool(
            &context,
            &scope,
            "thread_send",
            &json!({"threadId": "c1", "messageId": "m1", "body": "hi"})
        )
        .is_err());
        assert!(call_tool(
            &context,
            &scope,
            "thread_interrupt",
            &json!({"threadId": "c1"})
        )
        .is_err());

        crate::orchestration::save_policy_config(
            &root,
            Vec::new(),
            crate::orchestration::DelegateLimits::default(),
            true,
        )
        .unwrap();
        let granted = ServiceContext::new(root.clone(), test_targets(), "28");
        assert!(granted.allow_cross_backend_threads);
        let listed = call_tool(&granted, &scope, "thread_list", &json!({})).unwrap();
        let ids: Vec<&str> = listed["threads"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["threadId"].as_str().unwrap())
            .collect();
        assert!(ids.contains(&"c1"));
        // Policy grants descendant cross-backend threads only, never unrelated trees.
        assert!(!ids.contains(&"other"));
        assert!(call_tool(&granted, &scope, "thread_read", &json!({"threadId": "c1"})).is_ok());
        assert!(call_tool(
            &granted,
            &scope,
            "thread_send",
            &json!({"threadId": "c1", "messageId": "m2", "body": "hi"})
        )
        .is_ok());
        assert!(call_tool(
            &granted,
            &scope,
            "thread_interrupt",
            &json!({"threadId": "c1"})
        )
        .is_ok());
        let pending = crate::orchestration::pending_wakes(&root, Some("c1")).unwrap();
        assert_eq!(pending.len(), 2);
        assert!(pending.iter().any(|message| message.kind == "thread_send"
            && message.body.contains("Zoder MCP thread message from p1")
            && message.delivery_state.as_deref() == Some("pending")));
        assert!(pending
            .iter()
            .any(|message| message.kind == "thread_interrupt"));
        assert!(call_tool(
            &granted,
            &scope,
            "thread_read",
            &json!({"threadId": "other"})
        )
        .is_err());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn delegation_limits_are_loaded_from_policy_and_enforced_per_request() {
        let root = service_root(
            "limits-policy",
            &[
                test_thread("p1", "claude-code", None, "Parent"),
                test_thread("c1", "codex", Some("p1"), "Child"),
            ],
        );
        let policy_targets = vec![crate::orchestration::DelegatePolicyTarget {
            backend_id: "codex".to_string(),
            trusted: true,
            enabled: true,
            delegable: true,
            models: vec!["gpt-5".to_string()],
        }];
        crate::orchestration::save_policy_with_limits(
            &root,
            policy_targets.clone(),
            crate::orchestration::DelegateLimits {
                max_children: 3,
                max_depth: 1,
                max_concurrency: 1,
            },
        )
        .unwrap();
        let context = ServiceContext::new(root.clone(), test_targets(), "25");
        assert_eq!(context.limits.max_children, 3);
        assert_eq!(context.limits.max_depth, 1);
        assert_eq!(context.limits.max_concurrency, 1);
        let caps = call_tool(
            &context,
            &parent_scope(),
            "orchestrator_capabilities",
            &json!({}),
        )
        .unwrap();
        assert_eq!(
            caps["limits"],
            json!({"maxChildren": 3, "maxDepth": 1, "maxConcurrency": 1})
        );

        call_tool(
            &context,
            &parent_scope(),
            "delegate_task",
            &delegate_args("t1", "d1", json!({"childThreadId": "child1"})),
        )
        .unwrap();
        let concurrency = call_tool(
            &context,
            &parent_scope(),
            "delegate_task",
            &delegate_args("t2", "d2", json!({"childThreadId": "child2"})),
        )
        .unwrap_err();
        assert!(concurrency.contains("并发委派上限（1）"), "{concurrency}");

        let child_scope = CallerScope {
            backend_id: "codex".to_string(),
            incarnation: 2,
            thread_id: Some("c1".to_string()),
            cross_backend: false,
        };
        let depth = call_tool(
            &context,
            &child_scope,
            "delegate_task",
            &delegate_args("t3", "d3", json!({"childThreadId": "child3"})),
        )
        .unwrap_err();
        assert!(depth.contains("委派深度上限（1）"), "{depth}");

        // The next production request context picks up an updated policy file.
        crate::orchestration::save_policy_with_limits(
            &root,
            policy_targets,
            crate::orchestration::DelegateLimits {
                max_children: 4,
                max_depth: 2,
                max_concurrency: 2,
            },
        )
        .unwrap();
        let updated = ServiceContext::new(root.clone(), test_targets(), "26");
        assert_eq!(updated.limits.max_children, 4);
        assert_eq!(updated.limits.max_depth, 2);
        assert_eq!(updated.limits.max_concurrency, 2);
        let caps = call_tool(
            &updated,
            &parent_scope(),
            "orchestrator_capabilities",
            &json!({}),
        )
        .unwrap();
        assert_eq!(
            caps["limits"],
            json!({"maxChildren": 4, "maxDepth": 2, "maxConcurrency": 2})
        );
        call_tool(
            &updated,
            &parent_scope(),
            "delegate_task",
            &delegate_args("t4", "d4", json!({"childThreadId": "child4"})),
        )
        .unwrap();
        std::fs::remove_dir_all(root).ok();
    }

    fn delegate_args(task_id: &str, dispatch_id: &str, extra: Value) -> Value {
        let mut args = json!({
            "taskId": task_id,
            "dispatchId": dispatch_id,
            "spec": "Inspect the repo",
            "backendId": "codex",
            "model": "gpt-5",
        });
        if let (Some(base), Some(extra_object)) = (args.as_object_mut(), extra.as_object()) {
            for (key, value) in extra_object {
                base.insert(key.clone(), value.clone());
            }
        }
        args
    }

    #[test]
    fn t042_delegation_receipts_validation_limits_and_cancel() {
        let root = service_root(
            "delegate",
            &[test_thread("p1", "claude-code", None, "Parent")],
        );
        let context = ServiceContext::new(root.clone(), test_targets(), "20");
        let scope = parent_scope();

        // Untrusted / not delegable / undeclared model are rejected.
        assert!(call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args(
                "t-bad1",
                "d-bad1",
                json!({"backendId": "untrusted", "model": "m"})
            )
        )
        .is_err());
        assert!(call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args(
                "t-bad2",
                "d-bad2",
                json!({"backendId": "not-delegable", "model": "m"})
            )
        )
        .is_err());
        assert!(call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args("t-bad3", "d-bad3", json!({"model": "not-declared"}))
        )
        .is_err());

        // Async delegate returns receipt and creates a delegated child thread.
        let receipt = call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args("t1", "d1", json!({"childThreadId": "child1"})),
        )
        .unwrap();
        assert_eq!(receipt["status"], "dispatched");
        assert_eq!(receipt["mode"], "async");
        assert_eq!(receipt["requested"]["model"], "gpt-5");
        assert_eq!(receipt["effective"]["model"], "gpt-5");
        let threads = crate::thread_store::load(&root).unwrap().threads;
        let child = threads.iter().find(|t| t.thread_id == "child1").unwrap();
        assert_eq!(child.parent_thread_id.as_deref(), Some("p1"));
        assert_eq!(child.backend_id, "codex");
        assert_eq!(
            child.relation,
            crate::thread_store::ThreadRelation::Delegated
        );

        // Sync budget > 30s rejected; within budget returns pending and keeps task dispatched.
        assert!(call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args(
                "t2",
                "d2",
                json!({"mode": "sync", "waitBudgetSecs": 31, "childThreadId": "child2"})
            )
        )
        .is_err());
        let sync_receipt = call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args(
                "t2",
                "d2",
                json!({"mode": "sync", "waitBudgetSecs": 0, "childThreadId": "child2"}),
            ),
        )
        .unwrap();
        assert_eq!(sync_receipt["status"], "pending");
        assert_eq!(sync_receipt["waitTimeout"], true);
        assert_eq!(sync_receipt["taskState"], "dispatched");

        // Status is visible to coordinator/worker but not an unrelated thread.
        assert!(call_tool(&context, &scope, "task_status", &json!({"taskId": "t1"})).is_ok());
        assert!(call_tool(
            &context,
            &CallerScope {
                backend_id: "codex".to_string(),
                incarnation: 2,
                thread_id: Some("child1".to_string()),
                cross_backend: false,
            },
            "task_status",
            &json!({"taskId": "t1"})
        )
        .is_ok());
        assert!(call_tool(
            &context,
            &CallerScope {
                backend_id: "codex".to_string(),
                incarnation: 2,
                thread_id: Some("other".to_string()),
                cross_backend: false,
            },
            "task_status",
            &json!({"taskId": "t1"})
        )
        .is_err());

        // Worker cannot cancel; coordinator cancels to blocked(cancelled).
        let worker = CallerScope {
            backend_id: "codex".to_string(),
            incarnation: 2,
            thread_id: Some("child1".to_string()),
            cross_backend: false,
        };
        assert!(call_tool(&context, &worker, "task_cancel", &json!({"taskId": "t1"})).is_err());
        let cancelled =
            call_tool(&context, &scope, "task_cancel", &json!({"taskId": "t1"})).unwrap();
        assert_eq!(cancelled["status"], "blocked");
        assert_eq!(cancelled["reason"], "cancelled");
        assert!(call_tool(&context, &scope, "task_cancel", &json!({"taskId": "t1"})).is_err());

        // Concurrency limit: t2 active only; add three more active tasks then the fifth fails.
        for index in 3..=5 {
            call_tool(
                &context,
                &scope,
                "delegate_task",
                &delegate_args(
                    &format!("t{index}"),
                    &format!("d{index}"),
                    json!({"childThreadId": format!("child{index}")}),
                ),
            )
            .unwrap();
        }
        assert!(call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args("t6", "d6", json!({"childThreadId": "child6"}))
        )
        .is_err());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn t042_permission_widening_child_limit_and_depth_limit() {
        let mut parent = test_thread("p1", "claude-code", None, "Parent");
        parent.permission_mode = Some("plan".to_string());
        let root = service_root("limits", &[parent]);
        let context = ServiceContext::new(root.clone(), test_targets(), "30");
        let scope = parent_scope();
        let widened = call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args(
                "t-wide",
                "d-wide",
                json!({"permissionMode": "full-access", "childThreadId": "child-wide"}),
            ),
        )
        .unwrap_err();
        assert!(widened.contains("权限不得宽于父线程"));
        let narrower = call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args(
                "t-narrow",
                "d-narrow",
                json!({"permissionMode": "read-only", "childThreadId": "child-narrow"}),
            ),
        )
        .unwrap();
        assert_eq!(narrower["requested"]["permissionMode"], "read-only");
        assert_eq!(narrower["effective"]["permissionMode"], "read-only");

        // Child count limit (8 existing children).
        let root_children = service_root(
            "children",
            &[test_thread("p1", "claude-code", None, "Parent")],
        );
        for index in 0..8 {
            crate::thread_store::upsert(
                &root_children,
                test_thread(&format!("c{index}"), "codex", Some("p1"), "child"),
            )
            .unwrap();
        }
        let context_children = ServiceContext::new(root_children.clone(), test_targets(), "31");
        let child_limit = call_tool(
            &context_children,
            &scope,
            "delegate_task",
            &delegate_args("t-many", "d-many", json!({"childThreadId": "child-many"})),
        )
        .unwrap_err();
        assert!(child_limit.contains("子线程数量上限"));

        // Depth limit: p1 -> d1 -> d2 cannot delegate a third level.
        let root_depth = service_root(
            "depth",
            &[
                test_thread("p1", "claude-code", None, "Parent"),
                test_thread("d1", "claude-code", Some("p1"), "L1"),
                test_thread("d2", "claude-code", Some("d1"), "L2"),
            ],
        );
        let context_depth = ServiceContext::new(root_depth.clone(), test_targets(), "32");
        let depth_scope = CallerScope {
            backend_id: "claude-code".to_string(),
            incarnation: 1,
            thread_id: Some("d2".to_string()),
            cross_backend: false,
        };
        let depth_err = call_tool(
            &context_depth,
            &depth_scope,
            "delegate_task",
            &delegate_args("t-deep", "d-deep", json!({"childThreadId": "child-deep"})),
        )
        .unwrap_err();
        assert!(depth_err.contains("委派深度上限"));
        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(root_children).ok();
        std::fs::remove_dir_all(root_depth).ok();
    }

    #[test]
    fn t041_worker_done_ask_gate_and_wake_delivery() {
        let root = service_root(
            "worker",
            &[test_thread("p1", "claude-code", None, "Parent")],
        );
        let context = ServiceContext::new(root.clone(), test_targets(), "40");
        let scope = parent_scope();
        call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args("t1", "d1", json!({"childThreadId": "child1"})),
        )
        .unwrap();
        let worker = CallerScope {
            backend_id: "codex".to_string(),
            incarnation: 2,
            thread_id: Some("child1".to_string()),
            cross_backend: false,
        };
        // Wrong worker or wrong task/dispatch pair is rejected.
        assert!(call_tool(
            &context,
            &scope,
            "worker_done",
            &json!({"taskId": "t1", "dispatchId": "d1", "outcome": "succeeded"})
        )
        .is_err());
        assert!(call_tool(
            &context,
            &worker,
            "worker_done",
            &json!({"taskId": "t1", "dispatchId": "other", "outcome": "succeeded"})
        )
        .is_err());
        assert!(call_tool(
            &context,
            &worker,
            "worker_done",
            &json!({"taskId": "t1", "dispatchId": "d1", "outcome": "maybe"})
        )
        .is_err());

        // task_ask routes to parent or UI card based on parent activity.
        let ask = call_tool(
            &context,
            &worker,
            "task_ask",
            &json!({
                "taskId": "t1",
                "dispatchId": "d1",
                "messageId": "m1",
                "body": "Which branch?"
            }),
        )
        .unwrap();
        assert_eq!(ask["delivery"], "parent_thread");
        assert!(call_tool(
            &context,
            &scope,
            "task_ask",
            &json!({"taskId": "t1", "dispatchId": "d1", "messageId": "m0", "body": "x"})
        )
        .is_err());
        let mut busy_context = context.clone();
        busy_context.parent_busy = true;
        let busy_ask = call_tool(
            &busy_context,
            &worker,
            "task_ask",
            &json!({
                "taskId": "t1",
                "dispatchId": "d1",
                "messageId": "m2",
                "body": "Need human?"
            }),
        )
        .unwrap();
        assert_eq!(busy_ask["delivery"], "ui_card");

        // Gates: worker cannot create; coordinator creates/resolves; first answer wins.
        assert!(call_tool(
            &context,
            &worker,
            "task_gate_create",
            &json!({"taskId": "t1", "gateId": "g1", "question": "A or B?", "options": ["A", "B"]})
        )
        .is_err());
        call_tool(
            &context,
            &scope,
            "task_gate_create",
            &json!({"taskId": "t1", "gateId": "g1", "question": "A or B?", "options": ["A", "B"]}),
        )
        .unwrap();
        let resolved = call_tool(
            &context,
            &scope,
            "task_gate_resolve",
            &json!({"gateId": "g1", "answer": "A"}),
        )
        .unwrap();
        assert_eq!(resolved["resolution"], "A");
        assert!(call_tool(
            &context,
            &worker,
            "task_gate_resolve",
            &json!({"gateId": "g1", "answer": "B"})
        )
        .is_err());
        assert_eq!(
            call_tool(
                &context,
                &scope,
                "task_gate_resolve",
                &json!({"gateId": "g1", "answer": "B"})
            )
            .unwrap_err(),
            "answer_conflict"
        );

        // worker_done persists then delivers an idle-parent wake prompt.
        let done = call_tool(
            &context,
            &worker,
            "worker_done",
            &json!({
                "taskId": "t1",
                "dispatchId": "d1",
                "outcome": "succeeded",
                "result": "all good"
            }),
        )
        .unwrap();
        assert_eq!(done["status"], "completed");
        assert_eq!(done["delivery"], "prompt");
        assert!(done["wakePrompt"]
            .as_str()
            .unwrap()
            .contains("委派任务回报"));
        assert!(done["wakePrompt"].as_str().unwrap().contains("all good"));
        let wake_file = crate::orchestration::load(&root).unwrap();
        let wake = wake_file
            .messages
            .iter()
            .find(|message| message.kind == "wake" && message.task_id.as_deref() == Some("t1"))
            .expect("worker_done persists the wake before delivery");
        assert_eq!(wake.parent_thread_id.as_deref(), Some("p1"));
        assert_eq!(wake.delivery_state.as_deref(), Some("pending"));
        assert_eq!(wake.dispatch_id.as_deref(), Some("d1"));
        // Duplicate report is rejected.
        assert!(call_tool(
            &context,
            &worker,
            "worker_done",
            &json!({"taskId": "t1", "dispatchId": "d1", "outcome": "succeeded"})
        )
        .is_err());

        // Busy parent queues the wake; deleted parent keeps result query-only.
        call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args("t2", "d2", json!({"childThreadId": "child2"})),
        )
        .unwrap();
        let worker2 = CallerScope {
            backend_id: "codex".to_string(),
            incarnation: 2,
            thread_id: Some("child2".to_string()),
            cross_backend: false,
        };
        let queued = call_tool(
            &busy_context,
            &worker2,
            "worker_done",
            &json!({"taskId": "t2", "dispatchId": "d2", "outcome": "failed"}),
        )
        .unwrap();
        assert_eq!(queued["delivery"], "queued");
        assert_eq!(queued["status"], "failed");

        call_tool(
            &context,
            &scope,
            "delegate_task",
            &delegate_args("t3", "d3", json!({"childThreadId": "child3"})),
        )
        .unwrap();
        let worker3 = CallerScope {
            backend_id: "codex".to_string(),
            incarnation: 2,
            thread_id: Some("child3".to_string()),
            cross_backend: false,
        };
        crate::thread_store::delete(&root, "p1").unwrap();
        let orphaned = call_tool(
            &context,
            &worker3,
            "worker_done",
            &json!({"taskId": "t3", "dispatchId": "d3", "outcome": "succeeded"}),
        )
        .unwrap();
        assert_eq!(orphaned["delivery"], "query_only");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn t046_http_delegation_roundtrip_and_caller_scope_rejection() {
        let root = std::env::temp_dir().join(format!(
            "zoder-zoder-mcp-e2e-{}-{}",
            std::process::id(),
            now_secs()
        ));
        std::fs::create_dir_all(&root).unwrap();
        for thread in [
            test_thread("p1", "claude-code", None, "Parent"),
            test_thread("c1", "codex", Some("p1"), "Secret child title"),
            test_thread("o1", "codex", None, "Hidden other"),
        ] {
            crate::thread_store::upsert(&root, thread).unwrap();
        }
        crate::orchestration::save_policy(
            &root,
            vec![crate::orchestration::DelegatePolicyTarget {
                backend_id: "codex".to_string(),
                trusted: true,
                enabled: true,
                delegable: true,
                models: vec!["gpt-5".to_string()],
            }],
        )
        .unwrap();
        let server = ZoderMcpServer::start_with_root(root.clone()).unwrap();
        let parent_token = server.issue_caller(
            CallerScope {
                backend_id: "claude-code".to_string(),
                incarnation: 1,
                thread_id: Some("p1".to_string()),
                cross_backend: false,
            },
            now_secs(),
            300,
        );
        let child_token = server.issue_caller(
            CallerScope {
                backend_id: "codex".to_string(),
                incarnation: 2,
                thread_id: Some("c1".to_string()),
                cross_backend: true,
            },
            now_secs(),
            300,
        );
        let call = |token: &str, name: &str, arguments: serde_json::Value| -> serde_json::Value {
            let body = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": name, "arguments": arguments }
            })
            .to_string();
            let reply = post(server.port, token, &body);
            let json_body = reply.split("\r\n\r\n").nth(1).unwrap_or("{}");
            serde_json::from_str(json_body).unwrap_or_else(|_| serde_json::json!({}))
        };

        // Caller-scope enforcement: parent only sees own subtree; reading a
        // cross-backend child is rejected without leaking its title.
        let listed = call(&parent_token, "thread_list", serde_json::json!({}));
        let listed_ids: Vec<&str> = listed["result"]["structuredContent"]["threads"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["threadId"].as_str().unwrap())
            .collect();
        assert_eq!(listed_ids, vec!["p1"]);
        let rejected = call(
            &parent_token,
            "thread_read",
            serde_json::json!({ "threadId": "c1" }),
        );
        let rejected_text = rejected.to_string();
        assert!(rejected["error"].is_object(), "{rejected_text}");
        assert!(!rejected_text.contains("Secret child title"));

        // Worker thread scope only sees its own subtree.
        let child_list = call(&child_token, "thread_list", serde_json::json!({}));
        let child_ids: Vec<&str> = child_list["result"]["structuredContent"]["threads"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["threadId"].as_str().unwrap())
            .collect();
        assert_eq!(child_ids, vec!["c1"]);
        assert!(call(
            &child_token,
            "thread_read",
            serde_json::json!({ "threadId": "p1" })
        )["error"]
            .is_object());

        // delegate_task over HTTP: persisted task/dispatch + child thread.
        let delegated = call(
            &parent_token,
            "delegate_task",
            serde_json::json!({
                "taskId": "t1",
                "dispatchId": "d1",
                "spec": "Inspect the repo",
                "backendId": "codex",
                "model": "gpt-5",
                "childThreadId": "child1"
            }),
        );
        assert_eq!(
            delegated["result"]["structuredContent"]["status"], "dispatched",
            "{delegated}"
        );
        // Idempotent duplicate taskId is rejected.
        let duplicate = call(
            &parent_token,
            "delegate_task",
            serde_json::json!({
                "taskId": "t1",
                "dispatchId": "d1b",
                "spec": "Inspect again",
                "backendId": "codex",
                "model": "gpt-5"
            }),
        );
        assert!(duplicate["error"].is_object());

        let worker_token = server.issue_caller(
            CallerScope {
                backend_id: "codex".to_string(),
                incarnation: 2,
                thread_id: Some("child1".to_string()),
                cross_backend: false,
            },
            now_secs(),
            300,
        );
        // Wrong worker cannot complete another dispatch.
        assert!(call(
            &child_token,
            "worker_done",
            serde_json::json!({"taskId": "t1", "dispatchId": "d1", "outcome": "succeeded"})
        )["error"]
            .is_object());
        let done = call(
            &worker_token,
            "worker_done",
            serde_json::json!({
                "taskId": "t1",
                "dispatchId": "d1",
                "outcome": "succeeded",
                "result": "all good"
            }),
        );
        assert_eq!(
            done["result"]["structuredContent"]["status"], "completed",
            "{done}"
        );
        assert_eq!(done["result"]["structuredContent"]["delivery"], "prompt");
        assert!(done["result"]["structuredContent"]["wakePrompt"]
            .as_str()
            .unwrap()
            .contains("委派任务回报"));
        let persisted_wake = crate::orchestration::pending_wakes(&root, Some("p1"))
            .unwrap()
            .into_iter()
            .find(|message| message.message_id == "wake-t1-d1")
            .expect("HTTP worker_done persists a pending wake addressed to the parent");
        assert_eq!(persisted_wake.delivery_state.as_deref(), Some("pending"));
        // Duplicate worker_done report is rejected.
        assert!(call(
            &worker_token,
            "worker_done",
            serde_json::json!({"taskId": "t1", "dispatchId": "d1", "outcome": "succeeded"})
        )["error"]
            .is_object());

        // Gate first answer wins; a conflicting answer is rejected.
        assert!(call(
            &parent_token,
            "task_gate_create",
            serde_json::json!({
                "taskId": "t1",
                "gateId": "g1",
                "question": "Ship?",
                "options": ["yes", "no"]
            })
        )["error"]
            .is_null());
        let resolved = call(
            &parent_token,
            "task_gate_resolve",
            serde_json::json!({"gateId": "g1", "answer": "yes"}),
        );
        assert_eq!(resolved["result"]["structuredContent"]["resolution"], "yes");
        assert_eq!(
            call(
                &parent_token,
                "task_gate_resolve",
                serde_json::json!({"gateId": "g1", "answer": "no"})
            )["error"]["message"],
            "answer_conflict"
        );
        std::fs::remove_dir_all(root).ok();
    }
}
