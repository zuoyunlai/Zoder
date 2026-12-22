use serde::{Deserialize, Serialize};
use serde_yaml::Value;
use std::path::{Path, PathBuf};

const MAX_AGENT_BYTES: u64 = 256 * 1024;
const MAX_AGENTS: usize = 500;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeAgentInfo {
    pub name: String,
    pub description: String,
    pub model: Option<String>,
    pub tools: Vec<String>,
    pub disallowed_tools: Vec<String>,
    pub skills: Vec<String>,
    pub memory: Option<String>,
    pub permission_mode: Option<String>,
    pub background: bool,
    pub isolation: Option<String>,
    pub color: Option<String>,
    pub global: bool,
    pub path: String,
}

#[derive(Debug, Default, Deserialize)]
struct AgentFrontmatter {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: String,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    tools: Option<Value>,
    #[serde(default, rename = "disallowedTools")]
    disallowed_tools: Option<Value>,
    #[serde(default)]
    skills: Option<Value>,
    #[serde(default)]
    memory: Option<String>,
    #[serde(default, rename = "permissionMode")]
    permission_mode: Option<String>,
    #[serde(default)]
    background: Option<bool>,
    #[serde(default)]
    isolation: Option<String>,
    #[serde(default)]
    color: Option<String>,
}

fn frontmatter(text: &str) -> Option<String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines();
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let mut yaml = String::new();
    for line in lines {
        if line.trim_end() == "---" {
            return Some(yaml);
        }
        yaml.push_str(line);
        yaml.push('\n');
    }
    None
}

fn split_list(value: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut depth = 0usize;
    for ch in value.chars() {
        match ch {
            '(' => {
                depth += 1;
                current.push(ch);
            }
            ')' => {
                depth = depth.saturating_sub(1);
                current.push(ch);
            }
            ',' | ' ' | '\t' | '\n' if depth == 0 => {
                let trimmed = current.trim();
                if !trimmed.is_empty() {
                    parts.push(trimmed.to_string());
                }
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        parts.push(trimmed.to_string());
    }
    parts
}

fn string_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::String(text)) => split_list(text),
        Some(Value::Sequence(items)) => items
            .iter()
            .filter_map(|item| item.as_str())
            .flat_map(split_list)
            .collect(),
        _ => Vec::new(),
    }
}

fn read_agent(path: &Path, global: bool) -> Option<ClaudeAgentInfo> {
    let bytes = match crate::fsutil::read_capped(path, MAX_AGENT_BYTES as usize).ok()? {
        crate::fsutil::CappedRead::Loaded(bytes) => bytes,
        crate::fsutil::CappedRead::Missing | crate::fsutil::CappedRead::TooLarge => return None,
    };
    let text = String::from_utf8(bytes).ok()?;
    let yaml = frontmatter(&text)?;
    let meta: AgentFrontmatter = serde_yaml::from_str(&yaml).ok()?;
    let fallback_name = path.file_stem()?.to_string_lossy().to_string();
    let name = meta
        .name
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(fallback_name);
    Some(ClaudeAgentInfo {
        name,
        description: meta.description,
        model: meta.model,
        tools: string_list(meta.tools.as_ref()),
        disallowed_tools: string_list(meta.disallowed_tools.as_ref()),
        skills: string_list(meta.skills.as_ref()),
        memory: meta.memory,
        permission_mode: meta.permission_mode,
        background: meta.background.unwrap_or(false),
        isolation: meta.isolation,
        color: meta.color,
        global,
        path: path.to_string_lossy().to_string(),
    })
}

fn collect_from_dir(
    dir: &Path,
    global: bool,
    workspace_root: Option<&Path>,
    out: &mut Vec<ClaudeAgentInfo>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
            {
                return None;
            }
            match workspace_root {
                Some(root) => crate::fsutil::regular_file_within(root, &path),
                None => path.is_file().then_some(path),
            }
        })
        .collect();
    paths.sort();
    for path in paths {
        if out.len() >= MAX_AGENTS {
            break;
        }
        if let Some(agent) = read_agent(&path, global) {
            out.push(agent);
        }
    }
}

fn collect_with(workspace: &str, home: Option<&Path>) -> Vec<ClaudeAgentInfo> {
    let mut project = Vec::new();
    let project_root = Path::new(workspace);
    collect_from_dir(
        &project_root.join(".claude").join("agents"),
        false,
        Some(project_root),
        &mut project,
    );

    let mut global = Vec::new();
    if let Some(home) = home {
        collect_from_dir(
            &home.join(".claude").join("agents"),
            true,
            None,
            &mut global,
        );
    }

    let project_names: Vec<&str> = project.iter().map(|agent| agent.name.as_str()).collect();
    global.retain(|agent| !project_names.contains(&agent.name.as_str()));

    project.append(&mut global);
    project.sort_by(|left, right| left.name.cmp(&right.name));
    project
}

pub fn collect_claude_agents(workspace: &str) -> Vec<ClaudeAgentInfo> {
    let home = dirs::home_dir();
    collect_with(workspace, home.as_deref())
}

