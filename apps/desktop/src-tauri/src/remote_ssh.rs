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
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// The only environment variables an SSH child inherits from Zoder. Everything
/// else (`ZODER_*`, provider API keys, the secret-broker token) is dropped by
/// `env_clear`; nothing from the host may leak into the remote session.
///
/// `PROGRAMDATA` and `SystemRoot` are not conveniences; measured on the product
/// default client (`C:\Windows\System32\OpenSSH\ssh.exe`, 9.5p2), the four
/// variables above make the child exit 255 **without writing a single stderr
/// byte**, so no AC-008 category can ever be named and the user sees a bodyless
/// failure. `PROGRAMDATA` is what Win32-OpenSSH consults for its machine-level
/// config location -- its name alone is enough, an empty or bogus value also
/// clears the exit. `SystemRoot` is what the Winsock resolver under
/// `getaddrinfo` loads its providers from, and it must carry its real value:
/// an empty or wrong one gets as far as `ssh: Could not resolve hostname`.
/// Both names are absent from a POSIX environment, where re-injecting them is
/// simply a no-op, so the list stays one constant rather than splitting by cfg.
const SSH_ENV_WHITELIST: &[&str] = &[
    "PATH",
    "HOME",
    "USERPROFILE",
    "TERM",
    "PROGRAMDATA",
    "SystemRoot",
];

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
///   password challenge fails instead of blocking on the stdin pipe that a
///   session child uses for the ACP byte stream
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
/// - `-T` forbids local TTY allocation, leaving stdin/stdout to the ACP byte
///   stream (`TECH.md:75`). Session spawn, the dial probe and the SFTP channel
///   all consume this list as-is. The interactive terminal is the one exception:
///   `build_ssh_terminal_argv` swaps this flag for `-t` and launches under ConPTY
///   (`TECH.md` section 6). Keeping `-T` here means a later change to a
///   non-terminal stdio wiring cannot silently turn the protocol stream into an
///   echo-translating terminal.
/// - `ServerAliveInterval` / `ServerAliveCountMax` notice a half-open dial. A TCP
///   connection to a peer that vanished keeps accepting writes into the kernel
///   buffer, so without a probe a dead session looks alive forever. `BatchMode`
///   plays no part here: it only suppresses interactive prompts, never keepalive.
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
        // -- TTY pin -----------------------------------------------------------
        "-T".to_string(),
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
        "-o".to_string(),
        "ServerAliveInterval=15".to_string(),
        "-o".to_string(),
        "ServerAliveCountMax=3".to_string(),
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
///
/// `--` sits after every option and before the destination (`TECH.md:71`,
/// `:76`): it ends option parsing, so neither the destination nor the remote
/// command can be re-read as an `ssh.exe` client option. Validation already
/// rejects an option-leading host/user, so this is the second of the two
/// independent barriers, and it additionally closes the vector validation does
/// *not* cover -- a `remote_command` that begins with `-` reaches OpenSSH's
/// argument parser before the remote shell does.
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
    argv.push("--".to_string());
    argv.push(format!("{user}@{host}"));
    argv.push(remote_command.clone());

    argv
}

/// Builds the argv for an interactive ConPTY terminal. Identical hardening and
/// connection options as [`build_ssh_argv`], with `-T` swapped for `-t` so
/// OpenSSH allocates the remote PTY, and with the fixed workspace shell command
/// as the final element after `--`.
pub fn build_ssh_terminal_argv(
    profile: &BackendTransport,
    remote_shell_command: &str,
) -> Vec<String> {
    let mut common = ssh_common_args(profile);
    if common.is_empty() {
        return Vec::new();
    }
    let BackendTransport::Ssh { host, user, .. } = profile else {
        return Vec::new();
    };

    match common.iter().position(|arg| arg == "-T") {
        Some(index) => common[index] = "-t".to_string(),
        None => common.insert(0, "-t".to_string()),
    }

    let mut argv = vec!["ssh".to_string()];
    argv.extend(common);
    argv.push("--".to_string());
    argv.push(format!("{user}@{host}"));
    argv.push(remote_shell_command.to_string());
    argv
}

/// Filters an environment slice to only the whitelisted variables. Anything
/// else is dropped: SSH children must not inherit provider API keys, the
/// secret-broker token, or any other sensitive variable from Zoder's
/// environment.
///
/// The comparison is case-insensitive on purpose. Windows environment names are
/// case-insensitive, so a caller passing `path` means `PATH`; matching the whitelist
/// exactly would silently drop the caller's own value and let
/// [`apply_env_whitelist`]'s host backfill replace it, contradicting that function's
/// "an explicitly passed value is never overwritten" contract. Same ASCII case policy
/// this module's forwarding assertions and `backend.rs`'s environment-name checks
/// already use.
pub fn filter_env_vars(env: &[(String, String)]) -> Vec<(String, String)> {
    env.iter()
        .filter(|(name, _)| {
            SSH_ENV_WHITELIST
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(name))
        })
        .cloned()
        .collect()
}

/// Whether an environment variable name belongs in an SSH child's allowlist.
/// Shared by the `Command`-based spawn sites and the ConPTY terminal launch so
/// the two paths cannot drift.
pub fn is_ssh_env_allowed(name: &str) -> bool {
    SSH_ENV_WHITELIST
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(name))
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

