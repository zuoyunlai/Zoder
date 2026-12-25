//! WebSocket framing, handshake and NDJSON codec helpers for the ACP bridge.

use super::*;
use rand::RngCore;
use sha1::{Digest, Sha1 as Sha1Hasher};
use std::collections::HashSet;

/// Records a server `session/request_permission` request whose answer has not
/// arrived yet. The bundled-sidecar relay uses this set to decide whether a
/// client disconnect must keep the sidecar tunnel open, so goose does not treat
/// the still-pending permission as cancelled.
fn note_server_permission_request(payload: &[u8], pending: &Mutex<HashSet<String>>) {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(payload) else {
        return;
    };
    if value.get("method").and_then(serde_json::Value::as_str) != Some("session/request_permission")
    {
        return;
    }
    let Some(id) = value.get("id") else {
        return;
    };
    if let Ok(mut set) = pending.lock() {
        set.insert(id.to_string());
    }
}

/// Removes a pending permission request once the client answers it (either a
/// result or an error is an answer).
pub(crate) fn note_client_permission_answer(payload: &str, pending: &Mutex<HashSet<String>>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(payload) else {
        return;
    };
    if value.get("result").is_none() && value.get("error").is_none() {
        return;
    }
    let Some(id) = value.get("id") else {
        return;
    };
    if let Ok(mut set) = pending.lock() {
        set.remove(&id.to_string());
    }
}

/// Where one remote frame ends, for a relay that forwards raw bytes rather than
/// whole frames. A WebSocket control frame may be injected between frames, but
/// never inside one, so the heartbeat ping consults this before writing; the
/// relay updates it while it holds the client writer's lock.
#[derive(Default)]
pub(crate) struct FrameBoundary {
    /// Payload bytes of the current frame that have not been relayed yet.
    remaining: u64,
    /// Accumulates a frame header: two bytes, plus two or eight for a long
    /// length. Remote frames are unmasked, so there is no mask here.
    header: [u8; 10],
    header_len: usize,
}

impl FrameBoundary {
    pub(crate) fn between_frames(&self) -> bool {
        self.remaining == 0 && self.header_len == 0
    }

    /// Accounts for `data` as it was written to the client.
    pub(crate) fn feed(&mut self, data: &[u8]) {
        let mut index = 0;
        while index < data.len() {
            if self.remaining > 0 {
                let available = (data.len() - index) as u64;
                let take = self.remaining.min(available);
                self.remaining -= take;
                index += take as usize;
                continue;
            }
            self.header[self.header_len] = data[index];
            self.header_len += 1;
            index += 1;
            let length_code = if self.header_len >= 2 {
                self.header[1] & 0x7f
            } else {
                continue;
            };
            let complete = match self.header_len {
                2 => length_code < 126,
                4 => length_code == 126,
                10 => length_code == 127,
                _ => false,
            };
            if complete {
                self.remaining = match length_code {
                    126 => u16::from_be_bytes([self.header[2], self.header[3]]) as u64,
                    // A set top bit is a protocol error the client will report;
                    // until then the stream is simply never between frames.
                    127 => u64::from_be_bytes(
                        self.header[2..10].try_into().expect("eight length bytes"),
                    ),
                    short => short as u64,
                };
                self.header_len = 0;
            }
        }
    }
}

/// Bounded client → remote buffer for the TLS tunnel. Only the client pump
/// pushes and only the downstream pump takes, so the check-and-add is exact
/// without holding the lock across both steps — the same reasoning the stdio
/// queue uses.
#[derive(Default)]
pub(crate) struct ByteQueue {
    bytes: Mutex<Vec<u8>>,
    queued: AtomicUsize,
}

impl ByteQueue {
    pub(crate) fn push(&self, data: &[u8]) -> io::Result<()> {
        let previous = self.queued.load(Ordering::SeqCst);
        if previous.saturating_add(data.len()) > MAX_REMOTE_QUEUE {
            return Err(invalid_data("remote upstream write queue exceeded 4 MiB"));
        }
        self.queued.fetch_add(data.len(), Ordering::SeqCst);
        match self.bytes.lock() {
            Ok(mut bytes) => {
                bytes.extend_from_slice(data);
                Ok(())
            }
            Err(_) => {
                self.queued.fetch_sub(data.len(), Ordering::SeqCst);
                Err(io::Error::other("remote upstream write queue poisoned"))
            }
        }
    }

