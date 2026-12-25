//! Remote workspace connection state and commands (T004).

use super::*;

/// The remote connection lifecycle state (FR-002, T004).
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RemoteConnectionState {
    Idle,
    Connecting,
    Connected,
    Error,
}

impl RemoteConnectionState {
    pub fn as_str(&self) -> &'static str {
        match self {
            RemoteConnectionState::Idle => "idle",
            RemoteConnectionState::Connecting => "connecting",
            RemoteConnectionState::Connected => "connected",
            RemoteConnectionState::Error => "error",
        }
    }
}

/// The serializable view of the remote connection state, emitted as the
/// `remote://changed` event payload (T004).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatusView {
    pub state: String,
    pub profile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Classified error tag for UI display (T011). Deliberately no enumeration
    /// here: the vocabulary is exactly the set of strings `SshError::type_tag`
    /// returns in `remote_ssh.rs`, which is the single source of truth, and a
    /// copied list in this comment goes stale the moment a variant is added (the
    /// four tags written here until T019a were proof of that).
    ///
    /// The synchronization obligation this field carries: `ui/src/remoteStatus.ts`
    /// names `bootstrap.rs` as the authority for `RemoteStatusView`, so adding a
    /// variant means updating `SshError` and its `type_tag` arm, the frontend
    /// `RemoteErrorType` union, and every render arm that matches on it -- in the
    /// same change. Only present when the state is `error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_type: Option<String>,
    /// Sanitized stderr content for UI display (T011). Only present when the
    /// state is `error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_details: Option<String>,
}

/// The result of a `remote_test` command (T004).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTestView {
    pub ok: bool,
    pub problems: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
}

// ---- T004: remote workspace commands ------------------------------------

/// Reads the current remote connection state and reason into a view suitable
/// for serialization and event emission.
pub fn remote_status_view(state: &BackendState) -> RemoteStatusView {
    let remote_state = state
        .remote_state
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let remote_reason = state
        .remote_reason
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let profile_id = state
        .remote_profile_id
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let error_type = state
        .remote_error_type
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let error_details = state
        .remote_error_details
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    RemoteStatusView {
        state: remote_state.as_str().to_string(),
        profile_id,
        reason: remote_reason,
        error_type,
        error_details,
    }
}

