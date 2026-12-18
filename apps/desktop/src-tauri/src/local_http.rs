use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;

pub(crate) const MAX_HEAD: usize = 16 * 1024;

pub(crate) fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|window| window == b"\r\n\r\n")
}

pub(crate) fn read_head_with_limit(stream: &mut TcpStream, max: usize) -> std::io::Result<String> {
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
        if let Some(position) =
            find_header_end(&header[search_from..]).map(|position| search_from + position)
        {
            let end = position + 4;
            let consume = end - appended_at;
            let mut scratch = vec![0u8; consume];
            stream.read_exact(&mut scratch)?;
            return Ok(String::from_utf8_lossy(&header[..end]).into_owned());
        }
        stream.read_exact(&mut chunk[..available])?;
        if header.len() > max {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request head too large",
            ));
        }
    }
    Ok(String::from_utf8_lossy(&header).into_owned())
}

pub(crate) fn read_head(stream: &mut TcpStream) -> std::io::Result<String> {
    read_head_with_limit(stream, MAX_HEAD)
}

pub(crate) fn request_line(head: &str) -> Option<(&str, &str)> {
    let mut parts = head.lines().next()?.split_whitespace();
    Some((parts.next()?, parts.next()?))
}

pub(crate) fn header_value<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

pub(crate) fn query_param<'a>(target: &'a str, name: &str) -> Option<&'a str> {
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

pub(crate) fn is_websocket_upgrade(head: &str) -> bool {
    let upgrade =
        header_value(head, "upgrade").is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    let connection = header_value(head, "connection").is_some_and(|value| {
        value
            .split(',')
            .any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
    });
    upgrade && connection
}

pub(crate) fn constant_time_eq(left: &str, right: &str) -> bool {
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
pub(crate) fn enable_keepalive(stream: &TcpStream, idle_secs: u32, interval_secs: u32) {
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
pub(crate) fn enable_keepalive(_stream: &TcpStream, _idle_secs: u32, _interval_secs: u32) {}

pub(crate) fn respond_empty(
    client: &mut TcpStream,
    status: u16,
    reason: &str,
) -> std::io::Result<()> {
    respond_status(client, status, reason, "text/plain; charset=utf-8", "", b"")
}

pub(crate) fn respond_status(
    client: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    extra_headers: &str,
    body: &[u8],
) -> std::io::Result<()> {
    respond_body(
        client,
        status,
        reason,
        content_type,
        extra_headers,
        body.len(),
        body,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn respond_body(
    client: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    extra_headers: &str,
    content_length: usize,
    body: &[u8],
    head_only: bool,
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {content_length}\r\n{extra_headers}Cache-Control: no-store\r\nConnection: close\r\n\r\n"
    );
    client.write_all(head.as_bytes())?;
    if !head_only {
        client.write_all(body)?;
    }
    client.flush()
}

struct ActiveGuard(Arc<AtomicUsize>);

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub(crate) fn serve_limited<S, F>(
    listener: TcpListener,
    stop: Arc<AtomicBool>,
    shared: Arc<S>,
    max_connections: usize,
    handle: F,
) where
    S: Send + Sync + 'static,
    F: Fn(TcpStream, Arc<S>) + Send + Sync + 'static,
{
    let active = Arc::new(AtomicUsize::new(0));
    let handler = Arc::new(handle);
    thread::spawn(move || {
        for stream in listener.incoming() {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let Ok(mut stream) = stream else { continue };
            if active.fetch_add(1, Ordering::SeqCst) >= max_connections {
                active.fetch_sub(1, Ordering::SeqCst);
                let _ = respond_empty(&mut stream, 503, "Service Unavailable");
                continue;
            }
            let shared = Arc::clone(&shared);
            let active = Arc::clone(&active);
            let handler = Arc::clone(&handler);
            thread::spawn(move || {
                let _guard = ActiveGuard(active);
                let handler_ref: &F = &handler;
                handler_ref(stream, shared);
            });
        }
    });
}
