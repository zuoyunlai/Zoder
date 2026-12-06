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
            eprintln!("failed to read credential {account}: {error}");
            return None;
        }
    }

    let legacy = raw_entry(LEGACY_SERVICE, account).ok()?;
    let password = match legacy.get_password() {
        Ok(password) => password,
        Err(keyring::Error::NoEntry) => return None,
        Err(error) => {
            eprintln!("failed to read legacy credential {account}: {error}");
            return None;
        }
    };
    if let Err(error) = entry.set_password(&password) {
        eprintln!("failed to migrate credential {account}: {error}");
        return Some(password);
    }
    if let Err(error) = legacy.delete_credential() {
        if !matches!(error, keyring::Error::NoEntry) {
            eprintln!("failed to delete legacy credential {account}: {error}");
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

pub fn all_provider_env_keys() -> Vec<(&'static str, String)> {
    PROVIDERS
        .iter()
        .filter_map(|(provider, env_var)| get_provider_key(provider).map(|key| (*env_var, key)))
        .collect()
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
