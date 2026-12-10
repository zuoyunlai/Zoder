use serde_json::{json, Value};
use std::io::{self, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const MAX_CONNECTIONS: usize = 32;
const MAX_HEAD: usize = 64 * 1024;
/// Reclaim tunnels when neither side sends anything for this long. This is a
/// leak guard in addition to the WebSocket ping sent to the client.
const TUNNEL_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(90);

/// Where the bridge sends authorized ACP traffic.
#[derive(Clone)]
enum Upstream {
    /// The bundled goose sidecar: a loopback port that may be swapped by a
    /// restart, plus the run secret the sidecar expects.
    Sidecar {
        port: Arc<AtomicU16>,
        secret: String,
    },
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
        self.stop.store(true, Ordering::SeqCst);
    }
}

impl AcpBridge {
    pub fn start(port: Arc<AtomicU16>, secret: String) -> io::Result<Self> {
        Self::start_with(
            Upstream::Sidecar { port, secret },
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
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let stop = Arc::new(AtomicBool::new(false));
        let accept_stop = Arc::clone(&stop);
        let accept_ticket = ticket.clone();
        let active = Arc::new(AtomicUsize::new(0));
        let handle = thread::spawn(move || {
            while !accept_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        // Accepted sockets inherit the listener's nonblocking
                        // mode on Windows; blocking is required for timeouts.
                        if let Err(error) = stream.set_nonblocking(false) {
                            crate::log_error!(
                                "acp-proxy",
                                "acp proxy could not make the socket blocking: {error}"
                            );
                            let _ = respond(stream, 500, "Internal Server Error", b"");
                            continue;
                        }
                        if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                            active.fetch_sub(1, Ordering::SeqCst);
                            let _ = respond(stream, 429, "Too Many Requests", b"");
                            continue;
                        }
                        let slot = ActiveSlot(Arc::clone(&active));
                        let ticket = accept_ticket.clone();
                        let upstream = upstream.clone();
                        thread::spawn(move || {
                            let _slot = slot;
                            if let Err(error) = handle_client(
                                stream,
                                &upstream,
                                &ticket,
                                heartbeat_interval,
                                heartbeat_timeout,
                            ) {
                                crate::log_error!(
                                    "acp-proxy",
                                    "acp proxy connection failed: {error}"
                                );
                            }
                        });
                    }
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(50));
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
) -> io::Result<()> {
    client.set_nonblocking(false)?;
    client.set_read_timeout(Some(Duration::from_secs(10)))?;
    client.set_write_timeout(Some(Duration::from_secs(30)))?;
    let head = read_head(&mut client)?;
    if head.is_empty() {
        return Ok(());
    }

    let request = head.lines().next().unwrap_or_default();
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "GET" {
        return respond(client, 405, "Method Not Allowed", b"");
    }
    if target.split('?').next() != Some("/acp") {
        return respond(client, 404, "Not Found", b"");
    }
    if !is_websocket_upgrade(&head) {
        return respond(client, 400, "Bad Request", b"");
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
        return respond(client, 403, "Forbidden", b"");
    }

    let (upstream_port, secret) = match upstream {
        Upstream::Sidecar { port, secret } => (port, secret),
    };
    let port = upstream_port.load(Ordering::SeqCst);
    if port == 0 {
        return respond(client, 503, "Service Unavailable", b"");
    }
    let mut upstream = match TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_secs(5),
    ) {
        Ok(stream) => stream,
        Err(_) => return respond(client, 503, "Service Unavailable", b""),
    };
    // A restart may have swapped the sidecar while we were connecting; never
    // hand the secret to a port that is no longer the current backend.
    if upstream_port.load(Ordering::SeqCst) != port {
        let _ = upstream.shutdown(Shutdown::Both);
        return respond(client, 503, "Service Unavailable", b"");
    }
    upstream.set_write_timeout(Some(Duration::from_secs(30)))?;
    upstream.set_read_timeout(Some(Duration::from_secs(10)))?;
    enable_keepalive(&upstream, 60, 10);

    let rewritten = rewrite_head(&head, port, secret, strip_protocol);
    upstream.write_all(rewritten.as_bytes())?;
    upstream.flush()?;

