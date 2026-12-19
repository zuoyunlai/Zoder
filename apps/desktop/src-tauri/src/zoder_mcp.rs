//! Zoder MCP foundation (P2 T035 / FR-013).
//!
//! A loopback-only HTTP JSON-RPC endpoint protected by a per-run ticket, plus
//! the versioned `zoder_guide` tool. Backends only receive the `zoder` server
//! entry when the user grants it explicitly; the Library stub skill is
//! projected only for backends that hold that grant.

#![allow(dead_code)]

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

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

fn tool_descriptor() -> Value {
    json!({
        "name": ZODER_TOOL_NAME,
        "description": "Return Zoder's versioned capability guide.",
        "inputSchema": { "type": "object", "properties": {} }
    })
}

/// Pure JSON-RPC dispatch for the loopback server (testable without sockets).
pub fn handle_rpc(body: &str) -> Option<Value> {
    let request: Value = serde_json::from_str(body).ok()?;
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let result = match method {
        "initialize" => json!({
            "protocolVersion": "2025-06-18",
            "serverInfo": { "name": "zoder", "version": env!("CARGO_PKG_VERSION") },
            "capabilities": { "tools": {} }
        }),
        "tools/list" => json!({ "tools": [tool_descriptor()] }),
        "tools/call" => {
            let name = request
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            if name != ZODER_TOOL_NAME {
                return Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32602, "message": "unknown tool" }
                }));
            }
            json!({
                "content": [{ "type": "text", "text": guide().markdown }]
            })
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
            if buffer.len() >= end + content_length {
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
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl ZoderMcpServer {
    pub fn start() -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        let ticket = crate::goose::generate_token();
        let stop = Arc::new(AtomicBool::new(false));
        let accept_stop = Arc::clone(&stop);
        let accept_ticket = ticket.clone();
        let handle = thread::spawn(move || {
            while !accept_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let Some((request_line, presented, body)) = read_request(&mut stream)
                        else {
                            respond(&mut stream, "400 Bad Request", "{}");
                            continue;
                        };
                        if !constant_time_eq(presented.as_bytes(), accept_ticket.as_bytes()) {
                            respond(&mut stream, "401 Unauthorized", "{}");
                            continue;
                        }
                        let mut parts = request_line.split_whitespace();
                        let method = parts.next().unwrap_or_default();
                        let target = parts.next().unwrap_or_default();
                        if method != "POST" || target != "/mcp" {
                            respond(&mut stream, "404 Not Found", "{}");
                            continue;
                        }
                        match handle_rpc(&body) {
                            Some(response) => respond(&mut stream, "200 OK", &response.to_string()),
                            None => respond(&mut stream, "400 Bad Request", "{}"),
                        }
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            port,
            ticket,
            stop,
            handle: Some(handle),
        })
    }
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
}
