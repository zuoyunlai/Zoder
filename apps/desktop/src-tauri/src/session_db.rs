use std::fs::{self, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAGIC: &[u8] = b"SQLite format 3\0";
const HEADER_SIZE: usize = 100;
const MAX_VERIFY_OUTPUT_BYTES: usize = 256 * 1024;

pub enum SessionDbOutcome {
    Untouched,
    Repaired { backup: PathBuf },
    Quarantined { backup: PathBuf },
}

/// Repairs a truncated sessions.db when possible, then asks the sidecar's
/// `session list` to read it. If it is still malformed, the damaged files are
/// already backed up and are removed so goose can create a fresh database.
pub fn ensure_readable(
    db_path: &Path,
    goose_bin: &Path,
    home: &Path,
) -> io::Result<SessionDbOutcome> {
    ensure_readable_with(db_path, || verify_sessions(goose_bin, home))
}

fn ensure_readable_with<F>(db_path: &Path, verify: F) -> io::Result<SessionDbOutcome>
where
    F: FnOnce() -> Result<(), String>,
{
    let existed = db_path.exists();
    let backup = repair_truncated(db_path)?;
    if !existed || !db_path.exists() {
        return Ok(SessionDbOutcome::Untouched);
    }

    let outcome = match verify() {
        Ok(()) => match backup {
            Some(backup) => SessionDbOutcome::Repaired { backup },
            None => SessionDbOutcome::Untouched,
        },
        Err(message) if is_malformed(&message) => {
            let backup = match backup {
                Some(backup) => backup,
                None => backup_files(db_path)?,
            };
            quarantine(db_path)?;
            SessionDbOutcome::Quarantined { backup }
        }
        Err(_) => match backup {
            Some(backup) => SessionDbOutcome::Repaired { backup },
            None => SessionDbOutcome::Untouched,
        },
    };
    log_outcome(db_path, &outcome);
    Ok(outcome)
}

fn log_outcome(db_path: &Path, outcome: &SessionDbOutcome) {
    let (label, backup) = match outcome {
        SessionDbOutcome::Untouched => return,
        SessionDbOutcome::Repaired { backup } => ("repaired", backup),
        SessionDbOutcome::Quarantined { backup } => ("quarantined", backup),
    };
    let Some(parent) = db_path.parent() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let line = format!("{stamp}\t{label}\t{}\n", backup.display());
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(parent.join("session-db.log"))
    {
        let _ = file.write_all(line.as_bytes());
    }
}

/// Repairs a sessions.db whose header page count is larger than the file's
/// actual page count. That is the truncation shape that makes SQLite report
/// "database disk image is malformed" even though the remaining pages are
/// readable. A non-empty -wal is left to SQLite's own recovery.
pub fn repair_truncated(db_path: &Path) -> io::Result<Option<PathBuf>> {
    let mut file = match OpenOptions::new().read(true).write(true).open(db_path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let len = file.metadata()?.len();
    if len < HEADER_SIZE as u64 {
        return Ok(None);
    }
    let mut header = [0u8; HEADER_SIZE];
    file.read_exact(&mut header)?;
    if !header.starts_with(MAGIC) {
        return Ok(None);
    }
    let Some(page_size) = page_size(&header) else {
        return Ok(None);
    };
    let actual_pages = (len / page_size as u64) as u32;
    let header_pages = u32::from_be_bytes([header[28], header[29], header[30], header[31]]);
    if actual_pages == 0 || header_pages <= actual_pages {
        return Ok(None);
    }

    let wal = PathBuf::from(format!("{}-wal", db_path.display()));
    if fs::metadata(&wal)
        .map(|meta| meta.len() > 0)
        .unwrap_or(false)
    {
        return Ok(None);
    }

    let backup_dir = backup_files(db_path)?;
    file.seek(SeekFrom::Start(28))?;
    file.write_all(&actual_pages.to_be_bytes())?;
    file.sync_all()?;
    Ok(Some(backup_dir))
}

fn backup_files(db_path: &Path) -> io::Result<PathBuf> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let backup_dir = db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!("backup-auto-{stamp}"));
    fs::create_dir_all(&backup_dir)?;
    for suffix in ["", "-wal", "-shm"] {
        let source = PathBuf::from(format!("{}{suffix}", db_path.display()));
        if source.exists() {
            if let Some(name) = source.file_name() {
                fs::copy(&source, backup_dir.join(name))?;
            }
        }
    }
    if let Some(parent) = backup_dir.parent() {
        prune_backups(parent);
    }
    Ok(backup_dir)
}

