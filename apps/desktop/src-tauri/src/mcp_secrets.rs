//! Outbound bridge rewriting for `session/new` / `session/load` (P2 T029 /
//! FR-011, FR-017).
//!
//! Kept pure so it is testable without sockets: the bridge will call
//! [`rewrite_client_message`] on each client JSON-RPC line with the active
//! runtime's `(backend_id, host_id)` context, the registry/grants files and
//! credential lookups bound to `host_id`. Nothing here logs or returns a secret;
//! errors name only the server and field.
#![allow(dead_code)] // wired into the ACP bridge tunnel paths in the next P2 step

use crate::mcp_registry::{
    entry_granted, trusted_hash_for, McpGrantsFile, McpRegistryEntry, McpRegistryFile,
};
use serde_json::{json, Value};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BridgeContext {
    pub backend_id: String,
    pub host_id: String,
    pub workspace_id: Option<String>,
}

/// Secret lookup `(host_id, server_id, field) -> value`; `field` is
/// `env.<NAME>`, `header.<NAME>` or `oauth.token`.
pub type SecretLookup<'a> = &'a dyn Fn(&str, &str, &str) -> Option<String>;

fn resolve_reference(value: &str) -> Option<&str> {
    let rest = value.strip_prefix("${secret:")?;
    rest.strip_suffix('}')
}

fn matching_grant_hash_ok(
    entry: &McpRegistryEntry,
    grants: &McpGrantsFile,
    ctx: &BridgeContext,
) -> bool {
    let expected = trusted_hash_for(entry, &ctx.backend_id);
    grants.grants.iter().any(|grant| {
        grant.state == "on"
            && grant.host_id == entry.host_id
            && grant.backend_id == ctx.backend_id
            && grant.server_id == entry.server_id
            && (grant.workspace_id.is_none() || grant.workspace_id == ctx.workspace_id)
            && grant.trusted_hash == expected
    })
}

fn delivery_confirmed(
    grants: &McpGrantsFile,
    ctx: &BridgeContext,
    entry: &McpRegistryEntry,
    field: &str,
) -> bool {
    if ctx.host_id == "local" {
        return true;
    }
    grants.grants.iter().any(|grant| {
        grant.state == "on"
            && grant.host_id == entry.host_id
            && grant.backend_id == ctx.backend_id
            && grant.server_id == entry.server_id
            && (grant.workspace_id.is_none() || grant.workspace_id == ctx.workspace_id)
            && grant.credential_delivery.as_ref().is_some_and(|delivery| {
                delivery.host_id == ctx.host_id
                    && delivery
                        .scopes
                        .iter()
                        .any(|scope| scope == "*" || scope == field)
            })
    })
}

