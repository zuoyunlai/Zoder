//! Shared persistence helpers for versioned JSON stores: one in-process mutex per
//! file path, atomic temp-file writes, size caps and corrupt-file backups.
//!
//! P0 foundation (T009 / NFR-008). `threads.json`, `orchestration.json`,
//! `mcp-registry.json` and `mcp-grants.json` route through here so concurrent
//! writers (Tauri commands and the future Zoder MCP server) cannot interleave.

use serde::de::DeserializeOwned;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const DEFAULT_MAX_BYTES: usize = 1024 * 1024;

fn file_locks() -> &'static Mutex<HashMap<PathBuf, Arc<Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_for(path: &Path) -> Arc<Mutex<()>> {
    let key = path.to_path_buf();
    let mut locks = file_locks()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    locks
        .entry(key)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn backup_path(path: &Path, prefix: &str) -> PathBuf {
    path.with_file_name(format!("{prefix}{}.bak", now_secs()))
}

fn backup_corrupt(path: &Path, prefix: &str) {
    let backup = backup_path(path, prefix);
    if let Err(error) = crate::fsutil::backup_corrupt(path, &backup) {
        crate::log_warn!(
            "persist",
            "failed to back up corrupt {}: {error}",
            path.display()
        );
    } else {
        crate::log_warn!(
            "persist",
            "corrupt {} backed up to {}",
            path.display(),
            backup.display()
        );
    }
}

/// Runs `edit` while holding the per-file lock, then saves the returned value.
/// The lock is held across the whole read-modify-write so two writers cannot
/// lose each other's updates.
pub(crate) fn with_locked_file<T, R>(
    path: &Path,
    max_bytes: usize,
    corrupt_prefix: &str,
    edit: impl FnOnce(&mut T) -> R,
) -> Result<R, String>
where
    T: Serialize + DeserializeOwned + Default,
{
    let lock = lock_for(path);
    let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut value = load_json(path, max_bytes, corrupt_prefix)?.unwrap_or_default();
    let output = edit(&mut value);
    save_json_unlocked(path, &value, max_bytes)?;
    Ok(output)
}

/// Reads and parses a JSON store. Missing file returns `Ok(None)`. Oversized or
/// corrupt files are backed up (unless simply too large to parse) and reported
/// as an error so callers can fall back without overwriting the evidence.
pub(crate) fn load_json<T: DeserializeOwned>(
    path: &Path,
    max_bytes: usize,
    corrupt_prefix: &str,
) -> Result<Option<T>, String> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取 {}：{error}", path.display())),
    };
    if metadata.len() > max_bytes as u64 {
        return Err(format!(
            "{} 超过大小上限（{} 字节）",
            path.display(),
            max_bytes
        ));
    }
    let bytes = fs::read(path).map_err(|error| format!("无法读取 {}：{error}", path.display()))?;
    match serde_json::from_slice::<T>(&bytes) {
        Ok(value) => Ok(Some(value)),
        Err(error) => {
            backup_corrupt(path, corrupt_prefix);
            Err(format!("{} 内容损坏：{error}", path.display()))
        }
    }
}

/// Runs `run` while holding the per-file locks for every path in `paths`,
/// acquired in a stable path order so two multi-file callers can never
/// deadlock. The closure must use `load_json` / `save_json_unlocked` instead of
/// the locking wrappers, or it would self-deadlock on the same mutex.
pub(crate) fn with_file_locks<R>(
    paths: &[&Path],
    run: impl FnOnce() -> Result<R, String>,
) -> Result<R, String> {
    let mut keys: Vec<PathBuf> = paths.iter().map(|path| path.to_path_buf()).collect();
    keys.sort();
    keys.dedup();
    let locks: Vec<Arc<Mutex<()>>> = keys.iter().map(|path| lock_for(path)).collect();
    let _guards: Vec<_> = locks
        .iter()
        .map(|lock| lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner()))
        .collect();
    run()
}

