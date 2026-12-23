//! Terminal-hosted backend adapter (Phase 5 T053 / FR-018).
//!
//! A CLI agent without a structured ACP implementation is started in the same
//! managed ConPTY + Job Object path as a local terminal. The UI shows both the
//! raw terminal (where the user answers CLI prompts directly) and a sanitized
//! transcript; structured capabilities (approval cards, capability probe, tool
//! cards) are explicitly reported as unsupported.

#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalBackendProfile {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trusted_hash: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCapabilities {
    pub tier: &'static str,
    pub structured_acp: bool,
    pub approval_cards: bool,
    pub capability_probe: bool,
    pub tool_cards: bool,
    pub raw_terminal: bool,
    pub cleansed_transcript: bool,
}

pub fn terminal_capabilities() -> TerminalCapabilities {
    TerminalCapabilities {
        tier: "terminal-hosted",
        structured_acp: false,
        approval_cards: false,
        capability_probe: false,
        tool_cards: false,
        raw_terminal: true,
        cleansed_transcript: true,
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn has_control(value: &str) -> bool {
    value.chars().any(|c| c.is_control())
}

pub fn profile_hash(profile: &TerminalBackendProfile) -> String {
    let material = format!(
        "{}|{}|{}|{}",
        profile.id,
        profile.command,
        profile.args.join("\u{1f}"),
        profile.env_names.join("\u{1f}")
    );
    let mut hasher = Sha256::new();
    hasher.update(material.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn validate_profile(profile: &TerminalBackendProfile) -> Result<(), String> {
    if !valid_id(&profile.id) {
        return Err("终端后端 id 不合法".to_string());
    }
    if profile.name.trim().is_empty() || profile.name.chars().count() > 200 {
        return Err("终端后端名称不能为空且不超过 200 个字符".to_string());
    }
    let command = profile.command.trim();
    if command.is_empty() {
        return Err("终端后端必须填写命令".to_string());
    }
    if has_control(command) {
        return Err("终端后端命令包含控制字符".to_string());
    }
    for arg in &profile.args {
        if has_control(arg) {
            return Err("终端后端参数包含控制字符".to_string());
        }
    }
    for name in &profile.env_names {
        if name.is_empty()
            || name.len() > 128
            || !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        {
            return Err("终端后端环境变量名称不合法".to_string());
        }
    }
    Ok(())
}

pub fn argv_for(profile: &TerminalBackendProfile) -> Result<Vec<String>, String> {
    validate_profile(profile)?;
    let mut argv = vec![profile.command.trim().to_string()];
    argv.extend(profile.args.iter().cloned());
    Ok(argv)
}

/// Strips ANSI/VT escape sequences and terminal control characters so the
/// transcript view is readable while the raw terminal remains untouched.
pub fn clean_terminal_output(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if next == '\u{7}' || next == '\u{1b}' {
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        match ch {
            '\r' => {}
            '\u{8}' => {
                out.pop();
            }
            '\n' | '\t' => out.push(ch),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalBackendStatus {
    pub terminal_id: String,
    pub profile_id: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    /// Three-state liveness: only exit proof yields `exited` (NFR-002).
    pub liveness: crate::backend_runtime::Liveness,
    pub tier: &'static str,
}

/// Maps terminal process facts to the shared three-state liveness vocabulary:
/// running -> live, exit code available -> exited, anything else -> unverifiable.
pub fn liveness_for(running: bool, exit_code: Option<i32>) -> crate::backend_runtime::Liveness {
    if running {
        crate::backend_runtime::Liveness::Live
    } else if exit_code.is_some() {
        crate::backend_runtime::Liveness::Exited
    } else {
        crate::backend_runtime::Liveness::Unverifiable
    }
}

fn runtime_event(
    app: &tauri::AppHandle,
    runtimes: &std::sync::Arc<crate::backend_runtime::RuntimeRegistry>,
    profile_id: &str,
) {
    use tauri::Emitter;
    let snapshot = runtimes.snapshot(profile_id);
    let _ = app.emit(
        "backend://runtime",
        serde_json::json!({
            "backendId": profile_id,
            "generation": snapshot.generation,
            "incarnation": snapshot.incarnation,
            "liveness": snapshot.liveness.name(),
        }),
    );
}

fn backend_exit_hook(
    app: tauri::AppHandle,
    runtimes: std::sync::Arc<crate::backend_runtime::RuntimeRegistry>,
    profile_id: String,
) -> Box<dyn Fn(i32) + Send> {
    Box::new(move |code| {
        runtimes.set_kind(&profile_id, "terminal");
        runtimes.set_liveness(&profile_id, liveness_for(false, Some(code)));
        runtimes.bump_generation(&profile_id);
        runtime_event(&app, &runtimes, &profile_id);
    })
}

#[tauri::command]
pub fn terminal_backend_status(
    backend: tauri::State<'_, crate::goose::BackendState>,
    state: tauri::State<'_, crate::terminal::TerminalState>,
    terminal_id: String,
) -> Result<TerminalBackendStatus, String> {
    let info = crate::terminal::terminal_info_by_id(&state, &terminal_id)
        .ok_or_else(|| "终端后端未启动".to_string())?;
    let liveness = liveness_for(info.running, info.exit_code);
    if let Some(profile_id) = info.profile_id.as_deref() {
        backend.runtimes.set_kind(profile_id, "terminal");
        backend.runtimes.set_liveness(profile_id, liveness);
    }
    Ok(TerminalBackendStatus {
        terminal_id: info.id,
        profile_id: info.profile_id.unwrap_or_default(),
        liveness,
        running: info.running,
        exit_code: info.exit_code,
        tier: "terminal-hosted",
    })
}

#[tauri::command]
pub fn terminal_backend_list(
    backend: tauri::State<'_, crate::goose::BackendState>,
    state: tauri::State<'_, crate::terminal::TerminalState>,
) -> Result<Vec<TerminalBackendStatus>, String> {
    let list = crate::terminal::terminal_list(state)?;
    Ok(list
        .into_iter()
        .filter(|info| info.kind == "terminal-backend")
        .map(|info| {
            let liveness = liveness_for(info.running, info.exit_code);
            if let Some(profile_id) = info.profile_id.as_deref() {
                backend.runtimes.set_kind(profile_id, "terminal");
                backend.runtimes.set_liveness(profile_id, liveness);
            }
            TerminalBackendStatus {
                terminal_id: info.id,
                profile_id: info.profile_id.unwrap_or_default(),
                liveness,
                running: info.running,
                exit_code: info.exit_code,
                tier: "terminal-hosted",
            }
        })
        .collect())
}

#[tauri::command]
pub fn terminal_backend_capabilities() -> TerminalCapabilities {
    terminal_capabilities()
}

#[tauri::command]
pub fn terminal_backend_start(
    backend: tauri::State<'_, crate::goose::BackendState>,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::terminal::TerminalState>,
    profile: TerminalBackendProfile,
    workspace: String,
) -> Result<crate::terminal::TerminalInfo, String> {
    crate::features::require(crate::features::TERMINAL_BACKEND)?;
    crate::workspace_scope::require_local_scope(&backend)?;
    let expected = profile_hash(&profile);
    if profile.trusted_hash.as_deref() != Some(expected.as_str()) {
        return Err("终端后端配置已变更，请先确认其命令与参数".to_string());
    }
    let argv = argv_for(&profile)?;
    let env: Vec<(String, String)> = profile
        .env_names
        .iter()
        .filter_map(|name| {
            crate::secrets::get_backend_env(&profile.id, name).map(|value| (name.clone(), value))
        })
        .collect();
    let _ = crate::terminal::stop_backend_terminal_for_profile(&state, &profile.id)?;
    backend.runtimes.ensure(&profile.id);
    backend.runtimes.set_kind(&profile.id, "terminal");
    backend.runtimes.begin_incarnation(&profile.id);
    let id = crate::goose::generate_token();
    let hook = backend_exit_hook(
        app.clone(),
        std::sync::Arc::clone(&backend.runtimes),
        profile.id.clone(),
    );
    let info = crate::terminal::spawn_backend_terminal(
        &app,
        &state,
        &id,
        &profile.id,
        &workspace,
        &argv,
        &env,
        Some(hook),
    )?;
    backend
        .runtimes
        .set_liveness(&profile.id, liveness_for(info.running, info.exit_code));
    runtime_event(&app, &backend.runtimes, &profile.id);
    Ok(info)
}

/// Validates a saved profile for terminal-hosted startup: it must carry the
/// terminal transport, pass profile validation, and have a matching trusted
/// hash. Returns the direct argv and optional profile cwd.
pub fn saved_terminal_argv(
    profile: &crate::backend::BackendProfile,
) -> Result<(Vec<String>, String), String> {
    let problems = crate::backend::validate_profile(profile);
    if !problems.is_empty() {
        return Err(problems.join("；"));
    }
    let expected = crate::backend::profile_fingerprint(profile);
    if profile.trusted_hash.as_deref() != Some(expected.as_str()) {
        return Err("终端后端配置尚未确认，请先在设置中确认命令与参数".to_string());
    }
    let crate::backend::BackendTransport::Terminal {
        command, args, cwd, ..
    } = &profile.transport
    else {
        return Err("该后端不是终端托管传输".to_string());
    };
    let argv = std::iter::once(command.clone())
        .chain(args.iter().cloned())
        .collect::<Vec<_>>();
    Ok((argv, cwd.clone()))
}

/// Starts a saved terminal-hosted profile from `backends.json`. The profile
/// must be confirmed (`trusted_hash` matches its fingerprint), values for its
/// declared env names come from the credential broker, and argv is passed
/// directly without a shell.
#[tauri::command]
pub fn terminal_backend_start_saved(
    backend_id: String,
    workspace: String,
    backend: tauri::State<'_, crate::goose::BackendState>,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::terminal::TerminalState>,
) -> Result<crate::terminal::TerminalInfo, String> {
    crate::features::require(crate::features::TERMINAL_BACKEND)?;
    crate::workspace_scope::require_local_scope(&backend)?;
    let file = crate::backend::load(&crate::data_root()?)?;
    let profile = file
        .profiles
        .iter()
        .find(|profile| profile.id == backend_id)
        .ok_or_else(|| format!("不存在的后端配置 id：{backend_id}"))?;
    let (argv, cwd) = saved_terminal_argv(profile)?;
    let env = crate::backend::backend_env_values(profile, |name| {
        crate::secrets::get_backend_env(&profile.id, name)
    });
    let effective_workspace = if workspace.trim().is_empty() {
        cwd
    } else {
        workspace
    };
    let _ = crate::terminal::stop_backend_terminal_for_profile(&state, &profile.id)?;
    backend.runtimes.ensure(&profile.id);
    backend.runtimes.set_kind(&profile.id, "terminal");
    backend.runtimes.begin_incarnation(&profile.id);
    let id = crate::goose::generate_token();
    let hook = backend_exit_hook(
        app.clone(),
        std::sync::Arc::clone(&backend.runtimes),
        profile.id.clone(),
    );
    let info = crate::terminal::spawn_backend_terminal(
        &app,
        &state,
        &id,
        &profile.id,
        &effective_workspace,
        &argv,
        &env,
        Some(hook),
    )?;
    backend
        .runtimes
        .set_liveness(&profile.id, liveness_for(info.running, info.exit_code));
    runtime_event(&app, &backend.runtimes, &profile.id);
    Ok(info)
}

#[tauri::command]
pub fn terminal_backend_stop(
    profile_id: String,
    backend: tauri::State<'_, crate::goose::BackendState>,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::terminal::TerminalState>,
) -> Result<Option<crate::terminal::TerminalInfo>, String> {
    let removed = crate::terminal::stop_backend_terminal_for_profile(&state, &profile_id)?;
    let exit_code = removed.as_ref().and_then(|info| info.exit_code);
    backend.runtimes.set_kind(&profile_id, "terminal");
    backend
        .runtimes
        .set_liveness(&profile_id, liveness_for(false, exit_code));
    backend.runtimes.bump_generation(&profile_id);
    runtime_event(&app, &backend.runtimes, &profile_id);
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> TerminalBackendProfile {
        TerminalBackendProfile {
            id: "cli-agent".to_string(),
            name: "CLI Agent".to_string(),
            command: "node".to_string(),
            args: vec!["agent.mjs".to_string()],
            env_names: vec!["AGENT_TOKEN".to_string()],
            trusted_hash: None,
        }
    }

    #[test]
    fn validates_profiles_and_builds_argv_without_shell() {
        let mut p = profile();
        assert!(validate_profile(&p).is_ok());
        let argv = argv_for(&p).unwrap();
        assert_eq!(argv, vec!["node", "agent.mjs"]);
        p.command = "node\ncalc".to_string();
        assert!(validate_profile(&p).is_err());
        let mut bad_arg = profile();
        bad_arg.args = vec!["a\0b".to_string()];
        assert!(validate_profile(&bad_arg).is_err());
        let mut bad_env = profile();
        bad_env.env_names = vec!["BAD NAME".to_string()];
        assert!(validate_profile(&bad_env).is_err());
        let mut bad_id = profile();
        bad_id.id = "../escape".to_string();
        assert!(validate_profile(&bad_id).is_err());
    }

    #[test]
    fn capabilities_report_terminal_tier_and_unsupported_structured_features() {
        let caps = terminal_capabilities();
        assert_eq!(caps.tier, "terminal-hosted");
        assert!(!caps.structured_acp);
        assert!(!caps.approval_cards);
        assert!(!caps.capability_probe);
        assert!(!caps.tool_cards);
        assert!(caps.raw_terminal);
        assert!(caps.cleansed_transcript);
    }

    #[test]
    fn cleans_ansi_and_control_characters_but_keeps_newlines() {
        let raw = "\u{1b}[32mhello\u{1b}[0m\r\nworld\u{7}\tabc\u{8}d\u{1b}]0;title\u{7}!";
        assert_eq!(clean_terminal_output(raw), "hello\nworld\tabd!");
        assert!(clean_terminal_output("plain").contains("plain"));
    }

    #[test]
    fn profile_hash_changes_when_command_or_args_change_and_trust_is_required() {
        let p = profile();
        let hash = profile_hash(&p);
        let mut changed = p.clone();
        changed.args.push("--flag".to_string());
        assert_ne!(hash, profile_hash(&changed));
        let mut trusted = p;
        trusted.trusted_hash = Some(hash);
        assert!(validate_profile(&trusted).is_ok());
        assert_eq!(
            trusted.trusted_hash.as_deref(),
            Some(profile_hash(&trusted).as_str())
        );
    }

    #[test]
    fn liveness_is_three_state_and_only_exit_proof_is_exited() {
        use crate::backend_runtime::Liveness;
        assert_eq!(liveness_for(true, None), Liveness::Live);
        assert_eq!(liveness_for(true, Some(0)), Liveness::Live);
        assert_eq!(liveness_for(false, Some(0)), Liveness::Exited);
        assert_eq!(liveness_for(false, None), Liveness::Unverifiable);
    }

    #[test]
    fn saved_terminal_argv_requires_confirmed_terminal_profile() {
        let mut profile = crate::backend::BackendProfile {
            id: "cli-agent".to_string(),
            name: "CLI Agent".to_string(),
            transport: crate::backend::BackendTransport::Terminal {
                command: "node".to_string(),
                args: vec!["agent.mjs".to_string()],
                cwd: "C:\\work".to_string(),
                env_names: vec![],
            },
            trusted_hash: None,
            preset: None,
        };
        assert!(saved_terminal_argv(&profile).is_err());
        let hash = crate::backend::profile_fingerprint(&profile);
        profile.trusted_hash = Some(hash);
        let (argv, cwd) = saved_terminal_argv(&profile).unwrap();
        assert_eq!(argv, vec!["node", "agent.mjs"]);
        assert_eq!(cwd, "C:\\work");
        profile.transport = crate::backend::BackendTransport::Stdio {
            command: "node".to_string(),
            args: vec![],
            cwd: String::new(),
            env_names: vec![],
        };
        let hash = crate::backend::profile_fingerprint(&profile);
        profile.trusted_hash = Some(hash);
        assert!(saved_terminal_argv(&profile).is_err());
    }
}