    pub(crate) fn take(&self) -> Vec<u8> {
        match self.bytes.lock() {
            Ok(mut bytes) => std::mem::take(&mut *bytes),
            Err(_) => Vec::new(),
        }
    }

    /// Returns the room of bytes that actually reached the remote.
    pub(crate) fn written(&self, len: usize) {
        self.queued.fetch_sub(len, Ordering::SeqCst);
    }
}

/// Reassembles unmasked server→client WebSocket frames from arbitrary read
/// chunks, applying display redaction to complete text frames (ADR 0008). The
/// caller writes the returned frames under the client-writer lock and feeds
/// each written frame to [`FrameBoundary`], so the heartbeat never lands inside
/// a frame and incomplete frames are not forwarded early.
#[derive(Default)]
pub(crate) struct ServerFrameRedactor {
    pending: Vec<u8>,
}

impl ServerFrameRedactor {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn feed(&mut self, data: &[u8]) -> io::Result<Vec<Vec<u8>>> {
        const MAX_FRAME: u64 = 64 * 1024 * 1024;
        self.pending.extend_from_slice(data);
        let mut out = Vec::new();
        loop {
            if self.pending.len() < 2 {
                break;
            }
            let first = self.pending[0];
            let second = self.pending[1];
            let opcode = first & 0x0f;
            let fin = first & 0x80 != 0;
            let length_code = second & 0x7f;
            if second & 0x80 != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "masked server frame",
                ));
            }
            let header_len = match length_code {
                126 => 4,
                127 => 10,
                _ => 2,
            };
            if self.pending.len() < header_len {
                break;
            }
            let payload_len: u64 = match length_code {
                126 => u16::from_be_bytes([self.pending[2], self.pending[3]]) as u64,
                127 => {
                    u64::from_be_bytes(self.pending[2..10].try_into().expect("eight length bytes"))
                }
                short => short as u64,
            };
            if payload_len > MAX_FRAME {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "websocket frame too large",
                ));
            }
            let total = header_len + payload_len as usize;
            if self.pending.len() < total {
                break;
            }
            let frame: Vec<u8> = self.pending.drain(..total).collect();
            if opcode == 0x1 && fin {
                if let Some(redacted) = transform_server_payload(&frame[header_len..]) {
                    let mut encoded = Vec::with_capacity(redacted.len() + 10);
                    write_server_text_frame(&mut encoded, &redacted)?;
                    out.push(encoded);
                    continue;
                }
            }
            out.push(frame);
        }
        Ok(out)
    }
}

/// Server→client relay for the plaintext remote upstream, redacting text
/// frames while preserving control frames, under the client writer's lock
/// because the heartbeat pings share it.
pub(crate) fn pump_server_frames_redacted<R: Read, W: Write>(
    reader: &mut R,
    writer: &Mutex<W>,
    boundary: &Mutex<FrameBoundary>,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
) -> io::Result<()> {
    let mut buffer = [0u8; 8192];
    let mut redactor = ServerFrameRedactor::new();
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        let read = match reader.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(read) => read,
            // A quiet remote is not an error: the read timeout is the poll.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        };
        let frames = redactor.feed(&buffer[..read])?;
        if frames.is_empty() {
            continue;
        }
        let mut guard = writer
            .lock()
            .map_err(|_| io::Error::other("client writer poisoned"))?;
        for frame in &frames {
            guard.write_all(frame)?;
            // Tracked under the writer's lock, which the ping thread also holds
            // before it writes: a heartbeat never lands inside this frame.
            if let Ok(mut boundary) = boundary.lock() {
                boundary.feed(frame);
            }
        }
        guard.flush()?;
        drop(guard);
        if let Ok(mut last) = activity.lock() {
            *last = Instant::now();
        }
    }
}

/// Whether the client's header lines can be forwarded as written. `lines()`
/// already removes the CRLF that ends each line, so a control byte still left in
/// a line is a bare one: written upstream it would begin a line the client never
/// sent, which is response splitting. Every control is refused, tab included —
/// the bridge cannot tell RFC-valid whitespace from a smuggle, and no client of
/// this loopback bridge needs a raw tab in a head.
pub(crate) fn forwarded_head_is_control_free(head: &str) -> bool {
    head.lines()
        .skip(1)
        .all(|line| !line.chars().any(char::is_control))
}

