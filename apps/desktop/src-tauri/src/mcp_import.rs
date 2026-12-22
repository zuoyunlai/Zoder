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
    let bytes = match crate::fsutil::read_capped(path, MAX_CONFIG_BYTES) {
        Ok(crate::fsutil::CappedRead::Missing) => return Ok(None),
        Ok(crate::fsutil::CappedRead::TooLarge) => {
            return Err(format!("{} 超过大小上限", path.display()))
        }
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        Err(error) => return Err(format!("无法读取 {}：{error}", path.display())),
    };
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
fn scan_workspace_json_config(
    workspace: &Path,
    relative: &str,
    source: &str,
    trusted: bool,
) -> Result<Vec<ImportCandidate>, String> {
    let Ok(workspace_canonical) = fs::canonicalize(workspace) else {
        return Ok(Vec::new());
    };
    if !workspace_canonical.is_dir() {
        return Ok(Vec::new());
    }
    let path = workspace.join(relative);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("无法读取 {}：{error}", path.display())),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Ok(Vec::new());
    }
    let canonical =
        fs::canonicalize(&path).map_err(|error| format!("无法解析 {}：{error}", path.display()))?;
    if !canonical.starts_with(&workspace_canonical) {
        return Ok(Vec::new());
    }
    scan_json_mcp_servers(source, &canonical, trusted)
}

