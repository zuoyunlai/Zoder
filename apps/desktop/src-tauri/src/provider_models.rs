use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelEntry {
    pub name: String,
    #[serde(default)]
    pub context_limit: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_preservation_format: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSummary {
    pub id: String,
    pub file: String,
    pub display_name: String,
    pub base_url: String,
    pub api_key_env: String,
    pub key_account: String,
    pub builtin: bool,
    pub has_key: bool,
    pub models: Vec<ModelEntry>,
    pub timeout_seconds: Option<u64>,
    pub max_retries: Option<u64>,
    pub initial_retry_interval_ms: Option<u64>,
    pub max_retry_interval_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preserves_thinking: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInput {
    pub id: String,
    #[serde(default)]
    pub original_file: Option<String>,
    pub display_name: String,
    pub base_url: String,
    pub api_key_env: String,
    pub models: Vec<ModelEntry>,
    #[serde(default)]
    pub timeout_seconds: Option<u64>,
    #[serde(default)]
    pub max_retries: Option<u64>,
    #[serde(default)]
    pub initial_retry_interval_ms: Option<u64>,
    #[serde(default)]
    pub max_retry_interval_ms: Option<u64>,
    #[serde(default)]
    pub preserves_thinking: Option<bool>,
}

const PRESETS: &[(&str, &str, &str)] = &[
    ("deepseek", "deepseek.json", "zoder-deepseek"),
    ("qwen", "qwen.json", "zoder-qwen"),
    ("glm", "glm.json", "zoder-glm"),
    ("kimi", "kimi.json", "zoder-kimi"),
    ("doubao", "doubao.json", "zoder-doubao"),
    ("minimax", "minimax.json", "zoder-minimax"),
];

const BUILTIN_API_KEY_ENVS: &[(&str, &str)] = &[
    ("deepseek", "DEEPSEEK_API_KEY"),
    ("qwen", "DASHSCOPE_API_KEY"),
    ("glm", "ZHIPU_API_KEY"),
    ("kimi", "MOONSHOT_API_KEY"),
    ("doubao", "ARK_API_KEY"),
    ("minimax", "MINIMAX_API_KEY"),
];

const RESERVED_API_KEY_ENVS: &[&str] = &[
    "TYPESAFE_API_KEY",
    "GOOSE_SERVER__SECRET_KEY",
    "ZODER_SECRET_BROKER_TOKEN",
    "ZODER_SECRET_BROKER_URL",
    "ZODER_SECRET_ENV_NAMES",
];

const MAX_PROVIDER_FILE_BYTES: usize = 1024 * 1024;

fn read_provider_text(path: &std::path::Path) -> std::io::Result<String> {
    match crate::fsutil::read_capped(path, MAX_PROVIDER_FILE_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => String::from_utf8(bytes)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error)),
        Ok(crate::fsutil::CappedRead::TooLarge) => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "供应商配置文件超过 1 MiB",
        )),
        Ok(crate::fsutil::CappedRead::Missing) => Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "供应商配置文件不存在",
        )),
        Err(error) => Err(error),
    }
}

