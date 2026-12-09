use crate::provider_models;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

const MAX_CONNECTIONS: usize = 16;

pub struct SecretBroker {
    pub url: String,
    pub token: String,
    stop: Arc<AtomicBool>,
}

impl SecretBroker {
    pub fn start() -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let token = crate::goose::generate_token();
        let stop = Arc::new(AtomicBool::new(false));
        let serve_stop = Arc::clone(&stop);
        let serve_token = token.clone();
        let active = Arc::new(AtomicUsize::new(0));
        let serve_active = Arc::clone(&active);
        thread::spawn(move || {
            while !serve_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if serve_active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                            serve_active.fetch_sub(1, Ordering::SeqCst);
                            let _ = respond(&mut stream, 503, "Service Unavailable", "");
                            continue;
                        }
                        let token = serve_token.clone();
                        let active = Arc::clone(&serve_active);
                        thread::spawn(move || {
                            let _ = handle(stream, &token);
                            active.fetch_sub(1, Ordering::SeqCst);
                        });
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            url: format!("http://127.0.0.1:{port}"),
            token,
            stop,
        })
    }
}

impl Drop for SecretBroker {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

fn handle(mut stream: TcpStream, token: &str) -> std::io::Result<()> {
    // Accepted sockets can inherit the listener's non-blocking mode; force
    // blocking reads so a request split across packets is reassembled instead
    // of being cut short by WouldBlock.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() >= 8192 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if buffer.is_empty() {
        return Ok(());
    }
    let head = String::from_utf8_lossy(&buffer);
    let headers = head.split("\r\n\r\n").next().unwrap_or_default();
    let mut lines = headers.lines();
    let request = lines.next().unwrap_or_default();
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "GET" {
        return respond(&mut stream, 405, "Method Not Allowed", "");
    }
    let presented = lines
        .find_map(|line| {
            line.split_once(':').and_then(|(name, value)| {
                name.trim()
                    .eq_ignore_ascii_case("authorization")
                    .then(|| value.trim())
            })
        })
        .unwrap_or_default();
    if !token_matches(presented, token) {
        return respond(&mut stream, 401, "Unauthorized", "");
    }
    let Some(name) = target.strip_prefix("/secret?name=") else {
        return respond(&mut stream, 404, "Not Found", "");
    };
    match provider_models::env_key(name) {
        Some(value) if !value.is_empty() => {
            crate::log_info!("secret-broker", "served {name}");
            respond(&mut stream, 200, "OK", &value)
        }
        _ => respond(&mut stream, 404, "Not Found", ""),
    }
}

fn token_matches(presented: &str, token: &str) -> bool {
    let expected = format!("Bearer {token}");
    let presented = presented.as_bytes();
    let expected = expected.as_bytes();
    if presented.len() != expected.len() {
        return false;
    }
    let mut difference = 0u8;
    for (left, right) in presented.iter().zip(expected) {
        difference |= left ^ right;
    }
    difference == 0
}

fn respond(stream: &mut TcpStream, status: u16, reason: &str, body: &str) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(url: &str, token: Option<&str>) -> String {
        let address = url.strip_prefix("http://").unwrap();
        let mut stream = TcpStream::connect(address).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let auth = token
            .map(|value| format!("Authorization: Bearer {value}\r\n"))
            .unwrap_or_default();
        let request = format!(
            "GET /secret?name=UNKNOWN_SECRET HTTP/1.1\r\nHost: {address}\r\n{auth}Connection: close\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).unwrap();
        read_response(&mut stream)
    }

    fn read_response(stream: &mut TcpStream) -> String {
        let mut response = Vec::new();
        let mut chunk = [0u8; 512];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(read) => response.extend_from_slice(&chunk[..read]),
                Err(_) => break,
            }
        }
        String::from_utf8_lossy(&response).into_owned()
    }

    #[test]
    fn rejects_requests_without_the_token() {
        let broker = SecretBroker::start().unwrap();
        assert!(request(&broker.url, None).starts_with("HTTP/1.1 401"));
    }

    #[test]
    fn returns_not_found_for_unknown_secrets() {
        let broker = SecretBroker::start().unwrap();
        assert!(request(&broker.url, Some(&broker.token)).starts_with("HTTP/1.1 404"));
    }

    #[test]
    fn reads_headers_split_across_writes() {
        let broker = SecretBroker::start().unwrap();
        let address = broker.url.strip_prefix("http://").unwrap();
        let mut stream = TcpStream::connect(address).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream
            .write_all(b"GET /secret?name=UNKNOWN_SECRET HTTP/1.1\r\nHost: localhost\r\n")
            .unwrap();
        stream.flush().unwrap();
        thread::sleep(Duration::from_millis(50));
        stream
            .write_all(format!("Authorization: Bearer {}\r\n\r\n", broker.token).as_bytes())
            .unwrap();
        let response = read_response(&mut stream);
        assert!(response.starts_with("HTTP/1.1 404"), "got {response:?}");
    }

    #[test]
    fn ignores_authorization_in_the_body() {
        let broker = SecretBroker::start().unwrap();
        let address = broker.url.strip_prefix("http://").unwrap();
        let mut stream = TcpStream::connect(address).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream
            .write_all(
                format!(
                    "GET /secret?name=UNKNOWN_SECRET HTTP/1.1\r\nHost: localhost\r\n\r\nAuthorization: Bearer {}\r\n",
                    broker.token
                )
                .as_bytes(),
            )
            .unwrap();
        assert!(read_response(&mut stream).starts_with("HTTP/1.1 401"));
    }

    #[test]
    fn compares_tokens_without_short_circuiting() {
        assert!(token_matches("Bearer abc", "abc"));
        assert!(!token_matches("Bearer abd", "abc"));
        assert!(!token_matches("Bearer ab", "abc"));
    }
}