pub(crate) fn save_json_unlocked<T: Serialize>(
    path: &Path,
    value: &T,
    max_bytes: usize,
) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|error| format!("无法序列化 {}：{error}", path.display()))?;
    if bytes.len() > max_bytes {
        return Err(format!(
            "{} 超过大小上限（{} 字节）",
            path.display(),
            max_bytes
        ));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建目录：{error}"))?;
    }
    crate::fsutil::atomic_write(path, &bytes)
        .map_err(|error| format!("无法写入 {}：{error}", path.display()))
}

/// Saves a JSON store under the per-file lock with an atomic write.
pub(crate) fn save_json<T: Serialize>(
    path: &Path,
    value: &T,
    max_bytes: usize,
) -> Result<(), String> {
    let lock = lock_for(path);
    let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    save_json_unlocked(path, value, max_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
    struct Sample {
        version: u32,
        value: u32,
    }

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-persist-{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn with_file_locks_serializes_multi_file_callers_in_stable_order() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::{Arc, Barrier};
        use std::time::Duration;

        let root = temp_root("multilock");
        let a = root.join("a.json");
        let b = root.join("b.json");
        let barrier = Arc::new(Barrier::new(3));
        let active = Arc::new(AtomicUsize::new(0));
        let max_active = Arc::new(AtomicUsize::new(0));
        let mut handles = Vec::new();
        for order in [[&a, &b], [&b, &a]] {
            let barrier = Arc::clone(&barrier);
            let active = Arc::clone(&active);
            let max_active = Arc::clone(&max_active);
            let paths: Vec<PathBuf> = order.iter().map(|path| (*path).clone()).collect();
            handles.push(std::thread::spawn(move || {
                let refs: Vec<&Path> = paths.iter().map(PathBuf::as_path).collect();
                barrier.wait();
                with_file_locks(&refs, || {
                    let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                    max_active.fetch_max(now, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(20));
                    active.fetch_sub(1, Ordering::SeqCst);
                    Ok(())
                })
                .unwrap();
            }));
        }
        barrier.wait();
        for handle in handles {
            handle.join().unwrap();
        }
        assert_eq!(max_active.load(Ordering::SeqCst), 1);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn missing_file_is_none_and_round_trips() {
        let root = temp_root("roundtrip");
        let path = root.join("sample.json");
        assert_eq!(
            load_json::<Sample>(&path, 1024, "sample.corrupt-").unwrap(),
            None
        );
        let value = Sample {
            version: 1,
            value: 42,
        };
        save_json(&path, &value, 1024).unwrap();
        assert_eq!(
            load_json::<Sample>(&path, 1024, "sample.corrupt-").unwrap(),
            Some(value)
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn corrupt_file_is_backed_up_and_reported() {
        let root = temp_root("corrupt");
        let path = root.join("sample.json");
        fs::write(&path, b"{not json").unwrap();
        assert!(load_json::<Sample>(&path, 1024, "sample.corrupt-").is_err());
        assert!(!path.exists(), "corrupt original should be moved aside");
        let backups: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("sample.corrupt-")
            })
            .collect();
        assert_eq!(backups.len(), 1);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn oversized_file_is_refused_without_backup() {
        let root = temp_root("oversize");
        let path = root.join("sample.json");
        fs::write(&path, vec![b' '; 2048]).unwrap();
        assert!(load_json::<Sample>(&path, 128, "sample.corrupt-").is_err());
        assert!(path.exists());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn concurrent_updates_do_not_lose_writes() {
        let root = temp_root("concurrent");
        let path = root.join("counter.json");
        save_json(
            &path,
            &Sample {
                version: 1,
                value: 0,
            },
            4096,
        )
        .unwrap();
        let mut threads = Vec::new();
        for _ in 0..4 {
            let path = path.clone();
            threads.push(std::thread::spawn(move || {
                for _ in 0..25 {
                    with_locked_file::<Sample, _>(&path, 4096, "counter.corrupt-", |sample| {
                        sample.value += 1;
                    })
                    .unwrap();
                }
            }));
        }
        for thread in threads {
            thread.join().unwrap();
        }
        let result = load_json::<Sample>(&path, 4096, "counter.corrupt-")
            .unwrap()
            .unwrap();
        assert_eq!(result.value, 100);
        assert!(!fs::read_dir(&root)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_dir_all(root).ok();
    }
}
