use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;

pub(crate) fn fnv_hex(value: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in value.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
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
        if let Err(rename_error) = fs::rename(&temp, path) {
            fs::copy(&temp, path).map_err(|copy_error| {
                io::Error::new(
                    copy_error.kind(),
                    format!("{rename_error}; copy fallback failed: {copy_error}"),
                )
            })?;
        }
        Ok(())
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
}
