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

/// The mirror image of [`require_local_scope`], for the read-only remote file
/// commands (FR-007): they describe the remote filesystem and are meaningless —
/// actively wrong, if they fell back to the local one — anywhere else. Only a
/// connected workspace passes; Idle, Connecting and Error are all refused so a
/// half-open session cannot answer for a file tree.
pub fn require_remote_scope(state: &BackendState) -> Result<(), String> {
    let scope = state
        .remote_state
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if *scope == RemoteConnectionState::Connected {
        Ok(())
    } else {
        Err("此操作只在远程工作区模式下可用".to_string())
    }
}

/// FR-007 on top of FR-005's scope: the profile whose files are being read must
/// be the one the workspace is connected to. Without this a caller could open a
/// file channel for a profile that was never connected, which would bypass the
/// connect-and-trust step entirely (the gap T004 closed for the backend).
pub fn require_connected_profile(state: &BackendState, profile_id: &str) -> Result<(), String> {
    let connected = state
        .remote_profile_id
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match connected.as_deref() {
        Some(connected) if connected == profile_id => Ok(()),
        _ => Err("远程文件访问只能使用当前已连接的后端配置".to_string()),
    }
}

/// A `BackendState` with no connection, shared by every guard test so the same
/// fixture proves both sides of the local/remote split. `tauri::State` cannot be
/// built in a unit test, so the guards under test take `&BackendState`.
#[cfg(test)]
pub(crate) fn test_backend_state() -> BackendState {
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
        active: std::sync::RwLock::new(crate::goose::ActiveBackend::Bundled),
        status: std::sync::RwLock::new(crate::goose::BackendRunStatus::Starting),
        external: std::sync::Mutex::new(None),
        remote_state: std::sync::RwLock::new(RemoteConnectionState::Idle),
        remote_reason: std::sync::RwLock::new(None),
        remote_ssh_child: std::sync::Mutex::new(None),
        remote_profile_id: std::sync::RwLock::new(None),
        remote_error_type: std::sync::RwLock::new(None),
        remote_error_details: std::sync::RwLock::new(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_state() -> BackendState {
        test_backend_state()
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

    #[test]
    fn require_remote_scope_only_passes_when_connected() {
        let state = test_state();
        // The default scope is local, so a remote file command must refuse.
        assert_eq!(
            require_remote_scope(&state).unwrap_err(),
            "此操作只在远程工作区模式下可用"
        );

        // A session that is still dialing, or one that failed, has no trustworthy
        // remote tree to browse yet.
        for idle in [
            RemoteConnectionState::Connecting,
            RemoteConnectionState::Error,
        ] {
            *state.remote_state.write().unwrap() = idle;
            assert!(require_remote_scope(&state).is_err(), "not remote yet");
        }

        *state.remote_state.write().unwrap() = RemoteConnectionState::Connected;
        assert!(require_remote_scope(&state).is_ok());
    }

    #[test]
    fn require_connected_profile_only_matches_the_active_profile() {
        let state = test_state();
        // Nothing connected: no profile may read files.
        assert!(require_connected_profile(&state, "ssh-prod").is_err());

        *state.remote_profile_id.write().unwrap() = Some("ssh-prod".to_string());
        assert!(require_connected_profile(&state, "ssh-prod").is_ok());
        // A different profile, however valid on disk, was never connected.
        let result = require_connected_profile(&state, "ssh-staging");
        assert!(result.is_err());
        assert_eq!(
            result.unwrap_err(),
            "远程文件访问只能使用当前已连接的后端配置"
        );
    }
}
