#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(not(windows))]
compile_error!("Zoder desktop currently supports Windows only");

mod acp_bridge;
mod app_store;
mod audit;
mod backend;
mod backend_discovery;
mod backend_presets;
mod backend_profile;
mod backend_runtime;
mod bootstrap;
mod bridge_policy;
mod claude_agents;
mod drafts;
mod engine_settings;
mod example_workspace;
mod features;
mod fsutil;
mod goose;
mod hooks_info;
mod html_preview;
mod image_cache;
mod image_preview;
mod library;
mod local_control;
mod local_http;
mod log_viewer;
mod logging;
mod lsp;
mod mcp_import;
mod mcp_oauth;
mod mcp_registry;
mod mcp_secrets;
mod media;
mod notify;
mod orchestration;
mod pairing;
mod persist;
mod platform;
mod preview_proxy;
mod process_util;
mod provider_models;
mod query;
mod recipe_sources;
mod redaction;
mod redaction_settings;
mod remote_fs;
mod remote_ssh;
mod review_package;
mod save_dialog;
mod secret_broker;
mod secrets;
mod session_db;
mod sidecar_events;
mod skill_collection;
mod skill_files;
mod skill_pack;
mod skill_probe;
mod snapshot_maintenance;
mod snapshots;
mod symbol_index;
mod team_assets;
mod terminal;
mod terminal_backend;
mod theme_fetch;
mod thread_store;
mod transcript_archive;
mod updater;
mod voice;
mod workspace;
mod workspace_scope;
mod workspace_trust;
mod workspace_watch;
mod zoder_mcp;

use goose::{generate_token, prepare_goose_home, ActiveBackend, BackendRunStatus, BackendState};
use std::sync::Mutex;
use tauri::Emitter;
use tauri::Manager;

