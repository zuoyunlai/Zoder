use crate::goose::BackendState;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri::State;

const MAX_CONFIG_BYTES: usize = 1024 * 1024;
const MAX_PROMPT_BYTES: usize = 1024 * 1024;

const PROMPTS: [(&str, &str, &str); 10] = [
    (
        "system.md",
        "Main system prompt that defines goose's personality and behavior",
        include_str!("../prompts/system.md"),
    ),
    (
        "compaction.md",
        "Prompt for summarizing conversation history when context limits are reached",
        include_str!("../prompts/compaction.md"),
    ),
    (
        "compaction_summary.md",
        "Renders the structured compaction output into the post-compaction context",
        include_str!("../prompts/compaction_summary.md"),
    ),
    (
        "compaction_request.md",
        "Asks the model to summarize the conversation it is in when context limits are reached",
        include_str!("../prompts/compaction_request.md"),
    ),
    (
        "subagent_system.md",
        "System prompt for subagents spawned to handle specific tasks",
        include_str!("../prompts/subagent_system.md"),
    ),
    (
        "apps_create.md",
        "Prompt for generating new Goose apps based on the user instructions",
        include_str!("../prompts/apps_create.md"),
    ),
    (
        "apps_iterate.md",
        "Prompt for updating existing Goose apps based on feedback",
        include_str!("../prompts/apps_iterate.md"),
    ),
    (
        "permission_judge.md",
        "Prompt for analyzing tool operations for read-only detection",
        include_str!("../prompts/permission_judge.md"),
    ),
    (
        "tiny_model_system.md",
        "System prompt for tiny local models using shell command emulation",
        include_str!("../prompts/tiny_model_system.md"),
    ),
    (
        "session_name.md",
        "System prompt for generating short session names from conversation history",
        include_str!("../prompts/session_name.md"),
    ),
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingDef {
    key: String,
    field: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    min: Option<u64>,
    #[serde(default)]
    min_exclusive: Option<f64>,
    #[serde(default)]
    max: Option<f64>,
    #[serde(default)]
    values: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct EngineSchema {
    settings: Vec<SettingDef>,
}

static SCHEMA: OnceLock<EngineSchema> = OnceLock::new();

fn schema() -> &'static EngineSchema {
    SCHEMA.get_or_init(|| {
        serde_json::from_str(include_str!("../../../../ui/src/settings/engine.json"))
            .expect("engine.json must be valid")
    })
}

fn setting_def(key: &str) -> Option<&'static SettingDef> {
    schema().settings.iter().find(|def| def.key == key)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptFile {
    pub name: String,
    pub description: String,
    pub content: String,
    pub customized: bool,
}

pub(crate) fn config_dir(state: &BackendState) -> PathBuf {
    state.home.join("Block").join("goose").join("config")
}

pub(crate) fn config_path(state: &BackendState) -> PathBuf {
    config_dir(state).join("config.yaml")
}

pub(crate) fn read_config_text(path: &Path) -> io::Result<String> {
    match crate::fsutil::read_capped(path, MAX_CONFIG_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => String::from_utf8(bytes)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error)),
        Ok(crate::fsutil::CappedRead::TooLarge) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "配置文件超过 1 MiB",
        )),
        Ok(crate::fsutil::CappedRead::Missing) => {
            Err(io::Error::new(io::ErrorKind::NotFound, "配置文件不存在"))
        }
        Err(error) => Err(error),
    }
}

fn read_prompt_override(path: &Path) -> Option<String> {
    match crate::fsutil::read_capped(path, MAX_PROMPT_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => String::from_utf8(bytes).ok(),
        _ => None,
    }
}

pub(crate) fn read_value(content: &str, key: &str) -> String {
    let prefix = format!("{key}:");
    for line in content.lines() {
        // Top-level keys start at column 0; `trim_start` here made a nested
        // `  KEY:` line satisfy the read while `update_setting_content` only
        // rewrites the top-level one, so a hand-written nested override kept
        // winning after every save (audit A8-5).
        if let Some(rest) = line.strip_prefix(&prefix) {
            let value = rest.trim().trim_matches('"').trim();
            if !value.is_empty() {
                return value.to_string();
            }
        }
    }
    String::new()
}

#[tauri::command]
pub fn read_engine_settings(
    state: State<'_, BackendState>,
) -> Result<BTreeMap<String, String>, String> {
    let content = read_config_text(&config_path(&state)).map_err(|e| e.to_string())?;
    Ok(schema()
        .settings
        .iter()
        .map(|def| (def.field.clone(), read_value(&content, &def.key)))
        .collect())
}

