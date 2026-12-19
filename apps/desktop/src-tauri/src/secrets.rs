use keyring::Entry;

pub const SERVICE: &str = "zoder";
const LEGACY_SERVICE: &str = "rustcode";

pub const PROVIDERS: [(&str, &str); 6] = [
    ("deepseek", "DEEPSEEK_API_KEY"),
    ("qwen", "DASHSCOPE_API_KEY"),
    ("glm", "ZHIPU_API_KEY"),
    ("kimi", "MOONSHOT_API_KEY"),
    ("doubao", "ARK_API_KEY"),
    ("minimax", "MINIMAX_API_KEY"),
];

pub fn provider_env_var(provider: &str) -> Option<&'static str> {
    PROVIDERS
        .iter()
        .find(|(name, _)| *name == provider)
        .map(|(_, env_var)| *env_var)
}

fn raw_entry(service: &str, account: &str) -> Result<Entry, String> {
    Entry::new(service, account).map_err(|error| error.to_string())
}

pub fn get_service_key(account: &str) -> Option<String> {
    let entry = raw_entry(SERVICE, account).ok()?;
    match entry.get_password() {
        Ok(password) => return Some(password),
        Err(keyring::Error::NoEntry) => {}
        Err(error) => {
            crate::log_error!("secrets", "failed to read credential {account}: {error}");
            return None;
        }
    }

    let legacy = raw_entry(LEGACY_SERVICE, account).ok()?;
    let password = match legacy.get_password() {
        Ok(password) => password,
        Err(keyring::Error::NoEntry) => return None,
        Err(error) => {
            crate::log_error!(
                "secrets",
                "failed to read legacy credential {account}: {error}"
            );
            return None;
        }
    };
    if let Err(error) = entry.set_password(&password) {
        crate::log_error!("secrets", "failed to migrate credential {account}: {error}");
        return Some(password);
    }
    if let Err(error) = legacy.delete_credential() {
        if !matches!(error, keyring::Error::NoEntry) {
            crate::log_error!(
                "secrets",
                "failed to delete legacy credential {account}: {error}"
            );
        }
    }
    Some(password)
}

pub fn set_service_key(account: &str, key: &str) -> Result<(), String> {
    raw_entry(SERVICE, account)?
        .set_password(key)
        .map_err(|error| error.to_string())
}

pub fn clear_service_key(account: &str) -> Result<(), String> {
    let mut failure = None;
    for service in [SERVICE, LEGACY_SERVICE] {
        match raw_entry(service, account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(error) => failure = Some(error.to_string()),
        }
    }
    match failure {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

/// The account holding one environment value of an external backend profile:
/// `zoder.backend.<profileId>.env.<name>` (TECH.md:68). `backends.json` stores
/// only the name, so this string is the whole reference.
pub fn backend_env_account(profile_id: &str, name: &str) -> String {
    format!("{SERVICE}.backend.{profile_id}.env.{name}")
}

/// The account holding a profile's WebSocket token:
/// `zoder.backend.<profileId>.ws.token`. The profile's `token_ref` stays the
/// reference marker the file stores; the value always lives here.
pub fn backend_token_account(profile_id: &str) -> String {
    format!("{SERVICE}.backend.{profile_id}.ws.token")
}

/// Messages name the field only, never a value.
fn check_backend_id(profile_id: &str) -> Result<(), String> {
    if profile_id.is_empty() {
        return Err("backend credential profile id must not be empty".to_string());
    }
    Ok(())
}

fn check_backend_env_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("backend environment variable name must not be empty".to_string());
    }
    Ok(())
}

/// Reads one stored environment value. `None` when the id/name is unusable or
/// nothing was saved; the value is never logged.
pub fn get_backend_env(profile_id: &str, name: &str) -> Option<String> {
    check_backend_id(profile_id).ok()?;
    check_backend_env_name(name).ok()?;
    get_service_key(&backend_env_account(profile_id, name))
}