/// Builds the downstream upgrade from the client's own head. The client's
/// `Sec-WebSocket-Key` has to survive, because the remote's accept is computed
/// for it; the bridge's authority replaces the loopback one; and the token is
/// the only thing added. The ticket never leaves the loopback bridge, so every
/// `zoder-ticket.*` protocol item is dropped, and a client-supplied
/// `Authorization` is replaced rather than duplicated.
///
/// Lines are copied verbatim here, so the caller has already refused a head that
/// is not control free: no copy can add a line, and the single `Authorization`
/// written below stays the first and only one.
pub(crate) fn build_remote_head(
    head: &str,
    target: &RemoteWsTarget,
    token: Option<&str>,
) -> String {
    const TICKET_PREFIX: &str = "zoder-ticket.";
    let mut request = String::with_capacity(head.len() + 64);
    request.push_str("GET ");
    request.push_str(&target.path_and_query);
    request.push_str(" HTTP/1.1\r\n");
    for line in head.lines().skip(1) {
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("host:") {
            request.push_str(&format!("Host: {}\r\n", target.host_header()));
        } else if lower.starts_with("authorization:") {
            continue;
        } else if lower.starts_with("sec-websocket-protocol:") {
            let (_, value) = line.split_once(':').unwrap_or_default();
            let kept: Vec<&str> = value
                .split(',')
                .map(str::trim)
                .filter(|item| !item.is_empty() && !item.starts_with(TICKET_PREFIX))
                .collect();
            if !kept.is_empty() {
                request.push_str(&format!("Sec-WebSocket-Protocol: {}\r\n", kept.join(", ")));
            }
        } else {
            request.push_str(line);
            request.push_str("\r\n");
        }
    }
    if let Some(token) = token {
        request.push_str("Authorization: Bearer ");
        request.push_str(token);
        request.push_str("\r\n");
    }
    request.push_str("\r\n");
    request
}

/// Sends the downstream upgrade and reads the answer. `Ok(true)` means the
/// remote switched protocols and the caller owns the tunnel; `Ok(false)` means a
/// non-101 answer was relayed to the client and the connection is over.
pub(crate) fn remote_upgrade<S: Read + Write>(
    client: &mut TcpStream,
    stream: &mut S,
    target: &RemoteWsTarget,
    token: Option<&str>,
    head: &str,
) -> io::Result<bool> {
    let request = build_remote_head(head, target, token);
    stream.write_all(request.as_bytes())?;
    stream.flush()?;
    let response = read_head_stream(stream)?;
    if head_status(&response) == Some(101) {
        // Verbatim: the accept was computed for the client's key, so nothing
        // here needs rewriting.
        client.write_all(&response)?;
        client.flush()?;
        return Ok(true);
    }
    client.write_all(&response)?;
    let mut body = (&mut *stream).take(MAX_REMOTE_BODY as u64);
    let _ = io::copy(&mut body, client);
    let _ = client.flush();
    Ok(false)
}

/// Reads one HTTP head from a stream that cannot be peeked — a `rustls` stream
/// in particular — one byte at a time, so the tunnel that follows loses nothing
/// to a buffered over-read. Heads are small and this runs once per connection.
pub(crate) fn read_head_stream<R: Read>(stream: &mut R) -> io::Result<Vec<u8>> {
    let mut head = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte)? == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "remote upstream closed during the handshake",
            ));
        }
        head.push(byte[0]);
        if head.len() > MAX_HEAD {
            return Err(invalid_data("remote upstream response head too large"));
        }
    }
    Ok(head)
}

/// The status code of a response head, or `None` when it is not an HTTP one.
pub(crate) fn head_status(head: &[u8]) -> Option<u16> {
    let text = String::from_utf8_lossy(head);
    text.lines().next()?.split_whitespace().nth(1)?.parse().ok()
}

