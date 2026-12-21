//! Method-level ACP audit and statistics (P4 T047/T048 / FR-017, FR-019).
//!
//! Records only `backendId`, JSON-RPC method name and timestamp. Request params,
//! tool arguments and secrets are never passed here: `record_line` extracts the
//! method field from a client JSON-RPC line and discards everything else.

#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_METHOD_LEN: usize = 64;
pub const MAX_BACKEND_LEN: usize = 64;
pub const AUDIT_FILE: &str = "audit-stats.json";
pub const AUDIT_VERSION: u32 = 1;
const AUDIT_CORRUPT_PREFIX: &str = "audit-stats.corrupt-";
const AUDIT_MAX_BYTES: usize = crate::persist::DEFAULT_MAX_BYTES;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditMethodCount {
    pub method: String,
    pub count: u64,
    pub last_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditBackendStats {
    pub backend_id: String,
    pub total: u64,
    pub methods: Vec<AuditMethodCount>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuditFile {
    version: u32,
    backends: Vec<AuditBackendStats>,
}

impl Default for AuditFile {
    fn default() -> Self {
        Self {
            version: AUDIT_VERSION,
            backends: Vec::new(),
        }
    }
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

fn stats_to_rows(map: &BTreeMap<String, BTreeMap<String, MethodEntry>>) -> Vec<AuditBackendStats> {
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

fn merge_rows(
    target: &mut BTreeMap<String, BTreeMap<String, MethodEntry>>,
    rows: Vec<AuditBackendStats>,
) {
    for row in rows {
        let backend = sanitize_token(&row.backend_id, MAX_BACKEND_LEN);
        let backend_entry = target.entry(backend).or_default();
        for method in row.methods {
            let name = sanitize_token(&method.method, MAX_METHOD_LEN);
            let entry = backend_entry.entry(name).or_default();
            entry.count = entry.count.max(method.count);
            entry.last_at = entry.last_at.max(method.last_at);
        }
    }
}

fn record_method_inner(root: Option<&Path>, backend_id: &str, method: &str, at: u64) {
    let backend = sanitize_token(backend_id, MAX_BACKEND_LEN);
    let method = sanitize_token(method, MAX_METHOD_LEN);
    let mut persist_error: Option<String> = None;
    if let Ok(mut map) = stats_map().lock() {
        let entry = map
            .entry(backend.clone())
            .or_default()
            .entry(method.clone())
            .or_default();
        entry.count = entry.count.saturating_add(1);
        entry.last_at = at;
        if let Some(root) = root {
            let file = AuditFile {
                version: AUDIT_VERSION,
                backends: stats_to_rows(&map),
            };
            if let Err(error) =
                crate::persist::save_json(&root.join(AUDIT_FILE), &file, AUDIT_MAX_BYTES)
            {
                persist_error = Some(error);
            }
        }
    }
    if let Some(error) = persist_error {
        crate::log_warn!("audit", "failed to persist audit stats: {error}");
    }
    crate::logging::info("acp-audit", &format_audit_entry(&backend, &method, at));
}

pub fn record_method(backend_id: &str, method: &str, at: u64) {
    record_method_inner(None, backend_id, method, at);
}

fn record_line_inner(root: Option<&Path>, backend_id: &str, line: &str) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
        return;
    };
    if let Some(method) = value.get("method").and_then(serde_json::Value::as_str) {
        record_method_inner(root, backend_id, method, now_secs());
    }
}

/// Extracts and records only the JSON-RPC method name from one client line.
/// Non-JSON lines and notifications without a string method are ignored.
pub fn record_line(backend_id: &str, line: &str) {
    record_line_inner(None, backend_id, line);
}

/// Same as [`record_line`], and also persists the aggregate to
/// `audit-stats.json` under `root` so statistics survive a process restart.
pub fn record_line_persisted(root: &Path, backend_id: &str, line: &str) {
    record_line_inner(Some(root), backend_id, line);
}

fn audit_path(root: &Path) -> PathBuf {
    root.join(AUDIT_FILE)
}

pub fn load_persisted(root: &Path) -> Result<Vec<AuditBackendStats>, String> {
    let path = audit_path(root);
    match crate::persist::load_json::<AuditFile>(&path, AUDIT_MAX_BYTES, AUDIT_CORRUPT_PREFIX)? {
        Some(file) if file.version == AUDIT_VERSION => Ok(file.backends),
        Some(file) => Err(format!(
            "{} 的版本 {} 不受支持",
            path.display(),
            file.version
        )),
        None => Ok(Vec::new()),
    }
}

/// Loads the persisted aggregate and merges it into the in-memory view, keeping
/// the higher count/timestamp when the process recorded events before loading.
pub fn hydrate_from_root(root: &Path) -> Result<(), String> {
    let rows = load_persisted(root)?;
    if rows.is_empty() {
        return Ok(());
    }
    let mut map = stats_map()
        .lock()
        .map_err(|_| "审计统计不可用".to_string())?;
    merge_rows(&mut map, rows);
    Ok(())
}

pub fn stats() -> Vec<AuditBackendStats> {
    let Ok(map) = stats_map().lock() else {
        return Vec::new();
    };
    stats_to_rows(&map)
}

#[tauri::command]
pub fn audit_stats() -> Vec<AuditBackendStats> {
    if let Ok(root) = crate::data_root() {
        if let Err(error) = hydrate_from_root(&root) {
            crate::log_warn!("audit", "failed to load persisted audit stats: {error}");
        }
    }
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
    fn persisted_stats_survive_reload_without_storing_secrets() {
        use std::fs;

        let root = std::env::temp_dir().join(format!(
            "zoder-audit-persist-{}-{}",
            std::process::id(),
            now_secs()
        ));
        fs::create_dir_all(&root).unwrap();
        let backend = format!("audit-persist-{}", now_secs());
        let line = r#"{"jsonrpc":"2.0","id":1,"method":"session/load","params":{"token":"sk-never-store"}}"#;
        record_line_persisted(&root, &backend, line);
        record_line_persisted(&root, &backend, line);
        record_line_persisted(&root, &backend, "not json");

        let loaded = load_persisted(&root).unwrap();
        let row = loaded
            .iter()
            .find(|row| row.backend_id == sanitize_token(&backend, MAX_BACKEND_LEN))
            .expect("persisted backend row");
        assert_eq!(row.total, 2);
        assert_eq!(row.methods[0].method, "session/load");
        let raw = fs::read_to_string(audit_path(&root)).unwrap();
        assert!(!raw.contains("sk-never-store"));
        assert!(!raw.contains("params"));

        // A fresh process starts from an empty map and hydrates this file.
        let mut fresh = BTreeMap::new();
        merge_rows(&mut fresh, loaded);
        let rebuilt = stats_to_rows(&fresh);
        assert_eq!(rebuilt[0].total, 2);
        assert_eq!(hydrate_from_root(&root), Ok(()));

        // Unsupported versions are refused rather than cast.
        crate::persist::save_json(
            &audit_path(&root),
            &serde_json::json!({ "version": 99, "backends": [] }),
            AUDIT_MAX_BYTES,
        )
        .unwrap();
        assert!(load_persisted(&root).is_err());
        fs::remove_dir_all(root).ok();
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
