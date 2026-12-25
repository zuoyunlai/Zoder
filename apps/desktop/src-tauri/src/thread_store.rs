//! Durable Zoder thread index (P0 T006 / FR-002).
//!
//! `threads.json` lives in the app data root next to `backends.json`. The thread
//! is owned by Zoder; `acp_session_id` is a replaceable runtime binding. P0 ships
//! the store and its Tauri commands; the UI switches to it in the P1 window.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const THREADS_FILE: &str = "threads.json";
pub const THREADS_VERSION: u32 = 1;
pub const MAX_THREADS_BYTES: usize = crate::persist::DEFAULT_MAX_BYTES;
const CORRUPT_PREFIX: &str = "threads.corrupt-";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThreadRelation {
    Main,
    Delegated,
    Fork,
    Side,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ThreadIsolation {
    Shared,
    Worktree { path: String },
}

/// Lossy handoff provenance attached to a thread created by cross-backend
/// continuation (FR-015 / AC-015): the new thread is marked lossy and keeps a
/// pointer back to the source thread without owning or deleting it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadHandoff {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_title: Option<String>,
    pub lossy: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoderThread {
    pub thread_id: String,
    pub backend_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub acp_session_id: Option<String>,
    pub workspace: String,
    /// `"local" | "remote"`.
    pub workspace_scope: String,
    pub host_id: String,
    pub title: String,
    pub relation: ThreadRelation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_thread_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub isolation: Option<ThreadIsolation>,
    /// Present only for threads created by an explicit lossy handoff.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<ThreadHandoff>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadsFile {
    pub version: u32,
    pub threads: Vec<ZoderThread>,
}

impl Default for ThreadsFile {
    fn default() -> Self {
        Self {
            version: THREADS_VERSION,
            threads: Vec::new(),
        }
    }
}

pub fn threads_path(root: &Path) -> PathBuf {
    root.join(THREADS_FILE)
}

pub fn now_iso() -> String {
    // Seconds since epoch is enough for ordering the P0 index; the UI keeps its
    // own richer timestamps. Kept as a string so the wire shape does not change.
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    format!("{secs}")
}

pub fn validate_thread(thread: &ZoderThread) -> Result<(), String> {
    let valid_id = |value: &str| {
        !value.is_empty()
            && value.len() <= 64
            && value
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    };
    if !valid_id(&thread.thread_id) {
        return Err("线程 id 只能使用字母、数字、点、下划线和连字符，长度 1–64".to_string());
    }
    if !valid_id(&thread.backend_id) {
        return Err("后端 id 只能使用字母、数字、点、下划线和连字符，长度 1–64".to_string());
    }
    if thread.workspace_scope != "local" && thread.workspace_scope != "remote" {
        return Err("workspaceScope 只能是 local 或 remote".to_string());
    }
    if thread.workspace.len() > 4096 {
        return Err("工作区路径过长".to_string());
    }
    if thread.title.chars().count() > 200 {
        return Err("线程标题不能超过 200 个字符".to_string());
    }
    if let Some(parent) = thread.parent_thread_id.as_deref() {
        if !valid_id(parent) {
            return Err("父线程 id 不合法".to_string());
        }
    }
    if let Some(ThreadIsolation::Worktree { path }) = thread.isolation.as_ref() {
        if path.len() > 4096 {
            return Err("worktree 路径过长".to_string());
        }
    }
    if let Some(handoff) = thread.handoff.as_ref() {
        if let Some(source) = handoff.source_thread_id.as_deref() {
            if !valid_id(source) {
                return Err("来源线程 id 不合法".to_string());
            }
        }
        if let Some(title) = handoff.source_title.as_deref() {
            if title.chars().count() > 200 {
                return Err("来源线程标题不能超过 200 个字符".to_string());
            }
        }
    }
    Ok(())
}

pub fn load(root: &Path) -> Result<ThreadsFile, String> {
    let path = threads_path(root);
    match crate::persist::load_json::<ThreadsFile>(&path, MAX_THREADS_BYTES, CORRUPT_PREFIX)? {
        Some(file) if file.version == THREADS_VERSION => Ok(file),
        Some(file) => Err(format!(
            "{} 的版本 {} 不受支持",
            path.display(),
            file.version
        )),
        None => Ok(ThreadsFile::default()),
    }
}

fn edit<R>(
    root: &Path,
    change: impl FnOnce(&mut ThreadsFile) -> Result<R, String>,
) -> Result<(R, ThreadsFile), String> {
    let path = threads_path(root);
    let mut output: Option<(R, ThreadsFile)> = None;
    crate::persist::with_locked_file::<ThreadsFile, Result<(), String>>(
        &path,
        MAX_THREADS_BYTES,
        CORRUPT_PREFIX,
        |file| {
            if file.version != THREADS_VERSION {
                return Err(format!("线程存储版本 {} 不受支持", file.version));
            }
            let value = change(file)?;
            // Audit A8-8: snapshot inside the lock. Reload-after-release could
            // return a file that did not contain this edit when another writer
            // landed in between.
            output = Some((value, file.clone()));
            Ok(())
        },
    )??;
    Ok(output.expect("edit closure ran"))
}

/// Inserts or replaces a thread by id.
pub fn upsert(root: &Path, thread: ZoderThread) -> Result<ThreadsFile, String> {
    validate_thread(&thread)?;
    let (_, file) = edit(root, |file| {
        if let Some(existing) = file
            .threads
            .iter_mut()
            .find(|existing| existing.thread_id == thread.thread_id)
        {
            *existing = thread;
        } else {
            file.threads.push(thread);
        }
        Ok(())
    })?;
    Ok(file)
}

/// Replaces the ACP session binding of a thread without changing its identity.
pub fn set_binding(
    root: &Path,
    thread_id: &str,
    acp_session_id: Option<String>,
    updated_at: String,
) -> Result<ThreadsFile, String> {
    let (_, file) = edit(root, |file| {
        let Some(thread) = file
            .threads
            .iter_mut()
            .find(|thread| thread.thread_id == thread_id)
        else {
            return Err(format!("线程不存在：{thread_id}"));
        };
        thread.acp_session_id = acp_session_id;
        thread.updated_at = updated_at;
        Ok(())
    })?;
    Ok(file)
}

pub fn delete(root: &Path, thread_id: &str) -> Result<ThreadsFile, String> {
    let (_, file) = edit(root, |file| {
        let before = file.threads.len();
        file.threads.retain(|thread| thread.thread_id != thread_id);
        if file.threads.len() == before {
            return Err(format!("线程不存在：{thread_id}"));
        }
        Ok(())
    })?;
    Ok(file)
}

#[tauri::command]
pub fn thread_list() -> Result<ThreadsFile, String> {
    load(&crate::data_root()?)
}

#[tauri::command]
pub fn thread_upsert(thread: ZoderThread) -> Result<ThreadsFile, String> {
    upsert(&crate::data_root()?, thread)
}

#[tauri::command]
pub fn thread_set_binding(
    thread_id: String,
    acp_session_id: Option<String>,
) -> Result<ThreadsFile, String> {
    set_binding(&crate::data_root()?, &thread_id, acp_session_id, now_iso())
}

#[tauri::command]
pub fn thread_delete(thread_id: String) -> Result<ThreadsFile, String> {
    delete(&crate::data_root()?, &thread_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-threads-{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn sample(thread_id: &str, backend_id: &str) -> ZoderThread {
        ZoderThread {
            thread_id: thread_id.to_string(),
            backend_id: backend_id.to_string(),
            acp_session_id: None,
            workspace: "C:\\work".to_string(),
            workspace_scope: "local".to_string(),
            host_id: "local".to_string(),
            title: "Sample".to_string(),
            relation: ThreadRelation::Main,
            parent_thread_id: None,
            permission_mode: None,
            isolation: None,
            handoff: None,
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        }
    }

    #[test]
    fn round_trips_and_binds_session_without_changing_identity() {
        let root = temp_root("roundtrip");
        let file = upsert(&root, sample("t1", "bundled")).unwrap();
        assert_eq!(file.threads.len(), 1);
        let file = set_binding(&root, "t1", Some("sess-9".to_string()), "2".to_string()).unwrap();
        assert_eq!(file.threads[0].thread_id, "t1");
        assert_eq!(file.threads[0].acp_session_id.as_deref(), Some("sess-9"));
        let loaded = load(&root).unwrap();
        assert_eq!(loaded.version, THREADS_VERSION);
        assert_eq!(loaded.threads, file.threads);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn round_trips_handoff_provenance_and_rejects_invalid_sources() {
        let root = temp_root("handoff");
        let mut thread = sample("t-handoff", "codex");
        thread.title = "有损接力：Source".to_string();
        thread.handoff = Some(ThreadHandoff {
            source_thread_id: Some("source-1".to_string()),
            source_title: Some("Source".to_string()),
            lossy: true,
        });
        upsert(&root, thread.clone()).unwrap();
        let loaded = load(&root).unwrap();
        assert_eq!(loaded.threads[0].handoff, thread.handoff);

        let mut bad = sample("t-bad", "codex");
        bad.handoff = Some(ThreadHandoff {
            source_thread_id: Some("../escape".to_string()),
            source_title: None,
            lossy: true,
        });
        assert!(validate_thread(&bad).is_err());
        bad.handoff = Some(ThreadHandoff {
            source_thread_id: Some("source-1".to_string()),
            source_title: Some("x".repeat(201)),
            lossy: true,
        });
        assert!(validate_thread(&bad).is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_invalid_threads_and_missing_ids() {
        let root = temp_root("validate");
        let mut bad = sample("bad id", "bundled");
        assert!(validate_thread(&bad).is_err());
        bad = sample("t1", "../escape");
        assert!(validate_thread(&bad).is_err());
        assert!(set_binding(&root, "missing", None, "2".to_string()).is_err());
        assert!(delete(&root, "missing").is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn corrupt_file_is_backed_up_and_does_not_crash_load() {
        let root = temp_root("corrupt");
        let path = threads_path(&root);
        fs::write(&path, b"{broken").unwrap();
        assert!(load(&root).is_err());
        assert!(!path.exists());
        let backups = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("threads.corrupt-")
            })
            .count();
        assert_eq!(backups, 1);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn t037_same_title_on_two_backends_hosts_and_workspaces_never_collide() {
        let root = temp_root("t037");
        let mut bundled = sample("t1", "bundled");
        bundled.title = "Same title".to_string();
        let mut claude = sample("t2", "claude");
        claude.title = "Same title".to_string();
        claude.host_id = "remote-box".to_string();
        claude.workspace_scope = "remote".to_string();
        upsert(&root, bundled).unwrap();
        let file = upsert(&root, claude).unwrap();
        assert_eq!(file.threads.len(), 2);
        let stored = file
            .threads
            .iter()
            .find(|thread| thread.thread_id == "t2")
            .unwrap();
        assert_eq!(stored.backend_id, "claude");
        assert_eq!(stored.host_id, "remote-box");
        assert_eq!(stored.workspace_scope, "remote");
        assert_ne!(file.threads[0].thread_id, file.threads[1].thread_id);
        fs::remove_dir_all(root).ok();
    }
}
