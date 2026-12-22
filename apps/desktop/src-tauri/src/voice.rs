use crate::engine_settings;
use crate::goose::BackendState;
use serde::Serialize;
use tauri::State;

pub const ASR_KEY_ACCOUNT: &str = "asr-openai";

const BASE_URL_KEY: &str = "OPENAI_BASE_URL";
const MODEL_KEY: &str = "OPENAI_TRANSCRIPTION_MODEL";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    pub base_url: String,
    pub model: String,
    pub has_key: bool,
}

fn validate_base_url(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.len() > 500
        || trimmed
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
        || !(trimmed.starts_with("https://") || trimmed.starts_with("http://"))
    {
        return Err("接口地址格式无效".to_string());
    }
    Ok(())
}

fn validate_model(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.len() > 200 || trimmed.chars().any(char::is_control) {
        return Err("识别模型名称无效".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn read_voice_settings(state: State<'_, BackendState>) -> Result<VoiceSettings, String> {
    let content = engine_settings::read_config_text(&engine_settings::config_path(&state))
        .unwrap_or_default();
    Ok(VoiceSettings {
        base_url: engine_settings::read_value(&content, BASE_URL_KEY),
        model: engine_settings::read_value(&content, MODEL_KEY),
        has_key: crate::secrets::get_service_key(ASR_KEY_ACCOUNT).is_some(),
    })
}

#[tauri::command]
pub fn save_voice_settings(
    state: State<'_, BackendState>,
    base_url: String,
    model: String,
) -> Result<(), String> {
    validate_base_url(&base_url)?;
    validate_model(&model)?;
    let path = engine_settings::config_path(&state);
    let mut content = match engine_settings::read_config_text(&path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(format!("无法读取配置：{error}")),
    };
    content = engine_settings::update_setting_content(&content, BASE_URL_KEY, base_url.trim());
    content = engine_settings::update_setting_content(&content, MODEL_KEY, model.trim());
    crate::fsutil::atomic_write(&path, content.as_bytes()).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_voice_key(key: String) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("API Key 不能为空".to_string());
    }
    crate::secrets::set_service_key(ASR_KEY_ACCOUNT, trimmed)
}

#[tauri::command]
pub fn clear_voice_key() -> Result<(), String> {
    crate::secrets::clear_service_key(ASR_KEY_ACCOUNT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_http_base_urls_and_empty_values() {
        for value in [
            "",
            "https://api.siliconflow.cn/v1",
            "http://localhost:8000/v1",
        ] {
            assert!(validate_base_url(value).is_ok(), "{value}");
        }
    }

    #[test]
    fn rejects_malformed_base_urls() {
        for value in [
            "api.siliconflow.cn/v1",
            "ftp://example.com",
            "https://api.silicon flow.cn",
            "https://example.com/\nfoo",
        ] {
            assert!(validate_base_url(value).is_err(), "{value}");
        }
    }

    #[test]
    fn rejects_control_characters_in_model_names() {
        assert!(validate_model("FunAudioLLM/SenseVoiceSmall").is_ok());
        assert!(validate_model("").is_ok());
        assert!(validate_model("bad\nmodel").is_err());
    }
}
