//! Read-only scan of native MCP client configs and confirmed import into the
//! host registry (P2 T028 / FR-011).
//!
//! Scanning never writes anything and never copies secret values into a
//! candidate: only env/header names and a `hasSecretValues` flag leave the
//! scanner. Import is explicit per batch (`confirm: true`), refuses untrusted
//! workspace-sourced entries, backs up the native file under
//! `<data root>/mcp-import-backups/` before writing, and supports Copy (default)
//! or Move (removes the entry from the backed-up native file).

use crate::mcp_registry::{self, McpRegistryEntry, WorkspaceOverride};
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_CONFIG_BYTES: usize = crate::persist::DEFAULT_MAX_BYTES;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub source: String,
    pub origin: String,
    pub server_id: String,
    pub name: String,
    pub transport: String,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub url: String,
    pub env_names: Vec<String>,
    pub header_names: Vec<String>,
    pub has_secret_values: bool,
    pub trusted: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub imported: usize,
    pub backups: Vec<String>,
}

fn sanitize_id(name: &str) -> String {
    let mut id: String = name
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '-'
            }
        })
        .collect();
    while id.starts_with('-') || id.ends_with('-') {
        if id.starts_with('-') {
            id.remove(0);
        }
        if id.ends_with('-') {
            id.pop();
        }
    }
    id.truncate(48);
    if id.is_empty() {
        "mcp".to_string()
    } else {
        id
    }
}

fn read_limited(path: &Path) -> Result<Option<String>, String> {
    match fs::metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取 {}：{error}", path.display())),
        Ok(meta) => {
            if meta.len() as usize > MAX_CONFIG_BYTES {
                return Err(format!("{} 超过大小上限", path.display()));
            }
        }
    }
    let bytes = fs::read(path).map_err(|error| format!("无法读取 {}：{error}", path.display()))?;
    if bytes.len() > MAX_CONFIG_BYTES {
        return Err(format!("{} 超过大小上限", path.display()));
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| format!("{} 不是有效的 UTF-8", path.display()))
}

