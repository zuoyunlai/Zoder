use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;

pub(crate) fn fnv_hex(value: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in value.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

/// Reads a file with a hard byte cap enforced on the bytes actually consumed.
/// A metadata pre-check alone is racy: the file can grow between `metadata` and
/// `fs::read`, and `fs::read` pre-allocates the whole file. Returns `Missing`
/// for a missing file and `TooLarge` instead of returning oversized data.
pub(crate) enum CappedRead {
    Missing,
    TooLarge,
    Loaded(Vec<u8>),
}

pub(crate) fn read_open_file_capped(file: File, max_bytes: usize) -> io::Result<CappedRead> {
    let expected = file
        .metadata()
        .ok()
        .map(|metadata| metadata.len().min(max_bytes as u64) as usize)
        .unwrap_or(0);
    let mut bytes = Vec::with_capacity(expected);
    let limit = (max_bytes as u64).saturating_add(1);
    file.take(limit).read_to_end(&mut bytes)?;
    if bytes.len() > max_bytes {
        return Ok(CappedRead::TooLarge);
    }
    Ok(CappedRead::Loaded(bytes))
}

pub(crate) fn read_capped(path: &Path, max_bytes: usize) -> io::Result<CappedRead> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(CappedRead::Missing),
        Err(error) => return Err(error),
    };
    read_open_file_capped(file, max_bytes)
}

/// Returns the canonical path of `path` when it is a regular file (not a
/// symbolic link) whose real location is inside `root`. Used for workspace
/// config discovery so a checked-in link cannot point at data outside the
/// workspace.
pub(crate) fn regular_file_within(root: &Path, path: &Path) -> Option<std::path::PathBuf> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return None;
    }
    let root = root.canonicalize().ok()?;
    if !root.is_dir() {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    canonical.starts_with(&root).then_some(canonical)
}

pub(crate) fn backup_corrupt(path: &Path, backup: &Path) -> io::Result<()> {
    if fs::rename(path, backup).is_ok() {
        return Ok(());
    }
    // An open handle can block the rename; keep a copy and drop the original.
    fs::copy(path, backup)?;
    let _ = fs::remove_file(path);
    Ok(())
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    // A shared temp name would let two concurrent writers interleave into the
    // same file; every call gets its own.
    let temp = parent.join(format!("{name}.{}.tmp", crate::goose::generate_token()));
    let result = (|| {
        let mut file = File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        // An atomic replace either succeeds or reports failure. Copying over the
        // target would expose a half-written file and let existing readers see
        // partial bytes, so the target stays untouched when rename is refused.
        fs::rename(&temp, path)
    })();
    let _ = fs::remove_file(&temp);
    result
}

/// Copies `source` to `destination` through a unique temp file in the same
/// directory, syncing before the atomic rename. Forced-undo backups use this so
/// a large user file is streamed instead of read into one `Vec<u8>`.
pub fn atomic_copy(source: &Path, destination: &Path) -> io::Result<()> {
    let parent = destination.parent().unwrap_or_else(|| Path::new("."));
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let temp = parent.join(format!("{name}.{}.tmp", crate::goose::generate_token()));
    let result = (|| {
        let mut input = File::open(source)?;
        let mut output = File::create(&temp)?;
        io::copy(&mut input, &mut output)?;
        output.sync_all()?;
        fs::rename(&temp, destination)
    })();
    let _ = fs::remove_file(&temp);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_replaces_without_leaving_temp_files() {
        let dir = std::env::temp_dir().join(format!(
            "zoder-fsutil-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.yaml");
        atomic_write(&path, b"first\n").unwrap();
        atomic_write(&path, b"second\n").unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), "second\n");
        assert!(!fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_dir_all(dir).ok();
    }

    #[cfg(windows)]
    #[test]
    fn rename_failure_keeps_the_original_file_intact() {
        use std::fs::OpenOptions;
        use std::os::windows::fs::OpenOptionsExt;

        const FILE_SHARE_READ: u32 = 0x1;
        const FILE_SHARE_WRITE: u32 = 0x2;
        let dir = std::env::temp_dir().join(format!(
            "zoder-fsutil-blocked-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        atomic_write(&path, b"old complete contents").unwrap();
        let blocking = OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .open(&path)
            .unwrap();

        let result = atomic_write(&path, b"new contents");
        assert!(
            result.is_err(),
            "a rename refused by an open handle must not fall back to copying"
        );
        drop(blocking);
        assert_eq!(fs::read_to_string(&path).unwrap(), "old complete contents");
        assert!(!fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn concurrent_writes_do_not_interleave() {
        let dir = std::env::temp_dir().join(format!(
            "zoder-fsutil-race-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        let first = vec![b'a'; 64 * 1024];
        let second = vec![b'b'; 64 * 1024];
        let writer = |data: Vec<u8>| {
            let path = path.clone();
            std::thread::spawn(move || {
                for _ in 0..20 {
                    atomic_write(&path, &data).unwrap();
                }
            })
        };
        let left = writer(first.clone());
        let right = writer(second.clone());
        left.join().unwrap();
        right.join().unwrap();

        let bytes = fs::read(&path).unwrap();
        assert!(bytes == first || bytes == second);
        assert!(!fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn read_capped_returns_missing_loaded_and_too_large() {
        let dir = std::env::temp_dir().join(format!(
            "zoder-fsutil-capped-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let missing = dir.join("missing.json");
        assert!(matches!(
            read_capped(&missing, 8).unwrap(),
            CappedRead::Missing
        ));

        let path = dir.join("data.json");
        fs::write(&path, b"12345678").unwrap();
        assert!(matches!(
            read_capped(&path, 8).unwrap(),
            CappedRead::Loaded(bytes) if bytes == b"12345678"
        ));
        assert!(matches!(
            read_capped(&path, 7).unwrap(),
            CappedRead::TooLarge
        ));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn atomic_copy_streams_and_replaces_without_leaving_temp_files() {
        let dir = std::env::temp_dir().join(format!(
            "zoder-fsutil-copy-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("source.bin");
        let destination = dir.join("destination.bin");
        let data = vec![b'z'; 256 * 1024];
        fs::write(&source, &data).unwrap();
        fs::write(&destination, b"old").unwrap();

        atomic_copy(&source, &destination).unwrap();
        assert_eq!(fs::read(&destination).unwrap(), data);
        assert!(!fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_dir_all(dir).ok();
    }
}