fn validate_setting_value(key: &str, value: &str) -> Result<(), String> {
    let Some(def) = setting_def(key) else {
        return Err("不支持的设置项".to_string());
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let invalid = || format!("设置值无效：{key}={trimmed}");
    if trimmed.chars().any(char::is_control) {
        return Err(invalid());
    }
    match def.kind.as_str() {
        "bool" => {
            if !matches!(trimmed, "true" | "false" | "1" | "0") {
                return Err(invalid());
            }
        }
        "int" => {
            let parsed: u64 = trimmed.parse().map_err(|_| invalid())?;
            if def.min.is_some_and(|min| parsed < min) {
                return Err(invalid());
            }
        }
        "number" => {
            let parsed: f64 = trimmed.parse().map_err(|_| invalid())?;
            if def.min_exclusive.is_some_and(|min| parsed <= min) {
                return Err(invalid());
            }
            if def.max.is_some_and(|max| parsed > max) {
                return Err(invalid());
            }
        }
        "url" => {
            if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
                return Err(invalid());
            }
        }
        "enum" if !def.values.iter().any(|candidate| candidate == trimmed) => {
            return Err(invalid());
        }
        _ => {}
    }
    Ok(())
}

pub(crate) fn update_setting_content(content: &str, key: &str, value: &str) -> String {
    let newline = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let prefix = format!("{key}:");
    let mut lines: Vec<String> = content
        .lines()
        .filter(|line| !line.starts_with(&prefix))
        .map(str::to_string)
        .collect();
    let trimmed = value.trim();
    if !trimmed.is_empty() {
        lines.push(format!("{key}: {trimmed}"));
    }
    let mut output = lines.join(newline);
    if !output.is_empty() && !output.ends_with(newline) {
        output.push_str(newline);
    }
    output
}