/// Locates the system OpenSSH client by searching `PATH` -- the same list the
/// children are handed verbatim, so this probe and `Command`'s own resolution of
/// the bare `"ssh"` argv[0] share one name basis (the loader's own extra fallbacks
/// are the exception, described below). Returns `None` when `PATH` is absent
/// or empty.
///
/// It only asks whether a file named `ssh.exe` exists, not whether it runs: a
/// zero-byte image passes the probe and fails at spawn with OS error 193, even when
/// a runnable `ssh.exe` sits in the executable's own directory (measured as D5/E3
/// in `docs/evaluation/remote-workspace-manual-verification-2026-12-13.md` section
/// 6). Other non-runnable images fail with their own codes -- not measured here.
/// The name basis does agree: Windows executes a literal `ssh.exe`, so an
/// extensionless `ssh` or an `ssh.com` alongside it never diverts this probe from
/// what `Command` would spawn (same section, D1'/D3/D4).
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
/// It takes the probe's *outcome* instead of calling `find_ssh_executable`
/// itself so the missing-OpenSSH branch is testable without mutating the process
/// `PATH`, which would race with the other tests in the same binary.
///
/// The argument is a `bool`, not a `PathBuf`: all this function needs to know is
/// whether the probe found a client. An injected path was never inspected, so
/// `Option<PathBuf>` promised a validation it did not perform -- `Some(path)`
/// returned `Ok` even for a file that does not exist.
///
/// The resolved path is *not* fed into argv: `argv[0]` stays the bare `"ssh"` so
/// the hardening-argv assertions keep holding and the child resolves the client
/// through its own (whitelisted) `PATH`.
pub fn ssh_precheck(ssh_found: bool) -> Result<(), String> {
    if ssh_found {
        Ok(())
    } else {
        Err(missing_ssh_error())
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
/// 1. The missing local client. Our own pre-check sentinel is unconditional:
///    we write that sentence, so it can only mean the client is missing. The
///    OS-level spellings are gated on a local spawn failure instead of being
///    origin-blind -- see the comment on that rule. Measured on this machine,
///    spawning the bare name `ssh` with no match on `PATH` yields the *English*
///    `program not found` with no `(os error N)` suffix; the localized
///    `系统找不到指定的路径。 (os error 3)` only appears for a nonexistent
///    *absolute* path. Both families are listed because neither alone covers
///    the real cases.
/// 2. Host key before authentication: a real dial that is refused on an unknown
///    host key prints both families of lines on one screen, and the broader
///    `Permission denied` rule would otherwise win.
/// 3. Remote command missing, then the pre-existing timeout / unreachable rules.
pub fn classify_ssh_error(stderr: &str) -> SshError {
    let lower = stderr.to_lowercase();
    // (1) No local OpenSSH client. The sentinel branch stays unconditional: that
    // sentence is ours, produced by `ssh_precheck`, so it can only mean the
    // client is missing.
    if lower.contains("没有 ssh.exe") || lower.contains("openssh 客户端") {
        return SshError::MissingSsh;
    }
    // The OS spellings, by contrast, say only "this program could not be started"
    // and arrive here from three different origins: our two SSH spawn sites, our
    // SFTP spawn site, and everything else -- the tail of a remote child's stderr
    // that `describe_failure` hands us, or an unrelated io error the connect path
    // forwards (the ACP ticket proxy's `无法启动 ACP 票据代理：...`). Without the
    // prefix gate, a user who *has* OpenSSH is told to install it. All three of
    // our real spawn failures carry the prefix (`SSH spawn failed:` in
    // `spawn_ssh` / `SshSupervisor::start_command`, `SFTP spawn failed:` in
    // `SftpChannel::start`), so gating on it loses no intended case.
    if lower.contains("spawn failed")
        && (lower.contains("program not found")
            || lower.contains("找不到指定的路径")
            || lower.contains("找不到指定的文件")
            || lower.contains("找不到指定的模块")
            || lower.contains("os error 2")
            || lower.contains("os error 3")
            || lower.contains("os error 126"))
    {
        return SshError::MissingSsh;
    }
    // (2) Host key verification, ahead of the authentication rules.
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
    // (3) The tunnel worked; the command on the far side does not exist. The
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

/// Cap on what [`SshSupervisor::drain_exit_stderr`] copies out of a dead child's
/// stderr pipe, in the style of `backend::STDERR_TAIL_BYTES` (`backend.rs`).
///
/// 8 KiB comfortably holds every line `ssh.exe` prints when a dial is refused or
/// the remote command does not exist, and the number's only job is to bound a read
/// that would otherwise have no bound. Unlike the sidecar's tail budget this is a
/// head budget: the failure line is the first thing a dying child writes.
pub const EXIT_STDERR_READ_BYTES: usize = 8 * 1024;

/// Reads at most [`EXIT_STDERR_READ_BYTES`] from a child's stderr pipe and consumes
/// the handle. The single implementation behind both drains, so a caller that has a
/// [`SshSupervisor`] and one that only has a raw `Child` cannot diverge in budget or
/// in UTF-8 policy (whole-branch review B3: the probe had no way to read what the
/// child actually said).
///
/// Same precondition as [`SshSupervisor::drain_exit_stderr`]: the child must already
/// have exited or been killed and reaped, or the read parks waiting for bytes.
pub fn drain_child_exit_stderr(pipe: &mut Option<ChildStderr>) -> String {
    let Some(mut pipe) = pipe.take() else {
        return String::new();
    };
    let mut collected: Vec<u8> = Vec::new();
    let mut buf = [0u8; 4096];
    while collected.len() < EXIT_STDERR_READ_BYTES {
        let want = (EXIT_STDERR_READ_BYTES - collected.len()).min(buf.len());
        match pipe.read(&mut buf[..want]) {
            Ok(0) | Err(_) => break,
            Ok(n) => collected.extend_from_slice(&buf[..n]),
        }
    }
    // A pipe cut off mid-sequence loses that one character to the replacement
    // glyph; the classifier keeps matching the ASCII spellings alongside it.
    String::from_utf8_lossy(&collected).into_owned()
}

/// Applies the environment whitelist to an SSH child: nothing from Zoder's own
/// environment reaches the process except the whitelisted names, and a value
/// the caller passed explicitly is never overwritten by the host one. Shared
/// by the backend transport and the SFTP channel so the allowlist cannot drift.
///
/// "Never overwritten" is a Windows-level statement, so the exclusion is
/// case-insensitive (B4). Windows environment names compare case-insensitively:
/// a caller passing `path` means the same variable as the host's `PATH`. Measured on
/// this machine, `std::process::Command` folds env keys case-insensitively on Windows,
/// so the case-exact exclusion did not leave two entries in one block -- it let the
/// host `PATH` **replace the caller's value under the caller's own spelling**, which is
/// the contract inverted outright. No production call site passes a value today
/// (`env` is `&[]` at all four of them), so this is a contract fix plus a footgun
/// removal, not a live defect.
pub fn apply_env_whitelist(command: &mut Command, env: &[(String, String)]) {
    command.env_clear();
    for (name, value) in filter_env_vars(env) {
        command.env(&name, &value);
    }
    for name in SSH_ENV_WHITELIST {
        if let Some(value) = std::env::var_os(name) {
            if !env.iter().any(|(n, _)| n.eq_ignore_ascii_case(name)) {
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
    ssh_precheck(find_ssh_executable().is_some())?;

    let mut command = crate::platform::quiet_command(&argv[0]);
    command.args(&argv[1..]);
    apply_env_whitelist(&mut command, env);

    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    Ok(command)
}

/// The session-arm variant of [`build_ssh_command`]: identical argv, environment
/// and job handling, except that stdin is a real pipe instead of `NUL`.
///
/// The distinction is not cosmetic. `TECH.md` (:42, :97) makes the child's stdin
/// the transport for Zoder's own ACP frames -- the direction every
/// `initialize`, `session/new` and prompt travels in -- so a session child whose
/// stdin is `NUL` can be read from but never written to. The dial probe, the
/// one-shot remote commands and the interactive terminal child keep the null
/// stdin: they send a command line and read a transcript back, and a live stdin
/// there would only be another handle to keep sealed.
///
/// Split by purpose rather than switching `build_ssh_command` itself to
/// `Stdio::piped()`: that function is the shared spawn site of
/// `spawn_ssh`/`spawn_ssh_with_retry` (the probe at `bootstrap.rs`'s
/// `run_remote_ssh_probe`, the terminal at `terminal.rs`), so a global change
/// would silently alter three call sites to satisfy one.
pub fn build_ssh_session_command(
    profile: &BackendTransport,
    env: &[(String, String)],
) -> Result<Command, String> {
    let mut command = build_ssh_command(profile, env)?;
    command.stdin(Stdio::piped());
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
    stdin: Option<ChildStdin>,
    stdout: Option<ChildStdout>,
    stderr: Option<ChildStderr>,
}

impl SshSupervisor {
    pub fn new() -> Self {
        Self {
            child: None,
            job: None,
            tree_managed: false,
            stdin: None,
            stdout: None,
            stderr: None,
        }
    }

    /// Spawns the SSH child from a validated profile, places it in a Job
    /// Object, and stores the pipes. A previous child is terminated first.
    ///
    /// This is the *session* arm, so it builds with
    /// [`build_ssh_session_command`]: the pipes it retains are the ACP protocol
    /// channel, and `take_stdin` must have something real to hand back.
    ///
    /// A successful return means only that `ssh.exe` started. Nothing here waits
    /// for a protocol byte, so a remote that lacks `goose acp` exits 127 moments
    /// later; `bootstrap.rs`'s `reconcile_remote_liveness` is what turns that into
    /// an `error` state.
    pub fn start(
        &mut self,
        profile: &BackendTransport,
        env: &[(String, String)],
    ) -> Result<(), String> {
        match build_ssh_session_command(profile, env) {
            Ok(command) => self.start_command(command),
            Err(error) => {
                // Terminating ahead of the error is not incidental: a profile that
                // cannot produce an argv must still not leave the previous child
                // running, which is what the pre-split `start` guaranteed.
                self.terminate();
                Err(error)
            }
        }
    }

    /// The spawn half of [`SshSupervisor::start`], split out so a caller that has
    /// already assembled the `Command` reuses the job-object and pipe bookkeeping
    /// instead of reimplementing it.
    ///
    /// `pub(crate)` rather than `#[cfg(test)]`, following `backend.rs`'s
    /// `spawn_with_policy` (a production function parameterised for injection, not
    /// a test-only shim): the seam is compiled and linted in the release build too,
    /// so it cannot drift from the path it stands in for, and no code that ships is
    /// ever unique to a test binary. It exists so the liveness tests can supervise
    /// a stand-in for `ssh.exe` — see `bootstrap.rs`'s `tests`.
    pub(crate) fn start_command(&mut self, mut command: Command) -> Result<(), String> {
        self.terminate();

        let mut child = command
            .spawn()
            .map_err(|e| format!("SSH spawn failed: {e}"))?;

        let stdin = child.stdin.take();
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
        self.stdin = stdin;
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

    /// Hands the stdin pipe to the caller: the write half of the ACP channel
    /// (`TECH.md` :42, :97), consumed by `bootstrap.rs`'s
    /// `try_start_ssh_runtime` and thence by the ticket proxy's
    /// `write_child_stdin`. `None` for a child built without a piped stdin, which
    /// is why the session arm builds with [`build_ssh_session_command`].
    pub fn take_stdin(&mut self) -> Option<ChildStdin> {
        self.stdin.take()
    }

    /// Hands the stdout pipe to the caller (T003 will read NDJSON from it).
    pub fn take_stdout(&mut self) -> Option<ChildStdout> {
        self.stdout.take()
    }

    /// Hands the stderr pipe to the caller for diagnostics.
    pub fn take_stderr(&mut self) -> Option<ChildStderr> {
        self.stderr.take()
    }

    /// Retrieves whatever the child left in the retained stderr pipe -- at most
    /// [`EXIT_STDERR_READ_BYTES`] bytes -- and forgets the handle, so a second call
    /// reads nothing rather than poking at a discarded pipe.
    ///
    /// **The caller must already have seen the child exit.** `read` on a pipe waits
    /// for the next byte or for every write handle to close, so calling this on a
    /// child that is still talking parks the caller; once `is_running()` has
    /// returned false the child's own write end is closed and the same loop is
    /// "drain the buffer, then EOF". That is why this is not `read_to_end`, which
    /// has no bound at all.
    ///
    /// Reaching the cap stops the read without appending a truncation marker: the
    /// byte budget is also the size of the field the result lands in, and the reason
    /// a dead child died is in the head of the stream, not the tail.
    pub fn drain_exit_stderr(&mut self) -> String {
        drain_child_exit_stderr(&mut self.stderr)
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
        // Dropping the write end here is what closes the ACP channel's input, so
        // a child that survives the kill still sees EOF instead of hanging on a
        // held-open pipe.
        self.stdin = None;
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

    /// Pins the *shape* of the hardened argv, nothing more: the hardening options must
    /// travel as separate `-o` + `KEY=value` elements, so no glued `-oProxyCommand...`
    /// element may appear, and the `ProxyCommand=none` pair must still be there. The
    /// scan uses `strip_prefix` because argv really does contain a bare `-o` element and
    /// slicing it would panic.
    ///
    /// This is NOT a second defence against hostile input -- it builds argv from a clean
    /// profile, so nothing hostile ever reaches this branch. `build_ssh_argv` sanitises
    /// nothing; see `build_ssh_argv_does_not_sanitise_an_option_leading_user`.
    #[test]
    fn build_ssh_argv_never_carries_an_injected_proxy_command() {
        let argv = build_ssh_argv(&ssh_profile());

        assert!(
            !argv.iter().any(|a| a
                .strip_prefix("-o")
                .is_some_and(|rest| rest.starts_with("ProxyCommand"))),
            "hardening options must reach argv as separate -o + KEY=value pairs, never glued"
        );
        assert!(argv
            .windows(2)
            .any(|w| w[0] == "-o" && w[1] == "ProxyCommand=none"));
    }

    /// Records a residual risk instead of asserting a defence. Fed an option-leading
    /// `user` directly -- bypassing `validate_profile`, which is the ONLY barrier
    /// (`backend.rs`, SSH branch) -- `build_ssh_argv` passes the hostile element through
    /// verbatim, at the start of an argv element. The layer below the validator does not
    /// sanitise, and this test says so out loud so a later refactor does not assume a
    /// backstop here. If this ever turns red, someone added a second defence: check that
    /// it is wanted, then rewrite the case to match (complexity tracking, not a fix).
    #[test]
    fn build_ssh_argv_does_not_sanitise_an_option_leading_user() {
        const HOSTILE: &str = "-oProxyCommand=id>x";

        let mut profile = ssh_profile();
        if let BackendTransport::Ssh { user, .. } = &mut profile {
            *user = HOSTILE.to_string();
        }
        let argv = build_ssh_argv(&profile);

        assert!(
            argv.iter().any(|a| a == &format!("{HOSTILE}@example.com")),
            "argv layer is expected to be un-scrubbing, got {argv:?}"
        );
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
    fn build_ssh_terminal_argv_swaps_tty_flag_and_keeps_hardening() {
        let profile = ssh_profile();
        let command = "cd -- '/srv/o'\\''neil app' && exec \"${SHELL:-/bin/sh}\" -l";
        let argv = build_ssh_terminal_argv(&profile, command);

        assert_eq!(argv[0], "ssh");
        assert_eq!(argv.iter().filter(|a| *a == "-t").count(), 1);
        assert!(!argv.contains(&"-T".to_string()));
        for flag in [
            "BatchMode=yes",
            "StrictHostKeyChecking=yes",
            "ClearAllForwardings=yes",
            "PermitLocalCommand=no",
            "ProxyCommand=none",
            "ProxyJump=none",
            "ConnectTimeout=10",
        ] {
            assert!(argv.contains(&flag.to_string()), "missing {flag}: {argv:?}");
        }
        assert!(argv.windows(2).any(|w| w[0] == "-F" && w[1] == "none"));
        assert!(argv
            .windows(2)
            .any(|w| w[0] == "-i" && w[1] == "/home/deploy/.ssh/id_ed25519"));
        let separator = argv
            .iter()
            .position(|arg| arg == "--")
            .expect("missing -- separator");
        assert_eq!(argv[separator + 1], "deploy@example.com");
        assert_eq!(argv[separator + 2], command);
        assert_eq!(argv.len(), separator + 3);
    }

    #[test]
    fn build_ssh_terminal_argv_non_ssh_profile_returns_empty() {
        assert!(build_ssh_terminal_argv(&BackendTransport::Bundled, "x").is_empty());
        assert!(build_ssh_terminal_argv(
            &BackendTransport::WebSocket {
                url: "wss://example.com/ws".to_string(),
                token_ref: None,
            },
            "x",
        )
        .is_empty());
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

    /// `TECH.md:55-71` lists `-T` and both keepalive options in the argv block, so
    /// they are required by the spec rather than inferred as good practice. They
    /// land in `ssh_common_args`, which the session, dial-probe, terminal and SFTP
    /// chains all build on, so this asserts the shared list once.
    #[test]
    fn ssh_argv_carries_the_tty_pin_and_keepalives_the_spec_lists() {
        let common = ssh_common_args(&ssh_profile());

        assert!(
            common.contains(&"-T".to_string()),
            "no local TTY allocation"
        );
        assert!(common
            .windows(2)
            .any(|w| w[0] == "-o" && w[1] == "ServerAliveInterval=15"));
        assert!(common
            .windows(2)
            .any(|w| w[0] == "-o" && w[1] == "ServerAliveCountMax=3"));
        // Shape pin, matching the spec block: options travel as separate
        // `-o` + `KEY=value` elements, never glued into one argv string.
        assert!(
            !common.iter().any(|a| a
                .strip_prefix("-o")
                .is_some_and(|rest| rest.starts_with("ServerAlive"))),
            "keepalive options must be separate -o pairs, got {common:?}"
        );
    }

    /// The `--` terminator only defends anything if its *position* is right: after
    /// every option, immediately before the destination, with the remote command
    /// last. A `--` that drifts to the end of argv would silently protect nothing.
    #[test]
    fn ssh_argv_option_terminator_ends_options_before_the_destination() {
        let argv = build_ssh_argv(&ssh_profile());

        assert_eq!(
            argv.iter().filter(|a| *a == "--").count(),
            1,
            "exactly one terminator, got {argv:?}"
        );
        let terminator = argv.iter().position(|a| a == "--").expect("missing --");
        let destination = argv
            .iter()
            .position(|a| a == "deploy@example.com")
            .expect("missing destination");
        assert_eq!(
            terminator + 1,
            destination,
            "-- must be last of the options"
        );
        assert_eq!(
            destination + 1,
            argv.len() - 1,
            "the remote command must be the final element"
        );
        // Nothing may sit between the terminator and the destination, and every
        // option must sit before it: that is the whole contract `--` has to keep.
        assert_eq!(
            &argv[terminator..],
            &[
                "--".to_string(),
                "deploy@example.com".to_string(),
                "goose session".to_string()
            ],
            "tail must be exactly terminator, destination, remote command"
        );
    }

    /// R2's "double barrier" made concrete: a `remote_command` that starts with `-`
    /// is what `validate_profile` does NOT reject (it is user-trusted content passed
    /// as one argv element), and without the terminator `ssh.exe` would consume it as
    /// a client option. With the terminator it can only be the remote command.
    #[test]
    fn option_leading_remote_command_stands_after_the_terminator() {
        const HOSTILE: &str = "-oProxyCommand=id>x";

        let mut profile = ssh_profile();
        if let BackendTransport::Ssh {
            ref mut remote_command,
            ..
        } = profile
        {
            *remote_command = HOSTILE.to_string();
        }
        let argv = build_ssh_argv(&profile);

        assert_eq!(argv.last().map(String::as_str), Some(HOSTILE));
        let terminator = argv.iter().position(|a| a == "--").expect("missing --");
        let command_at = argv.len() - 1;
        assert!(
            terminator < command_at,
            "the remote command must be past the terminator, got {argv:?}"
        );
        // Untouched as a single element: no splitting, no quoting, no re-ordering.
        assert_eq!(
            argv.iter().filter(|a| a.as_str() == HOSTILE).count(),
            1,
            "{argv:?}"
        );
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

    // ---- T019a: probing for the local OpenSSH client -----------------------

    /// A scratch directory unique to the calling test, so the parallel harness
    /// cannot make two of them collide. Nothing here touches the process
    /// environment: the probe is driven through a synthetic iterator instead.
    fn probe_root(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("zoder-t019a-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("a fresh temp root");
        root
    }

    /// The module body without its test section, so the scans below cannot match
    /// the literals they look for inside their own assertions.
    fn production_source(source: &str) -> String {
        match source.find("#[cfg(test)]") {
            Some(cut) => source[..cut].to_string(),
            None => source.to_string(),
        }
    }

    /// The body of one function, from its signature to the column-zero brace.
    fn body_of(source: &str, signature: &str) -> String {
        let start = source
            .find(signature)
            .unwrap_or_else(|| panic!("no {signature} in the production source"));
        let rest = &source[start..];
        match rest.find("\n}") {
            Some(end) => rest[..end].to_string(),
            None => rest.to_string(),
        }
    }

    #[test]
    fn ssh_in_path_finds_the_client_and_skips_what_it_cannot_use() {
        let root = probe_root("scan");

        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).expect("bin dir");
        std::fs::write(bin.join("ssh.exe"), b"").expect("empty stand-in client");

        let decoys = root.join("decoys");
        std::fs::create_dir_all(&decoys).expect("decoys dir");
        std::fs::write(decoys.join("ssh.txt"), b"").expect("wrong name");
        std::fs::create_dir_all(decoys.join("ssh.exe")).expect("a directory is not a client");

        let empty = root.join("empty");
        std::fs::create_dir_all(&empty).expect("empty dir");

        // Hit: the component that actually holds ssh.exe, in PATH order.
        assert_eq!(
            ssh_in_path(vec![empty.clone(), decoys.clone(), bin.clone()].into_iter()),
            Some(bin.join("ssh.exe"))
        );

        // Misses: an empty PATH, a directory that is not there, a directory
        // without the client, a name that only looks close, and a relative
        // component (which must not resolve against the working directory).
        assert!(ssh_in_path(std::iter::empty()).is_none());
        assert!(ssh_in_path(vec![root.join("absent")].into_iter()).is_none());
        assert!(ssh_in_path(vec![empty].into_iter()).is_none());
        assert!(ssh_in_path(vec![decoys].into_iter()).is_none());
        assert!(ssh_in_path(vec!["relative-dir".into()].into_iter()).is_none());

        std::fs::remove_dir_all(root).ok();
    }

    /// The probe must never panic on whatever this machine's PATH happens to be,
    /// and if it does answer, the answer must be a real file named ssh.exe
    /// inside one of the PATH components -- not a path it invented.
    #[test]
    fn find_ssh_executable_agrees_with_the_process_path() {
        let probe = find_ssh_executable();
        let Some(path) = probe else { return };

        assert!(path.is_file(), "{path:?} is not a file");
        assert!(
            path.parent().is_some_and(|parent| parent.is_absolute()),
            "{path:?} escaped the PATH components"
        );
        assert_eq!(
            path.file_name()
                .map(|name| name.to_string_lossy().to_ascii_lowercase()),
            Some("ssh.exe".to_string())
        );
    }

    #[test]
    fn missing_ssh_produces_a_distinct_error_type() {
        // FR-008 wants "the client is missing" told apart from every other
        // cause, so the tag must be its own and not a repackaged one.
        let error = classify_ssh_error(&missing_ssh_error());
        assert_eq!(error, SshError::MissingSsh);
        let tag = error.type_tag();
        assert_eq!(tag, "missing_ssh");
        for other in [
            SshError::AuthFailed.type_tag(),
            SshError::HostKeyUnknown.type_tag(),
            SshError::RemoteCommandMissing.type_tag(),
            SshError::ConnectionTimeout.type_tag(),
            SshError::HostUnreachable.type_tag(),
            SshError::Unknown(String::new()).type_tag(),
        ] {
            assert_ne!(tag, other, "missing_ssh must not alias {other}");
        }
    }

    #[test]
    fn precheck_matches_the_classifier_sentinel() {
        // Pins the current wording against the rule that reads it: rewording the
        // sentence without the sentinel would silently fall back to `unknown`.
        let sentence = missing_ssh_error();
        assert!(sentence.contains("没有 ssh.exe"), "{sentence}");
        assert!(sentence.contains("OpenSSH"), "{sentence}");
        assert_eq!(
            classify_ssh_error(&sentence).type_tag(),
            "missing_ssh",
            "{sentence}"
        );

        // NFR-005: the sentence is fixed text. A drive letter or a separator
        // would mean a PATH value had been interpolated into it, and `sanitize_
        // stderr` runs only after classification, so nothing else would catch it.
        assert!(!sentence.contains(';'), "{sentence}");
        assert!(!sentence.contains('\\'), "{sentence}");

        // And it has to survive sanitization whole: it is also rendered straight
        // into the "test connection" panel by `remote_test`.
        assert_eq!(sanitize_stderr(&sentence), sentence);
    }

    #[test]
    fn precheck_gates_both_spawn_aggregation_points() {
        // The injected form of "there is no ssh.exe on PATH". Mutating the real
        // process PATH from a test would race every other test in the binary.
        let error = ssh_precheck(false).expect_err("no client, no command");
        assert_eq!(error, missing_ssh_error());
        assert_eq!(classify_ssh_error(&error).type_tag(), "missing_ssh");

        // The other arm is host-independent now that the argument is a plain
        // "the probe found it": a machine that has OpenSSH -- and one that does
        // not -- both execute this line. It fails if the guard ever starts
        // refusing a client it found, or stops refusing a missing one.
        assert_eq!(ssh_precheck(true), Ok(()));
    }

    /// What this pins, and -- said plainly -- what it cannot pin.
    ///
    /// `build_ssh_command` only *constructs* a `Command`, so the host-independent
    /// property is which of its two outcomes you get: a command whose program is
    /// still the bare name (the probe result must never leak into argv), or the
    /// pre-check sentence -- never an OS-level failure string that would classify
    /// as `unknown`. The cross-check against `find_ssh_executable` pins that the
    /// builder's verdict is the probe's verdict, so an inverted guard reddens on
    /// any host.
    ///
    /// The old name promised "no child is spawned", which is only observed on a
    /// machine without OpenSSH: where `ssh.exe` exists the `Ok` arm runs, and
    /// deleting the `ssh_precheck` line would still pass. That deletion is caught
    /// by `both_builders_probe_before_they_build_a_command` -- a source-order
    /// lock, not a behaviour test, because the process `PATH` cannot be mutated
    /// from one test without racing the rest of the binary.
    #[test]
    fn build_ssh_command_answers_with_a_bare_command_or_the_precheck_sentence() {
        let probe_found = find_ssh_executable().is_some();
        let built = build_ssh_command(&ssh_profile(), &[]);
        assert_eq!(
            built.is_ok(),
            probe_found,
            "the builder must agree with the probe (found={}, err={:?})",
            probe_found,
            built.as_ref().err()
        );

        match built {
            Ok(command) => {
                assert_eq!(command.get_program(), "ssh");
                if let Some(probe) = find_ssh_executable() {
                    assert!(
                        !command.get_args().any(|arg| arg == probe.as_os_str()),
                        "the probed path must not enter argv"
                    );
                }
                let argv: Vec<String> = build_ssh_argv(&ssh_profile());
                assert_eq!(argv[0], "ssh");
            }
            Err(error) => {
                assert_eq!(error, missing_ssh_error(), "{error}");
                assert_eq!(classify_ssh_error(&error).type_tag(), "missing_ssh");
            }
        }

        // The pre-check sits behind the argv guard, so a non-SSH profile still
        // reports its own cause on a machine that has no OpenSSH installed.
        let bundled = build_ssh_command(&BackendTransport::Bundled, &[])
            .expect_err("a bundled profile is not an SSH transport");
        assert!(bundled.contains("not an SSH transport"), "{bundled}");

        // `spawn_ssh` is a thin wrapper over `build_ssh_command`, so the guard
        // propagates through it unchanged and no half-started child can exist.
        assert!(
            body_of(
                &production_source(include_str!("remote_ssh.rs")),
                "pub fn spawn_ssh"
            )
            .contains("build_ssh_command(profile, env)?"),
            "spawn_ssh must go through the guarded builder"
        );
    }

    /// The wiring itself. The behavioural tests cannot construct "no ssh.exe on
    /// PATH" without mutating the process environment, so these assertions are
    /// what stops an aggregation point from quietly dropping the guard, or from
    /// moving it after the `Command` already exists.
    #[test]
    fn both_builders_probe_before_they_build_a_command() {
        let ssh_source = production_source(include_str!("remote_ssh.rs"));
        let fs_source = production_source(include_str!("remote_fs.rs"));

        for (file, body) in [
            (
                "remote_ssh.rs",
                body_of(&ssh_source, "pub fn build_ssh_command"),
            ),
            (
                "remote_fs.rs",
                body_of(&fs_source, "pub fn build_sftp_command"),
            ),
        ] {
            let guard = body
                .find("ssh_precheck(find_ssh_executable().is_some())")
                .unwrap_or_else(|| panic!("{file} does not run the ssh pre-check"));
            let argv_guard = body
                .find("profile is not an SSH transport")
                .unwrap_or_else(|| panic!("{file} lost its argv guard"));
            let command = body
                .find("quiet_command")
                .unwrap_or_else(|| panic!("{file} builds no Command?"));

            assert!(
                argv_guard < guard && guard < command,
                "{file}: the probe must sit after the empty-argv guard and before \
                 quiet_command (argv={argv_guard}, probe={guard}, command={command})"
            );
        }

        // The pure argv builders stay free of the host environment: their tests
        // only feed a profile, and a probe inside them would make the result
        // depend on whether this machine has OpenSSH.
        for (file, body) in [
            (
                "remote_ssh.rs",
                body_of(&ssh_source, "pub fn build_ssh_argv"),
            ),
            (
                "remote_fs.rs",
                body_of(&fs_source, "pub fn build_sftp_argv"),
            ),
        ] {
            assert!(
                !body.contains("ssh_precheck"),
                "{file}: the argv builder must stay host-independent"
            );
        }
    }

    /// AC-014 measured on this machine: a bare program name that PATH cannot
    /// resolve produces the English `program not found`, with no `(os error N)`
    /// suffix -- and Rust does not put the program name in the message. std owns
    /// this text, so pin it: a future Rust that changes it fails here instead of
    /// silently degrading the classification back to `unknown`.
    #[test]
    fn a_bare_unresolvable_program_reports_the_measured_os_string() {
        let error = std::process::Command::new("zoder-t019a-definitely-not-a-real-binary")
            .spawn()
            .expect_err("nothing on PATH may carry this name");
        assert_eq!(
            error.to_string(),
            "program not found",
            "the OS string changed; update the classifier's fallback list"
        );
        assert_eq!(
            classify_ssh_error(&format!("SSH spawn failed: {error}")).type_tag(),
            "missing_ssh"
        );
    }

    /// The OS fallback spellings are origin-blind on their own -- `os error 2`
    /// and `找不到指定的文件` are what any failed `CreateProcess` says, whoever
    /// asked for it. So they only count when a local spawn site put its prefix in
    /// front; everything else must fall through to the rules below, or the banner
    /// tells a user who has OpenSSH to go install it.
    #[test]
    fn the_os_fallbacks_only_fire_for_a_local_spawn_failure() {
        // Forward: two prefix literals standing behind three spawn sites -- `SSH spawn
        // failed:` is shared by `spawn_ssh` and the supervisor's spawn (`start`
        // delegates to `start_command`), `SFTP spawn failed:` belongs to
        // `SftpChannel::start` -- times the gated spellings, all still missing_ssh.
        for (prefix, os_string) in [
            ("SSH spawn failed:", "program not found"),
            ("SSH spawn failed:", "系统找不到指定的文件。 (os error 2)"),
            ("SFTP spawn failed:", "系统找不到指定的路径。 (os error 3)"),
            (
                "SFTP spawn failed:",
                "系统找不到指定的模块。 (os error 126)",
            ),
        ] {
            let text = format!("{prefix} {os_string}");
            assert_eq!(
                classify_ssh_error(&text).type_tag(),
                "missing_ssh",
                "{text}"
            );
        }

        // Reverse: the same strings with no local prefix are somebody else's io
        // error. This is the direction a fix round can silently omit, and the one
        // that actually pins the bug.
        for text in [
            "goose: could not load the toolkit (os error 2)",
            "系统找不到指定的文件。 (os error 2)",
            "系统找不到指定的路径。 (os error 3)",
            "program not found",
        ] {
            assert_ne!(
                classify_ssh_error(text).type_tag(),
                "missing_ssh",
                "an unprefixed OS string blamed OpenSSH: {text}"
            );
            // Nothing else in the table claims them either -- they carry no
            // OpenSSH vocabulary at all, so they stay the sanitized `unknown`.
            assert_eq!(
                classify_ssh_error(text),
                SshError::Unknown(text.to_string()),
                "{text}"
            );
        }

        // The second real false positive: `bootstrap.rs` wraps an
        // `AcpBridge::start_child_stdio` io error in this sentence, and
        // `remote_connect` classifies the result.
        let proxy = "无法启动 ACP 票据代理：系统找不到指定的文件。 (os error 2)";
        assert_ne!(
            classify_ssh_error(proxy).type_tag(),
            "missing_ssh",
            "the ticket proxy must not impersonate a missing OpenSSH"
        );
        assert_eq!(
            classify_ssh_error(proxy),
            SshError::Unknown(proxy.to_string())
        );

        // The two sentinels stay unconditional, and they are what carries the
        // SFTP side: `describe_failure` classifies the child's stderr, which never
        // contains a local `spawn failed`, so a remote `missing ssh.exe` report
        // must still be read as missing_ssh.
        let sentence = missing_ssh_error();
        assert!(!sentence.contains("spawn failed"), "{sentence}");
        assert_eq!(classify_ssh_error(&sentence).type_tag(), "missing_ssh");
    }

    #[test]
    fn host_key_refusal_wins_over_the_authentication_rules() {
        // A real dial that is refused on an unknown key prints both families on
        // one screen; the broader `Permission denied` rule must not steal it.
        let screen = "Host key verification failed.\r\n\
                      deploy@example.com: Permission denied (publickey,password).";
        assert_eq!(classify_ssh_error(screen), SshError::HostKeyUnknown);

        for sample in [
            "Host key verification failed.",
            "No supported authentication methods: no matching host key type. Their offer: ssh-rsa",
            "Host key for [10.0.0.2]:22 not found in /home/deploy/.ssh/known_hosts",
            "The server host key is not in known_hosts on this client",
            "IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!\n\
             possible man-in-the-middle attack",
        ] {
            assert_eq!(
                classify_ssh_error(sample).type_tag(),
                "host_key_unknown",
                "{sample}"
            );
        }
    }

    #[test]
    fn an_open_key_file_is_an_authentication_problem_not_a_new_tag() {
        // Real text: `Bad permissions.` / `UNPROTECTED PRIVATE KEY FILE!`. Kept
        // under `auth_failed` because the user action is the same as for every
        // other key problem; a separate tag would need a different UI sentence
        // to earn its place, and T019c has only the four FR-008 labels.
        let sample = "WARNING: UNPROTECTED PRIVATE KEY FILE!\nBad permissions.";
        assert_eq!(classify_ssh_error(sample), SshError::AuthFailed);
    }

    #[test]
    fn a_missing_remote_command_is_its_own_cause() {
        // The remote shell's locale is not ours to choose, so the Chinese
        // spelling of "command not found" is as load-bearing as the English one.
        for sample in [
            "bash: 行 1: goose: 未找到命令",
            "goose: command not found",
            "'goose' is not recognized as an internal or external command",
        ] {
            assert_eq!(
                classify_ssh_error(sample).type_tag(),
                "remote_command_missing",
                "{sample}"
            );
        }
    }

    #[test]
    fn the_pre_existing_rules_keep_their_precedence() {
        // Nothing added in T019a may swallow the four causes T011 already told
        // apart, so they are re-pinned here against the new rules.
        assert_eq!(
            classify_ssh_error("deploy@example.com: Permission denied (publickey).").type_tag(),
            "auth_failed"
        );
        // B2 fixture-shape completion: the line above is a paraphrase. The string a real
        // dial writes names both mechanisms inside the parentheses, and that is the line
        // `sanitize_stderr` deletes whole -- kept here so the classifier is pinned against
        // the shape it actually meets, not only the safe one.
        assert_eq!(
            classify_ssh_error("deploy@example.com: Permission denied (publickey,password).\r\n")
                .type_tag(),
            "auth_failed",
            "the real (publickey,password) shape must classify like the paraphrase"
        );
        assert_eq!(
            classify_ssh_error("ssh: connect to host example.com port 22: Connection timed out")
                .type_tag(),
            "timeout"
        );
        assert_eq!(
            classify_ssh_error("ssh: connect to host 10.0.0.1: No route to host").type_tag(),
            "unreachable"
        );
        assert_eq!(
            classify_ssh_error("Connection refused").type_tag(),
            "unreachable"
        );
        assert_eq!(
            classify_ssh_error("subsystem request failed on channel 0").type_tag(),
            "unknown"
        );

        // The three pre-existing spellings that had no negative check against the
        // T019a rules. Each is the only pattern its own rule can see, so a new
        // block swallowing one of them reddens here rather than silently relying
        // on the older per-pattern tests.
        assert_eq!(
            classify_ssh_error("debug1: Offering publickey: ssh-ed25519 SHA256:AAAA").type_tag(),
            "auth_failed",
            "publickey on its own is still an authentication problem"
        );
        assert_eq!(
            classify_ssh_error(
                "Unable to negotiate with 10.0.0.1 port 22: no mutual authentication method"
            )
            .type_tag(),
            "auth_failed"
        );
        assert_eq!(
            classify_ssh_error("Connection timeout while dialing 10.0.0.1").type_tag(),
            "timeout"
        );
    }

    // ---- T019b: the stderr a dead child left in the retained pipe ----------

    /// Bounded poll, in the shape `backend.rs` and `bootstrap.rs` already use for
    /// real children: a premise that never becomes true must redden the test, not
    /// hang the suite.
    #[cfg(windows)]
    fn wait_until(mut condition: impl FnMut() -> bool) -> bool {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            if condition() {
                return true;
            }
            if std::time::Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    /// A supervisor wrapped around a real child playing the part of `ssh.exe`: it
    /// copies `ssh-stderr.txt` from `dir` onto its own stderr and exits 127, which is
    /// the observable shape of a remote that has no `goose acp`.
    ///
    /// `type` is used where `echo` would be shorter, and that is the whole trick:
    /// cmd.exe renders `echo` through the console's OEM codepage — GBK on this host —
    /// so the UTF-8 bytes a real WSL `bash` wrote arrive as mojibake, and the test
    /// would assert on a string no host ever emitted. `type` copies the file verbatim.
    /// The file name is relative and space-free because Rust's cmd.exe argument
    /// handling mangles inner quotes around an absolute temp path.
    #[cfg(windows)]
    fn supervisor_of_a_dead_child(dir: &std::path::Path) -> SshSupervisor {
        let mut command = crate::platform::quiet_command("cmd.exe");
        command
            .current_dir(dir)
            .args(["/C", "type ssh-stderr.txt 1>&2 & exit 127"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut supervisor = SshSupervisor::new();
        supervisor
            .start_command(command)
            .expect("the ssh.exe stand-in must start");
        supervisor
    }

    /// The claim the whole shard rests on: nobody had claimed the stderr pipe, so the
    /// supervisor still holds it, and an exited child's real bytes come back out.
    /// Without this, `remote_connect`'s success leaves the failure text unreadable.
    #[cfg(windows)]
    #[test]
    fn drain_exit_stderr_returns_the_real_missing_client_line() {
        // Captured on a live WSL2 host. Verbatim on purpose: an idealised English
        // paraphrase would pin a string the classifier happens to know instead of
        // the one users hit.
        const REAL: &str = "bash: 行 1: goose: 未找到命令\n";
        let root = probe_root("drain-real-line");
        std::fs::write(root.join("ssh-stderr.txt"), REAL).expect("payload must be written");
        let mut supervisor = supervisor_of_a_dead_child(&root);

        assert!(supervisor.pid().is_some(), "the stand-in must have a pid");
        assert!(
            supervisor.tree_managed(),
            "an unmanaged child would outlive the supervisor's drop"
        );
        assert!(
            wait_until(|| !supervisor.is_running()),
            "the ssh.exe stand-in never exited"
        );

        let drained = supervisor.drain_exit_stderr();
        assert!(
            drained.contains("bash: 行 1: goose: 未找到命令"),
            "the real-machine line did not survive the pipe: {drained:?}"
        );
        // The end of the chain T019a built: the drained text, not a paraphrase, is
        // what has to reach the `remote_command_missing` tag.
        assert_eq!(
            classify_ssh_error(&drained).type_tag(),
            "remote_command_missing",
            "{drained:?}"
        );

        // The handle is taken, so a second call reads a discarded pipe and says
        // nothing, instead of poking at a descriptor the child closed long ago.
        assert_eq!(supervisor.drain_exit_stderr(), "");

        std::fs::remove_dir_all(root).ok();
    }

    /// B3: the two drains are one implementation. The byte budget and the UTF-8 policy
    /// live in `drain_child_exit_stderr` alone; if the supervisor grew a second copy, the
    /// connect path and the probe could report different amounts of the same child's
    /// stderr, and the cap test above would only cover one of them.
    #[test]
    fn the_two_stderr_drains_share_one_implementation() {
        // `production_source` stops at the first `#[cfg(test)]` in the file, which sits in
        // a doc comment above both drains, so the module marker is the stop that works.
        let whole = include_str!("remote_ssh.rs").replace("\r\n", "\n");
        let source = &whole[..whole
            .find("#[cfg(test)]\nmod tests")
            .expect("no test module to stop at")];

        let shared = body_of(source, "pub fn drain_child_exit_stderr(");
        assert!(
            shared.contains("EXIT_STDERR_READ_BYTES"),
            "the shared drain no longer owns the byte budget"
        );

        let supervisor = body_of(source, "pub fn drain_exit_stderr(&mut self) -> String {");
        let supervisor = supervisor.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(
            supervisor.contains("drain_child_exit_stderr(&mut self.stderr)"),
            "SshSupervisor::drain_exit_stderr is no longer a thin delegation: {supervisor}"
        );
        for copied in [
            "EXIT_STDERR_READ_BYTES",
            "from_utf8_lossy",
            "read(&mut buf",
            "let mut collected",
        ] {
            assert!(
                !supervisor.contains(copied),
                "the supervisor keeps its own copy of the drain ({copied:?}): {supervisor}"
            );
        }
    }

    /// The read is bounded by the loop, not by the kernel: a child still writing has
    /// to be cut off at the cap rather than drained without end.
    #[cfg(windows)]
    #[test]
    fn drain_exit_stderr_stops_at_the_cap() {
        let root = probe_root("drain-cap");
        // Far past both the cap and the OS pipe buffer, so the child cannot have
        // written all of it before the reader stops; the bound under test is ours.
        let payload = "goose: could not start the toolkit: no such file\n".repeat(700);
        std::fs::write(root.join("ssh-stderr.txt"), &payload).expect("payload must be written");
        let mut supervisor = supervisor_of_a_dead_child(&root);

        // The exit is deliberately not awaited here. A payload larger than the pipe
        // buffer keeps `type` blocked until someone drains it, so waiting for the
        // child to exit first would hang the test rather than the product. The cap is
        // what makes this read return, which is the property under test; the explicit
        // bound below turns a wrong answer into a failure instead of a freeze.
        let started = std::time::Instant::now();
        let drained = supervisor.drain_exit_stderr();
        let elapsed = started.elapsed();

        assert_eq!(
            drained.len(),
            EXIT_STDERR_READ_BYTES,
            "the read ran past its cap ({} bytes)",
            drained.len()
        );
        assert!(
            elapsed < Duration::from_secs(5),
            "the bounded read took {elapsed:?}"
        );
        // It is still the head of the stream, where the reason for the failure is.
        assert!(
            drained.starts_with("goose: could not start the toolkit"),
            "{drained}"
        );

        // The stand-in may still be blocked on its write end; stopping the supervisor
        // kills it and closes the job, so nothing outlives the test.
        supervisor.stop();
        std::fs::remove_dir_all(root).ok();
    }

    /// The other half of the session-stdin fix, and the half a shape lock cannot
    /// reach: the handle `take_stdin` gives out must be the *child's* stdin, so a
    /// byte written to it comes back on stdout. `acp_bridge.rs`'s
    /// `answers_the_handshake_and_pumps_a_line_each_way` proves the bridge pumps a
    /// line each way through a real `ChildStdin`; this proves the SSH supervisor can
    /// supply one.
    ///
    /// Not gated on `#[cfg(windows)]` (B5): this is the only behavioral assertion of
    /// its kind, and P0 of the whole-branch review was exactly "the pipe is not wired
    /// up at all", which a source-shape lock cannot catch. Only the stand-in argv is
    /// platform-specific -- no test on any machine dials a host.
    #[test]
    fn take_stdin_reaches_the_child_and_the_answer_comes_back() {
        use std::io::{BufRead, Write};

        // Windows: `set /p` blocks reading one line from stdin, `echo(!line!` writes it
        // back. POSIX: `read` + `echo`, the same one-line round trip.
        let mut command = if cfg!(windows) {
            let mut command = crate::platform::quiet_command("cmd.exe");
            command.args(["/v:on", "/d", "/c", "set /p line=& echo(!line!"]);
            command
        } else {
            let mut command = crate::platform::quiet_command("/bin/sh");
            command.args(["-c", "read line; echo \"$line\""]);
            command
        };
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut supervisor = SshSupervisor::new();
        supervisor
            .start_command(command)
            .expect("the ssh.exe stand-in must start");

        let mut stdin = supervisor
            .take_stdin()
            .expect("a child with a piped stdin must retain the handle for the bridge");
        let stdout = supervisor
            .take_stdout()
            .expect("a child with a piped stdout must retain the handle for the bridge");

        // The read lives in a thread so a child that never answers fails the test
        // instead of parking the whole suite on a pipe nobody writes to.
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut line = String::new();
            let mut reader = std::io::BufReader::new(stdout);
            let read = reader.read_line(&mut line);
            let _ = tx.send((read.is_ok(), line));
        });

        stdin
            .write_all(b"{\"jsonrpc\":\"2.0\"}\n")
            .and_then(|()| stdin.flush())
            .expect("the ACP frame must be writable to the child's stdin");

        let (read_ok, echoed) = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("the child never echoed the frame back on stdout");
        assert!(read_ok, "stdout reached EOF before a whole line");
        assert_eq!(echoed.trim(), "{\"jsonrpc\":\"2.0\"}", "{echoed:?}");

        // The handle moved out, so a second caller gets nothing -- which is what
        // keeps a second writer off the same protocol channel.
        assert!(supervisor.take_stdin().is_none());

        supervisor.stop();
    }

    /// The split itself, locked from source: round R1/R2 of the whole-branch review
    /// found the session child started with `Stdio::null()` while
    /// `ChildStdioPipes` demanded a `ChildStdin`, so every client->agent frame went
    /// to a pipe that ended at nothing. No test on this machine can dial a real
    /// `ssh.exe`, so the shape of the two builders is what can be pinned here -- and
    /// it is pinned *by purpose*, because `build_ssh_command` is also the dial probe
    /// (`bootstrap.rs`) and the interactive terminal (`terminal.rs`) spawn site.
    #[test]
    fn the_session_builder_pipes_stdin_and_the_dial_builder_nulls_it() {
        let source = production_source(include_str!("remote_ssh.rs"));
        let session = body_of(&source, "pub fn build_ssh_session_command");
        let dial = body_of(&source, "pub fn build_ssh_command");
        let start = body_of(&source, "pub fn start(");
        // `production_source` stops at the first `#[cfg(test)]` in the file, and one
        // sits inside `start_command`'s own doc comment, so the pipe bookkeeping
        // below it has to be reached through the module marker instead.
        let whole = include_str!("remote_ssh.rs").replace("\r\n", "\n");
        let before_tests = &whole[..whole
            .find("#[cfg(test)]\nmod tests")
            .expect("no test module to stop at")];
        let spawn = body_of(before_tests, "fn start_command");

        assert!(
            session.contains(".stdin(Stdio::piped())"),
            "the session arm must hand ssh.exe a real stdin pipe, or the bridge \
             writes ACP frames nowhere: {session}"
        );
        assert!(
            !session.contains("Stdio::null()"),
            "the session builder went back to a null stdin: {session}"
        );
        assert!(
            dial.contains(".stdin(Stdio::null())"),
            "the shared dial builder lost its null stdin; the probe and the terminal \
             are supposed to keep it: {dial}"
        );
        // Going through `build_ssh_command` keeps the environment whitelist and the
        // OpenSSH pre-check; re-implementing the body would silently drop them.
        assert!(
            session.contains("build_ssh_command(profile, env)?"),
            "the session builder must inherit the dial builder's guards"
        );
        assert!(
            start.contains("build_ssh_session_command(profile, env)"),
            "SshSupervisor::start builds the dial argv, so the session has no stdin \
            to hand the bridge: {start}"
        );
        assert!(
            spawn.contains("child.stdin.take()"),
            "the supervisor spawns a child whose stdin it never retains"
        );
    }

    /// The seam `bootstrap.rs`'s liveness tests use must not lose the prefix T019a's
    /// classifier gates on, or a missing client starts classifying as someone else's
    /// problem. Spawn failure text is produced in exactly one place now.
    #[test]
    fn the_spawn_seam_keeps_the_prefix_the_classifier_gates_on() {
        let mut command = crate::platform::quiet_command("zoder-no-such-program-t019b");
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut supervisor = SshSupervisor::new();

        let error = supervisor
            .start_command(command)
            .expect_err("a program that does not exist cannot start");

        assert!(
            error.starts_with("SSH spawn failed: "),
            "the OS error escaped without the local prefix: {error}"
        );
        assert_eq!(
            classify_ssh_error("SSH spawn failed: program not found").type_tag(),
            "missing_ssh",
            "the prefixed form must still classify as a missing client"
        );
    }

    /// A8 guard: the SSH child env must keep the two Windows names the product
    /// default client needs. Measured on this machine in T020a against
    /// `C:\Windows\System32\OpenSSH\ssh.exe` (9.5p2) through
    /// `apply_env_whitelist` + the hardened argv:
    ///
    /// - without `PROGRAMDATA` the child exits 255 **with zero stderr bytes** --
    ///   not even a category to classify, so `remote_connect` reports a bodyless
    ///   failure that reads as "ssh.exe is broken";
    /// - without `SystemRoot` it reaches the resolver and dies at
    ///   `ssh: Could not resolve hostname <anything>`, which reads as a DNS problem
    ///   on a host that is plainly reachable.
    ///
    /// Asserted through `apply_env_whitelist` rather than against the constant, so
    /// an edit that keeps the list but stops re-injecting from the parent also
    /// fails here. Scoped to "if the parent has it, the child gets it" so it stays
    /// honest on a machine whose environment lacks the name.
    #[cfg(windows)]
    #[test]
    fn ssh_child_env_keeps_the_names_windows_openssh_needs() {
        let mut command = Command::new("ssh");
        apply_env_whitelist(&mut command, &[]);
        let forwarded: Vec<String> = command
            .get_envs()
            .map(|(name, _)| name.to_string_lossy().into_owned())
            .collect();

        for name in ["PROGRAMDATA", "SystemRoot"] {
            if std::env::var_os(name).is_none() {
                continue;
            }
            assert!(
                forwarded.iter().any(|kept| kept.eq_ignore_ascii_case(name)),
                "the SSH child env dropped {name}; it holds {forwarded:?}. On the \
                 System32 client that is a silent exit 255 (no PROGRAMDATA) or a \
                 bogus resolve failure (no SystemRoot) -- see SSH_ENV_WHITELIST."
            );
        }
    }

    /// B4: "a value the caller passed explicitly is never overwritten by the host one"
    /// is a Windows-level statement, because Windows environment names compare
    /// case-insensitively. With case-exact comparisons a caller passing `path` was
    /// dropped by `filter_env_vars` *and* had the host `PATH` backfilled over it.
    /// Measured under the break: `Command` folds env keys case-insensitively on Windows,
    /// so the child ends up with a single `path` entry carrying the **host** value -- the
    /// caller's value gone, not merely duplicated.
    #[test]
    fn caller_env_wins_over_the_host_regardless_of_case() {
        let host_path = std::env::var_os("PATH").expect("this machine has a PATH");
        let caller = format!("{}-caller-won", host_path.to_string_lossy());
        let env = vec![("path".to_string(), caller.clone())];

        // The lower-cased whitelisted name is the caller's, not garbage to be dropped.
        let filtered = filter_env_vars(&env);
        assert_eq!(filtered, vec![("path".to_string(), caller.clone())]);

        let mut command = Command::new("ssh");
        apply_env_whitelist(&mut command, &env);
        let path_entries: Vec<(String, String)> = command
            .get_envs()
            .filter(|(name, _)| name.to_string_lossy().eq_ignore_ascii_case("PATH"))
            .map(|(name, value)| {
                (
                    name.to_string_lossy().into_owned(),
                    value
                        .map(|v| v.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                )
            })
            .collect();

        assert_eq!(
            path_entries.len(),
            1,
            "the block carries more than one PATH-shaped entry: {path_entries:?}"
        );
        assert_eq!(
            path_entries[0],
            ("path".to_string(), caller.clone()),
            "the host PATH replaced the caller's value or replaced its spelling"
        );
    }

    /// The other half of the A8 fix: widening the list must not quietly become
    /// "inherit everything". A secret-shaped name is still dropped, a name the
    /// caller passed still keeps the caller's value instead of the host's, and
    /// anything outside the whitelist never reaches the child at all.
    #[test]
    fn widened_env_whitelist_still_drops_everything_else() {
        let env = vec![
            ("PROGRAMDATA".to_string(), "C:\\caller-wins".to_string()),
            ("ZODER_SECRET_BROKER_TOKEN".to_string(), "tok".to_string()),
            ("SSH_AUTH_SOCK".to_string(), "/x/y/S.x".to_string()),
        ];
        let mut command = Command::new("ssh");
        apply_env_whitelist(&mut command, &env);
        let kept: Vec<(String, String)> = command
            .get_envs()
            .map(|(name, value)| {
                (
                    name.to_string_lossy().into_owned(),
                    value
                        .map(|v| v.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                )
            })
            .collect();

        assert!(
            !kept.iter().any(|(name, _)| name.starts_with("ZODER_")),
            "a ZODER_* name reached the SSH child: {kept:?}"
        );
        assert!(
            !kept.iter().any(|(name, _)| name == "SSH_AUTH_SOCK"),
            "SSH_AUTH_SOCK is not whitelisted and must not be forwarded: {kept:?}"
        );
        assert!(
            kept.iter()
                .any(|(name, value)| name.eq_ignore_ascii_case("PROGRAMDATA")
                    && value == "C:\\caller-wins"),
            "the caller's own value must survive the host re-injection: {kept:?}"
        );
    }
}
