//! Backend profiles, their versioned `backends.json` storage, and the stdio
//! process supervisor.
//!
//! Storage callers pass the app data root (`crate::data_root()?`), so the file
//! lands next to the other Zoder stores in `%LOCALAPPDATA%\Zoder`. The process
//! layer spawns an external ACP backend from an argv array with a whitelisted
//! environment and keeps it in a job object; the ACP pump is EB T004 and the
//! credential broker is EB T019.
//!
//! EB T007 added the profile validation and persistence helpers plus the Tauri
//! commands in `bootstrap.rs`. EB T008 (startup flow) and EB T009 (switching) now
//! call the process layer: `spawn_with_retry`, `StdioSupervisor` and `is_cancelled`
//! start external backends and recognize a cancel. What remains test-only
//! (`stderr_tail`, `pid`, `tree_managed`, `spawn_with_policy`'s injected policy)
//! keeps the file-wide allow instead of per-item attributes.
#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::fs;
use std::io;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use url::Url;

pub const BACKENDS_FILE: &str = "backends.json";
pub const BACKENDS_VERSION: u32 = 1;
/// The bundled goose sidecar keeps its existing start path.
pub const BUNDLED_ID: &str = "bundled";
/// Anything larger is treated as corrupt instead of parsed.
pub const MAX_BYTES: usize = 64 * 1024;
const CORRUPT_PREFIX: &str = "backends.corrupt-";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BackendTransport {
    Bundled,
    Stdio {
        command: String,
        args: Vec<String>,
        cwd: String,
        env_names: Vec<String>,
    },
    WebSocket {
        url: String,
        token_ref: Option<String>,
    },
    Ssh {
        host: String,
        user: String,
        port: u16,
        identity_file: Option<String>,
        remote_command: String,
        remote_workspace: String,
        connect_timeout_ms: u64,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendProfile {
    pub id: String,
    pub name: String,
    pub transport: BackendTransport,
    pub trusted_hash: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendsFile {
    pub version: u32,
    pub active_id: String,
    pub profiles: Vec<BackendProfile>,
}

impl Default for BackendsFile {
    fn default() -> Self {
        Self {
            version: BACKENDS_VERSION,
            active_id: BUNDLED_ID.to_string(),
            profiles: Vec::new(),
        }
    }
}

pub fn backends_path(root: &Path) -> PathBuf {
    root.join(BACKENDS_FILE)
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// A corrupt file must never be silently overwritten, but a failed backup must
/// not stop the app from falling back to the bundled backend either.
fn backup_corrupt(path: &Path) {
    let backup = path.with_file_name(format!("{CORRUPT_PREFIX}{}.json", now_secs()));
    let renamed = fs::rename(path, &backup).is_ok();
    if !renamed {
        // An open handle can block the rename; keep a copy and drop the original.
        if fs::copy(path, &backup).is_ok() {
            let _ = fs::remove_file(path);
        } else {
            crate::log_warn!("backend", "failed to back up corrupt {}", path.display());
            return;
        }
    }
    crate::log_warn!(
        "backend",
        "corrupt {} backed up to {}",
        path.display(),
        backup.display()
    );
}

pub fn load(root: &Path) -> Result<BackendsFile, String> {
    load_file(&backends_path(root))
}

/// `fs::read` pre-allocates the whole file, so the cap has to be enforced from
/// metadata before the read: a post-read length check alone would not bound the
/// allocation.
fn exceeds_cap(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|metadata| metadata.len() > MAX_BYTES as u64)
}

fn load_file(path: &Path) -> Result<BackendsFile, String> {
    let corrupt = |reason: &str| {
        crate::log_warn!(
            "backend",
            "{} {reason}; using the bundled backend",
            path.display()
        );
        backup_corrupt(path);
        BackendsFile::default()
    };
    if exceeds_cap(path) {
        return Ok(corrupt("exceeds 64 KiB"));
    }
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(BackendsFile::default()),
        Err(error) => return Err(format!("无法读取后端配置：{error}")),
    };
    // Belt and braces: the file may have grown between `metadata` and `read`.
    if bytes.len() > MAX_BYTES {
        return Ok(corrupt("exceeds 64 KiB"));
    }
    match serde_json::from_slice::<BackendsFile>(&bytes) {
        Ok(file) if file.version == BACKENDS_VERSION => Ok(file),
        Ok(file) => Ok(corrupt(&format!(
            "has unsupported version {}",
            file.version
        ))),
        Err(_) => Ok(corrupt("is not valid JSON")),
    }
}

pub fn save(root: &Path, file: &BackendsFile) -> Result<(), String> {
    let path = backends_path(root);
    let bytes =
        serde_json::to_vec_pretty(file).map_err(|error| format!("无法序列化后端配置：{error}"))?;
    // Writing a file the loader would immediately quarantine is never useful.
    if bytes.len() > MAX_BYTES {
        return Err("后端配置超过 64 KiB 上限".to_string());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建数据目录：{error}"))?;
    }
    crate::fsutil::atomic_write(&path, &bytes).map_err(|error| format!("无法写入后端配置：{error}"))
}

/// The only variables a stdio backend inherits from Zoder itself. Anything else
/// (`ZODER_*`, goose's secret key, provider API keys) is dropped by `env_clear`;
/// a backend that needs more gets it through its profile's `env_names`, with the
/// values coming from the credential broker rather than from this file.
const ENV_ALLOWLIST: [&str; 10] = [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "ComSpec",
    "USERPROFILE",
    "HOME",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
];

/// Total start attempts, including the first one.
pub const SPAWN_ATTEMPTS: usize = 3;
/// Wait before attempt 2 and attempt 3.
pub const SPAWN_BACKOFF_MS: [u64; 2] = [300, 600];
/// How much stderr a supervisor keeps for diagnostics.
pub const STDERR_TAIL_BYTES: usize = 64 * 1024;
/// Returned when the user cancelled instead of the backend failing.
pub const SPAWN_CANCELLED: &str = "backend start cancelled";

/// True when `error` reports a user cancel rather than a real failure, so the
/// caller can stay silent instead of showing a diagnosis.
pub fn is_cancelled(error: &str) -> bool {
    error == SPAWN_CANCELLED
}

/// TECH.md:48 -- the `user` charset. This is not tidiness: `remote_ssh.rs` rebuilds
/// the destination as `{user}@{host}`, so a `user` carrying `@` moves OpenSSH's own
/// split point away from the field boundary we hashed and showed the user (FR-012).
fn valid_ssh_user(user: &str) -> bool {
    !user.is_empty()
        && user.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
}

/// TECH.md:48 -- `host` is a DNS name or an IPv4/IPv6 literal, nothing else. Brackets
/// and `%zone` suffixes are refused: ssh takes a bare literal here.
fn valid_ssh_host(host: &str) -> bool {
    if host.parse::<std::net::Ipv4Addr>().is_ok() || host.parse::<std::net::Ipv6Addr>().is_ok() {
        return true;
    }
    valid_dns_name(host)
}

fn valid_dns_name(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    let name = host.strip_suffix('.').unwrap_or(host);
    !name.is_empty()
        && name.split('.').all(|label| {
            let bytes = label.as_bytes();
            !bytes.is_empty()
                && bytes.len() <= 63
                && bytes
                    .iter()
                    .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
                && bytes.first().is_some_and(u8::is_ascii_alphanumeric)
                && bytes.last().is_some_and(u8::is_ascii_alphanumeric)
        })
}

fn contains_control_char(value: &str) -> bool {
    value.chars().any(|character| character.is_control())
}

/// The environment-name rule the spawner, the profile validation and the
/// credential commands all share: non-empty, no `=`, no NUL.
pub(crate) fn valid_env_name(name: &str) -> bool {
    !name.is_empty() && !name.contains('=') && !name.contains('\0')
}

fn check_env_name(profile: &BackendProfile, name: &str) -> Result<(), String> {
    if !valid_env_name(name) {
        return Err(format!(
            "backend {} has an invalid environment variable name {name:?}",
            profile.id
        ));
    }
    Ok(())
}

/// A profile id ends up in credential names (`zoder.backend.<id>.env.<name>`) and
/// in every event payload, so the window is deliberately narrow: lowercase
/// letters, digits, `.`, `_`, `-`, at most 64 characters.
const MAX_ID_CHARS: usize = 64;
const MAX_NAME_CHARS: usize = 64;
/// A credential *reference* is a name, not the secret, so only the length window
/// and the character class can be checked.
const MAX_TOKEN_REF_CHARS: usize = 128;
/// `acp_bridge` owns the dial-time policy; these are the query keys it refuses to
/// dial (EB T004/T005). A profile carrying one is rejected here rather than
/// displayed without it.
const TOKEN_QUERY_KEYS: [&str; 3] = ["token", "access_token", "secret"];
/// The hosts `acp_bridge` accepts for a plaintext `ws://` upstream.
const LOOPBACK_HOSTS: [&str; 3] = ["127.0.0.1", "localhost", "::1"];

/// The id rule the profile validation and the credential commands share: it ends
/// up in credential account names, so it must be stable and separator-free.
pub(crate) fn valid_profile_id(id: &str) -> bool {
    let mut characters = id.chars();
    let Some(first) = characters.next() else {
        return false;
    };
    if !first.is_ascii_lowercase() && !first.is_ascii_digit() {
        return false;
    }
    id.chars().count() <= MAX_ID_CHARS
        && characters.all(|character| {
            character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || matches!(character, '.' | '_' | '-')
        })
}

fn valid_token_ref(reference: &str) -> bool {
    !reference.is_empty()
        && reference.chars().count() <= MAX_TOKEN_REF_CHARS
        && reference.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | ':' | '-')
        })
}

fn is_token_query_key(key: &str) -> bool {
    TOKEN_QUERY_KEYS
        .iter()
        .any(|forbidden| key.eq_ignore_ascii_case(forbidden))
}

/// Every reason a profile may not be saved, as user-facing sentences (the UI
/// renders them verbatim in the confirmation dialog). Empty means valid.
///
/// Messages never echo a value that could be a secret: a pasted token in
/// `token_ref` or a token in the URL query is reported without the value itself.
pub fn validate_profile(profile: &BackendProfile) -> Vec<String> {
    let mut problems = Vec::new();

    if !valid_profile_id(&profile.id) {
        problems.push(format!(
            "后端 id 只能使用小写字母、数字、点、下划线和连字符，以字母或数字开头，不超过 {MAX_ID_CHARS} 个字符"
        ));
    } else if profile.id == BUNDLED_ID {
        problems.push(format!(
            "「{BUNDLED_ID}」是内置后端的保留 id，不能用作自定义后端"
        ));
    }

    if profile.name.trim().is_empty() {
        problems.push("后端名称不能为空".to_string());
    } else {
        if profile.name.chars().count() > MAX_NAME_CHARS {
            problems.push(format!("后端名称不能超过 {MAX_NAME_CHARS} 个字符"));
        }
        if contains_control_char(&profile.name) {
            problems.push("后端名称包含控制字符".to_string());
        }
    }

    match &profile.transport {
        BackendTransport::Bundled => {}
        BackendTransport::Stdio {
            command,
            args,
            cwd,
            env_names,
        } => {
            if command.trim().is_empty() {
                problems.push("stdio 后端的命令不能为空".to_string());
            }
            if contains_control_char(command) {
                problems.push("stdio 后端的命令包含控制字符".to_string());
            }
            for (index, argument) in args.iter().enumerate() {
                if contains_control_char(argument) {
                    problems.push(format!("stdio 后端的第 {} 个参数包含控制字符", index + 1));
                }
            }
            if contains_control_char(cwd) {
                problems.push("stdio 后端的工作目录包含控制字符".to_string());
            }
            for name in env_names {
                // Reuse the process layer's rule so a profile cannot be saved
                // with an environment name the spawner would reject.
                if check_env_name(profile, name).is_err() {
                    problems.push(format!(
                        "环境变量名 {name:?} 不合法：不能为空，也不能包含 = 或 NUL"
                    ));
                }
            }
        }
        BackendTransport::WebSocket { url, token_ref } => {
            match Url::parse(url) {
                Ok(parsed) => {
                    match parsed.scheme() {
                        "ws" | "wss" => {}
                        scheme => problems.push(format!(
                            "WebSocket 后端只支持 ws:// 或 wss://，当前是 {scheme}://"
                        )),
                    }
                    if !parsed.username().is_empty() || parsed.password().is_some() {
                        problems.push("WebSocket URL 不能包含用户名或密码".to_string());
                    }
                    if parsed.fragment().is_some() {
                        problems.push("WebSocket URL 不能包含片段（#）".to_string());
                    }
                    let host = parsed
                        .host_str()
                        .map(|host| host.trim_start_matches('[').trim_end_matches(']'))
                        .filter(|host| !host.is_empty());
                    if host.is_none() {
                        problems.push("WebSocket URL 缺少主机名".to_string());
                    }
                    if parsed
                        .query_pairs()
                        .any(|(key, _)| is_token_query_key(&key))
                    {
                        problems.push(
                            "WebSocket URL 不能在查询参数里携带 token；token 应保存在凭据里，这里只填引用名"
                                .to_string(),
                        );
                    }
                    if parsed.scheme() == "ws"
                        && host.is_some_and(|host| !LOOPBACK_HOSTS.contains(&host))
                    {
                        problems.push(
                            "明文 ws:// 只允许本机回环地址；远程后端请使用 wss://".to_string(),
                        );
                    }
                }
                Err(_) => problems.push("WebSocket URL 无法解析".to_string()),
            }
            if let Some(reference) = token_ref {
                if !valid_token_ref(reference) {
                    problems.push(format!(
                        "token 引用不是合法的凭据名：只允许字母、数字和 . _ - :，长度 1–{MAX_TOKEN_REF_CHARS}；这里只能填引用名，不能填 token 明文"
                    ));
                }
            }
        }
        BackendTransport::Ssh {
            host,
            user,
            port,
            identity_file,
            remote_command,
            remote_workspace,
            ..
        } => {
            if host.trim().is_empty() {
                problems.push("SSH 后端的主机不能为空".to_string());
            }
            if user.trim().is_empty() {
                problems.push("SSH 后端的用户名不能为空".to_string());
            }
            if *port == 0 {
                problems.push("SSH 后端的端口必须在 1–65535 之间".to_string());
            }
            if remote_command.trim().is_empty() {
                problems.push("SSH 后端的远程命令不能为空".to_string());
            }
            for (label, value) in [
                ("主机名", host.as_str()),
                ("用户名", user.as_str()),
                ("远程命令", remote_command.as_str()),
                ("远程工作目录", remote_workspace.as_str()),
            ] {
                if contains_control_char(value) {
                    problems.push(format!("SSH 后端的{label}包含控制字符"));
                }
                // NFR-002, checked on the raw value. Which fields are live vectors
                // differs, and the rule is wider than the reachable ones on purpose:
                // - `user` and `remote_command` are the real ones. `remote_ssh` pushes
                //   them as the first character of their own argv elements
                //   (`{user}@{host}`, then `remote_command`), so getopt reads the value
                //   as an option rather than as a hostname (AC-003's `-oProxyCommand=`).
                // - `host` sits behind `user` in the same element, and an empty/blank
                //   `user` is refused above, so its `-` never reaches an element start.
                //   `identity_file` is pushed as the *argument* of `-i`, which getopt
                //   consumes as a value (`ssh -G` shows only "Identity file ... not
                //   accessible"). `remote_workspace` never reaches this argv at all.
                //   Those three are refused because NFR-002 names the fields and AC-003
                //   names the `host=` shape -- depth for a future call site that puts one
                //   in front of an element, not a claim that they are injectable today.
                // The point of the rule is any option outside the hardening list: with the
                // payload in the remote_command element, `ssh -G -F none -o BatchMode=yes
                // -o ProxyCommand=none -p 2222 zoder@dev.example.com
                // "-oUserKnownHostsFile=NUL@evil.example.com"` keeps `hostname
                // dev.example.com` and silently swaps the known-hosts file, so nothing
                // about the attack depends on the target moving. For options that ARE in
                // `ssh_common_args`, the observed blocking is OpenSSH's first-value-wins
                // ordering meeting our assembly order -- an accident, never a mitigation.
                // Leading whitespace is out of this rule on purpose -- it cannot reach
                // getopt, so it stays a spec change rather than a security patch.
                if value.starts_with('-') {
                    problems.push(format!("SSH 后端的{label}不能以 - 开头"));
                }
            }
            if let Some(identity) = identity_file {
                if contains_control_char(identity) {
                    problems.push("SSH 后端的私钥路径包含控制字符".to_string());
                }
                // Same rule, same reason; note this value travels as the argument of
                // `-i`, so the check is NFR-002's field list plus depth, not a getopt
                // vector -- see the bullet list in the loop above.
                if identity.starts_with('-') {
                    problems.push("SSH 后端的私钥路径不能以 - 开头".to_string());
                }
                // TECH.md:48 -- the path must name an existing regular file, and this
                // is a metadata question only: NFR-004 forbids opening or reading the
                // key anywhere in the client, so this stays `Path::is_file`. A missing
                // file would otherwise surface as ssh's own
                // `Identity file ... not accessible` line, which `sanitize_stderr`
                // deletes whole, leaving a failure with neither tag nor detail.
                // Skipped when the value is already refused above, so one bad field
                // does not produce three messages.
                if !contains_control_char(identity)
                    && !identity.starts_with('-')
                    && !Path::new(identity).is_file()
                {
                    problems.push("SSH 后端的私钥路径不存在，或不是普通文件".to_string());
                }
            }
            // TECH.md:48 -- `user` may not carry the `@` that `remote_ssh.rs` uses to
            // re-join `{user}@{host}`: whatever ssh splits on, the FR-012 confirmation
            // panel and `profile_fingerprint` hash the two fields *separately*, so an
            // uncontrolled split point means the destination the user approved is not
            // the destination ssh dials.
            if !user.trim().is_empty() && !valid_ssh_user(user) {
                problems.push("SSH 后端的用户名只允许字母、数字、点、下划线和连字符".to_string());
            }
            if !host.trim().is_empty() && !valid_ssh_host(host) {
                problems.push("SSH 后端的主机名只能填写 DNS 名或 IPv4/IPv6 字面量".to_string());
            }
            // TECH.md:48 -- `remote_workspace` is the SFTP `root`. `resolve_within`
            // compares segment-by-segment and then rebuilds the answer with
            // `format!("/{}", ...)`, so a *relative* root is silently re-based onto the
            // remote filesystem root: "srv" constrains to "/srv" (a directory the user
            // never named), or every browse fails the later REALPATH re-check. The
            // containment is not weakened -- the mismatch is in the root's *identity*.
            // NUL is refused by the control-character loop above.
            if !remote_workspace.starts_with('/') {
                problems.push("SSH 后端的远程工作目录必须是 POSIX 绝对路径".to_string());
            }
        }
    }

    problems
}

/// Replaces the profile with the same id or appends it; the active backend is
/// never changed here (that is `select_profile`).
pub fn upsert_profile(file: &mut BackendsFile, profile: BackendProfile) -> Result<(), String> {
    let problems = validate_profile(&profile);
    if !problems.is_empty() {
        return Err(problems.join("；"));
    }
    match file
        .profiles
        .iter_mut()
        .find(|existing| existing.id == profile.id)
    {
        Some(existing) => *existing = profile,
        None => file.profiles.push(profile),
    }
    Ok(())
}

/// Removing an id that is not in the file is an error rather than a silent
/// no-op: the caller's list is stale, and a change event for a deletion that
/// never happened would make the UI drop a row that is still on disk.
pub fn delete_profile(file: &mut BackendsFile, id: &str) -> Result<(), String> {
    if id == BUNDLED_ID {
        return Err(format!("「{BUNDLED_ID}」是内置后端，不能删除"));
    }
    let Some(index) = file.profiles.iter().position(|profile| profile.id == id) else {
        return Err(format!("不存在的后端配置 id：{id}"));
    };
    file.profiles.remove(index);
    if file.active_id == id {
        file.active_id = BUNDLED_ID.to_string();
    }
    Ok(())
}

/// `bundled` is always selectable and needs no profile entry.
pub fn select_profile(file: &mut BackendsFile, id: &str) -> Result<(), String> {
    if id != BUNDLED_ID && !file.profiles.iter().any(|profile| profile.id == id) {
        return Err(format!("不存在的后端配置 id：{id}"));
    }
    file.active_id = id.to_string();
    Ok(())
}

pub fn transport_kind(transport: &BackendTransport) -> &'static str {
    match transport {
        BackendTransport::Bundled => "bundled",
        BackendTransport::Stdio { .. } => "stdio",
        BackendTransport::WebSocket { .. } => "websocket",
        BackendTransport::Ssh { .. } => "ssh",
    }
}

/// The active transport kind; a missing or unknown `active_id` means the bundled
/// sidecar is (and stays) in charge.
pub fn active_kind(file: &BackendsFile) -> &'static str {
    file.profiles
        .iter()
        .find(|profile| profile.id == file.active_id)
        .map(|profile| transport_kind(&profile.transport))
        .unwrap_or("bundled")
}

