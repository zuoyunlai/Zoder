//! OAuth 2.1 + PKCE flow for HTTP MCP servers (P2 T030/T031).
//!
//! Tokens and refresh tokens are stored only in the Windows credential manager
//! (`secrets::mcp_oauth_account`), never in files, logs or ACP messages. The
//! authorization code flow uses a single-use loopback callback on a random
//! port, with a pasted-callback fallback; `state` and PKCE S256 are always
//! verified before exchanging a code.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use url::Url;

pub const CALLBACK_TIMEOUT_SECS: u64 = 120;
pub const EXPIRY_SKEW_SECS: u64 = 60;
const MAX_RESPONSE_BYTES: usize = 512 * 1024;

#[derive(Debug, PartialEq, Eq)]
enum BoundedReadError {
    TooLarge,
    Transport(String),
}

struct BodyBudget {
    bytes: Vec<u8>,
    limit: usize,
}

impl BodyBudget {
    fn new(limit: usize, expected: Option<u64>) -> Self {
        let capacity = expected.unwrap_or(0).min(limit as u64) as usize;
        Self {
            bytes: Vec::with_capacity(capacity),
            limit,
        }
    }

    fn push(&mut self, chunk: &[u8]) -> Result<(), BoundedReadError> {
        if chunk.len() > self.limit.saturating_sub(self.bytes.len()) {
            return Err(BoundedReadError::TooLarge);
        }
        self.bytes.extend_from_slice(chunk);
        Ok(())
    }

    fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

/// Streams an async response body while enforcing the cap on bytes actually
/// received. Checking `content_length` alone is insufficient because a server
/// may omit it or lie about it, and `Response::bytes()` buffers the whole body
/// before returning.
async fn read_limited_response(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, BoundedReadError> {
    let expected = response.content_length();
    if expected.is_some_and(|len| len > limit as u64) {
        return Err(BoundedReadError::TooLarge);
    }
    let mut budget = BodyBudget::new(limit, expected);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| BoundedReadError::Transport(error.to_string()))?
    {
        budget.push(&chunk)?;
    }
    Ok(budget.into_bytes())
}

/// Blocking counterpart of [`read_limited_response`] for the bridge refresh
/// path. Reads at most `limit + 1` bytes so an oversized body cannot be
/// buffered before the check.
fn read_limited_blocking(
    mut response: reqwest::blocking::Response,
    limit: usize,
) -> Result<Vec<u8>, BoundedReadError> {
    let expected = response.content_length();
    if expected.is_some_and(|len| len > limit as u64) {
        return Err(BoundedReadError::TooLarge);
    }
    let mut budget = BodyBudget::new(limit, expected);
    let mut buffer = [0u8; 16 * 1024];
    loop {
        let read = response
            .read(&mut buffer)
            .map_err(|error| BoundedReadError::Transport(error.to_string()))?;
        if read == 0 {
            break;
        }
        budget.push(&buffer[..read])?;
    }
    Ok(budget.into_bytes())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStart {
    pub auth_url: String,
    pub redirect_uri: String,
    pub state: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStatus {
    pub signed_in: bool,
    pub expires_at: Option<u64>,
    pub needs_reauth: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TokenSet {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TokenAction {
    Usable,
    NeedsRefresh,
    NeedsReauth,
}

#[derive(Clone, Debug, Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

#[derive(Clone, Debug)]
struct Metadata {
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
    revocation_endpoint: Option<String>,
}

#[derive(Debug)]
struct PendingFlow {
    host_id: String,
    server_id: String,
    verifier: String,
    redirect_uri: String,
    client_id: String,
    client_secret: Option<String>,
    token_endpoint: String,
    listener: Option<TcpListener>,
    /// Audit batch 3: flows the user never finished used to keep their PKCE
    /// verifier and bound loopback listener alive until the process exited.
    started_at: std::time::Instant,
}

/// A flow that was never completed is swept after twice the callback window:
/// the verifier is dead weight and the bound port is a local resource.
const PENDING_FLOW_TTL: std::time::Duration =
    std::time::Duration::from_secs(2 * CALLBACK_TIMEOUT_SECS);

/// Drops expired flows (closing their loopback listeners) before the caller
/// touches the map.
fn sweep_expired_flows(map: &mut HashMap<String, PendingFlow>) {
    let expired: Vec<String> = map
        .iter()
        .filter(|(_, flow)| flow.started_at.elapsed() >= PENDING_FLOW_TTL)
        .map(|(state, _)| state.clone())
        .collect();
    for state in expired {
        if let Some(mut flow) = map.remove(&state) {
            flow.listener.take();
        }
    }
}

#[derive(Clone, Debug)]
struct FlowSnapshot {
    host_id: String,
    server_id: String,
    verifier: String,
    redirect_uri: String,
    client_id: String,
    client_secret: Option<String>,
    token_endpoint: String,
}

fn pending_flows() -> &'static Mutex<HashMap<String, PendingFlow>> {
    static FLOWS: OnceLock<Mutex<HashMap<String, PendingFlow>>> = OnceLock::new();
    FLOWS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn random_bytes(len: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; len];
    rand::rng().fill_bytes(&mut bytes);
    bytes
}

pub fn code_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

pub fn pkce_pair() -> (String, String) {
    let verifier = URL_SAFE_NO_PAD.encode(random_bytes(32));
    let challenge = code_challenge(&verifier);
    (verifier, challenge)
}

pub fn random_state() -> String {
    URL_SAFE_NO_PAD.encode(random_bytes(24))
}

pub fn parse_callback(input: &str, expected_state: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("回调地址为空".to_string());
    }
    let url = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Url::parse(trimmed).map_err(|_| "回调地址不是有效的 URL".to_string())?
    } else {
        let query = trimmed.trim_start_matches('?');
        Url::parse(&format!("http://127.0.0.1/callback?{query}"))
            .map_err(|_| "回调内容不是有效的 URL".to_string())?
    };
    let mut code = None;
    let mut state = None;
    let mut error = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "code" => code = Some(value.into_owned()),
            "state" => state = Some(value.into_owned()),
            "error" => error = Some(value.into_owned()),
            _ => {}
        }
    }
    if let Some(error) = error {
        return Err(format!("授权服务器拒绝：{error}"));
    }
    if state.as_deref() != Some(expected_state) {
        return Err("state 不匹配，已拒绝回调".to_string());
    }
    code.filter(|value| !value.is_empty())
        .ok_or_else(|| "回调缺少 code".to_string())
}

pub fn parse_token_response(body: &str, now: u64) -> Result<TokenSet, String> {
    let parsed: TokenResponse =
        serde_json::from_str(body).map_err(|_| "授权服务器返回了无效的令牌响应".to_string())?;
    if parsed.access_token.is_empty() {
        return Err("授权服务器返回了空令牌".to_string());
    }
    Ok(TokenSet {
        access_token: parsed.access_token,
        refresh_token: parsed.refresh_token.filter(|value| !value.is_empty()),
        expires_at: parsed.expires_in.map(|seconds| now.saturating_add(seconds)),
    })
}

pub fn token_action(expires_at: Option<u64>, has_refresh: bool, now: u64) -> TokenAction {
    match expires_at {
        None => TokenAction::Usable,
        Some(expires_at) if expires_at > now.saturating_add(EXPIRY_SKEW_SECS) => {
            TokenAction::Usable
        }
        Some(_) if has_refresh => TokenAction::NeedsRefresh,
        Some(_) => TokenAction::NeedsReauth,
    }
}

fn valid_endpoint(endpoint: &str) -> bool {
    let Ok(url) = Url::parse(endpoint) else {
        return false;
    };
    match url.scheme() {
        "https" => true,
        "http" => matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1")),
        _ => false,
    }
}