pub fn set_backend_env(profile_id: &str, name: &str, value: &str) -> Result<(), String> {
    check_backend_id(profile_id)?;
    check_backend_env_name(name)?;
    set_service_key(&backend_env_account(profile_id, name), value)
}

pub fn clear_backend_env(profile_id: &str, name: &str) -> Result<(), String> {
    check_backend_id(profile_id)?;
    check_backend_env_name(name)?;
    clear_service_key(&backend_env_account(profile_id, name))
}

/// Presence only: the value never leaves this module for an IPC call.
/// A vault read failure is reported as `false` too (`get_service_key` maps any
/// non-`NoEntry` error to `None`), so `false` is not proof the vault is empty
/// when the credential store is unavailable.
pub fn has_backend_env(profile_id: &str, name: &str) -> bool {
    get_backend_env(profile_id, name).is_some()
}

pub fn get_backend_token(profile_id: &str) -> Option<String> {
    check_backend_id(profile_id).ok()?;
    get_service_key(&backend_token_account(profile_id))
}

pub fn set_backend_token(profile_id: &str, token: &str) -> Result<(), String> {
    check_backend_id(profile_id)?;
    set_service_key(&backend_token_account(profile_id), token)
}

pub fn clear_backend_token(profile_id: &str) -> Result<(), String> {
    check_backend_id(profile_id)?;
    clear_service_key(&backend_token_account(profile_id))
}

/// Presence only: the token never leaves this module for an IPC call.
/// A vault read failure is reported as `false` too (`get_service_key` maps any
/// non-`NoEntry` error to `None`), so `false` is not proof the vault is empty
/// when the credential store is unavailable.
pub fn has_backend_token(profile_id: &str) -> bool {
    get_backend_token(profile_id).is_some()
}

