//! Host-level MCP registry and per-backend grants (P2 T025 / FR-011).
//!
//! `mcp-registry.json` stores server definitions once per host (secret *names*
//! only, never values); `mcp-grants.json` records which backend may receive
//! which entry. Both go through `persist.rs` (locked, atomic, versioned, capped,
//! corrupt backups). Credential values live only in the Windows credential
//! manager through `secrets.rs`.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub const REGISTRY_FILE: &str = "mcp-registry.json";
pub const GRANTS_FILE: &str = "mcp-grants.json";
pub const VERSION: u32 = 1;
pub const MAX_BYTES: usize = crate::persist::DEFAULT_MAX_BYTES;
const REGISTRY_CORRUPT_PREFIX: &str = "mcp-registry.corrupt-";
const GRANTS_CORRUPT_PREFIX: &str = "mcp-grants.corrupt-";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceOverride {
    pub workspace_id: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRegistryEntry {
    pub server_id: String,
    pub host_id: String,
    pub name: String,
    /// `"stdio" | "http"`.
    pub transport: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub env_names: Vec<String>,
    #[serde(default)]
    pub header_names: Vec<String>,
    #[serde(default)]
    pub workspace_overrides: Vec<WorkspaceOverride>,
    /// `ok | needs-sign-in | command-not-found | unreachable | startup-error`.
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub oauth: bool,
    /// `manual | imported | legacy`.
    #[serde(default = "default_source")]
    pub source: String,
}

fn default_status() -> String {
    "ok".to_string()
}

fn default_source() -> String {
    "manual".to_string()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRegistryFile {
    pub version: u32,
    pub entries: Vec<McpRegistryEntry>,
}

impl Default for McpRegistryFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            entries: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialDelivery {
    pub host_id: String,
    pub scopes: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpGrant {
    pub grant_id: String,
    pub host_id: String,
    pub backend_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    pub server_id: String,
    pub trusted_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential_delivery: Option<CredentialDelivery>,
    /// `on | off`.
    #[serde(default = "default_on")]
    pub state: String,
}

fn default_on() -> String {
    "on".to_string()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpGrantsFile {
    pub version: u32,
    pub grants: Vec<McpGrant>,
}

impl Default for McpGrantsFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            grants: Vec::new(),
        }
    }
}

pub fn registry_path(root: &Path) -> PathBuf {
    root.join(REGISTRY_FILE)
}

pub fn grants_path(root: &Path) -> PathBuf {
    root.join(GRANTS_FILE)
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn valid_field_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

pub fn validate_entry(entry: &McpRegistryEntry) -> Result<(), String> {
    if !valid_id(&entry.server_id) {
        return Err("MCP 服务器 id 不合法".to_string());
    }
    if !valid_id(&entry.host_id) {
        return Err("MCP host id 不合法".to_string());
    }
    if entry.name.trim().is_empty() || entry.name.chars().count() > 200 {
        return Err("MCP 服务器名称不能为空且不超过 200 个字符".to_string());
    }
    match entry.transport.as_str() {
        "stdio" => {
            if entry.command.trim().is_empty() {
                return Err("stdio MCP 必须填写命令".to_string());
            }
            if entry
                .command
                .chars()
                .any(|c| c.is_control() || c == '\u{0}')
            {
                return Err("MCP 命令包含控制字符".to_string());
            }
        }
        "http" => {
            let url = entry.url.trim();
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                return Err("HTTP MCP 地址必须以 http:// 或 https:// 开头".to_string());
            }
        }
        _ => return Err("MCP transport 只能是 stdio 或 http".to_string()),
    }
    for name in entry.env_names.iter().chain(entry.header_names.iter()) {
        if !valid_field_name(name) {
            return Err("MCP 环境变量或 header 名称不合法".to_string());
        }
    }
    let mut seen = std::collections::HashSet::new();
    for name in &entry.env_names {
        if !seen.insert(name.as_str()) {
            return Err("MCP 环境变量名称重复".to_string());
        }
    }
    seen.clear();
    for name in &entry.header_names {
        if !seen.insert(name.as_str()) {
            return Err("MCP header 名称重复".to_string());
        }
    }
    if entry
        .workspace_overrides
        .iter()
        .any(|item| item.workspace_id.trim().is_empty())
    {
        return Err("工作区覆盖缺少 workspaceId".to_string());
    }
    Ok(())
}

/// Fingerprint of the non-secret target a grant confirms. Secret values are not
/// part of the entry at all, so rotating a secret does not change this hash;
/// changing the command/args/url or header/env *names* does.
pub fn trusted_hash_for(entry: &McpRegistryEntry, backend_id: &str) -> String {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Target<'a> {
        host_id: &'a str,
        backend_id: &'a str,
        server_id: &'a str,
        transport: &'a str,
        command: &'a str,
        args: &'a [String],
        cwd: &'a str,
        url: &'a str,
        env_names: &'a [String],
        header_names: &'a [String],
    }
    let target = Target {
        host_id: &entry.host_id,
        backend_id,
        server_id: &entry.server_id,
        transport: &entry.transport,
        command: &entry.command,
        args: &entry.args,
        cwd: &entry.cwd,
        url: &entry.url,
        env_names: &entry.env_names,
        header_names: &entry.header_names,
    };
    let bytes = serde_json::to_vec(&target).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn load_registry(root: &Path) -> Result<McpRegistryFile, String> {
    let path = registry_path(root);
    match crate::persist::load_json::<McpRegistryFile>(&path, MAX_BYTES, REGISTRY_CORRUPT_PREFIX)? {
        Some(file) if file.version == VERSION => Ok(file),
        Some(file) => Err(format!(
            "{} 的版本 {} 不受支持",
            path.display(),
            file.version
        )),
        None => Ok(McpRegistryFile::default()),
    }
}

pub fn load_grants(root: &Path) -> Result<McpGrantsFile, String> {
    let path = grants_path(root);
    match crate::persist::load_json::<McpGrantsFile>(&path, MAX_BYTES, GRANTS_CORRUPT_PREFIX)? {
        Some(file) if file.version == VERSION => Ok(file),
        Some(file) => Err(format!(
            "{} 的版本 {} 不受支持",
            path.display(),
            file.version
        )),
        None => Ok(McpGrantsFile::default()),
    }
}

/// Loads registry and grants under both file locks so callers never observe a
/// torn pair while `delete_entry` or `grant_set` updates them together.
pub fn load_snapshot(root: &Path) -> Result<(McpRegistryFile, McpGrantsFile), String> {
    let registry_file = registry_path(root);
    let grants_file = grants_path(root);
    crate::persist::with_file_locks(&[&registry_file, &grants_file], || {
        Ok((load_registry(root)?, load_grants(root)?))
    })
}

fn target_requires_reconfirm(old: &McpRegistryEntry, new: &McpRegistryEntry) -> bool {
    old.host_id != new.host_id
        || old.server_id != new.server_id
        || old.transport != new.transport
        || old.command != new.command
        || old.args != new.args
        || old.cwd != new.cwd
        || old.url != new.url
        || old.env_names != new.env_names
        || old.header_names != new.header_names
        || old.oauth != new.oauth
}

pub fn upsert_entry(root: &Path, entry: McpRegistryEntry) -> Result<McpRegistryFile, String> {
    validate_entry(&entry)?;
    let registry_file = registry_path(root);
    let grants_file = grants_path(root);
    crate::persist::with_file_locks(&[&registry_file, &grants_file], || {
        let mut file = load_registry(root)?;
        let mut revoke_grants = false;
        if let Some(existing) = file.entries.iter_mut().find(|existing| {
            existing.host_id == entry.host_id && existing.server_id == entry.server_id
        }) {
            revoke_grants = target_requires_reconfirm(existing, &entry);
            *existing = entry.clone();
        } else {
            file.entries.push(entry.clone());
        }
        if revoke_grants {
            // The confirmed non-secret target changed: revoke existing grants so
            // the user must explicitly re-confirm the new command/URL before any
            // backend receives this server (FR-011).
            let mut grants = load_grants(root)?;
            grants.grants.retain(|grant| {
                !(grant.host_id == entry.host_id && grant.server_id == entry.server_id)
            });
            crate::persist::save_json_unlocked(&grants_file, &grants, MAX_BYTES)?;
        }
        crate::persist::save_json_unlocked(&registry_file, &file, MAX_BYTES)?;
        Ok(file)
    })
}

pub fn credential_fields(entry: &McpRegistryEntry) -> Vec<String> {
    entry
        .env_names
        .iter()
        .map(|name| format!("env.{name}"))
        .chain(
            entry
                .header_names
                .iter()
                .map(|name| format!("header.{name}")),
        )
        .collect()
}

/// True when any backend/workspace grant still references this server.
pub fn has_grants_for_server(grants: &McpGrantsFile, host_id: &str, server_id: &str) -> bool {
    grants
        .grants
        .iter()
        .any(|grant| grant.host_id == host_id && grant.server_id == server_id)
}

#[cfg(test)]
pub fn delete_entry(
    root: &Path,
    host_id: &str,
    server_id: &str,
) -> Result<McpRegistryFile, String> {
    delete_entry_with_removed(root, host_id, server_id).map(|(registry, _)| registry)
}

/// Deletes an entry and its grants under both file locks and also returns the
/// removed entry so the caller can clear credentials stored outside the registry.
pub fn delete_entry_with_removed(
    root: &Path,
    host_id: &str,
    server_id: &str,
) -> Result<(McpRegistryFile, Option<McpRegistryEntry>), String> {
    let registry_file = registry_path(root);
    let grants_file = grants_path(root);
    // Hold both locks for the whole read-modify-write so a concurrent
    // grant_set cannot observe the entry before deletion and then persist a
    // dangling grant after grants were pruned.
    crate::persist::with_file_locks(&[&registry_file, &grants_file], || {
        let mut registry = load_registry(root)?;
        let mut grants = load_grants(root)?;
        let removed = registry
            .entries
            .iter()
            .find(|entry| entry.host_id == host_id && entry.server_id == server_id)
            .cloned();
        registry
            .entries
            .retain(|entry| !(entry.host_id == host_id && entry.server_id == server_id));
        // Removing a server also removes its grants: a dangling grant must
        // never reappear if a server with the same id is added later.
        grants
            .grants
            .retain(|grant| !(grant.host_id == host_id && grant.server_id == server_id));
        // Prune grants first: a crash between the two writes leaves an entry
        // with fewer grants, never a grant pointing at a deleted server.
        crate::persist::save_json_unlocked(&grants_file, &grants, MAX_BYTES)?;
        crate::persist::save_json_unlocked(&registry_file, &registry, MAX_BYTES)?;
        Ok((registry, removed))
    })
}

pub fn grant_set(
    root: &Path,
    host_id: &str,
    backend_id: &str,
    workspace_id: Option<String>,
    server_id: &str,
    credential_delivery: Option<CredentialDelivery>,
) -> Result<McpGrantsFile, String> {
    if !valid_id(host_id) || !valid_id(backend_id) || !valid_id(server_id) {
        return Err("MCP 授权标识不合法".to_string());
    }
    if let Some(delivery) = credential_delivery.as_ref() {
        if !valid_id(&delivery.host_id) {
            return Err("凭据投递 host id 不合法".to_string());
        }
        if delivery.host_id != host_id {
            // Credentials are bound to a host: a grant may only carry the
            // delivery confirmation for its own host.
            return Err("凭据投递目标必须与授权 host 一致".to_string());
        }
    }
    let registry_file = registry_path(root);
    let grants_file = grants_path(root);
    crate::persist::with_file_locks(&[&registry_file, &grants_file], || {
        let registry = load_registry(root)?;
        let Some(entry) = registry
            .entries
            .iter()
            .find(|entry| entry.host_id == host_id && entry.server_id == server_id)
        else {
            return Err(format!("MCP 服务器不存在：{host_id}/{server_id}"));
        };
        let trusted_hash = trusted_hash_for(entry, backend_id);
        let grant_id = match workspace_id.as_deref() {
            Some(workspace) => format!("{host_id}.{backend_id}.{workspace}.{server_id}"),
            None => format!("{host_id}.{backend_id}.{server_id}"),
        };
        let grant = McpGrant {
            grant_id,
            host_id: host_id.to_string(),
            backend_id: backend_id.to_string(),
            workspace_id,
            server_id: server_id.to_string(),
            trusted_hash,
            credential_delivery,
            state: "on".to_string(),
        };
        let mut grants = load_grants(root)?;
        if let Some(existing) = grants
            .grants
            .iter_mut()
            .find(|existing| existing.grant_id == grant.grant_id)
        {
            *existing = grant;
        } else {
            grants.grants.push(grant);
        }
        crate::persist::save_json_unlocked(&grants_file, &grants, MAX_BYTES)?;
        Ok(grants)
    })
}

pub fn grant_clear(
    root: &Path,
    host_id: &str,
    backend_id: &str,
    workspace_id: Option<&str>,
    server_id: &str,
) -> Result<McpGrantsFile, String> {
    let grants_file = grants_path(root);
    crate::persist::with_file_locks(&[&grants_file], || {
        let mut grants = load_grants(root)?;
        grants.grants.retain(|grant| {
            !(grant.host_id == host_id
                && grant.backend_id == backend_id
                && grant.workspace_id.as_deref() == workspace_id
                && grant.server_id == server_id)
        });
        crate::persist::save_json_unlocked(&grants_file, &grants, MAX_BYTES)?;
        Ok(grants)
    })
}

/// Updates one registry entry's diagnostic status under the shared lock and
/// returns the stored entry.
pub fn update_entry_status(
    root: &Path,
    host_id: &str,
    server_id: &str,
    status: &str,
) -> Result<McpRegistryEntry, String> {
    let path = registry_path(root);
    crate::persist::with_file_locks(&[&path], || {
        let mut file = load_registry(root)?;
        let entry = file
            .entries
            .iter_mut()
            .find(|entry| entry.host_id == host_id && entry.server_id == server_id)
            .ok_or_else(|| format!("MCP 服务器不存在：{host_id}/{server_id}"))?;
        entry.status = status.to_string();
        let stored = entry.clone();
        crate::persist::save_json_unlocked(&path, &file, MAX_BYTES)?;
        Ok(stored)
    })
}

/// Pure status diagnosis for one registry entry. Closures keep the checks
/// injectable so tests do not spawn commands or touch the network.
pub fn diagnose_status(
    entry: &McpRegistryEntry,
    oauth_needs_sign_in: Option<bool>,
    command_available: impl Fn(&str) -> bool,
    secret_present: impl Fn(&str) -> bool,
    http_reachable: impl Fn(&str) -> bool,
) -> &'static str {
    if entry.oauth && oauth_needs_sign_in.unwrap_or(true) {
        return "needs-sign-in";
    }
    match entry.transport.as_str() {
        "stdio" => {
            if entry.command.trim().is_empty() {
                return "startup-error";
            }
            if !command_available(entry.command.trim()) {
                return "command-not-found";
            }
            for name in &entry.env_names {
                if !secret_present(&format!("env.{name}")) {
                    return "startup-error";
                }
            }
            "ok"
        }
        "http" => {
            if !(entry.url.starts_with("http://") || entry.url.starts_with("https://")) {
                return "startup-error";
            }
            for name in &entry.header_names {
                if !secret_present(&format!("header.{name}")) {
                    return "startup-error";
                }
            }
            if !http_reachable(entry.url.trim()) {
                return "unreachable";
            }
            "ok"
        }
        _ => "startup-error",
    }
}