/// Move task_execution tool-notification data into a goose session update so
/// the client receives one native event instead of re-parsing tool metadata.
pub(crate) fn lift_subagent_task(payload: &str) -> Option<(String, Option<String>)> {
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

/// Encodes one masked client-to-server frame (single FIN frame) so the bridge
/// can forward client WebSocket frames upstream after re-framing transformed
/// payloads (P2 T029 sidecar/RemoteWs paths).
pub(crate) fn encode_client_masked_frame(opcode: u8, payload: &[u8]) -> io::Result<Vec<u8>> {
    let length = payload.len();
    if length > MAX_STDIO_MESSAGE {
        return Err(invalid_data("client message exceeds 8 MiB"));
    }
    let mut out = Vec::with_capacity(length + 14);
    out.push(0x80 | (opcode & 0x0f));
    if length < 126 {
        out.push(0x80 | length as u8);
    } else if length <= u16::MAX as usize {
        out.push(0x80 | 126);
        out.extend_from_slice(&(length as u16).to_be_bytes());
    } else {
        out.push(0x80 | 127);
        out.extend_from_slice(&(length as u64).to_be_bytes());
    }
    let mut mask = [0u8; 4];
    rand::rng().fill_bytes(&mut mask);
    out.extend_from_slice(&mask);
    for (index, byte) in payload.iter().enumerate() {
        out.push(byte ^ mask[index % 4]);
    }
    Ok(out)
}

pub(crate) fn write_server_text_frame(writer: &mut impl Write, payload: &[u8]) -> io::Result<()> {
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

pub(crate) fn write_server_control_frame(
    writer: &mut impl Write,
    opcode: u8,
    payload: &[u8],
) -> io::Result<()> {
    if payload.len() > 125 {
        return Err(invalid_data("control frame payload exceeds 125 bytes"));
    }
    writer.write_all(&[0x80 | opcode, payload.len() as u8])?;
    writer.write_all(payload)
}

/// Transforms one upstream text frame before it reaches the UI/transcript
/// (ADR 0008 bridge baseline): secret-like tokens are masked, and a high-risk
/// `session/request_permission` request gets a non-blocking
/// `params._meta.zoder.bridgePolicy` warning. Returns `Some` only when the text
/// changed, so plain frames keep the fast raw-copy path. Redaction can only
/// protect the display and stored transcript; the external backend has already
/// seen the payload internally.
pub(crate) fn transform_server_payload(payload: &[u8]) -> Option<Vec<u8>> {
    let text = std::str::from_utf8(payload).ok()?;
    let redacted = crate::redaction::redact_if_secret(text);
    if let Some(annotated) = crate::bridge_policy::annotate_permission_request(redacted.as_ref()) {
        return Some(annotated.into_bytes());
    }
    match redacted {
        std::borrow::Cow::Borrowed(_) => None,
        std::borrow::Cow::Owned(redacted) => Some(redacted.into_bytes()),
    }
}

pub(crate) fn relay_server_frames(
    mut reader: BufReader<TcpStream>,
    writer: Arc<Mutex<TcpStream>>,
    activity: Arc<Mutex<Instant>>,
    pending_permissions: Option<Arc<Mutex<HashSet<String>>>>,
    linger: Option<Arc<AtomicBool>>,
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
            let redacted = transform_server_payload(&payload);
            let effective = redacted.as_deref().unwrap_or(&payload);
            if let Some(pending) = pending_permissions.as_deref() {
                note_server_permission_request(effective, pending);
            }
            if linger
                .as_deref()
                .is_some_and(|flag| flag.load(Ordering::SeqCst))
            {
                // No client is attached; keep draining the sidecar so goose
                // never blocks on a full socket while waiting for a reconnect.
                if let Ok(mut last) = activity.lock() {
                    *last = Instant::now();
                }
                continue;
            }
            let lifted = std::str::from_utf8(effective)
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
                None => match &redacted {
                    Some(bytes) => write_server_text_frame(&mut *guard, bytes)?,
                    None => {
                        guard.write_all(&header)?;
                        guard.write_all(&payload)?;
                    }
                },
            }
            guard.flush()?;
            drop(guard);
        } else if linger
            .as_deref()
            .is_some_and(|flag| flag.load(Ordering::SeqCst))
        {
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
                remaining -= read as u64;
            }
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

/// One client heartbeat plus idle watchdog, shared by every upstream kind: the
/// ping thread keeps the connection warm, and the watchdog closes it when
/// neither side has moved anything for `heartbeat_timeout`. Both threads are
/// detached, exactly as the sidecar tunnel always ran them.
///
/// `ping_gate` is for the upstreams that forward raw bytes: a ping may not cut
/// into a frame the remote is still streaming, so the ping is only written
/// between frames. The sidecar and stdio paths write whole frames while holding
/// the writer's lock and pass `None`.
#[allow(clippy::too_many_arguments)] // every tunnel passes the same set
pub(crate) fn spawn_keepalive(
    writer: Arc<Mutex<TcpStream>>,
    activity: Arc<Mutex<Instant>>,
    done: Arc<AtomicBool>,
    idle_sockets: Vec<TcpStream>,
    ping_gate: Option<Arc<Mutex<FrameBoundary>>>,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) {
    let ping_done = Arc::clone(&done);
    thread::spawn(move || loop {
        thread::sleep(heartbeat_interval);
        if ping_done.load(Ordering::SeqCst) {
            return;
        }
        let Ok(mut writer) = writer.lock() else {
            return;
        };
        // Read under the writer's lock, so the state matches the bytes already
        // on the wire: the relay updates it inside the same critical section.
        if let Some(gate) = &ping_gate {
            let between = gate
                .lock()
                .map(|gate| gate.between_frames())
                .unwrap_or(false);
            if !between {
                continue;
            }
        }
        if writer.write_all(&[0x89, 0x00]).is_err() || writer.flush().is_err() {
            return;
        }
    });

    thread::spawn(move || {
        let check = (heartbeat_timeout / 3).max(Duration::from_millis(20));
        loop {
            thread::sleep(check);
            if done.load(Ordering::SeqCst) {
                return;
            }
            let idle = activity
                .lock()
                .map(|last| last.elapsed())
                .unwrap_or_default();
            // Two reasons to reap a live tunnel: it went silent, or the bridge it
            // belongs to was dropped. The second is what makes `Drop` reach an
            // established connection instead of only the listener. It matters most
            // for the WebSocket transport, whose upstream is an agent this app never
            // spawned: no `supervisor.stop()` and no `child.kill()` can reach it, so
            // before the stop flag was wired in here a retired runtime left its
            // tunnel relaying ACP traffic indefinitely. The bound is one `check`
            // tick -- `heartbeat_timeout / 3`, 30s in production -- where the
            // previous bound was "until the peer or the WebView gave up".
            if idle >= heartbeat_timeout || bridge_stop.load(Ordering::SeqCst) {
                // Flag the teardown before the sockets go: a pump that then sees
                // the socket fail reads a `done` tunnel and ends neutrally,
                // instead of blaming the child or the connection.
                done.store(true, Ordering::SeqCst);
                for socket in &idle_sockets {
                    let _ = socket.shutdown(Shutdown::Both);
                }
                return;
            }
        }
    });
}

/// A frame decoded from the WebView. Text frames are reassembled inside
/// [`ClientFrames`], so a caller only ever sees a whole message.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ClientFrame {
    Text(Vec<u8>),
    Ping(Vec<u8>),
    Pong,
    Close(Vec<u8>),
}

