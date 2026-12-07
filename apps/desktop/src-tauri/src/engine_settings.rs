use crate::goose::GooseState;
use serde::Serialize;
use std::path::PathBuf;
use tauri::State;

const SETTING_KEYS: [&str; 13] = [
    "GOOSE_MAX_TURNS",
    "GOOSE_AUTO_COMPACT_THRESHOLD",
    "GOOSE_AUTO_COMPACT_TOKEN_LIMIT",
    "GOOSE_CONTEXT_LIMIT",
    "GOOSE_AUTO_EFFORT_ENABLED",
    "GOOSE_TOOL_PAIR_SUMMARIZATION",
    "GOOSE_TOOL_CALL_CUTOFF",
    "GOOSE_RECIPE_RETRY_TIMEOUT_SECONDS",
    "GOOSE_RECIPE_ON_FAILURE_TIMEOUT_SECONDS",
    "GOOSE_STOP_HOOK_BLOCK_CAP",
    "TYPESAFE_BASE_URL",
    "TYPESAFE_MODEL",
    "TYPESAFE_API_STYLE",
];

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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSettings {
    pub max_turns: String,
    pub auto_compact_threshold: String,
    pub auto_compact_token_limit: String,
    pub context_limit: String,
    pub auto_effort_enabled: String,
    pub tool_pair_summarization: String,
    pub tool_call_cutoff: String,
    pub retry_timeout: String,
    pub failure_timeout: String,
    pub stop_hook_block_cap: String,
    pub typesafe_base_url: String,
    pub typesafe_model: String,
    pub typesafe_api_style: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptFile {
    pub name: String,
    pub description: String,
    pub content: String,
    pub customized: bool,
}

fn config_dir(state: &GooseState) -> PathBuf {
    state.home.join("Block").join("goose").join("config")
}

fn config_path(state: &GooseState) -> PathBuf {
    config_dir(state).join("config.yaml")
}

fn read_value(content: &str, key: &str) -> String {
    let prefix = format!("{key}:");
    for line in content.lines() {
        if let Some(rest) = line.trim_start().strip_prefix(&prefix) {
            let value = rest.trim().trim_matches('"').trim();
            if !value.is_empty() {
                return value.to_string();
            }
        }
    }
    String::new()
}

#[tauri::command]
pub fn read_engine_settings(state: State<'_, GooseState>) -> Result<EngineSettings, String> {
    let content = std::fs::read_to_string(config_path(&state)).map_err(|e| e.to_string())?;
    Ok(EngineSettings {
        max_turns: read_value(&content, "GOOSE_MAX_TURNS"),
        auto_compact_threshold: read_value(&content, "GOOSE_AUTO_COMPACT_THRESHOLD"),
        auto_compact_token_limit: read_value(&content, "GOOSE_AUTO_COMPACT_TOKEN_LIMIT"),
        context_limit: read_value(&content, "GOOSE_CONTEXT_LIMIT"),
        auto_effort_enabled: read_value(&content, "GOOSE_AUTO_EFFORT_ENABLED"),
        tool_pair_summarization: read_value(&content, "GOOSE_TOOL_PAIR_SUMMARIZATION"),
        tool_call_cutoff: read_value(&content, "GOOSE_TOOL_CALL_CUTOFF"),
        retry_timeout: read_value(&content, "GOOSE_RECIPE_RETRY_TIMEOUT_SECONDS"),
        failure_timeout: read_value(&content, "GOOSE_RECIPE_ON_FAILURE_TIMEOUT_SECONDS"),
        stop_hook_block_cap: read_value(&content, "GOOSE_STOP_HOOK_BLOCK_CAP"),
        typesafe_base_url: read_value(&content, "TYPESAFE_BASE_URL"),
        typesafe_model: read_value(&content, "TYPESAFE_MODEL"),
        typesafe_api_style: read_value(&content, "TYPESAFE_API_STYLE"),
    })
}

fn validate_setting_value(key: &str, value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let invalid = || format!("设置值无效：{key}={trimmed}");
    match key {
        "GOOSE_AUTO_EFFORT_ENABLED" | "GOOSE_TOOL_PAIR_SUMMARIZATION" => {
            if !matches!(trimmed, "true" | "false" | "1" | "0") {
                return Err(invalid());
            }
        }
        "GOOSE_AUTO_COMPACT_THRESHOLD" => {
            let parsed: f64 = trimmed.parse().map_err(|_| invalid())?;
            if !(parsed > 0.0 && parsed <= 1.0) {
                return Err(invalid());
            }
        }
        "TYPESAFE_BASE_URL" => {
            if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
                return Err(invalid());
            }
        }
        "TYPESAFE_API_STYLE" => {
            if !matches!(trimmed, "typesafe" | "openai") {
                return Err(invalid());
            }
        }
        "TYPESAFE_MODEL" => {}
        _ => {
            let parsed: u64 = trimmed.parse().map_err(|_| invalid())?;
            if key == "GOOSE_MAX_TURNS" && parsed == 0 {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

fn update_setting_content(content: &str, key: &str, value: &str) -> String {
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
    state: State<'_, GooseState>,
    key: String,
    value: String,
) -> Result<(), String> {
    if !SETTING_KEYS.contains(&key.as_str()) {
        return Err("不支持的设置项".to_string());
    }
    validate_setting_value(&key, &value)?;
    let path = config_path(&state);
    let content =
        std::fs::read_to_string(&path).map_err(|error| format!("无法读取配置：{error}"))?;
    let output = update_setting_content(&content, &key, &value);
    crate::fsutil::atomic_write(&path, output.as_bytes()).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_prompts(state: State<'_, GooseState>) -> Vec<PromptFile> {
    let dir = config_dir(&state).join("prompts");
    PROMPTS
        .iter()
        .map(|(name, description, builtin)| {
            let override_content = std::fs::read_to_string(dir.join(name)).ok();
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
    state: State<'_, GooseState>,
    name: String,
    content: String,
) -> Result<(), String> {
    if !PROMPTS.iter().any(|(prompt, _, _)| *prompt == name) {
        return Err("不支持的提示词".to_string());
    }
    let dir = config_dir(&state).join("prompts");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(name), content).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reset_prompt(state: State<'_, GooseState>, name: String) -> Result<(), String> {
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
}
