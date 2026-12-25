use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const DETAIL_LIMIT: usize = 160;
const MAX_JSON_BYTES: u64 = 1024 * 1024;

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
    let mut chars = value.chars();
    let text: String = chars.by_ref().take(DETAIL_LIMIT).collect();
    if chars.next().is_some() {
        format!("{text}…")
    } else {
        text
    }
}

fn read_json_limited<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let mut limited = std::fs::File::open(path).ok()?.take(MAX_JSON_BYTES + 1);
    let mut text = String::new();
    limited.read_to_string(&mut text).ok()?;
    if text.len() as u64 > MAX_JSON_BYTES {
        return None;
    }
    serde_json::from_str(&text).ok()
}

fn project_json_path(workspace: &str, relative: &str) -> Option<PathBuf> {
    let root = Path::new(workspace);
    crate::fsutil::regular_file_within(root, &root.join(relative))
}

fn hook_paths(workspace: &str, home: Option<&Path>) -> Vec<(String, PathBuf)> {
    let mut paths = Vec::new();
    if let Some(path) = project_json_path(workspace, ".claude/settings.json") {
        paths.push(("项目".to_string(), path));
    }
    if let Some(path) = project_json_path(workspace, ".claude/settings.local.json") {
        paths.push(("项目（本地）".to_string(), path));
    }
    if let Some(home) = home {
        paths.push((
            "用户".to_string(),
            home.join(".claude").join("settings.json"),
        ));
        paths.extend(plugin_hook_paths(workspace, home));
    }
    paths
}

#[derive(Debug, Default, Deserialize)]
struct InstalledPluginsFile {
    #[serde(default)]
    plugins: HashMap<String, Vec<InstalledPlugin>>,
}

#[derive(Debug, Deserialize)]
struct InstalledPlugin {
    #[serde(default, rename = "installPath")]
    install_path: String,
    #[serde(default, rename = "lastUpdated")]
    last_updated: Option<String>,
}

fn collect_plugin_names(value: &Value, key: &str, out: &mut std::collections::HashSet<String>) {
    match value.get(key) {
        Some(Value::Object(map)) => {
            for (name, enabled) in map {
                if enabled.as_bool().unwrap_or(false) {
                    out.insert(name.clone());
                }
            }
        }
        Some(Value::Array(items)) => {
            for item in items {
                if let Some(name) = item.as_str() {
                    out.insert(name.to_string());
                }
            }
        }
        _ => {}
    }
}

fn collect_plugin_values(value: &Value, key: &str, out: &mut HashMap<String, bool>) {
    match value.get(key) {
        Some(Value::Object(map)) => {
            for (name, enabled) in map {
                if let Some(enabled) = enabled.as_bool() {
                    out.insert(name.clone(), enabled);
                }
            }
        }
        Some(Value::Array(items)) => {
            for item in items {
                if let Some(name) = item.as_str() {
                    out.insert(name.to_string(), true);
                }
            }
        }
        _ => {}
    }
}

fn enabled_plugin_keys(workspace: &str, home: &Path) -> Vec<String> {
    let mut values = HashMap::new();
    let mut disabled = std::collections::HashSet::new();
    let mut record = |value: Value| {
        collect_plugin_values(&value, "enabledPlugins", &mut values);
        collect_plugin_names(&value, "disabledPlugins", &mut disabled);
    };
    if let Some(value) = read_json_limited::<Value>(&home.join(".claude").join("settings.json")) {
        record(value);
    }
    for relative in [".claude/settings.json", ".claude/settings.local.json"] {
        let Some(path) = project_json_path(workspace, relative) else {
            continue;
        };
        if let Some(value) = read_json_limited::<Value>(&path) {
            record(value);
        }
    }
    let mut keys: Vec<String> = values
        .into_iter()
        .filter(|(name, enabled)| *enabled && !disabled.contains(name))
        .map(|(name, _)| name)
        .collect();
    keys.sort();
    keys
}

fn newest_child(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        if best
            .as_ref()
            .is_none_or(|(best_time, _)| modified > *best_time)
        {
            best = Some((modified, path));
        }
    }
    best.map(|(_, path)| path)
}

