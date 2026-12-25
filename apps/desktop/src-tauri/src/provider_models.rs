use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const FETCH_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_MODELS_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_FETCHED_MODELS: usize = 500;
const MAX_MODEL_ID_CHARS: usize = 200;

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
        // Audit A8-4: deleting the config anyway stranded the credential in
        // the Windows credential manager with no UI path left to reach it.
        return Err(format!("清除凭据失败，供应商未删除：{error}"));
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

/// One model returned by the provider's OpenAI-compatible `GET /models`.
/// Context limit is present only when the provider reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedModel {
    pub id: String,
    pub context_limit: Option<u64>,
}

/// Derives the model-list endpoint from the provider's chat-completions URL.
///
/// `https://host/v1/chat/completions` → `https://host/v1/models`;
/// a bare origin gets `/v1/models`; any other path gets `/models` appended.
/// Query and fragment are dropped, and embedded credentials are rejected so a
/// provider URL can never smuggle them into the request.
pub fn models_endpoint(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return Err("API 地址不能为空".into());
    }
    let mut url = url::Url::parse(trimmed).map_err(|_| "API 地址无效".to_string())?;
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err("API 地址必须使用 http 或 https".into()),
    }
    if url.host_str().is_none() {
        return Err("API 地址缺少主机名".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("API 地址不能包含用户名或密码".into());
    }
    let path = url.path().trim_end_matches('/').to_string();
    let models_path = if let Some(prefix) = path.strip_suffix("/chat/completions") {
        format!("{prefix}/models")
    } else if path.ends_with("/models") {
        path.clone()
    } else if path.ends_with("/v1") {
        format!("{path}/models")
    } else if path.is_empty() {
        "/v1/models".to_string()
    } else {
        format!("{path}/models")
    };
    url.set_path(&models_path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.to_string())
}

fn positive_u64(value: &Value) -> Option<u64> {
    if let Some(number) = value.as_u64() {
        return (number > 0).then_some(number);
    }
    value
        .as_str()
        .and_then(|text| text.trim().parse::<u64>().ok())
        .filter(|number| *number > 0)
}

/// Reads a context limit a provider may attach to a model entry. Official
/// OpenAI-style responses omit it; gateways sometimes include one of the
/// common spellings, and some nest it under `top_provider`.
fn context_limit_of(entry: &Value) -> Option<u64> {
    const FIELDS: [&str; 5] = [
        "context_length",
        "context_window",
        "context_limit",
        "max_context_length",
        "max_model_len",
    ];
    for field in FIELDS {
        if let Some(limit) = entry.get(field).and_then(positive_u64) {
            return Some(limit);
        }
    }
    entry
        .get("top_provider")
        .and_then(|provider| provider.get("context_length"))
        .and_then(positive_u64)
}

/// Extracts model entries from an OpenAI-compatible `/models` response. Accepts
/// `{ "data": [...] }`, `{ "models": [...] }` or a top-level array.
pub fn parse_fetched_models(value: &Value) -> Vec<FetchedModel> {
    let list = value
        .as_array()
        .or_else(|| value.get("data").and_then(Value::as_array))
        .or_else(|| value.get("models").and_then(Value::as_array));
    let Some(list) = list else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut models = Vec::new();
    for entry in list {
        let Some(id) = entry
            .get("id")
            .or_else(|| entry.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty() && id.chars().count() <= MAX_MODEL_ID_CHARS)
        else {
            continue;
        };
        if !seen.insert(id.to_string()) {
            continue;
        }
        models.push(FetchedModel {
            id: id.to_string(),
            context_limit: context_limit_of(entry),
        });
        if models.len() >= MAX_FETCHED_MODELS {
            break;
        }
    }
    models
}

