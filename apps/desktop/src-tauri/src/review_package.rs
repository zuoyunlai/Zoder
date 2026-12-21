use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::Stdio;

pub const MAX_DIFF_BYTES: usize = 256 * 1024;
pub const MAX_SECTION_BYTES: usize = 64 * 1024;

pub struct ReviewPackage {
    pub relative: String,
    pub content: String,
    pub truncated: bool,
}

pub fn safe_task_id(task_id: &str) -> String {
    let mut out = String::with_capacity(task_id.len());
    for ch in task_id.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    if out.is_empty() {
        "task".to_string()
    } else {
        out
    }
}

fn is_hex_ref(value: &str) -> bool {
    (4..=40).contains(&value.len()) && value.chars().all(|ch| ch.is_ascii_hexdigit())
}

fn run_git_limited(
    workspace: &Path,
    args: &[&str],
    limit: usize,
) -> Result<(String, bool), String> {
    let mut child = crate::platform::quiet_command("git")
        .arg("-C")
        .arg(workspace)
        .args(["-c", "core.quotepath=false", "-c", "core.autocrlf=false"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("无法运行 git：{error}"))?;

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取 git 输出".to_string())?;
    let mut buffer = Vec::with_capacity(limit.min(64 * 1024));
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        let read = stdout
            .read(&mut chunk)
            .map_err(|error| format!("无法读取 git 输出：{error}"))?;
        if read == 0 {
            break;
        }
        let remaining = limit.saturating_sub(buffer.len());
        if remaining == 0 {
            truncated = true;
            let _ = child.kill();
            break;
        }
        let take = read.min(remaining);
        buffer.extend_from_slice(&chunk[..take]);
        if take < read {
            truncated = true;
            let _ = child.kill();
            break;
        }
    }
    drop(stdout);

    let output = child
        .wait_with_output()
        .map_err(|error| format!("无法等待 git：{error}"))?;
    if !truncated && !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok((String::from_utf8_lossy(&buffer).to_string(), truncated))
}

fn truncate_at_boundary(text: &str, max: usize) -> (String, bool) {
    if text.len() <= max {
        return (text.to_string(), false);
    }
    let mut cut = max;
    while cut > 0 && !text.is_char_boundary(cut) {
        cut -= 1;
    }
    (text[..cut].to_string(), true)
}

pub fn review_package(
    workspace: &Path,
    task_id: &str,
    base: &str,
    head: &str,
) -> Result<ReviewPackage, String> {
    review_package_with_limits(
        workspace,
        task_id,
        base,
        head,
        MAX_DIFF_BYTES,
        MAX_SECTION_BYTES,
    )
}

#[cfg(test)]
fn review_package_with_limit(
    workspace: &Path,
    task_id: &str,
    base: &str,
    head: &str,
    max_diff_bytes: usize,
) -> Result<ReviewPackage, String> {
    review_package_with_limits(
        workspace,
        task_id,
        base,
        head,
        max_diff_bytes,
        MAX_SECTION_BYTES,
    )
}

