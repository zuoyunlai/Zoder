#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod goose;
mod platform;
mod secrets;
mod workspace;

use goose::{
    allocate_port, generate_token, prepare_goose_home, spawn_goose, GooseState,
};
use std::sync::Mutex;
use tauri::Manager;

fn initialize_backend(app: &tauri::App) -> Result<(), String> {
    let root = dirs::data_local_dir()
        .ok_or_else(|| "无法获取本地数据目录".to_string())?
        .join("RustCode");
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;

    let home = prepare_goose_home(&root).map_err(|error| error.to_string())?;
    let port = allocate_port().map_err(|error| error.to_string())?;
    let token = generate_token();
    let cwd = match std::env::var("RUSTCODE_WORKSPACE") {
        Ok(path) => path,
        Err(_) => dirs::home_dir()
            .ok_or_else(|| "无法获取用户主目录".to_string())?
            .to_string_lossy()
            .into_owned(),
    };

    let keys = secrets::all_provider_env_keys();
    let child = spawn_goose(&home, port, &token, &keys)
        .map_err(|error| format!("无法启动 goose sidecar：{error}"))?;
    let job = platform::keep_sidecar_alive_with_app(&child);

    app.manage(GooseState {
        port,
        token,
        cwd,
        child: Mutex::new(Some(child)),
        job,
    });

    Ok(())
}

fn main() {
    if !platform::ensure_single_instance() {
        return;
    }

    tauri::Builder::default()
        .setup(|app| {
            if let Err(message) = initialize_backend(app) {
                platform::show_error_dialog("RustCode 启动失败", &message);
                return Err(std::io::Error::other(message).into());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap::bootstrap,
            bootstrap::pairing_link,
            bootstrap::set_provider_key,
            bootstrap::has_provider_key,
            workspace::validate_workspace,
            workspace::list_workspace_dir,
            workspace::read_workspace_file,
            workspace::pick_workspace
        ])
        .build(tauri::generate_context!())
        .expect("error while building RustCode")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<GooseState>() {
                    if let Some(mut child) = state
                        .child
                        .lock()
                        .ok()
                        .and_then(|mut guard| guard.take())
                    {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        });
}
