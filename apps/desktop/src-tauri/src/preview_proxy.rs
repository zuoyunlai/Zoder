use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(test)]
use std::thread;
use std::time::Duration;

const MAX_HEAD: usize = 32 * 1024;
const MAX_BODY: usize = 8 * 1024 * 1024;
/// Audit C4: bound for buffering the upstream response head before it is
/// relayed.
const MAX_UPSTREAM_HEAD: usize = 64 * 1024;
const MAX_CONNECTIONS: usize = 16;
const MAX_TICKETS: usize = 16;
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(10);

pub fn validate_preview_port(port: u16, blocked: &[u16]) -> Result<u16, String> {
    if port == 0 {
        return Err("预览端口无效".to_string());
    }
    if blocked.contains(&port) {
        return Err("不能预览应用自身或控制端口".to_string());
    }
    Ok(port)
}

pub struct PreviewProxy {
    pub port: u16,
    allowed: Arc<Mutex<Vec<(String, u16)>>>,
    stop: Arc<AtomicBool>,
}

impl PreviewProxy {
    pub fn start() -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        let allowed = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        crate::local_http::serve_limited(
            listener,
            Arc::clone(&stop),
            Arc::clone(&allowed),
            MAX_CONNECTIONS,
            |stream, allowed: Arc<Mutex<Vec<(String, u16)>>>| {
                let _ = handle_client(stream, &allowed);
            },
        );
        Ok(Self {
            port,
            allowed,
            stop,
        })
    }

    pub fn register(&self, port: u16, blocked: &[u16]) -> Result<PreviewTarget, String> {
        let port = validate_preview_port(port, blocked)?;
        let ticket = crate::goose::generate_token();
        let mut allowed = self
            .allowed
            .lock()
            .map_err(|_| "预览状态不可用".to_string())?;
        if allowed.len() >= MAX_TICKETS {
            allowed.remove(0);
        }
        allowed.push((ticket.clone(), port));
        Ok(PreviewTarget {
            url: format!("http://127.0.0.1:{}/{}/", self.port, ticket),
            port,
            ticket,
        })
    }

    pub fn clear(&self) {
        if let Ok(mut allowed) = self.allowed.lock() {
            allowed.clear();
        }
    }
}

impl Drop for PreviewProxy {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct PreviewTarget {
    pub url: String,
    pub port: u16,
    pub ticket: String,
}

pub struct PreviewState {
    pub proxy: PreviewProxy,
    last: Mutex<Option<PreviewTarget>>,
}

impl PreviewState {
    pub fn new(proxy: PreviewProxy) -> Self {
        Self {
            proxy,
            last: Mutex::new(None),
        }
    }
}

#[tauri::command]
pub fn preview_open(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::goose::BackendState>,
    preview: tauri::State<'_, PreviewState>,
    port: u16,
) -> Result<PreviewTarget, String> {
    crate::features::require(crate::features::PREVIEW)?;
    use tauri::Manager;

    crate::workspace_scope::require_local_scope(&state)?;

    let blocked = blocked_preview_ports(
        state.proxy_port(),
        state.port.load(Ordering::SeqCst),
        app.try_state::<crate::local_control::LocalControlState>()
            .and_then(|state| state.port()),
        active_upstream_port(&state),
    );
    let target = preview.proxy.register(port, &blocked)?;
    if let Ok(mut last) = preview.last.lock() {
        *last = Some(target.clone());
    }
    Ok(target)
}

/// Every loopback port a preview page must not be pointed at: the app's own
/// listeners. Reaching any of them directly would skip the bridge's one-time
/// ticket and its audit, which is the whole reason this list exists.
fn blocked_preview_ports(
    bridge_port: Option<u16>,
    sidecar_port: u16,
    local_control_port: Option<u16>,
    upstream_port: Option<u16>,
) -> Vec<u16> {
    let mut blocked: Vec<u16> = bridge_port.into_iter().collect();
    if sidecar_port != 0 {
        blocked.push(sidecar_port);
    }
    blocked.extend(local_control_port);
    // R5 F4: the external backend's own endpoint belongs here for the same reason
    // the bridge does. `preview_open` used to stop at the bridge, sidecar and
    // local-control ports, so a preview page could dial the agent directly.
    blocked.extend(upstream_port);
    blocked
}

/// The loopback port the active external profile dials, when it dials one at all.
/// A `wss://agent.example.com` profile has no local port, and writing its remote
/// port number into `blocked` would blacklist an unrelated local service that
/// happens to share the number; stdio, SSH and bundled profiles listen on nothing.
/// The scheme's default port counts, since `ws://localhost/acp` *is* port 80 here.
fn upstream_loopback_port(profile: &crate::backend::BackendProfile) -> Option<u16> {
    let crate::backend::BackendTransport::WebSocket { url, .. } = &profile.transport else {
        return None;
    };
    let parsed = url::Url::parse(url).ok()?;
    let host = parsed
        .host_str()
        .map(|host| host.trim_start_matches('[').trim_end_matches(']'))
        .unwrap_or("");
    if !matches!(host, "127.0.0.1" | "localhost" | "::1") {
        return None;
    }
    match parsed.scheme() {
        "ws" => Some(parsed.port().unwrap_or(80)),
        "wss" => Some(parsed.port().unwrap_or(443)),
        _ => None,
    }
}

/// Resolves the active profile through `backends.json`. A failed read or an
/// unknown profile yields `None` rather than an error: this list is defence in
/// depth, and refusing every preview because the profile file was unreadable would
/// trade one outage for another.
fn active_upstream_port(state: &crate::goose::BackendState) -> Option<u16> {
    let active = state.active_backend();
    if !active.is_external() {
        return None;
    }
    let root = crate::data_root().ok()?;
    let file = crate::backend::load(&root).ok()?;
    let profile = file
        .profiles
        .iter()
        .find(|profile| profile.id == active.id())?;
    upstream_loopback_port(profile)
}

#[tauri::command]
pub fn preview_status(
    state: tauri::State<'_, crate::goose::BackendState>,
    preview: tauri::State<'_, PreviewState>,
) -> Result<Option<PreviewTarget>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    Ok(preview.last.lock().ok().and_then(|last| last.clone()))
}

