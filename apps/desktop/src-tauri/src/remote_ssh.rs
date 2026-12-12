//! SSH process spawning with security hardening.
//!
//! T002 of the remote-workspace SDD: builds a hardened SSH argv from a validated
//! profile, applies an environment whitelist, spawns the child inside a Job
//! Object (mirroring `StdioSupervisor`), and retries on transient failure with
//! cancel awareness. The NDJSON pump (T003) and Tauri commands (T004) are not
//! implemented here.
//!
//! T011 adds stderr collection, sanitization, and error classification for
//! display in the UI (FR-008, NFR-005).
#![allow(dead_code)]

use crate::backend::BackendTransport;
use std::io::Read;
use std::process::{Child, ChildStderr, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// The only environment variables an SSH child inherits from Zoder. Everything
/// else (`ZODER_*`, provider API keys, the secret-broker token) is dropped by
/// `env_clear`; nothing from the host may leak into the remote session.
const SSH_ENV_WHITELIST: &[&str] = &["PATH", "HOME", "USERPROFILE", "TERM"];

/// The flags shared by every Zoder-initiated `ssh` invocation: the hardening
/// options plus the connection parameters (port, identity file). Both the
/// backend transport (T002) and the SFTP subsystem channel (T015) are built on
/// this list so the hardening cannot drift between them. Empty for a profile
/// that is not an SSH transport.
///
/// Security flags:
/// - `-F none` disables user ssh_config, so no `ProxyCommand`, `Match`, or
///   other directives from `~/.ssh/config` can alter the connection.
/// - `BatchMode=yes` forbids every interactive prompt, so a passphrase or
///   password challenge fails instead of waiting on a stdin that is null
///   (NFR-001: no password entry may ever surface).
/// - `StrictHostKeyChecking=yes` keeps host key verification on. `-F none` only
///   skips the *user* config, so the machine-wide config under `ProgramData`
///   would otherwise be free to relax it to `no`.
/// - `ClearAllForwardings=yes` strips any port forwarding.
/// - `PermitLocalCommand=no` blocks `LocalCommand` from ssh_config.
/// - `ProxyCommand=none` / `ProxyJump=none` prevent config-injected proxies
///   from diverting the connection.
/// - `ConnectTimeout` bounds the dial; the profile value is in milliseconds,
///   SSH's flag takes seconds, with a 1-second floor so a sub-second value
///   cannot produce `ConnectTimeout=0` (which means "no limit").
pub fn ssh_common_args(profile: &BackendTransport) -> Vec<String> {
    let BackendTransport::Ssh {
        port,
        identity_file,
        connect_timeout_ms,
        ..
    } = profile
    else {
        return Vec::new();
    };

    let timeout_secs = (*connect_timeout_ms / 1000).max(1);

    let mut args = vec![
        // -- Hardening flags --------------------------------------------------
        "-F".to_string(),
        "none".to_string(),
        "-o".to_string(),
        "BatchMode=yes".to_string(),
        "-o".to_string(),
        "StrictHostKeyChecking=yes".to_string(),
        "-o".to_string(),
        "ClearAllForwardings=yes".to_string(),
        "-o".to_string(),
        "PermitLocalCommand=no".to_string(),
        "-o".to_string(),
        "ProxyCommand=none".to_string(),
        "-o".to_string(),
        "ProxyJump=none".to_string(),
        "-o".to_string(),
        format!("ConnectTimeout={timeout_secs}"),
        // -- Connection parameters --------------------------------------------
        "-p".to_string(),
        port.to_string(),
    ];

    if let Some(identity) = identity_file {
        args.push("-i".to_string());
        args.push(identity.clone());
    }

    args
}

/// Builds the argv for a hardened SSH invocation from a validated profile.
pub fn build_ssh_argv(profile: &BackendTransport) -> Vec<String> {
    let common = ssh_common_args(profile);
    if common.is_empty() {
        return Vec::new();
    }
    let BackendTransport::Ssh {
        host,
        user,
        remote_command,
        ..
    } = profile
    else {
        return Vec::new();
    };

    let mut argv = vec!["ssh".to_string()];
    argv.extend(common);
    argv.push(format!("{user}@{host}"));
    argv.push(remote_command.clone());

    argv
}

/// Filters an environment slice to only the whitelisted variables. Anything
/// else is dropped: SSH children must not inherit provider API keys, the
/// secret-broker token, or any other sensitive variable from Zoder's
/// environment.
pub fn filter_env_vars(env: &[(String, String)]) -> Vec<(String, String)> {
    env.iter()
        .filter(|(name, _)| SSH_ENV_WHITELIST.contains(&name.as_str()))
        .cloned()
        .collect()
}

/// The sentence returned when no `ssh.exe` can be found (FR-008, AC-014).
///
/// It is deliberately a fixed string carrying no environment data: the whole
/// message is rendered straight into the "test connection" panel via
/// `RemoteTestView::reason`, and `sanitize_stderr` only drops lines mentioning
/// `password` / `identity` / `passphrase` / `agent`, so an interpolated PATH
/// would reach the UI verbatim (NFR-005). It must also stay free of those four
/// words, or the sanitization step would erase the very line we want the user
/// to read.
///
/// `没有 ssh.exe` is the sentinel `classify_ssh_error` matches on -- not the
/// whole sentence, so rewording the advice cannot silently drop the tag.
pub fn missing_ssh_error() -> String {
    "未找到 OpenSSH 客户端：PATH 中没有 ssh.exe，请安装 Windows OpenSSH 客户端后重试".to_string()
}

/// Scans already-split PATH directories for `ssh.exe`, without touching the
/// process environment.
///
/// Non-absolute components are skipped rather than resolved against the current
/// directory: a relative entry would let a stray `ssh.exe` sitting next to
/// Zoder's working directory satisfy the probe. A missing or unreadable
/// component simply does not match, so this never panics.
fn ssh_in_path(dirs: impl Iterator<Item = std::path::PathBuf>) -> Option<std::path::PathBuf> {
    dirs.filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("ssh.exe"))
        .find(|candidate| candidate.is_file())
}