fn valid_plugin_key_part(part: &str) -> bool {
    if part.is_empty() {
        return false;
    }
    let mut components = Path::new(part).components();
    matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
}

fn plugin_key_parts(key: &str) -> Option<(&str, &str)> {
    let (name, marketplace) = key.split_once('@').unwrap_or((key, ""));
    if !valid_plugin_key_part(name)
        || (!marketplace.is_empty() && !valid_plugin_key_part(marketplace))
    {
        return None;
    }
    Some((name, marketplace))
}

fn cached_plugin_root(home: &Path, key: &str) -> Option<PathBuf> {
    let (name, marketplace) = plugin_key_parts(key)?;
    let cache = home.join(".claude").join("plugins").join("cache");
    let cache = cache.canonicalize().ok()?;
    let mut candidates = Vec::new();
    if !marketplace.is_empty() {
        candidates.push(cache.join(marketplace).join(name));
    }
    if let Ok(entries) = std::fs::read_dir(&cache) {
        for entry in entries.flatten() {
            candidates.push(entry.path().join(name));
        }
    }
    for candidate in candidates {
        let Ok(candidate) = candidate.canonicalize() else {
            continue;
        };
        if !candidate.is_dir() || !candidate.starts_with(&cache) {
            continue;
        }
        if let Some(version) = newest_child(&candidate) {
            if let Ok(version) = version.canonicalize() {
                if version.starts_with(&cache) {
                    return Some(version);
                }
            }
            continue;
        }
        return Some(candidate);
    }
    None
}

fn installed_plugin_paths(home: &Path) -> HashMap<String, PathBuf> {
    let path = home
        .join(".claude")
        .join("plugins")
        .join("installed_plugins.json");
    let Some(file) = read_json_limited::<InstalledPluginsFile>(&path) else {
        return HashMap::new();
    };
    let Ok(home_root) = home.canonicalize() else {
        return HashMap::new();
    };
    file.plugins
        .into_iter()
        .filter_map(|(key, installs)| {
            let best = installs
                .into_iter()
                .max_by(|left, right| left.last_updated.cmp(&right.last_updated))?;
            if best.install_path.is_empty() {
                return None;
            }
            let root = PathBuf::from(best.install_path);
            if !root.is_absolute() {
                return None;
            }
            let root = root.canonicalize().ok()?;
            (root.is_dir() && root.starts_with(&home_root)).then_some((key, root))
        })
        .collect()
}

