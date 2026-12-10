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

fn bootstrap_payload(port: u16, ticket: &str, cwd: &str) -> Bootstrap {
    Bootstrap {
        acp_url: format!("ws://127.0.0.1:{port}/acp#ticket-auth"),
        token: ticket.to_string(),
        cwd: cwd.to_string(),
    }
}

#[tauri::command]
pub fn bootstrap(state: State<'_, GooseState>) -> Bootstrap {
    bootstrap_payload(state.proxy.port, &state.proxy.ticket, &state.cwd)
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

static RESTART_GATE: RestartGate = RestartGate::new();

struct RestartGate(std::sync::atomic::AtomicBool);

impl RestartGate {
    const fn new() -> Self {
        RestartGate(std::sync::atomic::AtomicBool::new(false))
    }

    fn enter(&self) -> Option<RestartGuard<'_>> {
        self.0
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            )
            .is_ok()
            .then_some(RestartGuard { gate: self })
    }
}

struct RestartGuard<'a> {
    gate: &'a RestartGate,
}

impl Drop for RestartGuard<'_> {
    fn drop(&mut self) {
        self.gate
            .0
            .store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

pub(crate) trait RestartHost {
    fn exiting(&self) -> bool;
    fn stop_previous(&mut self);
    fn kill_stale(&mut self) -> Result<(), String>;
    fn spawn(&mut self) -> Result<(), String>;
    fn record_pid(&mut self) -> Result<(), String>;
    fn wait_ready(&mut self) -> Option<u16>;
    fn commit(&mut self, port: u16) -> Result<(), String>;
    fn cleanup_child(&mut self);
    fn sleep(&mut self, delay: std::time::Duration);
}

pub(crate) fn run_restart(host: &mut impl RestartHost) -> Result<(), String> {
    let mut last_error = String::from("Zoder 后端未能重新启动");
    for attempt in 0..3 {
        if host.exiting() {
            return Err("应用正在退出".to_string());
        }
        if attempt > 0 {
            host.sleep(std::time::Duration::from_millis(300 * attempt));
        }
        if let Err(error) = host.spawn() {
            last_error = format!("无法启动 Zoder 后端：{error}");
            continue;
        }
        if let Err(error) = host.record_pid() {
            host.cleanup_child();
            last_error = format!("无法记录 Zoder 后端进程：{error}");
            continue;
        }
        if host.exiting() {
            host.cleanup_child();
            return Err("应用正在退出".to_string());
        }
        let Some(port) = host.wait_ready() else {
            host.cleanup_child();
            last_error = "Zoder 后端未在启动超时内就绪".to_string();
            continue;
        };
        if host.exiting() {
            host.cleanup_child();
            return Err("应用正在退出".to_string());
        }
        host.commit(port)?;
        return Ok(());
    }
    Err(last_error)
}

struct RealRestartHost<'a> {
    state: &'a GooseState,
    goose_bin: std::path::PathBuf,
    child: Option<std::process::Child>,
}

impl RealRestartHost<'_> {
    fn new(state: &GooseState) -> RealRestartHost<'_> {
        RealRestartHost {
            state,
            goose_bin: crate::goose::resolve_goose_binary(),
            child: None,
        }
    }
}

