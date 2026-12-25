use crate::fsutil::fnv_hex;
use crate::local_http::{header_value, read_head, request_line, respond_body, respond_empty};
use crate::workspace::{mime_for_path, preview_kind, resolve_within};
use percent_encoding::percent_decode_str;
use std::fs;
use std::io::Read;
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const MAX_HTML_BYTES: u64 = 5 * 1024 * 1024;
const MAX_ASSET_BYTES: u64 = 20 * 1024 * 1024;
const MAX_CONNECTIONS: usize = 16;
const IO_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
struct HtmlEntry {
    ticket: String,
    origin: String,
    root: PathBuf,
    entry: PathBuf,
}

pub struct HtmlServer {
    port: u16,
    allowed: Arc<Mutex<Option<HtmlEntry>>>,
    stop: Arc<AtomicBool>,
}

impl HtmlServer {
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
            |stream, allowed: Arc<Mutex<Option<HtmlEntry>>>| {
                let _ = handle_client(stream, &allowed);
            },
        );

        Ok(Self {
            port,
            allowed,
            stop,
        })
    }

    fn prepare(&self, entry: PathBuf) -> std::io::Result<String> {
        let root = entry
            .parent()
            .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "路径无效"))?
            .canonicalize()?;
        let entry = entry.canonicalize()?;
        let token = crate::goose::generate_token();
        let ticket = token[..32].to_string();
        let origin = format!("http://{ticket}.localhost:{}", self.port);
        if let Ok(mut slot) = self.allowed.lock() {
            *slot = Some(HtmlEntry {
                ticket: ticket.clone(),
                origin: origin.clone(),
                root,
                entry,
            });
        }
        Ok(format!("{origin}/"))
    }

    fn clear(&self) {
        if let Ok(mut slot) = self.allowed.lock() {
            *slot = None;
        }
    }
}

impl Drop for HtmlServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

#[derive(Default)]
pub struct HtmlState {
    server: Mutex<Option<HtmlServer>>,
    app_server: Mutex<Option<HtmlServer>>,
}

#[tauri::command]
pub fn prepare_workspace_html(
    backend: tauri::State<'_, crate::goose::BackendState>,
    state: tauri::State<'_, HtmlState>,
    workspace: String,
    relative: String,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    // Audit §7.1 / workspace-trust FR-011: HTML preview executes workspace
    // scripts inside a sandboxed iframe, so an untrusted workspace is refused
    // before the entry path is resolved or the preview server is touched.
    crate::workspace_trust::require_trusted(
        &backend.home,
        &workspace,
        "预览会执行脚本的工作区 HTML",
    )?;
    crate::workspace::require_active_workspace(&backend, &workspace)?;
    let entry =
        resolve_html_path(Path::new(&workspace), &relative).map_err(|error| error.to_string())?;

    let mut guard = state
        .server
        .lock()
        .map_err(|_| "HTML 预览状态不可用".to_string())?;
    if guard.is_none() {
        *guard = Some(HtmlServer::start().map_err(|error| error.to_string())?);
    }
    guard
        .as_ref()
        .expect("html server was just initialized")
        .prepare(entry)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn release_workspace_html(state: tauri::State<'_, HtmlState>) -> Result<(), String> {
    // R5 F3: unguarded on purpose; releases the app's own ticket server, takes no
    // path, so nothing can fall back to the local filesystem.
    if let Ok(guard) = state.server.lock() {
        if let Some(server) = guard.as_ref() {
            server.clear();
        }
    }
    Ok(())
}

/// Serves exported app HTML from a ticket origin. The app bundle relies on
/// inline scripts, which an iframe would not run under the main window CSP.
fn app_preview_root() -> PathBuf {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        std::env::temp_dir().join(format!(
            "zoder-app-preview-{}",
            crate::goose::generate_token()
        ))
    })
    .clone()
}

/// Exported apps can contain session data; do not leave them behind in %TEMP%.
fn cleanup_app_previews(root: &Path) {
    let _ = fs::remove_dir_all(root);
}