    let response = read_head(&mut upstream)?;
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
        let _ = io::copy(&mut upstream, &mut client);
        return Ok(());
    }
    client.set_read_timeout(Some(TUNNEL_IDLE_TIMEOUT))?;
    upstream.set_read_timeout(None)?;

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let (done_tx, done_rx) = mpsc::channel();

    let mut client_reader = client.try_clone()?;
    let mut upstream_writer = upstream.try_clone()?;
    let upstream_done = done_tx.clone();
    let upstream_activity = Arc::clone(&activity);
    let upstream_done_flag = Arc::clone(&done);
    let to_upstream = thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        loop {
            match client_reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    if upstream_writer.write_all(&buffer[..read]).is_err() {
                        break;
                    }
                    if let Ok(mut last) = upstream_activity.lock() {
                        *last = Instant::now();
                    }
                }
                Err(_) => break,
            }
        }
        let _ = upstream_writer.shutdown(Shutdown::Write);
        upstream_done_flag.store(true, Ordering::SeqCst);
        let _ = upstream_done.send(());
    });

    let upstream_reader = BufReader::new(upstream.try_clone()?);
    let client_done = done_tx.clone();
    let client_done_flag = Arc::clone(&done);
    let relay_writer = Arc::clone(&client_writer);
    let relay_activity = Arc::clone(&activity);
    let to_client = thread::spawn(move || {
        let _ = relay_server_frames(upstream_reader, relay_writer, relay_activity);
        client_done_flag.store(true, Ordering::SeqCst);
        let _ = client_done.send(());
    });

    let ping_writer = Arc::clone(&client_writer);
    let ping_done = Arc::clone(&done);
    thread::spawn(move || loop {
        thread::sleep(heartbeat_interval);
        if ping_done.load(Ordering::SeqCst) {
            return;
        }
        let Ok(mut writer) = ping_writer.lock() else {
            return;
        };
        if writer.write_all(&[0x89, 0x00]).is_err() || writer.flush().is_err() {
            return;
        }
    });

    let watchdog_client = client.try_clone()?;
    let watchdog_upstream = upstream.try_clone()?;
    let watchdog_done = Arc::clone(&done);
    let watchdog_activity = Arc::clone(&activity);
    thread::spawn(move || {
        let check = (heartbeat_timeout / 3).max(Duration::from_millis(20));
        loop {
            thread::sleep(check);
            if watchdog_done.load(Ordering::SeqCst) {
                return;
            }
            let idle = watchdog_activity
                .lock()
                .map(|last| last.elapsed())
                .unwrap_or_default();
            if idle >= heartbeat_timeout {
                let _ = watchdog_client.shutdown(Shutdown::Both);
                let _ = watchdog_upstream.shutdown(Shutdown::Both);
                watchdog_done.store(true, Ordering::SeqCst);
                return;
            }
        }
    });

    drop(done_tx);
    // Whichever side stops first, tear down both directions so the other
    // copy cannot block forever on a half-closed socket.
    let _ = done_rx.recv();
    done.store(true, Ordering::SeqCst);
    let _ = client.shutdown(Shutdown::Both);
    let _ = upstream.shutdown(Shutdown::Both);
    let _ = to_upstream.join();
    let _ = to_client.join();
    Ok(())
}

/// Move task_execution tool-notification data into a goose session update so
/// the client receives one native event instead of re-parsing tool metadata.
fn lift_subagent_task(payload: &str) -> Option<(String, Option<String>)> {
    let mut value: Value = serde_json::from_str(payload).ok()?;
    let session_id = value
        .pointer("/params/sessionId")
        .and_then(Value::as_str)?
        .to_string();
    let tool_call_id = value
        .pointer("/params/update/toolCallId")
        .and_then(Value::as_str)?
        .to_string();
    let data = value.pointer("/params/update/_meta/toolNotification/params/data")?;
    if data.get("type").and_then(Value::as_str) != Some("task_execution") {
        return None;
    }
    let event = data.clone();

    if let Some(meta) = value
        .pointer_mut("/params/update/_meta")
        .and_then(Value::as_object_mut)
    {
        meta.remove("toolNotification");
        if meta.is_empty() {
            if let Some(update) = value
                .pointer_mut("/params/update")
                .and_then(Value::as_object_mut)
            {
                update.remove("_meta");
            }
        }
    }

    let native = json!({
        "jsonrpc": "2.0",
        "method": "_goose/unstable/session/update",
        "params": {
            "sessionId": session_id,
            "update": {
                "sessionUpdate": "subagent_task",
                "parentToolCallId": tool_call_id,
                "event": event,
            }
        }
    });
    Some((value.to_string(), Some(native.to_string())))
}

fn write_server_text_frame(writer: &mut impl Write, payload: &[u8]) -> io::Result<()> {
    let length = payload.len();
    if length < 126 {
        writer.write_all(&[0x81, length as u8])?;
    } else if length <= u16::MAX as usize {
        writer.write_all(&[0x81, 126, (length >> 8) as u8, length as u8])?;
    } else {
        writer.write_all(&[0x81, 127])?;
        writer.write_all(&(length as u64).to_be_bytes())?;
    }
    writer.write_all(payload)
}

