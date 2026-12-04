use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};

const DETAIL_LIMIT: usize = 160;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HookInfo {
    pub source: String,
    pub event: String,
    pub matcher: Option<String>,
    pub kind: String,
    pub detail: String,
}

fn truncate(value: &str) -> String {
    let text: String = value.chars().take(DETAIL_LIMIT).collect();
    if text.len() < value.len() {
        format!("{text}…")
    } else {
        text
    }
}

fn hook_paths(workspace: &str) -> Vec<(&'static str, PathBuf)> {
    let mut paths = Vec::new();
    let root = Path::new(workspace);
    paths.push(("项目", root.join(".claude").join("settings.json")));
    paths.push((
        "项目（本地）",
        root.join(".claude").join("settings.local.json"),
    ));
    if let Some(home) = dirs::home_dir() {
        paths.push(("用户", home.join(".claude").join("settings.json")));
    }
    paths
}

fn action_detail(action: &Value) -> (String, String) {
    let kind = action
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("command")
        .to_string();
    let detail = match kind.as_str() {
        "command" => action
            .get("command")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        "http" => action
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        "mcp_tool" => {
            let server = action
                .get("server")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let tool = action
                .get("tool")
                .and_then(Value::as_str)
                .unwrap_or_default();
            format!("{server}__{tool}")
        }
        "prompt" | "agent" => action
            .get("prompt")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        _ => String::new(),
    };
    (kind, truncate(&detail))
}

fn collect_from_file(source: &str, path: &Path, out: &mut Vec<HookInfo>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return;
    };
    let Some(hooks) = value.get("hooks").and_then(Value::as_object) else {
        return;
    };
    for (event, rules) in hooks {
        let Some(rules) = rules.as_array() else {
            continue;
        };
        for rule in rules {
            let matcher = rule
                .get("matcher")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            let Some(actions) = rule.get("hooks").and_then(Value::as_array) else {
                continue;
            };
            for action in actions {
                let (kind, detail) = action_detail(action);
                out.push(HookInfo {
                    source: source.to_string(),
                    event: event.clone(),
                    matcher: matcher.clone(),
                    kind,
                    detail,
                });
            }
        }
    }
}

pub fn collect_hooks(workspace: &str) -> Vec<HookInfo> {
    let mut out = Vec::new();
    for (source, path) in hook_paths(workspace) {
        collect_from_file(source, &path, &mut out);
    }
    out.sort_by(|left, right| {
        left.source
            .cmp(&right.source)
            .then_with(|| left.event.cmp(&right.event))
            .then_with(|| left.detail.cmp(&right.detail))
    });
    out
}

#[tauri::command]
pub fn list_hooks(workspace: String) -> Vec<HookInfo> {
    collect_hooks(&workspace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_workspace() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-hooks-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(dir.join(".claude")).unwrap();
        dir
    }

    #[test]
    fn lists_hooks_from_project_and_local_settings() {
        let workspace = temp_workspace();
        fs::write(
            workspace.join(".claude/settings.json"),
            r#"{
              "hooks": {
                "PreToolUse": [
                  {
                    "matcher": "Bash",
                    "hooks": [
                      {"type": "command", "command": "echo check"},
                      {"type": "mcp_tool", "server": "policy", "tool": "check"},
                      {"type": "prompt", "prompt": "is it safe?"},
                      {"type": "agent", "agent": "reviewer", "prompt": "judge"}
                    ]
                  }
                ]
              }
            }"#,
        )
        .unwrap();
        fs::write(
            workspace.join(".claude/settings.local.json"),
            r#"{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"echo start"}]}]}}"#,
        )
        .unwrap();

        let hooks = collect_hooks(workspace.to_string_lossy().as_ref());

        assert_eq!(hooks.len(), 5);
        assert!(hooks.iter().any(|hook| {
            hook.source == "项目"
                && hook.event == "PreToolUse"
                && hook.matcher.as_deref() == Some("Bash")
                && hook.kind == "mcp_tool"
                && hook.detail == "policy__check"
        }));
        assert!(hooks.iter().any(|hook| {
            hook.source == "项目（本地）"
                && hook.event == "SessionStart"
                && hook.detail == "echo start"
        }));

        fs::remove_dir_all(workspace).ok();
    }

    #[test]
    fn ignores_broken_files_and_unknown_shapes() {
        let workspace = temp_workspace();
        fs::write(workspace.join(".claude/settings.json"), "{not json").unwrap();
        fs::write(
            workspace.join(".claude/settings.local.json"),
            r#"{"hooks":{"Stop":"oops"}}"#,
        )
        .unwrap();

        assert!(collect_hooks(workspace.to_string_lossy().as_ref()).is_empty());

        fs::remove_dir_all(workspace).ok();
    }
}
