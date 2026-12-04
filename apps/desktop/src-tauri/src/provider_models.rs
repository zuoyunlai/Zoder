use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelEntry {
    pub name: String,
    #[serde(default)]
    pub context_limit: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSummary {
    pub id: String,
    pub display_name: String,
    pub base_url: String,
    pub api_key_env: String,
    pub key_account: String,
    pub builtin: bool,
    pub has_key: bool,
    pub models: Vec<ModelEntry>,
    pub timeout_seconds: Option<u64>,
    pub max_retries: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInput {
    pub id: String,
    pub display_name: String,
    pub base_url: String,
    pub api_key_env: String,
    pub models: Vec<ModelEntry>,
    #[serde(default)]
    pub timeout_seconds: Option<u64>,
    #[serde(default)]
    pub max_retries: Option<u64>,
}

const PRESETS: &[(&str, &str, &str)] = &[
    ("deepseek", "deepseek.json", "rustcode-deepseek"),
    ("qwen", "qwen.json", "rustcode-qwen"),
    ("glm", "glm.json", "rustcode-glm"),
    ("kimi", "kimi.json", "rustcode-kimi"),
    ("doubao", "doubao.json", "rustcode-doubao"),
    ("minimax", "minimax.json", "rustcode-minimax"),
];

fn config_dir() -> Result<PathBuf, String> {
    dirs::data_local_dir()
        .map(|root| {
            root.join("RustCode")
                .join("goose-home")
                .join("Block")
                .join("goose")
                .join("config")
        })
        .ok_or_else(|| "无法获取本地数据目录".to_string())
}

fn providers_dir() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("custom_providers"))
}

fn preset_for_file(file: &str) -> Option<(&'static str, &'static str)> {
    PRESETS
        .iter()
        .find(|(_, preset_file, _)| *preset_file == file)
        .map(|(short, _, name)| (*short, *name))
}

fn preset_for_name(name: &str) -> Option<(&'static str, &'static str)> {
    PRESETS
        .iter()
        .find(|(_, _, preset_name)| *preset_name == name)
        .map(|(short, file, _)| (*short, *file))
}

fn key_entry(account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("rustcode", account).map_err(|error| error.to_string())
}

fn key_for(account: &str, builtin: bool) -> Option<String> {
    if builtin {
        crate::secrets::get_provider_key(account)
    } else {
        key_entry(account).ok()?.get_password().ok()
    }
}

fn set_key(account: &str, builtin: bool, key: &str) -> Result<(), String> {
    if builtin {
        crate::secrets::set_provider_key(account, key)
    } else {
        key_entry(account)?
            .set_password(key)
            .map_err(|error| error.to_string())
    }
}