fn mcp_command_available(command: &str) -> bool {
    if command.contains(['/', '\\']) {
        return Path::new(command).is_file();
    }
    crate::backend::probe_dependency(command).available
}

fn mcp_http_reachable(raw_url: &str) -> bool {
    use std::net::{TcpStream, ToSocketAddrs};
    use std::time::Duration;
    let Ok(url) = url::Url::parse(raw_url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let port =
        url.port_or_known_default()
            .unwrap_or_else(|| if url.scheme() == "https" { 443 } else { 80 });
    let Ok(addresses) = (host, port).to_socket_addrs() else {
        return false;
    };
    addresses
        .into_iter()
        .any(|address| TcpStream::connect_timeout(&address, Duration::from_millis(800)).is_ok())
}

/// True when `entry` is granted to `backend_id` for this host/workspace. A
/// grant tied to a backend covers all of its workspaces unless the registry's
/// sparse workspace override disables it there.
pub fn entry_granted(
    entry: &McpRegistryEntry,
    grants: &McpGrantsFile,
    backend_id: &str,
    workspace_id: Option<&str>,
) -> bool {
    if let Some(workspace) = workspace_id {
        if let Some(over) = entry
            .workspace_overrides
            .iter()
            .find(|item| item.workspace_id == workspace)
        {
            if !over.enabled {
                return false;
            }
        }
    }
    grants.grants.iter().any(|grant| {
        grant.state == "on"
            && grant.host_id == entry.host_id
            && grant.backend_id == backend_id
            && grant.server_id == entry.server_id
            && (grant.workspace_id.is_none() || grant.workspace_id.as_deref() == workspace_id)
    })
}

// ---- Tauri commands ------------------------------------------------------

#[tauri::command]
pub fn mcp_registry_list() -> Result<McpRegistryFile, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    load_registry(&crate::data_root()?)
}