fn relay_server_frames(
    mut reader: BufReader<TcpStream>,
    writer: Arc<Mutex<TcpStream>>,
    activity: Arc<Mutex<Instant>>,
) -> io::Result<()> {
    const MAX_FRAME: u64 = 64 * 1024 * 1024;
    loop {
        let mut first = [0u8; 2];
        reader.read_exact(&mut first)?;
        let length_code = first[1] & 0x7f;
        let mut header = first.to_vec();
        let payload_len = match length_code {
            126 => {
                let mut extended = [0u8; 2];
                reader.read_exact(&mut extended)?;
                header.extend_from_slice(&extended);
                u16::from_be_bytes(extended) as u64
            }
            127 => {
                let mut extended = [0u8; 8];
                reader.read_exact(&mut extended)?;
                header.extend_from_slice(&extended);
                u64::from_be_bytes(extended)
            }
            value => value as u64,
        };
        if payload_len > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "websocket frame too large",
            ));
        }

        let opcode = first[0] & 0x0f;
        let fin = first[0] & 0x80 != 0;
        if opcode == 0x1 && fin {
            let mut payload = vec![0u8; payload_len as usize];
            reader.read_exact(&mut payload)?;
            let lifted = std::str::from_utf8(&payload)
                .ok()
                .and_then(lift_subagent_task);
            let mut guard = writer
                .lock()
                .map_err(|_| io::Error::other("client writer poisoned"))?;
            match lifted {
                Some((message, native)) => {
                    write_server_text_frame(&mut *guard, message.as_bytes())?;
                    if let Some(native) = native {
                        write_server_text_frame(&mut *guard, native.as_bytes())?;
                    }
                }
                None => {
                    guard.write_all(&header)?;
                    guard.write_all(&payload)?;
                }
            }
            guard.flush()?;
            drop(guard);
        } else {
            let mut guard = writer
                .lock()
                .map_err(|_| io::Error::other("client writer poisoned"))?;
            guard.write_all(&header)?;
            let mut remaining = payload_len;
            let mut buffer = [0u8; 8192];
            while remaining > 0 {
                let take = remaining.min(buffer.len() as u64) as usize;
                let read = reader.read(&mut buffer[..take])?;
                if read == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "websocket frame truncated",
                    ));
                }
                guard.write_all(&buffer[..read])?;
                remaining -= read as u64;
            }
            guard.flush()?;
            drop(guard);
        }
        if let Ok(mut last) = activity.lock() {
            *last = Instant::now();
        }
    }
}

fn rewrite_head(
    head: &str,
    upstream_port: u16,
    secret: &str,
    strip_protocol: Option<&str>,
) -> String {
    let mut rewritten = String::new();
    for (index, line) in head.lines().enumerate() {
        if index == 0 {
            rewritten.push_str("GET /acp?token=");
            rewritten.push_str(secret);
            rewritten.push_str(" HTTP/1.1\r\n");
            continue;
        }
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("host:") {
            rewritten.push_str(&format!("Host: 127.0.0.1:{upstream_port}\r\n"));
        } else if lower.starts_with("sec-websocket-protocol:") {
            let (_, value) = line.split_once(':').unwrap_or_default();
            let kept: Vec<&str> = value
                .split(',')
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .filter(|item| Some(*item) != strip_protocol)
                .collect();
            if !kept.is_empty() {
                rewritten.push_str(&format!("Sec-WebSocket-Protocol: {}\r\n", kept.join(", ")));
            }
        } else {
            rewritten.push_str(line);
            rewritten.push_str("\r\n");
        }
    }
    rewritten.push_str("\r\n");
    rewritten
}

fn with_subprotocol(head: &str, protocol: &str) -> String {
    match head.find("\r\n\r\n") {
        Some(index) => format!(
            "{}\r\nSec-WebSocket-Protocol: {}{}",
            &head[..index],
            protocol,
            &head[index..]
        ),
        None => head.to_string(),
    }
}

fn respond(mut stream: TcpStream, status: u16, reason: &str, body: &[u8]) -> io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn read_head(stream: &mut TcpStream) -> io::Result<String> {
    let mut header = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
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
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "request head too large",
            ));
        }
    }
    Ok(String::from_utf8_lossy(&header).into_owned())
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

fn ticket_from_protocol(head: &str) -> Option<(&str, &str)> {
    const PREFIX: &str = "zoder-ticket.";
    let value = header_value(head, "sec-websocket-protocol")?;
    for item in value.split(',') {
        let item = item.trim();
        if let Some(ticket) = item.strip_prefix(PREFIX) {
            if !ticket.is_empty() {
                return Some((ticket, item));
            }
        }
    }
    None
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

fn header_value<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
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
            let mut ping = [0u8; 4];
            conn.read_exact(&mut ping).unwrap();
            assert_eq!(&ping, b"ping");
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
        client.write_all(b"ping").unwrap();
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
                let mut ping = [0u8; 4];
                conn.read_exact(&mut ping).unwrap();
                assert_eq!(&ping, b"ping");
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

        client.write_all(b"ping").unwrap();
        assert_eq!(read_server_frame(&mut client), b"pong");

        // Regression guard: accepted sockets must not inherit the listener's
        // nonblocking mode, which made an idle gap tear down the tunnel.
        thread::sleep(Duration::from_millis(400));
        client.write_all(b"ping").unwrap();
        assert_eq!(read_server_frame(&mut client), b"pong");
        server.join().unwrap();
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
}
