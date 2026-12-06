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
        acp_url: format!(
            "ws://127.0.0.1:{}/acp",
            state.port.load(std::sync::atomic::Ordering::SeqCst),
        ),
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

static RESTART_IN_PROGRESS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

struct RestartGuard;

impl Drop for RestartGuard {
    fn drop(&mut self) {
        RESTART_IN_PROGRESS.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn restart_backend(state: State<'_, GooseState>) -> Result<(), String> {
    if RESTART_IN_PROGRESS
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_err()
    {
        return Err("后端正在重启，请稍候".to_string());
    }
    let _restart_guard = RestartGuard;
    fn aborting(state: &GooseState) -> bool {
        state.exiting.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn abort_restart(state: &GooseState, child: &mut std::process::Child) -> Result<(), String> {
        let _ = child.kill();
        let _ = child.wait();
        let _ = crate::platform::clear_sidecar_pid(&state.pid_file);
        Err("应用正在退出".to_string())
    }

    if aborting(&state) {
        return Err("应用正在退出".to_string());
    }

    let previous = {
        let mut guard = state
            .child
            .lock()
            .map_err(|_| "后端进程状态不可用".to_string())?;
        guard.take()
    };
    if let Some(mut child) = previous {
        let _ = child.kill();
        let _ = child.wait();
    }
    crate::platform::kill_stale_sidecar(&state.pid_file).map_err(|error| error.to_string())?;

    let goose_bin = crate::goose::resolve_goose_binary();
    let keys = crate::provider_models::all_env_keys();
    let mut last_error = String::from("Zoder 后端未能重新启动");
    for attempt in 0..3 {
        if aborting(&state) {
            return Err("应用正在退出".to_string());
        }
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(300 * attempt));
        }
        let port = match crate::goose::allocate_port() {
            Ok(port) => port,
            Err(error) => {
                last_error = format!("无法分配端口：{error}");
                break;
            }
        };
        let mut child =
            match crate::goose::spawn_goose(&state.home, port, &state.token, &keys) {
                Ok(child) => child,
                Err(error) => {
                    last_error = format!("无法启动 Zoder 后端：{error}");
                    continue;
                }
            };
        if let Err(error) = crate::platform::record_sidecar_pid(&state.pid_file, &child, &goose_bin)
        {
            let _ = child.kill();
            let _ = child.wait();
            crate::platform::clear_sidecar_pid(&state.pid_file);
            last_error = format!("无法记录 Zoder 后端进程：{error}");
            continue;
        }
        if aborting(&state) {
            return abort_restart(&state, &mut child);
        }
        if !crate::goose::wait_for_ready_sidecar(
            &mut child,
            port,
            &state.token,
            crate::goose::SIDECAR_READY_TIMEOUT,
        ) {
            let _ = child.kill();
            let _ = child.wait();
            crate::platform::clear_sidecar_pid(&state.pid_file);
            last_error = format!("Zoder 后端未在端口 {port} 上就绪");
            continue;
        }
        if aborting(&state) {
            return abort_restart(&state, &mut child);
        }
        state
            .port
            .store(port, std::sync::atomic::Ordering::SeqCst);

        let job = crate::platform::keep_sidecar_alive_with_app(&child);
        let old_job = {
            let mut guard = state
                .job
                .lock()
                .map_err(|_| "后端进程状态不可用".to_string())?;
            std::mem::replace(&mut *guard, job)
        };
        crate::platform::close_sidecar_job(old_job);
        let mut guard = state
            .child
            .lock()
            .map_err(|_| "后端进程状态不可用".to_string())?;
        *guard = Some(child);
        return Ok(());
    }

    Err(last_error)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub version: String,
    pub platform: String,
    pub data_dir: String,
    pub goose_home: String,
    pub sidecar_log: String,
}

#[tauri::command]
pub fn app_diagnostics(state: State<'_, GooseState>) -> Diagnostics {
    Diagnostics {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        data_dir: crate::data_root()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        goose_home: state.home.to_string_lossy().into_owned(),
        sidecar_log: crate::goose::sidecar_log_path(&state.home)
            .to_string_lossy()
            .into_owned(),
    }
}