/// Releases the preview proxy and the last target. Shared by the command and
/// the Preview kill switch (audit S4).
pub(crate) fn clear_preview_state(preview: &PreviewState) {
    preview.proxy.clear();
    if let Ok(mut last) = preview.last.lock() {
        *last = None;
    }
}

#[tauri::command]
pub fn preview_close(preview: tauri::State<'_, PreviewState>) -> Result<(), String> {
    // R5 F3: unguarded on purpose -- closing the loopback listener takes no path, and
    // refusing it held the port open for the whole remote session while
    // `void closePreview()` in App.tsx turned the refusal into an unhandled rejection.
    clear_preview_state(&preview);
    Ok(())
}

fn handle_client(
    mut client: TcpStream,
    allowed: &Arc<Mutex<Vec<(String, u16)>>>,
) -> std::io::Result<()> {
    client.set_read_timeout(Some(UPSTREAM_TIMEOUT))?;
    client.set_write_timeout(Some(UPSTREAM_TIMEOUT))?;
    let (head, body) = read_request(&mut client)?;
    let Some((method, target, _version)) = request_line(&head) else {
        return crate::local_http::respond_empty(&mut client, 400, "Bad Request");
    };
    // Bodies are forwarded verbatim and only sized by Content-Length; a
    // chunked body would reach the dev server as a half-written request.
    if crate::local_http::header_value(&head, "transfer-encoding").is_some() {
        return crate::local_http::respond_empty(&mut client, 400, "Bad Request");
    }
    let (path, query) = match target.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (target, None),
    };
    let mut segments = path.trim_start_matches('/').splitn(2, '/');
    let ticket = segments.next().unwrap_or("");
    let rest = segments.next().unwrap_or("");

    let upstream_port = allowed.lock().ok().and_then(|entries| {
        entries
            .iter()
            .find(|(candidate, _)| crate::local_control::token_matches(candidate, ticket))
            .map(|(_, port)| *port)
    });
    let Some(port) = upstream_port else {
        return crate::local_http::respond_empty(&mut client, 403, "Forbidden");
    };

    let forwarded_path = match (rest.is_empty(), query) {
        (true, None) => "/".to_string(),
        (true, Some(query)) => format!("/?{query}"),
        (false, None) => format!("/{rest}"),
        (false, Some(query)) => format!("/{rest}?{query}"),
    };
    let rewritten = rewrite_request(&head, method, &forwarded_path, port);
    let mut upstream = match TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_secs(5),
    ) {
        Ok(stream) => stream,
        Err(_) => return crate::local_http::respond_empty(&mut client, 502, "Bad Gateway"),
    };
    upstream.set_read_timeout(Some(UPSTREAM_TIMEOUT))?;
    upstream.set_write_timeout(Some(UPSTREAM_TIMEOUT))?;
    upstream.write_all(rewritten.as_bytes())?;
    if !body.is_empty() {
        upstream.write_all(&body)?;
    }
    upstream.flush()?;

    // Audit C4: the whole response used to be buffered until EOF or the 10 s
    // timeout, so streaming upstreams (SSE, chunked dev servers) hung the
    // preview tab and WebSocket upgrades dead-ended. Relay the head, then
    // stream the body chunk by chunk; upgrade requests are refused with 501
    // instead of being swallowed.
    let mut buffer = [0u8; 8192];
    let mut head: Vec<u8> = Vec::new();
    loop {
        match upstream.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                head.extend_from_slice(&buffer[..read]);
                if crate::local_http::find_header_end(&head).is_some()
                    || head.len() > MAX_UPSTREAM_HEAD
                {
                    break;
                }
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                break;
            }
            Err(error) => return Err(error),
        }
    }
    let upgraded = head
        .split(|byte| *byte == b'\n')
        .next()
        .map(|line| line.starts_with(b"HTTP/1.1 101") || line.starts_with(b"HTTP/1.0 101"))
        .unwrap_or(false);
    if upgraded {
        return crate::local_http::respond_empty(&mut client, 501, "Not Implemented");
    }
    client.write_all(&head)?;
    client.flush()?;

    let mut total = head.len();
    loop {
        match upstream.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                total += read;
                if total > MAX_BODY {
                    break;
                }
                client.write_all(&buffer[..read])?;
                client.flush()?;
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                break;
            }
            Err(error) => return Err(error),
        }
    }
    client.flush()
}

