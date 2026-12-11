use crate::bootstrap::RemoteConnectionState;
use crate::goose::BackendState;

/// FR-005: Rejects the calling command when the workspace is connected to a
/// remote host. Every local-only command starts with `require_local_scope(&state)?;`
/// so the UI receives a clear error instead of silently operating on the wrong
/// filesystem.
pub fn require_local_scope(state: &BackendState) -> Result<(), String> {
    let scope = state
        .remote_state
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if *scope == RemoteConnectionState::Connected {
        Err("此操作在远程工作区模式下不可用".to_string())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::goose::{ActiveBackend, BackendRunStatus};

    fn test_state() -> BackendState {
        BackendState {
            port: std::sync::Arc::new(std::sync::atomic::AtomicU16::new(0)),
            token: String::new(),
            broker_url: String::new(),
            broker_token: String::new(),
            cwd: String::new(),
            home: std::path::PathBuf::new(),
            pid_file: std::path::PathBuf::new(),
            proxy: std::sync::RwLock::new(None),
            child: std::sync::Mutex::new(None),
            exiting: std::sync::atomic::AtomicBool::new(false),
            job: std::sync::Mutex::new(None),
            backend_generation: std::sync::atomic::AtomicU64::new(0),
            apply_epoch: std::sync::atomic::AtomicU64::new(0),
            active: std::sync::RwLock::new(ActiveBackend::Bundled),
            status: std::sync::RwLock::new(BackendRunStatus::Starting),
            external: std::sync::Mutex::new(None),
            remote_state: std::sync::RwLock::new(RemoteConnectionState::Idle),
            remote_reason: std::sync::RwLock::new(None),
            remote_ssh_child: std::sync::Mutex::new(None),
            remote_profile_id: std::sync::RwLock::new(None),
            remote_error_type: std::sync::RwLock::new(None),
            remote_error_details: std::sync::RwLock::new(None),
        }
    }

    #[test]
    fn require_local_scope_passes_when_local() {
        let state = test_state();
        // Default state is Idle (local scope).
        assert!(require_local_scope(&state).is_ok());

        // Connecting is still local (not yet connected).
        *state.remote_state.write().unwrap() = RemoteConnectionState::Connecting;
        assert!(require_local_scope(&state).is_ok());

        // Error state is also local (connection failed, workspace is still local).
        *state.remote_state.write().unwrap() = RemoteConnectionState::Error;
        assert!(require_local_scope(&state).is_ok());
    }

    #[test]
    fn require_local_scope_rejects_when_remote() {
        let state = test_state();
        *state.remote_state.write().unwrap() = RemoteConnectionState::Connected;
        let result = require_local_scope(&state);
        assert!(result.is_err());
        assert_eq!(result.unwrap_err(), "此操作在远程工作区模式下不可用");
    }
}