fn clear_key(account: &str, builtin: bool) -> Result<(), String> {
    if builtin {
        crate::secrets::clear_provider_key(account)
    } else {
        match key_entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
}

fn parse_models(value: &Value) -> Option<Vec<ModelEntry>> {
    let models = value.get("models")?.as_array()?;
    let mut parsed = Vec::new();
    for model in models {
        let name = model.get("name")?.as_str()?;
        parsed.push(ModelEntry {
            name: name.to_string(),
            context_limit: model.get("context_limit").and_then(|limit| limit.as_u64()),
        });
    }
    Some(parsed)
}

fn summary_from_value(value: &Value, short: Option<&str>) -> Option<ProviderSummary> {
    let id = value.get("name")?.as_str()?.to_string();
    let display_name = value
        .get("display_name")
        .and_then(|name| name.as_str())
        .unwrap_or(&id)
        .to_string();
    let base_url = value
        .get("base_url")
        .and_then(|url| url.as_str())
        .unwrap_or_default()
        .to_string();
    let api_key_env = value
        .get("api_key_env")
        .and_then(|env| env.as_str())
        .unwrap_or_default()
        .to_string();
    let builtin = short.is_some();
    let key_account = short.unwrap_or(&id).to_string();

    Some(ProviderSummary {
        id,
        display_name,
        base_url,
        api_key_env,
        key_account,
        builtin,
        has_key: false,
        models: parse_models(value).unwrap_or_default(),
        timeout_seconds: value.get("timeout_seconds").and_then(|v| v.as_u64()),
        max_retries: value.get("max_retries").and_then(|v| v.as_u64()),
    })
}

pub fn list_providers() -> Result<Vec<ProviderSummary>, String> {
    let directory = providers_dir()?;
    if !directory.is_dir() {
        return Ok(Vec::new());
    }

    let mut providers = Vec::new();
    let entries = std::fs::read_dir(&directory).map_err(|error| error.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let file = entry.file_name().to_string_lossy().into_owned();
        let short = preset_for_file(&file).map(|(short, _)| short);
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(mut summary) = summary_from_value(&value, short) else {
            continue;
        };
        summary.has_key = key_for(&summary.key_account, summary.builtin).is_some();
        providers.push(summary);
    }

    providers.sort_by(|left, right| {
        let left_order = PRESETS
            .iter()
            .position(|(_, _, name)| *name == left.id)
            .unwrap_or(usize::MAX);
        let right_order = PRESETS
            .iter()
            .position(|(_, _, name)| *name == right.id)
            .unwrap_or(usize::MAX);
        left_order
            .cmp(&right_order)
            .then_with(|| left.display_name.cmp(&right.display_name))
    });
    Ok(providers)
}

fn validate_input(input: &ProviderInput) -> Result<(), String> {
    let id = input.id.trim();
    if id.is_empty() {
        return Err("供应商 ID 不能为空".into());
    }
    if !id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
    {
        return Err("供应商 ID 只能包含字母、数字、- 和 _".into());
    }
    if input.display_name.trim().is_empty() {
        return Err("显示名称不能为空".into());
    }
    if input.base_url.trim().is_empty() {
        return Err("API 地址不能为空".into());
    }
    if input.api_key_env.trim().is_empty() {
        return Err("环境变量名不能为空".into());
    }
    if input.models.is_empty() {
        return Err("至少保留一个模型".into());
    }
    let mut seen = std::collections::HashSet::new();
    for model in &input.models {
        let name = model.name.trim();
        if name.is_empty() {
            return Err("模型名称不能为空".into());
        }
        if !seen.insert(name.to_string()) {
            return Err(format!("模型名称重复：{name}"));
        }
    }
    Ok(())
}

fn provider_path(directory: &Path, id: &str) -> PathBuf {
    if let Some((_, file)) = preset_for_name(id) {
        directory.join(file)
    } else {
        directory.join(format!("{id}.json"))
    }
}

fn save_to_dir(directory: &Path, input: &ProviderInput) -> Result<(), String> {
    validate_input(input)?;
    std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;

    let id = input.id.trim();
    let path = provider_path(directory, id);
    let mut value: Value = if path.exists() {
        let text = std::fs::read_to_string(&path).map_err(|error| error.to_string())?;
        serde_json::from_str(&text).map_err(|error| error.to_string())?
    } else {
        json!({
            "engine": "openai",
            "description": "Custom OpenAI-compatible provider",
            "supports_streaming": true,
            "requires_auth": true
        })
    };

    value["name"] = json!(id);
    value["display_name"] = json!(input.display_name.trim());
    value["base_url"] = json!(input.base_url.trim());
    value["api_key_env"] = json!(input.api_key_env.trim());
    value["models"] = serde_json::to_value(&input.models).map_err(|error| error.to_string())?;
    if let Some(timeout) = input.timeout_seconds {
        value["timeout_seconds"] = json!(timeout);
    }
    if let Some(retries) = input.max_retries {
        value["max_retries"] = json!(retries);
    }

    let output = serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?;
    std::fs::write(path, format!("{output}\n")).map_err(|error| error.to_string())
}

fn delete_from_dir(directory: &Path, id: &str) -> Result<(), String> {
    if preset_for_name(id).is_some() {
        return Err("内置供应商不能删除".into());
    }
    let path = provider_path(directory, id);
    std::fs::remove_file(path).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_model_providers() -> Result<Vec<ProviderSummary>, String> {
    list_providers()
}

#[tauri::command]
pub fn save_model_provider(provider: ProviderInput) -> Result<(), String> {
    let directory = providers_dir()?;
    save_to_dir(&directory, &provider)
}

#[tauri::command]
pub fn delete_model_provider(id: String) -> Result<(), String> {
    let directory = providers_dir()?;
    delete_from_dir(&directory, &id)?;
    clear_key(&id, false)
}

#[tauri::command]
pub fn set_model_provider_key(id: String, key: String) -> Result<(), String> {
    let provider = list_providers()?
        .into_iter()
        .find(|provider| provider.id == id)
        .ok_or_else(|| format!("未知的供应商：{id}"))?;
    set_key(&provider.key_account, provider.builtin, &key)
}

#[tauri::command]
pub fn clear_model_provider_key(id: String) -> Result<(), String> {
    let provider = list_providers()?
        .into_iter()
        .find(|provider| provider.id == id)
        .ok_or_else(|| format!("未知的供应商：{id}"))?;
    clear_key(&provider.key_account, provider.builtin)
}

pub fn all_env_keys() -> Vec<(String, String)> {
    let Ok(providers) = list_providers() else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut keys = Vec::new();
    for provider in providers {
        if provider.api_key_env.is_empty() || !provider.has_key {
            continue;
        }
        let Some(key) = key_for(&provider.key_account, provider.builtin) else {
            continue;
        };
        if seen.insert(provider.api_key_env.clone()) {
            keys.push((provider.api_key_env, key));
        }
    }
    keys
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rustcode-providers-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn input(id: &str) -> ProviderInput {
        ProviderInput {
            id: id.into(),
            display_name: "Demo".into(),
            base_url: "https://example.com/v1/chat/completions".into(),
            api_key_env: "DEMO_API_KEY".into(),
            models: vec![ModelEntry {
                name: "demo-1".into(),
                context_limit: Some(1024),
            }],
            timeout_seconds: Some(600),
            max_retries: Some(3),
        }
    }

    #[test]
    fn saves_and_parses_custom_providers() {
        let dir = temp_dir();
        save_to_dir(&dir, &input("demo")).unwrap();

        let text = std::fs::read_to_string(dir.join("demo.json")).unwrap();
        let value: Value = serde_json::from_str(&text).unwrap();
        let summary = summary_from_value(&value, None).unwrap();

        assert_eq!(summary.id, "demo");
        assert_eq!(summary.display_name, "Demo");
        assert_eq!(summary.models[0].name, "demo-1");
        assert_eq!(summary.timeout_seconds, Some(600));
        assert!(!summary.builtin);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn updates_existing_files_and_preserves_engine() {
        let dir = temp_dir();
        save_to_dir(&dir, &input("demo")).unwrap();

        let mut updated = input("demo");
        updated.display_name = "Demo 2".into();
        save_to_dir(&dir, &updated).unwrap();

        let value: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("demo.json")).unwrap()).unwrap();
        assert_eq!(value["display_name"], "Demo 2");
        assert_eq!(value["engine"], "openai");

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rejects_invalid_or_duplicate_models() {
        let dir = temp_dir();
        let mut invalid = input("demo");
        invalid.models.push(ModelEntry {
            name: "demo-1".into(),
            context_limit: None,
        });
        assert!(save_to_dir(&dir, &invalid).is_err());

        let mut empty = input("demo");
        empty.models.clear();
        assert!(save_to_dir(&dir, &empty).is_err());

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn refuses_to_delete_builtin_providers() {
        let dir = temp_dir();
        assert!(delete_from_dir(&dir, "rustcode-deepseek").is_err());
    }
}