/// Best-effort deletion of everything a removed profile could have stored: every
/// declared environment value plus the WebSocket token. Every account is tried —
/// one failure does not skip the rest — and the last failure is the one returned.
pub fn clear_backend_credentials(profile_id: &str, env_names: &[String]) -> Result<(), String> {
    check_backend_id(profile_id)?;
    let mut failure = None;
    for name in env_names {
        // An unusable name never had an account of its own.
        if check_backend_env_name(name).is_err() {
            continue;
        }
        if let Err(error) = clear_backend_env(profile_id, name) {
            failure = Some(error);
        }
    }
    if let Err(error) = clear_backend_token(profile_id) {
        failure = Some(error);
    }
    match failure {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

fn entry(provider: &str) -> Result<Entry, String> {
    if provider_env_var(provider).is_none() {
        return Err(format!("unsupported provider: {provider}"));
    }
    raw_entry(SERVICE, provider)
}

pub fn set_provider_key(provider: &str, key: &str) -> Result<(), String> {
    entry(provider)?;
    set_service_key(provider, key)
}

pub fn get_provider_key(provider: &str) -> Option<String> {
    entry(provider).ok()?;
    get_service_key(provider)
}

pub fn clear_provider_key(provider: &str) -> Result<(), String> {
    entry(provider)?;
    clear_service_key(provider)
}

/// Per-server MCP credential account (P2 T025): values live only in the
/// Windows credential manager; the registry stores names, never values.
pub fn mcp_secret_account(host_id: &str, server_id: &str, field: &str) -> String {
    format!("{SERVICE}.mcp.{host_id}.{server_id}.{field}")
}

pub fn mcp_oauth_account(host_id: &str, server_id: &str, kind: &str) -> String {
    format!("{SERVICE}.mcp.{host_id}.{server_id}.oauth.{kind}")
}

#[allow(dead_code)] // wired into the bridge / OAuth flow in the next P2 step
pub fn get_mcp_secret(host_id: &str, server_id: &str, field: &str) -> Option<String> {
    get_service_key(&mcp_secret_account(host_id, server_id, field))
}

pub fn set_mcp_secret(
    host_id: &str,
    server_id: &str,
    field: &str,
    value: &str,
) -> Result<(), String> {
    set_service_key(&mcp_secret_account(host_id, server_id, field), value)
}

pub fn clear_mcp_secret(host_id: &str, server_id: &str, field: &str) -> Result<(), String> {
    clear_service_key(&mcp_secret_account(host_id, server_id, field))
}

pub fn has_mcp_secret(host_id: &str, server_id: &str, field: &str) -> bool {
    get_mcp_secret(host_id, server_id, field).is_some()
}

#[allow(dead_code)] // wired into the bridge / OAuth flow in the next P2 step
pub fn get_mcp_oauth(host_id: &str, server_id: &str, kind: &str) -> Option<String> {
    get_service_key(&mcp_oauth_account(host_id, server_id, kind))
}

#[allow(dead_code)] // wired into the bridge / OAuth flow in the next P2 step
pub fn set_mcp_oauth(
    host_id: &str,
    server_id: &str,
    kind: &str,
    value: &str,
) -> Result<(), String> {
    set_service_key(&mcp_oauth_account(host_id, server_id, kind), value)
}

#[allow(dead_code)] // wired into the bridge / OAuth flow in the next P2 step
pub fn clear_mcp_oauth(host_id: &str, server_id: &str, kind: &str) -> Result<(), String> {
    clear_service_key(&mcp_oauth_account(host_id, server_id, kind))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_provider_short_names_to_env_vars() {
        assert_eq!(provider_env_var("deepseek"), Some("DEEPSEEK_API_KEY"));
        assert_eq!(provider_env_var("qwen"), Some("DASHSCOPE_API_KEY"));
        assert_eq!(provider_env_var("glm"), Some("ZHIPU_API_KEY"));
        assert_eq!(provider_env_var("kimi"), Some("MOONSHOT_API_KEY"));
        assert_eq!(provider_env_var("doubao"), Some("ARK_API_KEY"));
        assert_eq!(provider_env_var("minimax"), Some("MINIMAX_API_KEY"));
        assert_eq!(provider_env_var("unknown"), None);
    }

    #[test]
    fn rejects_unknown_provider_keys() {
        assert!(set_provider_key("unknown", "secret").is_err());
        assert!(get_provider_key("unknown").is_none());
        assert!(clear_provider_key("unknown").is_err());
    }

    // ---- EB T019: backend credentials -------------------------------------

    #[test]
    fn builds_the_documented_backend_credential_accounts() {
        assert_eq!(
            backend_env_account("local-goose", "GOOSE_MODE"),
            "zoder.backend.local-goose.env.GOOSE_MODE"
        );
        assert_eq!(
            backend_env_account("remote", "OPENAI_API_KEY"),
            "zoder.backend.remote.env.OPENAI_API_KEY"
        );
        assert_eq!(
            backend_token_account("remote"),
            "zoder.backend.remote.ws.token"
        );
    }

    /// Every entry point refuses an empty id or name before touching the keyring,
    /// so these stay keyring-free.
    #[test]
    fn rejects_empty_backend_ids_and_names() {
        assert!(set_backend_env("", "TOKEN", "value").is_err());
        assert!(set_backend_env("local", "", "value").is_err());
        assert!(clear_backend_env("", "TOKEN").is_err());
        assert!(clear_backend_env("local", "").is_err());
        assert!(get_backend_env("", "TOKEN").is_none());
        assert!(get_backend_env("local", "").is_none());
        assert!(!has_backend_env("", "TOKEN"));

        assert!(set_backend_token("", "value").is_err());
        assert!(clear_backend_token("").is_err());
        assert!(get_backend_token("").is_none());
        assert!(!has_backend_token(""));

        assert!(clear_backend_credentials("", &[]).is_err());
    }

    #[test]
    #[ignore]
    fn stores_key_from_env() {
        let Ok(key) = std::env::var("DEEPSEEK_API_KEY") else {
            return;
        };
        set_provider_key("deepseek", &key).unwrap();
        assert!(get_provider_key("deepseek").is_some());
    }
}