/// A URL safe to show: no userinfo, no fragment, no token-carrying query key.
fn display_url(url: &str) -> String {
    let Ok(mut parsed) = Url::parse(url) else {
        // An unparseable URL cannot be sanitized field by field; keep only the
        // part before the query and fragment so a token hidden there is dropped.
        return url.split(['?', '#']).next().unwrap_or_default().to_string();
    };
    let _ = parsed.set_username("");
    let _ = parsed.set_password(None);
    let kept: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(key, _)| !is_token_query_key(key))
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    if kept.is_empty() {
        parsed.set_query(None);
    } else {
        parsed.query_pairs_mut().clear().extend_pairs(kept);
    }
    parsed.set_fragment(None);
    parsed.to_string()
}

/// The executable a `Stdio` profile would start: its absolute path when the file
/// exists, the raw string otherwise (the existence check belongs to the spawn
/// path). Shared by [`resolved_description`] and [`profile_fingerprint`] so the
/// path the dialog shows and the path that was trusted into the hash can never
/// disagree.
fn resolve_stdio_executable(command: &str) -> String {
    match fs::metadata(Path::new(command)) {
        Ok(metadata) if metadata.is_file() => std::path::absolute(command)
            .map(|absolute| absolute.to_string_lossy().into_owned())
            .unwrap_or_else(|_| command.to_string()),
        _ => command.to_string(),
    }
}

/// A human-readable description of what the profile would connect to, for the
/// confirmation dialog and the static test result. Pure over the profile apart
/// from the executable existence check: it starts nothing, dials nothing and
/// never reads the credential broker, so no environment value or token can reach
/// it.
pub fn resolved_description(profile: &BackendProfile) -> String {
    match &profile.transport {
        BackendTransport::Bundled => BUNDLED_ID.to_string(),
        // Only the executable is resolved. Arguments come from the profile
        // itself in the dialog, and copying them into a diagnostic string would
        // reproduce a token someone pasted into an argument.
        BackendTransport::Stdio { command, .. } => resolve_stdio_executable(command),
        BackendTransport::WebSocket { url, .. } => display_url(url),
        BackendTransport::Ssh {
            host, user, port, ..
        } => format!("{user}@{host}:{port}"),
    }
}

/// Separates the hashed components. U+001F is a control character, which
/// `validate_profile` refuses in every stdio argument and in the working
/// directory, so one value cannot be shifted across a boundary to forge a
/// second profile with the same canonical string — see the precondition on
/// [`profile_fingerprint`].
const FINGERPRINT_SEPARATOR: char = '\u{1f}';

/// Lowercase hex SHA-256, the form `trusted_hash` is stored in.
fn sha256_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest.iter() {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// The SHA-256 (lowercase hex) of the normalized target, per TECH.md:65:
/// stdio = resolved executable + args + cwd; websocket = `display_url(url)`;
/// ssh = user@host:port + identity file + remote command + remote workspace.
///
/// It excludes env names/values, `token_ref` and token query parameters: they
/// are credential references, not what the user is asked to trust. The profile
/// id and name are excluded for the same reason — renaming a backend does not
/// change what it would start. Nothing here spawns or dials.
///
/// # Precondition
///
/// No component may contain [`FINGERPRINT_SEPARATOR`] (`U+001F`), because it is
/// what joins them: a value carrying it could be shifted across a boundary to
/// forge a different profile with the same hash. [`validate_profile`] rejects
/// control characters in the fields user text enters (the stdio command line,
/// the working directory), so callers must validate the profile first — that is
/// the only gate. This function neither rejects nor escapes such a character,
/// so hashing an unvalidated profile is the caller's bug.
pub fn profile_fingerprint(profile: &BackendProfile) -> String {
    let mut components: Vec<String> = Vec::new();
    match &profile.transport {
        BackendTransport::Bundled => {
            components.push(transport_kind(&profile.transport).to_string())
        }
        BackendTransport::Stdio {
            command, args, cwd, ..
        } => {
            components.push(transport_kind(&profile.transport).to_string());
            components.push(resolve_stdio_executable(command));
            components.extend(args.iter().cloned());
            components.push(cwd.clone());
        }
        BackendTransport::WebSocket { url, .. } => {
            components.push(transport_kind(&profile.transport).to_string());
            components.push(display_url(url));
        }
        BackendTransport::Ssh {
            host,
            user,
            port,
            identity_file,
            remote_command,
            remote_workspace,
            ..
        } => {
            components.push(transport_kind(&profile.transport).to_string());
            components.push(user.clone());
            components.push(host.clone());
            components.push(port.to_string());
            components.push(identity_file.clone().unwrap_or_default());
            components.push(remote_command.clone());
            components.push(remote_workspace.clone());
        }
    }

    let mut canonical = String::new();
    for (index, component) in components.iter().enumerate() {
        if index > 0 {
            canonical.push(FINGERPRINT_SEPARATOR);
        }
        canonical.push_str(component);
    }
    sha256_hex(canonical.as_bytes())
}

/// Builds the command line for a `Stdio` profile without ever going through a
/// shell: the executable and every argument stay separate argv entries.
///
/// `env` carries the values of the profile's `env_names`, read from the
/// credential broker by the caller (`backend_env_values`); passing a value for a
/// name the profile does not declare is rejected rather than silently injected.
/// Errors name the offending field but never echo an environment value.
pub fn build_stdio_command(
    profile: &BackendProfile,
    env: &[(String, String)],
) -> Result<Command, String> {
    let BackendTransport::Stdio {
        command,
        args,
        cwd,
        env_names,
    } = &profile.transport
    else {
        return Err(format!(
            "backend {} does not use a stdio transport",
            profile.id
        ));
    };

    if command.trim().is_empty() {
        return Err(format!("backend {} has an empty command", profile.id));
    }
    if contains_control_char(command) {
        return Err(format!(
            "backend {} command contains a control character",
            profile.id
        ));
    }
    for (index, argument) in args.iter().enumerate() {
        if contains_control_char(argument) {
            return Err(format!(
                "backend {} argument {} contains a control character",
                profile.id,
                index + 1
            ));
        }
    }
    if contains_control_char(cwd) {
        return Err(format!(
            "backend {} working directory contains a control character",
            profile.id
        ));
    }
    for name in env_names {
        check_env_name(profile, name)?;
    }
    for (name, value) in env {
        check_env_name(profile, name)?;
        if value.contains('\0') {
            return Err(format!(
                "backend {} environment variable {name} contains a NUL character",
                profile.id
            ));
        }
        if !env_names
            .iter()
            .any(|declared| declared.eq_ignore_ascii_case(name))
        {
            return Err(format!(
                "backend {} does not declare environment variable {name}",
                profile.id
            ));
        }
    }

    let executable = Path::new(command);
    match fs::metadata(executable) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => {
            return Err(format!(
                "backend {} command is not a file: {command}",
                profile.id
            ))
        }
        Err(_) => {
            return Err(format!(
                "backend {} command does not exist: {command}",
                profile.id
            ))
        }
    }
    if !cwd.is_empty() {
        let directory = Path::new(cwd);
        match fs::metadata(directory) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => {
                return Err(format!(
                    "backend {} working directory is not a directory: {cwd}",
                    profile.id
                ))
            }
            Err(_) => {
                return Err(format!(
                    "backend {} working directory does not exist: {cwd}",
                    profile.id
                ))
            }
        }
    }

    // `quiet_command` also suppresses the console window a GUI process would
    // otherwise flash for a console backend.
    let mut built = crate::platform::quiet_command(executable);
    built.args(args);
    if !cwd.is_empty() {
        built.current_dir(cwd);
    }
    // Nothing from Zoder's own environment may reach an external agent: drop the
    // lot, then add back only what a CLI needs to start.
    built.env_clear();
    for name in ENV_ALLOWLIST {
        if let Some(value) = std::env::var_os(name) {
            built.env(name, value);
        }
    }
    for (name, value) in env {
        built.env(name, value);
    }
    Ok(built)
}

/// The values for a stdio profile's declared `env_names`, in declaration order.
///
/// These are the only environment values an external backend ever sees, and they
/// come from the credential broker rather than the file. A name without a stored
/// value is skipped (the child simply does not see it); a name the spawner would
/// reject is skipped too rather than silently handed over. `lookup` is injected so
/// this stays pure and testable without the real keyring.
pub fn backend_env_values(
    profile: &BackendProfile,
    lookup: impl Fn(&str) -> Option<String>,
) -> Vec<(String, String)> {
    let BackendTransport::Stdio { env_names, .. } = &profile.transport else {
        return Vec::new();
    };
    env_names
        .iter()
        .filter(|name| check_env_name(profile, name).is_ok())
        .filter_map(|name| lookup(name).map(|value| (name.clone(), value)))
        .collect()
}

/// A bounded tail of a child's stderr: enough for a diagnosis, never enough to
/// grow while a backend logs in a loop.
#[derive(Debug, Default)]
struct StderrTail {
    bytes: VecDeque<u8>,
}

impl StderrTail {
    fn clear(&mut self) {
        self.bytes.clear();
    }

    fn push(&mut self, chunk: &[u8]) {
        self.bytes.extend(chunk.iter().copied());
        let excess = self.bytes.len().saturating_sub(STDERR_TAIL_BYTES);
        if excess > 0 {
            self.bytes.drain(..excess);
        }
    }

    fn text(&self) -> String {
        let bytes: Vec<u8> = self.bytes.iter().copied().collect();
        // Trimming from the front can split a UTF-8 sequence; one replacement
        // character is preferable to losing the whole tail.
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

/// Drains the child's stderr so a chatty backend can never fill the pipe and
/// block on its own writes.
fn drain_stderr(mut stderr: ChildStderr, tail: Arc<Mutex<StderrTail>>) {
    let mut buffer = [0u8; 8192];
    loop {
        match stderr.read(&mut buffer) {
            Ok(0) => return,
            Ok(read) => {
                if let Ok(mut tail) = tail.lock() {
                    tail.push(&buffer[..read]);
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return,
        }
    }
}

/// Owns the stdio child of one backend profile, plus the job object that ties its
/// process tree to Zoder: dropping or stopping the supervisor terminates the
/// whole tree.
#[derive(Debug)]
pub struct StdioSupervisor {
    child: Option<Child>,
    job: Option<usize>,
    /// Whether the current child sits in a job object, i.e. whether stop/drop can
    /// reach its whole tree.
    tree_managed: bool,
    stdout: Option<ChildStdout>,
    /// Never read here: holding the handle keeps the child's stdin open, which a
    /// stdio backend would otherwise read as an immediate end of input.
    stdin: Option<ChildStdin>,
    stderr: Arc<Mutex<StderrTail>>,
    stderr_reader: Option<std::thread::JoinHandle<()>>,
}

impl Default for StdioSupervisor {
    fn default() -> Self {
        Self::new()
    }
}

impl StdioSupervisor {
    pub fn new() -> Self {
        Self {
            child: None,
            job: None,
            tree_managed: false,
            stdout: None,
            stdin: None,
            stderr: Arc::new(Mutex::new(StderrTail::default())),
            stderr_reader: None,
        }
    }

    /// Starts `profile`, terminating the previous child first: one supervisor
    /// never lets a profile end up with two processes. An invalid profile leaves
    /// the running child alone.
    pub fn start(
        &mut self,
        profile: &BackendProfile,
        env: &[(String, String)],
    ) -> Result<(), String> {
        let mut command = build_stdio_command(profile, env)?;
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        self.terminate();

        let mut child = command
            .spawn()
            .map_err(|error| format!("backend {} failed to start: {error}", profile.id))?;
        let Some(stderr) = child.stderr.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "backend {} did not expose a stderr pipe",
                profile.id
            ));
        };
        if let Ok(mut tail) = self.stderr.lock() {
            tail.clear();
        }
        let job = crate::platform::keep_child_alive_with_app(&child);
        if job.is_none() {
            crate::log_warn!(
                "backend",
                "backend {} is not attached to a job object; its process tree may outlive Zoder",
                profile.id
            );
        }

        let tail = Arc::clone(&self.stderr);
        self.stderr_reader = Some(std::thread::spawn(move || drain_stderr(stderr, tail)));
        self.stdout = child.stdout.take();
        self.stdin = child.stdin.take();
        self.child = Some(child);
        self.tree_managed = job.is_some();
        self.job = job;
        Ok(())
    }

    /// Stops the child and everything it spawned.
    pub fn stop(&mut self) {
        self.terminate();
    }

    /// True while the child is still alive. A child that exited on its own is
    /// reaped here, which is why this needs `&mut self`.
    pub fn is_running(&mut self) -> bool {
        match self.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    }

    /// The direct child's pid, for diagnostics and tests.
    pub fn pid(&self) -> Option<u32> {
        self.child.as_ref().map(Child::id)
    }

    /// Whether the child was placed in a job object at start. When this is
    /// `false` (for example because Zoder itself already runs inside a job that
    /// forbids nesting), `stop` and `Drop` kill only the direct child, so
    /// grandchildren the backend spawned may be left behind; the start path
    /// still succeeds and logs the degraded cleanup so EB T007 can surface it.
    pub fn tree_managed(&self) -> bool {
        self.tree_managed
    }

    /// Hands the stdout pipe to the ACP pump (EB T004); reading it anywhere else
    /// would steal the agent's frames.
    pub fn take_stdout(&mut self) -> Option<ChildStdout> {
        self.stdout.take()
    }

    /// Hands the stdin pipe to the ACP pump (EB T004). Holding it elsewhere
    /// would keep the child from ever seeing the end of its input.
    pub fn take_stdin(&mut self) -> Option<ChildStdin> {
        self.stdin.take()
    }

    /// The last [`STDERR_TAIL_BYTES`] of stderr. Not redacted and not logged:
    /// callers decide what may be shown.
    pub fn stderr_tail(&self) -> String {
        self.stderr
            .lock()
            .map(|tail| tail.text())
            .unwrap_or_default()
    }

    fn terminate(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        // `KILL_ON_JOB_CLOSE` takes the grandchildren with it; killing only the
        // direct child would orphan them.
        crate::platform::close_child_job(self.job.take());
        self.tree_managed = false;
        self.stdout = None;
        self.stdin = None;
        // The drain thread ends when the pipe closes. Joining it here could hang
        // on a grandchild outside the job, so it is detached instead.
        self.stderr_reader = None;
    }
}

impl Drop for StdioSupervisor {
    fn drop(&mut self) {
        self.terminate();
    }
}

/// How many times a start is retried and how long it waits in between. Tests
/// inject a zero-delay policy so they never sleep for seconds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RetryPolicy {
    pub attempts: usize,
    pub backoffs: Vec<Duration>,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            attempts: SPAWN_ATTEMPTS,
            backoffs: SPAWN_BACKOFF_MS
                .iter()
                .map(|millis| Duration::from_millis(*millis))
                .collect(),
        }
    }
}

impl RetryPolicy {
    /// The last value repeats when there are more attempts than backoffs.
    fn backoff_after(&self, attempt: usize) -> Duration {
        self.backoffs
            .get(attempt)
            .or_else(|| self.backoffs.last())
            .copied()
            .unwrap_or_default()
    }
}

/// Sleeps in slices so a cancel lands within one poll instead of after the whole
/// backoff. Returns false when the cancel flag was raised.
fn sleep_unless_cancelled(delay: Duration, cancel: &AtomicBool) -> bool {
    const CANCEL_POLL: Duration = Duration::from_millis(25);
    let deadline = Instant::now() + delay;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return false;
        }
        let now = Instant::now();
        if now >= deadline {
            return true;
        }
        std::thread::sleep(CANCEL_POLL.min(deadline - now));
    }
}

/// Starts a stdio backend with the documented retry budget; the connect flow
/// (EB T007/T018) reuses this instead of hand-rolling its own loop.
pub fn spawn_with_retry<F>(factory: F, cancel: &AtomicBool) -> Result<StdioSupervisor, String>
where
    F: FnMut() -> Result<StdioSupervisor, String>,
{
    spawn_with_policy(factory, cancel, &RetryPolicy::default())
}

fn spawn_with_policy<F>(
    mut factory: F,
    cancel: &AtomicBool,
    policy: &RetryPolicy,
) -> Result<StdioSupervisor, String>
where
    F: FnMut() -> Result<StdioSupervisor, String>,
{
    let attempts = policy.attempts.max(1);
    let mut last_error = String::new();
    for attempt in 0..attempts {
        if cancel.load(Ordering::SeqCst) {
            return Err(SPAWN_CANCELLED.to_string());
        }
        match factory() {
            Ok(supervisor) => {
                // A cancel that landed while the factory was spawning must not
                // hand back a live child: dropping the supervisor terminates it.
                if cancel.load(Ordering::SeqCst) {
                    drop(supervisor);
                    return Err(SPAWN_CANCELLED.to_string());
                }
                return Ok(supervisor);
            }
            Err(error) => last_error = error,
        }
        // A cancel that arrived during the attempt must not be swallowed by the
        // backoff that follows it.
        if cancel.load(Ordering::SeqCst) {
            return Err(SPAWN_CANCELLED.to_string());
        }
        if attempt + 1 < attempts && !sleep_unless_cancelled(policy.backoff_after(attempt), cancel)
        {
            return Err(SPAWN_CANCELLED.to_string());
        }
    }
    Err(last_error)
}

// ---- EB T018: the live "test connection" probe -----------------------------

/// The "test connection" budget (NFR-003); the SSH transport gets the longer one
/// once it dials (remote-workspace spec).
pub const TEST_TIMEOUT: Duration = Duration::from_secs(5);
pub const SSH_TEST_TIMEOUT: Duration = Duration::from_secs(10);
/// Cumulative stdout a probe accepts before it calls the upstream runaway.
const PROBE_MAX_BYTES: usize = 1024 * 1024;
/// How often the probe looks at the cancel flag while it waits for the answer.
const PROBE_POLL: Duration = Duration::from_millis(50);
const PROBE_CLOSED: &str = "外部后端在握手前关闭了连接";
const PROBE_TOO_MUCH: &str = "外部后端输出过多";
const PROBE_NO_PIPE: &str = "外部后端未提供标准输入输出管道";
const PROBE_BAD_RESPONSE: &str = "无法解析初始化响应";

/// What an upstream reported about itself in its `initialize` response. Every
/// field is optional: a pre-spec agent may omit any of them.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AgentSummary {
    pub agent_name: Option<String>,
    pub agent_version: Option<String>,
    pub protocol_version: Option<u64>,
    pub capabilities: Option<serde_json::Value>,
}

/// The outcome of one live probe. `Failed` carries a concise reason for the
/// dialog; it never contains argv, an environment value or a stderr tail (any of
/// those can hold a token).
#[derive(Clone, Debug, PartialEq)]
pub enum ProbeOutcome {
    Completed(AgentSummary),
    Timeout,
    Cancelled,
    Failed(String),
}

/// The `initialize` frame, with exactly the params `ui/src/acp/connection.ts`
/// sends, so the test exercises the handshake the app performs. Label enrichment
/// is irrelevant for a probe and is hardcoded off.
fn initialize_request() -> serde_json::Value {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": { "readTextFile": false, "writeTextFile": false },
                "terminal": false,
                "elicitation": { "form": {} },
                "_meta": {
                    "goose": {
                        "customNotifications": true,
                        "toolCallLabelEnrichment": false
                    }
                }
            },
            "clientInfo": { "name": "Zoder", "version": env!("CARGO_PKG_VERSION") }
        }
    })
}

/// What the stdout reader hands the probe loop.
enum ProbeLine {
    Line(String),
    /// The upstream wrote more than [`PROBE_MAX_BYTES`].
    Runaway,
    /// End of the pipe: the child closed stdout or exited.
    Closed,
}

/// Reads one newline-terminated line, refusing to buffer more than `budget`
/// bytes: an upstream that never writes a newline must not grow the probe's
/// memory.
fn read_probe_line<R: BufRead>(reader: &mut R, budget: usize) -> io::Result<ProbeLine> {
    let mut bytes: Vec<u8> = Vec::new();
    loop {
        // One borrow decides the length and copies the bytes: a second `fill_buf`
        // could hand back a different (shorter) buffer, and slicing it with the
        // first borrow's length would panic.
        let (take, terminated) = {
            let available = reader.fill_buf()?;
            if available.is_empty() {
                return Ok(if bytes.is_empty() {
                    ProbeLine::Closed
                } else {
                    ProbeLine::Line(String::from_utf8_lossy(&bytes).into_owned())
                });
            }
            let (take, terminated) = match available.iter().position(|byte| *byte == b'\n') {
                Some(index) => (index + 1, true),
                None => (available.len(), false),
            };
            if bytes.len() + take > budget {
                return Ok(ProbeLine::Runaway);
            }
            bytes.extend_from_slice(&available[..take]);
            (take, terminated)
        };
        reader.consume(take);
        if terminated {
            return Ok(ProbeLine::Line(
                String::from_utf8_lossy(&bytes).into_owned(),
            ));
        }
    }
}

