use crate::local_http::{header_value, read_head, request_line, respond_empty, respond_status};
use crate::workspace::{mime_for_path, preview_kind, resolve_within};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const MAX_CONNECTIONS: usize = 16;
const IO_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
struct MediaEntry {
    ticket: String,
    root: PathBuf,
    path: PathBuf,
    mime: String,
}

pub struct MediaServer {
    port: u16,
    allowed: Arc<Mutex<Option<MediaEntry>>>,
    stop: Arc<AtomicBool>,
}

impl MediaServer {
    fn start() -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        let allowed = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));
        crate::local_http::serve_limited(
            listener,
            Arc::clone(&stop),
            Arc::clone(&allowed),
            MAX_CONNECTIONS,
            |stream, allowed: Arc<Mutex<Option<MediaEntry>>>| {
                let _ = handle_client(stream, &allowed);
            },
        );

        Ok(Self {
            port,
            allowed,
            stop,
        })
    }

    fn prepare_in(&self, root: PathBuf, path: PathBuf, mime: String) -> String {
        let ticket = crate::goose::generate_token();
        if let Ok(mut slot) = self.allowed.lock() {
            *slot = Some(MediaEntry {
                ticket: ticket.clone(),
                root,
                path,
                mime,
            });
        }
        format!("http://127.0.0.1:{}/{ticket}", self.port)
    }

    #[cfg(test)]
    fn prepare(&self, path: PathBuf, mime: String) -> String {
        let root = path.parent().unwrap_or(Path::new(".")).to_path_buf();
        self.prepare_in(root, path, mime)
    }

    fn clear(&self) {
        if let Ok(mut slot) = self.allowed.lock() {
            *slot = None;
        }
    }
}

impl Drop for MediaServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

#[derive(Default)]
pub struct MediaState {
    server: Mutex<Option<MediaServer>>,
}

#[tauri::command]
pub fn prepare_workspace_media(
    backend: tauri::State<'_, crate::goose::BackendState>,
    state: tauri::State<'_, MediaState>,
    workspace: String,
    relative: String,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    crate::workspace::require_active_workspace(&backend, &workspace)?;
    let root = Path::new(&workspace)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let (path, _) = resolve_media_path(&root, &relative).map_err(|error| error.to_string())?;
    let mime = mime_for_path(&path).to_string();

    let mut guard = state
        .server
        .lock()
        .map_err(|_| "媒体预览状态不可用".to_string())?;
    if guard.is_none() {
        *guard = Some(MediaServer::start().map_err(|error| error.to_string())?);
    }
    Ok(guard
        .as_ref()
        .expect("media server was just initialized")
        .prepare_in(root, path, mime))
}

#[tauri::command]
pub fn release_workspace_media(state: tauri::State<'_, MediaState>) -> Result<(), String> {
    // R5 F3: unguarded on purpose; frees the app's own media server, takes no path.
    if let Ok(guard) = state.server.lock() {
        if let Some(server) = guard.as_ref() {
            server.clear();
        }
    }
    Ok(())
}

fn resolve_media_path(root: &Path, relative: &str) -> std::io::Result<(PathBuf, &'static str)> {
    let path = resolve_within(root, relative)?;
    if !path.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "目标不是文件",
        ));
    }
    let kind = preview_kind(&path);
    if !matches!(kind, "pdf" | "audio" | "video") {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "该文件类型不支持媒体预览",
        ));
    }
    Ok((path, kind))
}

fn handle_client(
    mut client: TcpStream,
    allowed: &Arc<Mutex<Option<MediaEntry>>>,
) -> std::io::Result<()> {
    client.set_read_timeout(Some(IO_TIMEOUT))?;
    client.set_write_timeout(Some(IO_TIMEOUT))?;

    let head = read_head(&mut client)?;
    let Some((method, target)) = request_line(&head) else {
        return respond_empty(&mut client, 400, "Bad Request");
    };
    if method != "GET" && method != "HEAD" {
        return respond_empty(&mut client, 405, "Method Not Allowed");
    }

    let path = target.split('?').next().unwrap_or(target);
    let ticket = path.trim_start_matches('/');
    let entry = allowed.lock().ok().and_then(|slot| slot.clone());
    let Some(entry) = entry else {
        return respond_empty(&mut client, 404, "Not Found");
    };
    if !crate::local_control::token_matches(&entry.ticket, ticket) {
        return respond_empty(&mut client, 403, "Forbidden");
    }

    serve_file(&mut client, &entry, method, header_value(&head, "range"))
}