/// Locates the system OpenSSH client by searching `PATH`, the same way
/// `CreateProcess` would resolve the bare `"ssh"` argv[0] the two spawn points
/// use. Returns `None` when `PATH` is absent or empty.
///
/// This only reads file metadata -- it never spawns `ssh -V` or opens the
/// binary -- so probing costs a handful of `stat` calls and cannot be tricked
/// into executing anything.
pub fn find_ssh_executable() -> Option<std::path::PathBuf> {
    let path = std::env::var_os("PATH")?;
    ssh_in_path(std::env::split_paths(&path))
}

/// The guard both spawn aggregation points run before they build a `Command`.
///
/// It takes the probe result instead of calling `find_ssh_executable` itself so
/// the missing-OpenSSH branch is testable without mutating the process `PATH`,
/// which would race with the other tests in the same binary.
///
/// The resolved path is *not* fed into argv: `argv[0]` stays the bare `"ssh"` so
/// the hardening-argv assertions keep holding and the child resolves the client
/// through its own (whitelisted) `PATH`.
pub fn ssh_precheck(probe: Option<std::path::PathBuf>) -> Result<(), String> {
    match probe {
        Some(_) => Ok(()),
        None => Err(missing_ssh_error()),
    }
}

/// Classified SSH errors for UI display (NFR-005). The variant names are
/// serialized as `error_type` in `RemoteStatusView` so the frontend can
/// pick the right localized message.
#[derive(Clone, Debug, PartialEq)]
pub enum SshError {
    /// Authentication failed: wrong key, missing agent, etc.
    AuthFailed,
    /// Connection timed out before the handshake completed.
    ConnectionTimeout,
    /// The remote host is unreachable (no route, DNS failure, etc.).
    HostUnreachable,
    /// The local OpenSSH client is missing, renamed, or unresolvable on `PATH`
    /// (FR-008: this is a distinct cause from "the host cannot be reached").
    MissingSsh,
    /// The server's host key is unknown or changed, so `StrictHostKeyChecking`
    /// refused the connection before authentication was ever offered.
    HostKeyUnknown,
    /// The tunnel came up but the remote command does not exist.
    RemoteCommandMissing,
    /// Anything else; the sanitized stderr text is preserved for display.
    Unknown(String),
}