pub fn data_root() -> Result<std::path::PathBuf, String> {
    let local = dirs::data_local_dir().ok_or_else(|| "无法获取本地数据目录".to_string())?;
    let root = local.join("Zoder");
    let legacy = local.join("RustCode");
    if !root.exists() && legacy.is_dir() {
        match std::fs::rename(&legacy, &root) {
            Ok(()) => {}
            // An older build may still hold files in the legacy directory; keep using it.
            Err(error) if legacy.is_dir() => {
                crate::log_warn!("app",
                    "failed to migrate data directory {} -> {}: {error}; using the legacy directory",
                    legacy.display(),
                    root.display()
                );
                return Ok(legacy);
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    Ok(root)
}

fn initialize_backend(app: &tauri::App) -> Result<(), String> {
    let root = data_root()?;
    logging::init(root.join("logs"));
    if let Err(error) = audit::hydrate_from_root(&root) {
        crate::log_warn!("audit", "failed to load persisted audit stats: {error}");
    }

    let goose_bin = goose::resolve_goose_binary()
        .map_err(|error| {
            platform::show_error_dialog("Zoder 启动失败", &error);
            std::process::exit(1);
        })
        .unwrap_or_default();
    let pid_file = root.join("goose-sidecar.pid");
    platform::kill_stale_sidecar(&pid_file)
        .map_err(|error| format!("无法清理旧的 Zoder 后端进程：{error}"))?;

    let home = prepare_goose_home(&root).map_err(|error| error.to_string())?;
    crate::skill_probe::sweep_stale_probes(&root, std::time::Duration::from_secs(24 * 60 * 60));

    let sessions_db = home
        .join("Block")
        .join("goose")
        .join("data")
        .join("sessions")
        .join("sessions.db");
    match session_db::ensure_readable(&sessions_db, &goose_bin, &home) {
        Ok(session_db::SessionDbOutcome::Repaired { backup }) => {
            crate::log_error!(
                "app",
                "repaired sessions.db; backup at {}",
                backup.display()
            );
        }
        Ok(session_db::SessionDbOutcome::Quarantined { backup }) => {
            crate::log_error!(
                "app",
                "sessions.db is unrecoverable; moved aside; backup at {}",
                backup.display()
            );
        }
        Ok(session_db::SessionDbOutcome::Untouched) => {}
        Err(error) => crate::log_error!("app", "failed to check sessions.db: {error}"),
    }

    let token = generate_token();
    let broker = crate::secret_broker::SecretBroker::start()
        .map_err(|error| format!("无法启动密钥代理：{error}"))?;
    let cwd = match std::env::var("ZODER_WORKSPACE") {
        Ok(path) => path,
        Err(_) => dirs::home_dir()
            .ok_or_else(|| "无法获取用户主目录".to_string())?
            .to_string_lossy()
            .into_owned(),
    };

    // Startup honors the recorded selection only (the feature flag lives in the
    // UI's localStorage). An unreadable file is not fatal: the bundled backend is
    // the documented default (FR-002).
    let backends = backend::load(&root).unwrap_or_else(|error| {
        crate::log_error!("backend", "{error}");
        backend::BackendsFile::default()
    });
    let plan = crate::bootstrap::startup_plan(&backends);
    let (active, status) = match &plan {
        crate::bootstrap::StartupPlan::Bundled => {
            (ActiveBackend::Bundled, BackendRunStatus::Starting)
        }
        crate::bootstrap::StartupPlan::External(profile) => (
            ActiveBackend::External {
                id: profile.id.clone(),
                kind: backend::transport_kind(&profile.transport),
            },
            BackendRunStatus::Starting,
        ),
        crate::bootstrap::StartupPlan::Blocked(problems) => (
            crate::bootstrap::active_backend(&backends),
            BackendRunStatus::error(problems.join("；")),
        ),
    };

    let active_workspace = crate::workspace_trust::normalize_key(std::path::Path::new(&cwd));
    app.manage(BackendState {
        port: std::sync::Arc::new(std::sync::atomic::AtomicU16::new(0)),
        token,
        broker_url: broker.url.clone(),
        broker_token: broker.token.clone(),
        cwd,
        home,
        pid_file,
        child: Mutex::new(None),
        exiting: std::sync::atomic::AtomicBool::new(false),
        job: Mutex::new(None),
        runtimes: std::sync::Arc::new(crate::backend_runtime::RuntimeRegistry::new()),
        apply_epoch: std::sync::atomic::AtomicU64::new(0),
        active: std::sync::RwLock::new(active),
        status: std::sync::RwLock::new(status),
        external: Mutex::new(None),
        extra_external: Mutex::new(std::collections::HashMap::new()),
        extra_ssh: Mutex::new(std::collections::HashMap::new()),
        remote_state: std::sync::RwLock::new(crate::bootstrap::RemoteConnectionState::Idle),
        remote_reason: std::sync::RwLock::new(None),
        remote_ssh_child: Mutex::new(None),
        remote_profile_id: std::sync::RwLock::new(None),
        remote_error_type: std::sync::RwLock::new(None),
        remote_error_details: std::sync::RwLock::new(None),
        active_workspace: std::sync::RwLock::new(Some(active_workspace)),
    });
    app.manage(broker);

    let state = app.state::<BackendState>();

    match &plan {
        // FR-002: the built-in path keeps its spawn loop, its fail-fast exit and
        // its sidecar-only event plumbing. The two halves are called directly so
        // each keeps the message it always reported: only the spawn loop carries
        // the log-file suffix.
        crate::bootstrap::StartupPlan::Bundled => {
            crate::bootstrap::start_bundled_sidecar(&state).map_err(|error| {
                format!(
                    "{error}。日志：{}",
                    goose::sidecar_log_path(&state.home).display()
                )
            })?;
            // The bridge helper already returns the user-facing reason prefixed
            // with "无法启动 ACP 票据代理", so it is reported verbatim here: the
            // pre-T008 bridge failure never carried the log suffix, and a second
            // prefix would double it.
            crate::bootstrap::start_bundled_bridge(&state)?;
            start_preview_proxy(app)?;

            crate::sidecar_events::watch_oauth(
                app.handle().clone(),
                goose::sidecar_log_path(&state.home),
            );
        }
        // An external backend never blocks window creation and never exits: a
        // failure only becomes a visible `error` status (FR-015, NFR-003).
        crate::bootstrap::StartupPlan::External(profile) => {
            start_preview_proxy(app)?;
            let handle = app.handle().clone();
            let profile = profile.clone();
            // Captured before the thread does any work: a switch bumps
            // `apply_epoch` while this start is spawning and thereby supersedes
            // it, and the late store is refused instead of clobbering the
            // switched-to backend. A `backend_save`/`backend_delete`/death-monitor
            // bump of the public generation deliberately does not, because it
            // leaves this start as the owner of the runtime.
            let expected_apply_epoch = state.apply_epoch.load(std::sync::atomic::Ordering::SeqCst);
            std::thread::spawn(move || {
                let state = handle.state::<BackendState>();
                match crate::bootstrap::apply_external(&state, &profile, expected_apply_epoch) {
                    // A cancel during exit and a start that already lost the
                    // runtime to a switch are not failures: stay silent.
                    Err(error) if crate::backend::is_cancelled(&error) => {}
                    Err(error) if crate::bootstrap::is_superseded(&error) => {}
                    _ => crate::bootstrap::emit_backend_changed(&handle, &state),
                }
            });
        }
        crate::bootstrap::StartupPlan::Blocked(problems) => {
            crate::log_error!(
                "backend",
                "external backend configuration cannot start: {}",
                problems.join("；")
            );
            start_preview_proxy(app)?;
            crate::bootstrap::emit_backend_changed(app.handle(), &state);
        }
    }

    spawn_external_backend_monitor(app);
    spawn_extra_runtime_monitor(app);
    // Also for external plans: a switch back to the built-in backend (EB T009)
    // can store the first sidecar long after startup, and that one needs the same
    // death monitor as a bundled cold start.
    spawn_sidecar_monitor(app);

    Ok(())
}

fn start_preview_proxy(app: &tauri::App) -> Result<(), String> {
    let preview = preview_proxy::PreviewProxy::start()
        .map_err(|error| format!("无法启动预览代理：{error}"))?;
    app.manage(preview_proxy::PreviewState::new(preview));
    Ok(())
}

/// FR-015's crash floor for an externally started stdio backend: a child that
/// exits on its own turns the status into `error` instead of leaving the UI
/// dialing a dead bridge.
///
/// The `Ready` gate keeps a switch from being mistaken for a crash — a switch
/// sets `Starting` before it stops the old child. The generation bump drops a
/// reconnect that started against the backend that just died (TECH.md:107), so it
/// cannot be applied to a dead upstream; it deliberately leaves `apply_epoch`
/// alone, so it never supersedes an in-flight start. A WebSocket upstream's
/// disconnect status stays with EB T011/T035.
fn spawn_external_backend_monitor(app: &tauri::App) {
    let handle = app.handle().clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        let state = handle.state::<BackendState>();
        if state.active_backend().kind() != "stdio" || state.run_status() != BackendRunStatus::Ready
        {
            continue;
        }
        let mut guard = match state.external.lock() {
            Ok(guard) => guard,
            Err(_) => continue,
        };
        if !guard
            .as_mut()
            .is_some_and(|supervisor| !supervisor.is_running())
        {
            continue;
        }
        // Dropping the supervisor reaps the child and closes its job object.
        *guard = None;
        drop(guard);
        crate::log_error!("backend", "external backend exited on its own");
        state.set_status(BackendRunStatus::error("外部后端已退出"));
        state.mark_active_liveness(crate::backend_runtime::Liveness::Exited);
        let active_id = state.active_backend().id().to_string();
        state.bump_generation(&active_id);
        crate::bootstrap::emit_backend_changed(&handle, &state);
    });
}

/// Watches pooled stdio/SSH runtimes the same way the active backend is
/// watched: only actual child exit marks `exited` and tears the bridge down.
fn spawn_extra_runtime_monitor(app: &tauri::App) {
    let handle = app.handle().clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        let state = handle.state::<BackendState>();
        let mut exited: Vec<String> = Vec::new();
        if let Ok(mut guard) = state.extra_external.lock() {
            let dead: Vec<String> = guard
                .iter_mut()
                .filter_map(|(id, supervisor)| {
                    if supervisor.is_running() {
                        None
                    } else {
                        Some(id.clone())
                    }
                })
                .collect();
            for id in dead {
                guard.remove(&id);
                exited.push(id);
            }
        }
        if let Ok(mut guard) = state.extra_ssh.lock() {
            let dead: Vec<String> = guard
                .iter_mut()
                .filter_map(|(id, child)| {
                    if child.is_running() {
                        None
                    } else {
                        Some(id.clone())
                    }
                })
                .collect();
            for id in dead {
                guard.remove(&id);
                exited.push(id);
            }
        }
        for id in exited {
            drop(state.runtimes.take_proxy(&id));
            state
                .runtimes
                .set_liveness(&id, crate::backend_runtime::Liveness::Exited);
            state.bump_generation(&id);
            let snapshot = state.runtime_snapshot(&id);
            let _ = handle.emit(
                "backend://runtime",
                serde_json::json!({
                    "backendId": id,
                    "generation": snapshot.generation,
                    "incarnation": snapshot.incarnation,
                    "liveness": snapshot.liveness.name(),
                }),
            );
        }
    });
}