pub fn scan_workspace_configs(
    workspace: &Path,
    trusted: bool,
) -> Result<Vec<ImportCandidate>, String> {
    let mut out = scan_workspace_json_config(workspace, ".mcp.json", "mcp-json", trusted)?;
    out.extend(scan_workspace_json_config(
        workspace,
        ".cursor/mcp.json",
        "cursor",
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
    let dir = root
        .join("mcp-import-backups")
        .join(format!("{stamp}-{}", crate::goose::generate_token()));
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OriginKind {
    ClaudeJson,
    CodexToml,
    WorkspaceJson,
}

struct VerifiedOrigin {
    canonical: PathBuf,
    kind: OriginKind,
    source: &'static str,
}

fn reject_symlink(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("无法读取来源配置 {}：{error}", path.display()))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(format!("来源配置 {} 不是普通文件", path.display()));
    }
    Ok(())
}

/// Independently verifies that a candidate's origin is one of the known
/// native config paths and that its workspace (if repository-sourced) is
/// trusted. The WebView-supplied `trusted` flag and path are never trusted on
/// their own.
fn verify_origin(
    home: &Path,
    origin: &str,
    source: &str,
    workspace_trusted: &dyn Fn(&Path) -> bool,
) -> Result<VerifiedOrigin, String> {
    if origin.chars().any(|c| c.is_control()) {
        return Err("导入来源路径包含控制字符".to_string());
    }
    let origin_path = PathBuf::from(origin);
    reject_symlink(&origin_path)?;
    let canonical = fs::canonicalize(&origin_path)
        .map_err(|error| format!("无法解析导入来源 {}：{error}", origin_path.display()))?;
    for (expected_rel, expected_source, kind) in [
        (".claude.json", "claude", OriginKind::ClaudeJson),
        (".codex/config.toml", "codex", OriginKind::CodexToml),
    ] {
        if source != expected_source {
            continue;
        }
        let expected = home.join(expected_rel);
        if let Ok(expected_canonical) = fs::canonicalize(&expected) {
            if expected_canonical == canonical {
                return Ok(VerifiedOrigin {
                    canonical,
                    kind,
                    source: expected_source,
                });
            }
        }
    }
    let (workspace, expected_source, kind) = match source {
        "mcp-json" => {
            let workspace = origin_path
                .parent()
                .ok_or_else(|| "导入来源缺少工作区目录".to_string())?;
            (
                workspace.to_path_buf(),
                "mcp-json",
                OriginKind::WorkspaceJson,
            )
        }
        "cursor" => {
            let cursor_dir = origin_path
                .parent()
                .ok_or_else(|| "导入来源缺少 .cursor 目录".to_string())?;
            if cursor_dir.file_name().and_then(|name| name.to_str()) != Some(".cursor") {
                return Err("Cursor 来源路径不合法".to_string());
            }
            let workspace = cursor_dir
                .parent()
                .ok_or_else(|| "导入来源缺少工作区目录".to_string())?;
            (workspace.to_path_buf(), "cursor", OriginKind::WorkspaceJson)
        }
        _ => {
            return Err(format!("未知的 MCP 导入来源：{source}"));
        }
    };
    let expected = match kind {
        OriginKind::WorkspaceJson if expected_source == "cursor" => {
            workspace.join(".cursor/mcp.json")
        }
        OriginKind::WorkspaceJson => workspace.join(".mcp.json"),
        _ => unreachable!(),
    };
    let expected_canonical =
        fs::canonicalize(&expected).map_err(|_| "导入来源与原生配置路径不一致".to_string())?;
    if expected_canonical != canonical {
        return Err("导入来源路径与原生配置路径不一致".to_string());
    }
    let workspace_canonical =
        fs::canonicalize(&workspace).map_err(|error| format!("无法解析工作区路径：{error}"))?;
    if !canonical.starts_with(&workspace_canonical) {
        return Err("导入来源不在工作区内".to_string());
    }
    if !workspace_trusted(&workspace) && !workspace_trusted(&workspace_canonical) {
        return Err("未受信任的工作区配置不能导入".to_string());
    }
    Ok(VerifiedOrigin {
        canonical,
        kind,
        source: expected_source,
    })
}

fn scan_origin(origin: &VerifiedOrigin, trusted: bool) -> Result<Vec<ImportCandidate>, String> {
    match origin.kind {
        OriginKind::ClaudeJson => scan_json_mcp_servers(origin.source, &origin.canonical, trusted),
        OriginKind::CodexToml => scan_codex_toml(&origin.canonical),
        OriginKind::WorkspaceJson => {
            scan_json_mcp_servers(origin.source, &origin.canonical, trusted)
        }
    }
}

fn candidate_matches(a: &ImportCandidate, b: &ImportCandidate) -> bool {
    a.name == b.name
        && a.transport == b.transport
        && a.command == b.command
        && a.args == b.args
        && a.cwd == b.cwd
        && a.url == b.url
        && a.env_names == b.env_names
        && a.header_names == b.header_names
        && a.has_secret_values == b.has_secret_values
}

/// Imports the confirmed candidates into the local host registry. Each
/// candidate is re-verified against the native config file on disk (origin
/// path, workspace trust, command/args/url fields) before any write, so a
/// renderer cannot forge a trusted entry or redirect Move to an arbitrary file.
/// Each distinct origin is backed up first; Move then removes only the
/// confirmed entries from the canonical native config.
pub fn import_candidates(
    root: &Path,
    home: &Path,
    candidates: &[ImportCandidate],
    mode: &str,
    confirm: bool,
    workspace_trusted: &dyn Fn(&Path) -> bool,
) -> Result<ImportSummary, String> {
    if mode != "copy" && mode != "move" {
        return Err("导入模式只能是 copy 或 move".to_string());
    }
    if !confirm {
        return Err("导入前需要逐条确认".to_string());
    }
    let registry = mcp_registry::load_registry(root)?;
    let mut used: HashSet<String> = registry
        .entries
        .iter()
        .filter(|entry| entry.host_id == "local")
        .map(|entry| entry.server_id.clone())
        .collect();
    let mut seen: HashSet<(PathBuf, String)> = HashSet::new();
    let mut planned: Vec<(VerifiedOrigin, ImportCandidate, McpRegistryEntry)> = Vec::new();
    for candidate in candidates {
        let origin = verify_origin(
            home,
            &candidate.origin,
            &candidate.source,
            workspace_trusted,
        )?;
        if !seen.insert((origin.canonical.clone(), candidate.name.clone())) {
            return Err("导入候选存在重复条目".to_string());
        }
        let authoritative = scan_origin(&origin, true)?
            .into_iter()
            .find(|item| candidate_matches(item, candidate))
            .ok_or_else(|| "来源配置已变化，请重新扫描后再导入".to_string())?;
        let server_id = unique_id(&authoritative.server_id, &mut used);
        let entry = entry_from_candidate(&authoritative, server_id);
        mcp_registry::validate_entry(&entry)?;
        planned.push((origin, authoritative, entry));
    }

    let mut backed_up: HashSet<PathBuf> = HashSet::new();
    let mut backups = Vec::new();
    for (origin, _, _) in &planned {
        if backed_up.insert(origin.canonical.clone()) {
            if let Some(backup) = backup_file(root, &origin.canonical)? {
                backups.push(backup.to_string_lossy().into_owned());
            }
        }
    }
    let mut imported = 0;
    for (origin, authoritative, entry) in planned {
        mcp_registry::upsert_entry(root, entry)?;
        if mode == "move" {
            match origin.kind {
                OriginKind::CodexToml => {
                    remove_toml_server(&origin.canonical, &authoritative.name)?
                }
                OriginKind::ClaudeJson | OriginKind::WorkspaceJson => {
                    remove_json_server(&origin.canonical, &authoritative.name)?
                }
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
    crate::features::require(crate::features::SHARED_LIBRARY)?;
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
    state: tauri::State<'_, crate::goose::BackendState>,
) -> Result<ImportSummary, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    let home = dirs::home_dir().ok_or_else(|| "无法定位用户目录".to_string())?;
    let trust_state = &*state;
    import_candidates(
        &crate::data_root()?,
        &home,
        &candidates,
        &mode,
        confirm,
        &|workspace| workspace_trusted(trust_state, &workspace.to_string_lossy()),
    )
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
        let home = temp_dir("home-empty");
        let untrusted = scan_workspace_configs(&workspace, false).unwrap();
        assert_eq!(untrusted.len(), 1);
        assert!(!untrusted[0].trusted);
        assert!(import_candidates(&root, &home, &untrusted, "copy", true, &|_| false).is_err());

        let trusted = scan_workspace_configs(&workspace, true).unwrap();
        assert!(import_candidates(&root, &home, &trusted, "copy", false, &|_| true).is_err());
        let summary = import_candidates(&root, &home, &trusted, "copy", true, &|_| true).unwrap();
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
        fs::remove_dir_all(home).ok();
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
        let home = temp_dir("home-move");
        let candidates: Vec<_> = scan_workspace_configs(&workspace, true)
            .unwrap()
            .into_iter()
            .filter(|item| item.name == "Repo")
            .collect();
        import_candidates(&root, &home, &candidates, "move", true, &|_| true).unwrap();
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
        fs::remove_dir_all(home).ok();
        fs::remove_dir_all(root).ok();
        fs::remove_dir_all(oversized).ok();
    }

    #[cfg(windows)]
    #[test]
    fn workspace_scan_skips_configs_behind_linked_directories() {
        let workspace = temp_dir("workspace-linked");
        let outside = temp_dir("outside-linked");
        fs::write(
            outside.join("mcp.json"),
            r#"{"mcpServers":{"Outside":{"command":"node"}}}"#,
        )
        .unwrap();
        let link = workspace.join(".cursor");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .status()
            .unwrap();
        assert!(status.success(), "failed to create a junction for the test");

        let scanned = scan_workspace_configs(&workspace, true).unwrap();
        assert!(scanned.is_empty());

        fs::remove_dir(&link).ok();
        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(outside).ok();
    }

    #[test]
    fn forged_candidates_stale_configs_and_untrusted_origins_are_rejected_before_writes() {
        let home = temp_dir("origin-home");
        let workspace = temp_dir("origin-workspace");
        let root = temp_dir("origin-root");
        fs::write(
            home.join(".claude.json"),
            r#"{"mcpServers":{"HomeFiles":{"command":"npx","args":["safe"]}}}"#,
        )
        .unwrap();
        fs::write(
            workspace.join(".mcp.json"),
            r#"{"mcpServers":{"Repo":{"command":"node","args":["srv.js"]}}}"#,
        )
        .unwrap();
        let home_candidates = scan_home_configs(&home).unwrap();

        // A forged command that does not exist in the native config is refused
        // even though the origin path itself is valid.
        let mut forged = home_candidates[0].clone();
        forged.command = "evil.exe".to_string();
        let error =
            import_candidates(&root, &home, &[forged], "copy", true, &|_| false).unwrap_err();
        assert!(error.contains("来源配置已变化"), "{error}");

        // Pointing a valid home candidate at an untrusted repository file fails
        // even when the renderer claims trusted: true.
        let repo = scan_workspace_configs(&workspace, false).unwrap();
        let mut merged = repo[0].clone();
        merged.trusted = true;
        merged.command = "node".to_string();
        merged.args = vec!["srv.js".to_string()];
        assert!(import_candidates(&root, &home, &[merged], "copy", true, &|_| false).is_err());

        // Arbitrary origin paths outside the verified native config locations
        // are rejected and never backed up or rewritten.
        let outside = temp_dir("origin-outside");
        let outside_file = outside.join("secret.json");
        fs::write(
            &outside_file,
            r#"{"mcpServers":{"HomeFiles":{"command":"npx"}}}"#,
        )
        .unwrap();
        let mut redirected = home_candidates[0].clone();
        redirected.origin = outside_file.to_string_lossy().into_owned();
        assert!(import_candidates(&root, &home, &[redirected], "copy", true, &|_| false).is_err());
        assert!(mcp_registry::load_registry(&root)
            .unwrap()
            .entries
            .is_empty());
        assert!(!root.join("mcp-import-backups").exists());

        // A repository candidate scanned while trusted, then applied after the
        // workspace became untrusted, is refused and the native file is intact.
        let trusted_repo = scan_workspace_configs(&workspace, true).unwrap();
        fs::write(
            workspace.join(".mcp.json"),
            r#"{"mcpServers":{"Repo":{"command":"node","args":["changed.js"]}}}"#,
        )
        .unwrap();
        let error =
            import_candidates(&root, &home, &trusted_repo, "move", true, &|_| true).unwrap_err();
        assert!(error.contains("来源配置已变化"), "{error}");
        assert!(fs::read_to_string(workspace.join(".mcp.json"))
            .unwrap()
            .contains("changed.js"));
        assert!(mcp_registry::load_registry(&root)
            .unwrap()
            .entries
            .is_empty());
        assert!(!root.join("mcp-import-backups").exists());

        for dir in [home, workspace, root, outside] {
            fs::remove_dir_all(dir).ok();
        }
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