impl SshError {
    /// The wire string the UI matches on.
    pub fn type_tag(&self) -> &'static str {
        match self {
            SshError::AuthFailed => "auth_failed",
            SshError::ConnectionTimeout => "timeout",
            SshError::HostUnreachable => "unreachable",
            SshError::MissingSsh => "missing_ssh",
            SshError::HostKeyUnknown => "host_key_unknown",
            SshError::RemoteCommandMissing => "remote_command_missing",
            SshError::Unknown(_) => "unknown",
        }
    }
}

/// Classifies raw stderr output into one of the UI error categories (FR-008).
///
/// The classification is pattern-based, and the order *is* the precedence:
///
/// 1. `bootstrap.rs`'s `unreachable_stdin` helper child first, because its
///    failure string mentions a missing path yet has nothing to do with OpenSSH.
///    Matching it late would tell the user to install a client they already have.
/// 2. The missing local client: our own pre-check sentinel, then the OS-level
///    spawn-failure spellings as a backstop. Measured on this machine, spawning
///    the bare name `ssh` with no match on `PATH` yields the *English*
///    `program not found` with no `(os error N)` suffix; the localized
///    `系统找不到指定的路径。 (os error 3)` only appears for a nonexistent
///    *absolute* path. Both families are listed because neither alone covers
///    the real cases.
/// 3. Host key before authentication: a real dial that is refused on an unknown
///    host key prints both families of lines on one screen, and the broader
///    `Permission denied` rule would otherwise win.
/// 4. Remote command missing, then the pre-existing timeout / unreachable rules.
pub fn classify_ssh_error(stderr: &str) -> SshError {
    let lower = stderr.to_lowercase();
    // (1) Our own stdin-provider helper process, not `ssh.exe`.
    if lower.contains("stdin provider") {
        return SshError::HostUnreachable;
    }
    // (2) No local OpenSSH client.
    if lower.contains("没有 ssh.exe")
        || lower.contains("openssh 客户端")
        || lower.contains("program not found")
        || lower.contains("找不到指定的路径")
        || lower.contains("找不到指定的文件")
        || lower.contains("找不到指定的模块")
        || lower.contains("os error 2")
        || lower.contains("os error 3")
        || lower.contains("os error 126")
    {
        return SshError::MissingSsh;
    }
    // (3) Host key verification, ahead of the authentication rules.
    if lower.contains("host key verification failed")
        || lower.contains("no matching host key")
        || lower.contains("host key for")
        || lower.contains("host key is not in known_hosts")
        || lower.contains("man-in-the-middle")
    {
        return SshError::HostKeyUnknown;
    }
    if lower.contains("authentication failed")
        || lower.contains("permission denied")
        || lower.contains("publickey")
        || lower.contains("no mutual authentication")
        // A key file whose ACL is too open is refused before any challenge is
        // sent. Kept under `auth_failed` rather than given its own tag because
        // the user action is the same as every other key problem: fix the key.
        || lower.contains("unprotected private key file")
    {
        return SshError::AuthFailed;
    }
    // (4) The tunnel worked; the command on the far side does not exist. The
    //     remote shell's locale is not ours to choose, so the Chinese spelling
    //     is as load-bearing as the English one.
    if lower.contains("command not found")
        || lower.contains("未找到命令")
        || lower.contains("is not recognized")
    {
        return SshError::RemoteCommandMissing;
    }
    if lower.contains("connection timed out") || lower.contains("connection timeout") {
        return SshError::ConnectionTimeout;
    }
    if lower.contains("no route to host")
        || lower.contains("network is unreachable")
        || lower.contains("name or service not known")
        || lower.contains("could not resolve hostname")
        || lower.contains("connection refused")
    {
        return SshError::HostUnreachable;
    }
    SshError::Unknown(stderr.to_string())
}

/// Removes sensitive information from stderr output before it reaches the UI
/// or any log (FR-008).
///
/// Stripped lines:
/// - Lines containing `password` (case-insensitive) — may echo a prompt.
/// - Lines containing `identity` — may reveal key file paths.
/// - Lines containing `passphrase` — passphrase prompts.
/// - Lines containing `agent` — may reveal socket paths.
///
/// Remaining lines are joined back with newlines. A trailing newline in the
/// input is preserved if the input was non-empty.
pub fn sanitize_stderr(stderr: &str) -> String {
    let sensitive_keywords = ["password", "identity", "passphrase", "agent"];
    let kept: Vec<&str> = stderr
        .lines()
        .filter(|line| {
            let lower = line.to_lowercase();
            !sensitive_keywords.iter().any(|kw| lower.contains(kw))
        })
        .collect();
    let mut result = kept.join("\n");
    // Preserve a trailing newline if the original had one and produced output.
    if !result.is_empty() && stderr.ends_with('\n') {
        result.push('\n');
    }
    result
}