#[tauri::command]
pub fn prepare_app_html(
    backend: tauri::State<'_, crate::goose::BackendState>,
    state: tauri::State<'_, HtmlState>,
    name: String,
    html: String,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    if html.len() as u64 > MAX_HTML_BYTES {
        return Err("应用页面超过 5 MB".to_string());
    }
    let dir = app_preview_root().join(fnv_hex(&name));
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let entry = dir.join("index.html");
    fs::write(&entry, html).map_err(|error| error.to_string())?;
    let entry = entry.canonicalize().map_err(|error| error.to_string())?;

    let mut guard = state
        .app_server
        .lock()
        .map_err(|_| "HTML 预览状态不可用".to_string())?;
    if guard.is_none() {
        *guard = Some(HtmlServer::start().map_err(|error| error.to_string())?);
    }
    guard
        .as_ref()
        .expect("app html server was just initialized")
        .prepare(entry)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn release_app_html(state: tauri::State<'_, HtmlState>) -> Result<(), String> {
    // R5 F3: unguarded on purpose. Below this is `cleanup_app_previews`, so a refusal
    // left exported app HTML -- which can carry session data -- in %TEMP% for the
    // whole session.
    if let Ok(guard) = state.app_server.lock() {
        if let Some(server) = guard.as_ref() {
            server.clear();
        }
    }
    cleanup_app_previews(&app_preview_root());
    Ok(())
}

fn resolve_html_path(root: &Path, relative: &str) -> std::io::Result<PathBuf> {
    let path = resolve_within(root, relative)?;
    if !path.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "目标不是文件",
        ));
    }
    if preview_kind(&path) != "html" {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "该文件类型不是 HTML",
        ));
    }
    let metadata = fs::metadata(&path)?;
    if metadata.len() > MAX_HTML_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "HTML 文件超过 5 MB",
        ));
    }
    Ok(path)
}

/// Web assets never need private key material; refuse to hand it to a page.
fn is_sensitive_asset(relative: &str) -> bool {
    let name = relative
        .rsplit('/')
        .next()
        .unwrap_or(relative)
        .to_ascii_lowercase();
    if matches!(
        name.as_str(),
        "id_rsa" | "id_dsa" | "id_ecdsa" | "id_ed25519"
    ) {
        return true;
    }
    let extension = name.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
    matches!(
        extension,
        "pem" | "key" | "p12" | "pfx" | "keystore" | "jks" | "ppk"
    )
}

/// Reads at most `max_bytes` from `reader`. A file can grow after the metadata
/// check, so the cap is enforced on the bytes actually consumed as well; one
/// extra byte distinguishes "exactly at the limit" from "over the limit".
fn read_bounded<R: Read>(reader: R, max_bytes: u64) -> std::io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    reader
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max_bytes {
        return Ok(None);
    }
    Ok(Some(bytes))
}