/// Drains the upstream's stdout on its own thread so the probe's main loop can
/// poll the deadline and the cancel flag instead of blocking in `read`. The
/// thread ends with the pipe; a probe that returns early simply leaves it to
/// finish against the closed handle.
fn spawn_probe_reader<R>(mut reader: R) -> mpsc::Receiver<ProbeLine>
where
    R: BufRead + Send + 'static,
{
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut total = 0usize;
        loop {
            let event =
                match read_probe_line(&mut reader, PROBE_MAX_BYTES - total.min(PROBE_MAX_BYTES)) {
                    Ok(ProbeLine::Line(line)) => {
                        total += line.len();
                        ProbeLine::Line(line)
                    }
                    Ok(other) => other,
                    // A read error means the pipe is gone, exactly like EOF.
                    Err(_) => ProbeLine::Closed,
                };
            let last = matches!(event, ProbeLine::Runaway | ProbeLine::Closed);
            if sender.send(event).is_err() || last {
                return;
            }
        }
    });
    receiver
}

/// Interprets one stdout line. `None` means "not the answer yet": a blank line,
/// log noise, a notification or a response to another id are all skipped rather
/// than treated as a failure.
fn response_outcome(line: &str) -> Option<ProbeOutcome> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    if value.get("id").and_then(serde_json::Value::as_u64) != Some(1) {
        return None;
    }
    if let Some(error) = value.get("error").filter(|error| error.is_object()) {
        let message = error
            .get("message")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("未知错误");
        return Some(ProbeOutcome::Failed(
            match error.get("code").and_then(serde_json::Value::as_i64) {
                Some(code) => format!("{message}（code {code}）"),
                None => message.to_string(),
            },
        ));
    }

    let Some(result) = value.get("result") else {
        // Our id, but neither a `result` nor an object `error`: the upstream
        // answered with something the probe cannot use. Falling through would
        // report a timeout for a frame that did arrive.
        return Some(ProbeOutcome::Failed(PROBE_BAD_RESPONSE.to_string()));
    };
    let agent = result.get("agentInfo");
    let field = |name: &str| {
        agent
            .and_then(|agent| agent.get(name))
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
    };
    Some(ProbeOutcome::Completed(AgentSummary {
        agent_name: field("name"),
        agent_version: field("version"),
        protocol_version: result
            .get("protocolVersion")
            .and_then(serde_json::Value::as_u64),
        capabilities: result
            .get("agentCapabilities")
            .filter(|capabilities| !capabilities.is_null())
            .cloned(),
    }))
}

/// Writes the `initialize` frame and waits for its response. Factored out of
/// [`probe_stdio`] so tests can drive the protocol through `std::io::pipe()`
/// without a child process.
fn await_initialize<R, W>(
    reader: R,
    writer: &mut W,
    deadline: Instant,
    cancel: &AtomicBool,
) -> ProbeOutcome
where
    R: BufRead + Send + 'static,
    W: Write,
{
    if cancel.load(Ordering::SeqCst) {
        return ProbeOutcome::Cancelled;
    }
    let mut frame = match serde_json::to_vec(&initialize_request()) {
        Ok(frame) => frame,
        Err(_) => return ProbeOutcome::Failed("无法编码初始化请求".to_string()),
    };
    frame.push(b'\n');
    if writer
        .write_all(&frame)
        .and_then(|()| writer.flush())
        .is_err()
    {
        // The upstream is already gone; waiting for an answer would be a timeout
        // with a misleading reason.
        return ProbeOutcome::Failed(PROBE_CLOSED.to_string());
    }

    let events = spawn_probe_reader(reader);
    loop {
        if cancel.load(Ordering::SeqCst) {
            return ProbeOutcome::Cancelled;
        }
        let now = Instant::now();
        if now >= deadline {
            return ProbeOutcome::Timeout;
        }
        match events.recv_timeout(PROBE_POLL.min(deadline - now)) {
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            // The reader disconnects only after it reported the pipe's end.
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return ProbeOutcome::Failed(PROBE_CLOSED.to_string())
            }
            Ok(ProbeLine::Closed) => return ProbeOutcome::Failed(PROBE_CLOSED.to_string()),
            Ok(ProbeLine::Runaway) => return ProbeOutcome::Failed(PROBE_TOO_MUCH.to_string()),
            Ok(ProbeLine::Line(line)) => {
                if let Some(outcome) = response_outcome(&line) {
                    return outcome;
                }
            }
        }
    }
}

/// Runs one live "test connection" against a `Stdio` profile (FR-008): start the
/// upstream, complete the ACP `initialize` handshake, and hand back what it
/// reported. The supervisor is dropped on every path, so a timeout, a cancel and
/// a failure all leave no process behind; nothing is persisted.
///
/// `env` carries the credential broker's values for the profile's `env_names`
/// (see [`backend_env_values`]). The upstream is spawned through the same
/// retry budget and job object the real start uses, and the caller must have
/// confirmed the profile: an unconfirmed fingerprint never reaches this function
/// from the command layer (FR-012).
pub fn probe_stdio(
    profile: &BackendProfile,
    env: &[(String, String)],
    timeout: Duration,
    cancel: &AtomicBool,
) -> ProbeOutcome {
    // A cancel that arrived before the spawn must start nothing at all.
    if cancel.load(Ordering::SeqCst) {
        return ProbeOutcome::Cancelled;
    }
    let started = Instant::now();

    let mut supervisor = match spawn_with_retry(
        || {
            let mut supervisor = StdioSupervisor::new();
            supervisor.start(profile, env)?;
            Ok(supervisor)
        },
        cancel,
    ) {
        Ok(supervisor) => supervisor,
        Err(error) if is_cancelled(&error) => return ProbeOutcome::Cancelled,
        // Same product phrasing `apply_external_stdio` uses: the tail is the
        // spawn diagnostic, which names fields but never an argv or env value.
        Err(error) => return ProbeOutcome::Failed(format!("外部后端启动失败：{error}")),
    };

    let (Some(mut stdin), Some(stdout)) = (supervisor.take_stdin(), supervisor.take_stdout())
    else {
        return ProbeOutcome::Failed(PROBE_NO_PIPE.to_string());
    };

    let outcome = await_initialize(
        BufReader::new(stdout),
        &mut stdin,
        started + timeout,
        cancel,
    );
    // Closing stdin before the kill lets a well-behaved agent exit on its own;
    // the supervisor's Drop reaps the tree either way.
    drop(stdin);
    drop(supervisor);
    outcome
}

/// What `where.exe` reported for one preset dependency (FR-016, AC-017) — EB
/// T029.
///
/// The answer is advisory: `resolved` lists the paths `where.exe` printed, not a
/// command anything may spawn. Turning the `npx` shim into the `npx.cmd`
/// wrapper is EB T030, so nothing here is handed to a `Command`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DependencyProbe {
    /// One of `backend_presets::Dependency::token()`.
    pub token: String,
    pub available: bool,
    /// Absolute paths in the order `where.exe` printed them, at most
    /// [`WHERE_MAX_ENTRIES`] of them.
    pub resolved: Vec<String>,
}

/// How long one lookup may take before the child is killed.
const WHERE_TIMEOUT: Duration = Duration::from_secs(5);
/// How often the bounded wait polls the child.
const WHERE_POLL: Duration = Duration::from_millis(10);
/// A hit is a short path line; anything past this is a runaway answer and is
/// dropped before splitting.
const WHERE_MAX_BYTES: usize = 64 * 1024;
/// How many resolved paths one probe keeps.
const WHERE_MAX_ENTRIES: usize = 8;
/// Code page 65001 (UTF-8): the retry when the OEM page rejects the bytes, and
/// a legal answer from `GetOEMCP` itself.
const UTF8_CODEPAGE: u32 = 65001;

/// Probes every dependency the preset table names, in table order.
///
/// The Tauri command takes no parameters, so the tokens come from
/// `backend_presets::Dependency::ALL` alone: no IPC caller can choose what is
/// looked up. This is the one place the module starts a process without a
/// profile — the fixed System32 `where.exe`, once per entry, and nothing else.
pub fn probe_preset_dependencies() -> Vec<DependencyProbe> {
    crate::backend_presets::Dependency::ALL
        .into_iter()
        .map(|dependency| probe_dependency(dependency.where_name()))
        .collect()
}

/// One `where.exe` lookup for `token`.
///
/// Every failure — a spawn error, a timeout, a non-zero exit and an empty
/// answer — collapses to "not available" with no paths. There is deliberately no
/// error string field: the only judge a caller needs is the boolean, and an
/// answer without free text cannot carry anything else.
fn probe_dependency(token: &str) -> DependencyProbe {
    let unavailable = || DependencyProbe {
        token: token.to_string(),
        available: false,
        resolved: Vec::new(),
    };
    let Some(mut child) = spawn_where(token) else {
        return unavailable();
    };
    // Read on a helper thread: the wait below must not stall on a child that
    // fills the stdout pipe, and the read is capped so it cannot grow unbounded.
    let reader = child.stdout.take().map(|mut stdout| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = (&mut stdout)
                .take(WHERE_MAX_BYTES as u64)
                .read_to_end(&mut bytes);
            bytes
        })
    });

    let succeeded = wait_bounded(&mut child, Instant::now() + WHERE_TIMEOUT);
    let bytes = reader
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    if !succeeded {
        return unavailable();
    }
    let resolved = parse_where_output(&bytes);
    DependencyProbe {
        token: token.to_string(),
        available: !resolved.is_empty(),
        resolved,
    }
}

/// Starts `%SystemRoot%\System32\where.exe` for one token.
///
/// The program is that fixed path, never the name `where.exe` handed to a PATH
/// search: probing must not become "run whatever `where` resolves to". The child
/// gets the same [`ENV_ALLOWLIST`] `build_stdio_command` grants, because
/// `where.exe` searches the *child's* PATH and PATHEXT; everything else from
/// Zoder's environment stays out. Stderr is discarded rather than kept — its
/// text is `where.exe`'s and is never surfaced.
fn spawn_where(token: &str) -> Option<Child> {
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let program = Path::new(&system_root).join("System32").join("where.exe");
    let mut command = crate::platform::quiet_command(&program);
    command
        .arg(token)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    command.env_clear();
    for name in ENV_ALLOWLIST {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    command.spawn().ok()
}

/// Waits for `child` until `deadline`, true only when it exited in time and
/// reported success.
///
/// A timeout and a wait error both kill the child and then reap it, so no
/// `where.exe` outlives the probe and no handle is left open.
fn wait_bounded(child: &mut Child, deadline: Instant) -> bool {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(WHERE_POLL),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// The console's OEM code page — the encoding `where.exe` writes through a pipe.
///
/// Read per call rather than cached in a `OnceLock`: the console code page can
/// change (`chcp`) while the process lives, and a stale answer would decode the
/// next probe with the previous page.
#[cfg(windows)]
fn oem_codepage() -> u32 {
    // SAFETY: `GetOEMCP` takes no parameters, cannot fail and has no
    // preconditions; it returns the current console output code page.
    unsafe { windows_sys::Win32::Globalization::GetOEMCP() }
}

#[cfg(not(windows))]
fn oem_codepage() -> u32 {
    0
}

/// Decodes console output: OEM code page first (that is what pipes carry on
/// Windows), then strict UTF-8, then lossy UTF-8 as the last resort.
///
/// `where.exe` encodes its stdout with the OEM code page when the handle is not
/// a console, so a UTF-8 only decode mangles every non-ASCII path
/// (`C:\Users\张三\...`) into replacement characters and the probe then reports
/// nothing. 65001 is a legal OEM code page, and the strict UTF-8 retry covers
/// it, so valid UTF-8 output is never double-mangled. A sequence the page
/// rejects ends in the lossy UTF-8 fallback — one replacement character rather
/// than a lost answer — and no branch panics.
#[cfg(windows)]
fn decode_console(bytes: &[u8], codepage: u32) -> String {
    decode_with_codepage(bytes, codepage)
        .or_else(|| decode_with_codepage(bytes, UTF8_CODEPAGE))
        .unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned())
}

#[cfg(not(windows))]
fn decode_console(bytes: &[u8], _codepage: u32) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// Strict decode of `bytes` in `codepage`: `None` when the page rejects any of
/// it, so the caller can fall through to the next candidate.
#[cfg(windows)]
fn decode_with_codepage(bytes: &[u8], codepage: u32) -> Option<String> {
    if bytes.is_empty() {
        return Some(String::new());
    }
    let length = i32::try_from(bytes.len()).ok()?;
    // SAFETY: the pointer/length pair describes exactly `bytes`, the null
    // output asks for the required size and writes nothing.
    let needed = unsafe {
        windows_sys::Win32::Globalization::MultiByteToWideChar(
            codepage,
            windows_sys::Win32::Globalization::MB_ERR_INVALID_CHARS,
            bytes.as_ptr(),
            length,
            std::ptr::null_mut(),
            0,
        )
    };
    if needed <= 0 {
        return None;
    }
    let mut buffer = vec![0u16; needed as usize];
    // SAFETY: `buffer` holds exactly the `needed` units the first call asked
    // for, `bytes` is unchanged and still `length` bytes long.
    let written = unsafe {
        windows_sys::Win32::Globalization::MultiByteToWideChar(
            codepage,
            windows_sys::Win32::Globalization::MB_ERR_INVALID_CHARS,
            bytes.as_ptr(),
            length,
            buffer.as_mut_ptr(),
            needed,
        )
    };
    if written <= 0 {
        return None;
    }
    buffer.truncate(written as usize);
    Some(String::from_utf16_lossy(&buffer))
}

/// Turns `where.exe`'s stdout into at most [`WHERE_MAX_ENTRIES`] path lines.
///
/// Pure, so the CRLF, blank-line and non-UTF8 cases are testable without a
/// process. The bytes are decoded with the console's OEM code page
/// ([`decode_console`]) before anything else, and the text is then cut at
/// [`WHERE_MAX_BYTES`] on a character boundary before splitting: a hit is a
/// short absolute path, so a longer answer is a runaway worth ignoring rather
/// than parsing. Empty lines (including the trailing one) are dropped; the
/// order `where.exe` printed stays the order reported.
fn parse_where_output(stdout: &[u8]) -> Vec<String> {
    parse_where_output_with_codepage(stdout, oem_codepage())
}

/// [`parse_where_output`] with the code page named, so the decode is asserted
/// against a fixed fixture instead of whatever page the host happens to use.
fn parse_where_output_with_codepage(stdout: &[u8], codepage: u32) -> Vec<String> {
    let decoded = decode_console(stdout, codepage);
    // `lines` handles both LF and CRLF; the trim below covers stray padding.
    let text = if decoded.len() <= WHERE_MAX_BYTES {
        decoded.as_str()
    } else {
        // Cut on a character boundary, or the slice would panic.
        let cut = decoded
            .char_indices()
            .map(|(index, _)| index)
            .take_while(|index| *index <= WHERE_MAX_BYTES)
            .last()
            .unwrap_or(0);
        &decoded[..cut]
    };
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(WHERE_MAX_ENTRIES)
        .map(str::to_string)
        .collect()
}

/// A preset command turned into something a `BackendProfile` can spawn
/// (FR-016, AC-017) — EB T030.
///
/// The preferred form is ordinary argv — `node.exe`, `npx-cli.js`, the preset
/// arguments — so [`build_stdio_command`] can spawn it unchanged. The fallback's
/// last argument is a `cmd.exe` composite command line instead, and that one has
/// to reach the child through [`std::os::windows::process::CommandExt::raw_arg`]
/// (see [`cmd_wrapper_command`]): Rust re-quotes argv, `cmd.exe` does not
/// unescape the backslashes that produces, and the wrapper then fails before the
/// program runs. Handing the fallback to a plain argv entry is a bug, not a
/// style choice.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ResolvedPresetCommand {
    /// An existing file: `node.exe` in the preferred form, `cmd.exe` otherwise.
    pub command: String,
    /// `npx-cli.js` plus the preset arguments, or the `/d /s /c` wrapper.
    pub args: Vec<String>,
}

/// Resolves the `npx` preset command into something [`build_stdio_command`] can
/// spawn. Errors carry no environment values.
///
/// Preferred form: `where.exe`'s `node` plus the `npx-cli.js` that ships beside
/// the `npx` shim, so nothing goes through a shell. Fallback: the fixed
/// `%SystemRoot%\System32\cmd.exe` running the shim with `/d /s /c`, whose
/// composite argument quotes every token and rejects the ones `cmd.exe` cannot
/// quote (see [`quote_cmd_token`]). Only Windows is supported; elsewhere this
/// returns `Err` (the product is Windows-only).
pub fn resolve_npx(args: &[String]) -> Result<ResolvedPresetCommand, String> {
    if !cfg!(windows) {
        return Err("resolving the npx preset is only implemented on Windows".to_string());
    }
    let shim = resolve_npx_shim()?;

    if let Some(node) = first_existing_file(crate::backend_presets::Dependency::Node.where_name()) {
        if let Some(cli) = npx_cli_candidates(&shim).into_iter().next() {
            let mut resolved = Vec::with_capacity(args.len() + 1);
            resolved.push(path_text(&cli, "the npx script path")?);
            resolved.extend(args.iter().cloned());
            return Ok(ResolvedPresetCommand {
                command: path_text(&node, "the node path")?,
                args: resolved,
            });
        }
    }

    let (interpreter, argv) = cmd_wrapper_argv(&shim, args)?;
    Ok(ResolvedPresetCommand {
        command: path_text(&interpreter, "the command interpreter path")?,
        args: argv,
    })
}

/// The `npx` shim `where.exe` reported, preferring a runnable `.cmd`/`.exe`.
///
/// `where.exe` appends PATHEXT, so the answer usually holds the extension-less
/// shell script first; the extension-less entry cannot be spawned, hence the
/// preference. No hit at all means the preset is unusable.
fn resolve_npx_shim() -> Result<PathBuf, String> {
    let probe = probe_dependency(crate::backend_presets::Dependency::Npx.where_name());
    let runnable = probe.resolved.iter().find(|path| {
        Path::new(path)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("exe")
            })
    });
    runnable
        .or_else(|| probe.resolved.first())
        .map(PathBuf::from)
        .ok_or_else(|| "npx was not found".to_string())
}

/// The first path `where.exe` listed for `token` that is a real file.
fn first_existing_file(token: &str) -> Option<PathBuf> {
    probe_dependency(token)
        .resolved
        .into_iter()
        .map(PathBuf::from)
        .find(|path| path.is_file())
}

/// The reason a preset gets no prefill when [`resolve_npx`] produced only the
/// `cmd.exe` fallback. The selector carries its own localized guidance; this
/// text is what the command returns and what the logs show.
pub const CMD_SHIM_REJECTED: &str =
    "npx resolved only to a cmd.exe shim; install Node.js so node.exe and npx-cli.js are available";

/// The reason a bare-command preset (goose, gemini) gets no prefill when
/// `where.exe` listed only shims Rust's `Command` cannot start: `.cmd`/`.bat`
/// need a `cmd.exe` wrapper (the parked `raw_arg` decision), `.ps1` needs
/// PowerShell, and the extension-less entry is a POSIX shell script. `{command}`
/// is the preset's install-free command token; no path and no environment value
/// reaches this text.
pub const PRESET_SHIM_NOT_SPAWNABLE: &str =
    "{command} resolved only to a shim that Zoder cannot start; install a build that provides a .exe";

/// [`PRESET_SHIM_NOT_SPAWNABLE`] with the preset's command token substituted.
fn preset_shim_not_spawnable(command: &str) -> String {
    PRESET_SHIM_NOT_SPAWNABLE.replace("{command}", command)
}

/// The first `where.exe` hit that [`build_stdio_command`] can spawn on its own:
/// a file name ending in `.exe`.
///
/// Only `.exe` qualifies. `.cmd`/`.bat` are batch files that need a `cmd.exe`
/// wrapper, `.ps1` needs PowerShell and the extension-less entry `where.exe`
/// lists first on Windows is the POSIX shell script from the same directory —
/// none of them is a PE image, so `Command` cannot start any of them. This is
/// deliberately *not* the `.cmd`/`.exe` preference [`resolve_npx_shim`] uses:
/// that path has the wrapper, this one has no shell.
fn first_spawnable_executable(resolved: &[String]) -> Option<String> {
    resolved
        .iter()
        .find(|path| {
            Path::new(path)
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
        })
        .cloned()
}