fn request_line(head: &str) -> Option<(&str, &str, &str)> {
    let line = head.lines().next()?;
    let mut parts = line.split_whitespace();
    Some((parts.next()?, parts.next()?, parts.next()?))
}

fn rewrite_request(head: &str, method: &str, path: &str, port: u16) -> String {
    let mut output = format!("{method} {path} HTTP/1.1\r\n");
    for line in head.lines().skip(1) {
        if line.is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("host:") {
            output.push_str(&format!("Host: 127.0.0.1:{port}\r\n"));
        } else if lower.starts_with("connection:")
            || lower.starts_with("proxy-connection:")
            || lower.starts_with("keep-alive:")
        {
            continue;
        } else {
            output.push_str(line);
            output.push_str("\r\n");
        }
    }
    output.push_str("Connection: close\r\n\r\n");
    output
}

fn content_length(head: &str) -> Option<usize> {
    crate::local_http::header_value(head, "content-length")?
        .parse()
        .ok()
}

fn read_request<R: Read>(stream: &mut R) -> std::io::Result<(String, Vec<u8>)> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        let read = stream.read(&mut chunk)?;
        if read == 0 {
            break None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = crate::local_http::find_header_end(&buffer) {
            break Some(position + 4);
        }
        if buffer.len() > MAX_HEAD {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request head too large",
            ));
        }
    };
    let (head_bytes, remainder) = match head_end {
        Some(end) => (buffer[..end].to_vec(), buffer[end..].to_vec()),
        None => (buffer, Vec::new()),
    };
    let head = String::from_utf8_lossy(&head_bytes).into_owned();
    let mut body = Vec::new();
    if let Some(length) = content_length(&head) {
        if length > MAX_BODY {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request body too large",
            ));
        }
        body = remainder;
        if body.len() >= length {
            body.truncate(length);
        } else {
            let have = body.len();
            body.resize(length, 0);
            stream.read_exact(&mut body[have..])?;
        }
    }
    Ok((head, body))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn read_response(stream: &mut TcpStream) -> String {
        let mut out = String::new();
        let _ = stream.read_to_string(&mut out);
        out
    }

    fn read_request_with_body(stream: &mut TcpStream, body_len: usize) -> String {
        let mut out = Vec::new();
        let mut buffer = [0u8; 1024];
        loop {
            let read = stream.read(&mut buffer).unwrap();
            if read == 0 {
                break;
            }
            out.extend_from_slice(&buffer[..read]);
            let text = String::from_utf8_lossy(&out);
            if let Some(index) = text.find("\r\n\r\n") {
                if out.len() >= index + 4 + body_len {
                    break;
                }
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    struct CountingReader {
        data: Vec<u8>,
        offset: usize,
        reads: usize,
    }

    impl Read for CountingReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.reads += 1;
            let remaining = &self.data[self.offset..];
            let take = remaining.len().min(buf.len());
            buf[..take].copy_from_slice(&remaining[..take]);
            self.offset += take;
            Ok(take)
        }
    }

    #[test]
    fn reads_request_heads_in_bounded_chunks_and_keeps_the_body() {
        let request = b"POST /submit HTTP/1.1\r\nHost: example\r\nX-Padding: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\r\nContent-Length: 10\r\n\r\nname=zoder";
        let mut reader = CountingReader {
            data: request.to_vec(),
            offset: 0,
            reads: 0,
        };
        let (head, body) = read_request(&mut reader).unwrap();
        assert!(head.starts_with("POST /submit HTTP/1.1"));
        assert!(head.ends_with("\r\n\r\n"));
        assert_eq!(body, b"name=zoder");
        assert!(
            reader.reads <= 2,
            "request head took {} read calls",
            reader.reads
        );
    }

    #[test]
    fn rejects_invalid_and_blocked_ports() {
        assert!(validate_preview_port(0, &[]).is_err());
        assert!(validate_preview_port(5279, &[5279, 1234]).is_err());
        assert_eq!(validate_preview_port(5173, &[5279]).unwrap(), 5173);
    }

    fn websocket_profile(url: &str) -> crate::backend::BackendProfile {
        crate::backend::BackendProfile {
            id: "ext".to_string(),
            name: "External".to_string(),
            transport: crate::backend::BackendTransport::WebSocket {
                url: url.to_string(),
                token_ref: None,
            },
            trusted_hash: None,
            preset: None,
        }
    }

    /// R5 F4: the bridge was in `blocked` but the external backend's own endpoint
    /// never was, so a preview page could dial `ws://127.0.0.1:<port>` directly and
    /// skip the one-time ticket and the audit entirely.
    #[test]
    fn blocks_the_active_external_backends_loopback_port() {
        for url in [
            "ws://127.0.0.1:8123/acp",
            "ws://localhost:8123/acp",
            "wss://[::1]:8123/acp",
        ] {
            assert_eq!(
                upstream_loopback_port(&websocket_profile(url)),
                Some(8123),
                "{url} is a loopback listener"
            );
        }
        // No explicit port still means the scheme default is what is listening.
        assert_eq!(
            upstream_loopback_port(&websocket_profile("ws://localhost/acp")),
            Some(80)
        );

        // Not a local port: blocking 8123 here would blacklist an unrelated dev
        // server, and nothing about the remote endpoint is reachable this way.
        assert_eq!(
            upstream_loopback_port(&websocket_profile("wss://agent.example.com:8123/acp")),
            None
        );
        // A transport with no listener has no port to protect.
        let stdio = crate::backend::BackendProfile {
            id: "ext".to_string(),
            name: "Stdio".to_string(),
            transport: crate::backend::BackendTransport::Stdio {
                command: "goose".to_string(),
                args: Vec::new(),
                cwd: String::new(),
                env_names: Vec::new(),
            },
            trusted_hash: None,
            preset: None,
        };
        assert_eq!(upstream_loopback_port(&stdio), None);

        let blocked = blocked_preview_ports(Some(5279), 45300, Some(45400), Some(8123));
        assert_eq!(blocked, vec![5279, 45300, 45400, 8123]);
        assert_eq!(
            validate_preview_port(8123, &blocked).unwrap_err(),
            "不能预览应用自身或控制端口"
        );
        // An ordinary dev server still previews.
        assert_eq!(validate_preview_port(5173, &blocked).unwrap(), 5173);

        // And the list keeps its shape when nothing else is up.
        assert_eq!(blocked_preview_ports(None, 0, None, Some(8123)), vec![8123]);
        assert!(blocked_preview_ports(None, 0, None, None).is_empty());
    }

    /// B7: the list is pure, so every test above still passes when the caller stops
    /// feeding it. `preview_open` is the only caller in the crate, and the argument is
    /// positional -- `sidecar_port` and `upstream_port` are not `Option<u16>`-swappable
    /// with a compile error, and dropping one is a plain arity failure, but passing
    /// `None` where the live upstream port belongs compiles forever. This is a wiring
    /// lock for that one line and nothing more; no new helper, no new abstraction.
    #[test]
    fn the_preview_command_hands_the_active_upstream_port_to_the_block_list() {
        let whole = include_str!("preview_proxy.rs").replace("\r\n", "\n");
        let source = &whole[..whole
            .find("#[cfg(test)]\nmod tests")
            .expect("no test module to stop at")];
        let open = &source[..source
            .find("\nfn blocked_preview_ports(")
            .expect("blocked_preview_ports is gone")];

        let call = &open[open
            .find("blocked_preview_ports(")
            .expect("preview_open builds its block list without the shared helper")..];
        let call = &call[..call
            .find(");")
            .expect("the call to blocked_preview_ports never closes")];

        let args: Vec<String> = call[call.find('(').expect("no argument list") + 1..]
            .split(',')
            .map(|arg| arg.split_whitespace().collect::<Vec<_>>().join(" "))
            // A trailing comma before the closing paren is rustfmt's, not an argument.
            .filter(|arg| !arg.is_empty())
            .collect();

        assert_eq!(
            args.len(),
            4,
            "the block list is built from {} arguments, not the four loopback listeners: {args:?}",
            args.len()
        );
        assert_eq!(
            args[3], "active_upstream_port(&state)",
            "the upstream port left the fourth argument position: {args:?}"
        );
        assert!(
            !args[..3].iter().any(|arg| arg.contains("upstream")),
            "an upstream value was moved into a position that is not the fourth: {args:?}"
        );
    }

    #[test]
    fn forwards_a_registered_port_with_a_rewritten_path_and_host() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_thread = Arc::clone(&seen);
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let mut buffer = [0u8; 4096];
            let read = conn.read(&mut buffer).unwrap();
            *seen_thread.lock().unwrap() = String::from_utf8_lossy(&buffer[..read]).into_owned();
            conn.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .unwrap();
        });

        let proxy = PreviewProxy::start().unwrap();
        let target = proxy.register(upstream_port, &[]).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        let request = format!(
            "GET /{}/hello?x=1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: keep-alive\r\n\r\n",
            target.ticket, proxy.port
        );
        client.write_all(request.as_bytes()).unwrap();
        let response = read_response(&mut client);
        assert!(response.contains("ok"), "{response}");

        let head = seen.lock().unwrap().clone();
        assert!(head.starts_with("GET /hello?x=1 HTTP/1.1"), "{head}");
        assert!(
            head.contains(&format!("Host: 127.0.0.1:{upstream_port}")),
            "{head}"
        );
        assert!(!head.to_ascii_lowercase().contains("keep-alive"), "{head}");
        server.join().unwrap();
    }

    #[test]
    fn forwards_the_request_body() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_thread = Arc::clone(&seen);
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            *seen_thread.lock().unwrap() = read_request_with_body(&mut conn, 10);
            conn.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
                .unwrap();
        });

        let proxy = PreviewProxy::start().unwrap();
        let target = proxy.register(upstream_port, &[]).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        let body = "name=zoder";
        let request = format!(
            "POST /{}/submit HTTP/1.1\r\nHost: example\r\nContent-Length: {}\r\n\r\n{}",
            target.ticket,
            body.len(),
            body
        );
        client.write_all(request.as_bytes()).unwrap();
        let _ = read_response(&mut client);
        server.join().unwrap();

        let head = seen.lock().unwrap().clone();
        assert!(head.starts_with("POST /submit HTTP/1.1"), "{head}");
        assert!(head.ends_with(body), "{head}");
    }

    #[test]
    fn rejects_an_unregistered_ticket() {
        let proxy = PreviewProxy::start().unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(b"GET /nope/index.html HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .unwrap();
        let response = read_response(&mut client);
        assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    }

    #[test]
    fn rejects_chunked_request_bodies() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let proxy = PreviewProxy::start().unwrap();
        let target = proxy.register(upstream_port, &[]).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "POST /{}/submit HTTP/1.1\r\nHost: example\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
                    target.ticket
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_response(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");
    }

    #[test]
    fn clears_registered_previews() {
        let proxy = PreviewProxy::start().unwrap();
        let target = proxy.register(5173, &[]).unwrap();
        proxy.clear();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /{}/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
                    target.ticket
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_response(&mut client);
        assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    }
}
