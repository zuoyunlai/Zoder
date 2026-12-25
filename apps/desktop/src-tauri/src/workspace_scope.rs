//! Scope guards for the local/remote workspace split (FR-005, FR-007).
//!
//! Six commands are deliberately NOT guarded, even under a remote scope:
//! `unwatch_workspace`, `preview_close`, `release_workspace_html`, `release_app_html`,
//! `release_workspace_media`, `lsp_invalidate_cache`. They take no path and only free
//! state this process created (a watcher, a loopback listener, a temp dir, a cache),
//! so there is no local filesystem for them to fall back to -- refusing them would
//! leave the resource held for the whole remote session (R5 F3; see
//! `release_only_commands_stay_unguarded`). Do not add a guard back here.

use crate::bootstrap::RemoteConnectionState;
use crate::goose::{ActiveBackend, BackendState};

/// The one test for "this workspace is a remote one", shared by the command
/// guards here and by `bootstrap`'s `workspaceScope` field (TECH.md:109 makes
/// both fail-closed on the same quantity; two hand-written copies drift).
///
/// Two ways a workspace counts as remote:
///
/// 1. The active backend *declares* an SSH transport. The profile is what the
///    user selected and what the app will dial, so it is already the declared
///    scope before any session exists — and after one ends: after a restart, a
///    cancelled dial, or a failed connection `remote_state` is `Idle`/`Error`
///    while the workspace is still notionally the remote one. Answering local
///    path commands then would silently operate on the wrong filesystem.
/// 2. A remote session is currently connected.
///
/// `remote_connect` deliberately never calls `set_active`, so case 1 only fires
/// for a profile switched in through `backend_select`/`switch_runtime`, and the
/// connected session is caught by case 2.
pub fn remote_scope_declared(state: &BackendState) -> bool {
    let ssh_backend = matches!(
        state.active_backend(),
        ActiveBackend::External { kind: "ssh", .. }
    );
    let connected = *state
        .remote_state
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        == RemoteConnectionState::Connected;
    ssh_backend || connected
}

