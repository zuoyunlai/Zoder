use std::fs;
use std::path::{Path, PathBuf};

const FILE_NAME: &str = "recipe-sources.json";
const MAX_BYTES: usize = 1024 * 1024;

fn sources_path(root: &Path) -> PathBuf {
    root.join(FILE_NAME)
}

fn read_at(root: &Path) -> Result<String, String> {
    let path = sources_path(root);
    let bytes = match crate::fsutil::read_capped(&path, MAX_BYTES) {
        Ok(crate::fsutil::CappedRead::Missing) => return Ok("{}".to_string()),
        Ok(crate::fsutil::CappedRead::TooLarge) => return Err("配方来源记录超过 1 MB".to_string()),
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        Err(error) => return Err(format!("无法读取配方来源记录：{error}")),
    };
    let text = String::from_utf8(bytes).map_err(|_| "配方来源记录不是 UTF-8".to_string())?;
    parse_object(&text)?;
    Ok(text)
}

fn write_at(root: &Path, content: &str) -> Result<(), String> {
    if content.len() > MAX_BYTES {
        return Err("配方来源记录超过 1 MB".to_string());
    }
    parse_object(content)?;
    fs::create_dir_all(root).map_err(|error| format!("无法创建数据目录：{error}"))?;
    crate::fsutil::atomic_write(&sources_path(root), content.as_bytes())
        .map_err(|error| format!("无法写入配方来源记录：{error}"))
}

fn parse_object(content: &str) -> Result<serde_json::Value, String> {
    let value: serde_json::Value = serde_json::from_str(content)
        .map_err(|error| format!("配方来源记录不是合法 JSON：{error}"))?;
    if !value.is_object() {
        return Err("配方来源记录必须是对象".to_string());
    }
    Ok(value)
}

#[tauri::command]
pub fn read_recipe_sources() -> Result<String, String> {
    read_at(&crate::data_root()?)
}

#[tauri::command]
pub fn write_recipe_sources(content: String) -> Result<(), String> {
    write_at(&crate::data_root()?, &content)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-recipe-sources-{}-{}-{name}",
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
    fn returns_empty_object_when_missing() {
        let root = temp_root("missing");
        assert_eq!(read_at(&root).unwrap(), "{}");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn writes_and_reads_an_object() {
        let root = temp_root("roundtrip");
        write_at(&root, r#"{"review":{"source":"deeplink"}}"#).unwrap();
        assert_eq!(
            read_at(&root).unwrap(),
            r#"{"review":{"source":"deeplink"}}"#
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_non_object_and_oversized_content() {
        let root = temp_root("invalid");
        assert!(write_at(&root, "[]").is_err());
        assert!(write_at(&root, &"x".repeat(MAX_BYTES + 1)).is_err());
        fs::write(sources_path(&root), vec![b' '; MAX_BYTES + 1]).unwrap();
        assert!(read_at(&root).is_err());
        fs::remove_dir_all(root).ok();
    }
}