fn prune_backups(parent: &Path) {
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    let mut backups: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("backup-auto-")
                && entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false)
        })
        .filter_map(|entry| {
            let modified = entry.metadata().and_then(|meta| meta.modified()).ok()?;
            Some((modified, entry.path()))
        })
        .collect();
    backups.sort_by_key(|(modified, _)| *modified);
    while backups.len() > 5 {
        let (_, path) = backups.remove(0);
        let _ = fs::remove_dir_all(path);
    }
}

fn quarantine(db_path: &Path) -> io::Result<()> {
    for suffix in ["", "-wal", "-shm"] {
        let path = PathBuf::from(format!("{}{suffix}", db_path.display()));
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

// Drain both pipes while the child runs. `session list` prints a line per
// session; leaving the pipes unread fills the OS buffer and blocks the child,
// which then looks like a timeout. Keep only a bounded prefix for diagnostics
// and discard the rest so an unexpectedly huge database cannot exhaust memory.
fn drain_limited<R: Read + Send + 'static>(
    pipe: Option<R>,
    limit: usize,
) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let mut discard = [0u8; 8192];
        if let Some(mut pipe) = pipe {
            loop {
                match pipe.read(&mut discard) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => {
                        if kept.len() < limit {
                            let take = read.min(limit - kept.len());
                            kept.extend_from_slice(&discard[..take]);
                        }
                    }
                }
            }
        }
        kept
    })
}

fn verify_sessions(goose_bin: &Path, home: &Path) -> Result<(), String> {
    if !goose_bin.is_file() {
        return Err("sidecar binary is not a local file".to_string());
    }
    let mut command = Command::new(goose_bin);
    command
        .args(["session", "list"])
        .env("APPDATA", home)
        .env("GOOSE_DISABLE_KEYRING", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let stdout = drain_limited(child.stdout.take(), MAX_VERIFY_OUTPUT_BYTES);
    let stderr = drain_limited(child.stderr.take(), MAX_VERIFY_OUTPUT_BYTES);

    let deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("session list timed out".to_string());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(error.to_string());
            }
        }
    };

    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    let status = status?;
    if status.success() {
        return Ok(());
    }
    let mut message = String::from_utf8_lossy(&stdout).into_owned();
    message.push_str(&String::from_utf8_lossy(&stderr));
    Err(message)
}

fn is_malformed(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    message.contains("database disk image is malformed")
        || message.contains("file is not a database")
        || message.contains("malformed database schema")
        || message.contains("sqlite_corrupt")
}

