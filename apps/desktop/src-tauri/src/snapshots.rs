use crate::fsutil::fnv_hex;
use crate::goose::BackendState;
use serde::{Deserialize, Serialize};
use similar::{DiffOp, TextDiff};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
#[cfg(test)]
use std::process::Command;
use std::process::{Output, Stdio};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_SNAPSHOT_BYTES: u64 = 1024 * 1024;
const MAX_CHECKPOINTS: usize = 100;
const MAX_SNAPSHOT_GIT_OUTPUT: usize = 32 * 1024 * 1024;
const MAX_SNAPSHOT_GIT_STDERR: usize = 64 * 1024;
const MAX_SNAPSHOT_META_BYTES: usize = 1024 * 1024;

const DEFAULT_EXCLUDES: &[&str] = &[
    "node_modules/",
    ".venv/",
    "venv/",
    "target/",
    "dist/",
    "build/",
    ".next/",
    ".turbo/",
    ".cache/",
    "__pycache__/",
    "*.pyc",
];

static SNAPSHOT_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Checkpoint {
    id: String,
    commit: String,
    #[serde(default)]
    end: Option<String>,
    created_at: u64,
    #[serde(default)]
    finished_at: Option<u64>,
    #[serde(default)]
    undone: bool,
    /// Set when a writing tool ran before this checkpoint finished, so the
    /// captured "before" state may already include agent changes.
    #[serde(default)]
    raced: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionCheckpoints {
    #[serde(default)]
    session_id: String,
    checkpoints: Vec<Checkpoint>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotPlanFile {
    pub path: String,
    pub status: String,
    pub change: String,
    #[serde(skip)]
    pub merged: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotPlan {
    pub checkpoint_id: String,
    pub files: Vec<SnapshotPlanFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoResult {
    pub restored: u32,
    pub kept: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotStatus {
    pub available: bool,
    pub reason: Option<String>,
}

struct Store {
    git_dir: PathBuf,
    sessions: PathBuf,
    work_tree: PathBuf,
}

// Millisecond precision separates consecutive turns that start in the same second.
fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn git_available() -> bool {
    crate::platform::quiet_command("git")
        .arg("--version")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

pub(crate) fn snapshots_root(home: &Path) -> PathBuf {
    // The app data directory can be redirected to a volume where hard links
    // fail, and git writes loose objects with link(). Keep snapshots on the
    // profile volume instead, falling back to the app root when unavailable.
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        return PathBuf::from(profile).join(".zoder").join("snapshots");
    }
    home.parent()
        .map(|root| root.join("snapshots"))
        .unwrap_or_else(|| home.join("snapshots"))
}

fn store_for(home: &Path, workspace: &str) -> Result<Store, String> {
    let root = Path::new(workspace);
    let work_tree = root
        .canonicalize()
        .map_err(|error| format!("无法定位工作区：{error}"))?;
    if !work_tree.is_dir() {
        return Err("工作区不是目录".to_string());
    }
    let key = fnv_hex(&work_tree.to_string_lossy().to_lowercase());
    let base = snapshots_root(home).join(key);
    Ok(Store {
        git_dir: base.join("store"),
        sessions: base.join("sessions"),
        work_tree,
    })
}

fn run_git(git_dir: &Path, work_tree: &Path, args: &[&str]) -> io::Result<Output> {
    let mut command = crate::platform::git_command();
    command
        .arg("--git-dir")
        .arg(git_dir)
        .arg("--work-tree")
        .arg(work_tree)
        .args([
            "-c",
            "core.autocrlf=false",
            "-c",
            "core.safecrlf=false",
            "-c",
            "core.quotepath=false",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_AUTHOR_NAME", "Zoder Snapshots")
        .env("GIT_AUTHOR_EMAIL", "snapshots@zoder.local")
        .env("GIT_COMMITTER_NAME", "Zoder Snapshots")
        .env("GIT_COMMITTER_EMAIL", "snapshots@zoder.local");
    // Snapshots commit a whole tree, so the deadline is generous; it still
    // bounds a hung git instead of blocking the turn forever (audit S10).
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
    let output = crate::platform::run_command_capped(
        command,
        MAX_SNAPSHOT_GIT_OUTPUT,
        MAX_SNAPSHOT_GIT_STDERR,
        deadline,
    )?;
    if output.truncated {
        return Err(io::Error::other("git 输出过大"));
    }
    Ok(Output {
        status: output.status,
        stdout: output.stdout,
        stderr: output.stderr,
    })
}

fn git_ok(store: &Store, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = run_git(&store.git_dir, &store.work_tree, args)
        .map_err(|error| format!("无法运行 git：{error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(output.stdout)
}

fn git_text(store: &Store, args: &[&str]) -> Result<String, String> {
    Ok(String::from_utf8_lossy(&git_ok(store, args)?)
        .trim()
        .to_string())
}

fn escape_exclude(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let mut escaped = String::from("/");
    for ch in normalized.chars() {
        if matches!(ch, ' ' | '#' | '!' | '\\') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

fn ensure_store(store: &Store) -> Result<(), String> {
    if !store.git_dir.join("HEAD").exists() {
        if let Some(parent) = store.git_dir.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let output = crate::platform::quiet_command("git")
            .args(["init", "--bare", "--quiet"])
            .arg(&store.git_dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .map_err(|error| format!("无法初始化快照仓库：{error}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
    }
    fs::create_dir_all(store.git_dir.join("info")).map_err(|error| error.to_string())?;
    fs::create_dir_all(&store.sessions).map_err(|error| error.to_string())?;
    let exclude = store.git_dir.join("info").join("exclude");
    if !exclude.exists() {
        let fallback = DEFAULT_EXCLUDES.join("\n");
        fs::write(exclude, format!("{fallback}\n")).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn scan_marker(store: &Store) -> PathBuf {
    store.git_dir.join("info").join("zoder-scan")
}

fn ensure_scanned(store: &Store) -> bool {
    let marker = scan_marker(store);
    if marker.exists() {
        return false;
    }
    scan_large_files(store);
    let _ = fs::write(marker, b"1");
    true
}

fn add_exclude_lines(store: &Store, lines: &[String]) -> Result<(), String> {
    if lines.is_empty() {
        return Ok(());
    }
    let path = store.git_dir.join("info").join("exclude");
    let mut content = read_snapshot_meta(&path).unwrap_or_default();
    let mut known: HashSet<String> = content.lines().map(str::trim).map(str::to_string).collect();
    let mut extra = Vec::new();
    for line in lines {
        if known.insert(line.clone()) {
            extra.push(line.clone());
        }
    }
    if extra.is_empty() {
        return Ok(());
    }
    if !content.ends_with('\n') && !content.is_empty() {
        content.push('\n');
    }
    content.push_str(&extra.join("\n"));
    content.push('\n');
    fs::write(&path, content).map_err(|error| error.to_string())
}

fn scan_large_files(store: &Store) {
    let mut extra = Vec::new();
    for entry in crate::workspace::workspace_walker(&store.work_tree).build() {
        let Ok(entry) = entry else { continue };
        let Some(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.len() <= MAX_SNAPSHOT_BYTES {
            continue;
        }
        let Ok(relative) = entry.path().strip_prefix(&store.work_tree) else {
            continue;
        };
        extra.push(escape_exclude(&relative.to_string_lossy()));
    }
    let _ = add_exclude_lines(store, &extra);
}

/// New untracked files are statted before staging so a large download is
/// excluded instead of being hashed into the snapshot store.
fn exclude_new_untracked_large_files(store: &Store) -> Result<(), String> {
    let listing = git_ok(store, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut excluded = Vec::new();
    for raw in listing.split(|byte| *byte == 0) {
        if raw.is_empty() {
            continue;
        }
        let relative = String::from_utf8_lossy(raw).to_string();
        let Some(path) = safe_join(&store.work_tree, &relative) else {
            continue;
        };
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        if metadata.is_file() && metadata.len() > MAX_SNAPSHOT_BYTES {
            excluded.push(escape_exclude(&relative));
        }
    }
    add_exclude_lines(store, &excluded)
}

/// Large files created after the one-time scan are found from the staged
/// changes only, so a checkpoint never walks the whole worktree again.
fn exclude_new_large_blobs(store: &Store, base: Option<&str>) -> Result<(), String> {
    let Some(base) = base else {
        return Ok(());
    };
    let changed = git_ok(
        store,
        &[
            "diff",
            "--cached",
            "--no-renames",
            "--name-only",
            "-z",
            base,
            "--",
        ],
    )?;
    let listing = git_ok(store, &["ls-files", "-s", "-z"])?;
    let mut index = HashMap::new();
    for entry in listing.split(|byte| *byte == 0) {
        if entry.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(entry);
        let mut parts = text.splitn(2, '\t');
        let Some(meta) = parts.next() else { continue };
        let Some(path) = parts.next() else { continue };
        let Some(oid) = meta.split_whitespace().nth(1) else {
            continue;
        };
        index.insert(path.to_string(), oid.to_string());
    }
    let mut removed = Vec::new();
    let mut excluded = Vec::new();
    for path in changed.split(|byte| *byte == 0) {
        if path.is_empty() {
            continue;
        }
        let path = String::from_utf8_lossy(path).to_string();
        let Some(oid) = index.get(&path) else {
            continue;
        };
        let size = git_text(store, &["cat-file", "-s", oid])?
            .parse::<u64>()
            .unwrap_or(0);
        if size > MAX_SNAPSHOT_BYTES {
            removed.push(path.clone());
            excluded.push(escape_exclude(&path));
        }
    }
    for path in &removed {
        git_ok(store, &["update-index", "--force-remove", "--", path])?;
    }
    add_exclude_lines(store, &excluded)
}

fn gitlink_paths(raw: &[u8]) -> Vec<String> {
    let mut paths = Vec::new();
    let mut fields = raw.split(|byte| *byte == 0);
    while let Some(meta) = fields.next() {
        let Some(path) = fields.next() else {
            break;
        };
        if meta.is_empty() || path.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(meta);
        let text = text.strip_prefix(':').unwrap_or(&text);
        let mut tokens = text.split_whitespace();
        let src_mode = tokens.next().unwrap_or_default();
        let dst_mode = tokens.next().unwrap_or_default();
        if (src_mode == "160000" || dst_mode == "160000") && !path.is_empty() {
            paths.push(String::from_utf8_lossy(path).to_string());
        }
    }
    paths
}

fn stage_all(store: &Store) -> Result<(), String> {
    git_ok(store, &["add", "-A", "--", "."])?;
    // Nested repositories are stored as gitlinks; skip them instead of
    // restoring a pointer we cannot materialize.
    let raw = git_ok(
        store,
        &["diff", "--cached", "--raw", "--no-renames", "-z", "--"],
    )?;
    for path in gitlink_paths(&raw) {
        git_ok(store, &["update-index", "--force-remove", "--", &path])?;
    }
    Ok(())
}

fn write_tree(store: &Store) -> Result<String, String> {
    git_text(store, &["write-tree"])
}

fn commit_tree(store: &Store, tree: &str, parent: Option<&str>) -> Result<String, String> {
    let mut args = vec!["commit-tree", tree, "-m", "snapshot"];
    if let Some(parent) = parent {
        args.push("-p");
        args.push(parent);
    }
    git_text(store, &args)
}

fn session_path(store: &Store, session_id: &str) -> PathBuf {
    store.sessions.join(format!("{}.json", fnv_hex(session_id)))
}

fn read_snapshot_meta(path: &Path) -> Option<String> {
    match crate::fsutil::read_capped(path, MAX_SNAPSHOT_META_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => String::from_utf8(bytes).ok(),
        _ => None,
    }
}

fn load_session(store: &Store, session_id: &str) -> SessionCheckpoints {
    let path = session_path(store, session_id);
    let Some(content) = read_snapshot_meta(&path) else {
        return SessionCheckpoints {
            session_id: session_id.to_string(),
            checkpoints: Vec::new(),
        };
    };
    let mut parsed: SessionCheckpoints = serde_json::from_str(&content).unwrap_or_default();
    if parsed.session_id.is_empty() {
        parsed.session_id = session_id.to_string();
    }
    parsed
}

fn save_session(store: &Store, session: &SessionCheckpoints) -> Result<(), String> {
    fs::create_dir_all(&store.sessions).map_err(|error| error.to_string())?;
    let body = serde_json::to_vec_pretty(session).map_err(|error| error.to_string())?;
    crate::fsutil::atomic_write(&session_path(store, &session.session_id), &body)
        .map_err(|error| error.to_string())
}

fn prune(session: &mut SessionCheckpoints) {
    if session.checkpoints.len() <= MAX_CHECKPOINTS {
        return;
    }
    let mut index = 0;
    while session.checkpoints.len() > MAX_CHECKPOINTS && index < session.checkpoints.len() {
        if session.checkpoints[index].end.is_some() {
            session.checkpoints.remove(index);
        } else {
            index += 1;
        }
    }
}

fn checkpoint_by_id<'a>(
    session: &'a SessionCheckpoints,
    id: Option<&str>,
) -> Option<&'a Checkpoint> {
    match id {
        Some(id) => session.checkpoints.iter().find(|item| item.id == id),
        None => session.checkpoints.last(),
    }
}

fn ensure_available() -> Result<(), String> {
    if git_available() {
        Ok(())
    } else {
        Err("未找到 git，无法使用文件快照".to_string())
    }
}

fn checkpoint_store(store: &Store, session_id: &str) -> Result<String, String> {
    ensure_store(store)?;
    let scanned = ensure_scanned(store);
    let mut session = load_session(store, session_id);
    let parent = session
        .checkpoints
        .last()
        .map(|item| item.end.clone().unwrap_or_else(|| item.commit.clone()));
    if !scanned {
        exclude_new_untracked_large_files(store)?;
    }
    stage_all(store)?;
    exclude_new_large_blobs(store, parent.as_deref())?;
    let tree = write_tree(store)?;
    let commit = commit_tree(store, &tree, parent.as_deref())?;
    let checkpoint = Checkpoint {
        id: crate::goose::generate_token(),
        commit,
        end: None,
        created_at: now_millis(),
        finished_at: None,
        undone: false,
        raced: false,
    };
    let id = checkpoint.id.clone();
    session.checkpoints.push(checkpoint);
    prune(&mut session);
    save_session(store, &session)?;
    Ok(id)
}

fn finish_store(store: &Store, session_id: &str, checkpoint_id: &str) -> Result<(), String> {
    let mut session = load_session(store, session_id);
    let Some(index) = session
        .checkpoints
        .iter()
        .position(|item| item.id == checkpoint_id)
    else {
        return Ok(());
    };
    if session.checkpoints[index].end.is_some() {
        return Ok(());
    }
    exclude_new_untracked_large_files(store)?;
    stage_all(store)?;
    let commit = session.checkpoints[index].commit.clone();
    exclude_new_large_blobs(store, Some(&commit))?;
    let tree = write_tree(store)?;
    let end = commit_tree(store, &tree, Some(&commit))?;
    session.checkpoints[index].end = Some(end);
    session.checkpoints[index].finished_at = Some(now_millis());
    save_session(store, &session)
}

fn mark_raced_store(store: &Store, session_id: &str, checkpoint_id: &str) -> Result<(), String> {
    let mut session = load_session(store, session_id);
    let Some(index) = session
        .checkpoints
        .iter()
        .position(|item| item.id == checkpoint_id)
    else {
        return Ok(());
    };
    session.checkpoints[index].raced = true;
    save_session(store, &session)
}

#[tauri::command]
pub fn snapshot_status(
    state: State<'_, BackendState>,
    workspace: String,
) -> Result<SnapshotStatus, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    if workspace.trim().is_empty() {
        return Ok(SnapshotStatus {
            available: false,
            reason: Some("未选择工作区".to_string()),
        });
    }
    if !git_available() {
        return Ok(SnapshotStatus {
            available: false,
            reason: Some("未找到 git".to_string()),
        });
    }
    Ok(SnapshotStatus {
        available: true,
        reason: None,
    })
}

#[tauri::command]
pub async fn snapshot_checkpoint(
    state: State<'_, BackendState>,
    workspace: String,
    session_id: String,
) -> Result<Option<String>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_available()?;
        let _lock = SNAPSHOT_LOCK.lock().map_err(|_| "快照状态不可用")?;
        let store = store_for(&home, &workspace)?;
        checkpoint_store(&store, &session_id).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn snapshot_finish(
    state: State<'_, BackendState>,
    workspace: String,
    session_id: String,
    checkpoint_id: String,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_available()?;
        let _lock = SNAPSHOT_LOCK.lock().map_err(|_| "快照状态不可用")?;
        let store = store_for(&home, &workspace)?;
        finish_store(&store, &session_id, &checkpoint_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn snapshot_mark_raced(
    state: State<'_, BackendState>,
    workspace: String,
    session_id: String,
    checkpoint_id: String,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_available()?;
        let _lock = SNAPSHOT_LOCK.lock().map_err(|_| "快照状态不可用")?;
        let store = store_for(&home, &workspace)?;
        mark_raced_store(&store, &session_id, &checkpoint_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Prepares the store when a workspace opens: the one-time large-file scan and
/// a staged tree so the first turn's checkpoint does not pay for either.
#[tauri::command]
pub async fn snapshot_warm(
    state: State<'_, BackendState>,
    workspace: String,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_available()?;
        let _lock = SNAPSHOT_LOCK.lock().map_err(|_| "快照状态不可用")?;
        let store = store_for(&home, &workspace)?;
        ensure_store(&store)?;
        let scanned = ensure_scanned(&store);
        if !scanned {
            exclude_new_untracked_large_files(&store)?;
        }
        stage_all(&store)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn overlap_message(root: &Path, current_session: &str, checkpoint: &Checkpoint) -> Option<String> {
    let entries = fs::read_dir(root).ok()?;
    let end = checkpoint.finished_at.unwrap_or(u64::MAX);
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Some(content) = read_snapshot_meta(&path) else {
            continue;
        };
        let Ok(session) = serde_json::from_str::<SessionCheckpoints>(&content) else {
            continue;
        };
        if session.session_id == current_session {
            continue;
        }
        for other in &session.checkpoints {
            let other_end = other.finished_at.unwrap_or(u64::MAX);
            if other.created_at < end && other_end > checkpoint.created_at {
                return Some(format!(
                    "另一会话（{}）在同一目录的回合时间重叠，无法安全一键撤销",
                    session.session_id
                ));
            }
        }
    }
    None
}

struct MergeHunk {
    start: usize,
    len: usize,
    lines: Vec<String>,
}

fn split_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split_inclusive('\n').map(str::to_string).collect()
}

fn side_hunks(base: &[String], side: &[String]) -> Vec<MergeHunk> {
    let base_refs: Vec<&str> = base.iter().map(String::as_str).collect();
    let side_refs: Vec<&str> = side.iter().map(String::as_str).collect();
    let diff = TextDiff::from_slices(&base_refs, &side_refs);
    let mut hunks = Vec::new();
    for op in diff.ops() {
        match op {
            DiffOp::Equal { .. } => {}
            DiffOp::Delete {
                old_index, old_len, ..
            } => hunks.push(MergeHunk {
                start: *old_index,
                len: *old_len,
                lines: Vec::new(),
            }),
            DiffOp::Insert {
                old_index,
                new_index,
                new_len,
            } => hunks.push(MergeHunk {
                start: *old_index,
                len: 0,
                lines: side[*new_index..*new_index + *new_len].to_vec(),
            }),
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => hunks.push(MergeHunk {
                start: *old_index,
                len: *old_len,
                lines: side[*new_index..*new_index + *new_len].to_vec(),
            }),
        }
    }
    hunks
}

fn merge_hunks(ours: Vec<MergeHunk>, theirs: Vec<MergeHunk>) -> Option<Vec<MergeHunk>> {
    let mut all: Vec<MergeHunk> = ours.into_iter().chain(theirs).collect();
    all.sort_by_key(|hunk| (hunk.start, hunk.len));
    let mut merged: Vec<MergeHunk> = Vec::new();
    for hunk in all {
        if let Some(last) = merged.last() {
            let last_end = last.start + last.len;
            let same_insert_point = last.len == 0 && hunk.len == 0 && last.start == hunk.start;
            if hunk.start < last_end || same_insert_point {
                if last.start == hunk.start && last.len == hunk.len && last.lines == hunk.lines {
                    continue;
                }
                return None;
            }
        }
        merged.push(hunk);
    }
    Some(merged)
}

fn apply_hunks(base: &[String], hunks: &[MergeHunk]) -> String {
    let mut output = String::new();
    let mut position = 0;
    for hunk in hunks {
        for line in &base[position..hunk.start] {
            output.push_str(line);
        }
        for line in &hunk.lines {
            output.push_str(line);
        }
        position = hunk.start + hunk.len;
    }
    for line in &base[position..] {
        output.push_str(line);
    }
    output
}

/// Merges independent line changes. `ours` and `theirs` are both expressed
/// relative to `base`; overlapping changes return `None`.
fn merge_three_way(base: &str, ours: &str, theirs: &str) -> Option<String> {
    if ours == theirs {
        return Some(ours.to_string());
    }
    if ours == base {
        return Some(theirs.to_string());
    }
    if theirs == base {
        return Some(ours.to_string());
    }
    let base_lines = split_lines(base);
    let our_hunks = side_hunks(&base_lines, &split_lines(ours));
    let their_hunks = side_hunks(&base_lines, &split_lines(theirs));
    let merged = merge_hunks(our_hunks, their_hunks)?;
    Some(apply_hunks(&base_lines, &merged))
}

fn merge_undo_content(
    store: &Store,
    checkpoint_commit: &str,
    end_commit: &str,
    path: &str,
    current_path: &Path,
) -> Result<Option<String>, String> {
    if blob_mode(store, end_commit, path)?.as_deref() == Some("120000")
        || blob_mode(store, checkpoint_commit, path)?.as_deref() == Some("120000")
    {
        return Ok(None);
    }
    let Some(end_bytes) = blob_bytes(store, end_commit, path)? else {
        return Ok(None);
    };
    let Some(base_bytes) = blob_bytes(store, checkpoint_commit, path)? else {
        return Ok(None);
    };
    let Ok(crate::fsutil::CappedRead::Loaded(current_bytes)) =
        crate::fsutil::read_capped(current_path, MAX_SNAPSHOT_BYTES as usize)
    else {
        return Ok(None);
    };
    let (Ok(end_text), Ok(base_text), Ok(current_text)) = (
        std::str::from_utf8(&end_bytes),
        std::str::from_utf8(&base_bytes),
        std::str::from_utf8(&current_bytes),
    ) else {
        return Ok(None);
    };
    Ok(merge_three_way(end_text, current_text, base_text))
}

fn compute_plan(
    store: &Store,
    session: &SessionCheckpoints,
    checkpoint_id: Option<&str>,
) -> Result<(SnapshotPlan, Checkpoint), String> {
    let checkpoint = checkpoint_by_id(session, checkpoint_id)
        .ok_or_else(|| "没有可撤销的回合快照".to_string())?
        .clone();
    let Some(end) = checkpoint.end.clone() else {
        return Err("上一轮尚未结束，无法撤销".to_string());
    };
    if let Some(message) = overlap_message(&store.sessions, &session.session_id, &checkpoint) {
        return Err(message);
    }
    if checkpoint.raced {
        return Err("该回合的起始快照在工具执行后完成，无法安全撤销".to_string());
    }

    let diff = git_ok(
        store,
        &[
            "diff",
            "--no-renames",
            "--name-status",
            "-z",
            &checkpoint.commit,
            &end,
        ],
    )?;
    let mut fields = diff
        .split(|byte| *byte == 0)
        .map(|part| String::from_utf8_lossy(part).to_string());
    let mut files = Vec::new();
    while let Some(status) = fields.next() {
        if status.is_empty() {
            continue;
        }
        let Some(path) = fields.next() else { break };
        if path.is_empty() {
            continue;
        }
        let end_oid = blob_at(store, &end, &path)?;
        let current_path = match safe_join(&store.work_tree, &path) {
            Some(value) => value,
            None => continue,
        };
        let current_oid = hash_file(store, &current_path)?;
        let conflict = current_oid != end_oid;
        let merged = if conflict {
            merge_undo_content(store, &checkpoint.commit, &end, &path, &current_path)?
        } else {
            None
        };
        let status = if !conflict {
            "restore"
        } else if merged.is_some() {
            "merge"
        } else {
            "conflict"
        };
        files.push(SnapshotPlanFile {
            path,
            status: status.to_string(),
            change: match status.chars().next() {
                Some('A') => "added",
                Some('D') => "deleted",
                _ => "modified",
            }
            .to_string(),
            merged,
        });
    }
    Ok((
        SnapshotPlan {
            checkpoint_id: checkpoint.id.clone(),
            files,
        },
        checkpoint,
    ))
}

fn blob_at(store: &Store, commit: &str, path: &str) -> Result<Option<String>, String> {
    let spec = format!("{commit}:{path}");
    let output = run_git(&store.git_dir, &store.work_tree, &["cat-file", "-e", &spec])
        .map_err(|error| format!("无法读取快照：{error}"))?;
    if !output.status.success() {
        return Ok(None);
    }
    let oid = git_text(store, &["rev-parse", &spec])?;
    Ok(Some(oid))
}

fn blob_bytes(store: &Store, commit: &str, path: &str) -> Result<Option<Vec<u8>>, String> {
    match blob_at(store, commit, path)? {
        Some(oid) => Ok(Some(git_ok(store, &["cat-file", "blob", &oid])?)),
        None => Ok(None),
    }
}

fn strip_extended(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

fn hash_file(store: &Store, path: &Path) -> Result<Option<String>, String> {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return Ok(None);
    };
    if metadata.file_type().is_symlink() {
        let target = fs::read_link(path).map_err(|error| error.to_string())?;
        return hash_symlink(store, &target);
    }
    let plain = strip_extended(path);
    let output = run_git(
        &store.git_dir,
        &store.work_tree,
        &["hash-object", "--", &plain.to_string_lossy()],
    )
    .map_err(|error| format!("无法计算文件哈希：{error}"))?;
    if !output.status.success() {
        return Ok(None);
    }
    Ok(Some(
        String::from_utf8_lossy(&output.stdout).trim().to_string(),
    ))
}

/// `git hash-object` follows links, so hash the link text directly.
fn hash_symlink(store: &Store, target: &Path) -> Result<Option<String>, String> {
    let mut child = crate::platform::quiet_command("git")
        .arg("--git-dir")
        .arg(&store.git_dir)
        .arg("--work-tree")
        .arg(&store.work_tree)
        .args(["hash-object", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("无法计算链接哈希：{error}"))?;
    let Some(mut stdin) = child.stdin.take() else {
        return Ok(None);
    };
    stdin
        .write_all(target.to_string_lossy().as_bytes())
        .map_err(|error| error.to_string())?;
    drop(stdin);
    let output = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Ok(None);
    }
    Ok(Some(
        String::from_utf8_lossy(&output.stdout).trim().to_string(),
    ))
}

fn blob_mode(store: &Store, commit: &str, path: &str) -> Result<Option<String>, String> {
    let output = run_git(
        &store.git_dir,
        &store.work_tree,
        &["ls-tree", commit, "--", path],
    )
    .map_err(|error| format!("无法读取快照模式：{error}"))?;
    if !output.status.success() {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&output.stdout);
    Ok(text.split_whitespace().next().map(str::to_string))
}

#[cfg(windows)]
fn create_symlink(link: &Path, target: &str) -> io::Result<()> {
    use std::os::windows::fs::{symlink_dir, symlink_file};
    match symlink_file(target, link) {
        Ok(()) => Ok(()),
        Err(file_error) => symlink_dir(target, link)
            .map_err(|dir_error| io::Error::other(format!("{file_error}; {dir_error}"))),
    }
}

#[cfg(not(windows))]
fn create_symlink(_link: &Path, _target: &str) -> io::Result<()> {
    Err(io::Error::other(
        "symbolic links are only supported on Windows",
    ))
}

fn safe_join(root: &Path, relative: &str) -> Option<PathBuf> {
    let path = Path::new(relative);
    if path.is_absolute() || relative.contains(':') || relative.contains('\\') {
        return None;
    }
    let mut output = root.to_path_buf();
    for component in path.components() {
        match component {
            Component::Normal(value) => output.push(value),
            _ => return None,
        }
    }
    Some(output)
}

/// Resolves a snapshot path for writing: the parent must still resolve inside
/// the workspace, and a link at the path itself is replaced instead of being
/// written through.
fn checked_target(store: &Store, relative: &str) -> Option<PathBuf> {
    let target = safe_join(&store.work_tree, relative)?;
    let parent = target.parent()?;
    let real = parent.canonicalize().ok()?;
    if !real.starts_with(&store.work_tree) {
        return None;
    }
    if fs::symlink_metadata(&target)
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(false)
    {
        fs::remove_file(&target).ok()?;
    }
    Some(target)
}

#[tauri::command]
pub async fn snapshot_plan_undo(
    state: State<'_, BackendState>,
    workspace: String,
    session_id: String,
    checkpoint_id: Option<String>,
) -> Result<SnapshotPlan, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_available()?;
        let _lock = SNAPSHOT_LOCK.lock().map_err(|_| "快照状态不可用")?;
        let store = store_for(&home, &workspace)?;
        let session = load_session(&store, &session_id);
        compute_plan(&store, &session, checkpoint_id.as_deref()).map(|(plan, _)| plan)
    })
    .await
    .map_err(|error| error.to_string())?
}

impl Store {
    fn overwrite_dir(&self, checkpoint_id: &str) -> PathBuf {
        self.git_dir
            .parent()
            .unwrap_or(&self.git_dir)
            .join("overwritten")
            .join(fnv_hex(checkpoint_id))
    }
}

fn undo_store(
    store: &Store,
    session_id: &str,
    checkpoint_id: Option<&str>,
    force: bool,
) -> Result<UndoResult, String> {
    let mut session = load_session(store, session_id);
    let (plan, checkpoint) = compute_plan(store, &session, checkpoint_id)?;
    let mut restored = 0u32;
    let mut kept = 0u32;

    for file in &plan.files {
        let eligible = file.status == "restore"
            || file.status == "merge"
            || (force && file.status == "conflict");
        if !eligible {
            kept += 1;
            continue;
        }
        let Some(target) = safe_join(&store.work_tree, &file.path) else {
            kept += 1;
            continue;
        };
        if force && file.status == "conflict" && target.exists() {
            let backup = store
                .overwrite_dir(&checkpoint.id)
                .join(file.path.replace('/', std::path::MAIN_SEPARATOR_STR));
            let parent = backup
                .parent()
                .ok_or_else(|| format!("覆盖前备份路径无效：{}", file.path))?;
            fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建覆盖前备份目录 {}：{error}", file.path))?;
            crate::fsutil::atomic_copy(&target, &backup)
                .map_err(|error| format!("无法备份覆盖前文件 {}：{error}", file.path))?;
        }
        if file.status == "merge" {
            let Some(merged) = file.merged.as_deref() else {
                kept += 1;
                continue;
            };
            let Some(target) = checked_target(store, &file.path) else {
                kept += 1;
                continue;
            };
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            fs::write(&target, merged.as_bytes()).map_err(|error| error.to_string())?;
            restored += 1;
            continue;
        }
        let pre = blob_at(store, &checkpoint.commit, &file.path)?;
        match pre {
            Some(oid) => {
                let bytes = git_ok(store, &["cat-file", "blob", &oid])?;
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                let Some(target) = checked_target(store, &file.path) else {
                    kept += 1;
                    continue;
                };
                if blob_mode(store, &checkpoint.commit, &file.path)?.as_deref() == Some("120000") {
                    let link_text = String::from_utf8_lossy(&bytes).into_owned();
                    if fs::symlink_metadata(&target).is_ok() {
                        fs::remove_file(&target).map_err(|error| error.to_string())?;
                    }
                    create_symlink(&target, &link_text)
                        .map_err(|error| format!("无法恢复符号链接 {}：{error}", file.path))?;
                    restored += 1;
                    continue;
                }
                fs::write(&target, bytes).map_err(|error| error.to_string())?;
                restored += 1;
            }
            None => {
                let Some(target) = checked_target(store, &file.path) else {
                    kept += 1;
                    continue;
                };
                if target.exists() {
                    fs::remove_file(&target).map_err(|error| error.to_string())?;
                }
                restored += 1;
            }
        }
    }

    if let Some(item) = session
        .checkpoints
        .iter_mut()
        .find(|item| item.id == checkpoint.id)
    {
        item.undone = true;
    }
    save_session(store, &session)?;
    Ok(UndoResult { restored, kept })
}

#[tauri::command]
pub async fn snapshot_undo(
    state: State<'_, BackendState>,
    workspace: String,
    session_id: String,
    checkpoint_id: Option<String>,
    force: bool,
) -> Result<UndoResult, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_available()?;
        let _lock = SNAPSHOT_LOCK.lock().map_err(|_| "快照状态不可用")?;
        let store = store_for(&home, &workspace)?;
        undo_store(&store, &session_id, checkpoint_id.as_deref(), force)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn restore_overwritten_store(store: &Store, checkpoint_id: &str) -> Result<u32, String> {
    let root = store.overwrite_dir(checkpoint_id);
    if !root.exists() {
        return Ok(0);
    }
    let mut restored = 0u32;
    let mut stack = vec![root.clone()];
    while let Some(directory) = stack.pop() {
        for entry in fs::read_dir(&directory)
            .map_err(|error| error.to_string())?
            .flatten()
        {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let Ok(relative) = path.strip_prefix(&root) else {
                continue;
            };
            let relative = relative.to_string_lossy().replace('\\', "/");
            let Some(target) = safe_join(&store.work_tree, &relative) else {
                continue;
            };
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            let Some(target) = checked_target(store, &relative) else {
                continue;
            };
            fs::copy(&path, &target).map_err(|error| error.to_string())?;
            restored += 1;
        }
    }
    Ok(restored)
}

#[tauri::command]
pub async fn snapshot_restore_overwritten(
    state: State<'_, BackendState>,
    workspace: String,
    checkpoint_id: String,
) -> Result<u32, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let home = state.home.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_available()?;
        let _lock = SNAPSHOT_LOCK.lock().map_err(|_| "快照状态不可用")?;
        let store = store_for(&home, &workspace)?;
        restore_overwritten_store(&store, &checkpoint_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_root() -> PathBuf {
        static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::env::temp_dir().join(format!(
            "zoder-snapshots-{}-{}-{sequence}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ))
    }

    fn test_store() -> (PathBuf, Store) {
        let root = unique_root();
        let work = root.join("work");
        fs::create_dir_all(&work).unwrap();
        let store = Store {
            git_dir: root.join("store"),
            sessions: root.join("sessions"),
            work_tree: work.canonicalize().unwrap(),
        };
        ensure_store(&store).unwrap();
        (root, store)
    }

    #[test]
    fn finds_gitlink_paths_in_raw_staged_diff() {
        let raw = b":000000 160000 0000000000000000000000000000000000000000 ca2b14f0000000000000000000000000000000000 A\0nested\0:000000 100644 0000000000000000000000000000000000000000 97fbec0000000000000000000000000000000000 A\0top.txt\0:M 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 M\0changed.txt\0";
        assert_eq!(gitlink_paths(raw), vec!["nested".to_string()]);
        assert!(gitlink_paths(b":000000 100644 0000000000000000000000000000000000000000 97fbec0000000000000000000000000000000000 A\0top.txt\0").is_empty());
    }

    #[test]
    fn rescans_and_excludes_new_large_files() {
        let (root, store) = test_store();
        write(&store, "small.txt", "x");
        scan_large_files(&store);

        write(
            &store,
            "new.bin",
            &"y".repeat(MAX_SNAPSHOT_BYTES as usize + 1),
        );
        scan_large_files(&store);
        scan_large_files(&store);

        let exclude = fs::read_to_string(store.git_dir.join("info").join("exclude")).unwrap();
        assert_eq!(exclude.matches("/new.bin").count(), 1);

        fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn refuses_to_write_through_a_junction() {
        let root = unique_root();
        let work = root.join("work");
        let outside = root.join("outside");
        fs::create_dir_all(&work).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let junction = work.join("jump");
        let linked = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false);
        if !linked {
            fs::remove_dir_all(root).ok();
            return;
        }

        let store = Store {
            git_dir: root.join("store"),
            sessions: root.join("sessions"),
            work_tree: work.canonicalize().unwrap(),
        };
        assert!(checked_target(&store, "jump/escape.txt").is_none());

        fs::remove_dir(&junction).ok();
        fs::remove_dir_all(root).ok();
    }

    fn write(store: &Store, path: &str, text: &str) {
        let target = safe_join(&store.work_tree, path).unwrap();
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(target, text).unwrap();
    }

    fn read(store: &Store, path: &str) -> String {
        fs::read_to_string(safe_join(&store.work_tree, path).unwrap()).unwrap()
    }

    fn plan(store: &Store, session: &str) -> SnapshotPlan {
        let session_data = load_session(store, session);
        compute_plan(store, &session_data, None).unwrap().0
    }

    #[test]
    fn raced_checkpoints_refuse_undo() {
        let (root, store) = test_store();
        write(&store, "a.txt", "one\n");
        let id = checkpoint_store(&store, "s1").unwrap();
        mark_raced_store(&store, "s1", &id).unwrap();
        write(&store, "a.txt", "two\n");
        finish_store(&store, "s1", &id).unwrap();

        let session = load_session(&store, "s1");
        let error = compute_plan(&store, &session, None).unwrap_err();
        assert!(error.contains("无法安全撤销"), "{error}");
        assert_eq!(read(&store, "a.txt"), "two\n");

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn checkpoints_exclude_large_files_created_after_the_first_scan() {
        let (root, store) = test_store();
        write(&store, "small.txt", "x");
        checkpoint_store(&store, "s1").unwrap();

        write(
            &store,
            "big.bin",
            &"y".repeat(MAX_SNAPSHOT_BYTES as usize + 1),
        );
        checkpoint_store(&store, "s1").unwrap();

        let session = load_session(&store, "s1");
        let commit = session.checkpoints.last().unwrap().commit.clone();
        let listing = git_text(&store, &["ls-tree", "-r", "--name-only", &commit]).unwrap();
        assert!(!listing.contains("big.bin"), "{listing}");
        let exclude = fs::read_to_string(store.git_dir.join("info").join("exclude")).unwrap();
        assert_eq!(exclude.matches("/big.bin").count(), 1);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn undo_restores_files_changed_during_the_turn() {
        let (root, store) = test_store();
        write(&store, "a.txt", "one\n");
        let id = checkpoint_store(&store, "s1").unwrap();
        write(&store, "a.txt", "two\n");
        write(&store, "new.txt", "added\n");
        finish_store(&store, "s1", &id).unwrap();

        let plan = plan(&store, "s1");
        assert_eq!(plan.files.len(), 2);
        assert!(plan.files.iter().all(|file| file.status == "restore"));

        let result = undo_store(&store, "s1", None, false).unwrap();
        assert_eq!(result.restored, 2);
        assert_eq!(result.kept, 0);
        assert_eq!(read(&store, "a.txt"), "one\n");
        assert!(!store.work_tree.join("new.txt").exists());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn undo_keeps_user_edits_and_force_restores_them() {
        let (root, store) = test_store();
        write(&store, "a.txt", "one\n");
        let id = checkpoint_store(&store, "s1").unwrap();
        write(&store, "a.txt", "two\n");
        finish_store(&store, "s1", &id).unwrap();
        write(&store, "a.txt", "user\n");

        let plan = plan(&store, "s1");
        assert_eq!(plan.files[0].status, "conflict");

        let kept = undo_store(&store, "s1", None, false).unwrap();
        assert_eq!(kept.kept, 1);
        assert_eq!(read(&store, "a.txt"), "user\n");

        let forced = undo_store(&store, "s1", None, true).unwrap();
        assert_eq!(forced.restored, 1);
        assert_eq!(read(&store, "a.txt"), "one\n");

        let restored = restore_overwritten_store(&store, &id).unwrap();
        assert_eq!(restored, 1);
        assert_eq!(read(&store, "a.txt"), "user\n");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn forced_undo_refuses_to_overwrite_when_backup_fails() {
        let (root, store) = test_store();
        write(&store, "a.txt", "one\n");
        let id = checkpoint_store(&store, "s1").unwrap();
        write(&store, "a.txt", "two\n");
        finish_store(&store, "s1", &id).unwrap();
        write(&store, "a.txt", "user\n");

        // A directory at the backup path makes the pre-overwrite backup fail.
        let backup = store.overwrite_dir(&id).join("a.txt");
        fs::create_dir_all(&backup).unwrap();

        let error = undo_store(&store, "s1", None, true).unwrap_err();
        assert!(error.contains("无法备份覆盖前文件"), "{error}");
        assert_eq!(read(&store, "a.txt"), "user\n");
        let session = load_session(&store, "s1");
        let checkpoint = session
            .checkpoints
            .iter()
            .find(|checkpoint| checkpoint.id == id)
            .unwrap();
        assert!(!checkpoint.undone);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn deleted_files_are_restored_by_undo() {
        let (root, store) = test_store();
        write(&store, "keep.txt", "payload\n");
        let id = checkpoint_store(&store, "s1").unwrap();
        fs::remove_file(store.work_tree.join("keep.txt")).unwrap();
        finish_store(&store, "s1", &id).unwrap();

        let result = undo_store(&store, "s1", None, false).unwrap();
        assert_eq!(result.restored, 1);
        assert_eq!(read(&store, "keep.txt"), "payload\n");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn snapshots_skip_large_files() {
        let (root, store) = test_store();
        write(&store, "small.txt", "ok\n");
        let big = vec![b'x'; (MAX_SNAPSHOT_BYTES + 1024) as usize];
        fs::write(store.work_tree.join("big.bin"), big).unwrap();
        checkpoint_store(&store, "s1").unwrap();

        let listing =
            String::from_utf8_lossy(&git_ok(&store, &["ls-files", "-z"]).unwrap()).to_string();
        assert!(listing.contains("small.txt"));
        assert!(!listing.contains("big.bin"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn ignores_an_oversized_session_file() {
        let (root, store) = test_store();
        fs::create_dir_all(&store.sessions).unwrap();
        fs::write(
            session_path(&store, "s1"),
            vec![b' '; MAX_SNAPSHOT_META_BYTES + 1],
        )
        .unwrap();
        assert!(load_session(&store, "s1").checkpoints.is_empty());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_file_that_grew_past_the_snapshot_cap_is_a_conflict_without_reading_it() {
        let (root, store) = test_store();
        write(&store, "a.txt", "base\n");
        let id = checkpoint_store(&store, "s1").unwrap();
        write(&store, "a.txt", "agent\n");
        finish_store(&store, "s1", &id).unwrap();
        let grown = vec![b'x'; (MAX_SNAPSHOT_BYTES + 1024) as usize];
        fs::write(store.work_tree.join("a.txt"), &grown).unwrap();

        let result = undo_store(&store, "s1", None, false).unwrap();
        assert_eq!(result.restored, 0);
        assert_eq!(result.kept, 1);
        assert_eq!(fs::read(store.work_tree.join("a.txt")).unwrap(), grown);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn strips_extended_windows_prefixes() {
        assert_eq!(
            strip_extended(Path::new(r"\\?\C:\work\a.txt")),
            PathBuf::from(r"C:\work\a.txt")
        );
        assert_eq!(
            strip_extended(Path::new(r"\\?\UNC\server\share\a.txt")),
            PathBuf::from(r"\\server\share\a.txt")
        );
    }

    #[test]
    fn undo_keeps_user_files_outside_the_turn() {
        let (root, store) = test_store();
        write(
            &store, "a.txt", "one
",
        );
        let id = checkpoint_store(&store, "s1").unwrap();
        write(
            &store, "a.txt", "two
",
        );
        finish_store(&store, "s1", &id).unwrap();
        write(
            &store, "b.txt", "user
",
        );

        let result = undo_store(&store, "s1", None, false).unwrap();
        assert_eq!(result.restored, 1);
        assert_eq!(
            read(&store, "a.txt"),
            "one
"
        );
        assert_eq!(
            read(&store, "b.txt"),
            "user
"
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn refuses_undo_when_another_session_overlaps() {
        let (root, store) = test_store();
        write(
            &store, "a.txt", "one
",
        );
        let id = checkpoint_store(&store, "s1").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1100));
        checkpoint_store(&store, "s2").unwrap();
        write(
            &store, "a.txt", "two
",
        );
        finish_store(&store, "s1", &id).unwrap();

        let error = undo_store(&store, "s1", None, false).unwrap_err();
        assert!(error.contains("重叠"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn undo_requires_a_finished_checkpoint() {
        let (root, store) = test_store();
        write(&store, "a.txt", "one\n");
        let _id = checkpoint_store(&store, "s1").unwrap();
        let error = undo_store(&store, "s1", None, false).unwrap_err();
        assert!(error.contains("尚未结束"));
        fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn undo_restores_symbolic_links() {
        use std::os::windows::fs::symlink_file;

        let (root, store) = test_store();
        write(&store, "target.txt", "hi\n");
        let link = safe_join(&store.work_tree, "link.txt").unwrap();
        if symlink_file("target.txt", &link).is_err() {
            fs::remove_dir_all(root).ok();
            return;
        }
        let id = checkpoint_store(&store, "s1").unwrap();
        fs::remove_file(&link).unwrap();
        finish_store(&store, "s1", &id).unwrap();

        let plan = plan(&store, "s1");
        assert_eq!(
            plan.files
                .iter()
                .map(|file| file.status.as_str())
                .collect::<Vec<_>>(),
            vec!["restore"]
        );

        let result = undo_store(&store, "s1", None, false).unwrap();
        assert_eq!(result.restored, 1);
        let metadata = fs::symlink_metadata(&link).unwrap();
        assert!(metadata.file_type().is_symlink());
        assert_eq!(fs::read_link(&link).unwrap(), PathBuf::from("target.txt"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn merges_independent_line_changes() {
        let base = "a\nb\nc\n";
        let ours = "a\nB-user\nc\n";
        let theirs = "a\nb\nC-agent\n";

        assert_eq!(
            merge_three_way(base, ours, theirs).as_deref(),
            Some("a\nB-user\nC-agent\n")
        );
    }

    #[test]
    fn rejects_overlapping_line_changes() {
        let base = "a\nb\nc\n";

        assert_eq!(merge_three_way(base, "a\nX\nc\n", "a\nY\nc\n"), None);
    }

    #[test]
    fn merges_a_deletion_with_another_edit() {
        let base = "a\nb\nc\n";
        let ours = "a\nb\nc-user\n";
        let theirs = "a\nc\n";

        assert_eq!(
            merge_three_way(base, ours, theirs).as_deref(),
            Some("a\nc-user\n")
        );
    }

    #[test]
    fn merges_an_insertion_with_another_edit() {
        let base = "a\nb\n";
        let ours = "a\nb\nuser\n";
        let theirs = "a\nnew\nb\n";

        assert_eq!(
            merge_three_way(base, ours, theirs).as_deref(),
            Some("a\nnew\nb\nuser\n")
        );
    }

    #[test]
    fn preserves_crlf_line_endings() {
        let base = "a\r\nb\r\n";
        let ours = "a\r\nB\r\n";
        let theirs = "a\r\nb\r\nc\r\n";

        assert_eq!(
            merge_three_way(base, ours, theirs).as_deref(),
            Some("a\r\nB\r\nc\r\n")
        );
    }

    #[test]
    fn forced_undo_streams_the_backup_of_an_oversized_conflict() {
        let (root, store) = test_store();
        write(&store, "a.txt", "base\n");
        let id = checkpoint_store(&store, "s1").unwrap();
        write(&store, "a.txt", "agent\n");
        finish_store(&store, "s1", &id).unwrap();
        let grown = vec![b'x'; (MAX_SNAPSHOT_BYTES + 1024) as usize];
        fs::write(store.work_tree.join("a.txt"), &grown).unwrap();

        let result = undo_store(&store, "s1", None, true).unwrap();
        assert_eq!(result.restored, 1);
        assert_eq!(read(&store, "a.txt"), "base\n");
        assert_eq!(
            fs::read(store.overwrite_dir(&id).join("a.txt")).unwrap(),
            grown
        );
        fs::remove_dir_all(root).ok();
    }
}