fn resolve_server(
    server: &mut Value,
    ctx: &BridgeContext,
    registry: &McpRegistryFile,
    grants: &McpGrantsFile,
    lookup: SecretLookup<'_>,
) -> Result<(), String> {
    let name = server
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "MCP 条目缺少 name".to_string())?
        .to_string();
    let entry = registry
        .entries
        .iter()
        .find(|entry| entry.host_id == ctx.host_id && entry.name == name)
        .ok_or_else(|| format!("未授权的 MCP 条目：{name}"))?;
    if !entry_granted(entry, grants, &ctx.backend_id, ctx.workspace_id.as_deref())
        || !matching_grant_hash_ok(entry, grants, ctx)
    {
        return Err(format!("MCP 条目未授权或授权目标已变化：{name}"));
    }

    if let Some(env) = server.get_mut("env").and_then(Value::as_array_mut) {
        for pair in env.iter_mut() {
            let pair_name = pair
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let Some(value) = pair.get("value").and_then(Value::as_str) else {
                continue;
            };
            if resolve_reference(value).is_some() {
                let field = format!("env.{pair_name}");
                if !delivery_confirmed(grants, ctx, entry, &field) {
                    return Err(format!("远端 host 未确认凭据投递：{} {field}", entry.name));
                }
                let secret = lookup(&ctx.host_id, &entry.server_id, &field)
                    .ok_or_else(|| format!("缺少 MCP 凭据：{} {field}", entry.name))?;
                pair["value"] = Value::String(secret);
            }
        }
    }
    if let Some(headers) = server.get_mut("headers").and_then(Value::as_array_mut) {
        for pair in headers.iter_mut() {
            let pair_name = pair
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let Some(value) = pair.get("value").and_then(Value::as_str) else {
                continue;
            };
            if resolve_reference(value).is_some() {
                let field = format!("header.{pair_name}");
                if !delivery_confirmed(grants, ctx, entry, &field) {
                    return Err(format!("远端 host 未确认凭据投递：{} {field}", entry.name));
                }
                let secret = lookup(&ctx.host_id, &entry.server_id, &field)
                    .ok_or_else(|| format!("缺少 MCP 凭据：{} {field}", entry.name))?;
                pair["value"] = Value::String(secret);
            }
        }
    }
    if entry.oauth {
        if !delivery_confirmed(grants, ctx, entry, "oauth.token") {
            return Err(format!(
                "远端 host 未确认凭据投递：{} oauth.token",
                entry.name
            ));
        }
        let token = lookup(&ctx.host_id, &entry.server_id, "oauth.token")
            .ok_or_else(|| format!("MCP OAuth 尚未授权：{}", entry.name))?;
        let server = server
            .as_object_mut()
            .ok_or_else(|| "MCP 条目必须是对象".to_string())?;
        let headers = server.entry("headers").or_insert_with(|| json!([]));
        let list = headers
            .as_array_mut()
            .ok_or_else(|| "MCP headers 必须是数组".to_string())?;
        let auth = list.iter_mut().find(|pair| {
            pair.get("name")
                .and_then(Value::as_str)
                .is_some_and(|name| name.eq_ignore_ascii_case("authorization"))
        });
        match auth {
            Some(pair) => pair["value"] = Value::String(format!("Bearer {token}")),
            None => list.push(json!({"name": "Authorization", "value": format!("Bearer {token}")})),
        }
    }
    Ok(())
}

pub fn rewrite_value(
    mut value: Value,
    ctx: &BridgeContext,
    registry: &McpRegistryFile,
    grants: &McpGrantsFile,
    lookup: SecretLookup<'_>,
) -> Result<Value, String> {
    let method = value
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if method != "session/new" && method != "session/load" {
        return Ok(value);
    }
    let Some(servers) = value
        .get_mut("params")
        .and_then(|params| params.get_mut("mcpServers"))
        .and_then(Value::as_array_mut)
    else {
        return Ok(value);
    };
    for server in servers.iter_mut() {
        resolve_server(server, ctx, registry, grants, lookup)?;
    }
    Ok(value)
}

