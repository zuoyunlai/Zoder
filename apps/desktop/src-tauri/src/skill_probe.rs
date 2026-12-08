use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub struct ProbePaths {
    pub root: PathBuf,
    pub home: PathBuf,
    pub workspace: PathBuf,
}

pub fn probe_paths(base: &Path, probe_id: &str) -> ProbePaths {
    let root = base.join("probes").join(probe_id);
    ProbePaths {
        home: root.join("goose-home"),
        workspace: root.join("workspace"),
        root,
    }
}

pub fn safe_skill_dir(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    if !out.chars().any(|ch| ch.is_ascii_alphanumeric()) {
        return "skill".to_string();
    }
    out
}

pub fn write_probe_workspace(
    workspace: &Path,
    name: &str,
    description: &str,
    content: &str,
) -> Result<(), String> {
    let directory = workspace
        .join(".agents")
        .join("skills")
        .join(safe_skill_dir(name));
    fs::create_dir_all(&directory).map_err(|error| format!("无法创建探测技能目录：{error}"))?;
    let text = format!("---\nname: {name}\ndescription: {description}\n---\n\n{content}\n");
    fs::write(directory.join("SKILL.md"), text)
        .map_err(|error| format!("无法写入探测技能：{error}"))
}

pub fn copy_probe_config(app_home: &Path, probe_home: &Path) -> Result<(), String> {
    let source = app_home.join("Block").join("goose").join("config");
    let target = probe_home.join("Block").join("goose").join("config");
    fs::create_dir_all(&target).map_err(|error| format!("无法创建探测配置目录：{error}"))?;
    for name in ["config.yaml", "capabilities.json", "AGENTS.md"] {
        let from = source.join(name);
        if from.is_file() {
            fs::copy(&from, target.join(name))
                .map_err(|error| format!("无法复制探测配置 {name}：{error}"))?;
        }
    }
    let providers = source.join("custom_providers");
    if providers.is_dir() {
        copy_dir(&providers, &target.join("custom_providers"))?;
    }
    Ok(())
}

fn copy_dir(source: &Path, target: &Path) -> Result<(), String> {
    fs::create_dir_all(target).map_err(|error| format!("无法创建目录：{error}"))?;
    let entries = fs::read_dir(source).map_err(|error| format!("无法读取目录：{error}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let destination = target.join(entry.file_name());
        if path.is_dir() {
            copy_dir(&path, &destination)?;
        } else if path.is_file() {
            fs::copy(&path, &destination)
                .map_err(|error| format!("无法复制文件 {}：{error}", path.display()))?;
        }
    }
    Ok(())
}

pub fn sweep_stale_probes(base: &Path, max_age: Duration) {
    let probes = base.join("probes");
    let Ok(entries) = fs::read_dir(&probes) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let stale = fs::metadata(&path)
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|elapsed| elapsed >= max_age);
        if stale {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn unique_root() -> PathBuf {
        std::env::temp_dir().join(format!(
            "zoder-skill-probe-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn writes_the_draft_skill_inside_the_probe_workspace() {
        let base = unique_root();
        let paths = probe_paths(&base, "p1");
        write_probe_workspace(
            &paths.workspace,
            "my skill",
            "当用户要导出时使用",
            "先确认格式。",
        )
        .unwrap();

        let text = fs::read_to_string(
            paths
                .workspace
                .join(".agents")
                .join("skills")
                .join("my-skill")
                .join("SKILL.md"),
        )
        .unwrap();
        assert!(text.contains("name: my skill"));
        assert!(text.contains("description: 当用户要导出时使用"));
        assert!(text.contains("先确认格式。"));
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn keeps_hostile_skill_names_inside_the_workspace() {
        assert_eq!(safe_skill_dir("../a b"), "..-a-b");
        assert_eq!(safe_skill_dir("技能"), "skill");
        assert_eq!(safe_skill_dir(""), "skill");
    }

    #[test]
    fn copies_only_the_engine_config_files() {
        let app = unique_root();
        let home = app.join("goose-home");
        let config = home.join("Block").join("goose").join("config");
        fs::create_dir_all(config.join("custom_providers")).unwrap();
        fs::write(config.join("config.yaml"), "GOOSE_MODEL: deepseek-chat\n").unwrap();
        fs::write(config.join("capabilities.json"), "{}").unwrap();
        fs::write(config.join("AGENTS.md"), "bootstrap").unwrap();
        fs::write(config.join("extensions.yaml"), "ignored").unwrap();

        let probe_home = app.join("probe-home");
        copy_probe_config(&home, &probe_home).unwrap();

        assert!(probe_home.join("Block/goose/config/config.yaml").exists());
        assert!(probe_home
            .join("Block/goose/config/capabilities.json")
            .exists());
        assert!(probe_home.join("Block/goose/config/AGENTS.md").exists());
        assert!(!probe_home
            .join("Block/goose/config/extensions.yaml")
            .exists());
        fs::remove_dir_all(app).ok();
    }

    #[test]
    fn sweeps_probe_directories_older_than_the_limit() {
        let base = unique_root();
        let stale = probe_paths(&base, "old");
        fs::create_dir_all(&stale.root).unwrap();
        sweep_stale_probes(&base, Duration::from_secs(0));
        assert!(!stale.root.exists());
        fs::remove_dir_all(base).ok();
    }
}
