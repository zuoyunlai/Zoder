use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_FILES: usize = 500;
const MAX_DEPTH: usize = 8;
const MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const SKIP_DIRS: &[&str] = &[".git", ".hg", ".svn", "node_modules", "target"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportingFileDigest {
    pub relative: String,
    pub hash: String,
}

#[tauri::command]
pub fn skill_supporting_digests(
    backend: tauri::State<'_, crate::goose::BackendState>,
    skill_dir: String,
) -> Result<Vec<SupportingFileDigest>, String> {
    // FR-005: this canonicalizes an arbitrary local directory and hashes every file in
    // it, so the scope is read before `PathBuf::from` touches the filesystem.
    crate::workspace_scope::require_local_scope(&backend)?;
    supporting_digests_at(&skill_dir)
}

/// The command body without the scope guard. `tauri::State` cannot be built in a unit
/// test -- same split as `diagnose` under the guarded `lsp_diagnostics` command -- so
/// the guard lives in the wrapper and the tests exercise this function.
fn supporting_digests_at(skill_dir: &str) -> Result<Vec<SupportingFileDigest>, String> {
    let root = PathBuf::from(skill_dir)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !root.is_dir() {
        return Err("技能目录不是文件夹".to_string());
    }
    if !has_skill_manifest(&root) {
        return Err("目录缺少 SKILL.md".to_string());
    }

    let mut files = Vec::new();
    let mut visited = HashSet::new();
    let mut total = 0u64;
    walk(&root, &root, 0, &mut files, &mut visited, &mut total)?;
    files.sort_by(|left, right| left.relative.cmp(&right.relative));
    Ok(files)
}

fn has_skill_manifest(dir: &Path) -> bool {
    fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case("SKILL.md")
                && entry.file_type().is_ok_and(|kind| kind.is_file())
        })
}

fn walk(
    root: &Path,
    dir: &Path,
    depth: usize,
    files: &mut Vec<SupportingFileDigest>,
    visited: &mut HashSet<PathBuf>,
    total: &mut u64,
) -> Result<(), String> {
    if depth > MAX_DEPTH || files.len() >= MAX_FILES {
        return Ok(());
    }
    let canonical = dir.canonicalize().map_err(|error| error.to_string())?;
    if !canonical.starts_with(root) || !visited.insert(canonical) {
        return Ok(());
    }

    let entries = fs::read_dir(dir).map_err(|error| error.to_string())?;
    for entry in entries.flatten() {
        if files.len() >= MAX_FILES {
            break;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if kind.is_dir() {
            if SKIP_DIRS.iter().any(|skip| name.eq_ignore_ascii_case(skip)) {
                continue;
            }
            if has_skill_manifest(&path) {
                continue;
            }
            walk(root, &path, depth + 1, files, visited, total)?;
            continue;
        }
        if !kind.is_file() || name.eq_ignore_ascii_case("SKILL.md") {
            continue;
        }
        let metadata = entry.metadata().map_err(|error| error.to_string())?;
        *total = total
            .checked_add(metadata.len())
            .ok_or_else(|| "技能附属文件过大".to_string())?;
        if *total > MAX_TOTAL_BYTES {
            return Err("技能附属文件过大".to_string());
        }
        let bytes = match crate::fsutil::read_capped(&path, metadata.len() as usize) {
            Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
            Ok(crate::fsutil::CappedRead::TooLarge) => return Err("技能附属文件过大".to_string()),
            Ok(crate::fsutil::CappedRead::Missing) => {
                return Err(format!("无法读取 {}：文件不存在", path.display()))
            }
            Err(error) => return Err(error.to_string()),
        };
        let relative = path
            .strip_prefix(root)
            .map_err(|error| error.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        files.push(SupportingFileDigest {
            relative,
            hash: hex(&Sha256::digest(&bytes)),
        });
    }
    Ok(())
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(output, "{byte:02x}");
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-skill-files-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_skill(root: &Path) {
        fs::write(
            root.join("SKILL.md"),
            "---\nname: demo\ndescription: demo\n---\nbody\n",
        )
        .unwrap();
    }

    fn digests(root: &Path) -> Vec<SupportingFileDigest> {
        supporting_digests_at(&root.to_string_lossy()).unwrap()
    }

    #[test]
    fn hashes_supporting_files_and_excludes_manifests_and_nested_skills() {
        let root = temp_root("layout");
        write_skill(&root);
        fs::create_dir_all(root.join("references")).unwrap();
        fs::create_dir_all(root.join("scripts")).unwrap();
        fs::create_dir_all(root.join("nested")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("references/guide.md"), "guide").unwrap();
        fs::write(root.join("scripts/run.ps1"), "Write-Host ok").unwrap();
        fs::write(
            root.join("nested/SKILL.md"),
            "---\nname: nested\ndescription: nested\n---\n",
        )
        .unwrap();
        fs::write(root.join("nested/ignored.md"), "ignored").unwrap();
        fs::write(root.join(".git/config"), "ignored").unwrap();

        let found = digests(&root);

        assert_eq!(
            found
                .iter()
                .map(|entry| entry.relative.as_str())
                .collect::<Vec<_>>(),
            vec!["references/guide.md", "scripts/run.ps1"]
        );
        assert!(found.iter().all(|entry| entry.hash.len() == 64));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn changes_the_digest_when_file_content_changes() {
        let root = temp_root("change");
        write_skill(&root);
        fs::write(root.join("guide.md"), "first").unwrap();
        let before = digests(&root)[0].hash.clone();

        fs::write(root.join("guide.md"), "second").unwrap();
        let after = digests(&root)[0].hash.clone();

        assert_ne!(before, after);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_directories_without_a_manifest() {
        let root = temp_root("missing");
        let error = supporting_digests_at(&root.to_string_lossy()).unwrap_err();
        assert!(error.contains("SKILL.md"));
        fs::remove_dir_all(root).ok();
    }
}