impl RestartHost for RealRestartHost<'_> {
    fn exiting(&self) -> bool {
        self.state.exiting.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn stop_previous(&mut self) {
        // Stop handing the sidecar secret to a port that is about to be reused.
        self.state
            .port
            .store(0, std::sync::atomic::Ordering::SeqCst);
        let previous = self
            .state
            .child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(mut child) = previous {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn kill_stale(&mut self) -> Result<(), String> {
        crate::platform::kill_stale_sidecar(&self.state.pid_file).map_err(|error| error.to_string())
    }

    fn spawn(&mut self) -> Result<(), String> {
        let child = crate::goose::spawn_goose(
            &self.state.home,
            &self.state.token,
            &self.state.broker_url,
            &self.state.broker_token,
        )
        .map_err(|error| error.to_string())?;
        self.child = Some(child);
        Ok(())
    }

    fn record_pid(&mut self) -> Result<(), String> {
        let child = self
            .child
            .as_ref()
            .ok_or_else(|| "后端进程状态不可用".to_string())?;
        crate::platform::record_sidecar_pid(&self.state.pid_file, child, &self.goose_bin)
            .map_err(|error| error.to_string())
    }

    fn wait_ready(&mut self) -> Option<u16> {
        let child = self.child.as_mut()?;
        crate::goose::wait_for_discovered_sidecar(
            child,
            &self.state.token,
            crate::goose::SIDECAR_READY_TIMEOUT,
        )
    }

    fn commit(&mut self, port: u16) -> Result<(), String> {
        let child = self
            .child
            .as_ref()
            .ok_or_else(|| "后端进程状态不可用".to_string())?;
        self.state
            .port
            .store(port, std::sync::atomic::Ordering::SeqCst);
        let job = crate::platform::keep_sidecar_alive_with_app(child);
        let old_job = {
            let mut guard = self
                .state
                .job
                .lock()
                .map_err(|_| "后端进程状态不可用".to_string())?;
            std::mem::replace(&mut *guard, job)
        };
        crate::platform::close_sidecar_job(old_job);
        let mut guard = self
            .state
            .child
            .lock()
            .map_err(|_| "后端进程状态不可用".to_string())?;
        *guard = self.child.take();
        Ok(())
    }

    fn cleanup_child(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        crate::platform::clear_sidecar_pid(&self.state.pid_file);
    }

    fn sleep(&mut self, delay: std::time::Duration) {
        std::thread::sleep(delay);
    }
}

// Blocking process control runs on Tauri's blocking pool, not an async worker.
#[tauri::command(async)]
pub fn restart_backend(state: State<'_, GooseState>) -> Result<(), String> {
    let Some(_restart_guard) = RESTART_GATE.enter() else {
        return Err("后端正在重启，请稍候".to_string());
    };

    let mut host = RealRestartHost::new(&state);
    if host.exiting() {
        return Err("应用正在退出".to_string());
    }
    host.stop_previous();
    host.kill_stale()?;
    run_restart(&mut host)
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[derive(Default)]
    struct FakeHost {
        spawn_results: Vec<Result<(), String>>,
        ready_results: Vec<Option<u16>>,
        exiting: bool,
        exit_after_record: bool,
        commits: Vec<u16>,
        sleeps: Vec<Duration>,
        cleaned: usize,
        ready_calls: usize,
    }

    impl RestartHost for FakeHost {
        fn exiting(&self) -> bool {
            self.exiting
        }
        fn stop_previous(&mut self) {}
        fn kill_stale(&mut self) -> Result<(), String> {
            Ok(())
        }
        fn spawn(&mut self) -> Result<(), String> {
            self.spawn_results.remove(0)
        }
        fn record_pid(&mut self) -> Result<(), String> {
            if self.exit_after_record {
                self.exiting = true;
            }
            Ok(())
        }
        fn wait_ready(&mut self) -> Option<u16> {
            self.ready_calls += 1;
            self.ready_results.remove(0)
        }
        fn commit(&mut self, port: u16) -> Result<(), String> {
            self.commits.push(port);
            Ok(())
        }
        fn cleanup_child(&mut self) {
            self.cleaned += 1;
        }
        fn sleep(&mut self, delay: Duration) {
            self.sleeps.push(delay);
        }
    }

    #[test]
    fn restart_succeeds_on_first_ready() {
        let mut host = FakeHost {
            spawn_results: vec![Ok(())],
            ready_results: vec![Some(5199)],
            ..Default::default()
        };
        assert!(run_restart(&mut host).is_ok());
        assert_eq!(host.commits, vec![5199]);
        assert!(host.sleeps.is_empty());
        assert_eq!(host.cleaned, 0);
    }

    #[test]
    fn restart_retries_spawn_failures_with_backoff() {
        let mut host = FakeHost {
            spawn_results: vec![Err("boom".into()), Err("boom".into()), Ok(())],
            ready_results: vec![Some(5199)],
            ..Default::default()
        };
        assert!(run_restart(&mut host).is_ok());
        assert_eq!(
            host.sleeps,
            vec![Duration::from_millis(300), Duration::from_millis(600)]
        );
    }

    #[test]
    fn restart_retries_ready_timeouts() {
        let mut host = FakeHost {
            spawn_results: vec![Ok(()), Ok(())],
            ready_results: vec![None, Some(5200)],
            ..Default::default()
        };
        assert!(run_restart(&mut host).is_ok());
        assert_eq!(host.commits, vec![5200]);
        assert_eq!(host.cleaned, 1);
    }

    #[test]
    fn restart_aborts_when_exiting() {
        let mut host = FakeHost {
            exiting: true,
            spawn_results: vec![Ok(())],
            ready_results: vec![Some(5199)],
            ..Default::default()
        };
        assert_eq!(run_restart(&mut host).unwrap_err(), "应用正在退出");
    }

    #[test]
    fn restart_aborts_after_record_pid_when_exiting() {
        let mut host = FakeHost {
            spawn_results: vec![Ok(())],
            ready_results: vec![Some(5199)],
            exit_after_record: true,
            ..Default::default()
        };
        assert_eq!(run_restart(&mut host).unwrap_err(), "应用正在退出");
        assert_eq!(host.ready_calls, 0);
        assert_eq!(host.cleaned, 1);
        assert!(host.commits.is_empty());
    }

    #[test]
    fn restart_gate_rejects_overlapping_restart() {
        let gate = RestartGate::new();
        let first = gate.enter().expect("first enter");
        assert!(gate.enter().is_none());
        drop(first);
        assert!(gate.enter().is_some());
    }

    #[test]
    fn bootstrap_payload_uses_ticket_fragment() {
        let payload = bootstrap_payload(5199, "ticket-1", r"C:\work");
        assert_eq!(payload.acp_url, "ws://127.0.0.1:5199/acp#ticket-auth");
        assert_eq!(payload.token, "ticket-1");
        assert_eq!(payload.cwd, r"C:\work");
    }
}
