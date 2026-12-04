use std::fs::{self, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAGIC: &[u8] = b"SQLite format 3\0";
const HEADER_SIZE: usize = 100;

/// Repairs a sessions.db whose header page count is larger than the file's
/// actual page count. That is the truncation shape that makes SQLite report
/// "database disk image is malformed" even though the remaining pages are
/// readable. A non-empty -wal is left to SQLite's own recovery.
pub fn repair_truncated(db_path: &Path) -> io::Result<Option<PathBuf>> {
    let data = match fs::read(db_path) {
        Ok(data) => data,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if data.len() < HEADER_SIZE || !data.starts_with(MAGIC) {
        return Ok(None);
    }
    let Some(page_size) = page_size(&data) else {
        return Ok(None);
    };
    let actual_pages = (data.len() / page_size) as u32;
    let header_pages = u32::from_be_bytes([data[28], data[29], data[30], data[31]]);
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

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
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

    let mut file = OpenOptions::new().write(true).open(db_path)?;
    file.seek(SeekFrom::Start(28))?;
    file.write_all(&actual_pages.to_be_bytes())?;
    file.sync_all()?;
    Ok(Some(backup_dir))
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
        let dir = std::env::temp_dir().join(format!("rustcode-session-db-{name}-{stamp}"));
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
}
