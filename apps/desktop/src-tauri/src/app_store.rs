use std::fs;
use std::path::PathBuf;

const MAX_BYTES: usize = 4 * 1024 * 1024;
const NAMES: &[&str] = &["workflow-runs", "install-sources"];

fn store_path(root: &std::path::Path, name: &str) -> Result<PathBuf, String> {
    if !NAMES.contains(&name) {
        return Err(format!("不支持的本地存储：{name}"));
    }
    Ok(root.join(format!("{name}.json")))
}

fn read_at(root: &std::path::Path, name: &str) -> Result<String, String> {
    let path = store_path(root, name)?;
    let bytes = match crate::fsutil::read_capped(&path, MAX_BYTES) {
        Ok(crate::fsutil::CappedRead::Missing) => return Ok("null".to_string()),
        Ok(crate::fsutil::CappedRead::TooLarge) => return Err("本地存储超过 4 MB".to_string()),
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        Err(error) => return Err(format!("无法读取本地存储：{error}")),
    };
    String::from_utf8(bytes).map_err(|_| "本地存储不是 UTF-8".to_string())
}

fn write_at(root: &std::path::Path, name: &str, content: &str) -> Result<(), String> {
    if content.len() > MAX_BYTES {
        return Err("本地存储超过 4 MB".to_string());
    }
    serde_json::from_str::<serde_json::Value>(content)
        .map_err(|error| format!("本地存储不是合法 JSON：{error}"))?;
    fs::create_dir_all(root).map_err(|error| format!("无法创建数据目录：{error}"))?;
    crate::fsutil::atomic_write(&store_path(root, name)?, content.as_bytes())
        .map_err(|error| format!("无法写入本地存储：{error}"))
}

#[tauri::command]
pub fn read_app_store(name: String) -> Result<String, String> {
    read_at(&crate::data_root()?, &name)
}

#[tauri::command]
pub fn write_app_store(name: String, content: String) -> Result<(), String> {
    write_at(&crate::data_root()?, &name, &content)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-app-store-{}-{}-{name}",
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
    fn rejects_unknown_names() {
        let root = temp_root("names");
        assert!(read_at(&root, "../secret").is_err());
        assert!(write_at(&root, "other", "{}").is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn round_trips_allowed_files_and_returns_null_when_missing() {
        let root = temp_root("roundtrip");
        assert_eq!(read_at(&root, "workflow-runs").unwrap(), "null");
        write_at(&root, "workflow-runs", "[]").unwrap();
        assert_eq!(read_at(&root, "workflow-runs").unwrap(), "[]");
        write_at(&root, "install-sources", r#"{"apps":{}}"#).unwrap();
        assert_eq!(read_at(&root, "install-sources").unwrap(), r#"{"apps":{}}"#);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_invalid_json_and_oversized_content() {
        let root = temp_root("invalid");
        assert!(write_at(&root, "workflow-runs", "not json").is_err());
        assert!(write_at(&root, "workflow-runs", &"x".repeat(MAX_BYTES + 1)).is_err());
        fs::remove_dir_all(root).ok();
    }
}