fn serve_file(
    client: &mut TcpStream,
    entry: &MediaEntry,
    method: &str,
    range_header: Option<&str>,
) -> std::io::Result<()> {
    let mut file = match crate::platform::open_file_within(&entry.path, &entry.root) {
        Ok(file) => file,
        Err(_) => return respond_empty(client, 403, "Forbidden"),
    };
    let len = file.metadata()?.len();

    if len == 0 {
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: 0\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            entry.mime
        );
        client.write_all(head.as_bytes())?;
        return client.flush();
    }

    match parse_range(range_header, len) {
        RangeResult::Unsatisfiable => respond_status(
            client,
            416,
            "Range Not Satisfiable",
            "text/plain; charset=utf-8",
            &format!("Content-Range: bytes */{len}\r\n"),
            b"",
        ),
        RangeResult::Full => {
            file.seek(SeekFrom::Start(0))?;
            respond_file(client, &entry.mime, 200, 0, len - 1, len, method, &mut file)
        }
        RangeResult::Partial(start, end) => {
            file.seek(SeekFrom::Start(start))?;
            respond_file(client, &entry.mime, 206, start, end, len, method, &mut file)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn respond_file(
    client: &mut TcpStream,
    mime: &str,
    status: u16,
    start: u64,
    end: u64,
    total: u64,
    method: &str,
    file: &mut File,
) -> std::io::Result<()> {
    let reason = if status == 206 {
        "Partial Content"
    } else {
        "OK"
    };
    let length = end - start + 1;
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {mime}\r\nContent-Length: {length}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n"
    );
    if status == 206 {
        head.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n"));
    }
    head.push_str("\r\n");
    client.write_all(head.as_bytes())?;
    if method == "HEAD" {
        return client.flush();
    }
    let mut limited = file.take(length);
    std::io::copy(&mut limited, client)?;
    client.flush()
}

#[derive(Debug, PartialEq, Eq)]
enum RangeResult {
    Full,
    Partial(u64, u64),
    Unsatisfiable,
}

fn parse_range(header: Option<&str>, len: u64) -> RangeResult {
    let Some(header) = header else {
        return RangeResult::Full;
    };
    let Some(spec) = header.trim().strip_prefix("bytes=") else {
        return RangeResult::Full;
    };
    if spec.contains(',') {
        return RangeResult::Full;
    }
    let Some((start, end)) = spec.split_once('-') else {
        return RangeResult::Full;
    };

    if start.is_empty() {
        let Ok(suffix) = end.trim().parse::<u64>() else {
            return RangeResult::Full;
        };
        if suffix == 0 || len == 0 {
            return RangeResult::Unsatisfiable;
        }
        let suffix = suffix.min(len);
        return RangeResult::Partial(len - suffix, len - 1);
    }

    let Ok(start) = start.trim().parse::<u64>() else {
        return RangeResult::Full;
    };
    if start >= len {
        return RangeResult::Unsatisfiable;
    }
    let end = if end.trim().is_empty() {
        len - 1
    } else {
        match end.trim().parse::<u64>() {
            Ok(end) => end.min(len - 1),
            Err(_) => return RangeResult::Full,
        }
    };
    if start > end {
        return RangeResult::Unsatisfiable;
    }
    RangeResult::Partial(start, end)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;

    fn temp_workspace() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-media-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn resolves_only_pdf_and_media_files() {
        let root = temp_workspace();
        fs::write(root.join("doc.pdf"), b"pdf").unwrap();
        fs::write(root.join("song.mp3"), b"mp3").unwrap();
        fs::write(root.join("clip.mp4"), b"mp4").unwrap();
        fs::write(root.join("note.txt"), b"text").unwrap();
        fs::create_dir_all(root.join("folder")).unwrap();

        assert_eq!(resolve_media_path(&root, "doc.pdf").unwrap().1, "pdf");
        assert_eq!(resolve_media_path(&root, "song.mp3").unwrap().1, "audio");
        assert_eq!(resolve_media_path(&root, "clip.mp4").unwrap().1, "video");
        assert!(resolve_media_path(&root, "note.txt").is_err());
        assert!(resolve_media_path(&root, "folder").is_err());
        assert!(resolve_media_path(&root, "../outside.mp4").is_err());
        assert!(resolve_media_path(&root, "missing.mp4").is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn parses_single_byte_ranges() {
        assert_eq!(parse_range(None, 1000), RangeResult::Full);
        assert_eq!(
            parse_range(Some("bytes=0-99"), 1000),
            RangeResult::Partial(0, 99)
        );
        assert_eq!(
            parse_range(Some("bytes=900-"), 1000),
            RangeResult::Partial(900, 999)
        );
        assert_eq!(
            parse_range(Some("bytes=-100"), 1000),
            RangeResult::Partial(900, 999)
        );
        assert_eq!(
            parse_range(Some("bytes=0-2000"), 1000),
            RangeResult::Partial(0, 999)
        );
        assert_eq!(
            parse_range(Some("bytes=1000-"), 1000),
            RangeResult::Unsatisfiable
        );
        assert_eq!(parse_range(Some("bytes=0-1,5-6"), 1000), RangeResult::Full);
    }

    #[test]
    fn serves_a_registered_file_with_range() {
        let root = temp_workspace();
        let file = root.join("clip.mp4");
        fs::write(&file, b"0123456789").unwrap();

        let server = MediaServer::start().unwrap();
        let url = server.prepare(file, "video/mp4".to_string());
        let (port, ticket) = url
            .strip_prefix("http://127.0.0.1:")
            .and_then(|rest| rest.split_once('/'))
            .expect("media url");

        let mut stream = TcpStream::connect(("127.0.0.1", port.parse::<u16>().unwrap())).unwrap();
        write!(
            stream,
            "GET /{ticket} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=2-4\r\n\r\n"
        )
        .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();

        assert!(response.starts_with("HTTP/1.1 206 Partial Content"));
        assert!(response.contains("Content-Range: bytes 2-4/10"));
        assert!(response.contains("Content-Type: video/mp4"));
        assert!(response.ends_with("234"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn refuses_a_file_that_escaped_the_workspace_between_resolve_and_open() {
        let root = temp_workspace();
        let outside = temp_workspace();
        let file = outside.join("secret.mp4");
        fs::write(&file, b"secret-media-bytes").unwrap();

        let server = MediaServer::start().unwrap();
        let url = server.prepare_in(root.clone(), file, "video/mp4".to_string());
        let (port, ticket) = url
            .strip_prefix("http://127.0.0.1:")
            .and_then(|rest| rest.split_once('/'))
            .expect("media url");
        let mut stream = TcpStream::connect(("127.0.0.1", port.parse::<u16>().unwrap())).unwrap();
        write!(stream, "GET /{ticket} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();

        assert!(response.starts_with("HTTP/1.1 403 Forbidden"));
        assert!(!response.contains("secret-media-bytes"));

        fs::remove_dir_all(root).ok();
        fs::remove_dir_all(outside).ok();
    }

    #[test]
    fn rejects_an_unknown_ticket() {
        let root = temp_workspace();
        let file = root.join("song.mp3");
        fs::write(&file, b"music").unwrap();

        let server = MediaServer::start().unwrap();
        let url = server.prepare(file, "audio/mpeg".to_string());
        let port = url
            .strip_prefix("http://127.0.0.1:")
            .and_then(|rest| rest.split_once('/'))
            .map(|(port, _)| port.parse::<u16>().unwrap())
            .expect("media port");

        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET /not-the-ticket HTTP/1.1\r\n\r\n").unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();

        assert!(response.starts_with("HTTP/1.1 403 Forbidden"));

        fs::remove_dir_all(root).ok();
    }
}
