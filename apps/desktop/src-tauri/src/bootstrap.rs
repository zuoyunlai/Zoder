use crate::goose::GooseState;
use crate::secrets;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub acp_url: String,
    pub token: String,
    pub cwd: String,
}

#[tauri::command]
pub fn bootstrap(state: State<'_, GooseState>) -> Bootstrap {
    Bootstrap {
        acp_url: format!("ws://127.0.0.1:{}/acp", state.port),
        token: state.token.clone(),
        cwd: state.cwd.clone(),
    }
}

#[tauri::command]
pub fn set_provider_key(provider: String, key: String) -> Result<(), String> {
    secrets::set_provider_key(&provider, &key)
}

#[tauri::command]
pub fn has_provider_key(provider: String) -> bool {
    secrets::get_provider_key(&provider).is_some()
}

#[tauri::command]
pub fn clear_provider_key(provider: String) -> Result<(), String> {
    secrets::clear_provider_key(&provider)
}
