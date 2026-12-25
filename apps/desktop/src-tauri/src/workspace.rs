use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use ignore::{DirEntry as WalkEntry, WalkBuilder};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const MAX_ENTRIES: usize = 500;
const MAX_FILE_BYTES: u64 = 200 * 1024;
const MAX_WRITE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_MENTION_RESULTS: usize = 300;
const MAX_SEARCH_RESULTS: usize = 100;
const MAX_SEARCH_VISITED: usize = 5000;
const MAX_CONTENT_RESULTS: usize = 100;
const MAX_CONTENT_FILES: usize = 2000;
const MAX_CONTENT_VISITED: usize = 20_000;
const MAX_CONTENT_FILE_BYTES: u64 = 512 * 1024;
const MAX_GIT_META_BYTES: usize = 8 * 1024;
const CONTENT_LINE_PREVIEW: usize = 240;
const MAX_PREVIEW_CANCELS: usize = 128;
const MAX_PREVIEW_REQUEST_ID: usize = 128;
const PREVIEW_READ_CHUNK: usize = 64 * 1024;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    ".idea",
    ".next",
    ".turbo",
    ".venv",
    ".vscode",
    "__pycache__",
    "build",
    "dist",
    "node_modules",
    "target",
    "venv",
];

const IGNORED_FILES: &[&str] = &[".DS_Store", "Thumbs.db"];

static PREVIEW_CANCELS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
/// Rapid preview switching can queue many large decodes; serialize them so
/// peak memory stays near one decoded image, and drop queued requests that
/// were cancelled before they start.
static IMAGE_DECODE_SLOT: Mutex<()> = Mutex::new(());

struct CancelRegistration {
    id: String,
    flag: Arc<AtomicBool>,
}

impl CancelRegistration {
    fn flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.flag)
    }

    fn flag_ref(&self) -> &AtomicBool {
        self.flag.as_ref()
    }
}

impl Drop for CancelRegistration {
    fn drop(&mut self) {
        if let Ok(mut cancels) = PREVIEW_CANCELS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
        {
            cancels.remove(&self.id);
        }
    }
}

fn register_preview_cancel(request_id: Option<&str>) -> Option<CancelRegistration> {
    let id = request_id?.trim();
    if id.is_empty() || id.len() > MAX_PREVIEW_REQUEST_ID {
        return None;
    }
    let mut cancels = PREVIEW_CANCELS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()?;
    if cancels.len() >= MAX_PREVIEW_CANCELS {
        return None;
    }
    let flag = Arc::new(AtomicBool::new(false));
    cancels.insert(id.to_string(), Arc::clone(&flag));
    Some(CancelRegistration {
        id: id.to_string(),
        flag,
    })
}

fn is_cancelled(flag: Option<&AtomicBool>) -> bool {
    flag.is_some_and(|flag| flag.load(Ordering::SeqCst))
}

fn cancelled_error() -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, "预览已取消")
}

fn read_file_bytes(
    file: &mut std::fs::File,
    max_bytes: u64,
    cancel: Option<&AtomicBool>,
) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; PREVIEW_READ_CHUNK];
    loop {
        if is_cancelled(cancel) {
            return Err(cancelled_error());
        }
        let read = file.read(&mut chunk)?;
        if read == 0 {
            return Ok(bytes);
        }
        bytes.extend_from_slice(&chunk[..read]);
        if bytes.len() as u64 > max_bytes {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "文件超过大小限制",
            ));
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentMatch {
    pub path: String,
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub path: String,
    pub mime: String,
    pub kind: String,
    pub size: u64,
    pub mtime_ms: u64,
}

pub fn resolve_within(root: &Path, relative: &str) -> io::Result<PathBuf> {
    let root = root.canonicalize()?;
    if !root.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "工作区不是目录",
        ));
    }
    if relative.is_empty() {
        return Ok(root);
    }
    if relative.starts_with('/') || relative.starts_with('\\') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "路径必须位于工作区内",
        ));
    }

    let relative_path = Path::new(relative);
    if relative_path.is_absolute()
        || relative_path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "路径必须位于工作区内",
        ));
    }

    let resolved = root.join(relative_path).canonicalize()?;
    if !resolved.starts_with(&root) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "路径必须位于工作区内",
        ));
    }
    Ok(resolved)
}

/// Returns the path relative to the canonical workspace root with forward
/// slashes. Falls back to canonicalizing the entry when the walker produced a
/// differently-spelled root (short names, mapped drives).
fn relative_slash(root: &Path, path: &Path) -> Option<String> {
    if let Ok(relative) = path.strip_prefix(root) {
        return Some(relative.to_string_lossy().replace('\\', "/"));
    }
    let canonical = path.canonicalize().ok()?;
    let relative = canonical.strip_prefix(root).ok()?;
    Some(relative.to_string_lossy().replace('\\', "/"))
}

fn keep_walk_entry(entry: &WalkEntry) -> bool {
    if entry.depth() == 0 {
        return true;
    }
    let name = entry.file_name().to_string_lossy();
    if entry
        .file_type()
        .is_some_and(|file_type| file_type.is_dir())
    {
        !IGNORED_DIRS.contains(&name.as_ref())
    } else {
        !IGNORED_FILES.contains(&name.as_ref())
    }
}

pub(crate) fn workspace_walker(root: &Path) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .follow_links(false)
        .require_git(false)
        .git_global(false);
    builder.filter_entry(keep_walk_entry);
    builder
}

pub fn list_dir(root: &Path, relative: &str) -> io::Result<Vec<DirEntry>> {
    let root = root.canonicalize()?;
    let target = resolve_within(&root, relative)?;
    let mut entries = Vec::new();

    let mut builder = workspace_walker(&target);
    builder.max_depth(Some(1));
    for result in builder.build() {
        let entry = match result {
            Ok(entry) => entry,
            Err(error) => {
                if error.depth() == Some(0) {
                    return Err(io::Error::other(error));
                }
                continue;
            }
        };
        if entry.depth() == 0 {
            continue;
        }
        if entries.len() >= MAX_ENTRIES {
            break;
        }
        let Some(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let Some(path) = relative_slash(&root, entry.path()) else {
            continue;
        };
        if path.is_empty() {
            continue;
        }
        entries.push(DirEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path,
            is_dir: file_type.is_dir(),
        });
    }

    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

pub fn read_text_file(root: &Path, relative: &str) -> io::Result<String> {
    read_text_file_with_cancel(root, relative, None)
}

fn read_text_file_with_cancel(
    root: &Path,
    relative: &str,
    cancel: Option<&AtomicBool>,
) -> io::Result<String> {
    let path = resolve_within(root, relative)?;
    let mut file = crate::platform::open_file_within(&path, root)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "目标不是文件"));
    }
    if metadata.len() > MAX_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "文件超过 200 KB",
        ));
    }
    let bytes = read_file_bytes(&mut file, MAX_FILE_BYTES, cancel)?;
    String::from_utf8(bytes).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("不是 UTF-8 文本: {error}"),
        )
    })
}

fn file_extension(path: &Path) -> Option<String> {
    Some(path.extension()?.to_string_lossy().to_lowercase())
}

pub(crate) fn preview_kind(path: &Path) -> &'static str {
    let extension = file_extension(path);
    let extension = extension.as_deref();
    match extension {
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "ico" | "avif") => "image",
        Some("md" | "markdown") => "markdown",
        Some("html" | "htm") => "html",
        Some("pdf") => "pdf",
        Some("mp3" | "wav" | "ogg" | "flac" | "m4a") => "audio",
        Some("mp4" | "webm" | "mov" | "mkv" | "avi") => "video",
        Some(
            "zip" | "7z" | "rar" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "exe" | "dll" | "so"
            | "dylib" | "bin" | "class" | "jar" | "war" | "woff" | "woff2" | "ttf" | "otf" | "eot"
            | "heic" | "heif" | "tiff" | "tif" | "docx" | "xlsx" | "pptx",
        ) => "binary",
        _ => "text",
    }
}

