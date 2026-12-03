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
pub fn pairing_link(state: State<'_, GooseState>) -> String {
    format!(
        "http://localhost:5173/?acp=ws://127.0.0.1:{}/acp&token={}&cwd={}",
        state.port,
        encode(&state.token),
        encode(&state.cwd)
    )
}

#[tauri::command]
pub fn set_deepseek_key(key: String) -> Result<(), String> {
    secrets::set_deepseek_key(&key)
}

#[tauri::command]
pub fn has_deepseek_key() -> bool {
    secrets::get_deepseek_key().is_some()
}

fn encode(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}