fn config_dir() -> Result<PathBuf, String> {
    Ok(crate::data_root()?
        .join("goose-home")
        .join("Block")
        .join("goose")
        .join("config"))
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

fn key_for(account: &str) -> Option<String> {
    crate::secrets::get_service_key(account)
}

const RESERVED_KEY_ACCOUNTS: [&str; 2] = ["asr-openai", "typesafe"];

fn reserved_key_account(account: &str) -> bool {
    RESERVED_KEY_ACCOUNTS
        .iter()
        .any(|reserved| account.eq_ignore_ascii_case(reserved))
}

fn set_key(account: &str, key: &str) -> Result<(), String> {
    if reserved_key_account(account) {
        return Err(format!("供应商 ID 与保留账号冲突：{account}"));
    }
    crate::secrets::set_service_key(account, key)
}

fn clear_key(account: &str) -> Result<(), String> {
    if reserved_key_account(account) {
        return Err(format!("供应商 ID 与保留账号冲突：{account}"));
    }
    crate::secrets::clear_service_key(account)
}

fn parse_models(value: &Value) -> Option<Vec<ModelEntry>> {
    let models = value.get("models")?.as_array()?;
    let mut parsed = Vec::new();
    for model in models {
        let Some(name) = model.get("name").and_then(Value::as_str) else {
            continue;
        };
        parsed.push(ModelEntry {
            name: name.to_string(),
            context_limit: model.get("context_limit").and_then(|limit| limit.as_u64()),
            original_name: None,
            thinking_preservation_format: model
                .get("thinking_preservation_format")
                .and_then(Value::as_str)
                .map(str::to_string),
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
    let engine = value.get("engine").and_then(Value::as_str).unwrap_or("");
    let preserves_thinking = value
        .get("preserves_thinking")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| engine.eq_ignore_ascii_case("openai"));

    Some(ProviderSummary {
        id,
        file: String::new(),
        display_name,
        base_url,
        api_key_env,
        key_account,
        builtin,
        has_key: false,
        models: parse_models(value).unwrap_or_default(),
        timeout_seconds: value.get("timeout_seconds").and_then(|v| v.as_u64()),
        max_retries: value.get("max_retries").and_then(|v| v.as_u64()),
        initial_retry_interval_ms: value
            .get("initial_retry_interval_ms")
            .and_then(|v| v.as_u64()),
        max_retry_interval_ms: value.get("max_retry_interval_ms").and_then(|v| v.as_u64()),
        preserves_thinking: Some(preserves_thinking),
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
        let Ok(text) = read_provider_text(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(mut summary) = summary_from_value(&value, short) else {
            continue;
        };
        summary.file = file;
        summary.has_key = key_for(&summary.key_account).is_some();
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
    if reserved_key_account(id) {
        return Err(format!("供应商 ID 与保留账号冲突：{id}"));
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
    if RESERVED_API_KEY_ENVS
        .iter()
        .any(|reserved| input.api_key_env.trim().eq_ignore_ascii_case(reserved))
    {
        return Err(format!(
            "环境变量名不能使用保留变量：{}",
            input.api_key_env.trim()
        ));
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
        if let Some(format) = model.thinking_preservation_format.as_deref() {
            if !format.is_empty()
                && !matches!(
                    format,
                    "reasoning_content" | "content_prepend" | "content_xml"
                )
            {
                return Err(format!("未知的思考回放格式：{format}"));
            }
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

fn merge_models(value: &Value, models: &[ModelEntry]) -> Value {
    let existing: std::collections::HashMap<String, Value> = value
        .get("models")
        .and_then(|models| models.as_array())
        .map(|models| {
            models
                .iter()
                .filter_map(|model| {
                    let name = model.get("name")?.as_str()?.to_string();
                    Some((name, model.clone()))
                })
                .collect()
        })
        .unwrap_or_default();

    Value::Array(
        models
            .iter()
            .map(|model| {
                let source_name = model.original_name.as_deref().unwrap_or(&model.name);
                let mut entry = existing
                    .get(source_name)
                    .and_then(|model| model.as_object().cloned())
                    .unwrap_or_default();
                entry.insert("name".to_string(), json!(model.name));
                entry.insert("context_limit".to_string(), json!(model.context_limit));
                match model.thinking_preservation_format.as_deref() {
                    Some("") => {
                        entry.remove("thinking_preservation_format");
                    }
                    Some(format) => {
                        entry.insert("thinking_preservation_format".to_string(), json!(format));
                    }
                    None => {}
                }
                Value::Object(entry)
            })
            .collect(),
    )
}

fn stored_provider_path(directory: &Path, file: &str) -> Result<PathBuf, String> {
    let name = file.trim();
    let mut components = Path::new(name).components();
    let valid = matches!(components.next(), Some(std::path::Component::Normal(_)))
        && components.next().is_none()
        && name.to_ascii_lowercase().ends_with(".json");
    if !valid {
        return Err(format!("供应商文件名无效：{name}"));
    }
    let path = directory.join(name);
    if !path.is_file() {
        return Err(format!("供应商文件不存在：{name}"));
    }
    Ok(path)
}

fn write_provider_file(path: &Path, contents: &str) -> Result<(), String> {
    crate::fsutil::atomic_write(path, contents.as_bytes()).map_err(|error| error.to_string())
}

fn validate_api_key_env(
    directory: &Path,
    current_path: Option<&Path>,
    id: &str,
    api_key_env: &str,
) -> Result<(), String> {
    let env_name = api_key_env.trim();
    if let Some((owner_short, _)) = BUILTIN_API_KEY_ENVS
        .iter()
        .find(|(_, env)| env.eq_ignore_ascii_case(env_name))
    {
        let editing_short = preset_for_name(id).map(|(short, _)| short).or_else(|| {
            current_path
                .and_then(|path| path.file_name())
                .and_then(|file| file.to_str())
                .and_then(preset_for_file)
                .map(|(short, _)| short)
        });
        if editing_short != Some(owner_short) {
            return Err(format!("环境变量名已被内置供应商使用：{env_name}"));
        }
    }
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        if current_path.is_some_and(|current| current == path) {
            continue;
        }
        let Ok(text) = read_provider_text(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(other_env) = value.get("api_key_env").and_then(Value::as_str) else {
            continue;
        };
        if other_env.eq_ignore_ascii_case(env_name) {
            let owner = value
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("其他供应商");
            return Err(format!("环境变量名已被供应商 {owner} 使用：{env_name}"));
        }
    }
    Ok(())
}

fn save_to_dir(directory: &Path, input: &ProviderInput) -> Result<(), String> {
    validate_input(input)?;
    std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;

    let id = input.id.trim();
    let mut overwrite_invalid = false;
    let path = match input
        .original_file
        .as_deref()
        .map(str::trim)
        .filter(|file| !file.is_empty())
    {
        Some(file) => stored_provider_path(directory, file)?,
        None => {
            if preset_for_name(id).is_some() {
                return Err(format!("供应商 ID 与内置供应商冲突：{id}"));
            }
            let stem = id.trim_end_matches(".json");
            let collides = PRESETS.iter().any(|(short, file, _)| {
                stem.eq_ignore_ascii_case(short)
                    || file.trim_end_matches(".json").eq_ignore_ascii_case(stem)
            });
            if collides {
                return Err(format!("供应商 ID 与内置供应商冲突：{stem}"));
            }
            let path = provider_path(directory, id);
            if path.exists() {
                let usable = read_provider_text(&path)
                    .ok()
                    .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                    .and_then(|value| value.get("name").and_then(Value::as_str).map(|_| ()))
                    .is_some();
                if usable {
                    return Err(format!("供应商 ID 已存在：{id}"));
                }
                overwrite_invalid = true;
            }
            path
        }
    };
    validate_api_key_env(
        directory,
        if path.exists() {
            Some(path.as_path())
        } else {
            None
        },
        id,
        input.api_key_env.trim(),
    )?;
    let mut value: Value = if path.exists() && !overwrite_invalid {
        let text = read_provider_text(&path).map_err(|error| error.to_string())?;
        serde_json::from_str(&text).map_err(|error| error.to_string())?
    } else {
        json!({
            "engine": "openai",
            "description": "Custom OpenAI-compatible provider",
            "supports_streaming": true,
            "requires_auth": true
        })
    };
    if let Some(models) = value.get("models").and_then(Value::as_array) {
        if models
            .iter()
            .any(|model| model.get("name").and_then(Value::as_str).is_none())
        {
            return Err("供应商文件包含无法解析的模型条目，请先修复或删除".into());
        }
    }

    value["name"] = json!(id);
    value["display_name"] = json!(input.display_name.trim());
    value["base_url"] = json!(input.base_url.trim());
    value["api_key_env"] = json!(input.api_key_env.trim());
    value["models"] = merge_models(&value, &input.models);
    if let Some(timeout) = input.timeout_seconds {
        value["timeout_seconds"] = json!(timeout);
    }
    if let Some(retries) = input.max_retries {
        value["max_retries"] = json!(retries);
    }
    if let Some(interval) = input.initial_retry_interval_ms {
        value["initial_retry_interval_ms"] = json!(interval);
    }
    if let Some(interval) = input.max_retry_interval_ms {
        value["max_retry_interval_ms"] = json!(interval);
    }
    if let Some(preserves) = input.preserves_thinking {
        value["preserves_thinking"] = json!(preserves);
    }

    let output = serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?;
    write_provider_file(&path, &format!("{output}\n"))
}

fn deletable_provider_path(
    directory: &Path,
    id: &str,
    file: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    let file = file.map(str::trim).filter(|file| !file.is_empty());
    let path = match file {
        Some(file) => stored_provider_path(directory, file)?,
        None => {
            if preset_for_name(id).is_some() {
                return Err("内置供应商不能删除".into());
            }
            provider_path(directory, id)
        }
    };
    let builtin = match file {
        Some(file) => preset_for_file(file).is_some(),
        None => false,
    };
    if builtin {
        return Err("内置供应商不能删除".into());
    }
    Ok(path)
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
pub fn delete_model_provider(id: String, file: Option<String>) -> Result<(), String> {
    let file = file
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let directory = providers_dir()?;
    let path = deletable_provider_path(&directory, &id, file)?;
    let account = find_provider(&id, file)
        .map(|provider| provider.key_account)
        .unwrap_or_else(|_| id.clone());
    if reserved_key_account(&account) {
        // A legacy custom provider may still point at a reserved account; delete
        // its config without clearing the other module's credential.
    } else if let Err(error) = clear_key(&account) {
        crate::log_info!("provider", "clear key for {id} failed: {error}");
    }
    std::fs::remove_file(path).map_err(|error| error.to_string())
}

fn find_provider(id: &str, file: Option<&str>) -> Result<ProviderSummary, String> {
    let file = file.map(str::trim).filter(|file| !file.is_empty());
    list_providers()?
        .into_iter()
        .find(|provider| match file {
            Some(file) => provider.file == file,
            None => provider.id == id,
        })
        .ok_or_else(|| format!("未知的供应商：{id}"))
}

#[tauri::command]
pub fn set_model_provider_key(id: String, key: String, file: Option<String>) -> Result<(), String> {
    let provider = find_provider(&id, file.as_deref())?;
    set_key(&provider.key_account, &key)
}

#[tauri::command]
pub fn clear_model_provider_key(id: String, file: Option<String>) -> Result<(), String> {
    let provider = find_provider(&id, file.as_deref())?;
    clear_key(&provider.key_account)
}

fn provider_for_env<'a>(
    providers: &'a [ProviderSummary],
    name: &str,
) -> Option<&'a ProviderSummary> {
    let mut matches = providers
        .iter()
        .filter(|provider| provider.api_key_env.eq_ignore_ascii_case(name));
    let first = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    Some(first)
}

pub fn env_key(name: &str) -> Option<String> {
    if name == "TYPESAFE_API_KEY" {
        return crate::secrets::get_service_key("typesafe");
    }
    let providers = list_providers().unwrap_or_default();
    let provider = provider_for_env(&providers, name)?;
    if !provider.has_key {
        return None;
    }
    key_for(&provider.key_account)
}

pub fn all_env_names() -> Vec<String> {
    let mut names: Vec<String> = list_providers()
        .unwrap_or_default()
        .into_iter()
        .map(|provider| provider.api_key_env)
        .filter(|name| !name.is_empty())
        .collect();
    names.push("TYPESAFE_API_KEY".to_string());
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-providers-{}-{}",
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
            original_file: None,
            display_name: "Demo".into(),
            base_url: "https://example.com/v1/chat/completions".into(),
            api_key_env: "DEMO_API_KEY".into(),
            models: vec![ModelEntry {
                name: "demo-1".into(),
                context_limit: Some(1024),
                original_name: None,
                thinking_preservation_format: None,
            }],
            timeout_seconds: Some(600),
            max_retries: Some(3),
            initial_retry_interval_ms: Some(1500),
            max_retry_interval_ms: Some(45000),
            preserves_thinking: None,
        }
    }

    fn update_input(id: &str, file: &str) -> ProviderInput {
        let mut input = input(id);
        input.original_file = Some(file.into());
        input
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
        assert_eq!(summary.max_retries, Some(3));
        assert_eq!(summary.initial_retry_interval_ms, Some(1500));
        assert_eq!(summary.max_retry_interval_ms, Some(45000));
        assert_eq!(value["initial_retry_interval_ms"], 1500);
        assert_eq!(value["max_retry_interval_ms"], 45000);
        assert!(!summary.builtin);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn saves_and_clears_thinking_preservation_fields() {
        let dir = temp_dir();
        let mut input = input("demo");
        input.preserves_thinking = Some(true);
        input.models[0].thinking_preservation_format = Some("content_xml".into());
        save_to_dir(&dir, &input).unwrap();

        let path = dir.join("demo.json");
        let mut value: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(value["preserves_thinking"], true);
        assert_eq!(
            value["models"][0]["thinking_preservation_format"],
            "content_xml"
        );
        let summary = summary_from_value(&value, None).unwrap();
        assert_eq!(summary.preserves_thinking, Some(true));
        assert_eq!(
            summary.models[0].thinking_preservation_format.as_deref(),
            Some("content_xml")
        );

        let mut cleared = update_input("demo", "demo.json");
        cleared.preserves_thinking = Some(false);
        cleared.models[0].thinking_preservation_format = Some(String::new());
        save_to_dir(&dir, &cleared).unwrap();

        value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(value["preserves_thinking"], false);
        assert!(value["models"][0]
            .get("thinking_preservation_format")
            .is_none());

        let mut invalid = update_input("demo", "demo.json");
        invalid.models[0].thinking_preservation_format = Some("nonsense".into());
        assert!(save_to_dir(&dir, &invalid).is_err());

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn reports_the_effective_thinking_default_per_engine() {
        let openai = json!({
            "name": "demo",
            "engine": "openai",
            "models": [{"name": "m"}]
        });
        assert_eq!(
            summary_from_value(&openai, None)
                .unwrap()
                .preserves_thinking,
            Some(true)
        );

        let other = json!({
            "name": "demo",
            "engine": "anthropic",
            "models": [{"name": "m"}]
        });
        assert_eq!(
            summary_from_value(&other, None).unwrap().preserves_thinking,
            Some(false)
        );

        let explicit = json!({
            "name": "demo",
            "engine": "anthropic",
            "preserves_thinking": true,
            "models": [{"name": "m"}]
        });
        assert_eq!(
            summary_from_value(&explicit, None)
                .unwrap()
                .preserves_thinking,
            Some(true)
        );
    }

    #[test]
    fn updates_existing_files_and_preserves_engine() {
        let dir = temp_dir();
        save_to_dir(&dir, &input("demo")).unwrap();

        let mut updated = input("demo");
        updated.original_file = Some("demo.json".into());
        updated.display_name = "Demo 2".into();
        save_to_dir(&dir, &updated).unwrap();

        let value: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("demo.json")).unwrap()).unwrap();
        assert_eq!(value["display_name"], "Demo 2");
        assert_eq!(value["engine"], "openai");

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn preserves_hand_edited_per_model_fields() {
        let dir = temp_dir();
        save_to_dir(&dir, &input("demo")).unwrap();
        let path = dir.join("demo.json");
        let mut value: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        value["models"][0]["preserves_thinking"] = json!(true);
        value["models"][0]["max_output_tokens"] = json!(8192);
        value["models"]
            .as_array_mut()
            .unwrap()
            .push(json!({"name": "removed-model", "context_limit": 2048}));
        std::fs::write(&path, serde_json::to_string_pretty(&value).unwrap()).unwrap();

        save_to_dir(&dir, &update_input("demo", "demo.json")).unwrap();

        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["models"][0]["preserves_thinking"], true);
        assert_eq!(saved["models"][0]["max_output_tokens"], 8192);
        assert_eq!(saved["models"][0]["context_limit"], 1024);
        assert_eq!(saved["models"].as_array().unwrap().len(), 1);
        assert_eq!(saved["models"][0]["name"], "demo-1");

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rejects_invalid_or_duplicate_models() {
        let dir = temp_dir();
        let mut invalid = input("demo");
        invalid.models.push(ModelEntry {
            name: "demo-1".into(),
            context_limit: None,
            original_name: None,
            thinking_preservation_format: None,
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
        assert!(deletable_provider_path(&dir, "zoder-deepseek", None).is_err());
    }

    #[test]
    fn rejects_reserved_keyring_account_ids() {
        let dir = temp_dir();
        for id in ["asr-openai", "ASR-OpenAI", "typesafe", "TypeSafe"] {
            let error = save_to_dir(&dir, &input(id)).unwrap_err();
            assert!(error.contains("保留账号"), "{error}");
            assert!(!dir.join(format!("{id}.json")).exists());
        }
        assert!(set_key("asr-openai", "x").is_err());
        assert!(set_key("typesafe", "x").is_err());
        assert!(clear_key("asr-openai").is_err());
        assert!(clear_key("typesafe").is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rejects_duplicate_api_key_env_names_and_reserved_envs() {
        let dir = temp_dir();
        save_to_dir(&dir, &input("first")).unwrap();
        save_to_dir(&dir, &update_input("first", "first.json")).unwrap();

        let mut duplicate = input("second");
        duplicate.api_key_env = "demo_api_key".into();
        let error = save_to_dir(&dir, &duplicate).unwrap_err();
        assert!(error.contains("已被供应商 first 使用"), "{error}");

        let mut builtin = input("custom-deep");
        builtin.api_key_env = "DEEPSEEK_API_KEY".into();
        assert!(save_to_dir(&dir, &builtin).is_err());

        let mut reserved = input("custom-typesafe");
        reserved.api_key_env = "typesafe_api_key".into();
        assert!(save_to_dir(&dir, &reserved).is_err());

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ambiguous_provider_env_names_resolve_to_no_credential() {
        let mut one = summary_from_value(
            &json!({"name": "one", "api_key_env": "SHARED_API_KEY"}),
            None,
        )
        .unwrap();
        one.has_key = true;
        let mut two = summary_from_value(
            &json!({"name": "two", "api_key_env": "shared_api_key"}),
            None,
        )
        .unwrap();
        two.has_key = true;

        assert!(provider_for_env(&[one.clone(), two], "SHARED_API_KEY").is_none());
        let only_provider = [one];
        let only = provider_for_env(&only_provider, "shared_api_key").unwrap();
        assert_eq!(only.id, "one");
    }

    #[test]
    fn rejects_custom_ids_that_collide_with_builtin_files() {
        let dir = temp_dir();
        assert!(save_to_dir(&dir, &input("deepseek")).is_err());
        assert!(save_to_dir(&dir, &input("DeepSeek")).is_err());
        assert!(!dir.join("deepseek.json").exists());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rejects_creating_a_provider_with_a_preset_name() {
        let dir = temp_dir();
        assert!(save_to_dir(&dir, &input("zoder-deepseek")).is_err());
        assert!(!dir.join("deepseek.json").exists());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn updates_the_file_a_copied_provider_came_from() {
        let dir = temp_dir();
        std::fs::write(
            dir.join("deepseek.json"),
            json!({"name": "zoder-deepseek", "display_name": "Builtin"}).to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.join("my.json"),
            json!({"name": "zoder-deepseek", "display_name": "Copy"}).to_string(),
        )
        .unwrap();

        let mut input = update_input("zoder-deepseek", "my.json");
        input.display_name = "Copy 2".into();
        save_to_dir(&dir, &input).unwrap();

        let preset: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("deepseek.json")).unwrap())
                .unwrap();
        let copy: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("my.json")).unwrap()).unwrap();
        assert_eq!(preset["display_name"], "Builtin");
        assert_eq!(copy["display_name"], "Copy 2");
        assert_eq!(copy["models"].as_array().unwrap().len(), 1);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rejects_unsafe_original_file_paths() {
        let dir = temp_dir();
        for file in ["../evil.json", "sub/evil.json", "evil.txt"] {
            let mut input = input("demo");
            input.original_file = Some(file.into());
            assert!(save_to_dir(&dir, &input).is_err(), "accepted {file}");
        }
        #[cfg(windows)]
        {
            let mut absolute = input("demo");
            absolute.original_file = Some("C:evil.json".into());
            assert!(save_to_dir(&dir, &absolute).is_err());
        }
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn preserves_model_fields_when_a_model_is_renamed() {
        let dir = temp_dir();
        save_to_dir(&dir, &input("demo")).unwrap();
        let path = dir.join("demo.json");
        let mut value: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        value["models"][0]["supports_vision"] = json!(true);
        value["models"][0]["request_params"] = json!({"temperature": 0.2});
        std::fs::write(&path, serde_json::to_string_pretty(&value).unwrap()).unwrap();

        let mut renamed = update_input("demo", "demo.json");
        renamed.models[0].name = "demo-renamed".into();
        renamed.models[0].original_name = Some("demo-1".into());
        save_to_dir(&dir, &renamed).unwrap();

        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["models"][0]["name"], "demo-renamed");
        assert_eq!(saved["models"][0]["supports_vision"], true);
        assert_eq!(saved["models"][0]["request_params"]["temperature"], 0.2);
        assert_eq!(saved["models"].as_array().unwrap().len(), 1);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn refuses_to_save_over_unparsable_model_entries() {
        let dir = temp_dir();
        save_to_dir(&dir, &input("demo")).unwrap();
        let path = dir.join("demo.json");
        let mut value: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        value["models"]
            .as_array_mut()
            .unwrap()
            .push(json!({"nam": "broken"}));
        let before = serde_json::to_string_pretty(&value).unwrap();
        std::fs::write(&path, &before).unwrap();

        assert!(save_to_dir(&dir, &update_input("demo", "demo.json")).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn recovers_a_corrupt_provider_file_on_create() {
        let dir = temp_dir();
        std::fs::write(dir.join("demo.json"), "").unwrap();

        save_to_dir(&dir, &input("demo")).unwrap();

        let value: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("demo.json")).unwrap()).unwrap();
        assert_eq!(value["name"], "demo");
        assert!(!std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));
        assert!(save_to_dir(&dir, &input("demo")).is_err());

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn keeps_valid_models_when_a_sibling_is_malformed() {
        let dir = temp_dir();
        std::fs::write(
            dir.join("mixed.json"),
            json!({
                "name": "mixed",
                "models": [
                    {"name": "ok-model", "context_limit": 4096},
                    {"model": "broken"}
                ]
            })
            .to_string(),
        )
        .unwrap();

        let value: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("mixed.json")).unwrap())
                .unwrap();
        let summary = summary_from_value(&value, None).unwrap();
        assert_eq!(summary.models.len(), 1);
        assert_eq!(summary.models[0].name, "ok-model");
        assert_eq!(summary.models[0].context_limit, Some(4096));

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rejects_an_oversized_provider_file() {
        let dir = temp_dir();
        let path = dir.join("huge.json");
        std::fs::write(&path, vec![b'x'; MAX_PROVIDER_FILE_BYTES + 1]).unwrap();
        assert!(read_provider_text(&path).is_err());
        std::fs::remove_dir_all(dir).ok();
    }
}