/// Decodes masked client frames. The WebView is the only client, so everything a
/// browser could not send anyway (an unmasked frame, a binary payload, reserved
/// bits) is a protocol error instead of something to tolerate.
pub(crate) struct ClientFrames<R> {
    reader: R,
    /// Accumulates a text message that arrives in several fragments.
    message: Vec<u8>,
    fragmented: bool,
}

impl<R: Read> ClientFrames<R> {
    pub(crate) fn new(reader: R) -> Self {
        Self {
            reader,
            message: Vec::new(),
            fragmented: false,
        }
    }

    /// The next complete message, or the next control frame. Fragments are
    /// consumed here; control frames may arrive in the middle of a message.
    pub(crate) fn next_frame(&mut self) -> io::Result<ClientFrame> {
        loop {
            let mut header = [0u8; 2];
            self.reader.read_exact(&mut header)?;
            if header[0] & 0x70 != 0 {
                return Err(invalid_data("client frame sets reserved bits"));
            }
            let fin = header[0] & 0x80 != 0;
            let opcode = header[0] & 0x0f;
            if header[1] & 0x80 == 0 {
                return Err(invalid_data("client frame is not masked"));
            }
            let length = match (header[1] & 0x7f) as u64 {
                126 => {
                    let mut extended = [0u8; 2];
                    self.reader.read_exact(&mut extended)?;
                    u16::from_be_bytes(extended) as u64
                }
                127 => {
                    let mut extended = [0u8; 8];
                    self.reader.read_exact(&mut extended)?;
                    let length = u64::from_be_bytes(extended);
                    // RFC 6455 §5.2: the 64-bit form must leave the most
                    // significant bit clear.
                    if length & (1 << 63) != 0 {
                        return Err(invalid_data(
                            "client frame sets the most significant length bit",
                        ));
                    }
                    length
                }
                short => short,
            };
            let mut mask = [0u8; 4];
            self.reader.read_exact(&mut mask)?;

            if opcode >= 0x8 {
                if !fin || length > 125 {
                    return Err(invalid_data(
                        "client control frame is fragmented or oversized",
                    ));
                }
                let mut payload = Vec::new();
                read_masked(&mut self.reader, length, &mask, &mut payload)?;
                return match opcode {
                    0x8 => Ok(ClientFrame::Close(payload)),
                    0x9 => Ok(ClientFrame::Ping(payload)),
                    0xa => Ok(ClientFrame::Pong),
                    _ => Err(invalid_data("client sent an unknown control frame")),
                };
            }

            match opcode {
                0x1 if !self.fragmented => self.message.clear(),
                0x1 => {
                    return Err(invalid_data(
                        "client started a message before finishing the previous one",
                    ))
                }
                0x0 if self.fragmented => {}
                0x0 => return Err(invalid_data("client sent a continuation without a message")),
                0x2 => return Err(invalid_data("client sent a binary frame")),
                _ => return Err(invalid_data("client sent an unknown frame")),
            }
            // The cap is on the whole message and applies before the payload is
            // read, so an oversized frame is never allocated. The frame length is
            // attacker controlled, so the single-frame rejection comes first and
            // the running total is added with checked arithmetic.
            if length > MAX_STDIO_MESSAGE as u64 {
                return Err(invalid_data("client message exceeds 8 MiB"));
            }
            let total = usize::try_from(length)
                .ok()
                .and_then(|length| self.message.len().checked_add(length));
            if !matches!(total, Some(total) if total <= MAX_STDIO_MESSAGE) {
                return Err(invalid_data("client message exceeds 8 MiB"));
            }
            read_masked(&mut self.reader, length, &mask, &mut self.message)?;
            if fin {
                self.fragmented = false;
                return Ok(ClientFrame::Text(std::mem::take(&mut self.message)));
            }
            self.fragmented = true;
        }
    }
}

