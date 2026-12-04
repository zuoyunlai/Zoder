use keyring::Entry;

const SERVICE: &str = "rustcode";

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

fn entry(provider: &str) -> Result<Entry, String> {
    if provider_env_var(provider).is_none() {
        return Err(format!("unsupported provider: {provider}"));
    }
    Entry::new(SERVICE, provider).map_err(|error| error.to_string())
}

pub fn set_provider_key(provider: &str, key: &str) -> Result<(), String> {
    entry(provider)?
        .set_password(key)
        .map_err(|error| error.to_string())
}

pub fn get_provider_key(provider: &str) -> Option<String> {
    entry(provider).ok()?.get_password().ok()
}

pub fn clear_provider_key(provider: &str) -> Result<(), String> {
    match entry(provider)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

pub fn all_provider_env_keys() -> Vec<(&'static str, String)> {
    PROVIDERS
        .iter()
        .filter_map(|(provider, env_var)| {
            get_provider_key(provider).map(|key| (*env_var, key))
        })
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