fn plugin_hook_paths(workspace: &str, home: &Path) -> Vec<(String, PathBuf)> {
    let enabled = enabled_plugin_keys(workspace, home);
    if enabled.is_empty() {
        return Vec::new();
    }
    let installed = installed_plugin_paths(home);
    let mut paths = Vec::new();
    for key in enabled {
        if plugin_key_parts(&key).is_none() {
            continue;
        }
        let root = installed
            .get(&key)
            .cloned()
            .or_else(|| cached_plugin_root(home, &key));
        let Some(root) = root else {
            continue;
        };
        let hooks_path = root.join("hooks").join("hooks.json");
        if !hooks_path.is_file() {
            continue;
        }
        let name = key.split('@').next().unwrap_or(&key);
        paths.push((format!("插件 {name}"), hooks_path));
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
    let Some(value) = read_json_limited::<Value>(path) else {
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
    let home = dirs::home_dir();
    collect_hooks_with(workspace, home.as_deref())
}

fn collect_hooks_with(workspace: &str, home: Option<&Path>) -> Vec<HookInfo> {
    let mut out = Vec::new();
    for (source, path) in hook_paths(workspace, home) {
        collect_from_file(&source, &path, &mut out);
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
pub fn list_hooks(
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
) -> Result<Vec<HookInfo>, String> {
    // FR-005: same shape as `list_claude_agents` -- it walks the local workspace and
    // home directory for hook definitions, so under a declared-remote scope it would
    // describe the wrong machine. Rejected invokes are already handled by the caller.
    crate::workspace_scope::require_local_scope(&backend)?;
    Ok(collect_hooks(&workspace))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn truncates_by_characters_for_multibyte_text() {
        let exact = "字".repeat(DETAIL_LIMIT);
        assert_eq!(truncate(&exact), exact);

        let truncated = truncate(&format!("{exact}尾"));
        assert!(truncated.ends_with('…'));
        assert_eq!(truncated.chars().count(), DETAIL_LIMIT + 1);
    }

    #[test]
    fn rejects_oversized_json_files() {
        let workspace = temp_workspace();
        let path = workspace.join("big.json");
        fs::write(
            &path,
            format!("{{\"x\":\"{}\"}}", "a".repeat(MAX_JSON_BYTES as usize)),
        )
        .unwrap();

        assert!(read_json_limited::<Value>(&path).is_none());
        fs::remove_dir_all(workspace).ok();
    }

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

        let hooks = collect_hooks_with(workspace.to_string_lossy().as_ref(), None);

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

        assert!(collect_hooks_with(workspace.to_string_lossy().as_ref(), None).is_empty());

        fs::remove_dir_all(workspace).ok();
    }

    #[test]
    fn lists_hooks_from_enabled_claude_plugins() {
        let workspace = temp_workspace();
        let home = std::env::temp_dir().join(format!(
            "zoder-hooks-home-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let plugin = home.join("demo-plugin");
        fs::create_dir_all(plugin.join("hooks")).unwrap();
        fs::write(
            plugin.join("hooks/hooks.json"),
            serde_json::json!({
                "hooks": {
                    "PreToolUse": [{
                        "matcher": "Bash",
                        "hooks": [{"type": "command", "command": "echo plugin"}]
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::create_dir_all(home.join(".claude/plugins")).unwrap();
        fs::write(
            home.join(".claude/settings.json"),
            serde_json::json!({"enabledPlugins": {"demo@market": true}}).to_string(),
        )
        .unwrap();
        fs::write(
            home.join(".claude/plugins/installed_plugins.json"),
            serde_json::json!({
                "version": 2,
                "plugins": {
                    "demo@market": [{
                        "scope": "user",
                        "installPath": plugin.to_string_lossy(),
                        "version": "1.0.0",
                        "lastUpdated": "2026-12-01T00:00:00Z"
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();

        let hooks = collect_hooks_with(workspace.to_string_lossy().as_ref(), Some(&home));

        assert!(hooks.iter().any(|hook| {
            hook.source == "插件 demo"
                && hook.event == "PreToolUse"
                && hook.matcher.as_deref() == Some("Bash")
                && hook.kind == "command"
                && hook.detail == "echo plugin"
        }));

        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(home).ok();
    }

    #[test]
    fn relative_plugin_install_paths_are_ignored() {
        let workspace = temp_workspace();
        let home = std::env::temp_dir().join(format!(
            "zoder-hooks-relative-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(home.join(".claude/plugins")).unwrap();
        fs::write(
            home.join(".claude/settings.json"),
            serde_json::json!({"enabledPlugins": {"demo@market": true}}).to_string(),
        )
        .unwrap();
        fs::write(
            home.join(".claude/plugins/installed_plugins.json"),
            serde_json::json!({
                "version": 2,
                "plugins": {
                    "demo@market": [{
                        "scope": "user",
                        "installPath": "relative/plugin",
                        "version": "1.0.0",
                        "lastUpdated": "2026-12-01T00:00:00Z"
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();

        let hooks = collect_hooks_with(workspace.to_string_lossy().as_ref(), Some(&home));
        assert!(!hooks.iter().any(|hook| hook.source.starts_with("插件")));

        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(home).ok();
    }

    #[test]
    fn plugin_install_paths_outside_the_home_are_ignored() {
        let workspace = temp_workspace();
        let outside = temp_workspace();
        std::fs::create_dir_all(outside.join("hooks")).unwrap();
        std::fs::write(
            outside.join("hooks/hooks.json"),
            serde_json::json!({
                "hooks": {
                    "PreToolUse": [{
                        "matcher": "Bash",
                        "hooks": [{"type": "command", "command": "echo outside"}]
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();
        let home = std::env::temp_dir().join(format!(
            "zoder-hooks-outside-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(home.join(".claude/plugins")).unwrap();
        std::fs::write(
            home.join(".claude/settings.json"),
            serde_json::json!({"enabledPlugins": {"demo@market": true}}).to_string(),
        )
        .unwrap();
        std::fs::write(
            home.join(".claude/plugins/installed_plugins.json"),
            serde_json::json!({
                "version": 2,
                "plugins": {
                    "demo@market": [{
                        "scope": "user",
                        "installPath": outside.to_string_lossy(),
                        "version": "1.0.0",
                        "lastUpdated": "2026-12-01T00:00:00Z"
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();

        let hooks = collect_hooks_with(workspace.to_string_lossy().as_ref(), Some(&home));
        assert!(!hooks.iter().any(|hook| hook.source.starts_with("插件")));

        std::fs::remove_dir_all(workspace).ok();
        std::fs::remove_dir_all(outside).ok();
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn project_false_overrides_a_user_enabled_plugin() {
        let workspace = temp_workspace();
        let home = std::env::temp_dir().join(format!(
            "zoder-hooks-false-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let plugin = home.join("demo-plugin");
        fs::create_dir_all(plugin.join("hooks")).unwrap();
        fs::write(
            plugin.join("hooks/hooks.json"),
            serde_json::json!({
                "hooks": {
                    "SessionStart": [{
                        "hooks": [{"type": "command", "command": "echo start"}]
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::create_dir_all(home.join(".claude/plugins")).unwrap();
        fs::write(
            home.join(".claude/settings.json"),
            serde_json::json!({"enabledPlugins": {"demo@market": true}}).to_string(),
        )
        .unwrap();
        fs::write(
            home.join(".claude/plugins/installed_plugins.json"),
            serde_json::json!({
                "version": 2,
                "plugins": {
                    "demo@market": [{
                        "scope": "user",
                        "installPath": plugin.to_string_lossy(),
                        "version": "1.0.0",
                        "lastUpdated": "2026-12-01T00:00:00Z"
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            workspace.join(".claude/settings.local.json"),
            serde_json::json!({"enabledPlugins": {"demo@market": false}}).to_string(),
        )
        .unwrap();

        let listed = collect_hooks_with(workspace.to_string_lossy().as_ref(), Some(&home));
        assert!(!listed.iter().any(|hook| hook.source == "插件 demo"));

        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(home).ok();
    }

    #[test]
    fn ignores_plugin_keys_that_escape_the_cache() {
        let workspace = temp_workspace();
        let home = std::env::temp_dir().join(format!(
            "zoder-hooks-unsafe-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(home.join(".claude/plugins/cache")).unwrap();
        fs::write(home.join(".claude/settings.json"), "{}").unwrap();
        fs::write(
            workspace.join(".claude/settings.local.json"),
            serde_json::json!({"enabledPlugins": {"../../outside@market": true}}).to_string(),
        )
        .unwrap();

        assert!(collect_hooks_with(workspace.to_string_lossy().as_ref(), Some(&home)).is_empty());

        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(home).ok();
    }

    #[test]
    fn project_settings_control_plugin_hook_listing() {
        let workspace = temp_workspace();
        let home = std::env::temp_dir().join(format!(
            "zoder-hooks-project-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let plugin = home.join("demo-plugin");
        fs::create_dir_all(plugin.join("hooks")).unwrap();
        fs::write(
            plugin.join("hooks/hooks.json"),
            serde_json::json!({
                "hooks": {
                    "SessionStart": [{
                        "hooks": [{"type": "command", "command": "echo start"}]
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::create_dir_all(home.join(".claude/plugins")).unwrap();
        fs::write(home.join(".claude/settings.json"), "{}").unwrap();
        fs::write(
            home.join(".claude/plugins/installed_plugins.json"),
            serde_json::json!({
                "version": 2,
                "plugins": {
                    "demo@market": [{
                        "scope": "user",
                        "installPath": plugin.to_string_lossy(),
                        "version": "1.0.0",
                        "lastUpdated": "2026-12-01T00:00:00Z"
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();

        fs::write(
            workspace.join(".claude/settings.local.json"),
            serde_json::json!({"enabledPlugins": {"demo@market": true}}).to_string(),
        )
        .unwrap();
        let listed = collect_hooks_with(workspace.to_string_lossy().as_ref(), Some(&home));
        assert!(listed.iter().any(|hook| hook.source == "插件 demo"));

        fs::write(
            workspace.join(".claude/settings.local.json"),
            serde_json::json!({"disabledPlugins": ["demo@market"]}).to_string(),
        )
        .unwrap();
        let listed = collect_hooks_with(workspace.to_string_lossy().as_ref(), Some(&home));
        assert!(!listed.iter().any(|hook| hook.source == "插件 demo"));

        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(home).ok();
    }
    const ENGINE_HOOK_PATCHES: &str = concat!(
        include_str!("../../../../patches/goose/0009-claude-settings-hooks.patch"),
        include_str!("../../../../patches/goose/0013-claude-hooks-core.patch"),
        include_str!("../../../../patches/goose/0013-claude-hooks-core.patch"),
    );

    fn hooks_fixture(relative: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("claude-hooks")
            .join(relative)
    }

    #[test]
    fn fixture_covers_all_sources_and_action_kinds() {
        let workspace = hooks_fixture("project");
        let home = temp_workspace().join("home");
        fs::create_dir_all(home.join(".claude/plugins")).unwrap();
        fs::copy(
            hooks_fixture("home/.claude/settings.json"),
            home.join(".claude/settings.json"),
        )
        .unwrap();
        let plugin = home.join("demo-plugin");
        fs::create_dir_all(plugin.join("hooks")).unwrap();
        fs::copy(
            hooks_fixture("plugin/hooks/hooks.json"),
            plugin.join("hooks/hooks.json"),
        )
        .unwrap();
        fs::write(
            home.join(".claude/plugins/installed_plugins.json"),
            serde_json::json!({
                "version": 2,
                "plugins": {
                    "demo@market": [{
                        "scope": "user",
                        "installPath": plugin.to_string_lossy(),
                        "version": "1.0.0",
                        "lastUpdated": "2026-12-01T00:00:00Z"
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();

        let hooks = collect_hooks_with(workspace.to_string_lossy().as_ref(), Some(&home));
        assert_eq!(hooks.len(), 8);
        let project: Vec<_> = hooks.iter().filter(|hook| hook.source == "项目").collect();
        assert_eq!(project.len(), 5);
        assert!(
            project
                .iter()
                .all(|hook| hook.event == "PreToolUse"
                    && hook.matcher.as_deref() == Some("Bash|Edit"))
        );
        for kind in ["command", "http", "mcp_tool", "prompt", "agent"] {
            assert!(
                project.iter().any(|hook| hook.kind == kind),
                "missing {kind}"
            );
        }
        assert!(hooks.iter().any(|hook| {
            hook.source == "项目（本地）"
                && hook.event == "SessionStart"
                && hook.detail == "echo local"
        }));
        assert!(hooks.iter().any(|hook| {
            hook.source == "用户"
                && hook.event == "PreCompact"
                && hook.matcher.as_deref() == Some("*")
                && hook.detail == "echo user"
        }));
        assert!(hooks.iter().any(|hook| {
            hook.source == "插件 demo"
                && hook.event == "PostToolUse"
                && hook.matcher.as_deref() == Some("Bash")
                && hook.detail == "echo plugin"
        }));

        fs::remove_dir_all(home.parent().unwrap()).ok();
    }

    #[test]
    fn host_action_kinds_and_settings_paths_match_engine_patches() {
        for marker in [
            "settings.local.json",
            "hooks/hooks.json",
            "\"mcp_tool\"",
            "ActionSelection::Http",
            "ActionSelection::Prompt",
            "ActionSelection::Agent",
        ] {
            assert!(
                ENGINE_HOOK_PATCHES.contains(marker),
                "host hook surface drifted from engine patches: missing {marker}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn project_settings_behind_a_junction_are_ignored() {
        let workspace = temp_workspace();
        fs::remove_dir_all(workspace.join(".claude")).unwrap();
        let outside = std::env::temp_dir().join(format!(
            "zoder-hooks-outside-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&outside).unwrap();
        fs::write(
            outside.join("settings.json"),
            r#"{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo outside"}]}]}}"#,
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

        let hooks = collect_hooks_with(workspace.to_string_lossy().as_ref(), None);
        assert!(hooks.is_empty());

        fs::remove_dir(&link).ok();
        fs::remove_dir_all(outside).ok();
        fs::remove_dir_all(workspace).ok();
    }
}