fn handle_client(
    mut client: TcpStream,
    allowed: &Arc<Mutex<Option<HtmlEntry>>>,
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

    let host_header = header_value(&head, "host").unwrap_or_default();
    let host = host_header
        .split(':')
        .next()
        .unwrap_or("")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let Some(ticket) = host.strip_suffix(".localhost") else {
        return respond_empty(&mut client, 403, "Forbidden");
    };

    let entry = allowed.lock().ok().and_then(|slot| slot.clone());
    let Some(entry) = entry else {
        return respond_empty(&mut client, 404, "Not Found");
    };
    if !crate::local_control::token_matches(&entry.ticket, ticket) {
        return respond_empty(&mut client, 403, "Forbidden");
    }

    let path = target.split('?').next().unwrap_or(target);
    let encoded = path.strip_prefix('/').unwrap_or(path);
    let relative = match percent_decode_str(encoded).decode_utf8() {
        Ok(value) => value.into_owned(),
        Err(_) => return respond_empty(&mut client, 400, "Bad Request"),
    };
    let file = if relative.is_empty() {
        entry.entry.clone()
    } else {
        if relative.starts_with('/') || relative.contains('\\') {
            return respond_empty(&mut client, 403, "Forbidden");
        }
        if relative.split('/').any(|segment| segment.starts_with('.')) {
            return respond_empty(&mut client, 403, "Forbidden");
        }
        if is_sensitive_asset(&relative) {
            return respond_empty(&mut client, 403, "Forbidden");
        }
        if Path::new(&relative)
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
        {
            return respond_empty(&mut client, 403, "Forbidden");
        }
        match resolve_within(&entry.root, &relative) {
            Ok(path) => path,
            Err(_) => return respond_empty(&mut client, 403, "Forbidden"),
        }
    };

    let mut opened = match crate::platform::open_file_within(&file, &entry.root) {
        Ok(file) => file,
        Err(_) => return respond_empty(&mut client, 403, "Forbidden"),
    };
    let metadata = match opened.metadata() {
        Ok(metadata) if metadata.is_file() => metadata,
        _ => return respond_empty(&mut client, 404, "Not Found"),
    };
    if metadata.len() > MAX_ASSET_BYTES {
        return respond_empty(&mut client, 413, "Payload Too Large");
    }
    let bytes = match read_bounded(&mut opened, MAX_ASSET_BYTES) {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return respond_empty(&mut client, 413, "Payload Too Large"),
        Err(_) => return respond_empty(&mut client, 404, "Not Found"),
    };

    let mime = mime_for_path(&file);
    // Previewed pages are sandboxed into an opaque origin. Scripts still need
    // CORS (ES modules are fetched in cors mode), but everything else stays
    // unreadable to fetch(), so sibling config/secret files cannot be lifted.
    let mut headers = String::from(
        "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nPermissions-Policy: camera=(), microphone=(), geolocation=()\r\n",
    );
    if mime == "text/javascript" {
        headers.push_str("Access-Control-Allow-Origin: *\r\n");
    }
    // Assets such as SVG run script when opened as a document, so every
    // response carries the same connect-src fence as the entry page.
    headers.push_str(&format!(
        "Content-Security-Policy: default-src {origin} data: blob:; script-src {origin} 'unsafe-inline' data: blob:; style-src {origin} 'unsafe-inline'; img-src {origin} data: blob:; font-src {origin} data:; media-src {origin} data: blob:; connect-src {origin}; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\r\n",
        origin = entry.origin
    ));

    respond_body(
        &mut client,
        200,
        "OK",
        mime,
        &headers,
        bytes.len(),
        &bytes,
        method == "HEAD",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::path::PathBuf;

    fn temp_workspace() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-html-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn get(port: u16, host: &str, path: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    fn parts_of(url: &str) -> (String, u16) {
        let rest = url.strip_prefix("http://").expect("html url");
        let (authority, _) = rest.split_once('/').expect("html url");
        let (ticket, port) = authority.split_once(".localhost:").expect("html url");
        (ticket.to_string(), port.parse().unwrap())
    }

    #[test]
    fn resolves_only_html_files() {
        let root = temp_workspace();
        fs::write(root.join("index.html"), "<html/>").unwrap();
        fs::write(root.join("page.htm"), "<html/>").unwrap();
        fs::write(root.join("note.txt"), "text").unwrap();
        fs::create_dir_all(root.join("folder.html")).unwrap();

        assert!(resolve_html_path(&root, "index.html").is_ok());
        assert!(resolve_html_path(&root, "page.htm").is_ok());
        assert!(resolve_html_path(&root, "note.txt").is_err());
        assert!(resolve_html_path(&root, "folder.html").is_err());
        assert!(resolve_html_path(&root, "../outside.html").is_err());
        assert!(resolve_html_path(&root, "missing.html").is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn serves_the_entry_and_relative_assets() {
        let root = temp_workspace();
        fs::write(
            root.join("index.html"),
            "<html><link rel=\"stylesheet\" href=\"style.css\"><script src=\"/assets/app.js\"></script></html>",
        )
        .unwrap();
        fs::write(root.join("style.css"), "body { color: red }").unwrap();
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::write(root.join("assets/app.js"), "console.log('ok')").unwrap();

        let server = HtmlServer::start().unwrap();
        let url = server.prepare(root.join("index.html")).unwrap();
        let (ticket, port) = parts_of(&url);
        assert_eq!(ticket.len(), 32);
        let host = format!("{ticket}.localhost");

        let page = get(port, &host, "/");
        assert!(page.starts_with("HTTP/1.1 200 OK"));
        assert!(page.contains("<html><link"));
        assert!(page.contains("Content-Security-Policy:"));
        assert!(page.contains(&format!("connect-src http://{host}:{port}")));
        assert!(!page.contains("Access-Control-Allow-Origin"));

        let css = get(port, &host, "/style.css");
        assert!(css.starts_with("HTTP/1.1 200 OK"));
        assert!(css.contains("Content-Type: text/css"));
        assert!(css.contains("Content-Security-Policy:"));
        assert!(!css.contains("Access-Control-Allow-Origin"));
        assert!(css.ends_with("body { color: red }"));

        let js = get(port, &host, "/assets/app.js");
        assert!(js.starts_with("HTTP/1.1 200 OK"));
        assert!(js.contains("Content-Type: text/javascript"));
        assert!(js.contains("Access-Control-Allow-Origin: *"));
        assert!(js.ends_with("console.log('ok')"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn refuses_an_entry_outside_its_preview_root() {
        let root = temp_workspace();
        let outside = temp_workspace();
        fs::write(root.join("index.html"), "<html/>ok</html>").unwrap();
        fs::write(outside.join("index.html"), "secret-outside-root").unwrap();
        let server = HtmlServer::start().unwrap();
        let ticket = "a".repeat(32);
        *server.allowed.lock().unwrap() = Some(HtmlEntry {
            ticket: ticket.clone(),
            origin: format!("http://{ticket}.localhost:{}", server.port),
            root: root.canonicalize().unwrap(),
            entry: outside.join("index.html").canonicalize().unwrap(),
        });
        let host = format!("{ticket}.localhost");
        let response = get(server.port, &host, "/");
        assert!(response.starts_with("HTTP/1.1 403 Forbidden"), "{response}");
        assert!(!response.contains("secret-outside-root"));

        fs::remove_dir_all(root).ok();
        fs::remove_dir_all(outside).ok();
    }

    #[test]
    fn rejects_traversal_and_unknown_tickets() {
        let root = temp_workspace();
        fs::write(root.join("index.html"), "<html/>").unwrap();
        fs::write(root.join("secret.txt"), "secret").unwrap();

        let server = HtmlServer::start().unwrap();
        let url = server.prepare(root.join("index.html")).unwrap();
        let (ticket, port) = parts_of(&url);
        assert_eq!(ticket.len(), 32);
        let host = format!("{ticket}.localhost");

        assert!(get(port, "nope.localhost", "/").starts_with("HTTP/1.1 403 Forbidden"));
        assert!(get(port, "127.0.0.1", "/").starts_with("HTTP/1.1 403 Forbidden"));
        assert!(get(port, &host, "/../secret.txt").starts_with("HTTP/1.1 403 Forbidden"));
        assert!(get(port, &host, "/%2e%2e/secret.txt").starts_with("HTTP/1.1 403 Forbidden"));
        assert!(get(port, &host, "/..%5csecret.txt").starts_with("HTTP/1.1 403 Forbidden"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn refuses_dotfiles_under_the_entry_directory() {
        let root = temp_workspace();
        fs::write(root.join("index.html"), "<html/>").unwrap();
        fs::write(root.join(".env"), "API_KEY=secret").unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/config"), "[remote]").unwrap();

        let server = HtmlServer::start().unwrap();
        let url = server.prepare(root.join("index.html")).unwrap();
        let (ticket, port) = parts_of(&url);
        let host = format!("{ticket}.localhost");

        assert!(get(port, &host, "/.env").starts_with("HTTP/1.1 403 Forbidden"));
        assert!(get(port, &host, "/.git/config").starts_with("HTTP/1.1 403 Forbidden"));
        assert!(get(port, &host, "/").starts_with("HTTP/1.1 200 OK"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn refuses_private_key_assets() {
        let root = temp_workspace();
        fs::write(root.join("index.html"), "<html/>").unwrap();
        fs::write(root.join("server.pem"), "key").unwrap();
        fs::write(root.join("id_rsa"), "key").unwrap();
        fs::write(root.join("icon.svg"), "<svg/>").unwrap();

        let server = HtmlServer::start().unwrap();
        let url = server.prepare(root.join("index.html")).unwrap();
        let (ticket, port) = parts_of(&url);
        let host = format!("{ticket}.localhost");

        assert!(get(port, &host, "/server.pem").starts_with("HTTP/1.1 403 Forbidden"));
        assert!(get(port, &host, "/id_rsa").starts_with("HTTP/1.1 403 Forbidden"));
        assert!(get(port, &host, "/icon.svg").starts_with("HTTP/1.1 200 OK"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn app_preview_root_is_process_scoped() {
        let root = app_preview_root();
        assert!(root.starts_with(std::env::temp_dir()));
        let name = root.file_name().unwrap().to_string_lossy();
        assert!(name.starts_with("zoder-app-preview-"));
        assert_ne!(name, "zoder-app-preview");
    }

    #[test]
    fn cleans_up_app_preview_files() {
        let root = temp_workspace();
        let nested = root.join("app");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("index.html"), "<html/>").unwrap();

        cleanup_app_previews(&root);

        assert!(!root.exists());
    }

    #[test]
    fn rejects_html_files_above_the_size_limit() {
        let root = temp_workspace();
        let file = root.join("huge.html");
        fs::write(&file, vec![b'x'; MAX_HTML_BYTES as usize + 1]).unwrap();

        assert!(resolve_html_path(&root, "huge.html").is_err());

        fs::remove_dir_all(root).ok();
    }
    #[test]
    fn read_bounded_enforces_the_limit_on_bytes_consumed() {
        let exact = std::io::Cursor::new(vec![b'a'; 8]);
        assert_eq!(read_bounded(exact, 8).unwrap().unwrap().len(), 8);

        let over = std::io::Cursor::new(vec![b'a'; 9]);
        assert!(read_bounded(over, 8).unwrap().is_none());
    }
}