pub(crate) fn mime_for_path(path: &Path) -> &'static str {
    match file_extension(path).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("avif") => "image/avif",
        Some("md" | "markdown") => "text/markdown",
        Some("json" | "jsonc") => "application/json",
        Some("yaml" | "yml") => "text/yaml",
        Some("toml") => "application/toml",
        Some("xml") => "application/xml",
        Some("html" | "htm") => "text/html",
        Some("css") => "text/css",
        Some("js" | "mjs" | "cjs" | "jsx" | "ts" | "tsx") => "text/javascript",
        Some("wasm") => "application/wasm",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("eot") => "application/vnd.ms-fontobject",
        Some("csv") => "text/csv",
        Some("pdf") => "application/pdf",
        Some("zip") => "application/zip",
        Some("7z") => "application/x-7z-compressed",
        Some("rar") => "application/vnd.rar",
        Some("tar") => "application/x-tar",
        Some("gz" | "tgz") => "application/gzip",
        Some("bz2") => "application/x-bzip2",
        Some("xz") => "application/x-xz",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("flac") => "audio/flac",
        Some("m4a") => "audio/mp4",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        _ => match preview_kind(path) {
            "text" | "markdown" => "text/plain",
            _ => "application/octet-stream",
        },
    }
}

fn image_mime(path: &Path) -> Option<&'static str> {
    (preview_kind(path) == "image").then(|| mime_for_path(path))
}

fn mtime_ms(metadata: &std::fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn read_file_meta(root: &Path, relative: &str) -> io::Result<FileMeta> {
    let path = resolve_within(root, relative)?;
    let file = crate::platform::open_file_within(&path, root)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "目标不是文件"));
    }

    Ok(FileMeta {
        path: relative.to_string(),
        mime: mime_for_path(&path).to_string(),
        kind: preview_kind(&path).to_string(),
        size: metadata.len(),
        mtime_ms: mtime_ms(&metadata),
    })
}

#[cfg(test)]
fn read_image_data(root: &Path, relative: &str) -> io::Result<String> {
    read_image_data_with_options(root, relative, None, None)
}

#[cfg(test)]
fn read_image_data_with_options(
    root: &Path,
    relative: &str,
    max_dimension: Option<u32>,
    cache: Option<&crate::image_cache::ImageCacheState>,
) -> io::Result<String> {
    read_image_data_with_options_and_cancel(root, relative, max_dimension, cache, None)
}

fn read_image_data_with_options_and_cancel(
    root: &Path,
    relative: &str,
    max_dimension: Option<u32>,
    cache: Option<&crate::image_cache::ImageCacheState>,
    cancel: Option<Arc<AtomicBool>>,
) -> io::Result<String> {
    let path = resolve_within(root, relative)?;
    let mut file = crate::platform::open_file_within(&path, root)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "目标不是文件"));
    }
    let mime = image_mime(&path)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "不支持的图片格式"))?;
    if metadata.len() > MAX_IMAGE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "图片超过 20 MB",
        ));
    }

    let max_dimension = max_dimension.unwrap_or(0);
    let cache_key = (max_dimension > 0).then(|| {
        format!(
            "{}|{}|{}|{}",
            path.display(),
            metadata.len(),
            mtime_ms(&metadata),
            max_dimension
        )
    });
    if let (Some(key), Some(cache)) = (cache_key.as_ref(), cache) {
        if let Ok(mut guard) = cache.0.lock() {
            if let Some(cached) = guard.get(key) {
                return Ok(cached);
            }
        }
    }

    let bytes = read_file_bytes(&mut file, MAX_IMAGE_BYTES, cancel.as_deref())?;
    if is_cancelled(cancel.as_deref()) {
        return Err(cancelled_error());
    }
    let data_url = match cancel.as_ref() {
        Some(cancel) => render_image_with_cancel(bytes, mime, max_dimension, Arc::clone(cancel))?,
        None => render_image_data(bytes, mime, max_dimension),
    };

    if let (Some(key), Some(cache)) = (cache_key, cache) {
        if !is_cancelled(cancel.as_deref()) {
            if let Ok(mut guard) = cache.0.lock() {
                guard.insert(key, data_url.clone());
            }
        }
    }
    Ok(data_url)
}

fn render_image_data(bytes: Vec<u8>, mime: &str, max_dimension: u32) -> String {
    if max_dimension > 0 {
        crate::image_preview::preview_data_url(&bytes, mime, max_dimension)
    } else {
        format!("data:{mime};base64,{}", STANDARD.encode(bytes))
    }
}

fn render_image_with_cancel(
    bytes: Vec<u8>,
    mime: &'static str,
    max_dimension: u32,
    cancel: Arc<AtomicBool>,
) -> io::Result<String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let worker_cancel = Arc::clone(&cancel);
    std::thread::spawn(move || {
        if is_cancelled(Some(worker_cancel.as_ref())) {
            let _ = sender.send(Err(cancelled_error()));
            return;
        }
        let _slot = IMAGE_DECODE_SLOT
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if is_cancelled(Some(worker_cancel.as_ref())) {
            let _ = sender.send(Err(cancelled_error()));
            return;
        }
        let result = render_image_data(bytes, mime, max_dimension);
        if is_cancelled(Some(worker_cancel.as_ref())) {
            let _ = sender.send(Err(cancelled_error()));
        } else {
            let _ = sender.send(Ok(result));
        }
    });

    loop {
        if is_cancelled(Some(cancel.as_ref())) {
            return Err(cancelled_error());
        }
        match receiver.recv_timeout(Duration::from_millis(25)) {
            Ok(result) => return result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return Err(io::Error::other("图片预览线程退出"))
            }
        }
    }
}

fn resolve_for_write(root: &Path, relative: &str) -> io::Result<PathBuf> {
    let root = root.canonicalize()?;
    if !root.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "工作区不是目录",
        ));
    }
    if relative.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "路径为空"));
    }
    if relative.starts_with('/') || relative.starts_with('\\') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "路径必须位于工作区内",
        ));
    }

    let path = Path::new(relative);
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "路径必须位于工作区内",
        ));
    }

    let Some(file_name) = path.file_name() else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "路径为空"));
    };
    let parent = path.parent().unwrap_or(Path::new(""));
    let parent = if parent.as_os_str().is_empty() {
        root.clone()
    } else {
        resolve_within(&root, &parent.to_string_lossy())?
    };
    let target = parent.join(file_name);
    if !target.starts_with(&root) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "路径必须位于工作区内",
        ));
    }
    Ok(target)
}

fn recheck_parent(root: &Path, target: &Path) -> io::Result<()> {
    let root = root.canonicalize()?;
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "路径必须位于工作区内"))?
        .canonicalize()?;
    if !parent.starts_with(&root) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "路径必须位于工作区内",
        ));
    }
    Ok(())
}

fn search_files(root: &Path, query: &str) -> io::Result<Vec<String>> {
    let root = root.canonicalize()?;
    if !root.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "工作区不是目录",
        ));
    }
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }

    let mut results = Vec::new();
    for result in workspace_walker(&root).build().take(MAX_SEARCH_VISITED) {
        if results.len() >= MAX_SEARCH_RESULTS {
            break;
        }
        let Ok(entry) = result else {
            continue;
        };
        if entry.depth() == 0 {
            continue;
        }
        let Some(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() || file_type.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.to_lowercase().contains(&needle) {
            continue;
        }
        if let Some(relative) = relative_slash(&root, entry.path()) {
            results.push(relative);
            if results.len() >= MAX_SEARCH_RESULTS {
                break;
            }
        }
    }
    results.sort();
    Ok(results)
}

