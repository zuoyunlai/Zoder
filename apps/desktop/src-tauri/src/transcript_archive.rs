use crate::fsutil::fnv_hex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_ARCHIVE_BYTES: usize = 16 * 1024 * 1024;
const MAX_ARCHIVES_PER_SESSION: usize = 20;
const MAX_SESSION_ID: usize = 200;
const MAX_BACKEND_ID: usize = 200;
const ARCHIVE_DIR: &str = "transcripts";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptArchiveMeta {
    pub id: String,
    pub created_at: u64,
    pub bytes: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn session_dir(root: &Path, session_id: &str, backend_id: Option<&str>) -> Result<PathBuf, String> {
    if session_id.trim().is_empty() || session_id.chars().count() > MAX_SESSION_ID {
        return Err("会话标识无效".to_string());
    }
    let key = match backend_id
        .map(str::trim)
        .filter(|backend| !backend.is_empty() && *backend != "bundled")
    {
        None => session_id.to_string(),
        Some(backend) => {
            if backend.chars().count() > MAX_BACKEND_ID {
                return Err("后端标识无效".to_string());
            }
            format!("{backend}\u{1f}{session_id}")
        }
    };
    Ok(root.join(ARCHIVE_DIR).join(fnv_hex(&key)))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
}

fn created_at_from_id(id: &str) -> u64 {
    id.split('-')
        .next()
        .and_then(|part| part.parse().ok())
        .unwrap_or(0)
}

#[cfg(test)]
pub(crate) fn write_at(
    root: &Path,
    session_id: &str,
    content: &str,
) -> Result<TranscriptArchiveMeta, String> {
    write_scoped_at(root, session_id, None, content)
}

pub(crate) fn write_scoped_at(
    root: &Path,
    session_id: &str,
    backend_id: Option<&str>,
    content: &str,
) -> Result<TranscriptArchiveMeta, String> {
    if content.trim().is_empty() {
        return Err("归档内容为空".to_string());
    }
    if content.len() > MAX_ARCHIVE_BYTES {
        return Err("归档内容超过 16 MB".to_string());
    }
    let dir = session_dir(root, session_id, backend_id)?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let created_at = now_ms();
    let id = format!("{created_at}-{}", crate::goose::generate_token());
    let bytes = content.as_bytes();
    crate::fsutil::atomic_write(&dir.join(format!("{id}.json")), bytes)
        .map_err(|error| error.to_string())?;
    prune_at(root, session_id, backend_id)?;
    Ok(TranscriptArchiveMeta {
        id,
        created_at,
        bytes: bytes.len() as u64,
    })
}

#[cfg(test)]
pub(crate) fn list_at(root: &Path, session_id: &str) -> Result<Vec<TranscriptArchiveMeta>, String> {
    list_scoped_at(root, session_id, None)
}

pub(crate) fn list_scoped_at(
    root: &Path,
    session_id: &str,
    backend_id: Option<&str>,
) -> Result<Vec<TranscriptArchiveMeta>, String> {
    let dir = session_dir(root, session_id, backend_id)?;
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let mut archives = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else {
            continue;
        };
        if !valid_id(stem) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        archives.push(TranscriptArchiveMeta {
            id: stem.to_string(),
            created_at: created_at_from_id(stem),
            bytes: metadata.len(),
        });
    }
    archives.sort_by_key(|archive| std::cmp::Reverse(archive.created_at));
    Ok(archives)
}

#[cfg(test)]
pub(crate) fn read_at(root: &Path, session_id: &str, id: &str) -> Result<String, String> {
    read_scoped_at(root, session_id, None, id)
}

pub(crate) fn read_scoped_at(
    root: &Path,
    session_id: &str,
    backend_id: Option<&str>,
    id: &str,
) -> Result<String, String> {
    if !valid_id(id) {
        return Err("归档标识无效".to_string());
    }
    let path = session_dir(root, session_id, backend_id)?.join(format!("{id}.json"));
    let bytes = match crate::fsutil::read_capped(&path, MAX_ARCHIVE_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        Ok(crate::fsutil::CappedRead::TooLarge) => return Err("归档内容超过 16 MB".to_string()),
        Ok(crate::fsutil::CappedRead::Missing) => return Err("归档不存在".to_string()),
        Err(error) => return Err(error.to_string()),
    };
    String::from_utf8(bytes).map_err(|_| "归档不是有效的 UTF-8".to_string())
}