fn strings(value: Option<&Json>) -> Vec<String> {
    value
        .and_then(Json::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Json::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn object_keys(value: Option<&Json>) -> (Vec<String>, bool) {
    let mut names = Vec::new();
    let mut has_values = false;
    if let Some(map) = value.and_then(Json::as_object) {
        for (key, item) in map {
            names.push(key.clone());
            if item.as_str().map(|text| !text.is_empty()).unwrap_or(false) {
                has_values = true;
            }
        }
    }
    names.sort();
    (names, has_values)
}

fn candidate_from_json(
    source: &str,
    origin: &Path,
    name: &str,
    spec: &Json,
    trusted: bool,
) -> Option<ImportCandidate> {
    if !spec.is_object() || name.trim().is_empty() {
        return None;
    }
    let url = spec
        .get("url")
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_string();
    let declared = spec
        .get("type")
        .or_else(|| spec.get("transport"))
        .and_then(Json::as_str)
        .unwrap_or("");
    let transport = if declared.eq_ignore_ascii_case("http") || url.starts_with("http") {
        "http"
    } else {
        "stdio"
    };
    let (env_names, env_secret) = object_keys(spec.get("env"));
    let (header_names, header_secret) = object_keys(spec.get("headers"));
    Some(ImportCandidate {
        source: source.to_string(),
        origin: origin.to_string_lossy().into_owned(),
        server_id: sanitize_id(name),
        name: name.to_string(),
        transport: transport.to_string(),
        command: spec
            .get("command")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_string(),
        args: strings(spec.get("args")),
        cwd: spec
            .get("cwd")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_string(),
        url,
        env_names,
        header_names,
        has_secret_values: env_secret || header_secret,
        trusted,
    })
}

fn scan_json_mcp_servers(
    source: &str,
    path: &Path,
    trusted: bool,
) -> Result<Vec<ImportCandidate>, String> {
    let Some(text) = read_limited(path)? else {
        return Ok(Vec::new());
    };
    let parsed: Json =
        serde_json::from_str(&text).map_err(|_| format!("{} 不是有效的 JSON", path.display()))?;
    let servers = parsed.get("mcpServers").and_then(Json::as_object);
    let Some(servers) = servers else {
        return Ok(Vec::new());
    };
    Ok(servers
        .iter()
        .filter_map(|(name, spec)| candidate_from_json(source, path, name, spec, trusted))
        .collect())
}

fn toml_strings(value: Option<&toml::Value>) -> Vec<String> {
    value
        .and_then(toml::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(toml::Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn toml_keys(value: Option<&toml::Value>) -> (Vec<String>, bool) {
    let mut names = Vec::new();
    let mut has_values = false;
    if let Some(table) = value.and_then(toml::Value::as_table) {
        for (key, item) in table {
            names.push(key.clone());
            if item.as_str().map(|text| !text.is_empty()).unwrap_or(false) {
                has_values = true;
            }
        }
    }
    names.sort();
    (names, has_values)
}

fn scan_codex_toml(path: &Path) -> Result<Vec<ImportCandidate>, String> {
    let Some(text) = read_limited(path)? else {
        return Ok(Vec::new());
    };
    let parsed: toml::Value =
        toml::from_str(&text).map_err(|_| format!("{} 不是有效的 TOML", path.display()))?;
    let Some(servers) = parsed.get("mcp_servers").and_then(toml::Value::as_table) else {
        return Ok(Vec::new());
    };
    Ok(servers
        .iter()
        .filter_map(|(name, spec)| {
            let table = spec.as_table()?;
            if name.trim().is_empty() {
                return None;
            }
            let url = table
                .get("url")
                .and_then(toml::Value::as_str)
                .unwrap_or("")
                .to_string();
            let transport = if url.starts_with("http") {
                "http"
            } else {
                "stdio"
            };
            let (env_names, env_secret) = toml_keys(table.get("env"));
            let (header_names, header_secret) = toml_keys(table.get("headers"));
            Some(ImportCandidate {
                source: "codex".to_string(),
                origin: path.to_string_lossy().into_owned(),
                server_id: sanitize_id(name),
                name: name.clone(),
                transport: transport.to_string(),
                command: table
                    .get("command")
                    .and_then(toml::Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                args: toml_strings(table.get("args")),
                cwd: table
                    .get("cwd")
                    .and_then(toml::Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                url,
                env_names,
                header_names,
                has_secret_values: env_secret || header_secret,
                trusted: true,
            })
        })
        .collect())
}

/// Scans home-level native configs (`~/.claude.json`, `~/.codex/config.toml`).
/// Home configs belong to the local host and are trusted for import.
pub fn scan_home_configs(home: &Path) -> Result<Vec<ImportCandidate>, String> {
    let mut out = scan_json_mcp_servers("claude", &home.join(".claude.json"), true)?;
    out.extend(scan_codex_toml(&home.join(".codex/config.toml"))?);
    Ok(out)
}

/// Scans repository configs. Entries are marked `trusted` according to the
/// caller's workspace-trust decision and remain untrusted by default.
pub fn scan_workspace_configs(
    workspace: &Path,
    trusted: bool,
) -> Result<Vec<ImportCandidate>, String> {
    let mut out = scan_json_mcp_servers("mcp-json", &workspace.join(".mcp.json"), trusted)?;
    out.extend(scan_json_mcp_servers(
        "cursor",
        &workspace.join(".cursor/mcp.json"),
        trusted,
    )?);
    Ok(out)
}

fn unique_id(base: &str, used: &mut HashSet<String>) -> String {
    if used.insert(base.to_string()) {
        return base.to_string();
    }
    for index in 2..1000 {
        let candidate = format!("{base}-{index}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
    format!("{base}-{}", used.len() + 1)
}

fn entry_from_candidate(candidate: &ImportCandidate, server_id: String) -> McpRegistryEntry {
    McpRegistryEntry {
        server_id,
        host_id: "local".to_string(),
        name: candidate.name.clone(),
        transport: candidate.transport.clone(),
        command: candidate.command.clone(),
        args: candidate.args.clone(),
        cwd: candidate.cwd.clone(),
        url: candidate.url.clone(),
        env_names: candidate.env_names.clone(),
        header_names: candidate.header_names.clone(),
        workspace_overrides: Vec::<WorkspaceOverride>::new(),
        status: if candidate.transport == "http" {
            "ok".to_string()
        } else if candidate.command.trim().is_empty() {
            "startup-error".to_string()
        } else {
            "ok".to_string()
        },
        oauth: false,
        source: format!("imported:{}", candidate.source),
    }
}

fn backup_file(root: &Path, origin: &Path) -> Result<Option<PathBuf>, String> {
    if !origin.is_file() {
        return Ok(None);
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let file_name = origin
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "config".to_string());
    let dir = root.join("mcp-import-backups").join(stamp.to_string());
    fs::create_dir_all(&dir).map_err(|error| format!("无法创建备份目录：{error}"))?;
    let target = dir.join(file_name);
    fs::copy(origin, &target).map_err(|error| format!("无法备份 {}：{error}", origin.display()))?;
    Ok(Some(target))
}

fn remove_json_server(origin: &Path, name: &str) -> Result<(), String> {
    let Some(text) = read_limited(origin)? else {
        return Ok(());
    };
    let mut parsed: Json =
        serde_json::from_str(&text).map_err(|_| format!("{} 不是有效的 JSON", origin.display()))?;
    if let Some(servers) = parsed.get_mut("mcpServers").and_then(Json::as_object_mut) {
        servers.remove(name);
    }
    let bytes = serde_json::to_vec_pretty(&parsed).map_err(|error| error.to_string())?;
    crate::fsutil::atomic_write(origin, &bytes).map_err(|error| error.to_string())
}

fn remove_toml_server(origin: &Path, name: &str) -> Result<(), String> {
    let Some(text) = read_limited(origin)? else {
        return Ok(());
    };
    let mut parsed: toml::Value =
        toml::from_str(&text).map_err(|_| format!("{} 不是有效的 TOML", origin.display()))?;
    if let Some(servers) = parsed
        .get_mut("mcp_servers")
        .and_then(toml::Value::as_table_mut)
    {
        servers.remove(name);
    }
    let bytes = toml::to_string_pretty(&parsed).map_err(|error| error.to_string())?;
    crate::fsutil::atomic_write(origin, bytes.as_bytes()).map_err(|error| error.to_string())
}

/// Imports the confirmed candidates into the local host registry. Always backs
/// up each distinct origin file first. `mode` is `"copy"` (default) or
/// `"move"` (also removes the entry from the backed-up native config).
pub fn import_candidates(
    root: &Path,
    candidates: &[ImportCandidate],
    mode: &str,
    confirm: bool,
) -> Result<ImportSummary, String> {
    if mode != "copy" && mode != "move" {
        return Err("导入模式只能是 copy 或 move".to_string());
    }
    if !confirm {
        return Err("导入前需要逐条确认".to_string());
    }
    for candidate in candidates {
        if !candidate.trusted {
            return Err("未受信任的工作区配置不能导入".to_string());
        }
    }
    let registry = mcp_registry::load_registry(root)?;
    let mut used: HashSet<String> = registry
        .entries
        .iter()
        .filter(|entry| entry.host_id == "local")
        .map(|entry| entry.server_id.clone())
        .collect();
    let mut backed_up: HashSet<PathBuf> = HashSet::new();
    let mut backups = Vec::new();
    let mut imported = 0;
    for candidate in candidates {
        let origin = PathBuf::from(&candidate.origin);
        if backed_up.insert(origin.clone()) {
            if let Some(backup) = backup_file(root, &origin)? {
                backups.push(backup.to_string_lossy().into_owned());
            }
        }
        let server_id = unique_id(&candidate.server_id, &mut used);
        let entry = entry_from_candidate(candidate, server_id);
        mcp_registry::validate_entry(&entry)?;
        mcp_registry::upsert_entry(root, entry)?;
        if mode == "move" {
            if candidate.source == "codex" {
                remove_toml_server(&origin, &candidate.name)?;
            } else {
                remove_json_server(&origin, &candidate.name)?;
            }
        }
        imported += 1;
    }
    Ok(ImportSummary { imported, backups })
}

fn workspace_trusted(state: &crate::goose::BackendState, workspace: &str) -> bool {
    matches!(
        crate::workspace_trust::status(&state.home, workspace),
        Ok(Some(crate::workspace_trust::TrustValue::Trusted))
    )
}

#[tauri::command]
pub fn mcp_import_scan(
    workspace: Option<String>,
    state: tauri::State<'_, crate::goose::BackendState>,
) -> Result<Vec<ImportCandidate>, String> {
    let home = dirs::home_dir().ok_or_else(|| "无法定位用户目录".to_string())?;
    let mut out = scan_home_configs(&home)?;
    if let Some(workspace) = workspace.filter(|path| !path.trim().is_empty()) {
        let trusted = workspace_trusted(&state, &workspace);
        out.extend(scan_workspace_configs(Path::new(&workspace), trusted)?);
    }
    Ok(out)
}

#[tauri::command]
pub fn mcp_import_apply(
    candidates: Vec<ImportCandidate>,
    mode: String,
    confirm: bool,
) -> Result<ImportSummary, String> {
    import_candidates(&crate::data_root()?, &candidates, &mode, confirm)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-mcp-import-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn scans_json_and_toml_without_leaking_secret_values() {
        let home = temp_dir("home");
        fs::write(
            home.join(".claude.json"),
            r#"{"mcpServers":{"Files":{"command":"npx","args":["-y","srv"],"env":{"API_KEY":"top-secret"}},"Remote":{"type":"http","url":"https://example.test/mcp","headers":{"Authorization":"Bearer hidden"}}}}"#,
        )
        .unwrap();
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(
            home.join(".codex/config.toml"),
            "[mcp_servers.docs]\ncommand = \"uvx\"\nargs = [\"docs-mcp\"]\nenv = { TOKEN = \"tok\" }\n",
        )
        .unwrap();
        let scanned = scan_home_configs(&home).unwrap();
        assert_eq!(scanned.len(), 3);
        let files = scanned.iter().find(|item| item.name == "Files").unwrap();
        assert_eq!(files.transport, "stdio");
        assert_eq!(files.env_names, vec!["API_KEY"]);
        assert!(files.has_secret_values);
        let remote = scanned.iter().find(|item| item.name == "Remote").unwrap();
        assert_eq!(remote.transport, "http");
        assert_eq!(remote.header_names, vec!["Authorization"]);
        let docs = scanned.iter().find(|item| item.name == "docs").unwrap();
        assert_eq!(docs.command, "uvx");
        assert_eq!(docs.env_names, vec!["TOKEN"]);
        let serialized = serde_json::to_string(&scanned).unwrap();
        assert!(!serialized.contains("top-secret"));
        assert!(!serialized.contains("hidden"));
        assert!(!serialized.contains("\"tok\""));
        fs::remove_dir_all(home).ok();
    }

    #[test]
    fn workspace_configs_are_untrusted_by_default_and_import_requires_confirmation() {
        let workspace = temp_dir("workspace");
        let root = temp_dir("root");
        fs::write(
            workspace.join(".mcp.json"),
            r#"{"mcpServers":{"Repo":{"command":"node","args":["srv.js"]}}}"#,
        )
        .unwrap();
        let untrusted = scan_workspace_configs(&workspace, false).unwrap();
        assert_eq!(untrusted.len(), 1);
        assert!(!untrusted[0].trusted);
        assert!(import_candidates(&root, &untrusted, "copy", true).is_err());

        let trusted = scan_workspace_configs(&workspace, true).unwrap();
        assert!(import_candidates(&root, &trusted, "copy", false).is_err());
        let summary = import_candidates(&root, &trusted, "copy", true).unwrap();
        assert_eq!(summary.imported, 1);
        assert_eq!(summary.backups.len(), 1);
        let registry = mcp_registry::load_registry(&root).unwrap();
        assert_eq!(registry.entries.len(), 1);
        assert_eq!(registry.entries[0].source, "imported:mcp-json");
        // Native file untouched on copy.
        assert!(fs::read_to_string(workspace.join(".mcp.json"))
            .unwrap()
            .contains("Repo"));
        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn move_removes_native_entries_after_backup_and_oversized_configs_are_rejected() {
        let workspace = temp_dir("workspace-move");
        let root = temp_dir("root-move");
        fs::write(
            workspace.join(".mcp.json"),
            r#"{"mcpServers":{"Repo":{"command":"node"},"Keep":{"command":"other"}}}"#,
        )
        .unwrap();
        let candidates: Vec<_> = scan_workspace_configs(&workspace, true)
            .unwrap()
            .into_iter()
            .filter(|item| item.name == "Repo")
            .collect();
        import_candidates(&root, &candidates, "move", true).unwrap();
        let remaining = fs::read_to_string(workspace.join(".mcp.json")).unwrap();
        assert!(!remaining.contains("Repo"));
        assert!(remaining.contains("Keep"));
        let backup = fs::read_to_string(summary_backup_path(&root, &candidates[0].origin)).unwrap();
        assert!(backup.contains("Repo"));

        let oversized = temp_dir("oversized");
        fs::write(
            oversized.join(".mcp.json"),
            vec![b' '; MAX_CONFIG_BYTES + 1],
        )
        .unwrap();
        assert!(scan_workspace_configs(&oversized, true).is_err());
        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(root).ok();
        fs::remove_dir_all(oversized).ok();
    }

    fn summary_backup_path(root: &Path, origin: &str) -> PathBuf {
        let base = Path::new(origin).file_name().unwrap();
        let dir = fs::read_dir(root.join("mcp-import-backups"))
            .unwrap()
            .flatten()
            .next()
            .unwrap();
        dir.path().join(base)
    }
}
