//! Method-level ACP audit and statistics (P4 T047/T048 / FR-017, FR-019).
//!
//! Records only `backendId`, JSON-RPC method name and timestamp. Request params,
//! tool arguments and secrets are never passed here: `record_line` extracts the
//! method field from a client JSON-RPC line and discards everything else.

#![allow(dead_code)]

use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_METHOD_LEN: usize = 64;
pub const MAX_BACKEND_LEN: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditMethodCount {
    pub method: String,
    pub count: u64,
    pub last_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditBackendStats {
    pub backend_id: String,
    pub total: u64,
    pub methods: Vec<AuditMethodCount>,
}

#[derive(Clone, Debug, Default)]
struct MethodEntry {
    count: u64,
    last_at: u64,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn stats_map() -> &'static Mutex<BTreeMap<String, BTreeMap<String, MethodEntry>>> {
    static STATS: OnceLock<Mutex<BTreeMap<String, BTreeMap<String, MethodEntry>>>> =
        OnceLock::new();
    STATS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

/// Sanitizes an identifier so only a bounded, log-safe token is ever stored or
/// written to the log channel.
pub fn sanitize_token(value: &str, max_len: usize) -> String {
    let cleaned: String = value
        .chars()
        .take(max_len)
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

pub fn format_audit_entry(backend_id: &str, method: &str, at: u64) -> String {
    format!(
        "backend_id={} method={} at={at}",
        sanitize_token(backend_id, MAX_BACKEND_LEN),
        sanitize_token(method, MAX_METHOD_LEN)
    )
}

pub fn record_method(backend_id: &str, method: &str, at: u64) {
    let backend = sanitize_token(backend_id, MAX_BACKEND_LEN);
    let method = sanitize_token(method, MAX_METHOD_LEN);
    if let Ok(mut map) = stats_map().lock() {
        let entry = map
            .entry(backend.clone())
            .or_default()
            .entry(method.clone())
            .or_default();
        entry.count = entry.count.saturating_add(1);
        entry.last_at = at;
    }
    crate::logging::info("acp-audit", &format_audit_entry(&backend, &method, at));
}

/// Extracts and records only the JSON-RPC method name from one client line.
/// Non-JSON lines and notifications without a string method are ignored.
pub fn record_line(backend_id: &str, line: &str) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
        return;
    };
    if let Some(method) = value.get("method").and_then(serde_json::Value::as_str) {
        record_method(backend_id, method, now_secs());
    }
}

pub fn stats() -> Vec<AuditBackendStats> {
    let Ok(map) = stats_map().lock() else {
        return Vec::new();
    };
    map.iter()
        .map(|(backend_id, methods)| {
            let list: Vec<AuditMethodCount> = methods
                .iter()
                .map(|(method, entry)| AuditMethodCount {
                    method: method.clone(),
                    count: entry.count,
                    last_at: entry.last_at,
                })
                .collect();
            AuditBackendStats {
                backend_id: backend_id.clone(),
                total: list.iter().map(|item| item.count).sum(),
                methods: list,
            }
        })
        .collect()
}

#[tauri::command]
pub fn audit_stats() -> Vec<AuditBackendStats> {
    stats()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_line_contains_only_backend_method_and_time() {
        let line = format_audit_entry("local-goose", "session/new", 1700000000);
        assert_eq!(
            line,
            "backend_id=local-goose method=session/new at=1700000000"
        );
        assert!(!line.contains("params"));
    }

    #[test]
    fn record_line_counts_methods_without_storing_params_or_secrets() {
        let backend = format!("test-audit-{}", now_secs());
        let secret_line = r#"{"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{"apiKey":"sk-super-secret","text":"token=abc"}}"#;
        record_line(&backend, secret_line);
        record_line(&backend, secret_line);
        record_line(&backend, "not json");
        let rows = stats();
        let row = rows
            .iter()
            .find(|row| row.backend_id == backend)
            .expect("backend stats recorded");
        assert_eq!(row.total, 2);
        assert_eq!(row.methods.len(), 1);
        assert_eq!(row.methods[0].method, "session/prompt");
        let serialized = serde_json::to_string(row).unwrap();
        assert!(!serialized.contains("sk-super-secret"));
        assert!(!serialized.contains("token=abc"));
        assert!(!serialized.contains("params"));
    }

    #[test]
    fn sanitizes_control_characters_and_long_tokens() {
        let token = sanitize_token("bad\nmethod\0\u{1b}", 64);
        assert!(!token.chars().any(char::is_control));
        assert!(token.len() <= 64);
        assert_eq!(sanitize_token("", 64), "unknown");
        let long = "a".repeat(200);
        assert_eq!(sanitize_token(&long, MAX_METHOD_LEN).len(), MAX_METHOD_LEN);
    }
}
