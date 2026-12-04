use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, UdpSocket};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use tauri::AppHandle;

use crate::goose::GooseState;

pub struct PairingState {
    server: Mutex<Option<PairingServer>>,
}

struct PairingServer {
    link: String,
    stop: Arc<AtomicBool>,
    clients: Arc<Mutex<Vec<TcpStream>>>,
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
            if let Ok(clients) = server.clients.lock() {
                for client in clients.iter() {
                    let _ = client.shutdown(Shutdown::Both);
                }
            }
        }
    }
}

#[tauri::command]
pub fn start_pairing(
    app: AppHandle,
    goose: tauri::State<'_, GooseState>,
    pairing: tauri::State<'_, PairingState>,
) -> Result<String, String> {
    pairing.stop();

    let listener = TcpListener::bind("0.0.0.0:0").map_err(|error| error.to_string())?;
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let ip = lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
    let acp_port = goose.port;
    let pair_token = crate::goose::generate_token();
    let goose_token = goose.token.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let clients = Arc::new(Mutex::new(Vec::new()));

    let handle = app.clone();
    let accept_stop = stop.clone();
    let accept_clients = clients.clone();
    let accept_pair = pair_token.clone();
    let accept_ip = ip.clone();
    thread::spawn(move || {
        while !accept_stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    if let Ok(clone) = stream.try_clone() {
                        if let Ok(mut list) = accept_clients.lock() {
                            list.push(clone);
                        }
                    }
                    let connection_app = handle.clone();
                    let connection_pair = accept_pair.clone();
                    let connection_goose = goose_token.clone();
                    let connection_ip = accept_ip.clone();
                    thread::spawn(move || {
                        let _ = handle_connection(
                            stream,
                            &connection_app,
                            acp_port,
                            port,
                            &connection_pair,
                            &connection_goose,
                            &connection_ip,
                        );
                    });
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(100));
                }
                Err(_) => break,
            }
        }
    });

    let link = build_link(&ip, port, &pair_token, &goose.cwd);
    *pairing
        .server
        .lock()
        .map_err(|_| "配对状态不可用".to_string())? = Some(PairingServer {
        link: link.clone(),
        stop,
        clients,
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

fn build_link(ip: &str, port: u16, token: &str, cwd: &str) -> String {
    format!(
        "http://{ip}:{port}/?acp=ws://{ip}:{port}/acp&token={}&cwd={}",
        encode(token),
        encode(cwd)
    )
}

fn lan_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    Some(socket.local_addr().ok()?.ip().to_string())
}

fn handle_connection(
    mut client: TcpStream,
    app: &AppHandle,
    acp_port: u16,
    pair_port: u16,
    pair_token: &str,
    goose_token: &str,
    lan_ip: &str,
) -> std::io::Result<()> {
    let head = read_head(&mut client)?;
    if head.is_empty() {
        return Ok(());
    }

    let first_line = head.lines().next().unwrap_or_default();
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or("/");

    if method != "GET" {
        return write_response(&mut client, 405, "text/plain", b"Method Not Allowed");
    }

    let is_websocket = head.to_ascii_lowercase().contains("upgrade: websocket");
    if target.starts_with("/acp") && is_websocket {
        if !origin_allowed(&head, lan_ip, pair_port) {
            return write_response(&mut client, 403, "text/plain", b"Forbidden");
        }
        let Some(upstream_target) =
            authorize_ws_target(target, pair_token, goose_token)
        else {
            return write_response(&mut client, 403, "text/plain", b"Forbidden");
        };
        return proxy_websocket(client, &head, &upstream_target, acp_port, pair_port);
    }

    let path = target.split('?').next().unwrap_or("/");
    let relative = path.trim_start_matches('/');
    let relative = if relative.is_empty() {
        "index.html"
    } else {
        relative
    };

    let resolver = app.asset_resolver();
    let asset = resolver.get(relative.to_string()).or_else(|| {
        if Path::new(relative).extension().is_none() {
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

fn read_head(stream: &mut TcpStream) -> std::io::Result<String> {
    let mut buffer = Vec::new();
    let mut byte = [0u8; 1];
    while buffer.len() < 64 * 1024 {
        let read = stream.read(&mut byte)?;
        if read == 0 {
            break;
        }
        buffer.push(byte[0]);
        if buffer.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buffer).into_owned())
}

fn write_response(
    stream: &mut TcpStream,
    status: u16,
    mime: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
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
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim())
    })
}

/// Rejects cross-site WebSocket hijacking: a browser page on another origin
/// must not be able to open the paired ACP socket, even with a leaked token.
fn origin_allowed(head: &str, lan_ip: &str, pair_port: u16) -> bool {
    let Some(origin) = header_value(head, "origin") else {
        return true;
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
fn authorize_ws_target(target: &str, pair_token: &str, goose_token: &str) -> Option<String> {
    if query_param(target, "token") != Some(pair_token) {
        return None;
    }
    Some(format!("/acp?token={goose_token}"))
}

fn proxy_websocket(
    mut client: TcpStream,
    head: &str,
    upstream_target: &str,
    acp_port: u16,
    pair_port: u16,
) -> std::io::Result<()> {
    let mut upstream = TcpStream::connect(("127.0.0.1", acp_port))?;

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
        let link = build_link("192.168.0.5", 51789, "abc123", "G:\\work");
        assert_eq!(
            link,
            "http://192.168.0.5:51789/?acp=ws://192.168.0.5:51789/acp&token=abc123&cwd=G%3A%5Cwork"
        );
    }

    #[test]
    fn ws_target_requires_pair_token_and_injects_goose_token() {
        assert_eq!(
            authorize_ws_target("/acp?token=pair", "pair", "goose"),
            Some("/acp?token=goose".to_string())
        );
        assert_eq!(
            authorize_ws_target("/acp?foo=1&token=pair", "pair", "goose"),
            Some("/acp?token=goose".to_string())
        );
        assert_eq!(authorize_ws_target("/acp?token=goose", "pair", "goose"), None);
        assert_eq!(authorize_ws_target("/acp", "pair", "goose"), None);
        assert_eq!(
            authorize_ws_target("/acp?token=pair&token=goose", "pair", "goose"),
            Some("/acp?token=goose".to_string())
        );
    }

    #[test]
    fn origin_validation_rejects_foreign_sites() {
        let request = |origin: &str| {
            format!("GET /acp?token=pair HTTP/1.1\r\nOrigin: {origin}\r\n")
        };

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
        assert!(origin_allowed(
            "GET /acp?token=pair HTTP/1.1\r\n",
            "192.168.0.5",
            51789
        ));
    }

    #[test]
    fn pairing_state_starts_idle() {
        assert!(PairingState::new().status().is_none());
    }
}