fn build_authorize_url(
    metadata: &Metadata,
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String, String> {
    let mut url = Url::parse(&metadata.authorization_endpoint)
        .map_err(|_| "授权端点不是有效的 URL".to_string())?;
    if !valid_endpoint(&metadata.authorization_endpoint) {
        return Err("授权端点必须使用 HTTPS".to_string());
    }
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(url.into())
}

async fn fetch_json(client: &reqwest::Client, url: &str) -> Result<serde_json::Value, String> {
    if !valid_endpoint(url) {
        return Err("元数据地址必须使用 HTTPS".to_string());
    }
    let response = client
        .get(url)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|error| format!("无法获取授权元数据：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("授权元数据请求失败：{}", response.status()));
    }
    let bytes = read_limited_response(response, MAX_RESPONSE_BYTES)
        .await
        .map_err(|error| match error {
            BoundedReadError::TooLarge => "授权元数据过大".to_string(),
            BoundedReadError::Transport(message) => {
                format!("无法读取授权元数据：{message}")
            }
        })?;
    serde_json::from_slice(&bytes).map_err(|_| "授权元数据不是有效的 JSON".to_string())
}

async fn discover_metadata(client: &reqwest::Client, server_url: &str) -> Result<Metadata, String> {
    let server = Url::parse(server_url).map_err(|_| "MCP 地址不是有效的 URL".to_string())?;
    if !valid_endpoint(server_url) {
        return Err("MCP 地址必须使用 HTTPS".to_string());
    }
    let origin = format!(
        "{}://{}{}",
        server.scheme(),
        server.host_str().unwrap_or_default(),
        server
            .port()
            .map(|port| format!(":{port}"))
            .unwrap_or_default()
    );
    let resource_meta_url = format!("{origin}/.well-known/oauth-protected-resource");
    let issuer = match fetch_json(client, &resource_meta_url).await {
        Ok(value) => value
            .get("authorization_servers")
            .and_then(|servers| servers.as_array())
            .and_then(|servers| servers.first())
            .and_then(|server| server.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| origin.clone()),
        Err(_) => origin.clone(),
    };
    let issuer = issuer.trim_end_matches('/').to_string();
    let candidates = [
        format!("{issuer}/.well-known/oauth-authorization-server"),
        format!("{issuer}/.well-known/openid-configuration"),
    ];
    let mut last_error = "未找到授权服务器元数据".to_string();
    for candidate in candidates {
        match fetch_json(client, &candidate).await {
            Ok(value) => {
                let authorization_endpoint = value
                    .get("authorization_endpoint")
                    .and_then(|item| item.as_str())
                    .unwrap_or("")
                    .to_string();
                let token_endpoint = value
                    .get("token_endpoint")
                    .and_then(|item| item.as_str())
                    .unwrap_or("")
                    .to_string();
                if authorization_endpoint.is_empty() || token_endpoint.is_empty() {
                    last_error = "授权服务器元数据缺少端点".to_string();
                    continue;
                }
                if !valid_endpoint(&token_endpoint) {
                    return Err("令牌端点必须使用 HTTPS".to_string());
                }
                return Ok(Metadata {
                    authorization_endpoint,
                    token_endpoint,
                    registration_endpoint: value
                        .get("registration_endpoint")
                        .and_then(|item| item.as_str())
                        .map(str::to_string),
                    revocation_endpoint: value
                        .get("revocation_endpoint")
                        .and_then(|item| item.as_str())
                        .map(str::to_string),
                });
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

async fn register_client(
    client: &reqwest::Client,
    metadata: &Metadata,
    redirect_uri: &str,
) -> Result<(String, Option<String>), String> {
    let endpoint = metadata
        .registration_endpoint
        .as_deref()
        .ok_or_else(|| "授权服务器不支持动态客户端注册".to_string())?;
    // Audit C11: every other endpoint from the metadata goes through this
    // check; the registration POST (which carries the redirect_uri) did not.
    if !valid_endpoint(endpoint) {
        return Err("注册端点无效".to_string());
    }
    let response = client
        .post(endpoint)
        .timeout(Duration::from_secs(10))
        .json(&serde_json::json!({
            "client_name": "Zoder",
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none"
        }))
        .send()
        .await
        .map_err(|error| format!("动态客户端注册失败：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("动态客户端注册失败：{}", response.status()));
    }
    let bytes = read_limited_response(response, MAX_RESPONSE_BYTES)
        .await
        .map_err(|error| match error {
            BoundedReadError::TooLarge => "客户端注册响应过大".to_string(),
            BoundedReadError::Transport(message) => {
                format!("无法读取客户端注册响应：{message}")
            }
        })?;
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "客户端注册响应无效".to_string())?;
    let client_id = value
        .get("client_id")
        .and_then(|item| item.as_str())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "客户端注册响应缺少 client_id".to_string())?
        .to_string();
    let client_secret = value
        .get("client_secret")
        .and_then(|item| item.as_str())
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Ok((client_id, client_secret))
}

async fn post_token(
    client: &reqwest::Client,
    token_endpoint: &str,
    form: &[(&str, &str)],
    client_secret: Option<&str>,
) -> Result<TokenSet, String> {
    let mut request = client
        .post(token_endpoint)
        .timeout(Duration::from_secs(15))
        .form(form);
    if let Some(secret) = client_secret {
        request = request.basic_auth(
            form.iter()
                .find(|(key, _)| *key == "client_id")
                .map(|(_, value)| *value)
                .unwrap_or_default(),
            Some(secret),
        );
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("令牌请求失败：{error}"))?;
    let status = response.status();
    let bytes = read_limited_response(response, MAX_RESPONSE_BYTES)
        .await
        .map_err(|error| match error {
            BoundedReadError::TooLarge => "令牌响应过大".to_string(),
            BoundedReadError::Transport(message) => {
                format!("无法读取令牌响应：{message}")
            }
        })?;
    let body = String::from_utf8_lossy(&bytes);
    if !status.is_success() {
        return Err(format!("令牌请求被拒绝：{status}"));
    }
    parse_token_response(&body, now_secs())
}

fn store_tokens(host_id: &str, server_id: &str, tokens: &TokenSet) -> Result<(), String> {
    crate::secrets::set_mcp_oauth(host_id, server_id, "token", &tokens.access_token)?;
    if let Some(refresh) = tokens.refresh_token.as_deref() {
        crate::secrets::set_mcp_oauth(host_id, server_id, "refresh", refresh)?;
    }
    match tokens.expires_at {
        Some(expires_at) => crate::secrets::set_mcp_oauth(
            host_id,
            server_id,
            "expires_at",
            &expires_at.to_string(),
        )?,
        None => crate::secrets::clear_mcp_oauth(host_id, server_id, "expires_at")?,
    }
    Ok(())
}

pub(crate) fn clear_tokens(host_id: &str, server_id: &str) {
    for kind in [
        "token",
        "refresh",
        "expires_at",
        "client_id",
        "client_secret",
        "token_endpoint",
        "revocation_endpoint",
    ] {
        let _ = crate::secrets::clear_mcp_oauth(host_id, server_id, kind);
    }
}

fn cached_metadata(
    host_id: &str,
    server_id: &str,
) -> Option<(String, String, Option<String>, Option<String>)> {
    let client_id = crate::secrets::get_mcp_oauth(host_id, server_id, "client_id")?;
    let token_endpoint = crate::secrets::get_mcp_oauth(host_id, server_id, "token_endpoint")?;
    let client_secret = crate::secrets::get_mcp_oauth(host_id, server_id, "client_secret");
    let revocation_endpoint =
        crate::secrets::get_mcp_oauth(host_id, server_id, "revocation_endpoint");
    Some((
        client_id,
        token_endpoint,
        client_secret,
        revocation_endpoint,
    ))
}

fn accept_loopback(listener: TcpListener, expected_state: &str) -> Result<String, String> {
    let deadline = std::time::Instant::now() + Duration::from_secs(CALLBACK_TIMEOUT_SECS);
    loop {
        let remaining = deadline
            .checked_duration_since(std::time::Instant::now())
            .ok_or_else(|| "等待授权回调超时".to_string())?;
        let listener = listener.try_clone().map_err(|error| error.to_string())?;
        listener
            .set_nonblocking(true)
            .map_err(|error| error.to_string())?;
        match listener.accept() {
            Ok((mut stream, _)) => {
                stream.set_nonblocking(false).ok();
                stream.set_read_timeout(Some(Duration::from_secs(5))).ok();
                let head = crate::local_http::read_head(&mut stream).unwrap_or_default();
                let target = crate::local_http::request_line(&head)
                    .map(|(_, target)| target.to_string())
                    .unwrap_or_default();
                let query = target.split_once('?').map(|(_, query)| query).unwrap_or("");
                let body =
                    "<!doctype html><meta charset=\"utf-8\"><p>授权完成，可以关闭此窗口。</p>";
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
                return parse_callback(query, expected_state);
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(25).min(remaining));
            }
            Err(error) => return Err(format!("等待授权回调失败：{error}")),
        }
    }
}

/// Opens a URL in the default browser. Only HTTPS authorization URLs are
/// accepted so a malformed endpoint can never launch an arbitrary scheme.
#[cfg(windows)]
pub fn open_browser(url: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let parsed = Url::parse(url).map_err(|_| "授权地址无效".to_string())?;
    if parsed.scheme() != "https" {
        return Err("只允许打开 HTTPS 授权地址".to_string());
    }
    let verb: Vec<u16> = "open\0".encode_utf16().collect();
    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: both strings are NUL-terminated UTF-16 buffers that outlive the call.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result as isize > 32 {
        Ok(())
    } else {
        Err("无法打开默认浏览器".to_string())
    }
}

#[tauri::command]
pub async fn mcp_oauth_begin(host_id: String, server_id: String) -> Result<AuthStart, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    let registry = crate::mcp_registry::load_registry(&crate::data_root()?)?;
    let entry = registry
        .entries
        .iter()
        .find(|entry| entry.host_id == host_id && entry.server_id == server_id)
        .ok_or_else(|| "MCP 服务器不存在".to_string())?;
    if entry.transport != "http" || entry.url.is_empty() {
        return Err("只有 HTTP MCP 服务器支持 OAuth".to_string());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| error.to_string())?;
    let metadata = discover_metadata(&client, &entry.url).await?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let (client_id, client_secret) = register_client(&client, &metadata, &redirect_uri).await?;
    let (verifier, challenge) = pkce_pair();
    let state = random_state();
    let auth_url = build_authorize_url(&metadata, &client_id, &redirect_uri, &state, &challenge)?;
    crate::secrets::set_mcp_oauth(&host_id, &server_id, "client_id", &client_id)?;
    if let Some(secret) = client_secret.as_deref() {
        crate::secrets::set_mcp_oauth(&host_id, &server_id, "client_secret", secret)?;
    }
    crate::secrets::set_mcp_oauth(
        &host_id,
        &server_id,
        "token_endpoint",
        &metadata.token_endpoint,
    )?;
    if let Some(revocation) = metadata.revocation_endpoint.as_deref() {
        crate::secrets::set_mcp_oauth(&host_id, &server_id, "revocation_endpoint", revocation)?;
    }
    let mut map = pending_flows()
        .lock()
        .map_err(|_| "OAuth 状态锁不可用".to_string())?;
    sweep_expired_flows(&mut map);
    map.insert(
        state.clone(),
        PendingFlow {
            host_id,
            server_id,
            verifier,
            redirect_uri: redirect_uri.clone(),
            client_id,
            client_secret,
            token_endpoint: metadata.token_endpoint,
            listener: Some(listener),
            started_at: std::time::Instant::now(),
        },
    );
    open_browser(&auth_url)?;
    Ok(AuthStart {
        auth_url,
        redirect_uri,
        state,
    })
}

async fn finish_flow(state: &str, callback: &str) -> Result<OAuthStatus, String> {
    let flow = {
        let guard = pending_flows()
            .lock()
            .map_err(|_| "OAuth 状态锁不可用".to_string())?;
        let pending = guard
            .get(state)
            .ok_or_else(|| "授权流程已过期或不存在".to_string())?;
        FlowSnapshot {
            host_id: pending.host_id.clone(),
            server_id: pending.server_id.clone(),
            verifier: pending.verifier.clone(),
            redirect_uri: pending.redirect_uri.clone(),
            client_id: pending.client_id.clone(),
            client_secret: pending.client_secret.clone(),
            token_endpoint: pending.token_endpoint.clone(),
        }
    };
    let code = parse_callback(callback, state)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| error.to_string())?;
    let form = [
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("redirect_uri", flow.redirect_uri.as_str()),
        ("client_id", flow.client_id.as_str()),
        ("code_verifier", flow.verifier.as_str()),
    ];
    let tokens = post_token(
        &client,
        &flow.token_endpoint,
        &form,
        flow.client_secret.as_deref(),
    )
    .await?;
    store_tokens(&flow.host_id, &flow.server_id, &tokens)?;
    pending_flows()
        .lock()
        .map_err(|_| "OAuth 状态锁不可用".to_string())?
        .remove(state);
    status_for(&flow.host_id, &flow.server_id)
}

fn status_for(host_id: &str, server_id: &str) -> Result<OAuthStatus, String> {
    let token = crate::secrets::get_mcp_oauth(host_id, server_id, "token");
    let refresh = crate::secrets::get_mcp_oauth(host_id, server_id, "refresh").is_some();
    let expires_at = crate::secrets::get_mcp_oauth(host_id, server_id, "expires_at")
        .and_then(|value| value.parse::<u64>().ok());
    let signed_in = token.is_some();
    let action = if signed_in {
        token_action(expires_at, refresh, now_secs())
    } else {
        TokenAction::NeedsReauth
    };
    Ok(OAuthStatus {
        signed_in,
        expires_at,
        needs_reauth: signed_in && action == TokenAction::NeedsReauth,
    })
}

#[tauri::command]
pub async fn mcp_oauth_complete_loopback(state: String) -> Result<OAuthStatus, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    let listener = pending_flows()
        .lock()
        .map_err(|_| "OAuth 状态锁不可用".to_string())?
        .get_mut(&state)
        .and_then(|flow| flow.listener.take())
        .ok_or_else(|| "没有等待中的回环回调".to_string())?;
    let expected = state.clone();
    let callback =
        tauri::async_runtime::spawn_blocking(move || accept_loopback(listener, &expected))
            .await
            .map_err(|error| error.to_string())??;
    finish_flow(&state, &callback).await
}

