//! SSH process spawning with security hardening.
//!
//! T002 of the remote-workspace SDD: builds a hardened SSH argv from a validated
//! profile, applies an environment whitelist, spawns the child inside a Job
//! Object (mirroring `StdioSupervisor`), and retries on transient failure with
//! cancel awareness. The NDJSON pump (T003) and Tauri commands (T004) are not
//! implemented here.
#![allow(dead_code)]

use crate::backend::BackendTransport;
use std::process::{Child, ChildStderr, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// The only environment variables an SSH child inherits from Zoder. Everything
/// else (`ZODER_*`, provider API keys, the secret-broker token) is dropped by
/// `env_clear`; nothing from the host may leak into the remote session.
const SSH_ENV_WHITELIST: &[&str] = &["PATH", "HOME", "USERPROFILE", "TERM"];

/// Builds the argv for a hardened SSH invocation from a validated profile.
///
/// Security flags:
/// - `-F none` disables user ssh_config, so no `ProxyCommand`, `Match`, or
///   other directives from `~/.ssh/config` can alter the connection.
/// - `ClearAllForwardings=yes` strips any port forwarding.
/// - `PermitLocalCommand=no` blocks `LocalCommand` from ssh_config.
/// - `ProxyCommand=none` / `ProxyJump=none` prevent config-injected proxies
///   from diverting the connection.
/// - `ConnectTimeout` bounds the dial; the profile value is in milliseconds,
///   SSH's flag takes seconds, with a 1-second floor so a sub-second value
///   cannot produce `ConnectTimeout=0` (which means "no limit").
pub fn build_ssh_argv(profile: &BackendTransport) -> Vec<String> {
    let BackendTransport::Ssh {
        host,
        user,
        port,
        identity_file,
        remote_command,
        connect_timeout_ms,
        ..
    } = profile
    else {
        return Vec::new();
    };

    let timeout_secs = (*connect_timeout_ms / 1000).max(1);

    let mut argv = vec![
        "ssh".to_string(),
        // -- Hardening flags --------------------------------------------------
        "-F".to_string(),
        "none".to_string(),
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
        argv.push("-i".to_string());
        argv.push(identity.clone());
    }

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

    let mut command = crate::platform::quiet_command(&argv[0]);
    command.args(&argv[1..]);

    // Nothing from Zoder's own environment may reach the SSH child: drop
    // everything, then add back only what the whitelist allows.
    command.env_clear();
    for (name, value) in filter_env_vars(env) {
        command.env(&name, &value);
    }
    // Also inherit whitelisted variables from the process environment, matching
    // the stdio backend's `ENV_ALLOWLIST` pattern.
    for name in SSH_ENV_WHITELIST {
        if let Some(value) = std::env::var_os(name) {
            // Do not overwrite a value the caller already supplied.
            if !env.iter().any(|(n, _)| n == *name) {
                command.env(name, value);
            }
        }
    }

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
}