/// Reads the full content of a `ChildStderr` pipe into a `String`.
///
/// Reads up to 64 KiB; anything beyond that is truncated with a marker line.
/// This prevents an extremely verbose SSH from consuming unbounded memory.
pub fn read_stderr(stderr: &mut ChildStderr) -> String {
    const MAX_BYTES: usize = 64 * 1024;
    let mut buf = vec![0u8; 4096];
    let mut collected = Vec::new();
    loop {
        if collected.len() >= MAX_BYTES {
            collected.extend_from_slice(b"\n[stderr truncated at 64 KiB]\n");
            break;
        }
        match stderr.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => collected.extend_from_slice(&buf[..n]),
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&collected).into_owned()
}

/// Applies the environment whitelist to an SSH child: nothing from Zoder's own
/// environment reaches the process except the whitelisted names, and a value
/// the caller passed explicitly is never overwritten by the host one. Shared
/// by the backend transport and the SFTP channel so the allowlist cannot drift.
pub fn apply_env_whitelist(command: &mut Command, env: &[(String, String)]) {
    command.env_clear();
    for (name, value) in filter_env_vars(env) {
        command.env(&name, &value);
    }
    for name in SSH_ENV_WHITELIST {
        if let Some(value) = std::env::var_os(name) {
            if !env.iter().any(|(n, _)| n == *name) {
                command.env(name, value);
            }
        }
    }
}

/// Builds the full `Command` for the SSH child: hardened argv, cleared
/// environment with only whitelisted variables, and piped stdio. No secrets
/// reach the child beyond what the whitelist allows.
pub fn build_ssh_command(
    profile: &BackendTransport,
    env: &[(String, String)],
) -> Result<Command, String> {
    let argv = build_ssh_argv(profile);
    if argv.is_empty() {
        return Err("profile is not an SSH transport".to_string());
    }
    // After the argv guard (`spawn_ssh_rejects_non_ssh_profile` asserts that
    // sentence) and before any `Command` exists, so a missing client cannot
    // leave a half-started child behind.
    ssh_precheck(find_ssh_executable())?;

    let mut command = crate::platform::quiet_command(&argv[0]);
    command.args(&argv[1..]);
    apply_env_whitelist(&mut command, env);

    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    Ok(command)
}

/// Spawns the SSH child for a validated profile. The command is built from the
/// hardened argv and the environment is filtered to the whitelist. Returns the
/// raw `Child`; callers that need lifecycle management wrap it in
/// `SshSupervisor`.
pub fn spawn_ssh(profile: &BackendTransport, env: &[(String, String)]) -> Result<Child, String> {
    let mut command = build_ssh_command(profile, env)?;
    command
        .spawn()
        .map_err(|e| format!("SSH spawn failed: {e}"))
}

/// Retries `spawn_ssh` up to `max_retries` times with a 1-second backoff
/// between attempts. Checks the cancel flag before every attempt and between
/// retries, so a user cancel terminates the loop promptly instead of waiting
/// for the next failure.
pub fn spawn_ssh_with_retry(
    profile: &BackendTransport,
    env: &[(String, String)],
    cancel: &AtomicBool,
    max_retries: u32,
) -> Result<Child, String> {
    let attempts = max_retries.max(1);
    let mut last_error = String::new();

    for attempt in 0..attempts {
        if cancel.load(Ordering::SeqCst) {
            return Err(crate::backend::SPAWN_CANCELLED.to_string());
        }
        match spawn_ssh(profile, env) {
            Ok(mut child) => {
                // A cancel that landed during the spawn must not hand back a
                // live child: kill it and report the cancel.
                if cancel.load(Ordering::SeqCst) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(crate::backend::SPAWN_CANCELLED.to_string());
                }
                return Ok(child);
            }
            Err(e) => last_error = e,
        }
        if cancel.load(Ordering::SeqCst) {
            return Err(crate::backend::SPAWN_CANCELLED.to_string());
        }
        if attempt + 1 < attempts {
            std::thread::sleep(Duration::from_secs(1));
        }
    }
    Err(last_error)
}