/// Sets the remote connection state and optional reason, without emitting.
/// Clears error_type and error_details unless the state is Error.
pub fn set_remote_state(
    state: &BackendState,
    new_state: RemoteConnectionState,
    reason: Option<String>,
) {
    *state
        .remote_state
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = new_state;
    *state
        .remote_reason
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = reason;
    // Clear classified error info when leaving the error state so stale data
    // does not leak into the next connection attempt.
    if new_state != RemoteConnectionState::Error {
        *state
            .remote_error_type
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        *state
            .remote_error_details
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

/// Sets the classified SSH error fields on the state (T011). Called after
/// stderr has been collected, sanitized, and classified.
pub fn set_remote_ssh_error(state: &BackendState, error_type: String, error_details: String) {
    *state
        .remote_error_type
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(error_type);
    *state
        .remote_error_details
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(error_details);
}

/// Lazily converges a `connected` that has quietly stopped being true.
///
/// The defect is one of *when* we look, not *how* we classify: `SshSupervisor::start`
/// returns as soon as `ssh.exe` is spawned, `try_start_ssh_runtime` takes the stdout
/// pipe without doing an ACP `initialize` handshake, and `remote_connect` then writes
/// `Connected` on that strength. A remote without `goose acp` exits 127 within tens of
/// milliseconds, so the UI shows a live connection over a dead backend -- and because
/// only `remote_test` polls for an early exit, the same host answers "failed" to
/// *test connection* and "succeeded" to *connect* (FR-008 / AC-008: the "remote command
/// missing" class was otherwise unreachable from the connect path).
///
/// Detection happens when somebody looks at the status, from the two entry points that
/// already exist (`remote_status`, `emit_remote_changed`); no thread, timer, or extra
/// spawn is added, because a poller would be a new background service (AGENTS.md 6).
///
/// Lock order: the `remote_ssh_child` guard is dropped before any `remote_*` field is
/// written and before the pipe is read, so this cannot invert against the slot's other
/// holders (`remote_connect`, `remote_disconnect`, `apply_external_locked`, the exit
/// path in `main.rs`), which all take-then-drop the same way.
pub fn reconcile_remote_liveness(state: &BackendState) {
    // Only `connected` can be the lie. Every other state is either terminal for us
    // (`error` is what the degrade below writes, so a second call returns here and
    // leaves the first classification in place) or still being negotiated (`idle` /
    // `connecting`, where `remote_connect` owns the next transition).
    let connected = matches!(
        *state
            .remote_state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
        RemoteConnectionState::Connected
    );
    if !connected {
        return;
    }

    // Ask the slot under its lock and remove the corpse there, but act on it outside.
    let dead = {
        let mut slot = state
            .remote_ssh_child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let alive = match slot.as_mut() {
            Some(supervisor) => supervisor.is_running(),
            None => false,
        };
        if alive {
            None
        } else {
            slot.take()
        }
    };

    // Either the child is still up -- the common case, and the reason this is cheap
    // enough to sit in front of a status read -- or the slot holds nothing to observe,
    // in which case there is no evidence to degrade on.
    let mut supervisor = match dead {
        Some(supervisor) => supervisor,
        None => return,
    };

    // No lock is held here: the child was seen exited, so its write end is closed and
    // draining the pipe cannot block.
    let raw = supervisor.drain_exit_stderr();
    let classified = crate::remote_ssh::classify_ssh_error(&raw);
    let sanitized = crate::remote_ssh::sanitize_stderr(&raw);
    // A `remote_connect` may have finished -- take, store, `Connected` -- in the gap
    // between taking the corpse above and writing here. Degrading that would overwrite a
    // fresh, healthy session with `error`, and because this function only ever acts on
    // `Connected`, that session's own later death would never converge either: a stuck
    // wrong status. So the verdict is re-taken against the current state, and a state that
    // moved on is left alone.
    //
    // This narrows the window; it does not close it. The shape is still check-then-write,
    // and the closing fix is a compare-and-set inside `set_remote_state` -- a refactor
    // across every `remote_*` writer, not this shard.
    let still_connected = matches!(
        *state
            .remote_state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
        RemoteConnectionState::Connected
    );
    if !still_connected {
        // Dropping the corpse here is still correct cleanup; only the verdict was stale.
        return;
    }
    // `reason` deliberately stays empty, for the same reason `remote_connect`'s failure
    // branch leaves it empty: this is the child's stderr, and text rendered straight
    // from the view would bypass `sanitize_stderr` (NFR-005). The tag plus the
    // sanitized details carry everything that is displayable.
    set_remote_state(state, RemoteConnectionState::Error, None);
    set_remote_ssh_error(state, classified.type_tag().to_string(), sanitized);

    // Dropping the supervisor here closes its job object, which is what takes the rest
    // of the process tree with it. The ACP bridge is deliberately left in place: ending
    // a session belongs to `remote_disconnect` and `remote_connect`, not to a read.
}

/// Emits the current remote status view on the `remote://changed` channel.
///
/// Converges a stale `connected` before the view is built, so an event fired after
/// a child has already died carries the truth rather than the lie.
pub fn emit_remote_changed(app: &tauri::AppHandle, state: &BackendState) {
    // Convergence writes state but never emits, so this cannot recurse here.
    reconcile_remote_liveness(state);
    let view = remote_status_view(state);
    if let Err(error) = app.emit(REMOTE_CHANGED_EVENT, view) {
        crate::log_warn!("backend", "failed to emit {REMOTE_CHANGED_EVENT}: {error}");
    }
}

/// Whether an SSH dial has to stop: the app is exiting, **or** the user raised the
/// shared cancel slot.
///
/// Both halves are load-bearing and they are not interchangeable. `state.exiting`
/// is the only upstream the startup path has and the only one it should ever have
/// (`T004`), while the cancel slot is the only one a user can raise (FR-002).
/// Reading one and forgetting the other is exactly the defect this closes: the
/// dial kept honouring app exit alone, which made its `is_cancelled` arm
/// unreachable from the UI.
pub fn ssh_dial_cancelled(
    exiting: &std::sync::atomic::AtomicBool,
    user_cancel: Option<&std::sync::atomic::AtomicBool>,
) -> bool {
    exiting.load(Ordering::SeqCst)
        || user_cancel.is_some_and(|cancel| cancel.load(Ordering::SeqCst))
}

/// Spawns an SSH child via `SshSupervisor` with the documented retry budget
/// and creates an ACP bridge over its stdin/stdout pair. On success, returns
/// the supervisor and bridge for the caller to store. On failure, the supervisor
/// is dropped (killing the child) and the error is returned.
///
/// `exiting` aborts the dial when the app shuts down; `user_cancel` is the
/// dial's own cancel flag from [`register_test_cancel`], which
/// [`backend_test_cancel`] raises. The startup path passes `None` there because
/// nobody is waiting on a cancellable dialog while the app is coming up — that
/// path keeps its pre-T017c semantics, and the `remote_connect` path gains a
/// cancel without losing the exit abort.
pub fn try_start_ssh_runtime(
    profile: &backend::BackendProfile,
    exiting: &std::sync::atomic::AtomicBool,
    user_cancel: Option<&std::sync::atomic::AtomicBool>,
    incarnation: u64,
) -> Result<(crate::remote_ssh::SshSupervisor, AcpBridge), String> {
    // Manual retry loop: `backend::spawn_with_retry` is typed for
    // `StdioSupervisor`, so we cannot reuse it for `SshSupervisor`.
    let mut last_error = String::new();
    for attempt in 0..backend::SPAWN_ATTEMPTS {
        if ssh_dial_cancelled(exiting, user_cancel) {
            return Err(backend::SPAWN_CANCELLED.to_string());
        }
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(
                backend::SPAWN_BACKOFF_MS[(attempt - 1).min(backend::SPAWN_BACKOFF_MS.len() - 1)],
            ));
        }
        if ssh_dial_cancelled(exiting, user_cancel) {
            return Err(backend::SPAWN_CANCELLED.to_string());
        }
        let mut supervisor = crate::remote_ssh::SshSupervisor::new();
        match supervisor.start(&profile.transport, &[]) {
            Ok(()) => {
                if ssh_dial_cancelled(exiting, user_cancel) {
                    supervisor.stop();
                    return Err(backend::SPAWN_CANCELLED.to_string());
                }
                // Both handles are the child's own. `TECH.md` makes the SSH
                // channel's stdin/stdout the ACP transport, so the bridge's
                // client-facing direction has to reach `ssh.exe`; a handle on any
                // other process silently discards every frame the user sends and
                // the tunnel dies on the first request.
                let stdin = supervisor
                    .take_stdin()
                    .ok_or_else(|| "SSH 后端未提供标准输入管道".to_string())?;
                let stdout = supervisor
                    .take_stdout()
                    .ok_or_else(|| "SSH 后端未提供标准输出管道".to_string())?;

                let credentials = crate::acp_bridge::BridgeCredentialContext {
                    root: crate::data_root().inspect_err(|_| {
                        supervisor.stop();
                    })?,
                    backend_id: profile.id.clone(),
                    host_id: profile.id.clone(),
                    workspace_id: None,
                    incarnation: incarnation.max(1),
                };
                let bridge = AcpBridge::start_child_stdio_with_credentials(
                    ChildStdioPipes {
                        stdin,
                        stdout: std::io::BufReader::new(stdout),
                    },
                    credentials,
                )
                .map_err(|error| {
                    supervisor.stop();
                    format!("无法启动 ACP 票据代理：{error}")
                })?;

                return Ok((supervisor, bridge));
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

/// Queries the current remote connection state (T004).
///
/// One of the two read points that converge a stale `connected`; see
/// [`reconcile_remote_liveness`].
#[tauri::command]
pub fn remote_status(state: State<'_, BackendState>) -> RemoteStatusView {
    reconcile_remote_liveness(&state);
    remote_status_view(&state)
}

/// Takes the session's bridge back and stops the SSH child behind it, reporting
/// whether there was a session to retire.
///
/// The seam exists because the commands that use it need an `AppHandle` for the
/// `remote://changed` event and so cannot be driven from `cargo test` — the same
/// split as [`run_remote_ssh_probe`]. Everything a caller must not skip is here,
/// in the order that matters: the bridge goes first (dropping it closes the
/// loopback listener and stops the live tunnels through the bridge's own flag),
/// then the child, whose job object takes the process tree.
///
/// The order is load-bearing in one direction only. Bridge-first means a tunnel can
/// never be left holding a *live* upstream that this command has already retired --
/// the SSH child's stop closes the pipes, which the pumps see as their own error, and
/// the stop flag reaps anything still standing. Reversing it (kill first, bridge
/// later) would not be a minute-scale window here, because the relay tears down on
/// the closed upstream; it would be a problem only for an upstream this command does
/// not own, which is exactly the case the stop flag now covers.
///
/// The return value is what keeps the reconnect epoch honest: an idle
/// `remote_disconnect` retires nothing, so the caller must not invalidate the
/// reconnects of a runtime this command does not own.
pub fn retire_remote_session(state: &BackendState) -> bool {
    let bridge = state.take_proxy();
    let had_bridge = bridge.is_some();
    drop(bridge);

    let taken = state
        .remote_ssh_child
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    let had_child = taken.is_some();
    if let Some(mut supervisor) = taken {
        supervisor.stop();
    }

    had_bridge || had_child
}

/// Moves the public reconnect epoch, under the same lock [`switch_runtime`]
/// phase C uses so a bump can never interleave with a switch's own.
///
/// `external-backend/TECH.md:107`: a client's scheduled reconnect carries the
/// generation it was dialled with and a stale one is discarded, so this is what
/// tells a still-holding tab its session ended rather than letting it re-attach
/// to whatever runtime comes next. Waiting on the lock can only cost the caller
/// the duration of a startup apply's dial — the gate this command already holds
/// excludes the other holder, [`backend_select`].
pub fn bump_reconnect_epoch(state: &BackendState) {
    let _apply_guard = lock_runtime();
    let active_id = state.active_backend().id().to_string();
    state.bump_generation(&active_id);
}

/// Disconnects any active SSH connection (T004). Idempotent: calling
/// this when no connection is active is a no-op.
///
/// Async for the same reason [`restart_backend`] and [`backend_select`] are: the
/// teardown waits on `kill`/`wait` for a real process, and this must not run on
/// the main thread.
#[tauri::command(async)]
pub fn remote_disconnect(
    app: tauri::AppHandle,
    state: State<'_, BackendState>,
    sftp: State<'_, crate::remote_fs::SftpState>,
) -> Result<(), String> {
    // A remote connect/disconnect replaces the running runtime just like a select
    // or a restart does, so it is a runtime command and takes the same single
    // claim (EB T011, ruling 2): a disconnect landing between a switch's teardown
    // and its start used to stop the backend that switch had just started.
    let active_id = state.active_backend().id().to_string();
    let _runtime_guard = state
        .try_enter_restart(&active_id)
        .ok_or("后端正在切换或重启，请稍候")?;

    let retired = retire_remote_session(&state);

    // An open SFTP channel is a second ssh.exe child; it must not outlive the
    // session it was authorised for (T016).
    sftp.close_all();

    if retired {
        bump_reconnect_epoch(&state);
    }

    // Clear the stored profile id.
    *state
        .remote_profile_id
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;

    set_remote_state(&state, RemoteConnectionState::Idle, None);
    emit_remote_changed(&app, &state);
    Ok(())
}

/// Records a pre-spawn refusal as a classified error event, then hands back the
/// same string for the command to return.
///
/// Without the emit the UI only ever sees a rejected promise, and NFR-005 forbids
/// rendering that string — so every refusal here would degrade to "发生了未知错误。"
/// even though the backend knows exactly what is wrong and the user can act on it
/// (NFR-002). These messages are canned configuration text rather than child
/// stderr, which is what makes passing one as `error_details` safe.
pub fn refuse_remote_connect(
    app: &tauri::AppHandle,
    state: &BackendState,
    message: String,
) -> String {
    set_remote_state(state, RemoteConnectionState::Error, None);
    set_remote_ssh_error(state, "unknown".to_string(), message.clone());
    emit_remote_changed(app, state);
    message
}

/// Establishes an SSH connection and starts the ACP bridge (T004).
///
/// The profile is loaded from `backends.json`, validated, and its trusted hash
/// is checked. The connection state transitions through Connecting -> Connected
/// (or Error on failure), with `remote://changed` events emitted at each step.
///
/// On success, returns the remote workspace path (FR-004/FR-005: the UI calls
/// `enterScope` with this path so the agent operates on the remote host).
///
/// The runtime gate is claimed before anything is read or written, so the refusal
/// `后端正在切换或重启，请稍候` leaves the remote status exactly as it was — unlike
/// the configuration refusals below, which do record an error event.
#[tauri::command(async)]
pub async fn remote_connect(
    profile_id: String,
    app: tauri::AppHandle,
    state: State<'_, BackendState>,
) -> Result<String, String> {
    crate::features::require(crate::features::REMOTE_WORKSPACE)?;
    // The same single claim as `restart_backend` and `backend_select` (EB T011,
    // ruling 2): this dials, tears the previous session down and installs a new
    // runtime, so it may not run beside a switch. Refusing here changes nothing —
    // no profile is recorded, no state is written, no `remote://changed` goes out —
    // which is why the refusal does not go through `refuse_remote_connect`.
    //
    // The guard is held across the dial on purpose. That is also what makes a
    // slow external `apply_external` and a remote dial mutually exclusive rather
    // than interleaved, and the refusal text is the user-facing answer.
    let active_id = state.active_backend().id().to_string();
    let _runtime_guard = state
        .try_enter_restart(&active_id)
        .ok_or("后端正在切换或重启，请稍候")?;

    // 1. Load backends.json and find the profile.
    let file = match load_backends() {
        Ok(file) => file,
        Err(error) => {
            return Err(refuse_remote_connect(&app, &state, error));
        }
    };
    let profile = file
        .profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| {
            refuse_remote_connect(&app, &state, format!("不存在的后端配置 id：{profile_id}"))
        })?;

    // 2. Validate: must be SSH variant.
    if !matches!(profile.transport, backend::BackendTransport::Ssh { .. }) {
        return Err(refuse_remote_connect(
            &app,
            &state,
            "remote_connect 仅支持 SSH 后端配置".to_string(),
        ));
    }
    let problems = backend::validate_profile(profile);
    if !problems.is_empty() {
        return Err(refuse_remote_connect(&app, &state, problems.join("；")));
    }

    // 3. Check trusted hash (FR-012).
    let hash = backend::profile_fingerprint(profile);
    if profile.trusted_hash.as_deref() != Some(hash.as_str()) {
        return Err(refuse_remote_connect(
            &app,
            &state,
            "后端配置已变更，请重新确认信任".to_string(),
        ));
    }

    // 4. Set state to Connecting, emit.
    //
    // The profile is recorded *before* the event goes out, because the event is the
    // only thing the UI learns the dialling row from: `applyRemoteStatus` replaces
    // whatever `connectRemote` set optimistically with this payload's `profileId`, and
    // the panel renders 取消 (and the "正在连接…" label) only on the row it names. An
    // id-less connecting event therefore did not merely skip a label — it left a hung
    // dial with no button to stop it (FR-002, AC-002). Rust stays the sole author of
    // the field; the panel does not get a second copy to disagree with.
    //
    // Carrying an id while `connecting` opens no file channel: `require_remote_scope`
    // still refuses every `remote_fs_*` read until the state is `connected`.
    *state
        .remote_profile_id
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(profile.id.clone());
    set_remote_state(&state, RemoteConnectionState::Connecting, None);
    emit_remote_changed(&app, &state);

    // 5. Stop any existing remote connection, and move the reconnect epoch with it
    //    so the session being replaced cannot be re-attached to. A dial with nothing
    //    to retire bumps once instead — at step 7, when the bridge is installed — so
    //    the rule stays "one hand-off, one bump".
    if retire_remote_session(&state) {
        bump_reconnect_epoch(&state);
    }

    // 6. Extract the remote workspace before spawning (FR-005: the caller uses
    //    it to enterScope after the connection is up).
    let remote_workspace = match &profile.transport {
        backend::BackendTransport::Ssh {
            remote_workspace, ..
        } => remote_workspace.clone(),
        _ => unreachable!("step 2 already refused a non-SSH profile"),
    };

    // 7. Spawn SSH and create bridge.
    //
    // The dial registers in the shared cancel slot (T017c, FR-002/AC-002) so the
    // 取消 control can actually reach it: `state.exiting` alone was a channel with
    // no user-reachable upstream. Passing it *alongside* `state.exiting` — rather
    // than instead of it — is what keeps app exit aborting the dial, so neither
    // half of the pair may be dropped here.
    let cancel = register_test_cancel();
    let ssh_incarnation =
        state.begin_runtime_incarnation(&profile.id, backend::transport_kind(&profile.transport));
    match try_start_ssh_runtime(profile, &state.exiting, Some(&cancel), ssh_incarnation) {
        Ok((supervisor, bridge)) => {
            // Check if superseded before storing.
            if state.exiting.load(Ordering::SeqCst) {
                // Cancelled: stop and report.
                drop(supervisor);
                set_remote_state(
                    &state,
                    RemoteConnectionState::Error,
                    Some("应用正在退出".to_string()),
                );
                emit_remote_changed(&app, &state);
                return Err("应用正在退出".to_string());
            }
            if cancel.load(Ordering::SeqCst) {
                // The cancel landed between the last loop check and the store.
                // Saving the child here would leave the user connected to a
                // session they had just refused; dropping the supervisor kills
                // the child, so the cancel also leaves no `ssh.exe` behind.
                drop(supervisor);
                drop(bridge);
                set_remote_state(&state, RemoteConnectionState::Idle, None);
                emit_remote_changed(&app, &state);
                return Err(backend::SPAWN_CANCELLED.to_string());
            }
            *state
                .remote_ssh_child
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(supervisor);
            state.set_proxy(Some(bridge));
            // The runtime changed hands, so the public epoch moves with it
            // (`external-backend/TECH.md:107`): a tab still holding the previous
            // session's ticket must be told it is stale instead of re-attaching to
            // this bridge and reading answers from a host it never dialled.
            bump_reconnect_epoch(&state);
            // Not the same write as step 4, and kept on purpose: a `remote_disconnect`
            // that landed while this dial was in flight clears the field and stops the
            // *previous* child (the new one is not stored yet), so this is what makes
            // the recorded profile match the session actually being handed over.
            *state
                .remote_profile_id
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(profile.id.clone());
            set_remote_state(&state, RemoteConnectionState::Connected, None);
            emit_remote_changed(&app, &state);
            Ok(remote_workspace)
        }
        Err(error) if backend::is_cancelled(&error) => {
            // A cancel is not a failure: back to `idle`, and because
            // `set_remote_state` clears the classified error fields on any
            // non-error state, the UI is left with no tag to paint a banner from
            // (AC-002). Before T017c this arm was unreachable — nothing but app
            // exit could raise the flag it keys on.
            set_remote_state(&state, RemoteConnectionState::Idle, None);
            emit_remote_changed(&app, &state);
            Err(error)
        }
        Err(error) => {
            // Classify the SSH error for UI display (T011).
            let classified = crate::remote_ssh::classify_ssh_error(&error);
            let sanitized = crate::remote_ssh::sanitize_stderr(&error);
            // `reason` deliberately stays empty: this string is the child's raw
            // stderr, and it is serialized straight into `RemoteStatusView`, so
            // anything rendered later would bypass `sanitize_stderr` (NFR-005).
            // The tag and the sanitized details already carry what is displayable.
            set_remote_state(&state, RemoteConnectionState::Error, None);
            set_remote_ssh_error(&state, classified.type_tag().to_string(), sanitized);
            emit_remote_changed(&app, &state);
            Err(error)
        }
    }
}

/// The view both SSH-probe cancel paths answer with (AC-002).
///
/// One place on purpose: a cancel can land either inside the retry loop or in the
/// post-spawn probe poll, and the two must not drift into different wording — the
/// stdio probe's cancel arm in [`backend_test`] already uses these exact words.
pub fn cancelled_remote_test_view() -> RemoteTestView {
    RemoteTestView {
        ok: false,
        problems: Vec::new(),
        reason: Some("测试已取消".to_string()),
        elapsed_ms: None,
    }
}

/// The probe body behind [`remote_test`], from the spawn onward.
///
/// Extracted rather than left inline because the command cannot be driven from
/// `cargo test` (no `AppHandle`), which is the same reason
/// [`reconcile_remote_liveness`] is its own function. `cancel` has to be the flag
/// [`register_test_cancel`] put in the shared slot — that is what makes
/// [`backend_test_cancel`] able to stop a dial that is already in flight.
pub fn run_remote_ssh_probe(
    transport: &backend::BackendTransport,
    cancel: &std::sync::atomic::AtomicBool,
) -> RemoteTestView {
    let result = crate::remote_ssh::spawn_ssh_with_retry(
        transport,
        &[],
        cancel,
        backend::SPAWN_ATTEMPTS as u32,
    );

    match result {
        Ok(mut child) => {
            // Wait up to 3 s for the child to settle: exit 0 counts as
            // connected, still running at the deadline counts as connected,
            // and an early non-zero exit is a failure. stderr is not read
            // until the child is reaped below.
            let wait_timeout = std::time::Duration::from_secs(3);
            let deadline = std::time::Instant::now() + wait_timeout;
            let mut connected = false;
            let mut cancelled = false;
            loop {
                // A cancel that lands here still has to stop the child, and it
                // must not be reported as a failure: without this check the user
                // waits out the poll and reads "子进程提前退出" for a dial they
                // cancelled (AC-002: a cancel returns, it does not fail).
                if cancel.load(Ordering::SeqCst) {
                    cancelled = true;
                    break;
                }
                match child.try_wait() {
                    Ok(Some(status)) => {
                        // Child exited. If it exited with 0 quickly, it might
                        // have connected and run the command successfully.
                        if status.success() {
                            connected = true;
                        }
                        break;
                    }
                    Ok(None) => {
                        if std::time::Instant::now() >= deadline {
                            // Still running after timeout: likely connected.
                            connected = true;
                            break;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }
                    Err(_) => break,
                }
            }
            // The pipe is read *after* the child is reaped, never before: reading a
            // live child parks this thread until the next byte (see
            // `SshSupervisor::drain_exit_stderr`).
            let _ = child.kill();
            let _ = child.wait();
            let stderr = crate::remote_ssh::drain_child_exit_stderr(&mut child.stderr);

            if cancelled {
                cancelled_remote_test_view()
            } else if connected {
                RemoteTestView {
                    ok: true,
                    problems: Vec::new(),
                    reason: None,
                    elapsed_ms: None,
                }
            } else {
                ssh_probe_failure_view(&stderr, "SSH 连接失败，子进程提前退出")
            }
        }
        Err(error) if backend::is_cancelled(&error) => cancelled_remote_test_view(),
        Err(error) => {
            // Nothing was spawned, so there is no stderr to read; `error` is
            // already either our own sentence or the spawn failure text. Same
            // treatment as the killed-child arm for the same reason.
            ssh_probe_failure_view(&error, "无法启动 SSH 探测")
        }
    }
}

/// The probe's answer for a dial that did not connect (T004, whole-branch B3).
///
/// `reason` is always the fixed sentence handed in, never the child's text: the
/// panel renders that field as the headline of the result, so an unfiltered string
/// would echo whatever `ssh.exe` printed straight to the screen (NFR-005). What the
/// raw text *is* goes through the same two steps the connect path uses at
/// [`connect_remote`]: [`crate::remote_ssh::classify_ssh_error`] for the tag and
/// [`crate::remote_ssh::sanitize_stderr`] for the lines, both of which land in
/// `problems`, which the panel already shows as copyable detail.
///
/// `reason` is the caller's fixed sentence, so the two arms can word themselves
/// differently without either touching the child's text.
pub fn ssh_probe_failure_view(raw: &str, reason: &str) -> RemoteTestView {
    let classified = crate::remote_ssh::classify_ssh_error(raw);
    let sanitized = crate::remote_ssh::sanitize_stderr(raw);
    let mut problems = vec![format!("SSH 探测结果 [{}]", classified.type_tag())];
    if !sanitized.is_empty() {
        problems.push(sanitized);
    }
    RemoteTestView {
        ok: false,
        problems,
        reason: Some(reason.to_string()),
        elapsed_ms: None,
    }
}

/// Tests SSH connectivity without starting a full ACP session (T004).
///
/// Validates the profile, checks the trusted hash, spawns an SSH child,
/// waits briefly for an exit or a 3 s deadline (exit 0 or still running
/// counts as ok, an early non-zero exit as failure), then kills the child,
/// drains stderr and reports the result.
#[tauri::command(async)]
pub async fn remote_test(profile: backend::BackendProfile) -> RemoteTestView {
    if crate::features::require(crate::features::REMOTE_WORKSPACE).is_err() {
        return RemoteTestView {
            ok: false,
            problems: vec!["功能开关未开启：RemoteWorkspace".to_string()],
            reason: None,
            elapsed_ms: None,
        };
    }
    // 1. Validate profile is SSH variant.
    let problems = backend::validate_profile(&profile);
    if !matches!(profile.transport, backend::BackendTransport::Ssh { .. }) {
        return RemoteTestView {
            ok: false,
            problems: vec!["remote_test 仅支持 SSH 后端配置".to_string()],
            reason: None,
            elapsed_ms: None,
        };
    }
    if !problems.is_empty() {
        return RemoteTestView {
            ok: false,
            problems,
            reason: None,
            elapsed_ms: None,
        };
    }

    // 2. Check trusted hash.
    let hash = backend::profile_fingerprint(&profile);
    if profile.trusted_hash.as_deref() != Some(hash.as_str()) {
        return RemoteTestView {
            ok: false,
            problems,
            reason: Some("后端配置未确认信任，请先确认".to_string()),
            elapsed_ms: None,
        };
    }

    // 3. Spawn SSH and check connectivity. Wrap the blocking calls
    //    (spawn_ssh_with_retry uses std::thread::sleep; the probe poll also
    //    sleeps) in spawn_blocking so we do not block the tokio runtime.
    let started = std::time::Instant::now();
    let transport = profile.transport.clone();
    // Registered before the closure runs, so a 取消 that arrives immediately
    // still lands on this dial (T017c). It used to be a flag built inside the
    // closure, which is why the `is_cancelled` arm inside the probe body was dead
    // code: no other thread could reach it.
    let cancel = register_test_cancel();
    let blocking_result =
        tauri::async_runtime::spawn_blocking(move || run_remote_ssh_probe(&transport, &cancel))
            .await;

    let elapsed_ms = Some(started.elapsed().as_millis() as u64);

    match blocking_result {
        Ok(mut view) => {
            // Patch elapsed into whichever variant spawn_blocking produced.
            view.elapsed_ms = elapsed_ms;
            view
        }
        Err(join_error) => RemoteTestView {
            ok: false,
            problems: Vec::new(),
            reason: Some(format!("spawn_blocking join failed: {join_error}")),
            elapsed_ms,
        },
    }
}