#[tauri::command]
pub fn mcp_grants_list() -> Result<McpGrantsFile, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    load_grants(&crate::data_root()?)
}

#[tauri::command]
pub fn mcp_registry_save(entry: McpRegistryEntry) -> Result<McpRegistryFile, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    upsert_entry(&crate::data_root()?, entry)
}

#[tauri::command]
pub fn mcp_registry_delete(host_id: String, server_id: String) -> Result<McpRegistryFile, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    let root = crate::data_root()?;
    let (registry, removed) = delete_entry_with_removed(&root, &host_id, &server_id)?;
    if let Some(entry) = removed {
        for field in credential_fields(&entry) {
            if let Err(error) = crate::secrets::clear_mcp_secret(&host_id, &server_id, &field) {
                crate::log_warn!(
                    "mcp",
                    "failed to clear MCP secret {host_id}/{server_id}/{field}: {error}"
                );
            }
        }
        if entry.oauth {
            crate::mcp_oauth::clear_tokens(&host_id, &server_id);
        }
    }
    Ok(registry)
}

#[tauri::command(async)]
pub fn mcp_registry_diagnose(
    host_id: String,
    server_id: String,
) -> Result<McpRegistryEntry, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    let root = crate::data_root()?;
    let registry = load_registry(&root)?;
    let entry = registry
        .entries
        .iter()
        .find(|entry| entry.host_id == host_id && entry.server_id == server_id)
        .cloned()
        .ok_or_else(|| format!("MCP 服务器不存在：{host_id}/{server_id}"))?;
    let oauth_needs_sign_in = if entry.oauth {
        Some(
            crate::mcp_oauth::mcp_oauth_status(host_id.clone(), server_id.clone())
                .map(|status| !status.signed_in || status.needs_reauth)
                .unwrap_or(true),
        )
    } else {
        None
    };
    let status = diagnose_status(
        &entry,
        oauth_needs_sign_in,
        mcp_command_available,
        |field| crate::secrets::has_mcp_secret(&host_id, &server_id, field),
        mcp_http_reachable,
    );
    update_entry_status(&root, &host_id, &server_id, status)
}