fn review_package_with_limits(
    workspace: &Path,
    task_id: &str,
    base: &str,
    head: &str,
    max_diff_bytes: usize,
    max_section_bytes: usize,
) -> Result<ReviewPackage, String> {
    if !workspace.is_dir() {
        return Err("工作区不是目录".to_string());
    }
    if !is_hex_ref(base) || !is_hex_ref(head) {
        return Err("base/head 必须是 commit id".to_string());
    }

    let range = format!("{base}..{head}");
    let (log_raw, log_cut) = run_git_limited(
        workspace,
        &["log", "--format=%h %s", &range],
        max_section_bytes,
    )?;
    let (stat_raw, stat_cut) =
        run_git_limited(workspace, &["diff", "--stat", &range], max_section_bytes)?;
    let (diff_raw, diff_cut) = run_git_limited(
        workspace,
        &["diff", "--no-color", "--no-ext-diff", &range],
        max_diff_bytes,
    )?;

    let (log, log_boundary) = truncate_at_boundary(log_raw.trim_end(), max_section_bytes);
    let (stat, stat_boundary) = truncate_at_boundary(stat_raw.trim_end(), max_section_bytes);
    let (diff, diff_boundary) = truncate_at_boundary(&diff_raw, max_diff_bytes);
    let log_truncated = log_cut || log_boundary;
    let stat_truncated = stat_cut || stat_boundary;
    let diff_truncated = diff_cut || diff_boundary;

    let mut content = format!(
        "# 审查包：{task_id}\n\n- base: {base}\n- head: {head}\n\n## 提交\n{log}\n\n## 变更统计\n{stat}\n\n## 差异\n{diff}"
    );
    if log_truncated {
        content.push_str(&format!(
            "\n\n[已截断：提交列表超过 {max_section_bytes} 字节]\n"
        ));
    }
    if stat_truncated {
        content.push_str(&format!(
            "\n\n[已截断：变更统计超过 {max_section_bytes} 字节]\n"
        ));
    }
    if diff_truncated {
        content.push_str(&format!("\n\n[已截断：diff 超过 {max_diff_bytes} 字节]\n"));
    }

    Ok(ReviewPackage {
        relative: format!(".zoder/sdd/reviews/{}.review.md", safe_task_id(task_id)),
        content,
        truncated: log_truncated || stat_truncated || diff_truncated,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPackageResult {
    pub path: String,
    pub bytes: usize,
    pub truncated: bool,
}

fn ensure_review_directory(
    workspace: &Path,
) -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
    let root = workspace
        .canonicalize()
        .map_err(|error| format!("无法解析工作区：{error}"))?;
    if !root.is_dir() {
        return Err("工作区不是目录".to_string());
    }
    let mut directory = root.clone();
    for component in [".zoder", "sdd", "reviews"] {
        let candidate = directory.join(component);
        match fs::symlink_metadata(&candidate) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() || !metadata.is_dir() {
                    return Err("审查包目录必须位于工作区内且不能是链接".to_string());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&candidate)
                    .map_err(|error| format!("无法创建审查包目录：{error}"))?;
            }
            Err(error) => {
                return Err(format!("无法检查审查包目录：{error}"));
            }
        }
        let canonical = candidate
            .canonicalize()
            .map_err(|error| format!("无法解析审查包目录：{error}"))?;
        if !canonical.starts_with(&root) {
            return Err("审查包目录必须位于工作区内".to_string());
        }
        directory = canonical;
    }
    Ok((root, directory))
}

fn write_review_package_at(
    workspace: &Path,
    task_id: &str,
    base: &str,
    head: &str,
) -> Result<ReviewPackageResult, String> {
    let package = review_package(workspace, task_id, base, head)?;
    let (root, directory) = ensure_review_directory(workspace)?;
    let _guard = crate::platform::open_dir_guard(&directory, &root)
        .map_err(|_| "审查包目录必须位于工作区内且不能是链接".to_string())?;
    let file_name = package
        .relative
        .rsplit('/')
        .next()
        .ok_or_else(|| "审查包路径无效".to_string())?;
    let target = directory.join(file_name);
    if fs::symlink_metadata(&target)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err("审查包目标不能是符号链接".to_string());
    }
    crate::fsutil::atomic_write(&target, package.content.as_bytes())
        .map_err(|error| format!("无法写入审查包：{error}"))?;
    Ok(ReviewPackageResult {
        path: package.relative,
        bytes: package.content.len(),
        truncated: package.truncated,
    })
}