/// Owns the SSH child and its Job Object handle, mirroring `StdioSupervisor`
/// from `backend.rs`. Dropping or stopping the supervisor kills the child and
/// closes the job, which terminates the whole process tree on Windows.
#[derive(Debug)]
pub struct SshSupervisor {
    child: Option<Child>,
    job: Option<usize>,
    tree_managed: bool,
    stdout: Option<ChildStdout>,
    stderr: Option<ChildStderr>,
}

impl SshSupervisor {
    pub fn new() -> Self {
        Self {
            child: None,
            job: None,
            tree_managed: false,
            stdout: None,
            stderr: None,
        }
    }

    /// Spawns the SSH child from a validated profile, places it in a Job
    /// Object, and stores the pipes. A previous child is terminated first.
    pub fn start(
        &mut self,
        profile: &BackendTransport,
        env: &[(String, String)],
    ) -> Result<(), String> {
        self.terminate();

        let mut command = build_ssh_command(profile, env)?;
        let mut child = command
            .spawn()
            .map_err(|e| format!("SSH spawn failed: {e}"))?;

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let job = crate::platform::keep_child_alive_with_app(&child);
        if job.is_none() {
            crate::log_warn!(
                "remote_ssh",
                "SSH child is not attached to a job object; its process tree may outlive Zoder"
            );
        }

        self.child = Some(child);
        self.job = job;
        self.tree_managed = job.is_some();
        self.stdout = stdout;
        self.stderr = stderr;
        Ok(())
    }

    /// True while the child is still alive.
    pub fn is_running(&mut self) -> bool {
        match self.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    }

    /// The direct child's pid, for diagnostics.
    pub fn pid(&self) -> Option<u32> {
        self.child.as_ref().map(Child::id)
    }

    /// Whether the child was placed in a job object at start.
    pub fn tree_managed(&self) -> bool {
        self.tree_managed
    }

    /// Hands the stdout pipe to the caller (T003 will read NDJSON from it).
    pub fn take_stdout(&mut self) -> Option<ChildStdout> {
        self.stdout.take()
    }

    /// Hands the stderr pipe to the caller for diagnostics.
    pub fn take_stderr(&mut self) -> Option<ChildStderr> {
        self.stderr.take()
    }

    /// Stops the child and closes the job object, terminating the tree.
    pub fn stop(&mut self) {
        self.terminate();
    }

    fn terminate(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        crate::platform::close_child_job(self.job.take());
        self.tree_managed = false;
        self.stdout = None;
        self.stderr = None;
    }
}

impl Default for SshSupervisor {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for SshSupervisor {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::BackendTransport;

    fn ssh_profile() -> BackendTransport {
        BackendTransport::Ssh {
            host: "example.com".to_string(),
            user: "deploy".to_string(),
            port: 22,
            identity_file: Some("/home/deploy/.ssh/id_ed25519".to_string()),
            remote_command: "goose session".to_string(),
            remote_workspace: "/home/deploy/project".to_string(),
            connect_timeout_ms: 10_000,
        }
    }

    #[test]
    fn build_ssh_argv_includes_hardening_flags() {
        let profile = ssh_profile();
        let argv = build_ssh_argv(&profile);

        assert_eq!(argv[0], "ssh");
        assert!(argv.contains(&"-F".to_string()));
        assert!(argv.contains(&"none".to_string()));
        assert!(argv.contains(&"BatchMode=yes".to_string()));
        assert!(argv.contains(&"StrictHostKeyChecking=yes".to_string()));
        assert!(
            !argv.iter().any(
                |a| a.starts_with("StrictHostKeyChecking=") && a != "StrictHostKeyChecking=yes"
            ),
            "host key verification may not be relaxed"
        );
        assert!(!argv
            .iter()
            .any(|a| a.starts_with("BatchMode=") && a != "BatchMode=yes"));
        assert!(argv.contains(&"ClearAllForwardings=yes".to_string()));
        assert!(argv.contains(&"PermitLocalCommand=no".to_string()));
        assert!(argv.contains(&"ProxyCommand=none".to_string()));
        assert!(argv.contains(&"ProxyJump=none".to_string()));
        assert!(argv.contains(&"ConnectTimeout=10".to_string()));
        assert!(argv.contains(&"-p".to_string()));
        assert!(argv.contains(&"22".to_string()));
        assert!(argv.contains(&"deploy@example.com".to_string()));
        assert!(argv.contains(&"goose session".to_string()));
    }

