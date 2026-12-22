use crate::logging::parse_log_day;
use serde::Serialize;
use std::path::{Path, PathBuf};

const MAX_READ_BYTES: usize = 1_000_000;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogFile {
    pub name: String,
    pub size: u64,
    pub day: u64,
}

pub fn list_logs_in(dir: &Path) -> std::io::Result<Vec<LogFile>> {
    let mut logs = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(day) = parse_log_day(name) else {
            continue;
        };
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        logs.push(LogFile {
            name: name.to_string(),
            size: metadata.len(),
            day,
        });
    }
    logs.sort_by_key(|log| std::cmp::Reverse(log.day));
    Ok(logs)
}

pub fn read_tail_from(path: &Path, max_bytes: usize) -> std::io::Result<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let len = file.seek(SeekFrom::End(0))?;
    let start = len.saturating_sub(max_bytes as u64);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::with_capacity((len - start) as usize);
    file.take(len - start).read_to_end(&mut bytes)?;
    let slice = bytes.as_slice();
    // Keep the first complete line when the tail starts mid-line.
    let slice = if start > 0 {
        match slice.iter().position(|byte| *byte == b'\n') {
            Some(position) => &slice[position + 1..],
            None => slice,
        }
    } else {
        slice
    };
    Ok(String::from_utf8_lossy(slice).into_owned())
}

fn logs_dir() -> Result<PathBuf, String> {
    Ok(crate::data_root()?.join("logs"))
}

#[tauri::command]
pub fn list_logs() -> Result<Vec<LogFile>, String> {
    list_logs_in(&logs_dir()?).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn read_log(name: String, max_bytes: Option<u64>) -> Result<String, String> {
    parse_log_day(&name).ok_or_else(|| "无效的日志文件名".to_string())?;
    let path = logs_dir()?.join(&name);
    let limit = max_bytes
        .map(|value| value as usize)
        .unwrap_or(MAX_READ_BYTES)
        .min(MAX_READ_BYTES);
    read_tail_from(&path, limit).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn clear_logs() -> Result<usize, String> {
    let dir = logs_dir()?;
    let logs = list_logs_in(&dir).map_err(|error| error.to_string())?;
    let mut removed = 0;
    for log in logs {
        if std::fs::remove_file(dir.join(&log.name)).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("zoder-log-viewer-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn accepts_only_daily_log_names() {
        assert_eq!(parse_log_day("zoder-20600.log"), Some(20600));
        assert!(parse_log_day("zoder-2026-12-07.log").is_some());
        assert_eq!(parse_log_day("zoder-2026-02-30.log"), None);
        assert_eq!(parse_log_day("zoder-2026-13-01.log"), None);
        assert_eq!(parse_log_day("zoder-1.log"), Some(1));
        assert_eq!(parse_log_day("../zoder-1.log"), None);
        assert_eq!(parse_log_day("zoder-1.log.bak"), None);
        assert_eq!(parse_log_day("zoder-abc.log"), None);
    }

    #[test]
    fn lists_logs_newest_first_and_skips_other_files() {
        let dir = temp_dir("list");
        std::fs::write(dir.join("zoder-10.log"), "ten").unwrap();
        std::fs::write(dir.join("zoder-12.log"), "twelve").unwrap();
        std::fs::write(dir.join("other.txt"), "x").unwrap();

        let logs = list_logs_in(&dir).unwrap();

        assert_eq!(
            logs.iter().map(|log| log.name.as_str()).collect::<Vec<_>>(),
            vec!["zoder-12.log", "zoder-10.log"]
        );
        assert_eq!(logs[0].size, 6);
        assert_eq!(logs[0].day, 12);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_only_the_requested_tail_from_a_large_file() {
        let dir = temp_dir("large-tail");
        let path = dir.join("zoder-2.log");
        let mut content = "x".repeat(2 * 1024 * 1024);
        content.push_str("\nlast line\n");
        std::fs::write(&path, content).unwrap();

        let tail = read_tail_from(&path, 1024).unwrap();
        assert!(tail.len() <= 1024);
        assert!(tail.ends_with("last line\n"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_the_tail_on_a_line_boundary() {
        let dir = temp_dir("tail");
        let path = dir.join("zoder-1.log");
        std::fs::write(&path, "first\nsecond\nthird\n").unwrap();

        assert_eq!(
            read_tail_from(&path, 1_000).unwrap(),
            "first\nsecond\nthird\n"
        );
        assert_eq!(read_tail_from(&path, 8).unwrap(), "third\n");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
