use serde::Serialize;
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;
use url::Url;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub body: String,
}

const STABLE_MANIFEST: &str =
    "https://github.com/zuoyunlai/Zoder/releases/latest/download/latest.json";
const PREVIEW_MANIFEST: &str =
    "https://github.com/zuoyunlai/Zoder/releases/download/preview/latest.json";

fn channel_endpoint(channel: &str) -> Result<&'static str, String> {
    match channel {
        "" | "stable" => Ok(STABLE_MANIFEST),
        "preview" => Ok(PREVIEW_MANIFEST),
        other => Err(format!("未知更新通道：{other}")),
    }
}

fn ensure_release_build() -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("开发构建不支持自动更新".to_string());
    }
    Ok(())
}

fn updater(app: &AppHandle, channel: &str) -> Result<tauri_plugin_updater::Updater, String> {
    ensure_release_build()?;
    let endpoint: Url = channel_endpoint(channel)?
        .parse()
        .map_err(|error: url::ParseError| error.to_string())?;
    app.updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| error.to_string())?
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    channel: Option<String>,
) -> Result<Option<UpdateInfo>, String> {
    let updater = updater(&app, channel.as_deref().unwrap_or("stable"))?;
    let update = updater.check().await.map_err(|error| error.to_string())?;
    Ok(update.map(|update| UpdateInfo {
        version: update.version,
        current_version: update.current_version,
        body: update.body.unwrap_or_default(),
    }))
}

#[tauri::command]
pub async fn install_update(app: AppHandle, channel: Option<String>) -> Result<(), String> {
    let updater = updater(&app, channel.as_deref().unwrap_or("stable"))?;
    let Some(update) = updater.check().await.map_err(|error| error.to_string())? else {
        return Err("没有可用更新".to_string());
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_channels_to_manifest_endpoints() {
        assert_eq!(channel_endpoint("stable").unwrap(), STABLE_MANIFEST);
        assert_eq!(channel_endpoint("").unwrap(), STABLE_MANIFEST);
        assert_eq!(channel_endpoint("preview").unwrap(), PREVIEW_MANIFEST);
        assert!(channel_endpoint("nightly").is_err());
    }

    #[test]
    fn rejects_updates_in_debug_builds() {
        assert!(ensure_release_build().is_err());
    }
}
