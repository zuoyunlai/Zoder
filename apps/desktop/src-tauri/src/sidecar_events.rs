use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

pub fn oauth_url_from_line(line: &str) -> Option<String> {
    if !line.contains("[OAuth:") {
        return None;
    }
    let http = line.find("http://");
    let https = line.find("https://");
    let start = match (http, https) {
        (Some(http), Some(https)) => http.min(https),
        (Some(http), None) => http,
        (None, Some(https)) => https,
        (None, None) => return None,
    };
    let rest = &line[start..];
    let end = rest
        .find(|character: char| {
            character.is_whitespace() || matches!(character, '"' | '\'' | '<' | '>' | ')')
        })
        .unwrap_or(rest.len());
    Some(rest[..end].to_string())
}

/// Streams `[OAuth: ...]` authorization URLs appended to the sidecar log to
/// the WebView, so the client can prompt before the 300s callback timeout.
pub fn watch_oauth(app: tauri::AppHandle, log_path: PathBuf) {
    use tauri::Emitter;

    thread::spawn(move || {
        let mut offset = std::fs::metadata(&log_path)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        loop {
            thread::sleep(Duration::from_secs(1));
            let Ok(metadata) = std::fs::metadata(&log_path) else {
                continue;
            };
            let length = metadata.len();
            if length < offset {
                offset = 0;
            }
            if length == offset {
                continue;
            }
            let Ok(mut file) = std::fs::File::open(&log_path) else {
                continue;
            };
            if file.seek(SeekFrom::Start(offset)).is_err() {
                continue;
            }
            // Read bytes rather than a String: a chunk can end mid-character,
            // and lossy decoding must not stall the tail forever.
            let limit = (length - offset).min(1024 * 1024);
            let mut bytes = Vec::new();
            let read = match file.take(limit).read_to_end(&mut bytes) {
                Ok(read) => read,
                Err(_) => continue,
            };
            offset += read as u64;
            let buffer = String::from_utf8_lossy(&bytes);
            for line in buffer.lines() {
                if let Some(url) = oauth_url_from_line(line) {
                    let _ = app.emit("zoder://oauth", url);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::oauth_url_from_line;

    #[test]
    fn extracts_the_authorization_url() {
        assert_eq!(
            oauth_url_from_line(
                "[OAuth: github] If the browser did not open, authorize manually at: https://github.com/login/oauth/authorize?client_id=x"
            ),
            Some("https://github.com/login/oauth/authorize?client_id=x".to_string())
        );
    }

    #[test]
    fn ignores_lines_without_the_oauth_marker() {
        assert_eq!(
            oauth_url_from_line("Starting ACP server on http://127.0.0.1:1234"),
            None
        );
    }

    #[test]
    fn ignores_oauth_lines_without_a_url() {
        assert_eq!(oauth_url_from_line("[OAuth: github] waiting"), None);
    }
}