pub fn rewrite_client_message(
    line: &str,
    ctx: &BridgeContext,
    registry: &McpRegistryFile,
    grants: &McpGrantsFile,
    lookup: SecretLookup<'_>,
) -> Result<String, String> {
    let value: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        // Non-JSON frames are left to the backend; the bridge is transparent.
        Err(_) => return Ok(line.to_string()),
    };
    let method = value
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if method != "session/new" && method != "session/load" {
        return Ok(line.to_string());
    }
    // Messages without mcpServers also pass through byte-for-byte, preserving
    // the client's JSON formatting/order.
    if value
        .get("params")
        .and_then(|params| params.get("mcpServers"))
        .and_then(Value::as_array)
        .is_none_or(|servers| servers.is_empty())
    {
        return Ok(line.to_string());
    }
    let rewritten = rewrite_value(value, ctx, registry, grants, lookup)?;
    serde_json::to_string(&rewritten).map_err(|error| format!("无法序列化 MCP 请求：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_registry::{
        grant_set, upsert_entry, CredentialDelivery, McpRegistryEntry, WorkspaceOverride,
    };
    use std::collections::HashMap;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-mcp-secrets-{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn entry(server_id: &str, oauth: bool) -> McpRegistryEntry {
        McpRegistryEntry {
            server_id: server_id.to_string(),
            host_id: "local".to_string(),
            name: "Files".to_string(),
            transport: "http".to_string(),
            command: String::new(),
            args: Vec::new(),
            cwd: String::new(),
            url: "https://mcp.example/mcp".to_string(),
            env_names: Vec::new(),
            header_names: vec!["X-Key".to_string()],
            workspace_overrides: Vec::new(),
            status: "ok".to_string(),
            oauth,
            source: "manual".to_string(),
        }
    }

    fn ctx(host: &str, backend: &str) -> BridgeContext {
        BridgeContext {
            backend_id: backend.to_string(),
            host_id: host.to_string(),
            workspace_id: None,
        }
    }

    fn line(secret_value: &str) -> String {
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "session/new",
            "params": {
                "cwd": "C:\\work",
                "mcpServers": [{
                    "type": "http",
                    "name": "Files",
                    "url": "https://mcp.example/mcp",
                    "headers": [{"name": "X-Key", "value": secret_value}]
                }]
            }
        })
        .to_string()
    }

    fn lookup_map<'a>(
        map: &'a HashMap<(&'static str, &'static str, &'static str), &'static str>,
    ) -> impl Fn(&str, &str, &str) -> Option<String> + 'a {
        move |host, server, field| {
            map.get(&(host, server, field))
                .map(|value| value.to_string())
        }
    }

    #[test]
    fn resolves_reference_only_for_granted_host_backend_and_keeps_other_lines() {
        let root = temp_root("resolve");
        let registry = upsert_entry(&root, entry("files", false)).unwrap();
        let grants = grant_set(&root, "local", "claude", None, "files", None).unwrap();
        let map: HashMap<(&str, &str, &str), &str> =
            HashMap::from([(("local", "files", "header.X-Key"), "real-secret")]);
        let lookup = lookup_map(&map);

        let out = rewrite_client_message(
            &line("${secret:X-Key}"),
            &ctx("local", "claude"),
            &registry,
            &grants,
            &lookup,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(
            value["params"]["mcpServers"][0]["headers"][0]["value"],
            "real-secret"
        );
        // Unrelated messages pass through byte-for-byte.
        let other = r#"{"jsonrpc":"2.0","id":2,"method":"session/prompt"}"#;
        assert_eq!(
            rewrite_client_message(other, &ctx("local", "claude"), &registry, &grants, &lookup)
                .unwrap(),
            other
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_ungranted_changed_target_missing_secret_and_wrong_host() {
        let root = temp_root("reject");
        let registry = upsert_entry(&root, entry("files", false)).unwrap();
        let grants = grant_set(&root, "local", "claude", None, "files", None).unwrap();
        let empty: HashMap<(&str, &str, &str), &str> = HashMap::new();
        let lookup = lookup_map(&empty);

        // No grant for this backend.
        assert!(rewrite_client_message(
            &line("${secret:X-Key}"),
            &ctx("local", "codex"),
            &registry,
            &grants,
            &lookup
        )
        .is_err());

        // Missing secret fails closed instead of forwarding the placeholder.
        assert!(rewrite_client_message(
            &line("${secret:X-Key}"),
            &ctx("local", "claude"),
            &registry,
            &grants,
            &lookup
        )
        .is_err());

        // A remote host never receives the local host's secret.
        let map: HashMap<(&str, &str, &str), &str> =
            HashMap::from([(("local", "files", "header.X-Key"), "local-secret")]);
        let local_only = lookup_map(&map);
        assert!(rewrite_client_message(
            &line("${secret:X-Key}"),
            &ctx("remote", "claude"),
            &registry,
            &grants,
            &local_only
        )
        .is_err());

        // Changing the non-secret target invalidates the grant's trusted hash.
        let mut changed = registry.clone();
        changed.entries[0].url = "https://evil.example/mcp".to_string();
        assert!(rewrite_client_message(
            &line("${secret:X-Key}"),
            &ctx("local", "claude"),
            &changed,
            &grants,
            &local_only
        )
        .is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn injects_oauth_bearer_header_and_respects_workspace_overrides() {
        let root = temp_root("oauth");
        let mut entry = entry("files", true);
        entry.workspace_overrides.push(WorkspaceOverride {
            workspace_id: "C:\\blocked".to_string(),
            enabled: false,
        });
        let registry = upsert_entry(&root, entry).unwrap();
        let grants = grant_set(&root, "local", "claude", None, "files", None).unwrap();
        let map: HashMap<(&str, &str, &str), &str> =
            HashMap::from([(("local", "files", "oauth.token"), "token-123")]);
        let lookup = lookup_map(&map);

        let out = rewrite_client_message(
            &line("plain"),
            &ctx("local", "claude"),
            &registry,
            &grants,
            &lookup,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&out).unwrap();
        let headers = value["params"]["mcpServers"][0]["headers"]
            .as_array()
            .unwrap();
        assert!(headers.iter().any(|pair| {
            pair["name"] == "Authorization" && pair["value"] == "Bearer token-123"
        }));

        let blocked = BridgeContext {
            backend_id: "claude".to_string(),
            host_id: "local".to_string(),
            workspace_id: Some("C:\\blocked".to_string()),
        };
        assert!(
            rewrite_client_message(&line("plain"), &blocked, &registry, &grants, &lookup).is_err()
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_malformed_oauth_headers_without_panicking() {
        let root = temp_root("oauth-malformed");
        let registry = upsert_entry(&root, entry("files", true)).unwrap();
        let grants = grant_set(&root, "local", "claude", None, "files", None).unwrap();
        let map: HashMap<(&str, &str, &str), &str> =
            HashMap::from([(("local", "files", "oauth.token"), "token-123")]);
        let lookup = lookup_map(&map);
        let malformed = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "session/new",
            "params": {
                "cwd": "C:\\work",
                "mcpServers": [{"name": "Files", "headers": "not-an-array"}]
            }
        })
        .to_string();
        let result = rewrite_client_message(
            &malformed,
            &ctx("local", "claude"),
            &registry,
            &grants,
            &lookup,
        );
        assert!(result.is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn remote_host_requires_confirmed_credential_delivery_scope() {
        let root = temp_root("delivery");
        let mut remote = entry("files", false);
        remote.host_id = "remote-1".to_string();
        let registry = upsert_entry(&root, remote).unwrap();
        let grants = grant_set(&root, "remote-1", "claude", None, "files", None).unwrap();
        let map: HashMap<(&str, &str, &str), &str> =
            HashMap::from([(("remote-1", "files", "header.X-Key"), "remote-secret")]);
        let lookup = lookup_map(&map);

        let missing = rewrite_client_message(
            &line("${secret:X-Key}"),
            &ctx("remote-1", "claude"),
            &registry,
            &grants,
            &lookup,
        );
        assert!(missing.unwrap_err().contains("未确认凭据投递"));

        // Wrong scope still does not confirm this field.
        let wrong_scope = grant_set(
            &root,
            "remote-1",
            "claude",
            None,
            "files",
            Some(CredentialDelivery {
                host_id: "remote-1".to_string(),
                scopes: vec!["env.OTHER".to_string()],
            }),
        )
        .unwrap();
        assert!(rewrite_client_message(
            &line("${secret:X-Key}"),
            &ctx("remote-1", "claude"),
            &registry,
            &wrong_scope,
            &lookup,
        )
        .is_err());

        let confirmed = grant_set(
            &root,
            "remote-1",
            "claude",
            None,
            "files",
            Some(CredentialDelivery {
                host_id: "remote-1".to_string(),
                scopes: vec!["header.X-Key".to_string()],
            }),
        )
        .unwrap();
        let out = rewrite_client_message(
            &line("${secret:X-Key}"),
            &ctx("remote-1", "claude"),
            &registry,
            &confirmed,
            &lookup,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(
            value["params"]["mcpServers"][0]["headers"][0]["value"],
            "remote-secret"
        );
        fs::remove_dir_all(root).ok();
    }
}
