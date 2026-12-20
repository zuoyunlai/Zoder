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

#[tauri::command]
pub fn terminal_backend_status(
    state: tauri::State<'_, crate::terminal::TerminalState>,
    terminal_id: String,
) -> Result<TerminalBackendStatus, String> {
    let info = crate::terminal::terminal_info_by_id(&state, &terminal_id)
        .ok_or_else(|| "终端后端未启动".to_string())?;
    Ok(TerminalBackendStatus {
        terminal_id: info.id,
        profile_id: info.profile_id.unwrap_or_default(),
        liveness: liveness_for(info.running, info.exit_code),
        running: info.running,
        exit_code: info.exit_code,
        tier: "terminal-hosted",
    })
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
    crate::workspace_scope::require_local_scope(&backend)?;
    let expected = profile_hash(&profile);
    if profile.trusted_hash.as_deref() != Some(expected.as_str()) {
        return Err("终端后端配置已变更，请先确认其命令与参数".to_string());
    }
    let argv = argv_for(&profile)?;
    let id = crate::goose::generate_token();
    let info =
        crate::terminal::spawn_backend_terminal(&app, &state, &id, &profile.id, &workspace, &argv)?;
    backend.runtimes.begin_incarnation(&profile.id);
    backend.runtimes.set_kind(&profile.id, "terminal");
    backend
        .runtimes
        .set_liveness(&profile.id, liveness_for(info.running, info.exit_code));
    Ok(info)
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
}