#[tauri::command]
pub fn mcp_grant_set(
    host_id: String,
    backend_id: String,
    workspace_id: Option<String>,
    server_id: String,
    credential_delivery: Option<CredentialDelivery>,
) -> Result<McpGrantsFile, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    grant_set(
        &crate::data_root()?,
        &host_id,
        &backend_id,
        workspace_id,
        &server_id,
        credential_delivery,
    )
}

#[tauri::command]
pub fn mcp_grant_clear(
    host_id: String,
    backend_id: String,
    workspace_id: Option<String>,
    server_id: String,
) -> Result<McpGrantsFile, String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    let root = crate::data_root()?;
    let grants = grant_clear(
        &root,
        &host_id,
        &backend_id,
        workspace_id.as_deref(),
        &server_id,
    )?;
    if !has_grants_for_server(&grants, &host_id, &server_id) {
        let oauth_entry = load_registry(&root)
            .ok()
            .and_then(|registry| {
                registry
                    .entries
                    .into_iter()
                    .find(|entry| entry.host_id == host_id && entry.server_id == server_id)
            })
            .is_some_and(|entry| entry.oauth);
        if oauth_entry {
            crate::mcp_oauth::clear_tokens(&host_id, &server_id);
        }
    }
    Ok(grants)
}

#[tauri::command]
pub fn mcp_secret_set(
    host_id: String,
    server_id: String,
    field: String,
    value: String,
) -> Result<(), String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    crate::secrets::set_mcp_secret(&host_id, &server_id, &field, &value)
}