fn page_size(data: &[u8]) -> Option<usize> {
    let raw = u16::from_be_bytes([data[16], data[17]]);
    let size = if raw == 1 { 65536 } else { raw as usize };
    if (512..=65536).contains(&size) && size.is_power_of_two() {
        Some(size)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("zoder-session-db-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fake_db(header_pages: u32, actual_pages: usize) -> Vec<u8> {
        let mut data = vec![0u8; 4096 * actual_pages];
        data[..MAGIC.len()].copy_from_slice(MAGIC);
        data[16..18].copy_from_slice(&4096u16.to_be_bytes());
        data[28..32].copy_from_slice(&header_pages.to_be_bytes());
        data
    }

    #[test]
    fn repairs_truncated_page_count_and_backs_up() {
        let dir = temp_dir("truncated");
        let db = dir.join("sessions.db");
        fs::write(&db, fake_db(145, 25)).unwrap();

        let backup = repair_truncated(&db).unwrap().expect("repaired");

        let data = fs::read(&db).unwrap();
        assert_eq!(u32::from_be_bytes(data[28..32].try_into().unwrap()), 25);
        assert!(backup.join("sessions.db").exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn leaves_a_valid_database_alone() {
        let dir = temp_dir("valid");
        let db = dir.join("sessions.db");
        let original = fake_db(25, 25);
        fs::write(&db, &original).unwrap();

        assert!(repair_truncated(&db).unwrap().is_none());
        assert_eq!(fs::read(&db).unwrap(), original);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ignores_non_sqlite_files() {
        let dir = temp_dir("not-sqlite");
        let db = dir.join("sessions.db");
        fs::write(&db, b"not a database").unwrap();

        assert!(repair_truncated(&db).unwrap().is_none());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn leaves_recovery_to_sqlite_when_wal_is_nonempty() {
        let dir = temp_dir("wal");
        let db = dir.join("sessions.db");
        fs::write(&db, fake_db(145, 25)).unwrap();
        fs::write(dir.join("sessions.db-wal"), b"pending").unwrap();

        assert!(repair_truncated(&db).unwrap().is_none());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn quarantines_a_database_after_backup() {
        let dir = temp_dir("quarantine");
        let db = dir.join("sessions.db");
        fs::write(&db, b"broken").unwrap();

        let backup = backup_files(&db).unwrap();
        quarantine(&db).unwrap();

        assert!(!db.exists());
        assert!(backup.join("sessions.db").exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn detects_malformed_messages() {
        assert!(is_malformed("Error: database disk image is malformed"));
        assert!(is_malformed("file is not a database"));
        assert!(is_malformed("SQLITE_CORRUPT: database corruption"));
        assert!(!is_malformed("No sessions found"));
        assert!(!is_malformed("extension config: malformed yaml"));
    }

    #[test]
    fn quarantines_when_verification_reports_malformed() {
        let dir = temp_dir("fallback-malformed");
        let db = dir.join("sessions.db");
        fs::write(&db, fake_db(145, 25)).unwrap();

        let outcome =
            ensure_readable_with(&db, || Err("database disk image is malformed".to_string()))
                .unwrap();

        assert!(matches!(outcome, SessionDbOutcome::Quarantined { .. }));
        assert!(!db.exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn keeps_repair_when_verification_succeeds() {
        let dir = temp_dir("fallback-ok");
        let db = dir.join("sessions.db");
        fs::write(&db, fake_db(145, 25)).unwrap();

        let outcome = ensure_readable_with(&db, || Ok(())).unwrap();

        assert!(matches!(outcome, SessionDbOutcome::Repaired { .. }));
        assert!(db.exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn does_not_quarantine_on_unrelated_verification_error() {
        let dir = temp_dir("fallback-other");
        let db = dir.join("sessions.db");
        fs::write(&db, fake_db(145, 25)).unwrap();

        let outcome =
            ensure_readable_with(&db, || Err("goose binary missing".to_string())).unwrap();

        assert!(matches!(outcome, SessionDbOutcome::Repaired { .. }));
        assert!(db.exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn quarantines_a_malformed_database_with_a_valid_header() {
        let dir = temp_dir("fallback-valid-header");
        let db = dir.join("sessions.db");
        fs::write(&db, fake_db(25, 25)).unwrap();

        let outcome =
            ensure_readable_with(&db, || Err("database disk image is malformed".to_string()))
                .unwrap();

        assert!(matches!(outcome, SessionDbOutcome::Quarantined { .. }));
        assert!(!db.exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn logs_repair_outcome() {
        let dir = temp_dir("log-repair");
        let db = dir.join("sessions.db");
        fs::write(&db, fake_db(145, 25)).unwrap();

        let outcome = ensure_readable_with(&db, || Ok(())).unwrap();

        assert!(matches!(outcome, SessionDbOutcome::Repaired { .. }));
        let log = fs::read_to_string(dir.join("session-db.log")).unwrap();
        assert!(log.contains("repaired"));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn logs_quarantine_outcome() {
        let dir = temp_dir("log-quarantine");
        let db = dir.join("sessions.db");
        fs::write(&db, fake_db(145, 25)).unwrap();

        let outcome =
            ensure_readable_with(&db, || Err("database disk image is malformed".to_string()))
                .unwrap();

        assert!(matches!(outcome, SessionDbOutcome::Quarantined { .. }));
        let log = fs::read_to_string(dir.join("session-db.log")).unwrap();
        assert!(log.contains("quarantined"));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn keeps_only_five_automatic_backups() {
        let dir = temp_dir("prune-backups");
        for index in 0..7 {
            fs::create_dir_all(dir.join(format!("backup-auto-{index}"))).unwrap();
        }

        prune_backups(&dir);

        let count = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("backup-auto-")
            })
            .count();
        assert_eq!(count, 5);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn caps_drained_output_while_continuing_to_drain() {
        let data = vec![b'x'; MAX_VERIFY_OUTPUT_BYTES + 4096];
        let captured = drain_limited(Some(std::io::Cursor::new(data)), MAX_VERIFY_OUTPUT_BYTES)
            .join()
            .unwrap();
        assert_eq!(captured.len(), MAX_VERIFY_OUTPUT_BYTES);
    }
}