/// FR-005: Rejects the calling command when the workspace is a remote one — an
/// SSH backend is selected, or a remote session is connected (see
/// [`remote_scope_declared`]; the earlier, narrower "connected" test let local
/// path commands answer for a workspace the app had already declared remote).
/// Every local-only command starts with `require_local_scope(&state)?;`
/// so the UI receives a clear error instead of silently operating on the wrong
/// filesystem.
pub fn require_local_scope(state: &BackendState) -> Result<(), String> {
    if remote_scope_declared(state) {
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
        child: std::sync::Mutex::new(None),
        exiting: std::sync::atomic::AtomicBool::new(false),
        job: std::sync::Mutex::new(None),
        runtimes: std::sync::Arc::new(crate::backend_runtime::RuntimeRegistry::new()),
        apply_epoch: std::sync::atomic::AtomicU64::new(0),
        active: std::sync::RwLock::new(crate::goose::ActiveBackend::Bundled),
        status: std::sync::RwLock::new(crate::goose::BackendRunStatus::Starting),
        external: std::sync::Mutex::new(None),
        extra_external: std::sync::Mutex::new(std::collections::HashMap::new()),
        extra_ssh: std::sync::Mutex::new(std::collections::HashMap::new()),
        remote_state: std::sync::RwLock::new(RemoteConnectionState::Idle),
        remote_reason: std::sync::RwLock::new(None),
        remote_ssh_child: std::sync::Mutex::new(None),
        remote_profile_id: std::sync::RwLock::new(None),
        remote_error_type: std::sync::RwLock::new(None),
        remote_error_details: std::sync::RwLock::new(None),
        active_workspace: std::sync::RwLock::new(None),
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

        // Connecting is still local while the bundled backend is the active one
        // (nothing dialed yet); an SSH profile declares remote instead — see
        // require_local_scope_rejects_a_selected_ssh_backend_while_idle.
        *state.remote_state.write().unwrap() = RemoteConnectionState::Connecting;
        assert!(require_local_scope(&state).is_ok());

        // Error state is also local (the bundled backend failed to connect
        // anywhere, so the workspace is still the local one).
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

    /// The declared scope, not the live session, is what closes the gate (R5 F1):
    /// an SSH profile is selected and the app intends to work on the remote tree,
    /// so a local path command must refuse even while nothing is connected — after
    /// a restart, a cancelled dial, or a failed one. Before this fix the guard read
    /// only `remote_state`, so every local path command answered for a workspace
    /// `bootstrap` had already reported as remote.
    #[test]
    fn require_local_scope_rejects_a_selected_ssh_backend_while_idle() {
        let state = test_state();
        state.set_active(ActiveBackend::External {
            id: "ssh-dev".to_string(),
            kind: "ssh",
        });
        // Idle, Connecting and Error are all "selected but not dialled"; none of
        // them may reopen the local filesystem.
        for remote in [
            RemoteConnectionState::Idle,
            RemoteConnectionState::Connecting,
            RemoteConnectionState::Error,
        ] {
            *state.remote_state.write().unwrap() = remote;
            assert!(
                require_local_scope(&state).is_err(),
                "an SSH profile declares a remote workspace before the dial completes"
            );
        }
        assert!(remote_scope_declared(&state));
    }

    /// A non-SSH external backend is a local workspace: the guard keys on the
    /// transport kind, not on the backend being external.
    #[test]
    fn require_local_scope_passes_for_a_local_external_backend() {
        let state = test_state();
        state.set_active(ActiveBackend::External {
            id: "local-stdio".to_string(),
            kind: "stdio",
        });
        assert!(!remote_scope_declared(&state));
        assert!(require_local_scope(&state).is_ok());
    }

    /// The mirror of [`require_local_scope_passes_for_a_local_external_backend`]:
    /// the bundled backend with no session is the plain local case.
    #[test]
    fn require_local_scope_passes_for_the_bundled_backend() {
        let state = test_state();
        assert_eq!(state.active_backend(), ActiveBackend::Bundled);
        assert!(matches!(
            *state.remote_state.read().unwrap(),
            RemoteConnectionState::Idle
        ));
        assert!(!remote_scope_declared(&state));
        assert!(require_local_scope(&state).is_ok());
    }

    /// Both halves of the predicate have to be visible to `bootstrap`, which is
    /// the only place the UI learns the scope from.
    #[test]
    fn remote_scope_declared_covers_either_half_on_its_own() {
        let declared_only = test_state();
        declared_only.set_active(ActiveBackend::External {
            id: "ssh-dev".to_string(),
            kind: "ssh",
        });
        assert!(remote_scope_declared(&declared_only));

        let session_only = test_state();
        *session_only.remote_state.write().unwrap() = RemoteConnectionState::Connected;
        assert!(remote_scope_declared(&session_only));

        let neither = test_state();
        assert!(!remote_scope_declared(&neither));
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

    // ---- R5 F3: the six release-only commands stay unguarded --------------

    /// One command's body, signature to its closing brace. `tauri::State` cannot
    /// be built in a unit test, so the release paths are pinned structurally.
    fn command_body(source: &str, signature: &str) -> String {
        let start = source
            .find(signature)
            .unwrap_or_else(|| panic!("no {signature} in the source"));
        let rest = &source[start..];
        let end = rest.find("\n}").unwrap_or(rest.len());
        rest[..end].to_string()
    }

    /// The six commands that only free state this app created take no path, so a
    /// refusal could never protect the local filesystem -- it only kept the
    /// resource held (a running watcher, a bound loopback port, exported HTML in
    /// %TEMP%, a cache) for the rest of the remote session. Pinned as source order
    /// because the strongest form of the exemption is structural: the command no
    /// longer receives `BackendState`, so a scope read is not expressible there.
    #[test]
    fn release_only_commands_stay_unguarded() {
        let unguarded = [
            (
                "workspace_watch.rs",
                include_str!("workspace_watch.rs"),
                "pub fn unwatch_workspace(",
            ),
            (
                "preview_proxy.rs",
                include_str!("preview_proxy.rs"),
                "pub fn preview_close(",
            ),
            (
                "html_preview.rs",
                include_str!("html_preview.rs"),
                "pub fn release_workspace_html(",
            ),
            (
                "html_preview.rs",
                include_str!("html_preview.rs"),
                "pub fn release_app_html(",
            ),
            (
                "media.rs",
                include_str!("media.rs"),
                "pub fn release_workspace_media(",
            ),
            (
                "lsp.rs",
                include_str!("lsp.rs"),
                "pub fn lsp_invalidate_cache(",
            ),
        ];

        for (file, source, signature) in unguarded {
            let body = command_body(source, signature);
            for forbidden in ["require_local_scope", "BackendState", "remote_state"] {
                assert!(
                    !body.contains(forbidden),
                    "{file}::{signature} reached for {forbidden} again; it takes no path, \
                     so a refusal leaks the resource it exists to free (module note, \
                     workspace_scope.rs)"
                );
            }
        }

        // The exemption is scoped to the release paths: guarding a command that *does*
        // take a path must still be there, or the loop above proves nothing.
        for (file, source, signature) in [
            (
                "workspace_watch.rs",
                include_str!("workspace_watch.rs"),
                "pub fn watch_workspace(",
            ),
            (
                "html_preview.rs",
                include_str!("html_preview.rs"),
                "pub fn prepare_workspace_html(",
            ),
            (
                "media.rs",
                include_str!("media.rs"),
                "pub fn prepare_workspace_media(",
            ),
            (
                "preview_proxy.rs",
                include_str!("preview_proxy.rs"),
                "pub fn preview_open(",
            ),
        ] {
            let body = command_body(source, signature);
            assert!(
                body.contains("require_local_scope"),
                "{file}::{signature} takes a path and lost its scope guard"
            );
        }
    }

    /// The six commands that take a local path and carried no guard at all (B6). The
    /// module note claims "every local-only command starts with
    /// `require_local_scope(&state)?;`"; these six contradicted it -- under a declared
    /// remote scope they canonicalized, listed directories, ran git and spawned a local
    /// PowerShell against a POSIX path. Pinned on ORDER as well as presence: a guard
    /// placed after the first filesystem action protects nothing. Source order is the
    /// strongest form available, because `tauri::State` cannot be built in a unit test
    /// -- same reasoning as [`release_only_commands_stay_unguarded`].
    #[test]
    fn path_taking_commands_guard_before_touching_anything() {
        let guarded = [
            (
                "terminal.rs",
                include_str!("terminal.rs"),
                "pub fn terminal_start(",
                "validate_workspace(&workspace)",
            ),
            (
                "terminal.rs",
                include_str!("terminal.rs"),
                "pub fn terminal_restart(",
                "validate_workspace(&workspace)",
            ),
            (
                "review_package.rs",
                include_str!("review_package.rs"),
                "pub fn write_review_package(",
                "write_review_package_at(",
            ),
            (
                "claude_agents.rs",
                include_str!("claude_agents.rs"),
                "pub fn list_claude_agents(",
                "collect_claude_agents(",
            ),
            (
                "hooks_info.rs",
                include_str!("hooks_info.rs"),
                "pub fn list_hooks(",
                "collect_hooks(",
            ),
            (
                "skill_files.rs",
                include_str!("skill_files.rs"),
                "pub fn skill_supporting_digests(",
                "supporting_digests_at(",
            ),
        ];

        for (file, source, signature, action) in guarded {
            let body = command_body(source, signature);
            assert!(
                body.contains("BackendState"),
                "{file}::{signature} no longer receives BackendState, so a scope read is \
                 not even expressible there and the guard cannot go missing silently"
            );
            let guard = body
                .find("require_local_scope")
                .unwrap_or_else(|| panic!("{file}::{signature} lost its scope guard"));
            let touched = body
                .find(action)
                .unwrap_or_else(|| panic!("{file}::{signature} no longer calls {action}"));
            assert!(
                guard < touched,
                "{file}::{signature} reads the scope only after {action} has already \
                 touched the local filesystem"
            );
        }
    }
}
