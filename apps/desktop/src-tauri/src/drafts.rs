use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_DRAFT_CHARS: usize = 200_000;
const MAX_TOTAL_CHARS: usize = 2_000_000;
const MAX_SESSION_ID: usize = 200;
const MAX_BACKEND_ID: usize = 200;
const MAX_ATTACHMENTS: usize = 20;
const MAX_ATTACHMENT_TEXT_BYTES: usize = 512 * 1024;
const MAX_ATTACHMENT_DATA_URL_BYTES: usize = 7_000_000;
const MAX_ATTACHMENT_TOTAL_BYTES: usize = 12_000_000;
const MAX_ATTACHMENT_NAME_CHARS: usize = 256;
const MAX_DRAFT_FILE_BYTES: usize = 64 * 1024 * 1024;
const DRAFT_FILE: &str = "drafts.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftAttachment {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub kind: String,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftEntry {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend_id: Option<String>,
    pub text: String,
    pub seq: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub attachments: Vec<DraftAttachment>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoredDraft {
    text: String,
    seq: u64,
    #[serde(default)]
    updated_at: u64,
    #[serde(default)]
    attachments: Vec<DraftAttachment>,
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

fn parse_storage_key(key: &str) -> (String, Option<String>) {
    match key.split_once('\u{1f}') {
        Some((backend, session)) if !backend.is_empty() && !session.is_empty() => {
            (session.to_string(), Some(backend.to_string()))
        }
        _ => (key.to_string(), None),
    }
}

fn storage_key(
    session_id: &str,
    backend_id: Option<&str>,
) -> Result<(String, Option<String>), String> {
    valid_session_id(session_id)?;
    let Some(backend) = backend_id
        .map(str::trim)
        .filter(|backend| !backend.is_empty() && *backend != "bundled")
    else {
        return Ok((session_id.to_string(), None));
    };
    if backend.chars().count() > MAX_BACKEND_ID {
        return Err("后端 ID 无效".to_string());
    }
    Ok((
        format!("{backend}\u{1f}{session_id}"),
        Some(backend.to_string()),
    ))
}

fn entry(key: &str, draft: &StoredDraft) -> DraftEntry {
    let (session_id, backend_id) = parse_storage_key(key);
    DraftEntry {
        session_id,
        backend_id,
        text: draft.text.clone(),
        seq: draft.seq,
        updated_at: draft.updated_at,
        attachments: draft.attachments.clone(),
    }
}

fn validate_attachments(attachments: &[DraftAttachment]) -> Result<(), String> {
    if attachments.len() > MAX_ATTACHMENTS {
        return Err(format!("附件数量超过 {MAX_ATTACHMENTS} 个上限"));
    }
    let mut total = 0;
    for attachment in attachments {
        if attachment.id.trim().is_empty() || attachment.name.trim().is_empty() {
            return Err("附件缺少名称".to_string());
        }
        if attachment.name.chars().count() > MAX_ATTACHMENT_NAME_CHARS {
            return Err("附件名称过长".to_string());
        }
        match attachment.kind.as_str() {
            "text" => {
                let Some(text) = attachment.text.as_deref() else {
                    return Err("文本附件缺少内容".to_string());
                };
                if text.len() > MAX_ATTACHMENT_TEXT_BYTES {
                    return Err("文本附件超过 512 KB 上限".to_string());
                }
                total += text.len();
            }
            "image" => {
                let Some(data) = attachment.data_url.as_deref() else {
                    return Err("图片附件缺少数据".to_string());
                };
                if data.len() > MAX_ATTACHMENT_DATA_URL_BYTES {
                    return Err("图片附件超过 5 MB 上限".to_string());
                }
                total += data.len();
            }
            other => return Err(format!("不支持的附件类型：{other}")),
        }
    }
    if total > MAX_ATTACHMENT_TOTAL_BYTES {
        return Err("附件总大小超过上限".to_string());
    }
    Ok(())
}

fn valid_session_id(session_id: &str) -> Result<(), String> {
    if session_id.trim().is_empty() || session_id.chars().count() > MAX_SESSION_ID {
        return Err("会话 ID 无效".to_string());
    }
    Ok(())
}

fn backup_corrupt(path: &Path) {
    let backup = path.with_file_name(format!("{DRAFT_FILE}.corrupt-{}", now_ms()));
    if let Err(error) = crate::fsutil::backup_corrupt(path, &backup) {
        crate::log_warn!(
            "drafts",
            "failed to back up corrupt drafts file {:?}: {}",
            path,
            error
        );
        return;
    }
    crate::log_warn!("drafts", "corrupt drafts file backed up to {:?}", backup);
}

fn load_file(path: &Path) -> Result<DraftFile, String> {
    let bytes = match crate::fsutil::read_capped(path, MAX_DRAFT_FILE_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        Ok(crate::fsutil::CappedRead::Missing) => return Ok(DraftFile::default()),
        Ok(crate::fsutil::CappedRead::TooLarge) => {
            crate::log_warn!("drafts", "drafts file exceeds size cap; resetting");
            backup_corrupt(path);
            return Ok(DraftFile::default());
        }
        Err(error) => {
            crate::log_warn!("drafts", "read {:?}: {}", path, error);
            return Err(error.to_string());
        }
    };
    Ok(match serde_json::from_slice::<DraftFile>(&bytes) {
        Ok(file) if file.version == 1 => file,
        _ => {
            backup_corrupt(path);
            DraftFile::default()
        }
    })
}

fn write_file(path: &Path, file: &DraftFile) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(file).map_err(|error| error.to_string())?;
    if bytes.len() > MAX_DRAFT_FILE_BYTES {
        return Err("草稿文件超过 64 MB".to_string());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    crate::fsutil::atomic_write(path, &bytes).map_err(|error| error.to_string())
}

#[cfg(test)]
pub(crate) fn get(
    state: &DraftsState,
    root: &Path,
    session_id: &str,
) -> Result<Option<DraftEntry>, String> {
    get_scoped(state, root, session_id, None)
}

pub(crate) fn get_scoped(
    state: &DraftsState,
    root: &Path,
    session_id: &str,
    backend_id: Option<&str>,
) -> Result<Option<DraftEntry>, String> {
    let _guard = state.lock.lock().map_err(|error| error.to_string())?;
    let file = load_file(&drafts_path(root))?;
    let (key, _) = storage_key(session_id, backend_id)?;
    Ok(file.drafts.get(&key).map(|draft| entry(&key, draft)))
}

pub(crate) fn list(state: &DraftsState, root: &Path) -> Result<Vec<DraftEntry>, String> {
    let _guard = state.lock.lock().map_err(|error| error.to_string())?;
    let file = load_file(&drafts_path(root))?;
    Ok(file
        .drafts
        .iter()
        .map(|(key, draft)| entry(key, draft))
        .collect())
}

#[cfg(test)]
pub(crate) fn set(
    state: &DraftsState,
    root: &Path,
    session_id: &str,
    text: &str,
    seq: u64,
    attachments: Vec<DraftAttachment>,
) -> Result<DraftSaveResult, String> {
    set_scoped(state, root, session_id, None, text, seq, attachments)
}

pub(crate) fn set_scoped(
    state: &DraftsState,
    root: &Path,
    session_id: &str,
    backend_id: Option<&str>,
    text: &str,
    seq: u64,
    attachments: Vec<DraftAttachment>,
) -> Result<DraftSaveResult, String> {
    let _guard = state.lock.lock().map_err(|error| error.to_string())?;
    let (key, normalized_backend) = storage_key(session_id, backend_id)?;
    validate_attachments(&attachments)?;
    let path = drafts_path(root);
    let mut file = load_file(&path)?;
    if let Some(existing) = file.drafts.get(&key) {
        if existing.seq >= seq {
            return Ok(DraftSaveResult {
                accepted: false,
                entry: entry(&key, existing),
            });
        }
    }
    if text.trim().is_empty() && attachments.is_empty() {
        file.drafts.remove(&key);
        write_file(&path, &file)?;
        return Ok(DraftSaveResult {
            accepted: true,
            entry: DraftEntry {
                session_id: session_id.to_string(),
                backend_id: normalized_backend,
                text: String::new(),
                seq,
                updated_at: now_ms(),
                attachments: Vec::new(),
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
        .filter(|(id, _)| id.as_str() != key)
        .map(|(_, draft)| draft.text.chars().count())
        .sum();
    if total + draft_chars > MAX_TOTAL_CHARS {
        return Err(format!("草稿总大小超过 {MAX_TOTAL_CHARS} 字符上限"));
    }
    let stored = StoredDraft {
        text: text.to_string(),
        seq,
        updated_at: now_ms(),
        attachments,
    };
    file.drafts.insert(key.clone(), stored.clone());
    write_file(&path, &file)?;
    Ok(DraftSaveResult {
        accepted: true,
        entry: entry(&key, &stored),
    })
}

pub(crate) fn delete_scoped(
    state: &DraftsState,
    root: &Path,
    session_id: &str,
    backend_id: Option<&str>,
) -> Result<(), String> {
    let _guard = state.lock.lock().map_err(|error| error.to_string())?;
    let (key, _) = storage_key(session_id, backend_id)?;
    let path = drafts_path(root);
    let mut file = load_file(&path)?;
    if file.drafts.remove(&key).is_some() {
        write_file(&path, &file)?;
    }
    Ok(())
}

#[tauri::command]
pub fn draft_get(
    state: State<'_, DraftsState>,
    session_id: String,
    backend_id: Option<String>,
) -> Result<Option<DraftEntry>, String> {
    get_scoped(
        &state,
        &crate::data_root()?,
        &session_id,
        backend_id.as_deref(),
    )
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
    attachments: Option<Vec<DraftAttachment>>,
    backend_id: Option<String>,
) -> Result<DraftSaveResult, String> {
    set_scoped(
        &state,
        &crate::data_root()?,
        &session_id,
        backend_id.as_deref(),
        &text,
        seq,
        attachments.unwrap_or_default(),
    )
}

#[tauri::command]
pub fn draft_delete(
    state: State<'_, DraftsState>,
    session_id: String,
    backend_id: Option<String>,
) -> Result<(), String> {
    delete_scoped(
        &state,
        &crate::data_root()?,
        &session_id,
        backend_id.as_deref(),
    )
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
    fn keeps_colliding_session_ids_separate_across_backends() {
        let root = temp_root();
        let state = DraftsState::default();

        set_scoped(
            &state,
            &root,
            "shared",
            Some("alpha"),
            "alpha text",
            1,
            Vec::new(),
        )
        .unwrap();
        set_scoped(
            &state,
            &root,
            "shared",
            Some("beta"),
            "beta text",
            1,
            Vec::new(),
        )
        .unwrap();
        set(&state, &root, "shared", "legacy text", 1, Vec::new()).unwrap();

        assert_eq!(
            get_scoped(&state, &root, "shared", Some("alpha"))
                .unwrap()
                .unwrap()
                .text,
            "alpha text"
        );
        assert_eq!(
            get_scoped(&state, &root, "shared", Some("beta"))
                .unwrap()
                .unwrap()
                .text,
            "beta text"
        );
        assert_eq!(
            get(&state, &root, "shared").unwrap().unwrap().text,
            "legacy text"
        );
        let all = list(&state, &root).unwrap();
        assert_eq!(all.len(), 3);
        assert!(all
            .iter()
            .any(|entry| entry.backend_id.as_deref() == Some("alpha")
                && entry.session_id == "shared"));

        delete_scoped(&state, &root, "shared", Some("alpha")).unwrap();
        assert!(get_scoped(&state, &root, "shared", Some("alpha"))
            .unwrap()
            .is_none());
        assert_eq!(
            get_scoped(&state, &root, "shared", Some("beta"))
                .unwrap()
                .unwrap()
                .text,
            "beta text"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn set_get_list_round_trip() {
        let root = temp_root();
        let state = DraftsState::default();

        let saved = set(&state, &root, "s1", "hello", 10, Vec::new()).unwrap();
        assert!(saved.accepted);
        assert_eq!(saved.entry.text, "hello");

        assert_eq!(get(&state, &root, "s1").unwrap().unwrap().text, "hello");
        let all = list(&state, &root).unwrap();
        assert_eq!(all.len(), 1);
        assert!(drafts_path(&root).exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn read_errors_are_not_treated_as_an_empty_file() {
        let root = temp_root();
        let path = drafts_path(&root);
        fs::create_dir(&path).unwrap();

        assert!(load_file(&path).is_err());
        assert!(path.is_dir());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn oversized_draft_file_is_backed_up_and_reset() {
        let root = temp_root();
        let path = drafts_path(&root);
        let file = fs::File::create(&path).unwrap();
        file.set_len((MAX_DRAFT_FILE_BYTES + 1) as u64).unwrap();
        let state = DraftsState::default();

        assert!(list(&state, &root).unwrap().is_empty());
        assert!(fs::read_dir(&root).unwrap().flatten().any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("drafts.json.corrupt-")
        }));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_seq_does_not_overwrite() {
        let root = temp_root();
        let state = DraftsState::default();

        set(&state, &root, "s1", "new", 20, Vec::new()).unwrap();
        let stale = set(&state, &root, "s1", "old", 10, Vec::new()).unwrap();
        assert!(!stale.accepted);
        assert_eq!(stale.entry.text, "new");
        assert_eq!(get(&state, &root, "s1").unwrap().unwrap().text, "new");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_text_deletes_the_draft() {
        let root = temp_root();
        let state = DraftsState::default();

        set(&state, &root, "s1", "hello", 10, Vec::new()).unwrap();
        let cleared = set(&state, &root, "s1", "   ", 20, Vec::new()).unwrap();
        assert!(cleared.accepted);
        assert!(get(&state, &root, "s1").unwrap().is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_oversized_drafts_and_invalid_sessions() {
        let root = temp_root();
        let state = DraftsState::default();

        let big = "x".repeat(MAX_DRAFT_CHARS + 1);
        assert!(set(&state, &root, "s1", &big, 1, Vec::new()).is_err());
        assert!(set(&state, &root, "", "x", 1, Vec::new()).is_err());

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

        set(&state, &root, "s1", "ok", 1, Vec::new()).unwrap();
        assert_eq!(get(&state, &root, "s1").unwrap().unwrap().text, "ok");

        let _ = fs::remove_dir_all(&root);
    }

    fn sample_attachments() -> Vec<DraftAttachment> {
        vec![
            DraftAttachment {
                id: "a1".to_string(),
                name: "note.txt".to_string(),
                mime_type: "text/plain".to_string(),
                kind: "text".to_string(),
                size: 4,
                data_url: None,
                text: Some("note".to_string()),
                path: None,
            },
            DraftAttachment {
                id: "a2".to_string(),
                name: "pic.png".to_string(),
                mime_type: "image/png".to_string(),
                kind: "image".to_string(),
                size: 10,
                data_url: Some("data:image/png;base64,AAAA".to_string()),
                text: None,
                path: None,
            },
        ]
    }

    #[test]
    fn stores_attachments_and_keeps_drafts_without_text() {
        let root = temp_root();
        let state = DraftsState::default();
        let attachments = sample_attachments();

        set(&state, &root, "s1", "hello", 10, attachments.clone()).unwrap();
        assert_eq!(
            get(&state, &root, "s1").unwrap().unwrap().attachments,
            attachments
        );

        let kept = set(&state, &root, "s1", "   ", 20, attachments.clone()).unwrap();
        assert!(kept.accepted);
        assert_eq!(
            get(&state, &root, "s1").unwrap().unwrap().attachments.len(),
            2
        );

        let cleared = set(&state, &root, "s1", "", 30, Vec::new()).unwrap();
        assert!(cleared.accepted);
        assert!(get(&state, &root, "s1").unwrap().is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_invalid_or_oversized_attachments() {
        let root = temp_root();
        let state = DraftsState::default();
        let base = sample_attachments();

        let mut attachment = base[0].clone();
        attachment.text = Some("x".repeat(MAX_ATTACHMENT_TEXT_BYTES + 1));
        assert!(set(&state, &root, "s1", "x", 1, vec![attachment]).is_err());

        let mut attachment = base[1].clone();
        attachment.data_url = Some("x".repeat(MAX_ATTACHMENT_DATA_URL_BYTES + 1));
        assert!(set(&state, &root, "s1", "x", 2, vec![attachment]).is_err());

        let mut attachment = base[0].clone();
        attachment.kind = "binary".to_string();
        assert!(set(&state, &root, "s1", "x", 3, vec![attachment]).is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