/// Reads `length` masked payload bytes of one frame into `sink`, unmasking them
/// in place. The mask index restarts at every frame, as RFC 6455 requires.
pub(crate) fn read_masked(
    reader: &mut impl Read,
    length: u64,
    mask: &[u8; 4],
    sink: &mut Vec<u8>,
) -> io::Result<()> {
    // Belt and braces: a frame length must never reach `resize` without having
    // been bounded first, so the arithmetic here is exact and capped too.
    let end = usize::try_from(length)
        .ok()
        .and_then(|length| sink.len().checked_add(length))
        .filter(|end| *end <= MAX_STDIO_MESSAGE)
        .ok_or_else(|| invalid_data("client frame length exceeds 8 MiB"))?;
    let start = sink.len();
    sink.resize(end, 0);
    let length = end - start;
    let mut position = 0usize;
    while position < length {
        let read = reader.read(&mut sink[start + position..end])?;
        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "client frame is truncated",
            ));
        }
        for (offset, byte) in sink[start + position..start + position + read]
            .iter_mut()
            .enumerate()
        {
            *byte ^= mask[(position + offset) % 4];
        }
        position += read;
    }
    Ok(())
}

/// One WebSocket text message must be exactly one NDJSON line: a single trailing
/// newline is tolerated, an embedded line break is a framing error because the
/// child would read it as a second JSON-RPC message.
pub(crate) fn ndjson_line(mut payload: Vec<u8>) -> io::Result<Vec<u8>> {
    if payload.last() == Some(&b'\n') {
        payload.pop();
        if payload.last() == Some(&b'\r') {
            payload.pop();
        }
    }
    if payload.iter().any(|byte| *byte == b'\n' || *byte == b'\r') {
        return Err(invalid_data("client message is not a single NDJSON line"));
    }
    Ok(payload)
}

/// Bounded hand-off between the client reader and the child-stdin writer. The
/// cap is what a child that stopped reading can make the tunnel buffer; beyond
/// it the tunnel ends instead of growing.
pub(crate) struct WriteQueue {
    pub(crate) sender: mpsc::Sender<Vec<u8>>,
    pub(crate) queued: Arc<AtomicUsize>,
}