    #[test]
    fn build_ssh_argv_with_identity() {
        let profile = ssh_profile();
        let argv = build_ssh_argv(&profile);

        let i_pos = argv.iter().position(|a| a == "-i").expect("missing -i");
        assert_eq!(argv[i_pos + 1], "/home/deploy/.ssh/id_ed25519");
    }

    #[test]
    fn build_ssh_argv_without_identity() {
        let mut profile = ssh_profile();
        if let BackendTransport::Ssh {
            ref mut identity_file,
            ..
        } = profile
        {
            *identity_file = None;
        }
        let argv = build_ssh_argv(&profile);

        assert!(!argv.contains(&"-i".to_string()));
        assert!(!argv.contains(&"/home/deploy/.ssh/id_ed25519".to_string()));
    }

    #[test]
    fn build_ssh_argv_non_ssh_profile_returns_empty() {
        let profile = BackendTransport::Bundled;
        let argv = build_ssh_argv(&profile);
        assert!(argv.is_empty());
    }

    #[test]
    fn build_ssh_argv_connect_timeout_floor() {
        let mut profile = ssh_profile();
        if let BackendTransport::Ssh {
            ref mut connect_timeout_ms,
            ..
        } = profile
        {
            *connect_timeout_ms = 500; // sub-second -> should floor to 1
        }
        let argv = build_ssh_argv(&profile);
        assert!(argv.contains(&"ConnectTimeout=1".to_string()));
    }

    #[test]
    fn filter_env_vars_only_whitelisted() {
        let env = vec![
            ("PATH".to_string(), "/usr/bin".to_string()),
            ("HOME".to_string(), "/home/deploy".to_string()),
            ("USERPROFILE".to_string(), "C:\\Users\\deploy".to_string()),
            ("TERM".to_string(), "xterm-256color".to_string()),
            ("SECRET_KEY".to_string(), "s3cret".to_string()),
            ("ZODER_TOKEN".to_string(), "abc123".to_string()),
            ("API_KEY".to_string(), "key".to_string()),
        ];
        let filtered = filter_env_vars(&env);

        assert_eq!(filtered.len(), 4);
        assert!(filtered.iter().any(|(k, _)| k == "PATH"));
        assert!(filtered.iter().any(|(k, _)| k == "HOME"));
        assert!(filtered.iter().any(|(k, _)| k == "USERPROFILE"));
        assert!(filtered.iter().any(|(k, _)| k == "TERM"));
        assert!(!filtered.iter().any(|(k, _)| k == "SECRET_KEY"));
        assert!(!filtered.iter().any(|(k, _)| k == "ZODER_TOKEN"));
        assert!(!filtered.iter().any(|(k, _)| k == "API_KEY"));
    }

    #[test]
    fn filter_env_vars_empty_input() {
        let filtered = filter_env_vars(&[]);
        assert!(filtered.is_empty());
    }

    #[test]
    fn spawn_ssh_rejects_empty_host() {
        // Validation (T001) catches this before spawn, but the argv builder
        // must not panic on an empty host either.
        let profile = BackendTransport::Ssh {
            host: "".to_string(),
            user: "deploy".to_string(),
            port: 22,
            identity_file: None,
            remote_command: "goose session".to_string(),
            remote_workspace: "/home/deploy/project".to_string(),
            connect_timeout_ms: 10_000,
        };
        let argv = build_ssh_argv(&profile);
        // The argv is still built (validation is a separate layer), but the
        // user@host entry is "deploy@", which ssh would reject. We verify the
        // argv is non-empty and contains the malformed target.
        assert!(!argv.is_empty());
        assert!(argv.contains(&"deploy@".to_string()));
    }

    #[test]
    fn spawn_ssh_rejects_non_ssh_profile() {
        let profile = BackendTransport::Bundled;
        let result = spawn_ssh(&profile, &[]);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not an SSH transport"));
    }

    #[test]
    fn spawn_ssh_with_retry_cancel_before_first_attempt() {
        let profile = ssh_profile();
        let cancel = AtomicBool::new(true);
        let result = spawn_ssh_with_retry(&profile, &[], &cancel, 3);
        assert!(result.is_err());
        assert!(crate::backend::is_cancelled(&result.unwrap_err()));
    }

