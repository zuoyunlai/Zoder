//! Backend profiles and their versioned `backends.json` storage.
//!
//! This module is storage only: spawning transports, Tauri commands and secret
//! handling arrive in later tasks. Callers pass the app data root
//! (`crate::data_root()?`), so the file lands next to the other Zoder stores in
//! `%LOCALAPPDATA%\Zoder`.

// The Tauri commands that read and write this profile file land with EB T007;
// until they exist nothing outside the tests references this module.
#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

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
}