fn search_contents(
    root: &Path,
    query: &str,
    limit: usize,
    case_sensitive: bool,
) -> io::Result<Vec<ContentMatch>> {
    let root = root.canonicalize()?;
    if !root.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "工作区不是目录",
        ));
    }
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let needle = if case_sensitive {
        trimmed.to_string()
    } else {
        trimmed.to_lowercase()
    };

    let mut matches = Vec::new();
    let mut scanned = 0usize;
    for result in workspace_walker(&root).build().take(MAX_CONTENT_VISITED) {
        if matches.len() >= limit || scanned >= MAX_CONTENT_FILES {
            break;
        }
        let Ok(entry) = result else {
            continue;
        };
        if entry.depth() == 0 {
            continue;
        }
        let Some(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() || !file_type.is_file() {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.len() == 0 || metadata.len() > MAX_CONTENT_FILE_BYTES {
            continue;
        }
        let Ok(mut file) = crate::platform::open_file_within(entry.path(), &root) else {
            continue;
        };
        let Ok(opened_metadata) = file.metadata() else {
            continue;
        };
        if opened_metadata.len() == 0 || opened_metadata.len() > MAX_CONTENT_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = read_file_bytes(&mut file, MAX_CONTENT_FILE_BYTES, None) else {
            continue;
        };
        if bytes.contains(&0) {
            continue;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };
        scanned += 1;

        let Some(relative) = relative_slash(&root, entry.path()) else {
            continue;
        };
        for (index, line) in text.lines().enumerate() {
            if matches.len() >= limit {
                break;
            }
            let haystack = if case_sensitive {
                line.to_string()
            } else {
                line.to_lowercase()
            };
            if !haystack.contains(&needle) {
                continue;
            }
            matches.push(ContentMatch {
                path: relative.clone(),
                line: index + 1,
                text: line
                    .trim_end_matches('\r')
                    .chars()
                    .take(CONTENT_LINE_PREVIEW)
                    .collect(),
            });
        }
    }
    Ok(matches)
}

fn write_text_file(root: &Path, relative: &str, content: &str) -> io::Result<()> {
    let path = resolve_for_write(root, relative)?;
    let root = root.canonicalize()?;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "路径为空"))?;
    let _guard = crate::platform::open_dir_guard(parent, &root)?;
    // `fs::write` follows a symlink in the final component, which could
    // redirect the write outside the workspace.
    if std::fs::symlink_metadata(&path)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "目标是符号链接",
        ));
    }
    if path.is_dir() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "目标是目录"));
    }
    if content.len() as u64 > MAX_WRITE_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "内容超过 8 MB"));
    }
    recheck_parent(&root, &path)?;
    write_contents(&path, content)
}

#[cfg(windows)]
fn write_contents(path: &Path, content: &str) -> io::Result<()> {
    use std::io::Write;
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    if file.metadata()?.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "目标是符号链接",
        ));
    }
    file.set_len(0)?;
    file.write_all(content.as_bytes())
}

#[cfg(not(windows))]
fn write_contents(path: &Path, content: &str) -> io::Result<()> {
    std::fs::write(path, content)
}

fn create_entry(root: &Path, relative: &str, is_dir: bool) -> io::Result<PathBuf> {
    let path = resolve_for_write(root, relative)?;
    let root = root.canonicalize()?;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "路径为空"))?;
    let _guard = crate::platform::open_dir_guard(parent, &root)?;
    if path.exists() {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "目标已存在"));
    }
    recheck_parent(&root, &path)?;
    if is_dir {
        std::fs::create_dir(&path)?;
    } else {
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
    }
    Ok(path)
}

fn rename_entry(root: &Path, from: &str, to: &str) -> io::Result<PathBuf> {
    if from.trim().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "不能重命名工作区根目录",
        ));
    }
    let source = resolve_within(root, from)?;
    let target = resolve_for_write(root, to)?;
    let root = root.canonicalize()?;
    let source_parent = source
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "不能重命名工作区根目录"))?;
    let target_parent = target
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "路径为空"))?;
    let _source_guard = crate::platform::open_dir_guard(source_parent, &root)?;
    let target_guard = crate::platform::open_dir_guard(target_parent, &root)?;
    recheck_parent(&root, &target)?;
    if target.exists() {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "目标已存在"));
    }
    crate::platform::rename_relative(&source, &target, &target_guard)?;
    Ok(target)
}

fn delete_entry(root: &Path, relative: &str) -> io::Result<()> {
    if relative.trim().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "不能删除工作区根目录",
        ));
    }
    let target = resolve_within(root, relative)?;
    let root = root.canonicalize()?;
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "路径为空"))?;
    let _guard = crate::platform::open_dir_guard(parent, &root)?;
    recheck_parent(&root, &target)?;
    delete_path(&root, &target)
}

#[cfg(windows)]
fn delete_path(root: &Path, path: &Path) -> io::Result<()> {
    use std::os::windows::fs::MetadataExt;

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    let metadata = std::fs::symlink_metadata(path)?;
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !metadata.is_dir() {
        return crate::platform::delete_object(path);
    }
    let children: Vec<PathBuf> = {
        let _guard = crate::platform::open_dir_guard(path, root)?;
        std::fs::read_dir(path)?
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .collect()
    };
    for child in children {
        delete_path(root, &child)?;
    }
    crate::platform::delete_object(path)
}

