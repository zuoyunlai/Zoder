use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_DRAFT_CHARS: usize = 200_000;
const MAX_TOTAL_CHARS: usize = 2_000_000;
const MAX_SESSION_ID: usize = 200;
const DRAFT_FILE: &str = "drafts.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftEntry {
    pub session_id: String,
    pub text: String,
    pub seq: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoredDraft {
    text: String,
    seq: u64,
    #[serde(default)]
    updated_at: u64,
}

#[derive(Debug, Serialize, Deserialize)]
struct DraftFile {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    drafts: BTreeMap<String, StoredDraft>,
}

fn default_version() -> u32 {
    1
}

impl Default for DraftFile {
    fn default() -> Self {
        Self {
            version: 1,
            drafts: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftSaveResult {
    pub accepted: bool,
    pub entry: DraftEntry,
}

#[derive(Default)]
pub struct DraftsState {
    lock: Mutex<()>,
}

pub fn drafts_path(data_root: &Path) -> PathBuf {
    data_root.join(DRAFT_FILE)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn entry(session_id: &str, draft: &StoredDraft) -> DraftEntry {
    DraftEntry {
        session_id: session_id.to_string(),
        text: draft.text.clone(),
        seq: draft.seq,
        updated_at: draft.updated_at,
    }
}

fn valid_session_id(session_id: &str) -> Result<(), String> {
    if session_id.trim().is_empty() || session_id.chars().count() > MAX_SESSION_ID {
        return Err("会话 ID 无效".to_string());
    }
    Ok(())
}

fn backup_corrupt(path: &Path) {
    let backup = path.with_file_name(format!("{DRAFT_FILE}.corrupt-{}", now_ms()));
    if std::fs::rename(path, &backup).is_err() {
        let _ = std::fs::copy(path, &backup);
        let _ = std::fs::remove_file(path);
    }
    crate::log_warn!("drafts", "corrupt drafts file backed up to {:?}", backup);
}

fn load_file(path: &Path) -> DraftFile {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return DraftFile::default(),
        Err(error) => {
            crate::log_warn!("drafts", "read {:?}: {}", path, error);
            return DraftFile::default();
        }
    };
    match serde_json::from_slice::<DraftFile>(&bytes) {
        Ok(file) if file.version == 1 => file,
        _ => {
            backup_corrupt(path);
            DraftFile::default()
        }
    }
}

fn write_file(path: &Path, file: &DraftFile) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(file).map_err(|error| error.to_string())?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    crate::fsutil::atomic_write(path, &bytes).map_err(|error| error.to_string())
}

fn get(state: &DraftsState, root: &Path, session_id: &str) -> Result<Option<DraftEntry>, String> {
    let _guard = state.lock.lock().map_err(|error| error.to_string())?;
    let file = load_file(&drafts_path(root));
    Ok(file
        .drafts
        .get(session_id)
        .map(|draft| entry(session_id, draft)))
}

fn list(state: &DraftsState, root: &Path) -> Result<Vec<DraftEntry>, String> {
    let _guard = state.lock.lock().map_err(|error| error.to_string())?;
    let file = load_file(&drafts_path(root));
    Ok(file
        .drafts
        .iter()
        .map(|(session_id, draft)| entry(session_id, draft))
        .collect())
}

fn set(
    state: &DraftsState,
    root: &Path,
    session_id: &str,
    text: &str,
    seq: u64,
) -> Result<DraftSaveResult, String> {
    let _guard = state.lock.lock().map_err(|error| error.to_string())?;
    valid_session_id(session_id)?;
    let path = drafts_path(root);
    let mut file = load_file(&path);
    if let Some(existing) = file.drafts.get(session_id) {
        if existing.seq >= seq {
            return Ok(DraftSaveResult {
                accepted: false,
                entry: entry(session_id, existing),
            });
        }
    }
    if text.trim().is_empty() {
        file.drafts.remove(session_id);
        write_file(&path, &file)?;
        return Ok(DraftSaveResult {
            accepted: true,
            entry: DraftEntry {
                session_id: session_id.to_string(),
                text: String::new(),
                seq,
                updated_at: now_ms(),
            },
        });
    }
    let draft_chars = text.chars().count();
    if draft_chars > MAX_DRAFT_CHARS {
        return Err(format!("单条草稿超过 {MAX_DRAFT_CHARS} 字符上限"));
    }
    let total: usize = file
        .drafts
        .iter()
        .filter(|(id, _)| id.as_str() != session_id)
        .map(|(_, draft)| draft.text.chars().count())
        .sum();
    if total + draft_chars > MAX_TOTAL_CHARS {
        return Err(format!("草稿总大小超过 {MAX_TOTAL_CHARS} 字符上限"));
    }
    let stored = StoredDraft {
        text: text.to_string(),
        seq,
        updated_at: now_ms(),
    };
    file.drafts.insert(session_id.to_string(), stored.clone());
    write_file(&path, &file)?;
    Ok(DraftSaveResult {
        accepted: true,
        entry: entry(session_id, &stored),
    })
}

fn delete(state: &DraftsState, root: &Path, session_id: &str) -> Result<(), String> {
    let _guard = state.lock.lock().map_err(|error| error.to_string())?;
    valid_session_id(session_id)?;
    let path = drafts_path(root);
    let mut file = load_file(&path);
    if file.drafts.remove(session_id).is_some() {
        write_file(&path, &file)?;
    }
    Ok(())
}

#[tauri::command]
pub fn draft_get(
    state: State<'_, DraftsState>,
    session_id: String,
) -> Result<Option<DraftEntry>, String> {
    get(&state, &crate::data_root()?, &session_id)
}

#[tauri::command]
pub fn draft_list(state: State<'_, DraftsState>) -> Result<Vec<DraftEntry>, String> {
    list(&state, &crate::data_root()?)
}

#[tauri::command]
pub fn draft_set(
    state: State<'_, DraftsState>,
    session_id: String,
    text: String,
    seq: u64,
) -> Result<DraftSaveResult, String> {
    set(&state, &crate::data_root()?, &session_id, &text, seq)
}

#[tauri::command]
pub fn draft_delete(state: State<'_, DraftsState>, session_id: String) -> Result<(), String> {
    delete(&state, &crate::data_root()?, &session_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-drafts-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn set_get_list_round_trip() {
        let root = temp_root();
        let state = DraftsState::default();

        let saved = set(&state, &root, "s1", "hello", 10).unwrap();
        assert!(saved.accepted);
        assert_eq!(saved.entry.text, "hello");

        assert_eq!(get(&state, &root, "s1").unwrap().unwrap().text, "hello");
        let all = list(&state, &root).unwrap();
        assert_eq!(all.len(), 1);
        assert!(drafts_path(&root).exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_seq_does_not_overwrite() {
        let root = temp_root();
        let state = DraftsState::default();

        set(&state, &root, "s1", "new", 20).unwrap();
        let stale = set(&state, &root, "s1", "old", 10).unwrap();
        assert!(!stale.accepted);
        assert_eq!(stale.entry.text, "new");
        assert_eq!(get(&state, &root, "s1").unwrap().unwrap().text, "new");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_text_deletes_the_draft() {
        let root = temp_root();
        let state = DraftsState::default();

        set(&state, &root, "s1", "hello", 10).unwrap();
        let cleared = set(&state, &root, "s1", "   ", 20).unwrap();
        assert!(cleared.accepted);
        assert!(get(&state, &root, "s1").unwrap().is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_oversized_drafts_and_invalid_sessions() {
        let root = temp_root();
        let state = DraftsState::default();

        let big = "x".repeat(MAX_DRAFT_CHARS + 1);
        assert!(set(&state, &root, "s1", &big, 1).is_err());
        assert!(set(&state, &root, "", "x", 1).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn corrupt_file_is_backed_up_and_rewritten() {
        let root = temp_root();
        fs::write(drafts_path(&root), b"{not json").unwrap();
        let state = DraftsState::default();

        assert!(list(&state, &root).unwrap().is_empty());
        assert!(fs::read_dir(&root).unwrap().flatten().any(|file| {
            file.file_name()
                .to_string_lossy()
                .starts_with("drafts.json.corrupt-")
        }));

        set(&state, &root, "s1", "ok", 1).unwrap();
        assert_eq!(get(&state, &root, "s1").unwrap().unwrap().text, "ok");

        let _ = fs::remove_dir_all(&root);
    }
}