impl WriteQueue {
    /// Only the client reader thread pushes, so the read-modify-write is exact
    /// without a lock.
    pub(crate) fn push(&self, mut line: Vec<u8>) -> io::Result<()> {
        line.push(b'\n');
        let length = line.len();
        let previous = self.queued.fetch_add(length, Ordering::SeqCst);
        // The cap is on the backlog, not on one line: a single message may use
        // the whole per-message budget while the queue is empty, and a child
        // that stopped reading still cannot make the tunnel buffer past 4 MiB.
        if previous > 0 && previous.saturating_add(length) > MAX_STDIO_QUEUE {
            self.queued.fetch_sub(length, Ordering::SeqCst);
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "stdio upstream write queue exceeded 4 MiB",
            ));
        }
        if self.sender.send(line).is_err() {
            self.queued.fetch_sub(length, Ordering::SeqCst);
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "stdio upstream stdin writer stopped",
            ));
        }
        Ok(())
    }
}

/// Drains queued NDJSON lines into the child's stdin. Returns the pipe so the
/// tunnel can put it back; the error is only set when the child stopped reading,
/// because a closed queue just means the tunnel is ending.
pub(crate) fn write_child_stdin<W: Write>(
    mut stdin: W,
    queue: mpsc::Receiver<Vec<u8>>,
    queued: Arc<AtomicUsize>,
) -> (W, io::Result<()>) {
    while let Ok(line) = queue.recv() {
        let written = stdin.write_all(&line).and_then(|()| stdin.flush());
        queued.fetch_sub(line.len(), Ordering::SeqCst);
        if let Err(error) = written {
            return (stdin, Err(error));
        }
    }
    (stdin, Ok(()))
}

/// Decodes client frames until the client closes, the tunnel is torn down, or a
/// frame violates the protocol.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn pump_client_frames<R: Read, W: Write>(
    frames: &mut ClientFrames<R>,
    writer: &Mutex<W>,
    queue: &WriteQueue,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
) -> io::Result<()> {
    pump_client_frames_with_transform(frames, writer, queue, activity, stop, &|line| {
        Ok(line.to_string())
    })
}

/// Same pump, but each client text line passes through `transform` before it
/// reaches the upstream queue. A transform error is answered with a JSON-RPC
/// error frame (matching the request id when present) and the line is not
/// forwarded. This is the bridge hook for MCP credential resolution (P2 T029).
pub(crate) fn pump_client_frames_with_transform<R: Read, W: Write>(
    frames: &mut ClientFrames<R>,
    writer: &Mutex<W>,
    queue: &WriteQueue,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
    transform: &(dyn Fn(&str) -> Result<String, String> + Send + Sync),
) -> io::Result<()> {
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        let frame = match frames.next_frame() {
            Ok(frame) => frame,
            // A client that vanished without a close frame is still gone, and so
            // is a socket the watchdog closed or a read that hit the idle
            // timeout: neither is a connection failure.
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
            // The read can also fail outright once the watchdog shut the socket
            // down; the stop flag is what tells the two apart.
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        };
        // Any frame from the client counts as activity, the same way every byte
        // of the sidecar tunnel does.
        if let Ok(mut last) = activity.lock() {
            *last = Instant::now();
        }
        match frame {
            ClientFrame::Text(payload) => {
                let line = ndjson_line(payload)?;
                let text = std::str::from_utf8(&line)
                    .map_err(|_| invalid_data("client message is not UTF-8"))?;
                match transform(text) {
                    Ok(rewritten) => queue.push(rewritten.into_bytes())?,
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
                        let mut guard = writer
                            .lock()
                            .map_err(|_| io::Error::other("client writer poisoned"))?;
                        write_server_text_frame(&mut *guard, error.as_bytes())?;
                        guard.flush()?;
                    }
                }
            }
            ClientFrame::Ping(payload) => {
                let mut guard = writer
                    .lock()
                    .map_err(|_| io::Error::other("client writer poisoned"))?;
                write_server_control_frame(&mut *guard, 0xa, &payload)?;
                guard.flush()?;
            }
            ClientFrame::Pong => {}
            ClientFrame::Close(payload) => {
                if let Ok(mut guard) = writer.lock() {
                    // Echo the peer's close so both sides agree on the reason.
                    let _ = write_server_control_frame(&mut *guard, 0x8, &payload);
                    let _ = guard.flush();
                }
                return Ok(());
            }
        }
    }
}

