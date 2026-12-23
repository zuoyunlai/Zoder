#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

pub const BACKENDS_FILE: &str = "backends.json";
pub const BACKENDS_VERSION: u32 = 1;
/// The bundled goose sidecar keeps its existing start path.
pub const BUNDLED_ID: &str = "bundled";
/// Anything larger is treated as corrupt instead of parsed.
pub const MAX_BYTES: usize = 64 * 1024;
pub(crate) const CORRUPT_PREFIX: &str = "backends.corrupt-";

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
    /// Terminal-hosted CLI agent (Phase 5 / FR-018): no structured ACP, shown
    /// as a visible raw terminal plus a cleansed transcript.
    Terminal {
        command: String,
        args: Vec<String>,
        cwd: String,
        env_names: Vec<String>,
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
    /// Adapter preset this profile was created from (`backend_presets::id`).
    /// Capabilities and directories such as skill projection targets resolve
    /// from this declaration instead of matching the instance id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
}

/// Npm package name of a scoped `name@version` specifier, if the argument is
/// one (e.g. `@agentclientprotocol/claude-agent-acp@0.116.0`).
fn preset_package(arg: &str) -> Option<&str> {
    let rest = arg.strip_prefix('@')?;
    match rest.rfind('@') {
        Some(index) => Some(&arg[..index + 1]),
        None => Some(arg),
    }
}

/// The preset a profile declares, or — for legacy profiles saved before
/// `preset` was recorded — a conservative inference from its argv: an exact
/// match against a preset's args, or a preset's scoped npm package at any
/// version. Arbitrary commands never map to a preset.
pub fn effective_preset(profile: &BackendProfile) -> Option<&'static str> {
    if let Some(declared) = profile.preset.as_deref() {
        return crate::backend_presets::BACKEND_PRESETS
            .iter()
            .find(|preset| preset.id == declared)
            .map(|preset| preset.id);
    }
    match &profile.transport {
        BackendTransport::Bundled => Some("goose"),
        BackendTransport::Stdio { args, .. } => {
            let presets = &crate::backend_presets::BACKEND_PRESETS;
            if let Some(preset) = presets.iter().find(|preset| {
                preset.args.len() == args.len()
                    && preset.args.iter().zip(args).all(|(a, b)| *a == b.as_str())
            }) {
                return Some(preset.id);
            }
            presets
                .iter()
                .find(|preset| {
                    preset.args.iter().any(|preset_arg| {
                        let package = match preset_package(preset_arg) {
                            Some(package) => package,
                            None => return false,
                        };
                        args.iter().any(|arg| preset_package(arg) == Some(package))
                    })
                })
                .map(|preset| preset.id)
        }
        _ => None,
    }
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