#[cfg(not(windows))]
fn delete_path(_root: &Path, path: &Path) -> io::Result<()> {
    if std::fs::symlink_metadata(path)?.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

fn normalize_workspace_path(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

/// Resolves a workspace path on this machine. Split out from the command so the
/// unit tests can reach it: a `tauri::State` cannot be built in a test, and the
/// guard above the call is a source-order fact (see the lock below).
fn validate_local_workspace_path(path: &str) -> Result<String, String> {
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !canonical.is_dir() {
        return Err("工作区不是目录".into());
    }
    Ok(normalize_workspace_path(&canonical.to_string_lossy()))
}

fn create_local_workspace_path(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("工作区路径为空".into());
    }
    std::fs::create_dir_all(trimmed).map_err(|error| error.to_string())?;
    validate_local_workspace_path(trimmed)
}

#[tauri::command]
pub fn validate_workspace(
    state: tauri::State<'_, crate::goose::BackendState>,
    path: String,
) -> Result<String, String> {
    // Takes a path, so it needs the same guard as every other local command: a
    // remote workspace's `/home/u/p` canonicalizes into a local directory here.
    crate::workspace_scope::require_local_scope(&state)?;
    validate_local_workspace_path(&path)
}

/// Synchronizes the active local workspace root from the UI (audit S11). Local
/// file commands compare the renderer-supplied root against this value; `None`
/// clears it for remote scopes and makes those commands fail closed.
#[tauri::command]
pub fn workspace_set_active(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: Option<String>,
) -> Result<(), String> {
    match workspace {
        None => {
            state.set_active_workspace(None);
            Ok(())
        }
        Some(path) => {
            crate::workspace_scope::require_local_scope(&state)?;
            let normalized = validate_local_workspace_path(&path)?;
            state.set_active_workspace(Some(normalized));
            Ok(())
        }
    }
}

#[tauri::command]
pub fn create_workspace(
    state: tauri::State<'_, crate::goose::BackendState>,
    path: String,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    create_local_workspace_path(&path)
}

#[tauri::command(async)]
pub fn list_workspace_dir(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
) -> Result<Vec<DirEntry>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    list_dir(Path::new(&workspace), &relative).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn read_workspace_file(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
    request_id: Option<String>,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    let cancellation = register_preview_cancel(request_id.as_deref());
    read_text_file_with_cancel(
        Path::new(&workspace),
        &relative,
        cancellation.as_ref().map(CancelRegistration::flag_ref),
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn cancel_workspace_read(request_id: String) -> bool {
    let Ok(cancels) = PREVIEW_CANCELS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
    else {
        return false;
    };
    cancels.get(request_id.trim()).is_some_and(|flag| {
        flag.store(true, Ordering::SeqCst);
        true
    })
}

#[tauri::command(async)]
pub fn read_workspace_image(
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
    max_dimension: Option<u32>,
    request_id: Option<String>,
    cache: tauri::State<'_, crate::image_cache::ImageCacheState>,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    require_active_workspace(&backend, &workspace)?;
    let cancellation = register_preview_cancel(request_id.as_deref());
    read_image_data_with_options_and_cancel(
        Path::new(&workspace),
        &relative,
        max_dimension,
        Some(&cache),
        cancellation.as_ref().map(CancelRegistration::flag),
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn read_workspace_file_meta(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
) -> Result<FileMeta, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    read_file_meta(Path::new(&workspace), &relative).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn search_workspace_files(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    query: String,
) -> Result<Vec<String>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    search_files(Path::new(&workspace), &query).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn write_workspace_file(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
    content: String,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    write_text_file(Path::new(&workspace), &relative, &content).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_workspace() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-m1-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("README.md"), "hello").unwrap();
        fs::write(root.join("src/main.rs"), "fn main() {}").unwrap();
        fs::write(root.join("src/lib.rs"), "").unwrap();
        root
    }

    #[test]
    fn heavy_workspace_commands_run_off_the_main_thread() {
        let source = include_str!("workspace.rs").replace("\r\n", "\n");
        for command in [
            "list_workspace_dir",
            "search_workspace_files",
            "write_workspace_file",
            "search_workspace_entries",
            "search_workspace_contents",
        ] {
            assert!(
                source.contains(&format!("#[tauri::command(async)]\npub fn {command}(")),
                "{command} must run off the main thread"
            );
        }
    }

    #[test]
    fn active_workspace_root_must_match_the_renderer_root() {
        let state = crate::workspace_scope::test_backend_state();
        let root = temp_workspace();
        let other = temp_workspace();
        let root_path = root.to_str().unwrap();
        let other_path = other.to_str().unwrap();

        // No active workspace yet: fail closed.
        assert!(require_active_workspace(&state, root_path).is_err());

        state.set_active_workspace(Some(root_path.to_string()));
        assert!(require_active_workspace(&state, root_path).is_ok());
        let variant = format!("{root_path}{}", std::path::MAIN_SEPARATOR);
        assert!(require_active_workspace(&state, &variant).is_ok());
        assert!(require_active_workspace(&state, other_path).is_err());

        state.set_active_workspace(None);
        assert!(require_active_workspace(&state, root_path).is_err());

        fs::remove_dir_all(root).ok();
        fs::remove_dir_all(other).ok();
    }

    #[test]
    fn file_commands_check_the_active_root_before_touching_disk() {
        let source = include_str!("workspace.rs").replace("\r\n", "\n");
        for (signature, action) in [
            ("pub fn list_workspace_dir(", "list_dir("),
            ("pub fn read_workspace_file(", "read_text_file_with_cancel("),
            (
                "pub fn read_workspace_image(",
                "read_image_data_with_options_and_cancel(",
            ),
            ("pub fn read_workspace_file_meta(", "read_file_meta("),
            ("pub fn search_workspace_files(", "search_files("),
            ("pub fn write_workspace_file(", "write_text_file("),
            ("pub fn create_workspace_entry(", "create_entry("),
            ("pub fn rename_workspace_entry(", "rename_entry("),
            ("pub fn delete_workspace_entry(", "delete_entry("),
            ("pub fn search_workspace_entries(", "search_entries("),
            ("pub fn search_workspace_contents(", "search_contents("),
        ] {
            let start = source
                .find(&format!("\n{signature}"))
                .unwrap_or_else(|| panic!("no {signature} in the source"));
            let rest = &source[start + 1..];
            let end = rest.find("\n}").unwrap_or(rest.len());
            let body = &rest[..end];
            let guard = body
                .find("require_active_workspace(&")
                .unwrap_or_else(|| panic!("{signature} lost its active-workspace guard"));
            let touched = body
                .find(action)
                .unwrap_or_else(|| panic!("{signature} no longer calls {action}"));
            assert!(
                guard < touched,
                "{signature} checks the active workspace only after {action} ran"
            );
        }
    }

    #[test]
    fn shell_targets_must_be_local_absolute_paths() {
        assert!(shell_target(r"\\server\share\evil.lnk").is_err());
        assert!(shell_target(r"\\.\pipe\zoder").is_err());
        assert!(shell_target(r"relative\file.txt").is_err());

        let root = temp_workspace();
        let target = shell_target(root.join("README.md").to_str().unwrap()).unwrap();
        assert!(target.is_absolute());
        assert!(target.ends_with("README.md"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn lists_directories_before_files() {
        let root = temp_workspace();
        let entries = list_dir(&root, "").unwrap();
        let names: Vec<_> = entries.iter().map(|entry| entry.name.as_str()).collect();

        assert_eq!(names, vec!["src", "README.md"]);
        assert!(entries[0].is_dir);
        assert_eq!(entries[0].path, "src");

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn lists_a_nested_directory() {
        let root = temp_workspace();
        let entries = list_dir(&root, "src//").unwrap();
        let names: Vec<_> = entries.iter().map(|entry| entry.name.as_str()).collect();

        assert_eq!(names, vec!["lib.rs", "main.rs"]);
        assert_eq!(entries[0].path, "src/lib.rs");

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn reads_a_utf8_file() {
        let root = temp_workspace();
        assert_eq!(read_text_file(&root, "README.md").unwrap(), "hello");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn cancelled_text_read_stops_before_reading() {
        let root = temp_workspace();
        let cancel = AtomicBool::new(true);

        let error = read_text_file_with_cancel(&root, "README.md", Some(&cancel)).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn cancelled_image_read_stops_before_rendering() {
        let root = temp_workspace();
        fs::write(root.join("pixel.png"), [0x89, 0x50, 0x4e, 0x47]).unwrap();
        let cancel = Arc::new(AtomicBool::new(true));

        let error = read_image_data_with_options_and_cancel(
            &root,
            "pixel.png",
            Some(40),
            None,
            Some(cancel),
        )
        .unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn preview_cancel_registry_sets_the_flag_and_cleans_up() {
        let request_id = format!(
            "test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let registration = register_preview_cancel(Some(&request_id)).unwrap();

        assert!(cancel_workspace_read(request_id.clone()));
        assert!(registration.flag().load(Ordering::SeqCst));

        drop(registration);
        assert!(!cancel_workspace_read(request_id));
    }

    #[test]
    fn writes_a_utf8_file() {
        let root = temp_workspace();
        write_text_file(&root, "README.md", "updated").unwrap();
        assert_eq!(
            fs::read_to_string(root.join("README.md")).unwrap(),
            "updated"
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn creates_a_new_file() {
        let root = temp_workspace();
        write_text_file(&root, "new.txt", "created").unwrap();
        assert_eq!(fs::read_to_string(root.join("new.txt")).unwrap(), "created");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn searches_files_and_skips_ignored_directories() {
        let root = temp_workspace();
        fs::create_dir_all(root.join("src/nested")).unwrap();
        fs::write(root.join("src/nested/FindMe.txt"), "x").unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/find-me.txt"), "x").unwrap();

        let results = search_files(&root, "findme").unwrap();

        assert!(results.contains(&"src/nested/FindMe.txt".to_string()));
        assert!(!results.iter().any(|path| path.contains("node_modules")));
        assert!(search_files(&root, "   ").unwrap().is_empty());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn searches_file_contents_with_line_numbers() {
        let root = temp_workspace();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src/main.rs"),
            "fn main() {\n    let needLe = 1;\n}\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/find-me.txt"), "needle\n").unwrap();
        fs::write(root.join("binary.bin"), [0u8, b'n', b'e']).unwrap();

        let matches = search_contents(&root, "needle", 10, false).unwrap();

        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].path, "src/main.rs");
        assert_eq!(matches[0].line, 2);
        assert!(matches[0].text.contains("needLe"));
        assert!(search_contents(&root, "  ", 10, false).unwrap().is_empty());

        let exact = search_contents(&root, "needLe", 10, true).unwrap();
        assert_eq!(exact.len(), 1);
        assert_eq!(exact[0].line, 2);
        assert!(search_contents(&root, "needle", 10, true)
            .unwrap()
            .is_empty());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn content_search_skips_files_over_the_size_cap() {
        let root = temp_workspace();
        let large = format!(
            "needle\n{}",
            "x".repeat((MAX_CONTENT_FILE_BYTES + 1) as usize)
        );
        std::fs::write(root.join("large.txt"), large).unwrap();
        std::fs::write(root.join("small.txt"), "needle\n").unwrap();

        let matches = search_contents(&root, "needle", 10, false).unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].path, "small.txt");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_writes_outside_the_workspace() {
        let root = temp_workspace();
        assert!(write_text_file(&root, "../outside.txt", "x").is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_oversized_writes() {
        let root = temp_workspace();
        let content = "x".repeat(9 * 1024 * 1024);
        assert!(write_text_file(&root, "big.txt", &content).is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn writes_exports_larger_than_the_read_limit() {
        let root = temp_workspace();
        let content = "x".repeat(300 * 1024);
        write_text_file(&root, "export.md", &content).unwrap();
        assert_eq!(
            fs::metadata(root.join("export.md")).unwrap().len(),
            content.len() as u64
        );
        assert!(read_text_file(&root, "export.md").is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_escape_attempts() {
        let root = temp_workspace();

        assert!(resolve_within(&root, "../outside").is_err());
        assert!(resolve_within(&root, "C:\\Windows").is_err());
        assert!(resolve_within(&root, "/etc").is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn reads_files_under_the_limit_and_rejects_larger_ones() {
        let root = temp_workspace();
        fs::write(root.join("fits.txt"), "x".repeat(50 * 1024)).unwrap();
        fs::write(root.join("big.txt"), "x".repeat(300 * 1024)).unwrap();

        assert_eq!(read_text_file(&root, "fits.txt").unwrap().len(), 50 * 1024);
        assert!(read_text_file(&root, "big.txt").is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn skips_heavy_and_system_entries() {
        let root = temp_workspace();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("Thumbs.db"), "x").unwrap();
        fs::write(root.join("main.rs"), "fn main() {}").unwrap();

        let names: Vec<String> = list_dir(&root, "")
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();

        assert!(names.contains(&"src".to_string()));
        assert!(names.contains(&"main.rs".to_string()));
        assert!(!names.contains(&"node_modules".to_string()));
        assert!(!names.contains(&".git".to_string()));
        assert!(!names.contains(&"Thumbs.db".to_string()));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn respects_gitignore_in_the_file_tree() {
        let root = temp_workspace();
        fs::write(root.join(".gitignore"), "ignored.txt\nlogs/\n").unwrap();
        fs::write(root.join("ignored.txt"), "x").unwrap();
        fs::create_dir_all(root.join("logs")).unwrap();
        fs::write(root.join("logs/app.log"), "x").unwrap();
        fs::create_dir_all(root.join("src/generated")).unwrap();
        fs::write(root.join("src/.gitignore"), "generated/\n*.tmp\n").unwrap();
        fs::write(root.join("src/generated/out.rs"), "x").unwrap();
        fs::write(root.join("src/cache.tmp"), "x").unwrap();

        let names: Vec<String> = list_dir(&root, "")
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        assert!(names.contains(&"README.md".to_string()));
        assert!(names.contains(&"src".to_string()));
        assert!(!names.contains(&"ignored.txt".to_string()));
        assert!(!names.contains(&"logs".to_string()));

        let nested: Vec<String> = list_dir(&root, "src")
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        assert!(nested.contains(&"main.rs".to_string()));
        assert!(!nested.contains(&"generated".to_string()));
        assert!(!nested.contains(&"cache.tmp".to_string()));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn search_respects_gitignore() {
        let root = temp_workspace();
        fs::write(root.join(".gitignore"), "vendor/\n*.log\n").unwrap();
        fs::create_dir_all(root.join("vendor")).unwrap();
        fs::write(root.join("vendor/findme.txt"), "x").unwrap();
        fs::write(root.join("findme.log"), "x").unwrap();
        fs::write(root.join("findme.txt"), "x").unwrap();

        assert_eq!(
            search_files(&root, "findme").unwrap(),
            vec!["findme.txt".to_string()]
        );

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn refuses_to_write_through_a_symlink() {
        let root = temp_workspace();
        let outside = std::env::temp_dir().join(format!(
            "zoder-outside-{}-{}.txt",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::write(&outside, "original").unwrap();
        let link = root.join("link.txt");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(&outside, &link).is_err() {
            fs::remove_file(&outside).ok();
            fs::remove_dir_all(root).ok();
            return;
        }

        assert!(write_text_file(&root, "link.txt", "hacked").is_err());
        assert_eq!(fs::read_to_string(&outside).unwrap(), "original");

        fs::remove_file(&outside).ok();
        fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn refuses_to_write_through_a_junction() {
        let root = temp_workspace();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let outside = std::env::temp_dir().join(format!(
            "zoder-junction-outside-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&outside).unwrap();
        let junction = root.join("jump");
        let created = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !created {
            fs::remove_dir_all(&outside).ok();
            fs::remove_dir_all(&root).ok();
            return;
        }

        assert!(write_text_file(&root, "jump/evil.txt", "hacked").is_err());
        assert!(!outside.join("evil.txt").exists());
        let canonical = root.canonicalize().unwrap();
        assert!(crate::platform::open_dir_guard(&junction, &canonical).is_err());

        fs::remove_dir(&junction).ok();
        fs::remove_dir_all(&outside).ok();
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn normalizes_verbatim_workspace_paths() {
        assert_eq!(normalize_workspace_path(r"\\?\C:\work"), r"C:\work");
        assert_eq!(
            normalize_workspace_path(r"\\?\UNC\server\share"),
            r"\\server\share"
        );
        assert_eq!(normalize_workspace_path(r"C:\work"), r"C:\work");
    }

    #[test]
    fn parses_git_status_entries() {
        let status = parse_git_status(
            "?? new file.txt\0 M src/main.rs\0R  new.rs\0old.rs\0",
            "main".to_string(),
        );
        assert_eq!(status.branch, "main");
        assert_eq!(status.files.len(), 3);
        assert!(status.files[0].untracked);
        assert_eq!(status.files[1].path, "src/main.rs");
        assert_eq!(status.files[1].worktree_status, "M");
        assert_eq!(status.files[2].path, "new.rs");
        assert_eq!(status.files[2].index_status, "R");
    }

    #[test]
    fn parses_git_worktree_output() {
        let output = "worktree G:/proj\nHEAD abc\nbranch refs/heads/main\n\nworktree G:/proj-wt\nHEAD def\ndetached\n";
        assert_eq!(
            parse_worktrees(output),
            vec!["G:/proj".to_string(), "G:/proj-wt".to_string()]
        );
    }

    #[test]
    fn truncates_large_git_diff_before_buffering_it() {
        let root = temp_workspace();
        let git = |args: &[&str]| {
            let output = crate::platform::quiet_command("git")
                .arg("-C")
                .arg(&root)
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success(), "git {:?} failed", args);
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "test@example.com"]);
        git(&["config", "user.name", "Test"]);
        fs::write(root.join("big.txt"), "base\n").unwrap();
        git(&["add", "big.txt"]);
        git(&["commit", "-q", "-m", "base"]);
        fs::write(root.join("big.txt"), "line\n".repeat(MAX_GIT_DIFF_BYTES)).unwrap();

        let diff = git_diff(root.to_str().unwrap(), "big.txt", false).unwrap();
        assert!(diff.contains("diff truncated at"));
        assert!(diff.len() <= MAX_GIT_DIFF_BYTES + 80);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn validates_worktree_names_and_paths() {
        assert!(valid_worktree_name("zoder-claude-run1"));
        assert!(!valid_worktree_name(""));
        assert!(!valid_worktree_name(".."));
        assert!(!valid_worktree_name("a/b"));
        assert!(!valid_worktree_name("-branch"));
        assert!(!valid_worktree_name(".hidden"));
        let root = Path::new("C:\\work");
        let path = worktree_path_for(root, "lane1").unwrap();
        assert!(path.ends_with(Path::new(".worktrees").join("lane1")));
        assert!(worktree_path_for(root, "../escape").is_err());
        // Control characters and shell metacharacters are rejected by name validation.
        for bad in ["lane\n1", "lane\0", "lane;rm", "lane 1", "lane\"q"] {
            assert!(!valid_worktree_name(bad), "must reject {bad:?}");
            assert!(worktree_path_for(root, bad).is_err());
        }
        assert!(!valid_branch_name("feat\n1"));
        assert!(!valid_branch_name("feat\0"));
    }

    #[test]
    fn validates_branch_names() {
        assert!(valid_branch_name("main"));
        assert!(valid_branch_name("feat/ui"));
        assert!(!valid_branch_name(""));
        assert!(!valid_branch_name("-x"));
        assert!(!valid_branch_name("a b"));
    }

    #[test]
    fn searches_files_and_directories_for_mentions() {
        let root = temp_workspace();
        fs::create_dir_all(root.join("src/components")).unwrap();
        fs::write(root.join("src/components/Button.tsx"), "").unwrap();

        let all = search_entries(&root, "src", 10).unwrap();
        assert!(all.iter().any(|entry| entry.is_dir && entry.path == "src"));
        assert!(all
            .iter()
            .any(|entry| !entry.is_dir && entry.path == "src/main.rs"));

        let filtered = search_entries(&root, "button", 10).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].path, "src/components/Button.tsx");
        assert!(!filtered[0].is_dir);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn reads_the_git_branch_from_nested_directories() {
        let root = temp_workspace();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/HEAD"), "ref: refs/heads/feat/ui\n").unwrap();

        assert_eq!(read_git_branch(&root), Some("feat/ui".to_string()));
        assert_eq!(
            read_git_branch(&root.join("src")),
            Some("feat/ui".to_string())
        );

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn ignores_oversized_git_metadata() {
        let root = temp_workspace();
        fs::create_dir_all(root.join(".git")).unwrap();
        let mut head = String::from("ref: refs/heads/");
        head.push_str(&"x".repeat(MAX_GIT_META_BYTES));
        fs::write(root.join(".git/HEAD"), head).unwrap();

        assert!(read_git_branch(&root).is_none());
        fs::remove_dir_all(root).ok();
    }

    /// Audit N1 regression: a repo's `core.fsmonitor` config names a command
    /// that plain `status`/`diff` would execute with the user's privileges.
    /// The Git panel must override it, whatever the workspace contains.
    #[cfg(windows)]
    #[test]
    fn git_panel_commands_cannot_execute_repo_configured_fsmonitor() {
        use std::process::Command;

        let root = temp_workspace();
        let run = |args: &[&str]| {
            let mut command = Command::new("git");
            command
                .arg("-C")
                .arg(&root)
                .args(args)
                .env("GIT_TERMINAL_PROMPT", "0");
            let output = command.output().unwrap();
            assert!(
                output.status.success(),
                "git {args:?} failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        run(&["init", "-q"]);
        run(&[
            "-c",
            "user.email=audit@zoder.invalid",
            "-c",
            "user.name=audit",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "base",
        ]);
        fs::write(root.join("a.txt"), "one\n").unwrap();
        run(&["add", "a.txt"]);
        run(&[
            "-c",
            "user.email=audit@zoder.invalid",
            "-c",
            "user.name=audit",
            "commit",
            "-q",
            "-m",
            "add",
        ]);

        let marker = root.join("fsmonitor-marker.txt");
        let marker_path = root.to_string_lossy().replace('\\', "/");
        fs::write(
            root.join("fsmonitor-probe.sh"),
            format!("#!/bin/sh\necho ran >> \"{marker_path}\"\necho 1\n"),
        )
        .unwrap();
        run(&["config", "core.fsmonitor", "sh ./fsmonitor-probe.sh"]);

        let status = git_status(root.to_str().unwrap()).unwrap();
        assert!(
            !marker.exists(),
            "repo-configured fsmonitor must not run for `git status`"
        );
        assert!(!status.branch.is_empty());

        fs::write(root.join("a.txt"), "two\n").unwrap();
        let diff = git_diff(root.to_str().unwrap(), "a.txt", false).unwrap();
        assert!(diff.contains("two"), "diff should still work: {diff}");
        assert!(
            !marker.exists(),
            "repo-configured fsmonitor must not run for `git diff`"
        );

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn reads_images_as_data_urls() {
        let root = temp_workspace();
        fs::write(root.join("pixel.png"), [0x89, 0x50, 0x4e, 0x47]).unwrap();
        fs::write(root.join("icon.svg"), "<svg/>").unwrap();

        let png = read_image_data(&root, "pixel.png").unwrap();
        assert!(png.starts_with("data:image/png;base64,"));
        assert!(read_image_data(&root, "icon.svg")
            .unwrap()
            .starts_with("data:image/svg+xml;base64,"));
        assert!(read_image_data(&root, "README.md").is_err());
        assert!(read_image_data(&root, "../outside.png").is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn classifies_preview_kinds() {
        assert_eq!(preview_kind(Path::new("a.png")), "image");
        assert_eq!(preview_kind(Path::new("a.avif")), "image");
        assert_eq!(preview_kind(Path::new("a.md")), "markdown");
        assert_eq!(preview_kind(Path::new("a.html")), "html");
        assert_eq!(preview_kind(Path::new("a.rs")), "text");
        assert_eq!(preview_kind(Path::new("Dockerfile")), "text");
        assert_eq!(preview_kind(Path::new("a.pdf")), "pdf");
        assert_eq!(preview_kind(Path::new("a.mp3")), "audio");
        assert_eq!(preview_kind(Path::new("a.mp4")), "video");
        assert_eq!(preview_kind(Path::new("a.zip")), "binary");
    }

    #[test]
    fn reports_preview_metadata() {
        let root = temp_workspace();
        fs::write(root.join("notes.md"), "hello").unwrap();

        let meta = read_file_meta(&root, "notes.md").unwrap();
        assert_eq!(meta.mime, "text/markdown");
        assert_eq!(meta.kind, "markdown");
        assert_eq!(meta.size, 5);
        assert!(meta.mtime_ms > 0);
        assert!(read_file_meta(&root, "missing.md").is_err());
        assert!(read_file_meta(&root, "../outside.md").is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn caches_resized_images() {
        let root = temp_workspace();
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(100, 50, image::Rgba([1, 2, 3, 255]))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        fs::write(root.join("wide.png"), png.into_inner()).unwrap();

        let cache = crate::image_cache::ImageCacheState::default();
        let first =
            read_image_data_with_options(&root, "wide.png", Some(40), Some(&cache)).unwrap();
        let second =
            read_image_data_with_options(&root, "wide.png", Some(40), Some(&cache)).unwrap();

        assert_eq!(first, second);
        assert!(first.starts_with("data:image/png;base64,"));
        let bytes = {
            let guard = cache.0.lock().unwrap();
            guard.bytes()
        };
        assert!(bytes > 0);

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn creates_a_missing_workspace_directory() {
        let root = std::env::temp_dir().join(format!(
            "zoder-workspace-create-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let target = root.join("nested");
        let created = create_local_workspace_path(&target.to_string_lossy()).unwrap();

        assert!(Path::new(&created).is_dir());
        assert!(!created.starts_with(r"\\?\"));

        fs::remove_dir_all(root).ok();
    }

    /// R5 F1: `validate_workspace` and `create_workspace` are the two registered
    /// commands that take a webview path and had no scope guard, so a remote
    /// workspace's `/home/u/p` resolved (or was created) on this machine. Their
    /// bodies are guard + filesystem call, and a `tauri::State` cannot be built in a
    /// unit test, so "the guard runs first" is pinned as a source-order fact — the
    /// technique the bootstrap.rs locks already use.
    #[test]
    fn path_commands_guard_before_touching_the_filesystem() {
        let source = include_str!("workspace.rs");
        for (signature, effect) in [
            (
                "pub fn validate_workspace(",
                "validate_local_workspace_path(",
            ),
            ("pub fn create_workspace(", "create_local_workspace_path("),
        ] {
            let start = source
                .find(signature)
                .unwrap_or_else(|| panic!("no {signature} in workspace.rs"));
            let rest = &source[start..];
            let body = &rest[..rest.find("\n}").unwrap_or(rest.len())];
            let guard = body
                .find("require_local_scope(&state)?")
                .unwrap_or_else(|| panic!("{signature} lost its scope guard"));
            let effect_at = body
                .find(effect)
                .unwrap_or_else(|| panic!("{signature} no longer reaches {effect}"));
            assert!(
                guard < effect_at,
                "{signature} reaches the filesystem before requiring local scope"
            );
        }
    }

    #[test]
    fn creates_files_and_directories() {
        let root = temp_workspace();

        create_entry(&root, "docs", true).unwrap();
        create_entry(&root, "docs/notes.md", false).unwrap();

        assert!(root.join("docs").is_dir());
        assert!(root.join("docs/notes.md").is_file());
        assert!(create_entry(&root, "docs", true).is_err());
        assert!(create_entry(&root, "docs/notes.md", false).is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn renames_and_deletes_entries() {
        let root = temp_workspace();

        rename_entry(&root, "README.md", "GUIDE.md").unwrap();
        assert!(!root.join("README.md").exists());
        assert_eq!(fs::read_to_string(root.join("GUIDE.md")).unwrap(), "hello");
        assert!(rename_entry(&root, "GUIDE.md", "src/main.rs").is_err());

        delete_entry(&root, "src").unwrap();
        assert!(!root.join("src").exists());
        assert!(delete_entry(&root, "").is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn renames_across_directories() {
        let root = temp_workspace();
        create_entry(&root, "docs", true).unwrap();

        rename_entry(&root, "README.md", "docs/GUIDE.md").unwrap();
        assert!(!root.join("README.md").exists());
        assert_eq!(
            fs::read_to_string(root.join("docs/GUIDE.md")).unwrap(),
            "hello"
        );

        rename_entry(&root, "docs", "notes").unwrap();
        assert!(!root.join("docs").exists());
        assert!(root.join("notes/GUIDE.md").is_file());

        fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn deletes_a_junction_without_touching_its_target() {
        let root = temp_workspace();
        create_entry(&root, "nested", true).unwrap();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let outside = std::env::temp_dir().join(format!(
            "zoder-delete-junction-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.txt"), "keep").unwrap();
        let junction = root.join("nested/jump");
        let created = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !created {
            fs::remove_dir_all(&outside).ok();
            fs::remove_dir_all(&root).ok();
            return;
        }

        delete_entry(&root, "nested").unwrap();

        assert!(!root.join("nested").exists());
        assert_eq!(
            fs::read_to_string(outside.join("secret.txt")).unwrap(),
            "keep"
        );

        fs::remove_dir_all(&outside).ok();
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_entry_paths_outside_the_workspace() {
        let root = temp_workspace();

        assert!(create_entry(&root, "../new.txt", false).is_err());
        assert!(rename_entry(&root, "README.md", "../stolen.md").is_err());
        assert!(rename_entry(&root, "", "renamed").is_err());
        assert!(delete_entry(&root, "../outside").is_err());

        fs::remove_dir_all(root).ok();
    }
}

#[tauri::command]
pub fn create_workspace_entry(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
    is_dir: bool,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    create_entry(Path::new(&workspace), &relative, is_dir)
        .map(|path| normalize_workspace_path(&path.to_string_lossy()))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn rename_workspace_entry(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    from: String,
    to: String,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    rename_entry(Path::new(&workspace), &from, &to)
        .map(|path| normalize_workspace_path(&path.to_string_lossy()))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn delete_workspace_entry(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    delete_entry(Path::new(&workspace), &relative).map_err(|error| error.to_string())
}

fn read_git_meta(path: &Path) -> Option<String> {
    match crate::fsutil::read_capped(path, MAX_GIT_META_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => String::from_utf8(bytes).ok(),
        _ => None,
    }
}

fn read_head_branch(head: &Path) -> Option<String> {
    let text = read_git_meta(head)?;
    text.trim()
        .strip_prefix("ref: refs/heads/")
        .map(str::to_string)
        .filter(|branch| !branch.is_empty())
}

fn read_git_branch(workspace: &Path) -> Option<String> {
    let mut current = Some(workspace);
    while let Some(dir) = current {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return read_head_branch(&dot_git.join("HEAD"));
        }
        if dot_git.is_file() {
            let text = read_git_meta(&dot_git)?;
            let path = text.trim().strip_prefix("gitdir:")?.trim();
            let git_dir = if Path::new(path).is_absolute() {
                PathBuf::from(path)
            } else {
                dir.join(path)
            };
            return read_head_branch(&git_dir.join("HEAD"));
        }
        current = dir.parent();
    }
    None
}

#[tauri::command]
pub fn workspace_git_branch(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
) -> Result<Option<String>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    Ok(read_git_branch(Path::new(&workspace)))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranches {
    pub current: String,
    pub branches: Vec<String>,
}

const MAX_GIT_FILES: usize = 500;
const MAX_GIT_DIFF_BYTES: usize = 1024 * 1024;
const MAX_GIT_OUTPUT_BYTES: usize = 1024 * 1024;
const MAX_GIT_STATUS_BYTES: usize = 8 * 1024 * 1024;
const MAX_GIT_STDERR_BYTES: usize = 64 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileStatus {
    pub path: String,
    pub index_status: String,
    pub worktree_status: String,
    pub untracked: bool,
    pub conflicted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub branch: String,
    pub files: Vec<GitFileStatus>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub date: String,
}

fn valid_git_path(path: &str) -> bool {
    if path.is_empty() || path.starts_with('/') || path == "-" {
        return false;
    }
    !Path::new(path).components().any(|component| {
        matches!(
            component,
            std::path::Component::ParentDir
                | std::path::Component::RootDir
                | std::path::Component::Prefix(_)
        )
    })
}

fn parse_git_status(output: &str, branch: String) -> GitStatus {
    let records: Vec<&str> = output.split('\0').filter(|item| !item.is_empty()).collect();
    let mut files = Vec::new();
    let mut index = 0;
    let mut truncated = false;
    while index < records.len() {
        let record = records[index];
        if record.len() < 3 {
            index += 1;
            continue;
        }
        let status = &record[..2];
        let path = record[3..].to_string();
        if (status.starts_with('R') || status.starts_with('C')) && index + 1 < records.len() {
            // -z rename/copy format is "R  new-path\0old-path\0".
            index += 1;
        }
        if files.len() >= MAX_GIT_FILES {
            truncated = true;
            break;
        }
        let index_status = status.chars().next().unwrap_or(' ').to_string();
        let worktree_status = status.chars().nth(1).unwrap_or(' ').to_string();
        files.push(GitFileStatus {
            path,
            index_status,
            worktree_status,
            untracked: status == "??",
            conflicted: matches!(status, "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU"),
        });
        index += 1;
    }
    GitStatus {
        branch,
        files,
        truncated,
    }
}

#[tauri::command]
pub async fn workspace_git_status(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
) -> Result<GitStatus, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || git_status(&workspace))
        .await
        .map_err(|error| error.to_string())?
}

fn git_status(workspace: &str) -> Result<GitStatus, String> {
    let root = Path::new(workspace);
    let branch = run_git(
        root,
        &["rev-parse", "--abbrev-ref", "HEAD"],
        GIT_READ_DEADLINE,
    )
    .map(|value| value.trim().to_string())
    .unwrap_or_default();
    let (output, truncated) = run_git_capped(
        root,
        &["status", "--porcelain=v1", "-z"],
        MAX_GIT_STATUS_BYTES,
        GIT_READ_DEADLINE,
    )
    .map_err(|error| error.to_string())?;
    let complete = if truncated {
        output.rsplit_once('\0').map(|(head, _)| head).unwrap_or("")
    } else {
        output.as_str()
    };
    let mut status = parse_git_status(complete, branch);
    status.truncated |= truncated;
    Ok(status)
}

#[tauri::command]
pub async fn workspace_git_diff(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    path: String,
    staged: bool,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || git_diff(&workspace, &path, staged))
        .await
        .map_err(|error| error.to_string())?
}

fn git_diff(workspace: &str, path: &str, staged: bool) -> Result<String, String> {
    if !valid_git_path(path) {
        return Err("无效的文件路径".to_string());
    }
    let root = Path::new(workspace);
    // `--no-textconv` keeps repo-configured diff drivers (which execute
    // commands) out of the untrusted workspace read path (audit §7.1).
    let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--unified=3"];
    if staged {
        args.push("--cached");
    }
    args.push("--");
    args.push(path);
    let (output, truncated) = run_git_capped(root, &args, MAX_GIT_DIFF_BYTES, GIT_READ_DEADLINE)
        .map_err(|error| error.to_string())?;
    if truncated || output.len() > MAX_GIT_DIFF_BYTES {
        let mut end = output.len().min(MAX_GIT_DIFF_BYTES);
        while end > 0 && !output.is_char_boundary(end) {
            end -= 1;
        }
        return Ok(format!(
            "{}
… diff truncated at {} bytes",
            &output[..end],
            MAX_GIT_DIFF_BYTES
        ));
    }
    Ok(output)
}

#[tauri::command]
pub async fn workspace_git_log(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    limit: Option<u32>,
) -> Result<Vec<GitCommit>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || git_log(&workspace, limit))
        .await
        .map_err(|error| error.to_string())?
}

fn git_log(workspace: &str, limit: Option<u32>) -> Result<Vec<GitCommit>, String> {
    let count = limit.unwrap_or(30).clamp(1, 100).to_string();
    let format = "--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%ar";
    let output = run_git(
        Path::new(workspace),
        &["log", "--max-count", &count, format, "--"],
        GIT_READ_DEADLINE,
    )
    .map_err(|error| error.to_string())?;
    Ok(output
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\x1f');
            Some(GitCommit {
                hash: fields.next()?.to_string(),
                short_hash: fields.next()?.to_string(),
                subject: fields.next()?.to_string(),
                author: fields.next()?.to_string(),
                date: fields.next().unwrap_or_default().to_string(),
            })
        })
        .collect())
}

/// Deadline for read-only Git panel commands (`status`/`diff`/`log`). A hung
/// git (credential shim, antivirus lock, dead network drive) must fail the
/// panel instead of blocking a thread pool thread forever (audit S10).
const GIT_READ_DEADLINE: Duration = Duration::from_secs(30);
/// Deadline for mutating git commands that may materialize a whole tree
/// (`checkout`, `worktree add`).
const GIT_MUTATE_DEADLINE: Duration = Duration::from_secs(120);

fn run_git_capped(
    workspace: &Path,
    args: &[&str],
    limit: usize,
    timeout: Duration,
) -> io::Result<(String, bool)> {
    let mut command = crate::platform::git_command();
    command
        .arg("-C")
        .arg(workspace)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    let output = crate::platform::run_command_capped(
        command,
        limit,
        MAX_GIT_STDERR_BYTES,
        Instant::now() + timeout,
    )?;
    if !output.truncated && !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(io::Error::other(if message.is_empty() {
            "git 命令失败".to_string()
        } else {
            message
        }));
    }
    Ok((
        String::from_utf8_lossy(&output.stdout).into_owned(),
        output.truncated,
    ))
}

fn run_git(workspace: &Path, args: &[&str], timeout: Duration) -> io::Result<String> {
    let (output, truncated) = run_git_capped(workspace, args, MAX_GIT_OUTPUT_BYTES, timeout)?;
    if truncated {
        return Err(io::Error::other("git 输出过大"));
    }
    Ok(output)
}

/// Fails when the workspace has not been marked trusted. Checkout and
/// worktree creation let repo-side hooks execute with the user's privileges,
/// so they join the workspace-trust boundary (audit batch 1).
pub(crate) fn require_trusted_workspace(
    state: &crate::goose::BackendState,
    workspace: &str,
) -> Result<(), String> {
    crate::workspace_trust::require_trusted(&state.home, workspace, "执行会触发仓库钩子的 git 操作")
}

/// Audit S11: renderer-supplied workspace roots must match the workspace the
/// user actually opened. The UI synchronizes the root via
/// [`workspace_set_active`]; a missing or different root fails closed so an
/// injected renderer cannot point local file commands at an arbitrary directory.
pub(crate) fn require_active_workspace(
    state: &crate::goose::BackendState,
    workspace: &str,
) -> Result<(), String> {
    let Some(active) = state.active_workspace() else {
        return Err("尚未确定活动工作区，拒绝访问工作区文件".to_string());
    };
    let expected = crate::workspace_trust::normalize_key(Path::new(&active));
    let actual = crate::workspace_trust::normalize_key(Path::new(workspace));
    if expected == actual {
        Ok(())
    } else {
        Err("工作区路径与当前活动工作区不一致".to_string())
    }
}

fn valid_branch_name(branch: &str) -> bool {
    !branch.is_empty()
        && !branch.starts_with('-')
        && !branch.chars().any(|c| c.is_control() || c.is_whitespace())
}

#[tauri::command]
pub async fn workspace_git_branches(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
) -> Result<GitBranches, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || git_branches(&workspace))
        .await
        .map_err(|error| error.to_string())?
}

fn git_branches(workspace: &str) -> Result<GitBranches, String> {
    let root = Path::new(workspace);
    let current = run_git(
        root,
        &["rev-parse", "--abbrev-ref", "HEAD"],
        GIT_READ_DEADLINE,
    )
    .map_err(|error| error.to_string())?;
    let list = run_git(
        root,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        GIT_READ_DEADLINE,
    )
    .map_err(|error| error.to_string())?;

    Ok(GitBranches {
        current: current.trim().to_string(),
        branches: list
            .lines()
            .map(str::trim)
            .filter(|branch| !branch.is_empty())
            .map(str::to_string)
            .collect(),
    })
}

fn parse_worktrees(output: &str) -> Vec<String> {
    output
        .lines()
        .filter_map(|line| line.strip_prefix("worktree "))
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(str::to_string)
        .collect()
}

fn valid_worktree_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        && !name.contains("..")
        && !name.starts_with('.')
        && !name.starts_with('-')
}

fn worktree_path_for(workspace: &Path, name: &str) -> Result<PathBuf, String> {
    if !valid_worktree_name(name) {
        return Err("工作树名称无效".to_string());
    }
    Ok(workspace.join(".worktrees").join(name))
}

/// Creates an independent git worktree under `<workspace>/.worktrees/<name>`
/// with branch `zoder/<name>`. Arguments are passed as an array (no shell).
#[tauri::command]
pub async fn workspace_git_worktree_create(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    name: String,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_trusted_workspace(&state, &workspace)?;
    require_active_workspace(&state, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&workspace);
        let path = worktree_path_for(root, &name)?;
        if path.exists() {
            return Err("工作树目录已存在".to_string());
        }
        let branch = format!("zoder/{name}");
        if !valid_branch_name(&branch) {
            return Err("分支名称无效".to_string());
        }
        let path_text = path.to_string_lossy().into_owned();
        run_git(
            root,
            &["worktree", "add", "-b", &branch, &path_text],
            GIT_MUTATE_DEADLINE,
        )
        .map_err(|error| format!("无法创建工作树：{error}"))?;
        Ok(path_text)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workspace_git_worktrees(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
) -> Result<Vec<String>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || {
        run_git(
            Path::new(&workspace),
            &["worktree", "list", "--porcelain"],
            GIT_READ_DEADLINE,
        )
        .map(|output| parse_worktrees(&output))
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn pick_workspace_folder() -> Option<String> {
    rfd::FileDialog::new()
        .pick_folder()
        .map(|path| normalize_workspace_path(&path.to_string_lossy()))
}

#[tauri::command]
pub async fn workspace_git_checkout(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    branch: String,
) -> Result<(), String> {
    require_trusted_workspace(&state, &workspace)?;
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || git_checkout(&workspace, &branch))
        .await
        .map_err(|error| error.to_string())?
}

fn git_checkout(workspace: &str, branch: &str) -> Result<(), String> {
    if !valid_branch_name(branch) {
        return Err("分支名称无效".to_string());
    }
    run_git(
        Path::new(workspace),
        &["checkout", branch],
        GIT_MUTATE_DEADLINE,
    )
    .map(|_| ())
    .map_err(|error| error.to_string())
}

fn search_entries(root: &Path, query: &str, limit: usize) -> io::Result<Vec<DirEntry>> {
    let root = root.canonicalize()?;
    if !root.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "工作区不是目录",
        ));
    }
    let needle = query.trim().to_lowercase();
    let mut entries = Vec::new();

    for result in workspace_walker(&root).build().take(MAX_SEARCH_VISITED) {
        if entries.len() >= limit {
            break;
        }
        let Ok(entry) = result else {
            continue;
        };
        if entry.depth() == 0 {
            continue;
        }
        let Some(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let Some(path) = relative_slash(&root, entry.path()) else {
            continue;
        };
        if path.is_empty() {
            continue;
        }
        if !needle.is_empty() && !path.to_lowercase().contains(&needle) {
            continue;
        }
        entries.push(DirEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path,
            is_dir: file_type.is_dir(),
        });
    }

    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then(left.path.cmp(&right.path))
    });
    Ok(entries)
}

#[tauri::command(async)]
pub fn search_workspace_entries(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<DirEntry>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    let limit = limit
        .unwrap_or(MAX_MENTION_RESULTS)
        .clamp(1, MAX_MENTION_RESULTS);
    search_entries(Path::new(&workspace), &query, limit).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn search_workspace_contents(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    query: String,
    limit: Option<usize>,
    case_sensitive: Option<bool>,
) -> Result<Vec<ContentMatch>, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    require_active_workspace(&state, &workspace)?;
    let limit = limit
        .unwrap_or(MAX_CONTENT_RESULTS)
        .clamp(1, MAX_CONTENT_RESULTS);
    search_contents(
        Path::new(&workspace),
        &query,
        limit,
        case_sensitive.unwrap_or(false),
    )
    .map_err(|error| error.to_string())
}

fn shell_target(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
        return Err("仅支持本地路径".into());
    }
    let target = PathBuf::from(trimmed);
    if !target.is_absolute() {
        return Err("仅支持绝对路径".into());
    }
    let canonical = target
        .canonicalize()
        .map_err(|_| "路径不存在".to_string())?;
    if canonical
        .to_string_lossy()
        .to_uppercase()
        .starts_with(r"\\?\UNC\")
    {
        return Err("仅支持本地路径".into());
    }
    Ok(canonical)
}

#[tauri::command]
pub fn open_path(
    state: tauri::State<'_, crate::goose::BackendState>,
    path: String,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let target = shell_target(&path)?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(&target)
            .spawn()
            .map_err(|error| error.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".into())
    }
}

#[tauri::command]
pub fn reveal_path(
    state: tauri::State<'_, crate::goose::BackendState>,
    path: String,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let target = shell_target(&path)?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", target.display()))
            .spawn()
            .map_err(|error| error.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".into())
    }
}
