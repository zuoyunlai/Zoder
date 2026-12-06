use crate::goose::GooseState;
use serde::Serialize;
use std::path::PathBuf;
use tauri::State;

const SETTING_KEYS: [&str; 10] = [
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
        tool_pair_summarization: read_value(
            &content,
            "GOOSE_TOOL_PAIR_SUMMARIZATION",
        ),
        tool_call_cutoff: read_value(&content, "GOOSE_TOOL_CALL_CUTOFF"),
        retry_timeout: read_value(&content, "GOOSE_RECIPE_RETRY_TIMEOUT_SECONDS"),
        failure_timeout: read_value(
            &content,
            "GOOSE_RECIPE_ON_FAILURE_TIMEOUT_SECONDS",
        ),
        stop_hook_block_cap: read_value(&content, "GOOSE_STOP_HOOK_BLOCK_CAP"),
    })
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
    let path = config_path(&state);
    let content = std::fs::read_to_string(&path).unwrap_or_default();
    let prefix = format!("{key}:");
    let trimmed = value.trim();
    let mut lines: Vec<String> = content
        .lines()
        .filter(|line| !line.trim_start().starts_with(&prefix))
        .map(str::to_string)
        .collect();
    if !trimmed.is_empty() {
        lines.push(format!("{key}: {trimmed}"));
    }
    let mut output = lines.join("\n");
    output.push('\n');
    let temp = path.with_extension("yaml.tmp");
    std::fs::write(&temp, output).map_err(|e| e.to_string())?;
    if std::fs::rename(&temp, &path).is_err() {
        std::fs::copy(&temp, &path).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&temp);
    }
    Ok(())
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
pub fn save_prompt(state: State<'_, GooseState>, name: String, content: String) -> Result<(), String> {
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
