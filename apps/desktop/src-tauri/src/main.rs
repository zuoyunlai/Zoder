#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod goose;
mod hooks_info;
mod pairing;
mod platform;
mod provider_models;
mod secrets;
mod session_db;
mod window_state;
mod workspace;
mod workspace_watch;

use goose::{allocate_port, generate_token, prepare_goose_home, spawn_goose, GooseState};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

pub fn data_root() -> Result<std::path::PathBuf, String> {
    let local = dirs::data_local_dir().ok_or_else(|| "无法获取本地数据目录".to_string())?;
    let root = local.join("Zoder");
    let legacy = local.join("RustCode");
    if !root.exists() && legacy.is_dir() {
        match std::fs::rename(&legacy, &root) {
            Ok(()) => {}
            // An older build may still hold files in the legacy directory; keep using it.
            Err(_) if legacy.is_dir() => return Ok(legacy),
            Err(error) => return Err(error.to_string()),
        }
    }
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    Ok(root)
}

fn initialize_backend(app: &tauri::App) -> Result<(), String> {
    let root = data_root()?;

    let goose_bin = goose::resolve_goose_binary();
    let pid_file = root.join("goose-sidecar.pid");
    platform::kill_stale_sidecar(&pid_file)
        .map_err(|error| format!("无法清理旧的 Zoder 后端进程：{error}"))?;

    let home = prepare_goose_home(&root).map_err(|error| error.to_string())?;

    let sessions_db = home
        .join("Block")
        .join("goose")
        .join("data")
        .join("sessions")
        .join("sessions.db");
    match session_db::ensure_readable(&sessions_db, &goose_bin, &home) {
        Ok(session_db::SessionDbOutcome::Repaired { backup }) => {
            eprintln!("repaired sessions.db; backup at {}", backup.display());
        }
        Ok(session_db::SessionDbOutcome::Quarantined { backup }) => {
            eprintln!(
                "sessions.db is unrecoverable; moved aside; backup at {}",
                backup.display()
            );
        }
        Ok(session_db::SessionDbOutcome::Untouched) => {}
        Err(error) => eprintln!("failed to check sessions.db: {error}"),
    }

    let token = generate_token();
    let cwd = match std::env::var("ZODER_WORKSPACE") {
        Ok(path) => path,
        Err(_) => dirs::home_dir()
            .ok_or_else(|| "无法获取用户主目录".to_string())?
            .to_string_lossy()
            .into_owned(),
    };

    let keys = provider_models::all_env_keys();
    let mut started: Option<(std::process::Child, u16)> = None;
    let mut last_error = String::new();
    for _ in 0..3 {
        let port = match allocate_port() {
            Ok(port) => port,
            Err(error) => {
                last_error = error.to_string();
                break;
            }
        };
        match spawn_goose(&home, port, &token, &keys) {
            Ok(mut child) => {
                if let Err(error) = platform::record_sidecar_pid(&pid_file, &child, &goose_bin) {
                    let _ = child.kill();
                    let _ = child.wait();
                    last_error = format!("无法记录 Zoder 后端进程：{error}");
                    continue;
                }
                if goose::wait_for_ready_sidecar(&mut child, port, Duration::from_secs(6)) {
                    started = Some((child, port));
                    break;
                }
                let status = child
                    .try_wait()
                    .ok()
                    .flatten()
                    .map(|status| format!("，退出码 {status}"))
                    .unwrap_or_default();
                let _ = child.kill();
                let _ = child.wait();
                last_error = format!("Zoder 后端未在端口 {port} 上就绪{status}");
            }
            Err(error) => {
                last_error = format!("无法启动 Zoder 后端：{error}");
            }
        }
    }
    let (child, port) = started.ok_or_else(|| {
        format!(
            "{last_error}。日志：{}",
            goose::sidecar_log_path(&home).display()
        )
    })?;

    let job = platform::keep_sidecar_alive_with_app(&child);

    app.manage(GooseState {
        port,
        token,
        cwd,
        home,
        pid_file,
        child: Mutex::new(Some(child)),
        job: Mutex::new(job),
    });

    Ok(())
}

fn window_state_path() -> Option<std::path::PathBuf> {
    data_root()
        .ok()
        .map(|root| root.join("window-state.json"))
}

fn restore_window(app: &tauri::App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(path) = window_state_path() else {
        return;
    };
    let Some(state) = window_state::load(&path) else {
        return;
    };

    let _ = window.set_size(tauri::PhysicalSize::new(state.width, state.height));
    let on_screen = window
        .available_monitors()
        .map(|monitors| {
            monitors.iter().any(|monitor| {
                let position = monitor.position();
                let size = monitor.size();
                state.x >= position.x - 64
                    && state.y >= position.y - 64
                    && state.x < position.x + size.width as i32
                    && state.y < position.y + size.height as i32
            })
        })
        .unwrap_or(true);
    if on_screen {
        let _ = window.set_position(tauri::PhysicalPosition::new(state.x, state.y));
    }
    if state.maximized {
        let _ = window.maximize();
    }
}

fn persist_window(window: &tauri::WebviewWindow) {
    let Some(path) = window_state_path() else {
        return;
    };
    let Ok(size) = window.outer_size() else {
        return;
    };
    let Ok(position) = window.outer_position() else {
        return;
    };
    let _ = window_state::save(
        &path,
        window_state::WindowState {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized: window.is_maximized().unwrap_or(false),
        },
    );
}

fn main() {
    if !platform::ensure_single_instance() {
        return;
    }

    tauri::Builder::default()
        .manage(pairing::PairingState::new())
        .manage(workspace_watch::WatchState::default())
        .setup(|app| {
            if let Err(message) = initialize_backend(app) {
                platform::show_error_dialog("Zoder 启动失败", &message);
                return Err(std::io::Error::other(message).into());
            }
            restore_window(app);
            if let Some(window) = app.get_webview_window("main") {
                let tracked = window.clone();
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                        persist_window(&tracked);
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap::bootstrap,
            bootstrap::set_provider_key,
            bootstrap::has_provider_key,
            bootstrap::clear_provider_key,
            bootstrap::restart_backend,
            provider_models::list_model_providers,
            provider_models::save_model_provider,
            provider_models::delete_model_provider,
            provider_models::set_model_provider_key,
            provider_models::clear_model_provider_key,
            pairing::start_pairing,
            pairing::stop_pairing,
            pairing::pairing_status,
            pairing::pairing_clients,
            pairing::revoke_pairing_client,
            hooks_info::list_hooks,
            workspace::validate_workspace,
            workspace::create_workspace,
            workspace::list_workspace_dir,
            workspace::search_workspace_files,
            workspace::read_workspace_file,
            workspace::write_workspace_file,
            workspace::create_workspace_entry,
            workspace::rename_workspace_entry,
            workspace::delete_workspace_entry,
            workspace::reveal_path,
            workspace_watch::watch_workspace,
            workspace_watch::unwatch_workspace
        ])
        .build(tauri::generate_context!())
        .expect("error while building Zoder")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<GooseState>() {
                    if let Some(mut child) =
                        state.child.lock().ok().and_then(|mut guard| guard.take())
                    {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
                if let Ok(root) = data_root() {
                    platform::clear_sidecar_pid(&root.join("goose-sidecar.pid"));
                }
            }
        });
}