async fn read_capped_response(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err("模型列表响应过大".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("读取模型列表响应失败：{error}"))?
    {
        if chunk.len() > limit.saturating_sub(bytes.len()) {
            return Err("模型列表响应过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn fetch_models_with_client(
    client: &reqwest::Client,
    base_url: &str,
    key: Option<&str>,
) -> Result<Vec<FetchedModel>, String> {
    let endpoint = models_endpoint(base_url)?;
    let mut request = client
        .get(&endpoint)
        .header(reqwest::header::ACCEPT, "application/json");
    if let Some(key) = key.map(str::trim).filter(|key| !key.is_empty()) {
        request = request.bearer_auth(key);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("拉取模型失败：{error}"))?;
    let status = response.status();
    let bytes = read_capped_response(response, MAX_MODELS_RESPONSE_BYTES).await?;
    if !status.is_success() {
        let detail = String::from_utf8_lossy(&bytes);
        let detail: String = crate::redaction::redact(detail.trim())
            .chars()
            .take(200)
            .collect();
        return Err(if detail.is_empty() {
            format!("拉取模型失败：HTTP {status}")
        } else {
            format!("拉取模型失败：HTTP {status}：{detail}")
        });
    }
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|_| "模型列表响应不是有效的 JSON".to_string())?;
    Ok(parse_fetched_models(&value))
}

async fn fetch_provider_models_from(
    base_url: &str,
    key: Option<&str>,
) -> Result<Vec<FetchedModel>, String> {
    let client = reqwest::Client::builder()
        .timeout(FETCH_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("初始化网络客户端失败：{error}"))?;
    fetch_models_with_client(&client, base_url, key).await
}

/// Resolves which key to use for a model-list request: a newly typed key wins,
/// otherwise the provider's stored key is read from the credential broker.
fn resolve_fetch_key(
    key: Option<String>,
    provider_id: Option<&str>,
    file: Option<&str>,
) -> Option<String> {
    if let Some(key) = key
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty())
    {
        return Some(key);
    }
    let id = provider_id?.trim();
    if id.is_empty() {
        return None;
    }
    let provider = find_provider(id, file).ok()?;
    key_for(&provider.key_account)
}

#[tauri::command]
pub async fn fetch_provider_models(
    base_url: String,
    key: Option<String>,
    provider_id: Option<String>,
    file: Option<String>,
) -> Result<Vec<FetchedModel>, String> {
    let resolved = resolve_fetch_key(key, provider_id.as_deref(), file.as_deref());
    fetch_provider_models_from(&base_url, resolved.as_deref()).await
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

    #[test]
    fn derives_the_models_endpoint_from_chat_completions_urls() {
        assert_eq!(
            models_endpoint("https://api.deepseek.com/v1/chat/completions").unwrap(),
            "https://api.deepseek.com/v1/models"
        );
        assert_eq!(
            models_endpoint("https://openrouter.ai/api/v1/chat/completions/").unwrap(),
            "https://openrouter.ai/api/v1/models"
        );
        assert_eq!(
            models_endpoint("https://example.com/v1").unwrap(),
            "https://example.com/v1/models"
        );
        assert_eq!(
            models_endpoint("https://example.com").unwrap(),
            "https://example.com/v1/models"
        );
        assert_eq!(
            models_endpoint("https://example.com/custom").unwrap(),
            "https://example.com/custom/models"
        );
        assert_eq!(
            models_endpoint("https://example.com/v1/models").unwrap(),
            "https://example.com/v1/models"
        );
        assert_eq!(
            models_endpoint("https://example.com/v1/chat/completions?x=1#frag").unwrap(),
            "https://example.com/v1/models"
        );
        assert!(models_endpoint("").is_err());
        assert!(models_endpoint("ftp://example.com/v1").is_err());
        assert!(models_endpoint("https://user:pass@example.com/v1").is_err());
    }

    #[test]
    fn parses_models_and_context_limits_from_provider_responses() {
        let value = json!({
            "data": [
                {"id": "deepseek-chat", "context_length": 131072},
                {"id": "glm-4.5", "context_window": "128000"},
                {"id": "gpt-4o", "top_provider": {"context_length": 128000}},
                {"id": "minimal"},
                {"id": "minimal"},
                {"id": ""},
                {"name": "named-only", "max_model_len": 4096},
                {"id": "bad-limit", "context_limit": 0}
            ]
        });
        let models = parse_fetched_models(&value);
        assert_eq!(
            models,
            vec![
                FetchedModel {
                    id: "deepseek-chat".into(),
                    context_limit: Some(131072)
                },
                FetchedModel {
                    id: "glm-4.5".into(),
                    context_limit: Some(128000)
                },
                FetchedModel {
                    id: "gpt-4o".into(),
                    context_limit: Some(128000)
                },
                FetchedModel {
                    id: "minimal".into(),
                    context_limit: None
                },
                FetchedModel {
                    id: "named-only".into(),
                    context_limit: Some(4096)
                },
                FetchedModel {
                    id: "bad-limit".into(),
                    context_limit: None
                },
            ]
        );

        let array = parse_fetched_models(&json!([{"id": "a"}, {"id": "b"}]));
        assert_eq!(array.len(), 2);
        let wrapped = parse_fetched_models(&json!({"models": [{"name": "c"}]}));
        assert_eq!(
            wrapped,
            vec![FetchedModel {
                id: "c".into(),
                context_limit: None
            }]
        );
        assert!(parse_fetched_models(&json!({"unexpected": true})).is_empty());
    }

    #[test]
    fn caps_the_number_of_parsed_models() {
        let entries: Vec<Value> = (0..MAX_FETCHED_MODELS + 10)
            .map(|index| json!({"id": format!("model-{index}")}))
            .collect();
        let models = parse_fetched_models(&json!({"data": entries}));
        assert_eq!(models.len(), MAX_FETCHED_MODELS);
    }

    fn serve_once(
        status: &str,
        body: String,
        request_out: std::sync::Arc<std::sync::Mutex<String>>,
    ) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let status = status.to_string();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buffer = [0u8; 4096];
                let mut request = String::new();
                loop {
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    if read == 0 {
                        break;
                    }
                    request.push_str(&String::from_utf8_lossy(&buffer[..read]));
                    if request.contains("\r\n\r\n") {
                        break;
                    }
                }
                *request_out.lock().unwrap() = request;
                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(body.as_bytes());
            }
        });
        format!("http://{addr}/v1/chat/completions")
    }

    fn test_client() -> reqwest::Client {
        reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
    }

    #[test]
    fn fetches_models_with_bearer_auth_and_parses_the_list() {
        let request = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let url = serve_once(
            "200 OK",
            json!({
                "data": [
                    {"id": "deepseek-chat", "context_length": 131072},
                    {"id": "deepseek-reasoner"}
                ]
            })
            .to_string(),
            request.clone(),
        );
        let models = tauri::async_runtime::block_on(fetch_models_with_client(
            &test_client(),
            &url,
            Some("sk-test"),
        ))
        .unwrap();
        assert_eq!(
            models,
            vec![
                FetchedModel {
                    id: "deepseek-chat".into(),
                    context_limit: Some(131072)
                },
                FetchedModel {
                    id: "deepseek-reasoner".into(),
                    context_limit: None
                }
            ]
        );
        let captured = request.lock().unwrap().clone();
        assert!(
            captured.starts_with("GET /v1/models HTTP/1.1"),
            "{captured}"
        );
        assert!(
            captured
                .to_ascii_lowercase()
                .contains("authorization: bearer sk-test"),
            "{captured}"
        );
    }

    #[test]
    fn reports_http_errors_without_echoing_the_key() {
        let request = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let url = serve_once(
            "401 Unauthorized",
            "invalid credentials".to_string(),
            request,
        );
        let error = tauri::async_runtime::block_on(fetch_models_with_client(
            &test_client(),
            &url,
            Some("sk-secret-value"),
        ))
        .unwrap_err();
        assert!(error.contains("HTTP 401"), "{error}");
        assert!(!error.contains("sk-secret-value"), "{error}");
    }

    #[test]
    fn rejects_an_oversized_models_response() {
        let request = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let body = "x".repeat(MAX_MODELS_RESPONSE_BYTES + 1);
        let url = serve_once("200 OK", body, request);
        let error =
            tauri::async_runtime::block_on(fetch_models_with_client(&test_client(), &url, None))
                .unwrap_err();
        assert!(error.contains("过大"), "{error}");
    }
}