/// Turns a built-in adapter preset into a command [`build_stdio_command`] can
/// spawn unchanged (FR-016, AC-017) — EB T031.
///
/// Only a directly spawnable answer is `Ok`. [`resolve_npx`] falls back to a
/// `cmd.exe` composite that has to reach the child through `raw_arg`, a path the
/// stdio supervisor does not take, so that fallback is an error here: the
/// selector then shows install guidance instead of prefilling a command that
/// cannot start. An id that is not a preset is an error too, and an id that
/// failed [`valid_profile_id`] is never echoed back.
///
/// A bare-command preset (goose, gemini) goes through
/// [`first_spawnable_executable`]: `where.exe` lists the extension-less shim
/// first on a standard npm install, and neither that nor a `.cmd` can be
/// spawned without a shell (see there).
///
/// Error text carries no environment value and no path the user did not
/// install: the not-found case names the bare command token from the table, and
/// the shim case names the same token.
pub fn resolve_preset(id: &str) -> Result<ResolvedPresetCommand, String> {
    resolve_preset_with(id, resolve_npx, |token| {
        probe_preset_dependencies()
            .into_iter()
            .find(|probe| probe.token == token)
            .map(|probe| probe.resolved)
            .unwrap_or_default()
    })
}

/// [`resolve_preset`] with both lookups injected, so the `cmd.exe` rejection,
/// the shim-only rejection and the not-found branch are asserted without a
/// broken npm install and without a particular PATH.
///
/// `locate` returns every path `where.exe` reported for the token, in its order;
/// an empty list means no hit at all.
fn resolve_preset_with(
    id: &str,
    npx: impl FnOnce(&[String]) -> Result<ResolvedPresetCommand, String>,
    locate: impl FnOnce(&str) -> Vec<String>,
) -> Result<ResolvedPresetCommand, String> {
    if !valid_profile_id(id) {
        return Err("invalid preset id".to_string());
    }
    let preset =
        crate::backend_presets::preset(id).ok_or_else(|| format!("unknown preset id: {id}"))?;
    let args: Vec<String> = preset.args.iter().map(|arg| arg.to_string()).collect();
    if preset.command == crate::backend_presets::Dependency::Npx.token() {
        let resolved = npx(&args)?;
        if is_cmd_interpreter(&resolved.command) {
            return Err(CMD_SHIM_REJECTED.to_string());
        }
        return Ok(resolved);
    }
    let resolved = locate(preset.command);
    if resolved.is_empty() {
        return Err(format!("{} was not found on PATH", preset.command));
    }
    match first_spawnable_executable(&resolved) {
        Some(command) => Ok(ResolvedPresetCommand { command, args }),
        None => Err(preset_shim_not_spawnable(preset.command)),
    }
}

/// Whether `command` names the `cmd.exe` fallback: a `cmd.exe` basename in any
/// directory and any case. Only the basename counts, so a path that merely
/// contains `cmd.exe` as a directory is not mistaken for it.
fn is_cmd_interpreter(command: &str) -> bool {
    Path::new(command)
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("cmd.exe"))
}

/// `npx-cli.js` candidates beside the `npx` shim, in precedence order, keeping
/// only the ones that exist.
///
/// The npm bundle puts the script one level up from its own `bin` directory, so
/// a global install answers through `<dir>\node_modules\npm\bin\npx-cli.js`
/// while a copied-in shim may keep it as a sibling.
fn npx_cli_candidates(shim: &Path) -> Vec<PathBuf> {
    let Some(directory) = shim.parent() else {
        return Vec::new();
    };
    let candidates = [
        directory.join("npx-cli.js"),
        directory
            .join("node_modules")
            .join("npm")
            .join("bin")
            .join("npx-cli.js"),
    ];
    candidates
        .into_iter()
        .filter(|path| path.is_file())
        .collect()
}

/// `%SystemRoot%\System32\cmd.exe`, the only interpreter the fallback uses.
///
/// The path is fixed rather than searched for, exactly like `where.exe` above.
/// The error names this system path, which is no secret.
fn cmd_interpreter() -> Result<PathBuf, String> {
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let interpreter = Path::new(&system_root).join("System32").join("cmd.exe");
    if !interpreter.is_file() {
        return Err(format!(
            "cmd.exe was not found at {}",
            interpreter.display()
        ));
    }
    Ok(interpreter)
}

/// The fallback argv: `["/d", "/s", "/c", composite]`.
fn cmd_wrapper_argv(program: &Path, args: &[String]) -> Result<(PathBuf, Vec<String>), String> {
    let interpreter = cmd_interpreter()?;
    let composite = cmd_composite(program, args)?;
    Ok((
        interpreter,
        vec![
            "/d".to_string(),
            "/s".to_string(),
            "/c".to_string(),
            composite,
        ],
    ))
}

/// A ready fallback command for `program`.
///
/// The composite is appended with `raw_arg` so Rust's argv re-quoting cannot
/// inject backslashes before the quotes `cmd.exe` has to strip itself.
#[cfg(windows)]
fn cmd_wrapper_command(program: &Path, args: &[String]) -> Result<Command, String> {
    use std::os::windows::process::CommandExt;

    let (interpreter, argv) = cmd_wrapper_argv(program, args)?;
    let Some((composite, switches)) = argv.split_last() else {
        return Err("the cmd.exe wrapper produced no arguments".to_string());
    };
    let mut command = crate::platform::quiet_command(&interpreter);
    command.args(switches).raw_arg(composite);
    Ok(command)
}

/// The `/c` composite: every token quoted, the program and all arguments joined
/// with single spaces, then one outer pair of double quotes.
///
/// `/s` strips exactly that outer pair, so `cmd.exe` is left with the quoted
/// tokens and nothing unquoted. No shell fragment is ever concatenated outside
/// the quotes, and [`quote_cmd_token`] rejects the values that could break out
/// of them.
fn cmd_composite(program: &Path, args: &[String]) -> Result<String, String> {
    let program = path_text(program, "the command path")?;
    let mut quoted = Vec::with_capacity(args.len() + 1);
    quoted.push(quote_cmd_token(&program, 0)?);
    for (index, argument) in args.iter().enumerate() {
        quoted.push(quote_cmd_token(argument, index + 1)?);
    }
    Ok(format!("\"{}\"", quoted.join(" ")))
}

/// One `cmd.exe` token, double-quoted unconditionally.
///
/// Spaces and the metacharacters `& | < > ^ ( )` are literal inside quotes, so
/// quoting everything costs nothing. The characters that cannot be made literal
/// are rejected instead: `"` cannot be escaped reliably by `cmd.exe`, `%` would
/// expand an environment variable, `!` is the delayed-expansion trigger, and a
/// control character (CR, LF, BEL, ...) would split or garble the line. The
/// error names the 1-based argument index and never the value; index 0 is the
/// program path.
fn quote_cmd_token(token: &str, position: usize) -> Result<String, String> {
    let unquotable =
        |character: char| matches!(character, '"' | '%' | '!') || character.is_control();
    if token.chars().any(unquotable) {
        return Err(if position == 0 {
            "the command path contains a character cmd.exe cannot quote".to_string()
        } else {
            format!("argument {position} contains a character cmd.exe cannot quote")
        });
    }
    if token.is_empty() {
        return Ok("\"\"".to_string());
    }
    Ok(format!("\"{token}\""))
}