#[tauri::command]
pub async fn mcp_oauth_complete_paste(
    state: String,
    callback: String,
) -> Result<OAuthStatus, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    finish_flow(&state, &callback).await
}

/// Blocking refresh used by the ACP bridge (which runs on its own OS threads
/// outside the async runtime) before wiring an HTTP MCP session.
pub fn refresh_blocking(host_id: &str, server_id: &str) -> Result<TokenSet, String> {
    let Some(refresh) = crate::secrets::get_mcp_oauth(host_id, server_id, "refresh") else {
        return Err("需要重新授权：没有可用的刷新令牌".to_string());
    };
    let Some((client_id, token_endpoint, client_secret, _)) = cached_metadata(host_id, server_id)
    else {
        return Err("需要重新授权：缺少客户端信息".to_string());
    };
    if !valid_endpoint(&token_endpoint) {
        return Err("令牌端点无效".to_string());
    }
    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?;
    let mut request = client.post(&token_endpoint).form(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh.as_str()),
        ("client_id", client_id.as_str()),
    ]);
    if let Some(secret) = client_secret.as_deref() {
        request = request.basic_auth(&client_id, Some(secret));
    }
    let response = request
        .send()
        .map_err(|error| format!("刷新令牌请求失败：{error}"))?;
    let status = response.status();
    let bytes =
        read_limited_blocking(response, MAX_RESPONSE_BYTES).map_err(|error| match error {
            BoundedReadError::TooLarge => "令牌响应过大".to_string(),
            BoundedReadError::Transport(message) => {
                format!("无法读取刷新响应：{message}")
            }
        })?;
    if !status.is_success() {
        return Err("需要重新授权：刷新令牌被拒绝".to_string());
    }
    let tokens = parse_token_response(&String::from_utf8_lossy(&bytes), now_secs())?;
    store_tokens(host_id, server_id, &tokens)?;
    Ok(tokens)
}

