use crate::provider_models;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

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
        thread::spawn(move || {
            while !serve_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let token = serve_token.clone();
                        thread::spawn(move || {
                            let _ = handle(stream, &token);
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
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    let mut buffer = [0u8; 4096];
    let read = stream.read(&mut buffer)?;
    if read == 0 {
        return Ok(());
    }
    let head = String::from_utf8_lossy(&buffer[..read]);
    let mut lines = head.lines();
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
    if presented != format!("Bearer {token}") {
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

fn respond(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    body: &str,
) -> std::io::Result<()> {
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
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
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
}