#[tauri::command]
pub fn list_claude_agents(
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
) -> Result<Vec<ClaudeAgentInfo>, String> {
    // FR-005: reads `.claude/agents` out of `workspace` plus the local home dir, so a
    // declared-remote scope must not get an answer describing this machine. The caller
    // already handles a rejected invoke, so no UI change is needed.
    crate::workspace_scope::require_local_scope(&backend)?;
    Ok(collect_claude_agents(&workspace))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_workspace() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-agents-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(dir.join(".claude/agents")).unwrap();
        dir
    }

    #[test]
    fn splits_tool_lists_without_breaking_parentheses() {
        assert_eq!(
            split_list("Read Bash(git status:*) Bash(git commit:*)"),
            vec!["Read", "Bash(git status:*)", "Bash(git commit:*)"]
        );
        assert_eq!(
            split_list("Read, Edit, Bash(npm run test:*)"),
            vec!["Read", "Edit", "Bash(npm run test:*)"]
        );
    }

    #[test]
    fn parses_agent_frontmatter() {
        let workspace = temp_workspace();
        fs::write(
            workspace.join(".claude/agents/reviewer.md"),
            "---\nname: reviewer\ndescription: Reviews diffs\nmodel: sonnet\ntools: Read, Grep\nskills:\n  - code-review\nmemory: project\npermissionMode: plan\nbackground: true\nisolation: worktree\ncolor: green\n---\nBody\n",
        )
        .unwrap();

        let agents = collect_with(workspace.to_str().unwrap(), None);
        assert_eq!(agents.len(), 1);
        let agent = &agents[0];
        assert_eq!(agent.name, "reviewer");
        assert_eq!(agent.description, "Reviews diffs");
        assert_eq!(agent.model.as_deref(), Some("sonnet"));
        assert_eq!(agent.tools, vec!["Read", "Grep"]);
        assert_eq!(agent.skills, vec!["code-review"]);
        assert_eq!(agent.memory.as_deref(), Some("project"));
        assert_eq!(agent.permission_mode.as_deref(), Some("plan"));
        assert!(agent.background);
        assert_eq!(agent.isolation.as_deref(), Some("worktree"));
        assert_eq!(agent.color.as_deref(), Some("green"));
        assert!(!agent.global);

        fs::remove_dir_all(workspace).ok();
    }

    #[test]
    fn falls_back_to_file_stem_and_ignores_invalid_files() {
        let workspace = temp_workspace();
        fs::write(
            workspace.join(".claude/agents/helper.md"),
            "---\ndescription: Helps\n---\n",
        )
        .unwrap();
        fs::write(
            workspace.join(".claude/agents/notes.md"),
            "no frontmatter\n",
        )
        .unwrap();

        let agents = collect_with(workspace.to_str().unwrap(), None);
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].name, "helper");

        fs::remove_dir_all(workspace).ok();
    }

    #[test]
    fn project_agents_override_global_agents_with_the_same_name() {
        let workspace = temp_workspace();
        let home = workspace.join("home");
        fs::create_dir_all(home.join(".claude/agents")).unwrap();
        fs::write(
            home.join(".claude/agents/reviewer.md"),
            "---\nname: reviewer\ndescription: Global\n---\n",
        )
        .unwrap();
        fs::write(
            workspace.join(".claude/agents/reviewer.md"),
            "---\nname: reviewer\ndescription: Project\n---\n",
        )
        .unwrap();

        let agents = collect_with(workspace.to_str().unwrap(), Some(&home));
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].description, "Project");
        assert!(!agents[0].global);

        fs::remove_dir_all(workspace).ok();
    }

    #[test]
    fn ignores_oversized_agent_files() {
        let workspace = temp_workspace();
        let mut body = String::from("---\nname: big\ndescription: Big\n---\n");
        body.push_str(&"x".repeat(MAX_AGENT_BYTES as usize));
        fs::write(workspace.join(".claude/agents/big.md"), body).unwrap();
        fs::write(
            workspace.join(".claude/agents/small.md"),
            "---\nname: small\ndescription: Small\n---\n",
        )
        .unwrap();

        let agents = collect_with(workspace.to_str().unwrap(), None);
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].name, "small");

        fs::remove_dir_all(workspace).ok();
    }

    #[cfg(windows)]
    #[test]
    fn project_agents_behind_a_junction_are_ignored() {
        let workspace = temp_workspace();
        fs::remove_dir_all(workspace.join(".claude")).unwrap();
        let outside = std::env::temp_dir().join(format!(
            "zoder-agents-outside-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(outside.join("agents")).unwrap();
        fs::write(
            outside.join("agents/escape.md"),
            "---\nname: escape\ndescription: Outside\n---\n",
        )
        .unwrap();
        let link = workspace.join(".claude");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .status()
            .unwrap();
        assert!(status.success(), "failed to create a junction for the test");

        let agents = collect_with(workspace.to_str().unwrap(), None);
        assert!(agents.is_empty());

        fs::remove_dir(&link).ok();
        fs::remove_dir_all(outside).ok();
        fs::remove_dir_all(workspace).ok();
    }
}