/// Stops advertising a bundled sidecar that died on its own: the port goes back
/// to 0 so the ticket proxy never forwards the secret to a port that another
/// process may reuse.
///
/// Created for every plan, not only the bundled one: an app that starts external
/// and later switches to the built-in backend (EB T009) stores its first sidecar
/// long after startup. For an external backend `child` stays empty, so the thread
/// is a no-op until such a switch.
fn spawn_sidecar_monitor(app: &tauri::App) {
    let monitor = app.handle().clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        let state = monitor.state::<BackendState>();
        let mut guard = match state.child.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };
        if let Some(child) = guard.as_mut() {
            if child.try_wait().ok().flatten().is_some() {
                state.port.store(0, std::sync::atomic::Ordering::SeqCst);
                *guard = None;
            }
        }
    });
}

fn main() {
    if !platform::ensure_single_instance() {
        return;
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(pairing::PairingState::new())
        .manage(local_control::LocalControlState::default())
        .manage(workspace_watch::WatchState::default())
        .manage(symbol_index::SymbolIndexState::default())
        .manage(lsp::LspState::default())
        .manage(drafts::DraftsState::default())
        .manage(terminal::TerminalState::default())
        .manage(remote_fs::SftpState::default())
        .manage(media::MediaState::default())
        .manage(image_cache::ImageCacheState::default())
        .manage(html_preview::HtmlState::default())
        .setup(|app| {
            crate::orchestration::register_app_handle(app.handle().clone());
            if let Err(message) = initialize_backend(app) {
                platform::show_error_dialog("Zoder 启动失败", &message);
                std::process::exit(1);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap::bootstrap,
            bootstrap::set_provider_key,
            bootstrap::has_provider_key,
            bootstrap::clear_provider_key,
            bootstrap::restart_backend,
            bootstrap::app_diagnostics,
            bootstrap::backend_list,
            bootstrap::backend_runtime_ensure,
            bootstrap::backend_runtime_stop,
            bootstrap::backend_save,
            bootstrap::backend_delete,
            bootstrap::backend_select,
            bootstrap::backend_set_default,
            thread_store::thread_list,
            thread_store::thread_upsert,
            thread_store::thread_set_binding,
            thread_store::thread_delete,
            bootstrap::backend_status,
            features::features_get,
            features::features_set,
            bootstrap::backend_test,
            bootstrap::backend_test_cancel,
            bootstrap::backend_probe_presets,
            backend_discovery::backend_discover,
            mcp_registry::mcp_registry_list,
            mcp_registry::mcp_grants_list,
            mcp_registry::mcp_registry_save,
            mcp_registry::mcp_registry_delete,
            mcp_registry::mcp_registry_diagnose,
            mcp_registry::mcp_grant_set,
            mcp_registry::mcp_grant_clear,
            mcp_registry::mcp_secret_set,
            mcp_registry::mcp_secret_clear,
            mcp_registry::mcp_secret_present,
            mcp_import::mcp_import_scan,
            mcp_import::mcp_import_apply,
            mcp_oauth::mcp_oauth_begin,
            mcp_oauth::mcp_oauth_complete_loopback,
            mcp_oauth::mcp_oauth_complete_paste,
            mcp_oauth::mcp_oauth_status,
            mcp_oauth::mcp_oauth_refresh,
            mcp_oauth::mcp_oauth_sign_out,
            orchestration::orchestration_list,
            orchestration::orchestration_policy_get,
            orchestration::orchestration_policy_set,
            orchestration::orchestration_settle_turn,
            orchestration::orchestration_answer_gate,
            orchestration::orchestration_answer_ask,
            orchestration::orchestration_claim_wake,
            orchestration::orchestration_ack_wake,
            orchestration::orchestration_claim_dispatch,
            orchestration::orchestration_ack_dispatch,
            audit::audit_stats,
            zoder_mcp::zoder_mcp_status,
            library::library_list,
            library::library_plan,
            library::library_apply,
            library::library_remove,
            library::zoder_stub_sync,
            library::library_bindings_list,
            library::library_binding_set,
            library::library_copy_remote,
            bootstrap::backend_resolve_preset,
            bootstrap::backend_env_set,
            bootstrap::backend_env_clear,
            bootstrap::backend_env_present,
            bootstrap::backend_token_set,
            bootstrap::backend_token_clear,
            bootstrap::backend_token_present,
            bootstrap::remote_test,
            bootstrap::remote_connect,
            bootstrap::remote_disconnect,
            bootstrap::remote_status,
            remote_fs::remote_fs_list,
            remote_fs::remote_fs_read_text,
            remote_fs::remote_fs_stat,
            remote_fs::remote_fs_realpath,
            redaction_settings::get_redaction_rules,
            redaction_settings::save_redaction_rules,
            redaction_settings::preview_redaction,
            log_viewer::list_logs,
            log_viewer::read_log,
            log_viewer::clear_logs,
            engine_settings::read_engine_settings,
            engine_settings::save_engine_setting,
            engine_settings::list_prompts,
            engine_settings::save_prompt,
            engine_settings::reset_prompt,
            engine_settings::has_typesafe_key,
            engine_settings::set_typesafe_key,
            voice::read_voice_settings,
            voice::save_voice_settings,
            voice::set_voice_key,
            voice::clear_voice_key,
            provider_models::list_model_providers,
            provider_models::save_model_provider,
            provider_models::delete_model_provider,
            provider_models::set_model_provider_key,
            provider_models::clear_model_provider_key,
            provider_models::fetch_provider_models,
            pairing::start_pairing,
            pairing::stop_pairing,
            pairing::pairing_status,
            pairing::pairing_clients,
            pairing::revoke_pairing_client,
            local_control::start_local_control,
            local_control::stop_local_control,
            local_control::local_control_status,
            preview_proxy::preview_open,
            preview_proxy::preview_close,
            preview_proxy::preview_status,
            snapshots::snapshot_status,
            snapshots::snapshot_checkpoint,
            snapshots::snapshot_finish,
            snapshots::snapshot_mark_raced,
            snapshots::snapshot_warm,
            snapshots::snapshot_plan_undo,
            snapshots::snapshot_undo,
            snapshots::snapshot_restore_overwritten,
            snapshot_maintenance::snapshot_usage,
            snapshot_maintenance::snapshot_prune,
            local_control::local_control_respond,
            local_control::local_control_publish,
            drafts::draft_get,
            drafts::draft_list,
            drafts::draft_set,
            drafts::draft_delete,
            transcript_archive::archive_transcript_write,
            transcript_archive::archive_transcript_list,
            transcript_archive::archive_transcript_read,
            terminal::terminal_start,
            terminal::terminal_start_ssh,
            terminal::terminal_input,
            terminal::terminal_resize,
            terminal::terminal_stop,
            terminal::terminal_stop_all,
            terminal::terminal_list,
            terminal::terminal_restart,
            terminal::terminal_snapshot,
            hooks_info::list_hooks,
            skill_collection::fetch_skill_collection,
            skill_collection::fetch_remote_text,
            recipe_sources::read_recipe_sources,
            recipe_sources::write_recipe_sources,
            app_store::read_app_store,
            app_store::write_app_store,
            skill_probe::start_skill_probe,
            skill_probe::stop_skill_probe,
            claude_agents::list_claude_agents,
            workspace::validate_workspace,
            workspace::workspace_set_active,
            example_workspace::prepare_example_workspace,
            team_assets::team_assets_export,
            team_assets::team_assets_import_plan,
            team_assets::team_assets_import_apply,
            workspace::create_workspace,
            workspace::list_workspace_dir,
            workspace::search_workspace_files,
            workspace::read_workspace_file,
            workspace::read_workspace_image,
            workspace::read_workspace_file_meta,
            workspace::cancel_workspace_read,
            media::prepare_workspace_media,
            media::release_workspace_media,
            html_preview::prepare_workspace_html,
            html_preview::release_workspace_html,
            html_preview::prepare_app_html,
            html_preview::release_app_html,
            workspace::write_workspace_file,
            save_dialog::save_file_as,
            review_package::write_review_package,
            workspace::create_workspace_entry,
            workspace::rename_workspace_entry,
            workspace::delete_workspace_entry,
            workspace::workspace_git_branch,
            workspace::workspace_git_branches,
            workspace::workspace_git_status,
            workspace::workspace_git_diff,
            workspace::workspace_git_log,
            workspace::workspace_git_worktrees,
            workspace::workspace_git_worktree_create,
            terminal_backend::terminal_backend_capabilities,
            terminal_backend::terminal_backend_start,
            terminal_backend::terminal_backend_start_saved,
            terminal_backend::terminal_backend_stop,
            terminal_backend::terminal_backend_list,
            terminal_backend::terminal_backend_status,
            workspace::pick_workspace_folder,
            workspace::workspace_git_checkout,
            workspace::search_workspace_entries,
            workspace::search_workspace_contents,
            workspace::reveal_path,
            workspace::open_path,
            workspace_trust::workspace_trust_status,
            workspace_trust::set_workspace_trust,
            workspace_trust::list_workspace_trust,
            workspace_watch::watch_workspace,
            workspace_watch::unwatch_workspace,
            symbol_index::index_workspace,
            symbol_index::search_symbols,
            symbol_index::file_outline,
            symbol_index::update_workspace_file,
            lsp::lsp_diagnostics,
            lsp::lsp_invalidate_cache,
            skill_files::skill_supporting_digests,
            notify::notify_turn_done,
            notify::set_window_title,
            updater::check_update,
            updater::install_update,
            theme_fetch::fetch_theme_url
        ])
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            platform::show_error_dialog("Zoder 启动失败", &error.to_string());
            return;
        }
    };
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            crate::skill_probe::stop_all();
            // A cached SFTP channel is a live ssh.exe child; leaving it running
            // would strand the process (and its -I identity key) after exit.
            if let Some(sftp) = app.try_state::<remote_fs::SftpState>() {
                sftp.close_all();
            }
            if let Some(state) = app.try_state::<BackendState>() {
                state
                    .exiting
                    .store(true, std::sync::atomic::Ordering::SeqCst);
                if let Some(mut child) = state.child.lock().ok().and_then(|mut guard| guard.take())
                {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                // A restart may have spawned a replacement that is not in
                // `child` yet; its pid file is the only handle to it.
                let _ = platform::kill_stale_sidecar(&state.pid_file);
                platform::clear_sidecar_pid(&state.pid_file);
                // Active and pooled runtimes own their process trees; stopping
                // their supervisors and dropping every bridge leaves nothing behind.
                drop(state.take_proxy());
                state.shutdown_all_runtimes();
            } else if let Ok(root) = data_root() {
                platform::clear_sidecar_pid(&root.join("goose-sidecar.pid"));
            }
        }
    });
}
