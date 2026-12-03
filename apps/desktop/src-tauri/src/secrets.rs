use keyring::Entry;

const SERVICE: &str = "rustcode";
const ACCOUNT: &str = "deepseek";

fn entry() -> Result<Entry, String> {
    Entry::new(SERVICE, ACCOUNT).map_err(|error| error.to_string())
}

pub fn set_deepseek_key(key: &str) -> Result<(), String> {
    entry()?
        .set_password(key)
        .map_err(|error| error.to_string())
}

pub fn get_deepseek_key() -> Option<String> {
    entry().ok()?.get_password().ok()
}

#[allow(dead_code)]
pub fn clear_deepseek_key() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore]
    fn stores_key_from_env() {
        let Ok(key) = std::env::var("DEEPSEEK_API_KEY") else {
            return;
        };
        set_deepseek_key(&key).unwrap();
        assert!(get_deepseek_key().is_some());
    }
}