/// Token provider for the ACP bridge: usable tokens are returned as-is;
/// expired tokens are refreshed first, and an unrecoverable failure resolves to
/// `None` so the session request is rejected instead of carrying a stale token.
pub fn token_for_bridge(host_id: &str, server_id: &str) -> Option<String> {
    let token = crate::secrets::get_mcp_oauth(host_id, server_id, "token")?;
    let refresh = crate::secrets::get_mcp_oauth(host_id, server_id, "refresh").is_some();
    let expires_at = crate::secrets::get_mcp_oauth(host_id, server_id, "expires_at")
        .and_then(|value| value.parse::<u64>().ok());
    match token_action(expires_at, refresh, now_secs()) {
        TokenAction::Usable => Some(token),
        TokenAction::NeedsRefresh => refresh_blocking(host_id, server_id)
            .ok()
            .map(|tokens| tokens.access_token),
        TokenAction::NeedsReauth => None,
    }
}

#[tauri::command]
pub fn mcp_oauth_status(host_id: String, server_id: String) -> Result<OAuthStatus, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    status_for(&host_id, &server_id)
}

pub async fn refresh_for(host_id: &str, server_id: &str) -> Result<TokenSet, String> {
    let Some(refresh) = crate::secrets::get_mcp_oauth(host_id, server_id, "refresh") else {
        return Err("需要重新授权：没有可用的刷新令牌".to_string());
    };
    let Some((client_id, token_endpoint, client_secret, _)) = cached_metadata(host_id, server_id)
    else {
        return Err("需要重新授权：缺少客户端信息".to_string());
    };
    if !valid_endpoint(&token_endpoint) {
        return Err("令牌端点无效".to_string());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| error.to_string())?;
    let tokens = post_token(
        &client,
        &token_endpoint,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh.as_str()),
            ("client_id", client_id.as_str()),
        ],
        client_secret.as_deref(),
    )
    .await?;
    store_tokens(host_id, server_id, &tokens)?;
    Ok(tokens)
}

