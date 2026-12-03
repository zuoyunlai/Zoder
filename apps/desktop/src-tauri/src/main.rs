#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod goose;
mod secrets;
mod workspace;

use goose::{
    allocate_port, generate_token, prepare_goose_home, spawn_goose, GooseState,
};
use std::sync::Mutex;
use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let root = dirs::data_local_dir()
                .ok_or_else(|| std::io::Error::other("local data directory is unavailable"))?
                .join("RustCode");
            std::fs::create_dir_all(&root)?;

            let home = prepare_goose_home(&root)?;
            let port = allocate_port()?;
            let token = generate_token();
            let cwd = match std::env::var("RUSTCODE_WORKSPACE") {
                Ok(path) => path,
                Err(_) => dirs::home_dir()
                    .ok_or_else(|| std::io::Error::other("home directory is unavailable"))?
                    .to_string_lossy()
                    .into_owned(),
            };

            let child = spawn_goose(
                &home,
                port,
                &token,
                secrets::get_deepseek_key().as_deref(),
            )?;

            app.manage(GooseState {
                port,
                token,
                cwd,
                child: Mutex::new(Some(child)),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap::bootstrap,
            bootstrap::pairing_link,
            bootstrap::set_deepseek_key,
            bootstrap::has_deepseek_key,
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