pub(crate) fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// A corrupt file must never be silently overwritten, but a failed backup must
/// not stop the app from falling back to the bundled backend either.
pub(crate) fn backup_corrupt(path: &Path) {
    let backup = path.with_file_name(format!("{CORRUPT_PREFIX}{}.json", now_secs()));
    if let Err(error) = crate::fsutil::backup_corrupt(path, &backup) {
        crate::log_warn!(
            "backend",
            "failed to back up corrupt {}: {error}",
            path.display()
        );
        return;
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
pub(crate) fn exceeds_cap(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|metadata| metadata.len() > MAX_BYTES as u64)
}

pub(crate) fn load_file(path: &Path) -> Result<BackendsFile, String> {
    let corrupt = |reason: &str| {
        crate::log_warn!(
            "backend",
            "{} {reason}; using the bundled backend",
            path.display()
        );
        backup_corrupt(path);
        BackendsFile::default()
    };
    let bytes = match crate::fsutil::read_capped(path, MAX_BYTES) {
        Ok(crate::fsutil::CappedRead::Missing) => return Ok(BackendsFile::default()),
        Ok(crate::fsutil::CappedRead::TooLarge) => return Ok(corrupt("exceeds 64 KiB")),
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        Err(error) => return Err(format!("无法读取后端配置：{error}")),
    };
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
pub(crate) const ENV_ALLOWLIST: [&str; 10] = [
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
pub const STDERR_TAIL_BYTES: usize = crate::process_util::STDERR_LIMIT_BYTES;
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
pub(crate) fn valid_ssh_user(user: &str) -> bool {
    !user.is_empty()
        && user.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
}

/// TECH.md:48 -- `host` is a DNS name or an IPv4/IPv6 literal, nothing else. Brackets
/// and `%zone` suffixes are refused: ssh takes a bare literal here.
pub(crate) fn valid_ssh_host(host: &str) -> bool {
    if host.parse::<std::net::Ipv4Addr>().is_ok() || host.parse::<std::net::Ipv6Addr>().is_ok() {
        return true;
    }
    valid_dns_name(host)
}

pub(crate) fn valid_dns_name(host: &str) -> bool {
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

pub(crate) fn contains_control_char(value: &str) -> bool {
    value.chars().any(|character| character.is_control())
}

/// The environment-name rule the spawner, the profile validation and the
/// credential commands all share: non-empty, no `=`, no NUL.
pub(crate) fn valid_env_name(name: &str) -> bool {
    !name.is_empty() && !name.contains('=') && !name.contains('\0')
}

pub(crate) fn check_env_name(profile: &BackendProfile, name: &str) -> Result<(), String> {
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
pub(crate) const MAX_ID_CHARS: usize = 64;
pub(crate) const MAX_NAME_CHARS: usize = 64;
/// A credential *reference* is a name, not the secret, so only the length window
/// and the character class can be checked.
pub(crate) const MAX_TOKEN_REF_CHARS: usize = 128;
/// `acp_bridge` owns the dial-time policy; these are the query keys it refuses to
/// dial (EB T004/T005). A profile carrying one is rejected here rather than
/// displayed without it.
pub(crate) const TOKEN_QUERY_KEYS: [&str; 3] = ["token", "access_token", "secret"];
/// The hosts `acp_bridge` accepts for a plaintext `ws://` upstream.
pub(crate) const LOOPBACK_HOSTS: [&str; 3] = ["127.0.0.1", "localhost", "::1"];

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

pub(crate) fn valid_token_ref(reference: &str) -> bool {
    !reference.is_empty()
        && reference.chars().count() <= MAX_TOKEN_REF_CHARS
        && reference.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | ':' | '-')
        })
}

pub(crate) fn is_token_query_key(key: &str) -> bool {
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
            "「{BUNDLED_ID}」是 goose（内置）的保留 id，不能用作自定义后端"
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
        BackendTransport::Terminal {
            command,
            args,
            cwd,
            env_names,
        } => {
            if command.trim().is_empty() {
                problems.push("终端托管后端的命令不能为空".to_string());
            }
            if contains_control_char(command) {
                problems.push("终端托管后端的命令包含控制字符".to_string());
            }
            for (index, argument) in args.iter().enumerate() {
                if contains_control_char(argument) {
                    problems.push(format!("终端托管后端的第 {} 个参数包含控制字符", index + 1));
                }
            }
            if contains_control_char(cwd) {
                problems.push("终端托管后端的工作目录包含控制字符".to_string());
            }
            for name in env_names {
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
        return Err(format!("「{BUNDLED_ID}」是 goose（内置），不能删除"));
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
        BackendTransport::Terminal { .. } => "terminal",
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
pub(crate) fn display_url(url: &str) -> String {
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
pub(crate) fn resolve_stdio_executable(command: &str) -> String {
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
        BackendTransport::Terminal { command, .. } => resolve_stdio_executable(command),
    }
}

/// Separates the hashed components. U+001F is a control character, which
/// `validate_profile` refuses in every stdio argument and in the working
/// directory, so one value cannot be shifted across a boundary to forge a
/// second profile with the same canonical string — see the precondition on
/// [`profile_fingerprint`].
pub(crate) const FINGERPRINT_SEPARATOR: char = '\u{1f}';

/// Lowercase hex SHA-256, the form `trusted_hash` is stored in.
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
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
        BackendTransport::Terminal {
            command, args, cwd, ..
        } => {
            components.push(transport_kind(&profile.transport).to_string());
            components.push(resolve_stdio_executable(command));
            components.extend(args.iter().cloned());
            components.push(cwd.clone());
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
    build_stdio_command_with_env(profile, env, |name| std::env::var_os(name))
}

pub(crate) fn build_stdio_command_with_env(
    profile: &BackendProfile,
    env: &[(String, String)],
    mut lookup: impl FnMut(&str) -> Option<OsString>,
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
        if let Some(value) = lookup(name) {
            built.env(name, value);
        }
    }
    for (name, value) in env {
        built.env(name, value);
    }
    Ok(built)
}

/// The values for a stdio or terminal-hosted profile's declared `env_names`,
/// in declaration order.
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
    let env_names = match &profile.transport {
        BackendTransport::Stdio { env_names, .. }
        | BackendTransport::Terminal { env_names, .. } => env_names,
        _ => return Vec::new(),
    };
    env_names
        .iter()
        .filter(|name| check_env_name(profile, name).is_ok())
        .filter_map(|name| lookup(name).map(|value| (name.clone(), value)))
        .collect()
}