#[tauri::command]
pub fn save_engine_setting(
    state: State<'_, BackendState>,
    key: String,
    value: String,
) -> Result<(), String> {
    if setting_def(&key).is_none() {
        return Err("不支持的设置项".to_string());
    }
    validate_setting_value(&key, &value)?;
    let path = config_path(&state);
    let content = read_config_text(&path).map_err(|error| format!("无法读取配置：{error}"))?;
    let output = update_setting_content(&content, &key, &value);
    crate::fsutil::atomic_write(&path, output.as_bytes()).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_prompts(state: State<'_, BackendState>) -> Vec<PromptFile> {
    let dir = config_dir(&state).join("prompts");
    PROMPTS
        .iter()
        .map(|(name, description, builtin)| {
            let override_content = read_prompt_override(&dir.join(name));
            let customized = override_content.is_some();
            PromptFile {
                name: (*name).to_string(),
                description: (*description).to_string(),
                content: override_content.unwrap_or_else(|| (*builtin).to_string()),
                customized,
            }
        })
        .collect()
}

#[tauri::command]
pub fn save_prompt(
    state: State<'_, BackendState>,
    name: String,
    content: String,
) -> Result<(), String> {
    if !PROMPTS.iter().any(|(prompt, _, _)| *prompt == name) {
        return Err("不支持的提示词".to_string());
    }
    if content.len() > MAX_PROMPT_BYTES {
        return Err("提示词超过 1 MiB".to_string());
    }
    let dir = config_dir(&state).join("prompts");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    crate::fsutil::atomic_write(&dir.join(name), content.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reset_prompt(state: State<'_, BackendState>, name: String) -> Result<(), String> {
    if !PROMPTS.iter().any(|(prompt, _, _)| *prompt == name) {
        return Err("不支持的提示词".to_string());
    }
    let path = config_dir(&state).join("prompts").join(name);
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

pub const TYPESAFE_ACCOUNT: &str = "typesafe";

#[tauri::command]
pub fn has_typesafe_key() -> bool {
    crate::secrets::get_service_key(TYPESAFE_ACCOUNT).is_some()
}

#[tauri::command]
pub fn set_typesafe_key(key: String) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        crate::secrets::clear_service_key(TYPESAFE_ACCOUNT)
    } else {
        crate::secrets::set_service_key(TYPESAFE_ACCOUNT, trimmed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_setting_values() {
        for (key, value) in [
            ("GOOSE_MAX_TURNS", "1"),
            ("GOOSE_MAX_TURNS", ""),
            ("GOOSE_AUTO_COMPACT_THRESHOLD", "0.8"),
            ("GOOSE_AUTO_EFFORT_ENABLED", "true"),
            ("GOOSE_TOOL_PAIR_SUMMARIZATION", "0"),
            ("GOOSE_CONTEXT_LIMIT", "128000"),
            (
                "TYPESAFE_BASE_URL",
                "https://maas-api.antdigital.com/v1/chat/completions",
            ),
            ("TYPESAFE_API_STYLE", "openai"),
            ("TYPESAFE_MODEL", "qwen-plus"),
        ] {
            assert!(validate_setting_value(key, value).is_ok(), "{key}={value}");
        }
        for (key, value) in [
            ("GOOSE_MAX_TURNS", "0"),
            ("GOOSE_AUTO_COMPACT_THRESHOLD", "0"),
            ("GOOSE_AUTO_COMPACT_THRESHOLD", "1.5"),
            ("GOOSE_AUTO_COMPACT_THRESHOLD", "fast"),
            ("GOOSE_AUTO_EFFORT_ENABLED", "yes"),
            ("GOOSE_CONTEXT_LIMIT", "-1"),
            ("GOOSE_TOOL_CALL_CUTOFF", "1.5"),
            ("TYPESAFE_BASE_URL", "maas-api.antdigital.com"),
            ("TYPESAFE_API_STYLE", "other"),
            ("TYPESAFE_MODEL", "qwen\nGOOSE_MODE: auto"),
            ("TYPESAFE_MODEL", "qwen\r\nGOOSE_MODE: auto"),
            ("TYPESAFE_BASE_URL", "https://example.com\nGOOSE_MODE: auto"),
        ] {
            assert!(validate_setting_value(key, value).is_err(), "{key}={value}");
        }
    }

    #[test]
    fn updates_only_top_level_keys_and_preserves_crlf() {
        let content = "OTHER: 1\r\nGOOSE_MAX_TURNS: 2\r\nNESTED:\r\n  GOOSE_MAX_TURNS: 3\r\n";
        let output = update_setting_content(content, "GOOSE_MAX_TURNS", "5");

        assert!(output.starts_with("OTHER: 1\r\n"));
        assert!(output.contains("NESTED:\r\n  GOOSE_MAX_TURNS: 3\r\n"));
        assert!(output.contains("GOOSE_MAX_TURNS: 5\r\n"));
        assert_eq!(output.matches("\nGOOSE_MAX_TURNS:").count(), 1);
    }

    #[test]
    fn removes_a_setting_without_touching_comments() {
        let content = "# GOOSE_MAX_TURNS: default\nGOOSE_MAX_TURNS: 2\nOTHER: 1\n";
        let output = update_setting_content(content, "GOOSE_MAX_TURNS", "");

        assert!(output.contains("# GOOSE_MAX_TURNS: default"));
        assert!(!output.contains("\nGOOSE_MAX_TURNS: 2"));
        assert!(output.contains("OTHER: 1"));
    }

    #[test]
    fn schema_keys_accept_representative_values() {
        for def in &schema().settings {
            let value = match def.kind.as_str() {
                "bool" => "true",
                "int" => "1",
                "number" => "0.5",
                "url" => "https://example.com",
                "enum" => def.values.first().map(String::as_str).unwrap_or_default(),
                _ => "text",
            };
            assert!(
                validate_setting_value(&def.key, value).is_ok(),
                "{}={value}",
                def.key
            );
        }
    }

    #[test]
    fn rejects_keys_outside_the_schema() {
        assert_eq!(
            validate_setting_value("GOOSE_NOT_A_SETTING", "1").unwrap_err(),
            "不支持的设置项"
        );
    }

    #[test]
    fn schema_keys_and_fields_are_unique() {
        let mut keys = std::collections::HashSet::new();
        let mut fields = std::collections::HashSet::new();
        for def in &schema().settings {
            assert!(keys.insert(&def.key), "duplicate key {}", def.key);
            assert!(fields.insert(&def.field), "duplicate field {}", def.field);
        }
    }

    #[test]
    fn rejects_values_outside_schema_constraints() {
        assert!(validate_setting_value("TYPESAFE_API_STYLE", "other").is_err());
        assert!(validate_setting_value("TYPESAFE_BASE_URL", "ftp://example.com").is_err());
        assert!(validate_setting_value("GOOSE_MAX_TURNS", "0").is_err());
    }

    #[test]
    fn rejects_oversized_config_and_prompt_files() {
        let dir = std::env::temp_dir().join(format!(
            "zoder-engine-settings-{}-{}",
            std::process::id(),
            crate::goose::generate_token()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let config = dir.join("config.yaml");
        std::fs::write(&config, vec![b'x'; MAX_CONFIG_BYTES + 1]).unwrap();
        assert!(read_config_text(&config).is_err());

        let prompt = dir.join("system.md");
        std::fs::write(&prompt, vec![b'x'; MAX_PROMPT_BYTES + 1]).unwrap();
        assert!(read_prompt_override(&prompt).is_none());
        std::fs::remove_dir_all(dir).ok();
    }
}