#[tauri::command]
pub async fn mcp_oauth_refresh(host_id: String, server_id: String) -> Result<OAuthStatus, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    refresh_for(&host_id, &server_id).await?;
    status_for(&host_id, &server_id)
}

#[tauri::command]
pub async fn mcp_oauth_sign_out(host_id: String, server_id: String) -> Result<(), String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    if let (Some(token), Some((_, _, _, Some(revocation)))) = (
        crate::secrets::get_mcp_oauth(&host_id, &server_id, "token"),
        cached_metadata(&host_id, &server_id),
    ) {
        if valid_endpoint(&revocation) {
            if let Ok(client) = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
            {
                let _ = client
                    .post(&revocation)
                    .timeout(Duration::from_secs(10))
                    .form(&[
                        ("token", token.as_str()),
                        ("token_type_hint", "access_token"),
                    ])
                    .send()
                    .await;
            }
        }
    }
    clear_tokens(&host_id, &server_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_vector() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            code_challenge(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let (verifier, challenge) = pkce_pair();
        assert!(verifier.len() >= 43);
        assert_eq!(code_challenge(&verifier), challenge);
        assert_ne!(random_state(), random_state());
    }

    #[test]
    fn callback_parsing_enforces_state_and_supports_paste() {
        let code =
            parse_callback("http://127.0.0.1:4000/callback?code=abc123&state=s1", "s1").unwrap();
        assert_eq!(code, "abc123");
        // Pasted query fragment works too.
        assert_eq!(parse_callback("code=xyz&state=s1", "s1").unwrap(), "xyz");
        assert!(parse_callback("code=abc&state=wrong", "s1")
            .unwrap_err()
            .contains("state"));
        assert!(
            parse_callback("http://127.0.0.1/cb?error=access_denied&state=s1", "s1")
                .unwrap_err()
                .contains("access_denied")
        );
        assert!(parse_callback("code=&state=s1", "s1").is_err());
    }

    #[test]
    fn expiry_prefers_refresh_and_reports_reauth_when_refresh_is_missing() {
        assert_eq!(token_action(None, false, 100), TokenAction::Usable);
        assert_eq!(token_action(Some(1000), false, 100), TokenAction::Usable);
        assert_eq!(
            token_action(Some(130), true, 100),
            TokenAction::NeedsRefresh
        );
        assert_eq!(
            token_action(Some(130), false, 100),
            TokenAction::NeedsReauth
        );
        let tokens = parse_token_response(
            r#"{"access_token":"a","refresh_token":"r","expires_in":3600}"#,
            100,
        )
        .unwrap();
        assert_eq!(tokens.expires_at, Some(3700));
        assert_eq!(tokens.refresh_token.as_deref(), Some("r"));
        assert!(parse_token_response(r#"{"access_token":""}"#, 100).is_err());
    }

    #[test]
    fn authorize_url_has_pkce_state_and_rejects_insecure_endpoints() {
        let metadata = Metadata {
            authorization_endpoint: "https://auth.example.test/authorize".to_string(),
            token_endpoint: "https://auth.example.test/token".to_string(),
            registration_endpoint: None,
            revocation_endpoint: None,
        };
        let url = build_authorize_url(
            &metadata,
            "client-1",
            "http://127.0.0.1:5555/callback",
            "state-1",
            "challenge-1",
        )
        .unwrap();
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("state=state-1"));
        assert!(url.contains("code_challenge=challenge-1"));
        let insecure = Metadata {
            authorization_endpoint: "http://auth.example.test/authorize".to_string(),
            ..metadata
        };
        assert!(
            build_authorize_url(&insecure, "c", "http://127.0.0.1:5555/callback", "s", "ch")
                .is_err()
        );
        assert!(valid_endpoint("http://127.0.0.1:8080/token"));
        assert!(!valid_endpoint("javascript:alert(1)"));
    }

    fn chunked_server(body: Vec<u8>) -> String {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 1024];
            let _ = stream.read(&mut request);
            let head =
                b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(head);
            let _ = write!(stream, "{:x}\r\n", body.len());
            let _ = stream.write_all(&body);
            let _ = stream.write_all(b"\r\n0\r\n\r\n");
            let _ = stream.flush();
        });
        format!("http://127.0.0.1:{port}/")
    }

    #[test]
    fn response_readers_accept_bodies_within_the_limit() {
        let body = vec![b'y'; 8];
        let url = chunked_server(body.clone());
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let response = client.get(url).send().unwrap();
        assert_eq!(read_limited_blocking(response, 16).unwrap(), body);

        let url = chunked_server(vec![b'y'; 8]);
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let result = tauri::async_runtime::block_on(async move {
            let response = client.get(url).send().await.unwrap();
            read_limited_response(response, 16).await
        });
        assert_eq!(result.unwrap(), vec![b'y'; 8]);
    }

    #[test]
    fn response_readers_stop_at_the_byte_limit() {
        let body = vec![b'x'; 64];
        let url = chunked_server(body.clone());
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let response = client.get(url).send().unwrap();
        assert_eq!(
            read_limited_blocking(response, 16),
            Err(BoundedReadError::TooLarge)
        );

        let url = chunked_server(body);
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let result = tauri::async_runtime::block_on(async move {
            let response = client.get(url).send().await.unwrap();
            read_limited_response(response, 16).await
        });
        assert_eq!(result, Err(BoundedReadError::TooLarge));
    }
}