/// A path as UTF-8 text for argv, without echoing the path on failure.
fn path_text(path: &Path, label: &str) -> Result<String, String> {
    path.to_str()
        .map(str::to_string)
        .ok_or_else(|| format!("{label} is not valid UTF-8"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-backend-{}-{}-{name}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn corrupt_backups(root: &Path) -> Vec<PathBuf> {
        let mut backups: Vec<PathBuf> = fs::read_dir(root)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                let name = path.file_name().unwrap().to_string_lossy();
                name.starts_with(CORRUPT_PREFIX) && name.ends_with(".json")
            })
            .collect();
        backups.sort();
        backups
    }

    fn profile(id: &str, transport: BackendTransport) -> BackendProfile {
        BackendProfile {
            id: id.to_string(),
            name: format!("{id} profile"),
            transport,
            trusted_hash: None,
        }
    }

    fn sample_file() -> BackendsFile {
        BackendsFile {
            version: BACKENDS_VERSION,
            active_id: "ssh-dev".to_string(),
            profiles: vec![
                profile("bundled", BackendTransport::Bundled),
                BackendProfile {
                    id: "ssh-dev".to_string(),
                    name: "Dev host".to_string(),
                    transport: BackendTransport::Ssh {
                        host: "dev.example.com".to_string(),
                        user: "zoder".to_string(),
                        port: 2222,
                        identity_file: Some("C:\\Users\\demo\\.ssh\\id_ed25519".to_string()),
                        remote_command: "goose acp".to_string(),
                        remote_workspace: "/srv/app".to_string(),
                        connect_timeout_ms: 10_000,
                    },
                    trusted_hash: Some("f2ca1bb6c7e907d06dafe4687e579fce".to_string()),
                },
            ],
        }
    }

    #[test]
    fn round_trips_every_transport() {
        for transport in [
            BackendTransport::Bundled,
            BackendTransport::Stdio {
                command: "C:\\tools\\goose.exe".to_string(),
                args: vec!["acp".to_string(), "--verbose".to_string()],
                cwd: "C:\\work".to_string(),
                env_names: vec!["GOOSE_MODE".to_string()],
            },
            BackendTransport::WebSocket {
                url: "wss://agent.example.com/acp".to_string(),
                token_ref: Some("zoder.backend.ws.token".to_string()),
            },
            BackendTransport::Ssh {
                host: "dev.example.com".to_string(),
                user: "zoder".to_string(),
                port: 2222,
                identity_file: Some("C:\\Users\\demo\\.ssh\\id_ed25519".to_string()),
                remote_command: "goose acp".to_string(),
                remote_workspace: "/srv/app".to_string(),
                connect_timeout_ms: 10_000,
            },
        ] {
            let profile = profile("p1", transport);
            let json = serde_json::to_string(&profile).unwrap();
            let parsed: BackendProfile = serde_json::from_str(&json).unwrap();
            assert_eq!(parsed, profile);
        }

        let file = sample_file();
        let json = serde_json::to_string(&file).unwrap();
        let parsed: BackendsFile = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, file);
    }

    #[test]
    fn uses_camel_case_wire_names() {
        let file = sample_file();
        let json = serde_json::to_string(&file).unwrap();
        for needle in [
            "\"version\":1",
            "\"activeId\":\"ssh-dev\"",
            "\"trustedHash\":\"f2ca1bb6c7e907d06dafe4687e579fce\"",
            "\"kind\":\"bundled\"",
            "\"kind\":\"ssh\"",
            "\"identityFile\":",
            "\"remoteCommand\":",
            "\"remoteWorkspace\":",
            "\"connectTimeoutMs\":10000",
        ] {
            assert!(json.contains(needle), "{needle} missing from {json}");
        }

        let stdio = serde_json::to_string(&BackendTransport::Stdio {
            command: "goose".to_string(),
            args: Vec::new(),
            cwd: "C:\\work".to_string(),
            env_names: vec!["GOOSE_MODE".to_string()],
        })
        .unwrap();
        assert!(stdio.contains("\"kind\":\"stdio\""), "{stdio}");
        assert!(stdio.contains("\"envNames\":"), "{stdio}");

        let web_socket = serde_json::to_string(&BackendTransport::WebSocket {
            url: "wss://example.com/acp".to_string(),
            token_ref: Some("ref".to_string()),
        })
        .unwrap();
        assert!(
            web_socket.contains("\"kind\":\"webSocket\""),
            "{web_socket}"
        );
        assert!(web_socket.contains("\"tokenRef\":\"ref\""), "{web_socket}");

        // Optional fields may be omitted on the wire.
        let minimal: BackendTransport =
            serde_json::from_str(r#"{"kind":"webSocket","url":"ws://127.0.0.1:8123/acp"}"#)
                .unwrap();
        assert_eq!(
            minimal,
            BackendTransport::WebSocket {
                url: "ws://127.0.0.1:8123/acp".to_string(),
                token_ref: None,
            }
        );
    }

    #[test]
    fn missing_file_returns_the_default_without_a_backup() {
        let root = temp_root("missing");
        let file = load(&root).unwrap();
        assert_eq!(file, BackendsFile::default());
        assert_eq!(file.version, BACKENDS_VERSION);
        assert_eq!(file.active_id, BUNDLED_ID);
        assert!(file.profiles.is_empty());
        assert!(corrupt_backups(&root).is_empty());
        assert!(!backends_path(&root).exists());

        // A missing directory is not an error and is not created by reads.
        let absent = root.join("not-created");
        assert_eq!(load(&absent).unwrap(), BackendsFile::default());
        assert!(!absent.exists());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn corrupt_json_is_backed_up_and_replaced_by_the_default() {
        let root = temp_root("corrupt");
        let path = backends_path(&root);
        fs::write(&path, b"{ not json").unwrap();

        assert_eq!(load(&root).unwrap(), BackendsFile::default());

        let backups = corrupt_backups(&root);
        assert_eq!(backups.len(), 1, "{backups:?}");
        assert_eq!(fs::read(&backups[0]).unwrap(), b"{ not json");
        assert!(!path.exists());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn unknown_version_is_backed_up_and_replaced_by_the_default() {
        let root = temp_root("version");
        let path = backends_path(&root);
        let newer = r#"{"version":2,"activeId":"ssh-dev","profiles":[]}"#;
        fs::write(&path, newer).unwrap();

        assert_eq!(load(&root).unwrap(), BackendsFile::default());

        let backups = corrupt_backups(&root);
        assert_eq!(backups.len(), 1, "{backups:?}");
        assert_eq!(fs::read_to_string(&backups[0]).unwrap(), newer);
        assert!(!path.exists());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn oversized_file_is_treated_as_corrupt() {
        let root = temp_root("oversize");
        let path = backends_path(&root);
        fs::write(&path, vec![b' '; MAX_BYTES + 1]).unwrap();

        assert_eq!(load(&root).unwrap(), BackendsFile::default());

        let backups = corrupt_backups(&root);
        assert_eq!(backups.len(), 1, "{backups:?}");
        assert_eq!(
            fs::metadata(&backups[0]).unwrap().len(),
            (MAX_BYTES + 1) as u64
        );
        assert!(!path.exists());

        // Exactly at the cap is still read when the JSON is valid.
        let mut padded = br#"{"version":1,"activeId":"bundled","profiles":[]}"#.to_vec();
        padded.resize(MAX_BYTES, b' ');
        fs::write(&path, &padded).unwrap();
        assert_eq!(load(&root).unwrap(), BackendsFile::default());
        assert!(path.exists());
        assert_eq!(corrupt_backups(&root).len(), 1);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn oversized_file_is_quarantined_from_metadata_alone() {
        let root = temp_root("oversize-metadata");
        let path = backends_path(&root);

        // Missing and small files are under the cap.
        assert!(!exceeds_cap(&path));
        fs::write(&path, b"{}").unwrap();
        assert!(!exceeds_cap(&path));
        fs::remove_file(&path).unwrap();

        // A sparse file: its length is known from metadata, so the cap applies
        // before anything is read into memory.
        let file = fs::File::create(&path).unwrap();
        file.set_len(MAX_BYTES as u64 + 1).unwrap();
        drop(file);
        assert!(exceeds_cap(&path));

        assert_eq!(load(&root).unwrap(), BackendsFile::default());

        let backups = corrupt_backups(&root);
        assert_eq!(backups.len(), 1, "{backups:?}");
        assert_eq!(
            fs::metadata(&backups[0]).unwrap().len(),
            MAX_BYTES as u64 + 1
        );
        assert!(!path.exists());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn saves_atomically_and_reloads_the_same_file() {
        let base = temp_root("save");
        let root = base.join("nested").join("Zoder");
        let file = sample_file();

        save(&root, &file).unwrap();

        let path = backends_path(&root);
        let parsed: BackendsFile = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(parsed, file);
        assert_eq!(load(&root).unwrap(), file);
        assert!(!fs::read_dir(&root)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));

        save(&root, &BackendsFile::default()).unwrap();
        assert_eq!(load(&root).unwrap(), BackendsFile::default());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        assert!(corrupt_backups(&root).is_empty());

        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn rejects_writes_that_exceed_the_read_cap() {
        let root = temp_root("oversize-write");
        let file = BackendsFile {
            version: BACKENDS_VERSION,
            active_id: "big".to_string(),
            profiles: vec![profile(
                "big",
                BackendTransport::Stdio {
                    command: "goose".to_string(),
                    args: vec!["x".repeat(MAX_BYTES)],
                    cwd: "C:\\work".to_string(),
                    env_names: Vec::new(),
                },
            )],
        };

        assert!(save(&root, &file).is_err());
        assert!(!backends_path(&root).exists());
        fs::remove_dir_all(root).ok();
    }

    // ---- EB T007: profile validation and persistence ------------------------

    fn stdio_transport(command: &str) -> BackendTransport {
        BackendTransport::Stdio {
            command: command.to_string(),
            args: vec!["acp".to_string()],
            cwd: "C:\\work".to_string(),
            env_names: vec!["GOOSE_MODE".to_string()],
        }
    }

    fn ws_transport(url: &str) -> BackendTransport {
        BackendTransport::WebSocket {
            url: url.to_string(),
            token_ref: Some("zoder.backend.ws.token".to_string()),
        }
    }

    /// TECH.md:48 now requires the identity path to *exist as a file* (metadata only --
    /// `validate_profile` never opens it), so the shared SSH fixture points at a real
    /// regular file instead of the fictional `C:\Users\demo` path it used to carry.
    fn ssh_identity_file() -> String {
        let root = temp_root("ssh-identity-fixture");
        let key = root.join("id_ed25519");
        fs::write(&key, "not a real key\n").unwrap();
        key.to_string_lossy().into_owned()
    }

    fn ssh_transport() -> BackendTransport {
        BackendTransport::Ssh {
            host: "dev.example.com".to_string(),
            user: "zoder".to_string(),
            port: 2222,
            identity_file: Some(ssh_identity_file()),
            remote_command: "goose acp".to_string(),
            remote_workspace: "/srv/app".to_string(),
            connect_timeout_ms: 10_000,
        }
    }

    fn ws_with_token_ref(url: &str, token_ref: Option<&str>) -> BackendTransport {
        BackendTransport::WebSocket {
            url: url.to_string(),
            token_ref: token_ref.map(str::to_string),
        }
    }

    #[test]
    fn accepts_every_valid_transport() {
        for (id, transport) in [
            ("local-goose", BackendTransport::Bundled),
            ("stdio-a", stdio_transport("C:\\tools\\goose.exe")),
            ("ws-loopback", ws_transport("ws://127.0.0.1:8123/acp")),
            ("ws-localhost", ws_transport("ws://localhost:8123/acp")),
            ("ws-remote", ws_transport("wss://agent.example.com/acp")),
            ("ssh-dev", ssh_transport()),
        ] {
            let problems = validate_profile(&profile(id, transport.clone()));
            assert!(problems.is_empty(), "{id} {transport:?}: {problems:?}");
        }

        // An empty working directory and an omitted token reference are allowed.
        let mut transport = stdio_transport("goose");
        if let BackendTransport::Stdio { cwd, .. } = &mut transport {
            cwd.clear();
        }
        assert!(validate_profile(&profile("no-cwd", transport)).is_empty());
        assert!(validate_profile(&profile(
            "no-ref",
            ws_with_token_ref("wss://agent.example.com/acp", None)
        ))
        .is_empty());
    }

    #[test]
    fn rejects_invalid_and_reserved_ids() {
        for id in [
            "",
            "Upper",
            "-leading",
            ".leading",
            "with space",
            "has/slash",
            "中文 id",
            "trailing ",
        ] {
            let problems = validate_profile(&profile(id, BackendTransport::Bundled));
            assert!(
                problems.iter().any(|problem| problem.contains("后端 id")),
                "{id:?} was accepted: {problems:?}"
            );
        }

        let too_long = "a".repeat(MAX_ID_CHARS + 1);
        let problems = validate_profile(&profile(&too_long, BackendTransport::Bundled));
        assert!(
            !problems.is_empty(),
            "a {MAX_ID_CHARS}-plus id was accepted"
        );

        // Exactly at the cap, and every allowed separator, is fine.
        let longest = "a".repeat(MAX_ID_CHARS);
        let mut at_the_cap = profile(&longest, BackendTransport::Bundled);
        at_the_cap.name = "cap".to_string();
        assert!(validate_profile(&at_the_cap).is_empty());
        assert!(validate_profile(&profile("a0.b_c-d", BackendTransport::Bundled)).is_empty());

        let problems = validate_profile(&profile(BUNDLED_ID, BackendTransport::Bundled));
        assert!(
            problems.iter().any(|problem| problem.contains("保留")),
            "{problems:?}"
        );
    }

    #[test]
    fn rejects_an_unusable_name() {
        for name in ["", "   ", "na\u{0}me", "line\nbreak"] {
            let mut candidate = profile("named", BackendTransport::Bundled);
            candidate.name = name.to_string();
            assert!(
                !validate_profile(&candidate).is_empty(),
                "{name:?} was accepted"
            );
        }

        let mut candidate = profile("named", BackendTransport::Bundled);
        candidate.name = "名".repeat(MAX_NAME_CHARS + 1);
        assert!(!validate_profile(&candidate).is_empty());

        candidate.name = "名".repeat(MAX_NAME_CHARS);
        assert!(validate_profile(&candidate).is_empty());
    }

    #[test]
    fn rejects_control_characters_and_an_empty_stdio_command() {
        let mut argument = stdio_transport("C:\\tools\\goose.exe");
        if let BackendTransport::Stdio { args, .. } = &mut argument {
            args.push("--flag=a\u{7}b".to_string());
        }

        let mut cwd = stdio_transport("C:\\tools\\goose.exe");
        if let BackendTransport::Stdio { cwd: directory, .. } = &mut cwd {
            directory.push('\n');
        }

        for (label, transport) in [
            ("empty", stdio_transport("   ")),
            ("command", stdio_transport("C:\\tools\\go\u{0}ose.exe")),
            ("argument", argument),
            ("cwd", cwd),
        ] {
            let problems = validate_profile(&profile("stdio", transport));
            assert!(!problems.is_empty(), "{label} was accepted");
        }
    }

    #[test]
    fn rejects_invalid_environment_names() {
        for name in ["", "BAD=NAME", "A\u{0}B"] {
            let mut transport = stdio_transport("C:\\tools\\goose.exe");
            if let BackendTransport::Stdio { env_names, .. } = &mut transport {
                env_names.push(name.to_string());
            }
            let problems = validate_profile(&profile("env", transport));
            assert!(
                problems
                    .iter()
                    .any(|problem| problem.contains("环境变量名")),
                "{name:?} was accepted: {problems:?}"
            );
        }
    }

    #[test]
    fn rejects_websocket_targets_the_bridge_would_refuse() {
        for (label, url) in [
            ("unparseable", "not a url"),
            ("scheme", "http://agent.example.com/acp"),
            ("no-host", "wss://"),
            ("userinfo", "wss://user:pass@agent.example.com/acp"),
            ("fragment", "wss://agent.example.com/acp#ticket"),
            ("token-query", "wss://agent.example.com/acp?token=abc"),
            (
                "access-token",
                "wss://agent.example.com/acp?Access_Token=abc",
            ),
            ("secret-query", "wss://agent.example.com/acp?x=1&secret=abc"),
            ("plaintext-remote", "ws://agent.example.com/acp"),
        ] {
            let problems = validate_profile(&profile("remote", ws_transport(url)));
            assert!(!problems.is_empty(), "{label} ({url}) was accepted");
        }

        // A non-token query survives untouched.
        assert!(validate_profile(&profile(
            "remote",
            ws_transport("wss://agent.example.com/acp?mode=fast")
        ))
        .is_empty());
    }

    #[test]
    fn treats_token_ref_as_a_name_only() {
        // A pasted token is a secret, not a reference: rejected, never echoed.
        let secret = "a1b2c3d4".repeat(MAX_TOKEN_REF_CHARS / 4);
        let problems = validate_profile(&profile(
            "remote",
            ws_with_token_ref("wss://agent.example.com/acp", Some(&secret)),
        ));
        assert!(
            problems.iter().any(|problem| problem.contains("凭据名")),
            "{problems:?}"
        );
        for problem in &problems {
            assert!(
                !problem.contains("a1b2c3d4"),
                "the problem echoed the token"
            );
        }

        for reference in ["", "has space", "token/with/slash", "token=value"] {
            let problems = validate_profile(&profile(
                "remote",
                ws_with_token_ref("wss://agent.example.com/acp", Some(reference)),
            ));
            assert!(!problems.is_empty(), "{reference:?} was accepted");
        }

        let longest = "z".repeat(MAX_TOKEN_REF_CHARS);
        assert!(validate_profile(&profile(
            "remote",
            ws_with_token_ref("wss://agent.example.com/acp", Some(&longest))
        ))
        .is_empty());
    }

    #[test]
    fn rejects_ssh_that_could_not_connect() {
        let mut host = ssh_transport();
        if let BackendTransport::Ssh {
            host: host_name, ..
        } = &mut host
        {
            host_name.clear();
        }

        let mut user = ssh_transport();
        if let BackendTransport::Ssh { user: name, .. } = &mut user {
            *name = "  ".to_string();
        }

        let mut port = ssh_transport();
        if let BackendTransport::Ssh { port: number, .. } = &mut port {
            *number = 0;
        }

        let mut command = ssh_transport();
        if let BackendTransport::Ssh { remote_command, .. } = &mut command {
            remote_command.clear();
        }

        for (label, transport) in [
            ("host", host),
            ("user", user),
            ("port", port),
            ("command", command),
        ] {
            let problems = validate_profile(&profile("ssh", transport));
            assert!(!problems.is_empty(), "{label} was accepted");
        }

        let mut controls = ssh_transport();
        if let BackendTransport::Ssh {
            host,
            identity_file,
            remote_workspace,
            ..
        } = &mut controls
        {
            host.push('\u{1}');
            *identity_file = Some("C:\\keys\\id\u{7}".to_string());
            remote_workspace.push('\n');
        }
        let problems = validate_profile(&profile("ssh", controls));
        assert_eq!(
            problems
                .iter()
                .filter(|problem| problem.contains("控制字符"))
                .count(),
            3,
            "{problems:?}"
        );
    }

    /// NFR-002 / AC-003: every option-leading SSH field value is refused, and the
    /// sentence never echoes the value (NFR-005: it may be a key path).
    ///
    /// The five fields are NOT five equivalent vectors, and a reviewer who can only
    /// reproduce an injection from two of them has confirmed the code, not found a
    /// fake test. Do not delete the unreachable cases -- they are the ones AC-003
    /// and NFR-002 literally name.
    ///
    /// - `user` and `remote_command` -- TRUE vectors. Each starts its own argv element
    ///   (`remote_ssh.rs` pushes `{user}@{host}`, then `remote_command`), so ssh's getopt
    ///   eats the value as an option.
    /// - `host` -- NOT a vector: a non-empty `user` always supplies the element's first
    ///   character, and an empty/blank `user` is rejected by this same function, so a
    ///   leading `-` here can never sit at an element start. Refused because AC-003
    ///   names the `host=-oProxyCommand=...` shape.
    /// - `identity_file` -- NOT a vector: it is pushed as the *argument* of `-i`, so
    ///   getopt takes it as a value. Measured with `ssh -G`: only `Warning: Identity
    ///   file ... not accessible`, with `user` and `hostname` unchanged. Refused as
    ///   NFR-002's own field list, i.e. depth.
    /// - `remote_workspace` -- never reaches the ssh argv at all; same depth rationale.
    ///
    /// Whether an injected option "takes effect" depends on which option it is, not on
    /// this rule: options outside `ssh_common_args`' hardening list land silently (see
    /// the comment on the check itself), and for listed ones the blocking is only
    /// OpenSSH's first-value-wins ordering -- an accident, not a mitigation.
    #[test]
    fn rejects_option_leading_ssh_field_values() {
        const PAYLOAD: &str = "-oProxyCommand=id>x";
        type FieldEdit = fn(&mut BackendTransport);

        let cases: [(&str, &str, FieldEdit); 5] = [
            ("用户名", "user", |transport| {
                if let BackendTransport::Ssh { user, .. } = transport {
                    *user = PAYLOAD.to_string();
                }
            }),
            ("主机名", "host", |transport| {
                if let BackendTransport::Ssh { host, .. } = transport {
                    *host = PAYLOAD.to_string();
                }
            }),
            ("远程命令", "remote_command", |transport| {
                if let BackendTransport::Ssh { remote_command, .. } = transport {
                    *remote_command = PAYLOAD.to_string();
                }
            }),
            ("远程工作目录", "remote_workspace", |transport| {
                if let BackendTransport::Ssh {
                    remote_workspace, ..
                } = transport
                {
                    *remote_workspace = PAYLOAD.to_string();
                }
            }),
            ("私钥路径", "identity_file", |transport| {
                if let BackendTransport::Ssh { identity_file, .. } = transport {
                    *identity_file = Some(PAYLOAD.to_string());
                }
            }),
        ];

        for (label, field, inject) in cases {
            let mut transport = ssh_transport();
            inject(&mut transport);
            let problems = validate_profile(&profile("ssh", transport));
            assert!(
                problems.contains(&format!("SSH 后端的{label}不能以 - 开头")),
                "{field} carrying {PAYLOAD:?} was accepted: {problems:?}"
            );
            for problem in &problems {
                assert!(
                    !problem.contains("ProxyCommand") && !problem.contains("id>x"),
                    "the rejection echoed the submitted value: {problem}"
                );
            }
        }
    }

    /// TECH.md:48's four field rules, one rejection case each, plus the accepting
    /// shapes. Every rejection is also checked for value echo (NFR-005: an identity
    /// path or a host the user pasted may itself be sensitive) and for the four words
    /// `sanitize_stderr` keys on -- this message travels a different path than remote
    /// stderr, so a word like "identity" here buys nothing and only risks confusing
    /// the next reader about which layer filters what.
    #[test]
    fn rejects_ssh_fields_outside_the_spec_whitelist() {
        const SECRET: &str = "C:\\keys\\id_ed25519-secret";
        type FieldEdit = fn(&mut BackendTransport);
        let cases: [(&str, &str, FieldEdit); 5] = [
            ("用户名", "user", |transport| {
                if let BackendTransport::Ssh { user, .. } = transport {
                    *user = "a@b".to_string();
                }
            }),
            ("用户名", "user", |transport| {
                if let BackendTransport::Ssh { user, .. } = transport {
                    *user = "us er".to_string();
                }
            }),
            ("主机名", "host", |transport| {
                if let BackendTransport::Ssh { host, .. } = transport {
                    *host = "evil host.example.com".to_string();
                }
            }),
            ("主机名", "host", |transport| {
                if let BackendTransport::Ssh { host, .. } = transport {
                    *host = "[::1]".to_string();
                }
            }),
            ("私钥路径", "identity_file", move |transport| {
                if let BackendTransport::Ssh { identity_file, .. } = transport {
                    *identity_file = Some(SECRET.to_string());
                }
            }),
        ];

        for (label, field, inject) in cases {
            let mut transport = ssh_transport();
            inject(&mut transport);
            let problems = validate_profile(&profile("ssh", transport));
            assert!(
                problems.iter().any(|problem| problem.contains(label)),
                "{field} carrying a bad value was accepted: {problems:?}"
            );
            for problem in &problems {
                assert!(
                    !problem.contains(SECRET),
                    "the rejection echoed the submitted value: {problem}"
                );
            }
        }
    }

    /// `remote_workspace` relative -> silently re-based onto `/` by `resolve_within`'s
    /// closing `format!("/{}", ..)`, so the root the user named is not the root bound.
    #[test]
    fn rejects_relative_remote_workspace() {
        for value in ["srv", "./srv", "C:/srv", ""] {
            let mut transport = ssh_transport();
            if let BackendTransport::Ssh {
                remote_workspace, ..
            } = &mut transport
            {
                *remote_workspace = value.to_string();
            }
            let problems = validate_profile(&profile("ssh", transport));
            assert!(
                problems
                    .iter()
                    .any(|problem| problem == "SSH 后端的远程工作目录必须是 POSIX 绝对路径"),
                "{value:?} was accepted: {problems:?}"
            );
            assert!(
                !problems
                    .iter()
                    .any(|problem| problem.contains(value) && !value.is_empty()),
                "the rejection echoed the submitted path"
            );
        }
    }

    /// A directory is not a key, and neither is a name that does not exist; both are
    /// refused from metadata alone. NFR-004: nothing here opens the file.
    #[test]
    fn rejects_identity_that_is_not_a_regular_file() {
        let root = temp_root("identity-not-a-file");
        let directory = root.join("keys");
        fs::create_dir_all(&directory).unwrap();
        let missing = root.join("absent_ed25519");

        for value in [&directory, &missing] {
            let mut transport = ssh_transport();
            if let BackendTransport::Ssh { identity_file, .. } = &mut transport {
                *identity_file = Some(value.to_string_lossy().into_owned());
            }
            let problems = validate_profile(&profile("ssh", transport));
            assert!(
                problems
                    .iter()
                    .any(|problem| problem == "SSH 后端的私钥路径不存在，或不是普通文件"),
                "{value:?} was accepted: {problems:?}"
            );
            for problem in &problems {
                assert!(
                    !problem.contains("id_ed25519") && !problem.contains("keys"),
                    "the rejection echoed the key path: {problem}"
                );
            }
        }

        // And an omitted identity file stays legal -- ssh falls back to the agent.
        let mut none = ssh_transport();
        if let BackendTransport::Ssh { identity_file, .. } = &mut none {
            *identity_file = None;
        }
        assert!(validate_profile(&profile("ssh", none)).is_empty());
    }

    /// The accepting side of the same four rules: DNS names, IPv4 and IPv6 literals,
    /// the full `A-Za-z0-9._-` user set, and an absolute POSIX root.
    #[test]
    fn accepts_spec_whitelisted_ssh_field_shapes() {
        for host in [
            "dev.example.com",
            "localhost",
            "127.0.0.1",
            "::1",
            "fe80::1",
            "2001:db8:85a3::8a2e:370:7334",
        ] {
            let mut transport = ssh_transport();
            if let BackendTransport::Ssh { host: name, .. } = &mut transport {
                *name = host.to_string();
            }
            let problems = validate_profile(&profile("ssh", transport));
            assert!(problems.is_empty(), "{host} was rejected: {problems:?}");
        }

        for user in ["zoder", "A.Z_-9", "deploy_user"] {
            let mut transport = ssh_transport();
            if let BackendTransport::Ssh { user: name, .. } = &mut transport {
                *name = user.to_string();
            }
            let problems = validate_profile(&profile("ssh", transport));
            assert!(problems.is_empty(), "{user} was rejected: {problems:?}");
        }
    }

    /// The boundary shapes NFR-002's wording leaves open, pinned to what actually
    /// happens rather than to a guess: `"-"` and `"-p"` are still option-leading, so
    /// the same rule catches them. A *space*-leading value never reaches getopt --
    /// ssh walks past it into its own username validation and dies with
    /// `remote username contains invalid characters` (measured with `ssh -G`, exit
    /// 255). The leading-`-` rule itself therefore must NOT grow a trim.
    ///
    /// Such a value is nevertheless refused, and this used to assert the opposite:
    /// TECH.md:48's `^[A-Za-z0-9._-]+$` whitelist covers the whole field, so a space is
    /// out of the character set. The rejection now comes from the whitelist message, not
    /// from the `-` prefix rule -- asserted separately below so both invariants stay
    /// visible: the option rule stays trim-free, and the spec whitelist is what bites.
    #[test]
    fn option_leading_rule_covers_the_boundary_shapes() {
        for value in ["-", "-p"] {
            let mut transport = ssh_transport();
            if let BackendTransport::Ssh { user, .. } = &mut transport {
                *user = value.to_string();
            }
            let problems = validate_profile(&profile("ssh", transport));
            assert!(
                problems.contains(&"SSH 后端的用户名不能以 - 开头".to_string()),
                "{value:?} was accepted: {problems:?}"
            );
        }

        let mut space_leading = ssh_transport();
        if let BackendTransport::Ssh { user, .. } = &mut space_leading {
            *user = " -oProxyCommand=id>x".to_string();
        }
        let problems = validate_profile(&profile("ssh", space_leading));
        assert!(
            !problems.contains(&"SSH 后端的用户名不能以 - 开头".to_string()),
            "the rule is exactly NFR-002's `-` prefix; it must not grow a trim: {problems:?}"
        );
        assert!(
            problems.contains(&"SSH 后端的用户名只允许字母、数字、点、下划线和连字符".to_string()),
            "TECH.md:48's user whitelist must be what refuses a space: {problems:?}"
        );
    }

    #[test]
    fn upsert_appends_and_replaces_by_id() {
        let mut file = BackendsFile::default();

        upsert_profile(&mut file, profile("first", BackendTransport::Bundled)).unwrap();
        upsert_profile(&mut file, profile("second", stdio_transport("goose"))).unwrap();
        assert_eq!(file.profiles.len(), 2);
        assert_eq!(file.active_id, BUNDLED_ID);

        let mut replacement = profile("second", ws_transport("wss://agent.example.com/acp"));
        replacement.name = "改名的后端".to_string();
        upsert_profile(&mut file, replacement).unwrap();
        assert_eq!(file.profiles.len(), 2);
        assert_eq!(file.profiles[1].name, "改名的后端");
        assert!(matches!(
            file.profiles[1].transport,
            BackendTransport::WebSocket { .. }
        ));

        // An upsert never switches the active backend, not even its own.
        select_profile(&mut file, "first").unwrap();
        upsert_profile(&mut file, profile("first", ssh_transport())).unwrap();
        assert_eq!(file.active_id, "first");
    }

    #[test]
    fn upsert_rejects_an_invalid_profile_without_touching_the_file() {
        let mut file = sample_file();
        let before = file.clone();

        let error = upsert_profile(&mut file, profile("Bad Id", BackendTransport::Bundled))
            .expect_err("an invalid id must be refused");

        assert!(error.contains("后端 id"), "{error}");
        assert_eq!(file, before);
    }

    #[test]
    fn delete_refuses_the_bundled_profile_and_unknown_ids() {
        let mut file = sample_file();
        let before = file.clone();

        let error = delete_profile(&mut file, BUNDLED_ID).unwrap_err();
        assert!(error.contains("不能删除"), "{error}");
        let error = delete_profile(&mut file, "ghost").unwrap_err();
        assert!(error.contains("不存在"), "{error}");
        assert_eq!(file, before);
    }

    #[test]
    fn deleting_the_active_profile_falls_back_to_bundled() {
        let mut file = sample_file();
        assert_eq!(file.active_id, "ssh-dev");

        delete_profile(&mut file, "ssh-dev").unwrap();

        assert_eq!(file.active_id, BUNDLED_ID);
        assert_eq!(file.profiles.len(), 1);
        assert_eq!(active_kind(&file), "bundled");
    }

    #[test]
    fn deleting_another_profile_keeps_the_active_one() {
        let mut file = BackendsFile::default();
        upsert_profile(&mut file, profile("keep", ssh_transport())).unwrap();
        upsert_profile(&mut file, profile("drop", BackendTransport::Bundled)).unwrap();
        select_profile(&mut file, "keep").unwrap();

        delete_profile(&mut file, "drop").unwrap();

        assert_eq!(file.active_id, "keep");
        assert_eq!(file.profiles.len(), 1);
    }

    #[test]
    fn select_requires_an_existing_id_but_always_allows_bundled() {
        let mut file = sample_file();
        let error = select_profile(&mut file, "ghost").unwrap_err();
        assert!(error.contains("不存在"), "{error}");
        assert_eq!(file.active_id, "ssh-dev");

        select_profile(&mut file, "ssh-dev").unwrap();
        assert_eq!(file.active_id, "ssh-dev");

        // `bundled` needs no profile entry of its own.
        let mut empty = BackendsFile::default();
        select_profile(&mut empty, BUNDLED_ID).unwrap();
        assert_eq!(empty.active_id, BUNDLED_ID);
    }

    #[test]
    fn helpers_round_trip_through_the_file() {
        let root = temp_root("helpers-round-trip");

        let mut file = load(&root).unwrap();
        assert_eq!(file, BackendsFile::default());
        upsert_profile(&mut file, profile("stdio-a", stdio_transport("goose"))).unwrap();
        upsert_profile(&mut file, profile("ssh-dev", ssh_transport())).unwrap();
        select_profile(&mut file, "ssh-dev").unwrap();
        save(&root, &file).unwrap();

        let reloaded = load(&root).unwrap();
        assert_eq!(reloaded, file);
        assert_eq!(active_kind(&reloaded), "ssh");

        // The helpers accept what they themselves wrote.
        for existing in &reloaded.profiles {
            assert!(
                validate_profile(existing).is_empty(),
                "{} no longer validates",
                existing.id
            );
        }

        let mut reloaded = reloaded;
        delete_profile(&mut reloaded, "ssh-dev").unwrap();
        save(&root, &reloaded).unwrap();
        let after_delete = load(&root).unwrap();
        // Deleting the active profile falls back to the bundled backend.
        assert_eq!(after_delete.active_id, BUNDLED_ID);
        assert_eq!(after_delete.profiles.len(), 1);
        assert_eq!(active_kind(&after_delete), "bundled");
        assert_eq!(transport_kind(&after_delete.profiles[0].transport), "stdio");

        delete_profile(&mut reloaded, "stdio-a").unwrap();
        save(&root, &reloaded).unwrap();
        assert_eq!(load(&root).unwrap(), BackendsFile::default());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn active_kind_follows_the_active_profile() {
        let mut file = BackendsFile::default();
        assert_eq!(active_kind(&file), "bundled");
        assert_eq!(transport_kind(&BackendTransport::Bundled), "bundled");

        for (id, transport, kind) in [
            ("kind-bundled", BackendTransport::Bundled, "bundled"),
            ("kind-stdio", stdio_transport("goose"), "stdio"),
            (
                "kind-ws",
                ws_transport("wss://agent.example.com/acp"),
                "websocket",
            ),
            ("kind-ssh", ssh_transport(), "ssh"),
        ] {
            upsert_profile(&mut file, profile(id, transport)).unwrap();
            select_profile(&mut file, id).unwrap();
            assert_eq!(active_kind(&file), kind);
        }

        // A deleted or hand-edited active id degrades to the bundled backend.
        file.active_id = "ghost".to_string();
        assert_eq!(active_kind(&file), "bundled");
        assert_eq!(file.active_id, "ghost");
    }

    #[test]
    fn resolved_description_names_the_target_without_secrets() {
        let root = temp_root("resolved");

        // Stdio: an existing executable resolves to its absolute path, a missing
        // one stays as written (the existence check belongs to the spawn path).
        let executable = root.join("goose.exe");
        fs::write(&executable, b"x").unwrap();
        let resolved = resolved_description(&profile(
            "stdio",
            stdio_transport(&executable.to_string_lossy()),
        ));
        assert!(resolved.ends_with("goose.exe"), "{resolved}");
        assert!(Path::new(&resolved).is_absolute(), "{resolved}");
        let missing = "/opt/nowhere/goose";
        assert_eq!(
            resolved_description(&profile("stdio", stdio_transport(missing))),
            missing
        );

        // WebSocket: no userinfo, no fragment, no token query key.
        let resolved = resolved_description(&profile(
            "remote",
            ws_transport("wss://user:pass@agent.example.com/acp?token=topsecret&mode=fast"),
        ));
        for forbidden in ["topsecret", "pass", "user:"] {
            assert!(!resolved.contains(forbidden), "{forbidden} in {resolved}");
        }
        assert!(resolved.contains("agent.example.com"), "{resolved}");
        assert!(resolved.contains("mode=fast"), "{resolved}");
        // An unparseable URL keeps only the part before its query.
        assert_eq!(
            resolved_description(&profile("remote", ws_transport("goose acp?token=x"))),
            "goose acp"
        );

        assert_eq!(
            resolved_description(&profile("ssh", ssh_transport())),
            "zoder@dev.example.com:2222"
        );
        assert_eq!(
            resolved_description(&profile("local", BackendTransport::Bundled)),
            BUNDLED_ID
        );

        fs::remove_dir_all(root).ok();
    }

    /// The static helpers must never start the command they describe: the
    /// arguments would create a marker file if anything spawned them.
    #[test]
    fn validation_and_resolution_spawn_nothing() {
        let root = temp_root("no-spawn");
        let marker = root.join("spawned.txt");
        let command = PathBuf::from(
            std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string()),
        )
        .join("System32")
        .join("cmd.exe");
        let profile = profile(
            "no-spawn",
            BackendTransport::Stdio {
                command: command.to_string_lossy().into_owned(),
                args: vec![
                    "/d".to_string(),
                    "/c".to_string(),
                    format!("echo ran> {}", marker.display()),
                ],
                cwd: root.to_string_lossy().into_owned(),
                env_names: vec!["GOOSE_MODE".to_string()],
            },
        );

        assert!(validate_profile(&profile).is_empty());
        let resolved = resolved_description(&profile);
        assert!(resolved.to_lowercase().ends_with("cmd.exe"), "{resolved}");
        assert_eq!(profile_fingerprint(&profile).len(), 64);
        assert!(
            !marker.exists(),
            "the static helpers spawned the profile command"
        );

        fs::remove_dir_all(root).ok();
    }

    // ---- EB T018: the fingerprint (FR-012) and the initialize loop ----------

    fn stdio_command(command: &str) -> BackendProfile {
        profile("stdio", stdio_transport(command))
    }

    #[test]
    fn the_fingerprint_is_deterministic_and_ignores_credentials() {
        let base = stdio_command("C:\\tools\\goose.exe");
        assert_eq!(
            profile_fingerprint(&base),
            profile_fingerprint(&base.clone())
        );
        assert_eq!(profile_fingerprint(&base).len(), 64);
        assert!(profile_fingerprint(&base)
            .chars()
            .all(|character| character.is_ascii_hexdigit() && !character.is_ascii_uppercase()));

        // Renaming a profile (or giving it another id) does not change what it
        // would start, so it must not demand a new confirmation.
        let mut renamed = base.clone();
        renamed.id = "another-id".to_string();
        renamed.name = "改名的后端".to_string();
        assert_eq!(profile_fingerprint(&base), profile_fingerprint(&renamed));

        // Environment names are credential references, not the trusted command.
        let mut more_env = base.clone();
        if let BackendTransport::Stdio { env_names, .. } = &mut more_env.transport {
            env_names.push("GOOSE_DEBUG".to_string());
        }
        assert_eq!(profile_fingerprint(&base), profile_fingerprint(&more_env));

        // Neither a token in the URL query nor the credential reference is part
        // of the target.
        let ws = profile("ws", ws_transport("wss://agent.example.com/acp?mode=fast"));
        let mut with_credentials = ws.clone();
        if let BackendTransport::WebSocket { url, token_ref } = &mut with_credentials.transport {
            url.push_str("&token=topsecret");
            *token_ref = Some("another.token.reference".to_string());
        }
        assert_eq!(
            profile_fingerprint(&ws),
            profile_fingerprint(&with_credentials)
        );
    }

    #[test]
    fn the_fingerprint_changes_with_the_target() {
        let base = stdio_command("C:\\tools\\goose.exe");

        let mut extra_arg = base.clone();
        if let BackendTransport::Stdio { args, .. } = &mut extra_arg.transport {
            args.push("--verbose".to_string());
        }
        let mut other_cwd = base.clone();
        if let BackendTransport::Stdio { cwd, .. } = &mut other_cwd.transport {
            cwd.push_str("\\elsewhere");
        }
        assert_ne!(profile_fingerprint(&base), profile_fingerprint(&extra_arg));
        assert_ne!(profile_fingerprint(&base), profile_fingerprint(&other_cwd));

        for (left, right) in [
            (
                ws_transport("wss://agent.example.com/acp"),
                ws_transport("wss://agent.example.com/other"),
            ),
            (
                ws_transport("wss://agent.example.com/acp?mode=fast"),
                ws_transport("wss://agent.example.com/acp?mode=slow"),
            ),
        ] {
            assert_ne!(
                profile_fingerprint(&profile("ws", left)),
                profile_fingerprint(&profile("ws", right))
            );
        }

        let mut other_port = ssh_transport();
        if let BackendTransport::Ssh { port, .. } = &mut other_port {
            *port = 2223;
        }
        assert_ne!(
            profile_fingerprint(&profile("ssh", ssh_transport())),
            profile_fingerprint(&profile("ssh", other_port))
        );

        // The transport kind separates profiles that share their values.
        assert_ne!(
            profile_fingerprint(&profile("kind", BackendTransport::Bundled)),
            profile_fingerprint(&stdio_command("bundled"))
        );
    }

    /// The hash covers what the executable resolves to, not how the user typed
    /// it: an existing file hashes the same through a relative and an absolute
    /// path. `Cargo.toml` is used because it is relative to the test's working
    /// directory (the crate root) and always exists.
    #[test]
    fn an_existing_executable_hashes_the_same_relative_or_absolute() {
        let absolute = std::env::current_dir().unwrap().join("Cargo.toml");
        assert!(absolute.is_file(), "{} is missing", absolute.display());

        let relative = stdio_command("Cargo.toml");
        let resolved = stdio_command(&absolute.to_string_lossy());

        assert_eq!(
            profile_fingerprint(&relative),
            profile_fingerprint(&resolved)
        );
        // A command that does not exist stays as written and therefore differs.
        assert_ne!(
            profile_fingerprint(&relative),
            profile_fingerprint(&stdio_command("Cargo.toml.missing"))
        );
    }

    /// Runs [`await_initialize`] against a pipe that writes `lines`, and returns
    /// the outcome together with the request frame the loop wrote.
    fn run_protocol(lines: Vec<String>, timeout: Duration) -> (ProbeOutcome, String) {
        let (reader, mut peer) = std::io::pipe().unwrap();
        let writer = std::thread::spawn(move || {
            for line in lines {
                if peer.write_all(format!("{line}\n").as_bytes()).is_err() {
                    return;
                }
            }
            // Dropping `peer` closes the pipe: EOF unless the probe stopped first.
        });
        let mut request = Vec::new();
        let outcome = await_initialize(
            BufReader::new(reader),
            &mut request,
            Instant::now() + timeout,
            &AtomicBool::new(false),
        );
        let _ = writer.join();
        (outcome, String::from_utf8_lossy(&request).into_owned())
    }

    #[test]
    fn reads_the_response_past_log_noise_and_notifications() {
        let response = r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentInfo":{"name":"goose","version":"1.2.3"},"agentCapabilities":{"loadSession":true}}}"#;
        let (outcome, request) = run_protocol(
            vec![
                "goose starting up".to_string(),
                String::new(),
                r#"{"jsonrpc":"2.0","method":"session/update","params":{}}"#.to_string(),
                r#"{"jsonrpc":"2.0","id":7,"result":{}}"#.to_string(),
                "{not json".to_string(),
                response.to_string(),
            ],
            Duration::from_secs(5),
        );

        let ProbeOutcome::Completed(summary) = outcome else {
            panic!("{outcome:?}");
        };
        assert_eq!(summary.agent_name.as_deref(), Some("goose"));
        assert_eq!(summary.agent_version.as_deref(), Some("1.2.3"));
        assert_eq!(summary.protocol_version, Some(1));
        assert_eq!(
            summary.capabilities,
            Some(serde_json::json!({ "loadSession": true }))
        );

        // The frame is the one `ui/src/acp/connection.ts` sends, newline-framed.
        assert!(request.ends_with('\n'), "{request:?}");
        let sent: serde_json::Value = serde_json::from_str(request.trim()).unwrap();
        assert_eq!(sent, initialize_request());
    }

    #[test]
    fn a_minimal_result_leaves_the_missing_parts_empty() {
        let (outcome, _) = run_protocol(
            vec![r#"{"jsonrpc":"2.0","id":1,"result":{}}"#.to_string()],
            Duration::from_secs(5),
        );

        assert_eq!(outcome, ProbeOutcome::Completed(AgentSummary::default()));
    }

    #[test]
    fn an_error_response_fails_with_its_code() {
        let (outcome, _) = run_protocol(
            vec![
                r#"{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Method not found"}}"#
                    .to_string(),
            ],
            Duration::from_secs(5),
        );

        assert_eq!(
            outcome,
            ProbeOutcome::Failed("Method not found（code -32601）".to_string())
        );
    }

    #[test]
    fn an_upstream_that_exits_before_answering_fails() {
        let (outcome, _) = run_protocol(
            vec![r#"{"jsonrpc":"2.0","method":"session/update"}"#.to_string()],
            Duration::from_secs(5),
        );

        assert_eq!(outcome, ProbeOutcome::Failed(PROBE_CLOSED.to_string()));
    }

    #[test]
    fn an_empty_pipe_fails_without_waiting_for_the_deadline() {
        let started = Instant::now();
        let (outcome, _) = run_protocol(Vec::new(), Duration::from_secs(5));
        let waited = started.elapsed();

        assert_eq!(outcome, ProbeOutcome::Failed(PROBE_CLOSED.to_string()));
        // An EOF must end the probe at once, not consume the timeout budget.
        assert!(waited < Duration::from_secs(1), "the EOF took {waited:?}");
    }

    /// The in-loop cancel check, which the pre-set variant cannot reach: the peer
    /// stays silent, so only the poll during the wait can end the probe before the
    /// deadline.
    #[test]
    fn a_cancel_during_the_wait_returns_at_once() {
        let (reader, peer) = std::io::pipe().unwrap();
        let mut request = Vec::new();
        let cancel = Arc::new(AtomicBool::new(false));
        let trigger = Arc::clone(&cancel);
        let flagger = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            trigger.store(true, Ordering::SeqCst);
        });

        let started = Instant::now();
        let outcome = await_initialize(
            BufReader::new(reader),
            &mut request,
            started + Duration::from_secs(5),
            &cancel,
        );
        let waited = started.elapsed();
        drop(peer);
        flagger.join().unwrap();

        assert_eq!(outcome, ProbeOutcome::Cancelled);
        assert!(
            waited < Duration::from_secs(2),
            "the cancel waited {waited:?} of a 5 s budget"
        );
        // The cancel landed after the frame went out, so the loop was really the
        // thing that noticed it.
        assert!(!request.is_empty(), "the probe wrote no request frame");
    }

    /// Our id but no usable body: the frame arrived, so it is a parse failure
    /// rather than the timeout an unanswered upstream would produce.
    #[test]
    fn a_malformed_response_fails_instead_of_timing_out() {
        for line in [
            r#"{"jsonrpc":"2.0","id":1}"#,
            r#"{"jsonrpc":"2.0","id":1,"error":"not an object"}"#,
        ] {
            let started = Instant::now();
            let (outcome, _) = run_protocol(vec![line.to_string()], Duration::from_secs(5));

            assert_eq!(
                outcome,
                ProbeOutcome::Failed(PROBE_BAD_RESPONSE.to_string()),
                "{line}"
            );
            assert!(started.elapsed() < Duration::from_secs(1), "{line}");
        }
    }

    #[test]
    fn a_zero_timeout_is_a_timeout() {
        let (outcome, request) =
            run_protocol(vec!["still starting".to_string()], Duration::from_millis(0));

        assert_eq!(outcome, ProbeOutcome::Timeout);
        // The request is still written: the probe reports where it got to.
        assert!(!request.is_empty());
    }

    #[test]
    fn a_cancel_before_the_handshake_writes_nothing() {
        let (reader, peer) = std::io::pipe().unwrap();
        let mut request = Vec::new();

        let outcome = await_initialize(
            BufReader::new(reader),
            &mut request,
            Instant::now() + Duration::from_secs(5),
            &AtomicBool::new(true),
        );
        drop(peer);

        assert_eq!(outcome, ProbeOutcome::Cancelled);
        assert!(request.is_empty(), "a cancelled probe wrote a frame");
    }

    #[test]
    fn runaway_output_fails() {
        let (outcome, _) = run_protocol(
            vec!["x".repeat(PROBE_MAX_BYTES + 1)],
            Duration::from_secs(5),
        );

        assert_eq!(outcome, ProbeOutcome::Failed(PROBE_TOO_MUCH.to_string()));
    }

    // ---- EB T019: credential values for a stdio profile --------------------

    fn stdio_with_env_names(id: &str, names: &[&str]) -> BackendProfile {
        profile(
            id,
            BackendTransport::Stdio {
                command: "goose.exe".to_string(),
                args: vec!["acp".to_string()],
                cwd: "C:\\work".to_string(),
                env_names: names.iter().map(|name| name.to_string()).collect(),
            },
        )
    }

    /// Declaration order is kept, missing credentials are skipped and the values
    /// travel verbatim — and the lookup sees exactly the declared names.
    #[test]
    fn backend_env_values_keep_order_and_skip_missing_credentials() {
        let profile = stdio_with_env_names("env-values", &["FIRST", "SECOND", "THIRD"]);
        let asked = std::cell::RefCell::new(Vec::new());

        let values = backend_env_values(&profile, |name| {
            asked.borrow_mut().push(name.to_string());
            match name {
                "FIRST" => Some("one".to_string()),
                "THIRD" => Some("  three ".to_string()),
                _ => None,
            }
        });

        assert_eq!(*asked.borrow(), vec!["FIRST", "SECOND", "THIRD"]);
        assert_eq!(
            values,
            vec![
                ("FIRST".to_string(), "one".to_string()),
                ("THIRD".to_string(), "  three ".to_string()),
            ]
        );
    }

    /// A name the spawner would reject is never handed over and never looked up.
    #[test]
    fn backend_env_values_drop_invalid_declared_names() {
        let profile = stdio_with_env_names("env-invalid", &["GOOD", "BAD=NAME", ""]);
        let asked = std::cell::RefCell::new(Vec::new());

        let values = backend_env_values(&profile, |name| {
            asked.borrow_mut().push(name.to_string());
            Some("value".to_string())
        });

        assert_eq!(*asked.borrow(), vec!["GOOD"]);
        assert_eq!(values, vec![("GOOD".to_string(), "value".to_string())]);
    }

    /// Only a stdio profile has environment values at all, and an empty
    /// declaration list never reaches the broker.
    #[test]
    fn backend_env_values_are_empty_off_stdio_and_without_declarations() {
        let transports = [
            BackendTransport::Bundled,
            BackendTransport::WebSocket {
                url: "wss://agent.example.com/acp".to_string(),
                token_ref: Some("zoder.backend.remote.ws.token".to_string()),
            },
            BackendTransport::Ssh {
                host: "dev.example.com".to_string(),
                user: "zoder".to_string(),
                port: 2222,
                identity_file: None,
                remote_command: "goose acp".to_string(),
                remote_workspace: "/srv/app".to_string(),
                connect_timeout_ms: 10_000,
            },
            stdio_with_env_names("env-none", &[]).transport,
        ];

        for transport in transports {
            let asked = std::cell::Cell::new(0);
            let values = backend_env_values(&profile("env-empty", transport), |_| {
                asked.set(asked.get() + 1);
                Some("value".to_string())
            });
            assert!(values.is_empty(), "{values:?}");
            assert_eq!(
                asked.get(),
                0,
                "the broker was read for a profile without names"
            );
        }
    }

    /// The process layer needs a real Windows command interpreter, so its tests
    /// stay on Windows.
    #[cfg(windows)]
    mod process {
        use super::*;
        use std::cell::{Cell, RefCell};
        use std::ffi::OsStr;
        use std::sync::mpsc::Receiver;

        fn system32(name: &str) -> PathBuf {
            PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string()))
                .join("System32")
                .join(name)
        }

        fn stdio_profile(
            id: &str,
            command: &Path,
            args: &[&str],
            cwd: &Path,
            env_names: &[&str],
        ) -> BackendProfile {
            profile(
                id,
                BackendTransport::Stdio {
                    command: command.to_string_lossy().into_owned(),
                    args: args.iter().map(|arg| arg.to_string()).collect(),
                    cwd: cwd.to_string_lossy().into_owned(),
                    env_names: env_names.iter().map(|name| name.to_string()).collect(),
                },
            )
        }

        /// The shell is the direct child and the pinger is the grandchild that a
        /// broken job object would orphan. `timeout.exe` cannot be used here: it
        /// refuses to run with a redirected stdin, which a supervised backend
        /// always has.
        fn long_lived_profile(cwd: &Path) -> BackendProfile {
            stdio_profile(
                "long-lived",
                &system32("cmd.exe"),
                &["/d", "/c", "ping", "-n", "30", "127.0.0.1"],
                cwd,
                &[],
            )
        }

        fn wait_until(mut condition: impl FnMut() -> bool) -> bool {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                if condition() {
                    return true;
                }
                if Instant::now() >= deadline {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// Reads the pipe on its own thread. The first chunk proves that the
        /// grandchild is really running, and the EOF proves that the whole tree
        /// closed the write end: a survivor would keep it open.
        fn watch_stdout(mut pipe: ChildStdout) -> (Receiver<()>, Receiver<()>) {
            let (data_sender, data) = std::sync::mpsc::channel();
            let (closed_sender, closed) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let mut buffer = [0u8; 1024];
                let mut announced = false;
                loop {
                    match pipe.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(_) if !announced => {
                            announced = true;
                            let _ = data_sender.send(());
                        }
                        Ok(_) => {}
                    }
                }
                let _ = closed_sender.send(());
            });
            (data, closed)
        }

        /// Waits for the grandchild to start writing, so a tree test never passes
        /// just because the shell died before it spawned anything.
        fn wait_for_output(data: &Receiver<()>) {
            assert!(
                data.recv_timeout(Duration::from_secs(5)).is_ok(),
                "the grandchild never wrote anything"
            );
        }

        fn wait_for_eof(closed: &Receiver<()>, what: &str) {
            assert!(
                closed.recv_timeout(Duration::from_secs(5)).is_ok(),
                "{what} kept the pipe open"
            );
        }

        fn build(profile: &BackendProfile, env: &[(&str, &str)]) -> Result<Command, String> {
            let env: Vec<(String, String)> = env
                .iter()
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .collect();
            build_stdio_command(profile, &env)
        }

        #[test]
        fn rejects_a_missing_command() {
            let root = temp_root("missing-command");
            let profile = stdio_profile("missing", &root.join("nope.exe"), &[], &root, &[]);

            let error = build_stdio_command(&profile, &[]).unwrap_err();

            assert!(error.contains("does not exist"), "{error}");
            assert!(error.contains("missing"), "{error}");
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn rejects_a_directory_as_the_command() {
            let root = temp_root("directory-command");
            let profile = stdio_profile("directory", &root, &[], &root, &[]);

            let error = build_stdio_command(&profile, &[]).unwrap_err();

            assert!(error.contains("not a file"), "{error}");
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn rejects_a_missing_working_directory() {
            let root = temp_root("missing-cwd");
            let profile = stdio_profile(
                "cwd",
                &system32("cmd.exe"),
                &["/d", "/c", "exit"],
                &root.join("not-created"),
                &[],
            );

            let error = build_stdio_command(&profile, &[]).unwrap_err();

            assert!(
                error.contains("working directory does not exist"),
                "{error}"
            );
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn rejects_a_file_as_the_working_directory() {
            let root = temp_root("file-cwd");
            let file = root.join("file.txt");
            fs::write(&file, b"x").unwrap();
            let profile = stdio_profile("cwd", &system32("cmd.exe"), &[], &file, &[]);

            let error = build_stdio_command(&profile, &[]).unwrap_err();

            assert!(error.contains("not a directory"), "{error}");
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn accepts_an_empty_working_directory() {
            let profile = stdio_profile(
                "no-cwd",
                &system32("cmd.exe"),
                &["/d", "/c", "exit"],
                Path::new(""),
                &[],
            );

            let command = build_stdio_command(&profile, &[]).unwrap();

            assert!(command.get_current_dir().is_none());
        }

        #[test]
        fn rejects_control_characters_in_the_command_argv_and_cwd() {
            let root = temp_root("control-chars");
            let exe = system32("cmd.exe");
            let bad_path = root.join("cmd\u{1}.exe");
            let bad_cwd = root.join("work\u{7}");

            for profile in [
                stdio_profile("command", &bad_path, &[], &root, &[]),
                stdio_profile("argument", &exe, &["/d", "/c", "echo\u{0}hi"], &root, &[]),
                stdio_profile("cwd", &exe, &[], &bad_cwd, &[]),
            ] {
                let error = build_stdio_command(&profile, &[]).unwrap_err();
                assert!(error.contains("control character"), "{error}");
            }
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn rejects_invalid_or_undeclared_environment_pairs() {
            let root = temp_root("env-names");
            let exe = system32("cmd.exe");

            for declared in [&[""][..], &["BAD=NAME"][..], &["A\u{0}B"][..]] {
                let profile = stdio_profile("env", &exe, &[], &root, declared);
                let error = build_stdio_command(&profile, &[]).unwrap_err();
                assert!(
                    error.contains("invalid environment variable name"),
                    "{error}"
                );
            }

            let profile = stdio_profile("env", &exe, &[], &root, &["GOOSE_MODE"]);
            for (name, value, expected) in [
                ("", "x", "invalid environment variable name"),
                ("A=B", "x", "invalid environment variable name"),
                ("GOOSE_MODE", "va\0lue", "NUL character"),
                // A value the profile never declared must not be injected.
                ("UNDECLARED_VAR", "x", "does not declare"),
                // Being on `ENV_ALLOWLIST` is not a declaration: a pair naming an
                // allowlisted variable cannot replace the value Zoder passes on.
                ("PATH", "x", "does not declare"),
            ] {
                let error = build_stdio_command(&profile, &[(name.to_string(), value.to_string())])
                    .unwrap_err();
                assert!(error.contains(expected), "{name}: {error}");
            }
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn keeps_the_argv_an_array() {
            let root = temp_root("argv");
            let exe = system32("cmd.exe");
            let profile = stdio_profile(
                "argv",
                &exe,
                &["/d", "/c", "echo two  words", "--flag=a b"],
                &root,
                &[],
            );

            let command = build_stdio_command(&profile, &[]).unwrap();

            assert_eq!(command.get_program(), exe.as_os_str());
            assert_eq!(
                command.get_args().collect::<Vec<_>>(),
                vec![
                    OsStr::new("/d"),
                    OsStr::new("/c"),
                    OsStr::new("echo two  words"),
                    OsStr::new("--flag=a b"),
                ]
            );
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn drops_every_inherited_variable_outside_the_allowlist() {
            let root = temp_root("env-allowlist");
            std::env::set_var("ZODER_TEST_T003", "1");
            std::env::set_var("GOOSE_SERVER__SECRET_KEY", "secret-value");
            std::env::set_var("ANTHROPIC_API_KEY", "sk-test");
            let profile = stdio_profile("env", &system32("cmd.exe"), &[], &root, &[]);

            let command = build_stdio_command(&profile, &[]).unwrap();

            let names: Vec<String> = command
                .get_envs()
                .map(|(name, _)| name.to_string_lossy().into_owned())
                .collect();
            assert!(
                names.iter().any(|name| name.eq_ignore_ascii_case("PATH")),
                "{names:?}"
            );
            for name in &names {
                assert!(
                    ENV_ALLOWLIST
                        .iter()
                        .any(|allowed| allowed.eq_ignore_ascii_case(name)),
                    "{name} was inherited: {names:?}"
                );
            }
            for forbidden in [
                "ZODER_TEST_T003",
                "GOOSE_SERVER__SECRET_KEY",
                "ANTHROPIC_API_KEY",
            ] {
                assert!(
                    !names
                        .iter()
                        .any(|name| name.eq_ignore_ascii_case(forbidden)),
                    "{forbidden} was inherited: {names:?}"
                );
            }
            std::env::remove_var("ZODER_TEST_T003");
            std::env::remove_var("GOOSE_SERVER__SECRET_KEY");
            std::env::remove_var("ANTHROPIC_API_KEY");
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn injects_the_declared_environment_pairs() {
            let root = temp_root("env-pairs");
            let profile = stdio_profile(
                "env",
                &system32("cmd.exe"),
                &[],
                &root,
                &["GOOSE_MODE", "PATH"],
            );

            let command = build(&profile, &[("GOOSE_MODE", "acp")]).unwrap();

            let envs: Vec<(String, String)> = command
                .get_envs()
                .map(|(name, value)| {
                    (
                        name.to_string_lossy().into_owned(),
                        value
                            .map(|value| value.to_string_lossy().into_owned())
                            .unwrap_or_default(),
                    )
                })
                .collect();
            assert!(
                envs.contains(&("GOOSE_MODE".to_string(), "acp".to_string())),
                "{envs:?}"
            );
            // Declaring a name the allowlist already provides must not duplicate it.
            assert_eq!(
                envs.iter().filter(|(name, _)| name == "PATH").count(),
                1,
                "{envs:?}"
            );
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn a_supervised_child_sees_only_the_allowlisted_environment() {
            let root = temp_root("spawn-env");
            std::env::set_var("ZODER_TEST_T003", "1");
            std::env::set_var("GOOSE_SERVER__SECRET_KEY", "secret-value");
            std::env::set_var("OPENAI_API_KEY", "sk-test");
            let profile = stdio_profile(
                "env",
                &system32("cmd.exe"),
                &["/d", "/s", "/c", "set"],
                &root,
                &["GOOSE_MODE"],
            );

            let mut supervisor = StdioSupervisor::new();
            supervisor
                .start(&profile, &[("GOOSE_MODE".to_string(), "acp".to_string())])
                .unwrap();
            let mut stdout = supervisor.take_stdout().expect("stdout pipe");
            let mut output = String::new();
            stdout.read_to_string(&mut output).unwrap();
            supervisor.stop();

            for needle in ["PATH=", "GOOSE_MODE=acp"] {
                assert!(output.contains(needle), "{needle} missing from {output}");
            }
            for forbidden in [
                "ZODER_TEST_T003",
                "GOOSE_SERVER__SECRET_KEY",
                "OPENAI_API_KEY",
                "secret-value",
                "sk-test",
            ] {
                assert!(
                    !output.contains(forbidden),
                    "{forbidden} leaked into the child: {output}"
                );
            }
            std::env::remove_var("ZODER_TEST_T003");
            std::env::remove_var("GOOSE_SERVER__SECRET_KEY");
            std::env::remove_var("OPENAI_API_KEY");
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn dropping_the_supervisor_kills_the_process_tree() {
            let root = temp_root("drop-tree");
            let profile = long_lived_profile(&root);
            let mut supervisor = StdioSupervisor::new();
            supervisor.start(&profile, &[]).unwrap();
            assert!(supervisor.is_running());
            assert!(supervisor.pid().is_some());
            let (data, closed) = watch_stdout(supervisor.take_stdout().expect("stdout pipe"));
            wait_for_output(&data);

            drop(supervisor);

            wait_for_eof(&closed, "the process tree outlived the supervisor");
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn stopping_the_supervisor_kills_the_process_tree() {
            let root = temp_root("stop-tree");
            let profile = long_lived_profile(&root);
            let mut supervisor = StdioSupervisor::new();
            supervisor.start(&profile, &[]).unwrap();
            let (data, closed) = watch_stdout(supervisor.take_stdout().expect("stdout pipe"));
            wait_for_output(&data);

            supervisor.stop();

            assert!(!supervisor.is_running());
            assert!(supervisor.pid().is_none());
            wait_for_eof(&closed, "the process tree outlived the stop");
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn a_normally_spawned_child_is_tree_managed() {
            let root = temp_root("tree-managed");
            let profile = long_lived_profile(&root);
            let mut supervisor = StdioSupervisor::new();
            assert!(!supervisor.tree_managed());

            supervisor.start(&profile, &[]).unwrap();

            assert!(
                supervisor.tree_managed(),
                "the test environment could not attach the child to a job object"
            );
            supervisor.stop();
            assert!(
                !supervisor.tree_managed(),
                "a stopped child still claims a managed tree"
            );
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn starting_the_same_profile_again_replaces_the_first_child() {
            let root = temp_root("replace-child");
            let profile = long_lived_profile(&root);
            let mut supervisor = StdioSupervisor::new();
            supervisor.start(&profile, &[]).unwrap();
            let first_pid = supervisor.pid().expect("pid");
            let (data, closed) = watch_stdout(supervisor.take_stdout().expect("stdout pipe"));
            wait_for_output(&data);

            supervisor.start(&profile, &[]).unwrap();

            assert_ne!(supervisor.pid().expect("pid"), first_pid);
            assert!(supervisor.is_running());
            wait_for_eof(&closed, "the first child survived the restart");
            supervisor.stop();
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn keeps_a_bounded_tail_of_stderr() {
            let root = temp_root("stderr-tail");
            fs::write(root.join("noise.txt"), "x".repeat(STDERR_TAIL_BYTES * 2)).unwrap();
            let profile = stdio_profile(
                "noisy",
                &system32("cmd.exe"),
                &["/d", "/c", "type", "noise.txt", "1>&2"],
                &root,
                &[],
            );
            let mut supervisor = StdioSupervisor::new();
            supervisor.start(&profile, &[]).unwrap();

            assert!(
                wait_until(|| supervisor.stderr_tail().len() == STDERR_TAIL_BYTES),
                "stderr tail never filled: {}",
                supervisor.stderr_tail().len()
            );
            // A child that writes more than the pipe buffer would deadlock here if
            // stderr were not drained; it has to exit on its own.
            assert!(
                wait_until(|| !supervisor.is_running()),
                "the noisy child never exited"
            );

            let tail = supervisor.stderr_tail();
            assert_eq!(tail.len(), STDERR_TAIL_BYTES);
            assert!(
                tail.bytes().all(|byte| byte == b'x'),
                "tail was not raw output"
            );
            supervisor.stop();
            fs::remove_dir_all(root).ok();
        }

        fn fast_policy(attempts: usize) -> RetryPolicy {
            RetryPolicy {
                attempts,
                backoffs: vec![Duration::ZERO, Duration::ZERO],
            }
        }

        #[test]
        fn the_default_policy_matches_the_documented_budget() {
            let policy = RetryPolicy::default();

            assert_eq!(SPAWN_ATTEMPTS, 3);
            assert_eq!(SPAWN_BACKOFF_MS, [300, 600]);
            assert_eq!(policy.attempts, SPAWN_ATTEMPTS);
            assert_eq!(
                policy.backoffs,
                vec![Duration::from_millis(300), Duration::from_millis(600)]
            );
        }

        #[test]
        fn retries_twice_before_it_succeeds() {
            let cancel = AtomicBool::new(false);
            let calls = Cell::new(0);
            let factory = || {
                calls.set(calls.get() + 1);
                if calls.get() < 3 {
                    Err(format!("boom {}", calls.get()))
                } else {
                    Ok(StdioSupervisor::new())
                }
            };

            let mut supervisor = spawn_with_policy(factory, &cancel, &fast_policy(3)).unwrap();

            assert_eq!(calls.get(), 3);
            // The successful attempt handed back an untouched supervisor.
            assert!(!supervisor.is_running());
        }

        #[test]
        fn gives_up_after_three_attempts() {
            let cancel = AtomicBool::new(false);
            let calls = Cell::new(0);
            let factory = || -> Result<StdioSupervisor, String> {
                calls.set(calls.get() + 1);
                Err(format!("boom {}", calls.get()))
            };

            let error = spawn_with_policy(factory, &cancel, &fast_policy(3)).unwrap_err();

            assert_eq!(calls.get(), 3);
            assert_eq!(error, "boom 3");
            assert!(!is_cancelled(&error), "{error}");
        }

        #[test]
        fn a_cancel_before_the_first_attempt_starts_nothing() {
            let cancel = AtomicBool::new(true);
            let calls = Cell::new(0);
            let factory = || {
                calls.set(calls.get() + 1);
                Ok(StdioSupervisor::new())
            };

            let error = spawn_with_policy(factory, &cancel, &fast_policy(3)).unwrap_err();

            assert_eq!(calls.get(), 0);
            assert!(is_cancelled(&error), "{error}");
        }

        #[test]
        fn a_cancel_during_a_successful_attempt_terminates_the_child() {
            let root = temp_root("cancel-after-spawn");
            let profile = long_lived_profile(&root);
            let cancel = AtomicBool::new(false);
            let pipes: RefCell<Option<(Receiver<()>, Receiver<()>)>> = RefCell::new(None);

            let factory = || {
                let mut supervisor = StdioSupervisor::new();
                supervisor.start(&profile, &[])?;
                let (data, closed) = watch_stdout(supervisor.take_stdout().expect("stdout pipe"));
                wait_for_output(&data);
                *pipes.borrow_mut() = Some((data, closed));
                // The user cancels while the factory is inside a successful attempt.
                cancel.store(true, Ordering::SeqCst);
                Ok(supervisor)
            };

            let error = spawn_with_policy(factory, &cancel, &fast_policy(3)).unwrap_err();

            assert!(is_cancelled(&error), "{error}");
            let (_, closed) = pipes.into_inner().expect("stdout pipe");
            wait_for_eof(&closed, "the child outlived the cancelled spawn");
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn a_cancel_during_the_backoff_returns_immediately() {
            let cancel = Arc::new(AtomicBool::new(false));
            let policy = RetryPolicy {
                attempts: 3,
                backoffs: vec![Duration::from_secs(30)],
            };
            let trigger = Arc::clone(&cancel);
            let flagger = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(50));
                trigger.store(true, Ordering::SeqCst);
            });

            let started = Instant::now();
            let factory = || -> Result<StdioSupervisor, String> { Err("boom".to_string()) };
            let error = spawn_with_policy(factory, &cancel, &policy).unwrap_err();
            let waited = started.elapsed();

            assert!(is_cancelled(&error), "{error}");
            assert!(
                waited < Duration::from_secs(5),
                "the cancel waited {waited:?} for the backoff"
            );
            flagger.join().unwrap();
        }

        #[test]
        fn spawn_with_retry_returns_the_first_supervisor() {
            let cancel = AtomicBool::new(false);

            let mut supervisor = spawn_with_retry(|| Ok(StdioSupervisor::new()), &cancel).unwrap();

            assert!(!supervisor.is_running());
            assert!(supervisor.pid().is_none());
            assert!(supervisor.stderr_tail().is_empty());
        }

        // ---- EB T018: the probe against a real child ------------------------

        #[test]
        fn an_upstream_that_never_answers_times_out() {
            let root = temp_root("probe-timeout");
            let cancel = AtomicBool::new(false);

            let started = Instant::now();
            let outcome = probe_stdio(
                &long_lived_profile(&root),
                &[],
                Duration::from_millis(300),
                &cancel,
            );
            let waited = started.elapsed();

            assert_eq!(outcome, ProbeOutcome::Timeout);
            assert!(
                waited < Duration::from_secs(5),
                "the probe waited {waited:?} for a 300 ms timeout"
            );
            fs::remove_dir_all(root).ok();
        }

        /// A cancel set before the call must return at once and start nothing:
        /// the marker only appears if the profile's command really ran.
        #[test]
        fn a_cancelled_probe_starts_nothing() {
            let root = temp_root("probe-cancelled");
            let marker = root.join("spawned.txt");
            let echo = format!("echo ran> {}", marker.display());
            let profile = stdio_profile(
                "cancelled",
                &system32("cmd.exe"),
                &["/d", "/c", echo.as_str()],
                &root,
                &[],
            );
            let cancel = AtomicBool::new(true);

            let started = Instant::now();
            let outcome = probe_stdio(&profile, &[], Duration::from_secs(30), &cancel);
            let waited = started.elapsed();

            assert_eq!(outcome, ProbeOutcome::Cancelled);
            assert!(
                waited < Duration::from_secs(5),
                "a cancelled probe waited {waited:?}"
            );
            assert!(
                !marker.exists(),
                "a cancelled probe spawned the profile command"
            );
            fs::remove_dir_all(root).ok();
        }

        /// The user cancels while a real child is mid-handshake: the probe must
        /// report it long before the deadline instead of eating the whole budget.
        ///
        /// The child cannot be watched for death from here — `probe_stdio` owns
        /// the stdout handle, and an image-name `tasklist` probe would race the
        /// other `ping` tests running in parallel. The tree kill on drop is
        /// pinned by `dropping_the_supervisor_kills_the_process_tree`.
        #[test]
        fn a_cancel_during_the_wait_stops_a_live_child() {
            let root = temp_root("probe-cancel-live");
            let cancel = Arc::new(AtomicBool::new(false));
            let trigger = Arc::clone(&cancel);
            let flagger = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                trigger.store(true, Ordering::SeqCst);
            });

            let started = Instant::now();
            let outcome = probe_stdio(
                &long_lived_profile(&root),
                &[],
                Duration::from_secs(30),
                &cancel,
            );
            let waited = started.elapsed();
            flagger.join().unwrap();

            assert_eq!(outcome, ProbeOutcome::Cancelled);
            assert!(
                waited < Duration::from_secs(5),
                "the cancel waited {waited:?} of a 30 s budget"
            );
            fs::remove_dir_all(root).ok();
        }

        #[test]
        fn a_child_that_exits_before_answering_fails() {
            let root = temp_root("probe-exits");
            let profile = stdio_profile(
                "exits",
                &system32("cmd.exe"),
                &["/d", "/c", "echo hi"],
                &root,
                &[],
            );
            let cancel = AtomicBool::new(false);

            let outcome = probe_stdio(&profile, &[], Duration::from_secs(30), &cancel);

            assert_eq!(outcome, ProbeOutcome::Failed(PROBE_CLOSED.to_string()));
            fs::remove_dir_all(root).ok();
        }
    }

    /// `where.exe` writes CRLF on Windows; the parser has to cope with both line
    /// endings, padding, blank lines and the trailing newline.
    #[test]
    fn parses_where_output_into_trimmed_paths_in_order() {
        assert_eq!(
            parse_where_output(b"C:\\a\\goose.exe\r\nC:\\b\\goose.exe\r\n"),
            ["C:\\a\\goose.exe", "C:\\b\\goose.exe"]
        );
        assert_eq!(
            parse_where_output(b"  C:\\a\\node.exe  \n\tC:\\b\\node.exe\t\n\n   \n"),
            ["C:\\a\\node.exe", "C:\\b\\node.exe"]
        );
        assert_eq!(parse_where_output(b""), Vec::<String>::new());
        assert_eq!(parse_where_output(b"\r\n\r\n \r\n"), Vec::<String>::new());
    }

    /// A path can carry bytes that are not valid UTF-8: the decode is lossy, so
    /// one bad byte costs one replacement character instead of the whole answer.
    #[test]
    fn parses_lossy_bytes_without_panicking() {
        let mut output = b"C:\\tools\\".to_vec();
        output.extend_from_slice(&[0xff, 0xfe, 0x80]);
        output.extend_from_slice(b"\\goose.exe\r\n");

        let resolved = parse_where_output(&output);

        assert_eq!(resolved.len(), 1);
        assert!(resolved[0].starts_with("C:\\tools\\"), "{}", resolved[0]);
        assert!(resolved[0].ends_with("\\goose.exe"), "{}", resolved[0]);
    }

    #[test]
    fn keeps_at_most_eight_hits_in_order() {
        let output: String = (0..12)
            .map(|index| format!("C:\\tools\\{index}\\node.exe\r\n"))
            .collect();

        let resolved = parse_where_output(output.as_bytes());

        // A literal, not `WHERE_MAX_ENTRIES`: a drifted constant has to fail
        // this test rather than move the bound along with it.
        assert_eq!(resolved.len(), 8);
        assert_eq!(resolved[0], "C:\\tools\\0\\node.exe");
        assert_eq!(resolved[7], "C:\\tools\\7\\node.exe");
    }

    /// A runaway answer is cut before splitting, so a hit printed past the cap is
    /// never reported as if it had been.
    #[test]
    fn ignores_output_past_the_cap() {
        let long = "x".repeat(WHERE_MAX_BYTES + 1);
        let output = format!("{long}\r\nC:\\late\\node.exe\r\n");

        let resolved = parse_where_output(output.as_bytes());

        assert_eq!(resolved.len(), 1, "{resolved:?}");
        assert!(resolved[0].len() <= WHERE_MAX_BYTES);
    }

    /// `where.exe` writes its stdout in the OEM code page once the handle is a
    /// pipe, so the GBK bytes of a CJK user name have to come back as the
    /// original path. The code page is named instead of read from the host, so
    /// the assertion holds whichever page this machine uses.
    #[cfg(windows)]
    #[test]
    fn decodes_console_output_with_the_oem_code_page() {
        // 张 = D5 C5 and 三 = C8 FD in GBK (code page 936).
        let mut bytes = b"C:\\Users\\".to_vec();
        bytes.extend_from_slice(&[0xd5, 0xc5, 0xc8, 0xfd]);
        bytes.extend_from_slice(b"\\npx.cmd\r\n");

        assert_eq!(decode_console(&bytes, 936), "C:\\Users\\张三\\npx.cmd\r\n");
        // ASCII decodes identically whatever the page, and an empty pipe is an
        // empty string rather than a decode attempt.
        assert_eq!(
            decode_console(b"C:\\tools\\node.exe", 936),
            "C:\\tools\\node.exe"
        );
        assert_eq!(decode_console(b"", 936), "");
    }

    /// 65001 is a legal OEM code page: the strict UTF-8 retry has to return
    /// valid UTF-8 unchanged instead of mojibaking it through another page.
    #[cfg(windows)]
    #[test]
    fn decodes_valid_utf8_under_the_utf8_code_page() {
        let decoded = decode_console("C:\\工具\\node.exe".as_bytes(), 65001);

        assert_eq!(decoded, "C:\\工具\\node.exe");
        assert!(!decoded.contains('\u{fffd}'), "{decoded}");
    }

    /// Bytes no page accepts end in the lossy UTF-8 fallback: a replacement
    /// character where the bad bytes were, never a panic and never a dropped
    /// answer.
    #[cfg(windows)]
    #[test]
    fn falls_back_to_lossy_decoding_for_invalid_bytes() {
        // 0xFF is not a GBK lead byte and not a UTF-8 byte either.
        let bytes = [0xff, 0xfe];

        for codepage in [936, 65001] {
            let decoded = decode_console(&bytes, codepage);
            assert!(decoded.contains('\u{fffd}'), "{codepage}: {decoded}");
        }
    }

    /// End to end through the seam `probe_dependency` uses: a CJK path in OEM
    /// bytes has to survive the trim, the split and the cap as itself.
    #[cfg(windows)]
    #[test]
    fn parses_cjk_paths_decoded_from_the_oem_code_page() {
        let mut bytes = b"  C:\\Users\\".to_vec();
        bytes.extend_from_slice(&[0xd5, 0xc5, 0xc8, 0xfd]);
        bytes.extend_from_slice(b"\\npx.cmd  \r\nC:\\next\\npx.cmd\r\n");

        let resolved = parse_where_output_with_codepage(&bytes, 936);

        assert_eq!(resolved, ["C:\\Users\\张三\\npx.cmd", "C:\\next\\npx.cmd"]);
    }

    /// Availability is host-dependent, so only the shape is asserted here: one
    /// probe per table entry, in table order, asking each entry's `where_name()`.
    #[test]
    fn probes_every_dependency_in_table_order() {
        let probes = probe_preset_dependencies();

        assert_eq!(probes.len(), 4);
        assert_eq!(probes.len(), crate::backend_presets::Dependency::ALL.len());
        for (probe, dependency) in probes.iter().zip(crate::backend_presets::Dependency::ALL) {
            assert_eq!(probe.token, dependency.token());
            assert_eq!(probe.token, dependency.where_name());
        }
    }

    /// Only Windows has `where.exe`, so the tests that genuinely spawn it stay
    /// here.
    #[cfg(windows)]
    mod where_probe {
        use super::*;

        /// A name no PATH should hold: the probe has to come back empty rather
        /// than invent an answer, and it has to do so through a real spawn.
        #[test]
        fn probe_reports_an_absent_token_as_unavailable() {
            let token = format!("zoder-probe-nonexistent-{:08x}", std::process::id());

            let probe = probe_dependency(&token);

            assert_eq!(probe.token, token);
            assert!(!probe.available, "{:?}", probe.resolved);
            assert!(probe.resolved.is_empty());
        }

        /// `cmd.exe` sits in System32, which is always on PATH: a hit has to be
        /// reported as such, and every hit has to be an absolute path.
        #[test]
        fn probe_finds_the_command_interpreter() {
            let probe = probe_dependency("cmd");

            assert!(probe.available, "where.exe found no cmd.exe");
            assert!(!probe.resolved.is_empty());
            for path in &probe.resolved {
                assert!(
                    path.to_ascii_lowercase().ends_with("cmd.exe"),
                    "{path} is not cmd.exe"
                );
                assert!(Path::new(path).is_absolute(), "{path} is not absolute");
            }
        }
    }

    /// `quote_cmd_token` is pure, so the interesting tokens are covered without
    /// a process: everything `cmd.exe` treats literally inside quotes survives
    /// with its quotes, everything that would break out is rejected.
    #[test]
    fn quotes_cmd_tokens_and_keeps_literals_inside_the_quotes() {
        assert_eq!(quote_cmd_token("token", 1).unwrap(), "\"token\"");
        assert_eq!(quote_cmd_token("a b", 1).unwrap(), "\"a b\"");
        assert_eq!(quote_cmd_token("", 2).unwrap(), "\"\"");
        for token in ["&", "|", "<", ">", "^", "(", ")", "a&b|c", "<x>", "(y)"] {
            assert_eq!(
                quote_cmd_token(token, 1).unwrap(),
                format!("\"{token}\""),
                "{token} was not kept literal"
            );
        }
    }

    /// The four classes `cmd.exe` cannot take literally, and a control character
    /// beyond CR/LF. The error names the position and never the value.
    #[test]
    fn rejects_the_tokens_cmd_exe_cannot_quote() {
        for token in ["\"", "%", "!", "%PATH%", "a!b", "line\n", "line\r", "\u{7}"] {
            let error = quote_cmd_token(token, 3).unwrap_err();
            assert!(error.contains('3'), "{error} does not name the position");
            assert!(
                !error.contains('%') && !error.contains('!'),
                "{error} echoes the value"
            );
        }
        // The program path is position 0 and gets its own wording.
        let error = quote_cmd_token("50%", 0).unwrap_err();
        assert!(error.contains("command path"), "{error}");
    }

    /// `/s` strips exactly one outer pair of quotes, so the composite has to be
    /// one outer pair around quoted tokens, joined by single spaces, and must
    /// carry no backslash escaping of its own.
    #[test]
    fn builds_one_outer_quote_pair_around_the_quoted_tokens() {
        let composite = cmd_composite(
            Path::new("tools/npx.cmd"),
            &["a".to_string(), "b c".to_string()],
        )
        .unwrap();

        assert_eq!(
            composite,
            format!(
                "\"{}\"",
                ["\"tools/npx.cmd\"", "\"a\"", "\"b c\""].join(" ")
            )
        );
        assert_eq!(composite.matches('"').count(), 8);
        assert!(composite.starts_with('"') && composite.ends_with('"'));
        // The outer pair sits flush against the first and last token quotes:
        // `""<program>" "<a>""` is the shape `/s` is designed to unwrap.
        assert!(composite.starts_with("\"\"") && composite.ends_with("\"\""));
        assert!(!composite.contains('\\'), "{composite}");
    }

    /// The rejected classes reach the composite through the argument index, so a
    /// preset argument can never become shell syntax.
    #[test]
    fn composite_rejects_an_argument_it_cannot_quote() {
        let error = cmd_composite(
            Path::new("tools/npx.cmd"),
            &["ok".to_string(), "50%".to_string()],
        )
        .unwrap_err();

        assert!(error.contains('2'), "{error}");
        assert!(!error.contains('%'), "{error}");
    }

    /// Both scripts on disk: the sibling wins and the bundle copy stays second.
    #[test]
    fn finds_the_npx_script_next_to_the_shim_first() {
        let root = temp_root("npx-cli-sibling");
        let shim = root.join("npx.cmd");
        fs::write(&shim, "").unwrap();
        let sibling = root.join("npx-cli.js");
        fs::write(&sibling, "").unwrap();
        let nested = root
            .join("node_modules")
            .join("npm")
            .join("bin")
            .join("npx-cli.js");
        fs::create_dir_all(nested.parent().unwrap()).unwrap();
        fs::write(&nested, "").unwrap();

        // Both exist, so the precedence order itself is what is asserted.
        assert_eq!(npx_cli_candidates(&shim), vec![sibling, nested]);
        fs::remove_dir_all(root).ok();
    }

    /// A global npm install keeps only the bundle copy, which is a valid answer.
    #[test]
    fn finds_the_npx_script_in_the_npm_bundle() {
        let root = temp_root("npx-cli-nested");
        let shim = root.join("npx.cmd");
        fs::write(&shim, "").unwrap();
        let nested = root
            .join("node_modules")
            .join("npm")
            .join("bin")
            .join("npx-cli.js");
        fs::create_dir_all(nested.parent().unwrap()).unwrap();
        fs::write(&nested, "").unwrap();

        assert_eq!(npx_cli_candidates(&shim), vec![nested]);
        fs::remove_dir_all(root).ok();
    }

    /// Neither exists: an empty list, which pushes `resolve_npx` onto the
    /// `cmd.exe` wrapper.
    #[test]
    fn finds_no_npx_script_without_one_on_disk() {
        let root = temp_root("npx-cli-absent");
        let shim = root.join("npx.cmd");
        fs::write(&shim, "").unwrap();

        assert!(npx_cli_candidates(&shim).is_empty());
        fs::remove_dir_all(root).ok();
    }

    /// The wrapper has to survive a real spawn, not just a string comparison:
    /// the temp directory name carries a space, the program path is therefore
    /// spaced, one argument is spaced and one carries an unquoted `&`. All three
    /// have to arrive at the program literally.
    #[cfg(windows)]
    mod cmd_wrapper {
        use super::*;

        /// Reports its first two arguments between brackets. `set` with quotes
        /// keeps the `&` out of the parse, and delayed expansion prints the value
        /// without re-parsing it.
        const PROBE: &str = "@echo off\r\n\
setlocal enabledelayedexpansion\r\n\
set \"ARG1=%~1\"\r\n\
set \"ARG2=%~2\"\r\n\
echo ARG1=[!ARG1!]\r\n\
echo ARG2=[!ARG2!]\r\n";

        #[test]
        fn delivers_spaces_a_spaced_program_and_a_metacharacter_literally() {
            let root = temp_root("npx wrapper");
            let program = root.join("probe.cmd");
            fs::write(&program, PROBE).unwrap();

            let child = cmd_wrapper_command(&program, &["a b".to_string(), "c&d".to_string()])
                .unwrap()
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let output = child.wait_with_output().unwrap();
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);

            assert!(output.status.success(), "{stdout:?} {stderr:?}");
            assert!(stdout.contains("ARG1=[a b]"), "{stdout:?}");
            assert!(stdout.contains("ARG2=[c&d]"), "{stdout:?}");
            fs::remove_dir_all(root).ok();
        }

        /// Availability is host-dependent, so only the shape is asserted: the
        /// command is an existing file and, in the preferred form, the first
        /// argument is the `npx-cli.js` that sits beside it.
        #[test]
        fn resolves_the_npx_preset_on_this_host() {
            let resolved = resolve_npx(&["-y".to_string(), "@x@1.0.0".to_string()]).unwrap();

            assert!(
                Path::new(&resolved.command).is_file(),
                "{} is not a file",
                resolved.command
            );
            let preferred = Path::new(&resolved.command)
                .file_name()
                .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("node.exe"));
            if preferred {
                assert!(
                    resolved.args[0]
                        .to_ascii_lowercase()
                        .ends_with("npx-cli.js"),
                    "{}",
                    resolved.args[0]
                );
                assert!(Path::new(&resolved.args[0]).is_file());
                assert_eq!(resolved.args.len(), 3);
                assert_eq!(resolved.args[1], "-y");
                assert_eq!(resolved.args[2], "@x@1.0.0");
            } else {
                assert_eq!(resolved.args[0], "/d");
                assert_eq!(resolved.args[1], "/s");
                assert_eq!(resolved.args[2], "/c");
                assert!(resolved.args[3].starts_with('"'));
                assert!(resolved.args[3].ends_with('"'));
            }
        }
    }

    /// EB T031: the preset → form prefill. Both lookups are injected, so the
    /// refusal branches are asserted without a broken npm install and without a
    /// particular PATH; only the last case spawns anything.
    mod preset_resolution {
        use super::*;

        /// The preferred `npx` answer: `node.exe` plus the script, then `args`.
        fn node_with_cli(args: &[String]) -> ResolvedPresetCommand {
            let mut argv = vec![r"C:\node\node_modules\npm\bin\npx-cli.js".to_string()];
            argv.extend(args.iter().cloned());
            ResolvedPresetCommand {
                command: r"C:\node\node.exe".to_string(),
                args: argv,
            }
        }

        #[test]
        fn hands_the_preset_arguments_to_npx_and_keeps_its_answer() {
            let resolved = resolve_preset_with(
                "codex",
                |args| {
                    assert_eq!(args.len(), 2);
                    assert_eq!(args[0], "-y");
                    assert_eq!(args[1], "@agentclientprotocol/codex-acp@2.13.0");
                    Ok(node_with_cli(args))
                },
                |_| panic!("an npx preset must not locate its bare command token"),
            )
            .unwrap();

            assert_eq!(resolved.command, r"C:\node\node.exe");
            assert!(
                resolved.args[0]
                    .to_ascii_lowercase()
                    .ends_with("npx-cli.js"),
                "{}",
                resolved.args[0]
            );
            assert_eq!(resolved.args[1], "-y");
            assert_eq!(resolved.args[2], "@agentclientprotocol/codex-acp@2.13.0");
        }

        /// The carried-over ruling: the `cmd.exe` composite cannot be spawned
        /// through plain argv, so it is an error rather than a prefill.
        #[test]
        fn refuses_the_cmd_exe_fallback_instead_of_prefilling_it() {
            let fallback = ResolvedPresetCommand {
                command: r"C:\Windows\System32\CMD.EXE".to_string(),
                args: vec![
                    "/d".to_string(),
                    "/s".to_string(),
                    "/c".to_string(),
                    "\"C:\\node\\npx.cmd\" \"-y\"".to_string(),
                ],
            };

            let error =
                resolve_preset_with("claude-code", |_| Ok(fallback), |_| Vec::new()).unwrap_err();

            assert_eq!(error, CMD_SHIM_REJECTED);
        }

        /// Only the basename counts, and any case does: a directory that merely
        /// is named `cmd.exe` is not the interpreter.
        #[test]
        fn only_a_cmd_exe_basename_counts_as_the_fallback() {
            assert!(is_cmd_interpreter(r"C:\Windows\System32\cmd.exe"));
            assert!(is_cmd_interpreter(r"C:\Windows\System32\CMD.EXE"));
            assert!(!is_cmd_interpreter(r"C:\cmd.exe\node.exe"));
            assert!(!is_cmd_interpreter("node.exe"));
            assert!(!is_cmd_interpreter("cmd"));
            assert!(!is_cmd_interpreter(""));
        }

        /// I1: `where.exe` lists the extension-less POSIX shim first on a
        /// standard npm install, so taking the first hit would hand
        /// `build_stdio_command` something `Command` cannot start. The `.exe`
        /// is picked wherever it sits in the list.
        #[test]
        fn picks_the_first_spawnable_executable_and_ignores_shims() {
            let all_shim_shapes = [
                r"C:\npm\gemini".to_string(),
                r"C:\npm\gemini.cmd".to_string(),
                r"C:\npm\gemini.bat".to_string(),
                r"C:\npm\gemini.ps1".to_string(),
            ];
            assert_eq!(first_spawnable_executable(&all_shim_shapes), None);

            let with_exe = [
                r"C:\npm\gemini".to_string(),
                r"C:\npm\gemini.cmd".to_string(),
                r"C:\npm\gemini.exe".to_string(),
            ];
            assert_eq!(
                first_spawnable_executable(&with_exe),
                Some(r"C:\npm\gemini.exe".to_string())
            );

            // Case-insensitive, ASCII style: `where.exe` echoes what is on disk.
            assert_eq!(
                first_spawnable_executable(&[r"C:\tools\GEMINI.EXE".to_string()]),
                Some(r"C:\tools\GEMINI.EXE".to_string())
            );
            // A batch file never qualifies, even when it is the only hit.
            assert_eq!(
                first_spawnable_executable(&[r"C:\npm\gemini.cmd".to_string()]),
                None
            );
            assert_eq!(first_spawnable_executable(&[]), None);
        }

        #[test]
        fn prefills_a_located_preset_command_with_its_arguments() {
            let resolved = resolve_preset_with(
                "gemini",
                |_| panic!("gemini is not an npx preset"),
                |token| {
                    assert_eq!(token, "gemini");
                    vec![r"C:\tools\gemini.exe".to_string()]
                },
            )
            .unwrap();

            assert_eq!(resolved.command, r"C:\tools\gemini.exe");
            assert_eq!(resolved.args.len(), 1);
            assert_eq!(resolved.args[0], "--acp");
        }

        /// I1: hits, but none of them a `.exe`. No shell exists on this branch,
        /// so the preset is unusable and the error names only the table token.
        #[test]
        fn refuses_a_preset_that_resolved_only_to_shims() {
            let error = resolve_preset_with(
                "gemini",
                |_| panic!("gemini is not an npx preset"),
                |_| {
                    vec![
                        r"C:\Users\me\AppData\Roaming\npm\gemini".to_string(),
                        r"C:\Users\me\AppData\Roaming\npm\gemini.cmd".to_string(),
                    ]
                },
            )
            .unwrap_err();

            assert_eq!(
                error,
                "gemini resolved only to a shim that Zoder cannot start; install a build that provides a .exe"
            );
            assert!(!error.contains(r"C:\Users"), "{error} leaks a path");
        }

        #[test]
        fn reports_a_preset_command_that_is_not_on_path() {
            let error = resolve_preset_with(
                "goose",
                |_| panic!("goose is not an npx preset"),
                |_| Vec::new(),
            )
            .unwrap_err();

            assert_eq!(error, "goose was not found on PATH");
        }

        /// An id that is not a preset is an error, and an id that fails the
        /// format check is never echoed back.
        #[test]
        fn rejects_an_unknown_preset_id_without_echoing_an_invalid_one() {
            assert_eq!(
                resolve_preset("nope").unwrap_err(),
                "unknown preset id: nope"
            );
            let error = resolve_preset("Nope!").unwrap_err();
            assert_eq!(error, "invalid preset id");
            assert!(!error.contains("Nope"), "{error} echoes the id");
        }

        /// The real path on a Windows host with Node.js installed. Same
        /// assumption as `resolves_the_npx_preset_on_this_host` above: without
        /// Node the preset is unusable and this host cannot run the UI suite
        /// either.
        #[cfg(windows)]
        #[test]
        fn resolves_a_known_npx_preset_on_this_host() {
            let resolved = resolve_preset("claude-code").unwrap();

            assert!(
                Path::new(&resolved.command).is_file(),
                "{} is not a file",
                resolved.command
            );
            assert!(
                !is_cmd_interpreter(&resolved.command),
                "{}",
                resolved.command
            );
            assert!(
                resolved.args[0]
                    .to_ascii_lowercase()
                    .ends_with("npx-cli.js"),
                "{}",
                resolved.args[0]
            );
            assert_eq!(resolved.args[1], "-y");
            assert_eq!(
                resolved.args[2],
                "@agentclientprotocol/claude-agent-acp@0.116.0"
            );
        }

        /// The real path for a bare-command preset on this Windows host, which
        /// installs goose as `goose.exe` through winget. This is the I1
        /// regression guard: the answer must be the `.exe`, never the
        /// extension-less shim `where.exe` may list first. Gemini is not
        /// required here — a standard npm install of it resolves to a shim and
        /// is deliberately unavailable (see `PRESET_SHIM_NOT_SPAWNABLE`).
        #[cfg(windows)]
        #[test]
        fn resolves_the_goose_preset_to_a_spawnable_exe_on_this_host() {
            let resolved = resolve_preset("goose").unwrap();

            assert!(
                resolved.command.to_ascii_lowercase().ends_with(".exe"),
                "{} is not spawnable",
                resolved.command
            );
            assert!(
                Path::new(&resolved.command).is_file(),
                "{} is not a file",
                resolved.command
            );
            assert_eq!(resolved.args, vec!["acp".to_string()]);
        }
    }
}
