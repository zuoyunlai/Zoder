use crate::goose::BackendState;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::State;

const DAY_SECS: u64 = 86_400;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotUsage {
    pub root: String,
    pub workspaces: u32,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotPrune {
    pub removed: u32,
    pub bytes: u64,
}

fn valid_hash(name: &str) -> bool {
    name.len() == 16 && name.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn workspace_dirs(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| {
            entry
                .file_type()
                .map(|file_type| file_type.is_dir())
                .unwrap_or(false)
        })
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(valid_hash)
        })
        .collect()
}

fn dir_stats(root: &Path) -> (u64, SystemTime) {
    let mut bytes = 0;
    let mut newest = SystemTime::UNIX_EPOCH;
    let mut stack = vec![root.to_path_buf()];
    while let Some(path) = stack.pop() {
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.is_dir() {
            if let Ok(entries) = fs::read_dir(&path) {
                for entry in entries.flatten() {
                    stack.push(entry.path());
                }
            }
        } else {
            bytes += metadata.len();
            if let Ok(modified) = metadata.modified() {
                if modified > newest {
                    newest = modified;
                }
            }
        }
    }
    (bytes, newest)
}

pub fn usage_at(root: &Path) -> SnapshotUsage {
    let mut workspaces = 0;
    let mut bytes = 0;
    for dir in workspace_dirs(root) {
        workspaces += 1;
        bytes += dir_stats(&dir).0;
    }
    SnapshotUsage {
        root: root.to_string_lossy().into_owned(),
        workspaces,
        bytes,
    }
}

pub fn prune_at(root: &Path, older_than_days: u64, now: SystemTime) -> SnapshotPrune {
    let mut removed = 0;
    let mut bytes = 0;
    if older_than_days == 0 {
        return SnapshotPrune { removed, bytes };
    }
    let cutoff = now
        .checked_sub(Duration::from_secs(
            older_than_days.saturating_mul(DAY_SECS),
        ))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    for dir in workspace_dirs(root) {
        let (size, newest) = dir_stats(&dir);
        if newest < cutoff && fs::remove_dir_all(&dir).is_ok() {
            removed += 1;
            bytes += size;
        }
    }
    SnapshotPrune { removed, bytes }
}

#[tauri::command]
pub async fn snapshot_usage(state: State<'_, BackendState>) -> Result<SnapshotUsage, String> {
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(usage_at(&crate::snapshots::snapshots_root(&home)))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn snapshot_prune(
    state: State<'_, BackendState>,
    older_than_days: u64,
) -> Result<SnapshotPrune, String> {
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(prune_at(
            &crate::snapshots::snapshots_root(&home),
            older_than_days,
            SystemTime::now(),
        ))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-snapshot-maintenance-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_file(path: &Path, bytes: usize, modified: SystemTime) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![0u8; bytes]).unwrap();
        let file = fs::File::options().write(true).open(path).unwrap();
        file.set_modified(modified).unwrap();
    }

    #[test]
    fn usage_counts_only_hash_directories() {
        let root = temp_root();
        write_file(
            &root.join("0123456789abcdef").join("store").join("object"),
            100,
            SystemTime::now(),
        );
        write_file(
            &root.join("not-a-hash").join("store").join("object"),
            50,
            SystemTime::now(),
        );

        let usage = usage_at(&root);

        assert_eq!(usage.workspaces, 1);
        assert_eq!(usage.bytes, 100);
        assert!(!usage.root.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_removes_only_old_workspaces() {
        let root = temp_root();
        let now = SystemTime::now();
        let old = root.join("aaaaaaaaaaaaaaaa");
        let fresh = root.join("bbbbbbbbbbbbbbbb");
        write_file(
            &old.join("store").join("object"),
            40,
            now - Duration::from_secs(40 * DAY_SECS),
        );
        write_file(&fresh.join("store").join("object"), 60, now);

        let result = prune_at(&root, 30, now);

        assert_eq!(result.removed, 1);
        assert_eq!(result.bytes, 40);
        assert!(!old.exists());
        assert!(fresh.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_with_zero_days_removes_nothing() {
        let root = temp_root();
        let now = SystemTime::now();
        write_file(
            &root.join("cccccccccccccccc").join("store").join("object"),
            10,
            now - Duration::from_secs(400 * DAY_SECS),
        );

        assert_eq!(prune_at(&root, 0, now).removed, 0);
        assert!(root.join("cccccccccccccccc").exists());

        let _ = fs::remove_dir_all(&root);
    }
}
