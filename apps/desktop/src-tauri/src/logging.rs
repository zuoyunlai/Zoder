use crate::redaction::redact;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    Error,
    Warn,
    Info,
    Debug,
}

impl Level {
    fn label(self) -> &'static str {
        match self {
            Level::Error => "ERROR",
            Level::Warn => "WARN",
            Level::Info => "INFO",
            Level::Debug => "DEBUG",
        }
    }
}

const RETENTION_DAYS: u64 = 7;
const SECONDS_PER_DAY: u64 = 24 * 60 * 60;
static MIN_LEVEL: OnceLock<Level> = OnceLock::new();
static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn init(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    let day = current_day();
    let _ = prune_logs(&dir, day);
    let level = std::env::var("ZODER_LOG_LEVEL")
        .ok()
        .and_then(|value| parse_level(&value))
        .unwrap_or(Level::Info);
    let _ = MIN_LEVEL.set(level);
    let _ = LOG_DIR.set(dir);
}

pub fn parse_level(value: &str) -> Option<Level> {
    match value.trim().to_ascii_lowercase().as_str() {
        "error" => Some(Level::Error),
        "warn" | "warning" => Some(Level::Warn),
        "info" => Some(Level::Info),
        "debug" => Some(Level::Debug),
        _ => None,
    }
}

fn enabled(level: Level) -> bool {
    level <= *MIN_LEVEL.get().unwrap_or(&Level::Info)
}

pub fn format_line(scope: &str, message: &str) -> String {
    format!("[zoder:{scope}] {}", redact(message))
}

pub fn format_entry(level: Level, scope: &str, message: &str) -> String {
    format!("[{}] {}", level.label(), format_line(scope, message))
}

fn current_day() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() / SECONDS_PER_DAY)
        .unwrap_or(0)
}

fn log_path(dir: &Path, day: u64) -> PathBuf {
    dir.join(format!("zoder-{day}.log"))
}

pub fn write_entry(dir: &Path, day: u64, entry: &str) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path(dir, day))?;
    writeln!(file, "{entry}")
}

fn parse_log_day(name: &str) -> Option<u64> {
    name.strip_prefix("zoder-")?
        .strip_suffix(".log")?
        .parse()
        .ok()
}

pub fn prune_logs(dir: &Path, today: u64) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(day) = parse_log_day(name) else {
            continue;
        };
        if day + RETENTION_DAYS < today {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(())
}

pub fn log(level: Level, scope: &str, message: &str) {
    if !enabled(level) {
        return;
    }
    let entry = format_entry(level, scope, message);
    eprintln!("{entry}");
    if let Some(dir) = LOG_DIR.get() {
        let _ = write_entry(dir, current_day(), &entry);
    }
}

pub fn error(scope: &str, message: &str) {
    log(Level::Error, scope, message);
}

pub fn warn(scope: &str, message: &str) {
    log(Level::Warn, scope, message);
}

pub fn info(scope: &str, message: &str) {
    log(Level::Info, scope, message);
}

pub fn debug(scope: &str, message: &str) {
    log(Level::Debug, scope, message);
}

#[macro_export]
macro_rules! log_info {
    ($scope:expr, $($arg:tt)*) => {
        $crate::logging::info($scope, &format!($($arg)*))
    };
}

#[macro_export]
macro_rules! log_warn {
    ($scope:expr, $($arg:tt)*) => {
        $crate::logging::warn($scope, &format!($($arg)*))
    };
}

#[macro_export]
macro_rules! log_debug {
    ($scope:expr, $($arg:tt)*) => {
        $crate::logging::debug($scope, &format!($($arg)*))
    };
}

#[macro_export]
macro_rules! log_error {
    ($scope:expr, $($arg:tt)*) => {
        $crate::logging::error($scope, &format!($($arg)*))
    };
}

#[cfg(test)]
mod tests {
    use super::{format_entry, format_line, parse_level, prune_logs, write_entry, Level};
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-logging-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn prefixes_the_scope() {
        assert_eq!(
            format_line("acp-proxy", "connection failed"),
            "[zoder:acp-proxy] connection failed"
        );
    }

    #[test]
    fn redacts_tokens_in_the_message() {
        let output = format_line(
            "goose",
            "env GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyz",
        );
        assert!(!output.contains("ghp_1234567890abcdefghijklmnopqrstuvwxyz"));
        assert!(output.contains(&"*".repeat(40)));
    }

    #[test]
    fn parses_levels_case_insensitively() {
        assert_eq!(parse_level("ERROR"), Some(Level::Error));
        assert_eq!(parse_level("warn"), Some(Level::Warn));
        assert_eq!(parse_level("Info"), Some(Level::Info));
        assert_eq!(parse_level("debug"), Some(Level::Debug));
        assert_eq!(parse_level("trace"), None);
    }

    #[test]
    fn entries_carry_the_level_and_are_redacted() {
        let output = format_entry(
            Level::Warn,
            "store",
            "token ghp_1234567890abcdefghijklmnopqrstuvwxyz",
        );
        assert!(output.starts_with("[WARN]"));
        assert!(output.contains("[zoder:store]"));
        assert!(!output.contains("ghp_1234567890abcdefghijklmnopqrstuvwxyz"));
    }

    #[test]
    fn writes_daily_files_and_prunes_expired_ones() {
        let dir = temp_dir("rotate");
        write_entry(&dir, 100, "first line").expect("write entry");
        std::fs::write(dir.join("zoder-1.log"), "old").expect("seed old log");
        std::fs::write(dir.join("zoder-95.log"), "recent").expect("seed recent");

        prune_logs(&dir, 100).expect("prune");

        let current = std::fs::read_to_string(dir.join("zoder-100.log")).expect("read log");
        assert_eq!(current, "first line\n");
        assert!(!dir.join("zoder-1.log").exists());
        assert!(dir.join("zoder-95.log").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