#[tauri::command]
pub fn mcp_secret_clear(host_id: String, server_id: String, field: String) -> Result<(), String> {
    crate::features::require(crate::features::SHARED_LIBRARY)?;
    crate::secrets::clear_mcp_secret(&host_id, &server_id, &field)
}

#[tauri::command]
pub fn mcp_secret_present(host_id: String, server_id: String, field: String) -> bool {
    crate::features::is_enabled_in_data_root(crate::features::SHARED_LIBRARY)
        && crate::secrets::has_mcp_secret(&host_id, &server_id, &field)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-mcp-registry-{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn entry(server_id: &str, command: &str) -> McpRegistryEntry {
        McpRegistryEntry {
            server_id: server_id.to_string(),
            host_id: "local".to_string(),
            name: "Files".to_string(),
            transport: "stdio".to_string(),
            command: command.to_string(),
            args: vec![
                "-y".to_string(),
                "@modelcontextprotocol/server-filesystem".to_string(),
            ],
            cwd: String::new(),
            url: String::new(),
            env_names: vec!["API_KEY".to_string()],
            header_names: Vec::new(),
            workspace_overrides: Vec::new(),
            status: "ok".to_string(),
            oauth: false,
            source: "manual".to_string(),
        }
    }

    #[test]
    fn registry_round_trip_and_grants_carry_non_secret_hash() {
        let root = temp_root("roundtrip");
        let saved = upsert_entry(&root, entry("files", "npx")).unwrap();
        assert_eq!(saved.entries.len(), 1);

        let grants = grant_set(&root, "local", "claude-code", None, "files", None).unwrap();
        assert_eq!(grants.grants.len(), 1);
        let grant = &grants.grants[0];
        assert_eq!(grant.state, "on");
        assert_eq!(grant.grant_id, "local.claude-code.files");
        assert_eq!(
            grant.trusted_hash,
            trusted_hash_for(&saved.entries[0], "claude-code")
        );

        // Secret rotation cannot change the non-secret target hash.
        let before = trusted_hash_for(&saved.entries[0], "claude-code");
        let mut same_target = saved.entries[0].clone();
        same_target.env_names = vec!["API_KEY".to_string()];
        assert_eq!(trusted_hash_for(&same_target, "claude-code"), before);
        let mut changed = saved.entries[0].clone();
        changed.command = "other".to_string();
        assert_ne!(trusted_hash_for(&changed, "claude-code"), before);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn changing_confirmed_target_revokes_grants_but_unchanged_target_keeps_them() {
        let root = temp_root("reconfirm");
        let mut original = entry("files", "npx");
        original.env_names = vec!["API_KEY".to_string()];
        upsert_entry(&root, original.clone()).unwrap();
        grant_set(&root, "local", "claude-code", None, "files", None).unwrap();

        // Saving with the same non-secret target (e.g. secret rotation or status
        // refresh) does not invalidate the existing confirmation.
        let mut same_target = original.clone();
        same_target.status = "needs-sign-in".to_string();
        same_target.workspace_overrides = vec![WorkspaceOverride {
            workspace_id: "C:\\w1".to_string(),
            enabled: false,
        }];
        upsert_entry(&root, same_target).unwrap();
        assert_eq!(load_grants(&root).unwrap().grants.len(), 1);

        let mut changed = original;
        changed.args.push("--new-flag".to_string());
        upsert_entry(&root, changed.clone()).unwrap();
        assert!(load_grants(&root).unwrap().grants.is_empty());
        let renewed = grant_set(&root, "local", "claude-code", None, "files", None).unwrap();
        assert_eq!(
            renewed.grants[0].trusted_hash,
            trusted_hash_for(&changed, "claude-code")
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn entry_granted_respects_backend_workspace_and_state() {
        let root = temp_root("grant");
        let mut entry = entry("files", "npx");
        entry.workspace_overrides.push(WorkspaceOverride {
            workspace_id: "C:\\w2".to_string(),
            enabled: false,
        });
        upsert_entry(&root, entry.clone()).unwrap();
        grant_set(&root, "local", "claude-code", None, "files", None).unwrap();
        let grants = load_grants(&root).unwrap();
        assert!(entry_granted(
            &entry,
            &grants,
            "claude-code",
            Some("C:\\w1")
        ));
        assert!(!entry_granted(
            &entry,
            &grants,
            "claude-code",
            Some("C:\\w2")
        ));
        assert!(!entry_granted(&entry, &grants, "codex", None));

        // A workspace-scoped grant only covers that workspace.
        grant_set(
            &root,
            "local",
            "codex",
            Some("C:\\w1".to_string()),
            "files",
            None,
        )
        .unwrap();
        let grants = load_grants(&root).unwrap();
        assert!(entry_granted(&entry, &grants, "codex", Some("C:\\w1")));
        assert!(!entry_granted(&entry, &grants, "codex", Some("C:\\w3")));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn grant_requires_registry_entry_and_matching_host_delivery() {
        let root = temp_root("validate");
        assert!(grant_set(&root, "local", "claude", None, "missing", None).is_err());
        upsert_entry(&root, entry("files", "npx")).unwrap();
        assert!(grant_set(
            &root,
            "local",
            "claude",
            None,
            "files",
            Some(CredentialDelivery {
                host_id: "remote".to_string(),
                scopes: vec!["env.API_KEY".to_string()],
            })
        )
        .is_err());
        assert!(upsert_entry(&root, entry("bad id", "npx")).is_err());
        let mut http = entry("remote", "");
        http.transport = "http".to_string();
        http.url = "ftp://example".to_string();
        assert!(upsert_entry(&root, http).is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn deleting_entry_also_drops_its_grants() {
        let root = temp_root("delete");
        upsert_entry(&root, entry("files", "npx")).unwrap();
        grant_set(&root, "local", "claude", None, "files", None).unwrap();
        let registry = delete_entry(&root, "local", "files").unwrap();
        assert!(registry.entries.is_empty());
        assert!(load_grants(&root).unwrap().grants.is_empty());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn concurrent_delete_and_grant_set_never_leave_a_dangling_grant() {
        use std::sync::{Arc, Barrier};

        for round in 0..30 {
            let root = temp_root(&format!("race-{round}"));
            upsert_entry(&root, entry("files", "npx")).unwrap();
            let barrier = Arc::new(Barrier::new(4));
            let delete_root = root.clone();
            let delete_barrier = Arc::clone(&barrier);
            let delete = std::thread::spawn(move || {
                delete_barrier.wait();
                delete_entry(&delete_root, "local", "files").unwrap();
            });
            let grant_root = root.clone();
            let grant_barrier = Arc::clone(&barrier);
            let grant = std::thread::spawn(move || {
                grant_barrier.wait();
                for _ in 0..20 {
                    let _ = grant_set(&grant_root, "local", "codex", None, "files", None);
                }
            });
            let reader_root = root.clone();
            let reader_barrier = Arc::clone(&barrier);
            let reader = std::thread::spawn(move || {
                reader_barrier.wait();
                for _ in 0..30 {
                    let (registry, grants) = load_snapshot(&reader_root).unwrap();
                    for grant in &grants.grants {
                        assert!(
                            registry.entries.iter().any(|entry| {
                                entry.host_id == grant.host_id && entry.server_id == grant.server_id
                            }),
                            "snapshot contained a dangling grant: {grant:?}"
                        );
                    }
                }
            });
            barrier.wait();
            delete.join().unwrap();
            grant.join().unwrap();
            reader.join().unwrap();

            let (registry, grants) = load_snapshot(&root).unwrap();
            assert!(registry.entries.is_empty());
            assert!(grants.grants.is_empty(), "dangling grant: {grants:?}");
            fs::remove_dir_all(root).ok();
        }
    }

    #[test]
    fn unsupported_versions_are_never_overwritten_by_mutations() {
        let root = temp_root("versions");
        upsert_entry(&root, entry("files", "npx")).unwrap();
        grant_set(&root, "local", "claude", None, "files", None).unwrap();

        let unsupported_registry = serde_json::json!({ "version": 99, "entries": [] });
        crate::persist::save_json(&registry_path(&root), &unsupported_registry, MAX_BYTES).unwrap();
        let before = fs::read(registry_path(&root)).unwrap();
        assert!(upsert_entry(&root, entry("files", "npx")).is_err());
        assert!(delete_entry(&root, "local", "files").is_err());
        assert_eq!(fs::read(registry_path(&root)).unwrap(), before);
        let current_grants = load_grants(&root).unwrap();
        assert_eq!(current_grants.grants.len(), 1);

        crate::persist::save_json(
            &registry_path(&root),
            &McpRegistryFile {
                version: VERSION,
                entries: vec![entry("files", "npx")],
            },
            MAX_BYTES,
        )
        .unwrap();
        let unsupported_grants = serde_json::json!({ "version": 99, "grants": [] });
        crate::persist::save_json(&grants_path(&root), &unsupported_grants, MAX_BYTES).unwrap();
        let before_grants = fs::read(grants_path(&root)).unwrap();
        assert!(grant_set(&root, "local", "claude", None, "files", None).is_err());
        assert!(grant_clear(&root, "local", "claude", None, "files").is_err());
        assert!(delete_entry(&root, "local", "files").is_err());
        assert_eq!(fs::read(grants_path(&root)).unwrap(), before_grants);
        assert!(load_registry(&root)
            .unwrap()
            .entries
            .iter()
            .any(|item| item.server_id == "files"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn deleted_entry_is_returned_for_credential_cleanup_and_grant_presence_is_detected() {
        let root = temp_root("delete-cleanup");
        let mut entry = entry("files", "npx");
        entry.env_names = vec!["API_KEY".to_string()];
        entry.header_names = vec!["Authorization".to_string()];
        assert_eq!(
            credential_fields(&entry),
            vec![
                "env.API_KEY".to_string(),
                "header.Authorization".to_string()
            ]
        );
        upsert_entry(&root, entry.clone()).unwrap();
        let grants = grant_set(&root, "local", "claude", None, "files", None).unwrap();
        assert!(has_grants_for_server(&grants, "local", "files"));
        let (registry, removed) = delete_entry_with_removed(&root, "local", "files").unwrap();
        assert!(registry.entries.is_empty());
        assert_eq!(removed, Some(entry));
        let remaining = load_grants(&root).unwrap();
        assert!(!has_grants_for_server(&remaining, "local", "files"));
        let (_, removed_again) = delete_entry_with_removed(&root, "local", "files").unwrap();
        assert!(removed_again.is_none());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn diagnose_status_and_update_entry_cover_registry_diagnostics() {
        let root = temp_root("diagnose");
        let mut stdio = entry("files", "npx");
        stdio.env_names = vec!["API_KEY".to_string()];
        upsert_entry(&root, stdio.clone()).unwrap();
        assert_eq!(
            diagnose_status(&stdio, None, |_| false, |_| true, |_| true),
            "command-not-found"
        );
        assert_eq!(
            diagnose_status(&stdio, None, |_| true, |_| false, |_| true),
            "startup-error"
        );
        assert_eq!(
            diagnose_status(&stdio, None, |_| true, |_| true, |_| true),
            "ok"
        );
        let updated = update_entry_status(&root, "local", "files", "command-not-found").unwrap();
        assert_eq!(updated.status, "command-not-found");
        assert_eq!(
            load_registry(&root).unwrap().entries[0].status,
            "command-not-found"
        );
        assert!(update_entry_status(&root, "local", "missing", "ok").is_err());

        let mut http = entry("remote", "");
        http.transport = "http".to_string();
        http.url = "https://example.test/mcp".to_string();
        http.oauth = true;
        assert_eq!(
            diagnose_status(&http, Some(true), |_| true, |_| true, |_| true),
            "needs-sign-in"
        );
        assert_eq!(
            diagnose_status(&http, Some(false), |_| true, |_| true, |_| true),
            "ok"
        );
        http.oauth = false;
        http.header_names = vec!["Authorization".to_string()];
        assert_eq!(
            diagnose_status(&http, None, |_| true, |_| true, |_| false),
            "unreachable"
        );
        assert_eq!(
            diagnose_status(&http, None, |_| true, |_| true, |_| true),
            "ok"
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn t037_hosts_and_backends_do_not_cross_talk_and_corrupt_or_oversized_files_are_safe() {
        let root = temp_root("t037");
        let mut remote = entry("files", "npx");
        remote.host_id = "remote-box".to_string();
        upsert_entry(&root, entry("files", "npx")).unwrap();
        upsert_entry(&root, remote).unwrap();
        assert_eq!(load_registry(&root).unwrap().entries.len(), 2);

        grant_set(&root, "local", "claude", None, "files", None).unwrap();
        grant_set(&root, "remote-box", "claude", None, "files", None).unwrap();
        grant_set(&root, "local", "codex", None, "files", None).unwrap();
        let grants = load_grants(&root).unwrap();
        // Deleting the remote entry drops only the remote grants.
        let registry = delete_entry(&root, "remote-box", "files").unwrap();
        assert!(registry.entries.iter().all(|item| item.host_id == "local"));
        let local_entry = registry
            .entries
            .iter()
            .find(|item| item.host_id == "local")
            .unwrap();
        assert!(entry_granted(local_entry, &grants, "claude", None));
        assert!(entry_granted(local_entry, &grants, "codex", None));
        let remaining = load_grants(&root).unwrap();
        assert!(remaining
            .grants
            .iter()
            .all(|grant| grant.host_id == "local"));

        // Unsupported version is rejected.
        crate::persist::save_json(
            &registry_path(&root),
            &serde_json::json!({ "version": 99, "entries": [] }),
            MAX_BYTES,
        )
        .unwrap();
        assert!(load_registry(&root).is_err());

        // Corrupt file is backed up by persist and reported, not silently used.
        fs::write(registry_path(&root), b"{broken").unwrap();
        assert!(load_registry(&root).is_err());
        let backup = fs::read_dir(&root).unwrap().flatten().any(|item| {
            item.file_name()
                .to_string_lossy()
                .starts_with("mcp-registry.corrupt-")
        });
        assert!(backup);

        // Oversized file is rejected.
        fs::write(registry_path(&root), vec![b' '; MAX_BYTES + 1]).unwrap();
        assert!(load_registry(&root).is_err());
        fs::remove_dir_all(root).ok();
    }
}