/// Turns the child's NDJSON lines into unmasked text frames. `goose`'s
/// `lift_subagent_task` rewrite is deliberately not applied: it munges goose
/// metadata, and an external child agent is not goose.
///
/// `wait_for_data` is what makes the blocking pipe read interruptible while the
/// child is quiet; tests pass a closure that is always ready.
pub(crate) fn pump_child_lines<R: Read, W: Write>(
    reader: &mut R,
    writer: &Mutex<W>,
    stop: &AtomicBool,
    activity: &Mutex<Instant>,
    wait_for_data: impl Fn(&R) -> io::Result<bool>,
    pending: &Mutex<Vec<u8>>,
) -> io::Result<()> {
    let mut pending_guard = pending
        .lock()
        .map_err(|_| io::Error::other("stdio line buffer poisoned"))?;
    let pending = &mut *pending_guard;
    let mut chunk = [0u8; 8192];
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        if !wait_for_data(reader)? {
            thread::sleep(PIPE_POLL);
            continue;
        }
        let read = reader.read(&mut chunk)?;
        if read == 0 {
            // A last line without its terminator is a half line: dropped, the
            // same rule a truncated JSON-RPC message gets.
            return Ok(());
        }
        pending.extend_from_slice(&chunk[..read]);
        let mut start = 0;
        let mut lines: Vec<Vec<u8>> = Vec::new();
        while let Some(offset) = pending[start..].iter().position(|byte| *byte == b'\n') {
            let end = start + offset;
            let mut line = pending[start..end].to_vec();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            start = end + 1;
            if !line.is_empty() {
                lines.push(line);
            }
        }
        pending.drain(..start);
        for line in lines {
            let redacted = transform_server_payload(&line);
            let effective = redacted.as_deref().unwrap_or(&line);
            let mut guard = writer
                .lock()
                .map_err(|_| io::Error::other("client writer poisoned"))?;
            write_server_text_frame(&mut *guard, effective)?;
            guard.flush()?;
            drop(guard);
            if let Ok(mut last) = activity.lock() {
                *last = Instant::now();
            }
        }
        // A line that never terminates may still not grow past the cap.
        if pending.len() > MAX_STDIO_MESSAGE {
            return Err(invalid_data("stdio upstream line exceeds 8 MiB"));
        }
    }
}

/// Whether the child's stdout has bytes waiting. A pipe has no read timeout, so
/// the child → client pump polls readiness instead of blocking inside a read:
/// that is what lets a client disconnect end the pump while the child is quiet.
#[cfg(windows)]
pub(crate) fn pipe_has_data(stdout: &BufReader<ChildStdout>) -> io::Result<bool> {
    use windows_sys::Win32::Foundation::{ERROR_BROKEN_PIPE, ERROR_PIPE_NOT_CONNECTED};

    match crate::process_util::pipe_available(stdout.get_ref()) {
        Ok(available) => Ok(available > 0),
        Err(error) => match error.raw_os_error().map(|code| code as u32) {
            // The child closed its stdout: report ready so the read sees the end.
            Some(ERROR_BROKEN_PIPE) | Some(ERROR_PIPE_NOT_CONNECTED) => Ok(true),
            _ => Err(error),
        },
    }
}

#[cfg(not(windows))]
pub(crate) fn pipe_has_data(_stdout: &BufReader<ChildStdout>) -> io::Result<bool> {
    Ok(true)
}

pub(crate) fn invalid_data(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

/// The RFC 6455 §4.2.2 handshake answer for a client key.
pub(crate) fn accept_key(key: &str) -> String {
    const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    let mut input = String::with_capacity(key.len() + GUID.len());
    input.push_str(key);
    input.push_str(GUID);
    BASE64.encode(sha1(input.as_bytes()))
}

/// RFC 6455 §4.1: the key is base64 for exactly 16 random bytes.
pub(crate) fn is_valid_ws_key(key: &str) -> bool {
    BASE64
        .decode(key.trim())
        .is_ok_and(|bytes| bytes.len() == 16)
}

pub(crate) fn sha1(data: &[u8]) -> [u8; 20] {
    Sha1Hasher::digest(data).into()
}

pub(crate) fn rewrite_head(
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
        } else if lower.starts_with("origin:") {
            // The bridge is the real loopback client of the bundled sidecar.
            // A WebView origin (tauri.localhost, dev server) belongs to the
            // bridge hop only and must not reach goose's origin policy, so
            // neither hop needs goose's Tauri-origin allowlist patch.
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

pub(crate) fn with_subprotocol(head: &str, protocol: &str) -> String {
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

pub(crate) fn ticket_from_protocol(head: &str) -> Option<(&str, &str)> {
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