#[tauri::command(async)]
pub fn write_review_package(
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    task_id: String,
    base: String,
    head: String,
) -> Result<ReviewPackageResult, String> {
    // FR-005: this writes a file into `workspace` and runs local git for the diff.
    // Under a declared-remote scope that path is a POSIX remote path being canonicalized,
    // written and diffed on the local disk, so the scope is decided first.
    crate::workspace_scope::require_local_scope(&backend)?;
    write_review_package_at(Path::new(&workspace), &task_id, &base, &head)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_root() -> PathBuf {
        std::env::temp_dir().join(format!(
            "zoder-review-package-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    fn git(root: &Path, args: &[&str]) {
        let status = crate::platform::quiet_command("git")
            .arg("-C")
            .arg(root)
            .args([
                "-c",
                "user.name=Zoder Test",
                "-c",
                "user.email=test@zoder.local",
            ])
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {:?} failed", args);
    }

    fn repo_with_two_commits() -> (PathBuf, String, String) {
        let root = unique_root();
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init"]);
        fs::write(root.join("a.txt"), "one\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-m", "first"]);
        let base = String::from_utf8(
            crate::platform::quiet_command("git")
                .arg("-C")
                .arg(&root)
                .args(["rev-parse", "HEAD"])
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap()
        .trim()
        .to_string();
        fs::write(root.join("a.txt"), "two\n").unwrap();
        git(&root, &["commit", "-am", "second"]);
        let head = String::from_utf8(
            crate::platform::quiet_command("git")
                .arg("-C")
                .arg(&root)
                .args(["rev-parse", "HEAD"])
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap()
        .trim()
        .to_string();
        (root, base, head)
    }

    #[test]
    fn builds_log_stat_and_diff() {
        let (root, base, head) = repo_with_two_commits();
        let package = review_package(&root, "task-1", &base, &head).unwrap();

        assert_eq!(package.relative, ".zoder/sdd/reviews/task-1.review.md");
        assert!(package.content.contains("second"));
        assert!(package.content.contains("a.txt"));
        assert!(package.content.contains("-one"));
        assert!(package.content.contains("+two"));
        assert!(!package.truncated);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_non_hex_refs() {
        let (root, _base, head) = repo_with_two_commits();
        assert!(review_package(&root, "t", "-n1", &head).is_err());
        assert!(review_package(&root, "t", "HEAD~1..x", &head).is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_a_non_git_workspace() {
        let root = unique_root();
        fs::create_dir_all(&root).unwrap();
        assert!(review_package(&root, "t", "abcdef", "abcdef").is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn truncates_the_diff_at_the_limit() {
        let (root, base, head) = repo_with_two_commits();
        let package = review_package_with_limit(&root, "t", &base, &head, 20).unwrap();
        assert!(package.truncated);
        assert!(package.content.contains("已截断"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn truncates_large_metadata_sections() {
        let (root, base, head) = repo_with_two_commits();
        let package = review_package_with_limits(&root, "t", &base, &head, 1024, 5).unwrap();
        assert!(package.truncated);
        assert!(package.content.contains("提交列表超过"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn sanitizes_task_ids() {
        assert_eq!(safe_task_id("a/b c"), "a-b-c");
        assert_eq!(safe_task_id("../x"), "..-x");
        assert_eq!(safe_task_id(""), "task");
    }

    #[cfg(windows)]
    #[test]
    fn refuses_to_write_through_a_workspace_junction() {
        let (root, base, head) = repo_with_two_commits();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let outside = std::env::temp_dir().join(format!(
            "zoder-review-junction-outside-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&outside).unwrap();
        let junction = root.join(".zoder");
        let created = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !created {
            fs::remove_dir_all(&outside).ok();
            fs::remove_dir_all(&root).ok();
            return;
        }

        let error = write_review_package_at(&root, "audit-task", &base, &head).unwrap_err();
        assert!(error.contains("工作区"), "{error}");
        assert!(!outside.join("sdd/reviews/audit-task.review.md").exists());
        assert!(!outside.join("sdd").exists());

        fs::remove_dir(&junction).ok();
        fs::remove_dir_all(&outside).ok();
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn writes_the_package_under_the_workspace() {
        let (root, base, head) = repo_with_two_commits();
        let result = write_review_package_at(&root, "task 1", &base, &head).unwrap();

        assert_eq!(result.path, ".zoder/sdd/reviews/task-1.review.md");
        assert!(result.bytes > 0);
        let written = fs::read_to_string(root.join(&result.path)).unwrap();
        assert!(written.contains("## 差异"));
        fs::remove_dir_all(root).ok();
    }
}