fn prune_at(root: &Path, session_id: &str, backend_id: Option<&str>) -> Result<(), String> {
    let archives = list_scoped_at(root, session_id, backend_id)?;
    let dir = session_dir(root, session_id, backend_id)?;
    for archive in archives.into_iter().skip(MAX_ARCHIVES_PER_SESSION) {
        let _ = fs::remove_file(dir.join(format!("{}.json", archive.id)));
    }
    Ok(())
}

fn root() -> Result<PathBuf, String> {
    crate::data_root()
}

#[tauri::command(async)]
pub fn archive_transcript_write(
    session_id: String,
    content: String,
    backend_id: Option<String>,
) -> Result<TranscriptArchiveMeta, String> {
    write_scoped_at(&root()?, &session_id, backend_id.as_deref(), &content)
}

#[tauri::command(async)]
pub fn archive_transcript_list(
    session_id: String,
    backend_id: Option<String>,
) -> Result<Vec<TranscriptArchiveMeta>, String> {
    list_scoped_at(&root()?, &session_id, backend_id.as_deref())
}

#[tauri::command(async)]
pub fn archive_transcript_read(
    session_id: String,
    id: String,
    backend_id: Option<String>,
) -> Result<String, String> {
    read_scoped_at(&root()?, &session_id, backend_id.as_deref(), &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-transcripts-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn archive_commands_run_off_the_main_thread() {
        let source = include_str!("transcript_archive.rs").replace("\r\n", "\n");
        for command in [
            "archive_transcript_write",
            "archive_transcript_list",
            "archive_transcript_read",
        ] {
            assert!(
                source.contains(&format!("#[tauri::command(async)]\npub fn {command}(")),
                "{command} must run off the main thread"
            );
        }
    }

    #[test]
    fn writes_lists_and_reads_archives() {
        let root = temp_root();
        let first = write_at(&root, "session-1", "{\"items\":[]}").unwrap();
        let second = write_at(&root, "session-1", "{\"items\":[1]}").unwrap();

        assert_ne!(first.id, second.id);
        let listed = list_at(&root, "session-1").unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, second.id);
        assert_eq!(
            read_at(&root, "session-1", &first.id).unwrap(),
            "{\"items\":[]}"
        );
        assert!(list_at(&root, "session-2").unwrap().is_empty());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_invalid_input() {
        let root = temp_root();
        assert!(write_at(&root, "", "x").is_err());
        assert!(write_at(&root, "s", "  ").is_err());
        let oversized = "x".repeat(MAX_ARCHIVE_BYTES + 1);
        assert!(write_at(&root, "s", &oversized).is_err());
        assert!(read_at(&root, "s", "../escape").is_err());
        assert!(read_at(&root, "s", "not-a-valid-id!").is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn separates_archives_for_colliding_session_ids_across_backends() {
        let root = temp_root();
        let legacy = write_at(&root, "shared", "legacy").unwrap();
        let bundled = write_scoped_at(&root, "shared", Some("bundled"), "bundled").unwrap();
        let alpha = write_scoped_at(&root, "shared", Some("alpha"), "alpha").unwrap();
        let beta = write_scoped_at(&root, "shared", Some("beta"), "beta").unwrap();

        assert_eq!(list_at(&root, "shared").unwrap().len(), 2);
        assert_eq!(
            read_scoped_at(&root, "shared", Some("bundled"), &bundled.id).unwrap(),
            "bundled"
        );
        assert_eq!(
            read_scoped_at(&root, "shared", Some("alpha"), &alpha.id).unwrap(),
            "alpha"
        );
        assert_eq!(
            read_scoped_at(&root, "shared", Some("beta"), &beta.id).unwrap(),
            "beta"
        );
        assert!(read_at(&root, "shared", &alpha.id).is_err());
        assert!(list_scoped_at(&root, "shared", Some("alpha"))
            .unwrap()
            .iter()
            .all(|archive| archive.id != legacy.id && archive.id != beta.id));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn keeps_only_the_newest_archives() {
        let root = temp_root();
        for index in 0..(MAX_ARCHIVES_PER_SESSION + 3) {
            write_at(&root, "s", &format!("archive-{index}")).unwrap();
        }
        let listed = list_at(&root, "s").unwrap();
        assert_eq!(listed.len(), MAX_ARCHIVES_PER_SESSION);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn read_rejects_an_oversized_archive_file() {
        let root = temp_root();
        let dir = session_dir(&root, "s", None).unwrap();
        fs::create_dir_all(&dir).unwrap();
        let id = "1700000000000-big";
        fs::write(
            dir.join(format!("{id}.json")),
            vec![b'x'; MAX_ARCHIVE_BYTES + 1],
        )
        .unwrap();
        assert!(read_at(&root, "s", id).is_err());
        fs::remove_dir_all(root).ok();
    }
}