    #[test]
    fn ssh_supervisor_default_is_empty() {
        let supervisor = SshSupervisor::new();
        assert!(supervisor.child.is_none());
        assert!(supervisor.job.is_none());
        assert!(!supervisor.tree_managed);
    }

    // ---- T011: error classification tests --------------------------------

    #[test]
    fn classify_auth_failed() {
        let err = classify_ssh_error("deploy@example.com: Permission denied (publickey).");
        assert_eq!(err, SshError::AuthFailed);
        assert_eq!(err.type_tag(), "auth_failed");
    }

    #[test]
    fn classify_auth_failed_authentication_failed() {
        let err = classify_ssh_error("Authentication failed for user deploy");
        assert_eq!(err, SshError::AuthFailed);
    }

    #[test]
    fn classify_connection_timeout() {
        let err =
            classify_ssh_error("ssh: connect to host example.com port 22: Connection timed out");
        assert_eq!(err, SshError::ConnectionTimeout);
        assert_eq!(err.type_tag(), "timeout");
    }

    #[test]
    fn classify_host_unreachable_no_route() {
        let err = classify_ssh_error("ssh: connect to host 10.0.0.1: No route to host");
        assert_eq!(err, SshError::HostUnreachable);
        assert_eq!(err.type_tag(), "unreachable");
    }

    #[test]
    fn classify_host_unreachable_network_unreachable() {
        let err = classify_ssh_error("Network is unreachable");
        assert_eq!(err, SshError::HostUnreachable);
    }

    #[test]
    fn classify_host_unreachable_dns() {
        let err = classify_ssh_error("ssh: Could not resolve hostname nonexistent.example.com");
        assert_eq!(err, SshError::HostUnreachable);
    }

    #[test]
    fn classify_unknown_error() {
        let err = classify_ssh_error("Some unexpected SSH error occurred");
        assert!(matches!(err, SshError::Unknown(_)));
        assert_eq!(err.type_tag(), "unknown");
    }

    #[test]
    fn classify_empty_stderr_is_unknown() {
        let err = classify_ssh_error("");
        assert!(matches!(err, SshError::Unknown(_)));
    }

    // ---- T011: sanitization tests ----------------------------------------

    #[test]
    fn sanitize_removes_password_lines() {
        let input = "Connecting to host...\nPassword: ****\nConnection established.";
        let sanitized = sanitize_stderr(input);
        assert!(!sanitized.to_lowercase().contains("password"));
        assert!(sanitized.contains("Connecting to host..."));
        assert!(sanitized.contains("Connection established."));
    }

    #[test]
    fn sanitize_removes_identity_lines() {
        let input = "Trying identity file /home/user/.ssh/id_rsa...\nPermission denied.";
        let sanitized = sanitize_stderr(input);
        assert!(!sanitized.to_lowercase().contains("identity"));
        assert!(sanitized.contains("Permission denied."));
    }

    #[test]
    fn sanitize_removes_passphrase_lines() {
        let input = "Enter passphrase for key: \nAuthenticated.";
        let sanitized = sanitize_stderr(input);
        assert!(!sanitized.to_lowercase().contains("passphrase"));
        assert!(sanitized.contains("Authenticated."));
    }

    #[test]
    fn sanitize_removes_agent_lines() {
        let input = "Connecting to agent socket...\nConnected.";
        let sanitized = sanitize_stderr(input);
        assert!(!sanitized.to_lowercase().contains("agent"));
        assert!(sanitized.contains("Connected."));
    }

    #[test]
    fn sanitize_preserves_trailing_newline() {
        let input = "line one\nline two\n";
        let sanitized = sanitize_stderr(input);
        assert!(sanitized.ends_with('\n'));
    }

    #[test]
    fn sanitize_empty_input() {
        let sanitized = sanitize_stderr("");
        assert_eq!(sanitized, "");
    }

    #[test]
    fn sanitize_case_insensitive() {
        let input = "PASSWORD prompt here\nSafe line";
        let sanitized = sanitize_stderr(input);
        assert!(!sanitized.contains("PASSWORD"));
        assert!(sanitized.contains("Safe line"));
    }
}
